// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { ERC721 as OZERC721 } from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

import { AgentCollection, IAgentIdentityRegistry } from "../src/AgentCollection.sol";
import { AgentPayee } from "../src/AgentPayee.sol";
import { SlotFactory } from "../src/SlotFactory.sol";
import { SlotSite } from "../src/SlotSite.sol";
import { SlotSiteBase } from "./SlotSiteBase.t.sol";

/// @notice The ERC-8004 Identity Registry as the live one behaves where it matters here: `register`
/// SAFE-mints the identity to its caller (measured on 46630, 2026-10-23: a contract without
/// `onERC721Received` is refused `ERC721InvalidReceiver`). Ids start at zero, so an id of zero is a
/// real registration.
contract MockIdentityRegistry is OZERC721 {
    uint256 public next;
    mapping(uint256 => string) public agentURIOf;

    constructor() OZERC721("AgentIdentity", "AGENT") { }

    function register(string calldata agentURI) external returns (uint256 agentId) {
        agentId = next++;
        agentURIOf[agentId] = agentURI;
        _safeMint(msg.sender, agentId);
    }
}

/// @notice A bot made through the collection on the same `SlotSite`/`SlotFactory` the page tests
/// use, settled in the 6-decimal mock dollar. `site` is the first bot's lines; `payee` its treasury.
abstract contract AgentBase is SlotSiteBase {
    AgentCollection internal collection;
    MockIdentityRegistry internal registry;
    AgentPayee internal payee;

    address internal deployer = makeAddr("collectionOwner");
    address internal creator = makeAddr("creator");
    address internal relayer = makeAddr("relayer");

    // keccak256, not sha256: sha256 is a precompile CALL, and a constant is evaluated where it is used,
    // so in an argument list it would spend the `vm.prank` meant for the call. Any 32 bytes stand in.
    bytes32 internal constant SPEC = keccak256("the character's spec");
    string internal constant LINES_BASE = "https://example.com/v1/lines/";
    string internal constant AGENT_BASE = "https://example.com/v1/agents/";
    string internal constant IMAGE_BASE = "https://example.com/v1/agents/image/";

    uint256 internal constant BOT = 1;

    function USE_TOKEN() internal pure override returns (bool) {
        return true;
    }

    function setUp() public virtual override {
        super.setUp();
        registry = new MockIdentityRegistry();
        collection = _collection(IAgentIdentityRegistry(address(registry)));
        site = SlotSite(payable(_createBot(creator)));
        payee = AgentPayee(payable(collection.agentOf(BOT).payee));

        address[6] memory funded = [alice, bob, carol, advertiser, keeper, creator];
        for (uint256 i = 0; i < funded.length; i++) {
            token.mint(funded[i], 1_000_000e6);
            vm.prank(funded[i]);
            token.approve(address(site), type(uint256).max);
            vm.prank(funded[i]);
            token.approve(address(collection), type(uint256).max);
        }
    }

    function _collection(IAgentIdentityRegistry registry_) internal returns (AgentCollection) {
        address[] memory tokens = new address[](1);
        tokens[0] = address(token);
        return new AgentCollection(
            "Agents",
            "AGENT",
            deployer,
            factory,
            registry_,
            LINES_BASE,
            AGENT_BASE,
            IMAGE_BASE,
            "https://example.com/c",
            tokens
        );
    }

    /// @notice The page tests' set-up, with what the collection overwrites set to the opposite, so
    /// a test can see it overwritten: a treasury of the caller's, unpinned, open registration on.
    function _botConfig() internal view returns (SlotSite.SiteConfig memory cfg) {
        cfg = _defaultConfig();
        cfg.name = "This Is Not A Person";
        cfg.symbol = "MIND";
        cfg.baseTokenURI = "https://elsewhere.example/";
        cfg.treasury = siteTreasury;
        cfg.pinTreasury = false;
        cfg.openRegistration = true;
        cfg.defaultFloor = _floor();
    }

    function _createBot(address for_) internal returns (address created) {
        (bytes32[] memory keys, uint256[] memory floors) = _defaultSlots();
        vm.prank(relayer);
        (, created) = collection.createAgentFor(for_, SPEC, _botConfig(), keys, floors);
    }
}
