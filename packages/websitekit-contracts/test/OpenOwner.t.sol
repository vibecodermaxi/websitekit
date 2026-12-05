// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Vm } from "forge-std/Vm.sol";
import { Ownable } from "solady/auth/Ownable.sol";

import { AgentCollection } from "../src/AgentCollection.sol";
import { Attestor } from "../src/Attestor.sol";
import { EscrowFactory } from "../src/EscrowFactory.sol";
import { EscrowVault } from "../src/EscrowVault.sol";
import { ImageBoard } from "../src/ImageBoard.sol";
import { ImageBoardCollection } from "../src/ImageBoardCollection.sol";
import { ImageBoardExtension } from "../src/ImageBoardExtension.sol";
import { ImageBoardRenderer } from "../src/ImageBoardRenderer.sol";
import { ImageBoardStorage } from "../src/ImageBoardStorage.sol";
import { EscrowParams, OpenOwner } from "../src/OpenOwner.sol";
import { SlotSite } from "../src/SlotSite.sol";
import { TestToken } from "../src/mocks/TestToken.sol";
import { AgentBase } from "./AgentBase.t.sol";

/// @notice `OpenOwner` against the three real contracts it owns, each deployed as on a chain and owned
/// by one operator wallet (`deployer`) until the handover in `setUp`.
contract OpenOwnerTest is AgentBase {
    EscrowFactory internal escrow;
    ImageBoardCollection internal images;
    OpenOwner internal open;
    TestToken internal pasted;

    address internal stranger = makeAddr("stranger");
    address internal seller = makeAddr("seller");

    bytes32 internal constant SECOND_SPEC = keccak256("a second character's spec");

    function setUp() public override {
        super.setUp();
        address[] memory tokens = new address[](1);
        tokens[0] = address(token);
        Attestor attestor = new Attestor(deployer, makeAddr("attestorKey"));
        escrow = new EscrowFactory(deployer, factory, address(attestor), _escrowParams(), tokens);
        images = new ImageBoardCollection(
            "Images", "IMG", deployer, address(_boardImplementation()), tokens, "data:application/json,{}"
        );

        open = new OpenOwner(deployer, address(escrow), address(images), address(collection));
        // Anyone may ask; only the operator can complete.
        vm.prank(stranger);
        open.requestHandovers();
        vm.startPrank(deployer);
        escrow.completeOwnershipHandover(address(open));
        images.completeOwnershipHandover(address(open));
        collection.completeOwnershipHandover(address(open));
        vm.stopPrank();

        pasted = new TestToken("Pasted", "PST", 6);
    }

    // -----------------------------------------------------------------
    // Allowing
    // -----------------------------------------------------------------

    function test_theHandoverMovesAllThree() public view {
        assertEq(escrow.owner(), address(open));
        assertEq(images.owner(), address(open));
        assertEq(collection.owner(), address(open));
        assertEq(open.owner(), deployer);
    }

    function test_anyoneAllowsATokenOnAllThree() public {
        vm.expectEmit(address(open));
        emit OpenOwner.Allowed(address(pasted), stranger);
        vm.prank(stranger);
        open.allow(address(pasted));

        assertTrue(escrow.tokenAllowed(address(pasted)));
        assertTrue(images.tokenAllowed(address(pasted)));
        assertTrue(collection.tokenAllowed(address(pasted)));
    }

    function test_allowRefusesAnAddressWithNoCode() public {
        address nothing = makeAddr("nothing");
        vm.expectRevert(OpenOwner.NotAContract.selector);
        open.allow(nothing);
        vm.expectRevert(OpenOwner.NotAContract.selector);
        open.allow(address(0));
        assertFalse(escrow.tokenAllowed(nothing));
    }

    /// The second call writes nothing and says nothing, and does not revert: a caller that loses a race
    /// to allow the same token is not refused.
    function test_allowingTwiceChangesNothing() public {
        open.allow(address(pasted));
        vm.recordLogs();
        vm.prank(stranger);
        open.allow(address(pasted));
        assertEq(vm.getRecordedLogs().length, 0);
    }

    /// A list handed on is passed over, not a reason to refuse the rest. Handed back, it is filled in,
    /// and a list that already has the token is left alone.
    function test_aListHandedOnIsPassedOverAndFilledInOnceBack() public {
        address wallet = makeAddr("wallet");
        vm.prank(wallet);
        images.requestOwnershipHandover();
        vm.prank(deployer);
        open.handOn(address(images), wallet);
        assertEq(images.owner(), wallet);

        vm.recordLogs();
        vm.prank(stranger);
        open.allow(address(pasted));
        assertEq(_count(vm.getRecordedLogs(), address(open), OpenOwner.Allowed.selector), 1);
        assertTrue(escrow.tokenAllowed(address(pasted)));
        assertTrue(collection.tokenAllowed(address(pasted)));
        assertFalse(images.tokenAllowed(address(pasted)));

        // The wallet allows a second token on its own list, then hands it back.
        TestToken second = new TestToken("Second", "SEC", 18);
        vm.prank(wallet);
        images.allowToken(address(second), true);
        vm.prank(stranger);
        open.requestHandovers();
        vm.prank(wallet);
        images.completeOwnershipHandover(address(open));

        vm.prank(stranger);
        open.allow(address(pasted));
        assertTrue(images.tokenAllowed(address(pasted)));

        vm.recordLogs();
        vm.prank(stranger);
        open.allow(address(second));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 listed = ImageBoardCollection.TokenAllowed.selector;
        assertEq(_count(logs, address(open), OpenOwner.Allowed.selector), 1);
        assertEq(_count(logs, address(images), listed), 0);
        assertEq(_count(logs, address(escrow), listed), 1);
        assertEq(_count(logs, address(collection), listed), 1);
    }

    /// The point of it: before `allow` each kind of board refuses the token, after it each is created in
    /// it, the bot's lines included.
    function test_newBoardsOfEveryKindSettleInAnAllowedToken() public {
        (bytes32[] memory keys, uint256[] memory floors) = _defaultSlots();
        SlotSite.SiteConfig memory page = _defaultConfig();
        page.settlementToken = address(pasted);
        bytes memory picture = abi.encode(_imageConfig(address(pasted)));
        SlotSite.SiteConfig memory bot = _botConfig();
        bot.settlementToken = address(pasted);

        vm.expectRevert(EscrowFactory.TokenNotAllowed.selector);
        escrow.createEscrowedSite(siteOwner, page, keys, floors);
        vm.expectRevert(ImageBoardCollection.TokenNotAllowed.selector);
        images.createBoardFor(seller, picture);
        vm.prank(relayer);
        vm.expectRevert(AgentCollection.TokenNotAllowed.selector);
        collection.createAgentFor(creator, SECOND_SPEC, bot, keys, floors);

        vm.prank(stranger);
        open.allow(address(pasted));

        (address pageSite,) = escrow.createEscrowedSite(siteOwner, page, keys, floors);
        assertEq(SlotSite(payable(pageSite)).settlementToken(), address(pasted));
        (address board,) = images.createBoardFor(seller, picture);
        assertEq(ImageBoard(board).settlementToken(), address(pasted));
        vm.prank(relayer);
        (, address botSite) = collection.createAgentFor(creator, SECOND_SPEC, bot, keys, floors);
        assertEq(SlotSite(payable(botSite)).settlementToken(), address(pasted));
    }

    // -----------------------------------------------------------------
    // The owner's powers
    // -----------------------------------------------------------------

    function test_onlyTheOwnerSetsTheEscrowPolicy() public {
        EscrowParams memory next =
            EscrowParams({ windowSecs: 7200, claimDelaySecs: 1800, minTransitionSecs: 1200, minBooking: 5 });
        vm.prank(stranger);
        vm.expectRevert(Ownable.Unauthorized.selector);
        open.setEscrowParams(next);

        vm.prank(deployer);
        open.setEscrowParams(next);
        (uint64 window, uint64 claimDelay, uint64 transition, uint128 minBooking) = escrow.params();
        assertEq(window, 7200);
        assertEq(claimDelay, 1800);
        assertEq(transition, 1200);
        assertEq(minBooking, 5);
    }

    function test_onlyTheOwnerSetsTheImplementation() public {
        address next = address(_boardImplementation());
        vm.prank(stranger);
        vm.expectRevert(Ownable.Unauthorized.selector);
        open.setImplementation(next);

        vm.prank(deployer);
        open.setImplementation(next);
        assertEq(images.implementation(), next);
    }

    /// A vault pays reserve only to its factory's owner, so once this contract owns the factory the
    /// operator's wallet cannot take reserve back directly and this is the only way.
    function test_reserveComesBackOnlyThroughThisContract() public {
        (bytes32[] memory keys, uint256[] memory floors) = _defaultSlots();
        (, address vaultAddr) = escrow.createEscrowedSite(siteOwner, _defaultConfig(), keys, floors);
        EscrowVault vault = EscrowVault(payable(vaultAddr));
        token.mint(keeper, 1000);
        vm.prank(keeper);
        token.approve(vaultAddr, 1000);
        vm.prank(keeper);
        vault.fundReserve(1000);

        vm.prank(deployer);
        vm.expectRevert(EscrowVault.NotReserveOwner.selector);
        vault.withdrawReserve(400, deployer);
        vm.prank(stranger);
        vm.expectRevert(Ownable.Unauthorized.selector);
        open.withdrawReserve(vaultAddr, 400, stranger);

        address back = makeAddr("reserveBack");
        vm.prank(deployer);
        open.withdrawReserve(vaultAddr, 400, back);
        assertEq(token.balanceOf(back), 400);
        assertEq(vault.reserve(), 600);
    }

    function test_handOnMovesOneContractToWhoeverAsked() public {
        address wallet = makeAddr("wallet");
        vm.prank(deployer);
        vm.expectRevert(Ownable.NoHandoverRequest.selector);
        open.handOn(address(escrow), wallet);

        vm.prank(wallet);
        escrow.requestOwnershipHandover();
        vm.prank(stranger);
        vm.expectRevert(Ownable.Unauthorized.selector);
        open.handOn(address(escrow), wallet);
        vm.prank(deployer);
        vm.expectRevert(OpenOwner.NotATarget.selector);
        open.handOn(address(pasted), wallet);

        vm.prank(deployer);
        open.handOn(address(escrow), wallet);
        assertEq(escrow.owner(), wallet);
        assertEq(images.owner(), address(open));
        assertEq(collection.owner(), address(open));
    }

    function test_ownershipOfThisContractMovesOnlyByHandover() public {
        address next = makeAddr("nextOperator");
        vm.prank(deployer);
        vm.expectRevert(OpenOwner.HandoverOnly.selector);
        open.transferOwnership(next);
        vm.prank(deployer);
        vm.expectRevert(OpenOwner.HandoverOnly.selector);
        open.renounceOwnership();

        vm.prank(next);
        open.requestOwnershipHandover();
        vm.prank(deployer);
        open.completeOwnershipHandover(next);
        assertEq(open.owner(), next);

        // The powers went with it.
        address impl = address(_boardImplementation());
        vm.prank(deployer);
        vm.expectRevert(Ownable.Unauthorized.selector);
        open.setImplementation(impl);
        vm.prank(next);
        open.setImplementation(impl);
        assertEq(images.implementation(), impl);
    }

    function test_constructorRefusesNoOwnerAndAnAddressWithNoCode() public {
        address nothing = makeAddr("nothing");
        vm.expectRevert(OpenOwner.ZeroAddress.selector);
        new OpenOwner(address(0), address(escrow), address(images), address(collection));
        vm.expectRevert(OpenOwner.NotAContract.selector);
        new OpenOwner(deployer, nothing, address(images), address(collection));
        vm.expectRevert(OpenOwner.NotAContract.selector);
        new OpenOwner(deployer, address(escrow), nothing, address(collection));
        vm.expectRevert(OpenOwner.NotAContract.selector);
        new OpenOwner(deployer, address(escrow), address(images), nothing);
    }

    // -----------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------

    function _escrowParams() internal pure returns (EscrowVault.Params memory) {
        return EscrowVault.Params({ windowSecs: 3600, claimDelaySecs: 900, minTransitionSecs: 600, minBooking: 1 });
    }

    function _boardImplementation() internal returns (ImageBoard) {
        ImageBoardRenderer renderer = new ImageBoardRenderer("https://example.com/i/boards/", "ipfs://bafypage/");
        return new ImageBoard(address(new ImageBoardExtension(500, protocolTreasury)), address(renderer));
    }

    /// The image suites' running example (`ImageBoardBase._config`), in `token_`.
    function _imageConfig(address token_) internal pure returns (ImageBoardStorage.Config memory cfg) {
        cfg.settlementToken = token_;
        cfg.width = 300;
        cfg.height = 671;
        cfg.cellSize = 10;
        cfg.cellPrice = 10_003;
        cfg.imageHash = 0xfe4f87951686e62398485bd0dbfc644c2aec3467729d139669483b20e58fcea3;
        cfg.sourceCid = hex"01551220a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
        cfg.name = "Test board";
        cfg.terms = ImageBoardStorage.Terms({
            takeBps: 14_000, payoutBps: 11_500, reversionBps: 9_700, maxReversionWeeks: 52, cooldownSecs: 3_600
        });
    }

    /// How many logs `emitter` wrote with `topic` first. `TokenAllowed` has one signature on all three
    /// lists, so the image collection's selector counts any of them.
    function _count(Vm.Log[] memory logs, address emitter, bytes32 topic) internal pure returns (uint256 n) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == emitter && logs[i].topics[0] == topic) n++;
        }
    }
}
