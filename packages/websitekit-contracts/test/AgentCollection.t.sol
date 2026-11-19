// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { ERC721 as OZERC721 } from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import { Ownable } from "solady/auth/Ownable.sol";
import { ERC721 } from "solady/tokens/ERC721.sol";
import { Base64 } from "solady/utils/Base64.sol";
import { LibString } from "solady/utils/LibString.sol";

import { AgentCollection, IAgentIdentityRegistry } from "../src/AgentCollection.sol";
import { AgentPayee } from "../src/AgentPayee.sol";
import { ImageBoardRenderer } from "../src/ImageBoardRenderer.sol";
import { SlotFactory } from "../src/SlotFactory.sol";
import { SlotSite } from "../src/SlotSite.sol";
import { AgentBase } from "./AgentBase.t.sol";

/// @notice Any other NFT, to show the collection refuses a safe transfer of one.
contract StrayNFT is OZERC721 {
    constructor() OZERC721("Stray", "STRAY") { }

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}

/// @notice `AGENT-SPEC.md` §2–§4 and §6–§7: creating a bot, the holder's powers and nobody else's,
/// `fund`, `poke`, metadata, the royalty and the owner's one power.
contract AgentCollectionTest is AgentBase {
    using LibString for uint256;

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
    event Funded(uint256 indexed tokenId, address indexed payer, uint256 amount);
    event MetadataUpdate(uint256 _tokenId);

    bytes32 internal constant ADDITION = keccak256("two more seats");

    // -----------------------------------------------------------------
    // Deploying
    // -----------------------------------------------------------------

    function test_theDeployerNamesTheCollectionAndItsAddresses() public view {
        assertEq(collection.name(), "Agents");
        assertEq(collection.symbol(), "AGENT");
        assertEq(collection.owner(), deployer);
        assertEq(collection.linesBase(), LINES_BASE);
        assertEq(collection.agentBase(), AGENT_BASE);
        assertEq(collection.imageBase(), IMAGE_BASE);
        assertEq(collection.contractURI(), "https://example.com/c");
        assertTrue(collection.tokenAllowed(address(token)));
        assertEq(AgentPayee(payable(collection.payeeImplementation())).collection(), address(collection));
    }

    function test_deployingRefusesNoOwnerNoFactoryNoNameAndTheNativeCoin() public {
        address[] memory none = new address[](0);
        IAgentIdentityRegistry reg = IAgentIdentityRegistry(address(registry));
        vm.expectRevert(AgentCollection.ZeroAddress.selector);
        new AgentCollection("A", "A", address(0), factory, reg, "", "", "", "", none);
        vm.expectRevert(AgentCollection.ZeroAddress.selector);
        new AgentCollection("A", "A", deployer, SlotFactory(address(0)), reg, "", "", "", "", none);
        vm.expectRevert(AgentCollection.EmptyName.selector);
        new AgentCollection("", "A", deployer, factory, reg, "", "", "", "", none);
        vm.expectRevert(AgentCollection.EmptyName.selector);
        new AgentCollection("A", "", deployer, factory, reg, "", "", "", "", none);
        address[] memory native = new address[](1);
        vm.expectRevert(AgentCollection.ZeroAddress.selector);
        new AgentCollection("A", "A", deployer, factory, reg, "", "", "", "", native);
    }

    // -----------------------------------------------------------------
    // Creating a bot
    // -----------------------------------------------------------------

    function test_theBotIsMintedToItsCreatorNotToWhoeverSentIt() public view {
        assertEq(collection.ownerOf(BOT), creator);
        assertEq(collection.balanceOf(relayer), 0);
        assertEq(collection.agentCount(), 1);
        AgentCollection.Agent memory agent = collection.agentOf(BOT);
        assertEq(agent.site, address(site));
        assertEq(agent.creator, creator);
        assertEq(agent.spec, SPEC);
        assertEq(collection.tokenOfSite(address(site)), BOT);
    }

    function test_theCollectionOwnsTheLinesAndPinsTheirMoneyToTheBotsPayee() public view {
        assertEq(site.owner(), address(collection));
        assertEq(site.treasury(), address(payee));
        assertTrue(site.treasuryPinned());
        assertEq(payee.site(), address(site));
        assertEq(payee.tokenId(), BOT);
        assertEq(payee.settlementToken(), address(token));
        assertEq(site.name(), "This Is Not A Person");
    }

    function test_whatTheCallerCannotChooseIsOverwritten() public {
        // `_botConfig` asks for its own treasury, unpinned, with open registration on.
        assertFalse(site.openRegistration());
        vm.expectRevert(SlotSite.TreasuryPinned.selector);
        vm.prank(address(collection));
        site.setTreasury(alice);
    }

    function test_theLinesMetadataCarriesTheSitesOwnAddress() public view {
        string memory base = string.concat(LINES_BASE, LibString.toHexString(address(site)), "/");
        assertEq(site.baseTokenURI(), base);
        uint256 id = uint256(HERO_HEADLINE);
        assertEq(site.tokenURI(id), string.concat(base, id.toString()));
    }

    function test_theBotIsRegisteredInErc8004AndTheCollectionKeepsTheIdentity() public view {
        uint256 agentId = collection.agentOf(BOT).agentId;
        // The registry's ids start at zero: the first bot's identity is id 0, a real one.
        assertEq(agentId, 0);
        assertEq(registry.ownerOf(agentId), address(collection));
        assertEq(registry.agentURIOf(agentId), string.concat(AGENT_BASE, "1"));
    }

    function test_creatingAnnouncesTheBotAndWhoSentIt() public {
        (bytes32[] memory keys, uint256[] memory floors) = _defaultSlots();
        vm.expectEmit(true, true, false, false, address(collection));
        emit AgentCreated(bob, 2, address(0), address(0), 1, SPEC, relayer);
        vm.prank(relayer);
        (uint256 id, address made) = collection.createAgentFor(bob, SPEC, _botConfig(), keys, floors);
        assertEq(id, 2);
        assertEq(collection.ownerOf(2), bob);
        assertEq(collection.agentOf(2).agentId, 1);
        assertTrue(made != address(site));
        assertTrue(collection.agentOf(2).payee != address(payee));
    }

    function test_creatingRefusesNoCreatorNoSpecAndATokenNotAllowed() public {
        (bytes32[] memory keys, uint256[] memory floors) = _defaultSlots();
        SlotSite.SiteConfig memory cfg = _botConfig();
        vm.expectRevert(AgentCollection.ZeroAddress.selector);
        collection.createAgentFor(address(0), SPEC, cfg, keys, floors);
        vm.expectRevert(AgentCollection.NoSpec.selector);
        collection.createAgentFor(bob, bytes32(0), cfg, keys, floors);
        cfg.settlementToken = address(0);
        vm.expectRevert(AgentCollection.TokenNotAllowed.selector);
        collection.createAgentFor(bob, SPEC, cfg, keys, floors);
        cfg.settlementToken = makeAddr("fakeDollar");
        vm.expectRevert(AgentCollection.TokenNotAllowed.selector);
        collection.createAgentFor(bob, SPEC, cfg, keys, floors);
    }

    function test_withNoRegistryABotIsCreatedUnregistered() public {
        AgentCollection bare = _collection(IAgentIdentityRegistry(address(0)));
        (bytes32[] memory keys, uint256[] memory floors) = _defaultSlots();
        (uint256 id,) = bare.createAgentFor(bob, SPEC, _botConfig(), keys, floors);
        assertEq(bare.ownerOf(id), bob);
        assertEq(bare.agentOf(id).agentId, 0);
        assertEq(registry.next(), 1);
    }

    function test_noOtherNftCanBeSafelySentToTheCollection() public {
        StrayNFT stray = new StrayNFT();
        stray.mint(alice, 7);
        vm.prank(alice);
        vm.expectRevert();
        stray.safeTransferFrom(alice, address(collection), 7);
        vm.expectRevert(AgentCollection.NotRegistry.selector);
        collection.onERC721Received(alice, alice, 7, "");
    }

    // -----------------------------------------------------------------
    // The holder's powers, and only the holder's
    // -----------------------------------------------------------------

    function _additionKeys() internal pure returns (bytes32[] memory keys) {
        keys = new bytes32[](2);
        keys[0] = keccak256("open.2");
        keys[1] = keccak256("open.3");
    }

    function _additionFloors() internal view returns (uint256[] memory floors) {
        floors = new uint256[](2);
        floors[0] = _floor();
        floors[1] = _floor();
    }

    function test_theHolderAddsSeatsWithTheirSpec() public {
        vm.expectEmit(true, false, false, true, address(collection));
        emit SeatsAdded(BOT, ADDITION, 2);
        vm.expectEmit(false, false, false, true, address(collection));
        emit MetadataUpdate(BOT);
        vm.prank(creator);
        collection.addSeats(BOT, ADDITION, _additionKeys(), _additionFloors());
        assertEq(site.registeredSlotCount(), 5);
        bytes32[] memory additions = collection.additionsOf(BOT);
        assertEq(additions.length, 1);
        assertEq(additions[0], ADDITION);
    }

    function test_addingSeatsRefusesNoSpecAndNoSeats() public {
        vm.startPrank(creator);
        vm.expectRevert(AgentCollection.NoSpec.selector);
        collection.addSeats(BOT, bytes32(0), _additionKeys(), _additionFloors());
        vm.expectRevert(AgentCollection.NoSeats.selector);
        collection.addSeats(BOT, ADDITION, new bytes32[](0), new uint256[](0));
        vm.stopPrank();
    }

    function test_theHolderSetsFloorsAvailabilityRentalTermsAndTheLinesRoyalty() public {
        vm.startPrank(creator);
        vm.warp(block.timestamp + FLOOR_CHANGE_COOLDOWN);
        collection.setFloor(BOT, HERO_HEADLINE, (_floor() * 11) / 10);
        collection.setAvailability(BOT, _keys(HERO_IMAGE), false);
        collection.setRentalTerms(BOT, 1_500, 14 days, 50);
        collection.setLineRoyalty(BOT, 250);
        vm.stopPrank();
        assertEq(site.slotOf(HERO_HEADLINE).basePrice, (_floor() * 11) / 10);
        assertFalse(site.slotOf(HERO_IMAGE).available);
        assertEq(site.siteRentBps(), 1_500);
        assertEq(site.maxRentalTerm(), 14 days);
        assertEq(site.minRentBps(), 50);
        (address to, uint256 royalty) = site.royaltyInfo(0, 10_000);
        assertEq(to, address(payee));
        assertEq(royalty, 250);
    }

    function test_aFloorStaysWithinTheSitesOwnPolicy() public {
        vm.startPrank(creator);
        // Inside the cooldown that started at registration.
        vm.expectRevert(SlotSite.FloorCooldownActive.selector);
        collection.setFloor(BOT, HERO_HEADLINE, (_floor() * 11) / 10);
        vm.warp(block.timestamp + FLOOR_CHANGE_COOLDOWN);
        // Past the step the site allows.
        vm.expectRevert(SlotSite.FloorDeltaTooLarge.selector);
        collection.setFloor(BOT, HERO_HEADLINE, _floor() * 2);
        vm.stopPrank();
    }

    function test_nobodyButTheHolderHasThePowers_notEvenAnApprovedOperator() public {
        vm.prank(creator);
        collection.setApprovalForAll(alice, true);
        address[3] memory strangers = [alice, bob, deployer];
        for (uint256 i = 0; i < strangers.length; i++) {
            vm.startPrank(strangers[i]);
            vm.expectRevert(AgentCollection.NotHolder.selector);
            collection.addSeats(BOT, ADDITION, _additionKeys(), _additionFloors());
            vm.expectRevert(AgentCollection.NotHolder.selector);
            collection.setFloor(BOT, HERO_HEADLINE, _floor());
            vm.expectRevert(AgentCollection.NotHolder.selector);
            collection.setAvailability(BOT, _keys(HERO_IMAGE), false);
            vm.expectRevert(AgentCollection.NotHolder.selector);
            collection.setRentalTerms(BOT, 1_500, 14 days, 50);
            vm.expectRevert(AgentCollection.NotHolder.selector);
            collection.setLineRoyalty(BOT, 250);
            vm.stopPrank();
        }
    }

    function test_thePowersMoveWithTheToken() public {
        vm.prank(creator);
        collection.transferFrom(creator, bob, BOT);
        vm.prank(creator);
        vm.expectRevert(AgentCollection.NotHolder.selector);
        collection.setLineRoyalty(BOT, 250);
        vm.prank(bob);
        collection.setLineRoyalty(BOT, 250);
        (, uint256 royalty) = site.royaltyInfo(0, 10_000);
        assertEq(royalty, 250);
    }

    function test_theHolderHoldsNoSwitchOverTheLines() public {
        // The site's owner is the collection, which has no path to these; the holder is not the owner.
        vm.startPrank(creator);
        vm.expectRevert(Ownable.Unauthorized.selector);
        site.setPaused(true);
        vm.expectRevert(Ownable.Unauthorized.selector);
        site.setBaseTokenURI("https://elsewhere.example/");
        vm.expectRevert(Ownable.Unauthorized.selector);
        site.withdrawTreasury(0);
        vm.stopPrank();
    }

    // -----------------------------------------------------------------
    // fund and poke
    // -----------------------------------------------------------------

    function test_fundingPaysTheProtocolTreasuryAndCreditsNobodyOnChain() public {
        uint256 before = token.balanceOf(protocolTreasury);
        vm.expectEmit(true, true, false, true, address(collection));
        emit Funded(BOT, carol, 3e6);
        vm.prank(carol);
        collection.fund(BOT, 3e6);
        assertEq(token.balanceOf(protocolTreasury) - before, 3e6);
        assertEq(token.balanceOf(address(collection)), 0);
        assertEq(token.balanceOf(address(payee)), 0);
    }

    function test_fundingRefusesABotThatDoesNotExistAndNothing() public {
        vm.prank(carol);
        vm.expectRevert(ERC721.TokenDoesNotExist.selector);
        collection.fund(2, 1e6);
        vm.prank(carol);
        vm.expectRevert(AgentCollection.NothingToFund.selector);
        collection.fund(BOT, 0);
    }

    function test_anyoneMayPokeAnExistingBot() public {
        vm.expectEmit(false, false, false, true, address(collection));
        emit MetadataUpdate(BOT);
        vm.prank(carol);
        collection.poke(BOT);
        vm.expectRevert(ERC721.TokenDoesNotExist.selector);
        collection.poke(2);
    }

    // -----------------------------------------------------------------
    // Metadata, computed on chain
    // -----------------------------------------------------------------

    function _json(uint256 id) internal view returns (string memory) {
        string memory uri = collection.tokenURI(id);
        string memory prefix = "data:application/json;base64,";
        assertTrue(LibString.startsWith(uri, prefix));
        return string(Base64.decode(LibString.slice(uri, bytes(prefix).length)));
    }

    function test_metadataNamesTheBotItsSpecAndHowManySeatsAreHeld() public {
        _claim(alice, HERO_HEADLINE);
        string memory json = _json(BOT);
        assertTrue(LibString.contains(json, '"name":"This Is Not A Person"'));
        assertTrue(LibString.contains(json, string.concat('"image":"', IMAGE_BASE, '1"')));
        assertTrue(
            LibString.contains(json, string.concat('{"trait_type":"Spec","value":"', collection.cidOf(SPEC), '"}'))
        );
        assertTrue(LibString.contains(json, '{"trait_type":"Seats","value":3}'));
        assertTrue(LibString.contains(json, '{"trait_type":"Seats held","value":1}'));
        assertTrue(LibString.contains(json, LibString.toHexString(address(site))));
        (uint256 total, uint256 sold) = collection.seatsOf(BOT);
        assertEq(total, 3);
        assertEq(sold, 1);
    }

    function test_aNameThatWouldBreakTheJsonIsEscaped() public {
        SlotSite.SiteConfig memory cfg = _botConfig();
        cfg.name = 'Mind "quoted" \\ back';
        (bytes32[] memory keys, uint256[] memory floors) = _defaultSlots();
        (uint256 id,) = collection.createAgentFor(bob, SPEC, cfg, keys, floors);
        assertTrue(LibString.contains(_json(id), '"name":"Mind \\"quoted\\" \\\\ back"'));
    }

    function test_metadataRefusesABotThatDoesNotExist() public {
        vm.expectRevert(ERC721.TokenDoesNotExist.selector);
        collection.tokenURI(2);
    }

    /// The spec's address three ways that must agree: here, the image-board renderer (deployed and
    /// verified, so its encoder cannot be shared by editing it) and the SDK's `contentHashToCid`,
    /// through `test/fixtures/raw-cids.json`, which the SDK's own test asserts from its end.
    function test_aSpecsAddressIsItsRawCid_asTheRendererAndTheSdkWriteIt() public {
        ImageBoardRenderer renderer = new ImageBoardRenderer("", "");
        // Forge decodes a JSON object's keys in alphabetical order: `cid`, then `digest`.
        CidVector[] memory vectors =
            abi.decode(vm.parseJson(vm.readFile("test/fixtures/raw-cids.json"), ".vectors"), (CidVector[]));
        assertGt(vectors.length, 0);
        for (uint256 i = 0; i < vectors.length; i++) {
            string memory ours = collection.cidOf(vectors[i].digest);
            assertEq(ours, vectors[i].cid);
            assertEq(ours, renderer.cidOf(abi.encodePacked(hex"01551220", vectors[i].digest)));
        }
    }

    struct CidVector {
        string cid;
        bytes32 digest;
    }

    // -----------------------------------------------------------------
    // Royalty, interfaces, ownership
    // -----------------------------------------------------------------

    function test_theCreatorIsPaidFivePercentOfAResaleWhoeverHoldsTheBot() public {
        vm.prank(creator);
        collection.transferFrom(creator, bob, BOT);
        (address to, uint256 amount) = collection.royaltyInfo(BOT, 1_000e6);
        assertEq(to, creator);
        assertEq(amount, 50e6);
    }

    function test_itAnswersErc721Erc2981AndErc4906() public view {
        assertTrue(collection.supportsInterface(0x80ac58cd));
        assertTrue(collection.supportsInterface(0x2a55205a));
        assertTrue(collection.supportsInterface(0x49064906));
        assertFalse(collection.supportsInterface(0xffffffff));
    }

    function test_onlyTheOwnerAllowsTokensAndNeverTheNativeCoin() public {
        address fake = makeAddr("fakeDollar");
        vm.prank(alice);
        vm.expectRevert(Ownable.Unauthorized.selector);
        collection.allowToken(fake, true);
        vm.prank(deployer);
        collection.allowToken(fake, true);
        assertTrue(collection.tokenAllowed(fake));
        vm.prank(deployer);
        vm.expectRevert(AgentCollection.ZeroAddress.selector);
        collection.allowToken(address(0), true);
    }

    function test_ownershipMovesOnlyByTheHandover() public {
        vm.startPrank(deployer);
        vm.expectRevert(AgentCollection.HandoverOnly.selector);
        collection.transferOwnership(alice);
        vm.expectRevert(AgentCollection.HandoverOnly.selector);
        collection.renounceOwnership();
        vm.stopPrank();
        vm.prank(alice);
        collection.requestOwnershipHandover();
        vm.prank(deployer);
        collection.completeOwnershipHandover(alice);
        assertEq(collection.owner(), alice);
    }
}
