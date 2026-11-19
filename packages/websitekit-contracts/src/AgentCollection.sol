// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Clones } from "@openzeppelin/contracts/proxy/Clones.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { ReentrancyGuardTransient } from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import { Ownable } from "solady/auth/Ownable.sol";
import { ERC721 } from "solady/tokens/ERC721.sol";
import { Base64 } from "solady/utils/Base64.sol";
import { LibString } from "solady/utils/LibString.sol";

import { AgentPayee } from "./AgentPayee.sol";
import { SlotFactory } from "./SlotFactory.sol";
import { SlotSite } from "./SlotSite.sol";

/// @notice The ERC-8004 Identity Registry, as much of it as a bot's registration needs. `register`
/// mints the identity to its caller with a SAFE mint (measured on 46630, 2026-10-23), so this
/// collection answers `onERC721Received` for the registry alone.
interface IAgentIdentityRegistry {
    function register(string calldata agentURI) external returns (uint256 agentId);
}

/// @notice Every bot as one NFT, in one collection (`AGENT-SPEC.md`). A bot is a mind: a spec file
/// on IPFS, addressed by its `sha256`, and its lines, which are the slots of a `SlotSite` this
/// collection creates and OWNS. Creating a bot clones a payee, creates the site pinned to it, points
/// the lines' metadata at the site's own address, registers the bot in ERC-8004, and mints the bot's
/// token to its creator — in one transaction.
///
/// **The collection holds the site and passes some of its powers to the bot token's holder, and
/// only these** (§4): add seats (with the addition's spec), a seat's floor within the site's floor
/// policy, a seat's availability, the rental terms, and the lines' royalty. It never passes
/// `setPaused`, `setEconomics`, `setFloorPolicy`, `setOpenRegistration`, `setBaseTokenURI`,
/// `setTreasury`, `withdrawTreasury` or the site's ownership, and has no path to any of them itself:
/// nobody can pause a bot's market, change its terms or repoint its money after creation.
///
/// **Money goes to whoever holds the bot when it arrives** (§5): the site's treasury is the bot's
/// `AgentPayee`, which credits the holder at booking, and every transfer of a bot token books first.
/// A transfer whose booking cannot run — a settlement token that refuses the sweep — does not
/// happen: that is chosen over crediting the wrong party.
///
/// **The owner's powers, and only these:** which settlement tokens new bots may use. Never a pause,
/// a freeze, a takedown or a metadata change. Ownership moves only by the two-step handover.
///
/// **Its name, symbol, metadata addresses and collection metadata are the deployer's**, fixed at
/// deployment: the protocol's bytecode names no product.
contract AgentCollection is ERC721, Ownable, ReentrancyGuardTransient {
    using LibString for uint256;
    using SafeERC20 for IERC20;

    /// @notice ERC-2981, paid to the bot's creator on every resale of its token. A constant
    /// (decided 2026-10-23, as image boards').
    uint256 public constant ROYALTY_BPS = 500;
    uint256 internal constant BPS_DENOMINATOR = 10_000;

    bytes4 internal constant INTERFACE_ID_ERC2981 = 0x2a55205a;
    bytes4 internal constant INTERFACE_ID_ERC4906 = 0x49064906;

    SlotFactory public immutable slotFactory;
    /// @notice Zero on a chain without ERC-8004: bots are then created unregistered.
    IAgentIdentityRegistry public immutable identityRegistry;
    /// @notice Deployed by this constructor: a payee needs its collection's address, and the
    /// collection its payee's.
    address public immutable payeeImplementation;

    /// @notice Each bot's lines answer `linesBase ‖ site ‖ "/" ‖ tokenId` (the site's `baseTokenURI`).
    string public linesBase;
    /// @notice Each bot's ERC-8004 registration file: `agentBase ‖ tokenId`.
    string public agentBase;
    /// @notice The bot token's `image`: `imageBase ‖ tokenId`, a picture of the mind drawn by
    /// whoever serves that base.
    string public imageBase;
    /// @notice ERC-7572: this collection's own metadata.
    string public contractURI;
    string private _name;
    string private _symbol;

    mapping(address => bool) public tokenAllowed;

    struct Agent {
        /// The bot's lines: a `SlotSite` this collection owns.
        address site;
        /// The site's pinned treasury.
        address payee;
        /// Who the bot was created for — the royalty's recipient, whoever holds it later.
        address creator;
        /// Its ERC-8004 identity, held by this collection for good. Every bot is registered when the
        /// collection has a registry and none is when it has not; an id can be zero either way.
        uint256 agentId;
        /// `sha256` of the spec file, which is its CIDv1 (raw) address.
        bytes32 spec;
    }

    /// @notice Tokens run from 1; `agentCount` is the last one minted.
    uint256 public agentCount;
    mapping(uint256 => Agent) internal _agents;
    /// @notice Seats added after creation: each addition's spec, in order (§3).
    mapping(uint256 => bytes32[]) internal _additions;
    mapping(address => uint256) public tokenOfSite;

    error ZeroAddress();
    error EmptyName();
    error NoSpec();
    error NoSeats();
    error TokenNotAllowed();
    error NotHolder();
    error NotRegistry();
    error NothingToFund();
    error HandoverOnly();

    event AgentCreated(
        address indexed creator,
        uint256 indexed tokenId,
        address indexed site,
        address payee,
        uint256 agentId,
        bytes32 spec,
        address sender
    );
    event SeatsAdded(uint256 indexed tokenId, bytes32 addition, uint256 seats);
    /// @notice Anyone paid toward a bot's running costs; the tokens went to the protocol treasury.
    event Funded(uint256 indexed tokenId, address indexed payer, uint256 amount);
    event TokenAllowed(address indexed token, bool allowed);
    /// ERC-4906.
    event MetadataUpdate(uint256 _tokenId);

    constructor(
        string memory name_,
        string memory symbol_,
        address owner_,
        SlotFactory slotFactory_,
        IAgentIdentityRegistry identityRegistry_,
        string memory linesBase_,
        string memory agentBase_,
        string memory imageBase_,
        string memory contractURI_,
        address[] memory tokens
    ) {
        if (owner_ == address(0) || address(slotFactory_) == address(0)) revert ZeroAddress();
        if (bytes(name_).length == 0 || bytes(symbol_).length == 0) revert EmptyName();
        _name = name_;
        _symbol = symbol_;
        _initializeOwner(owner_);
        slotFactory = slotFactory_;
        identityRegistry = identityRegistry_;
        payeeImplementation = address(new AgentPayee(address(this)));
        linesBase = linesBase_;
        agentBase = agentBase_;
        imageBase = imageBase_;
        contractURI = contractURI_;
        for (uint256 i = 0; i < tokens.length; i++) {
            _allowToken(tokens[i], true);
        }
    }

    function name() public view override returns (string memory) {
        return _name;
    }

    function symbol() public view override returns (string memory) {
        return _symbol;
    }

    // ---------------------------------------------------------------------
    // Creating a bot
    // ---------------------------------------------------------------------

    /// @notice Anyone may send it — our relayer does, and pays — and the token is minted to
    /// `creator`, who has signed nothing: the recipient is explicit for that reason. `_mint`, not
    /// `_safeMint`: no callback into the creator mid-create.
    ///
    /// `cfg` is the lines' site's set-up, as `SlotFactory` takes it, except what this overwrites
    /// whatever the caller passed: the treasury is the bot's new payee, pinned; open registration
    /// is off (seats are added by the holder, never by strangers); and the lines' metadata base is
    /// set here once the site's address exists.
    function createAgentFor(
        address creator,
        bytes32 spec,
        SlotSite.SiteConfig calldata cfg,
        bytes32[] calldata keys,
        uint256[] calldata floors
    ) external nonReentrant returns (uint256 tokenId, address site) {
        if (creator == address(0)) revert ZeroAddress();
        if (spec == bytes32(0)) revert NoSpec();
        if (!tokenAllowed[cfg.settlementToken]) revert TokenNotAllowed();
        tokenId = ++agentCount;
        address payee = Clones.clone(payeeImplementation);
        site = _createLines(payee, cfg, keys, floors);
        AgentPayee(payable(payee)).bind(site, tokenId);
        _agents[tokenId] = Agent({ site: site, payee: payee, creator: creator, agentId: _register(tokenId), spec: spec });
        tokenOfSite[site] = tokenId;
        _mint(creator, tokenId);
        _announce(tokenId);
    }

    function _createLines(
        address payee,
        SlotSite.SiteConfig calldata cfg,
        bytes32[] calldata keys,
        uint256[] calldata floors
    ) internal returns (address site) {
        SlotSite.SiteConfig memory pinned = cfg;
        pinned.treasury = payee;
        pinned.pinTreasury = true;
        pinned.openRegistration = false;
        pinned.baseTokenURI = "";
        site = slotFactory.createSiteFor(address(this), pinned, keys, floors);
        // Keys repeat across bots, so the base has to carry the site's own address, which does not
        // exist until the site does (`SlotFactory._create` initializes before it returns).
        SlotSite(payable(site)).setBaseTokenURI(string.concat(linesBase, LibString.toHexString(site), "/"));
    }

    function _register(uint256 tokenId) internal returns (uint256 agentId) {
        if (address(identityRegistry) != address(0)) {
            agentId = identityRegistry.register(string.concat(agentBase, tokenId.toString()));
        }
    }

    function _announce(uint256 tokenId) internal {
        Agent storage agent = _agents[tokenId];
        emit AgentCreated(agent.creator, tokenId, agent.site, agent.payee, agent.agentId, agent.spec, msg.sender);
    }

    /// @notice The ERC-8004 identity, minted here by `register`, and nothing else: this collection
    /// keeps each bot's identity for good and has no way to send one on.
    function onERC721Received(address, address, uint256, bytes calldata) external view returns (bytes4) {
        // With no registry this is `address(0)`, which no caller is: every mint is refused.
        if (msg.sender != address(identityRegistry)) revert NotRegistry();
        return this.onERC721Received.selector;
    }

    // ---------------------------------------------------------------------
    // The holder's powers over the bot's lines
    // ---------------------------------------------------------------------

    modifier onlyHolder(uint256 tokenId) {
        if (msg.sender != ownerOf(tokenId)) revert NotHolder();
        _;
    }

    /// @notice New seats, registered on the site, and `addition` — the spec file that names them —
    /// recorded after the bot's base spec. More seats shrink every line's share of the mind; that is
    /// the holder's to weigh.
    function addSeats(uint256 tokenId, bytes32 addition, bytes32[] calldata keys, uint256[] calldata floors)
        external
        onlyHolder(tokenId)
    {
        if (addition == bytes32(0)) revert NoSpec();
        if (keys.length == 0) revert NoSeats();
        SlotSite(payable(_agents[tokenId].site)).registerSlots(keys, floors);
        _additions[tokenId].push(addition);
        emit SeatsAdded(tokenId, addition, keys.length);
        emit MetadataUpdate(tokenId);
    }

    /// @notice Within the site's own floor policy: its step and cooldown still apply.
    function setFloor(uint256 tokenId, bytes32 key, uint256 floor) external onlyHolder(tokenId) {
        SlotSite(payable(_agents[tokenId].site)).setFloor(key, floor);
    }

    /// @notice Takes an unsold seat off sale or puts it back; no effect on a seat someone holds.
    function setAvailability(uint256 tokenId, bytes32[] calldata keys, bool available)
        external
        onlyHolder(tokenId)
    {
        SlotSite(payable(_agents[tokenId].site)).setAvailability(keys, available);
    }

    function setRentalTerms(uint256 tokenId, uint256 siteRentBps, uint64 maxRentalTerm, uint256 minRentBps)
        external
        onlyHolder(tokenId)
    {
        SlotSite(payable(_agents[tokenId].site)).setRentalTerms(siteRentBps, maxRentalTerm, minRentBps);
    }

    /// @notice The royalty marketplaces are asked to pay on a LINE's resale — to the bot's payee.
    function setLineRoyalty(uint256 tokenId, uint96 bps) external onlyHolder(tokenId) {
        SlotSite(payable(_agents[tokenId].site)).setRoyalty(bps);
    }

    // ---------------------------------------------------------------------
    // Anyone's
    // ---------------------------------------------------------------------

    /// @notice Pays toward a bot's running costs on a runner that credits `Funded` (§6). The tokens
    /// go straight to the protocol treasury: this holds nothing, credits nobody on chain and confers
    /// no right, so it takes no recipient. The payer pays the gas.
    function fund(uint256 tokenId, uint256 amount) external nonReentrant {
        if (!_exists(tokenId)) revert TokenDoesNotExist();
        if (amount == 0) revert NothingToFund();
        SlotSite site = SlotSite(payable(_agents[tokenId].site));
        IERC20(site.settlementToken()).safeTransferFrom(msg.sender, site.protocolTreasury(), amount);
        emit Funded(tokenId, msg.sender, amount);
    }

    /// @notice Tells marketplaces a bot's metadata changed. `SlotSite` cannot tell this collection
    /// when a line is bought or written, so a watcher pokes after it does.
    function poke(uint256 tokenId) external {
        if (!_exists(tokenId)) revert TokenDoesNotExist();
        emit MetadataUpdate(tokenId);
    }

    // ---------------------------------------------------------------------
    // The owner's one power
    // ---------------------------------------------------------------------

    function allowToken(address token, bool allowed) external onlyOwner {
        _allowToken(token, allowed);
    }

    /// @dev A bot settles in a token: its payee books by balance, which is the token's, never the
    /// native coin's (decided 2026-10-23).
    function _allowToken(address token, bool allowed) internal {
        if (token == address(0)) revert ZeroAddress();
        tokenAllowed[token] = allowed;
        emit TokenAllowed(token, allowed);
    }

    /// @dev The one-step transfer would let a mistyped address take the power; renouncing would end
    /// `allowToken` for good.
    function transferOwnership(address) public payable override {
        revert HandoverOnly();
    }

    function renounceOwnership() public payable override {
        revert HandoverOnly();
    }

    // ---------------------------------------------------------------------
    // Money follows the holder at the moment it arrives
    // ---------------------------------------------------------------------

    /// @dev Before the token moves, everything the bot has earned is booked to the holder it is
    /// leaving. Not on mint: a new bot has earned nothing.
    function _beforeTokenTransfer(address from, address, uint256 id) internal override {
        if (from != address(0)) AgentPayee(payable(_agents[id].payee)).book();
    }

    // ---------------------------------------------------------------------
    // Reads
    // ---------------------------------------------------------------------

    function agentOf(uint256 tokenId) external view returns (Agent memory) {
        return _agents[tokenId];
    }

    function additionsOf(uint256 tokenId) external view returns (bytes32[] memory) {
        return _additions[tokenId];
    }

    /// @notice How many seats the bot has, and how many someone holds.
    function seatsOf(uint256 tokenId) public view returns (uint256 total, uint256 sold) {
        SlotSite site = SlotSite(payable(_agents[tokenId].site));
        total = site.registeredSlotCount();
        bytes32[] memory keys = site.registeredSlotsPage(0, total);
        for (uint256 i = 0; i < keys.length; i++) {
            if (site.ownerOfOrZero(keys[i]) != address(0)) sold++;
        }
    }

    /// @notice A spec's IPFS address: `b` + base32 of the CIDv1 (raw, sha2-256) of `digest`.
    function cidOf(bytes32 digest) public pure returns (string memory) {
        return string.concat("b", _base32(abi.encodePacked(hex"01551220", digest)));
    }

    // ---------------------------------------------------------------------
    // ERC-721 metadata, computed on chain / ERC-2981
    // ---------------------------------------------------------------------

    function tokenURI(uint256 id) public view override returns (string memory) {
        if (!_exists(id)) revert TokenDoesNotExist();
        Agent storage agent = _agents[id];
        (uint256 total, uint256 sold) = seatsOf(id);
        string memory json = string.concat(
            '{"name":',
            LibString.escapeJSON(SlotSite(payable(agent.site)).name(), true),
            ',"description":"A bot whose mind is its lines: anyone can own a line of what it thinks, take one over, or rent one."',
            ',"image":',
            LibString.escapeJSON(string.concat(imageBase, id.toString()), true),
            ',"attributes":[{"trait_type":"Spec","value":"',
            cidOf(agent.spec),
            '"},{"trait_type":"Seats","value":',
            total.toString(),
            '},{"trait_type":"Seats held","value":',
            sold.toString(),
            '},{"trait_type":"Lines","value":"',
            LibString.toHexString(agent.site),
            '"}]}'
        );
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }

    function royaltyInfo(uint256 id, uint256 salePrice) external view returns (address, uint256) {
        return (_agents[id].creator, (salePrice * ROYALTY_BPS) / BPS_DENOMINATOR);
    }

    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return interfaceId == INTERFACE_ID_ERC2981 || interfaceId == INTERFACE_ID_ERC4906
            || super.supportsInterface(interfaceId);
    }

    /// @dev RFC 4648 lower-case, unpadded. The same encoder as `ImageBoardRenderer._base32`, which is
    /// deployed and verified and so cannot be shared by editing it; a test pins the two (and the SDK).
    function _base32(bytes memory data) internal pure returns (string memory) {
        bytes memory alphabet = "abcdefghijklmnopqrstuvwxyz234567";
        bytes memory out = new bytes((data.length * 8 + 4) / 5);
        uint256 buffer;
        uint256 bits;
        uint256 j;
        for (uint256 i = 0; i < data.length; i++) {
            buffer = (buffer << 8) | uint8(data[i]);
            bits += 8;
            while (bits >= 5) {
                bits -= 5;
                out[j++] = alphabet[(buffer >> bits) & 31];
            }
        }
        if (bits > 0) out[j] = alphabet[(buffer << (5 - bits)) & 31];
        return string(out);
    }
}
