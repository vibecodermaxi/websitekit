// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { ImageBoardBase } from "./ImageBoardBase.t.sol";
import { ImageBoard } from "../src/ImageBoard.sol";
import { ImageBoardStorage } from "../src/ImageBoardStorage.sol";
import { Attestor } from "../src/Attestor.sol";
import { BoardClaims, IBoardsCollection, IAttestorRegistry } from "../src/BoardClaims.sol";
import { FeeToken } from "../src/mocks/FeeToken.sol";
import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import { ReentrancyGuardTransient } from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// A token whose every transfer calls back into a claims contract once, to claim a second board
/// while the first claim's money is moving.
contract ReenteringToken is ERC20 {
    BoardClaims public target;
    address public board;
    address public to;
    uint256 public deadline;
    bytes public signature;
    bool public armed;

    constructor() ERC20("Reentering", "RE") { }

    function mint(address account, uint256 amount) external {
        _mint(account, amount);
    }

    function arm(BoardClaims target_, address board_, address to_, uint256 deadline_, bytes calldata signature_)
        external
    {
        (target, board, to, deadline, signature, armed) = (target_, board_, to_, deadline_, signature_, true);
    }

    function _update(address from, address to_, uint256 value) internal override {
        super._update(from, to_, value);
        if (armed && from != address(0) && to_ != address(0)) {
            armed = false;
            target.claim(board, to, deadline, signature);
        }
    }
}

contract BoardClaimsTest is ImageBoardBase {
    uint256 internal keyPk = 0xC1A1;
    address internal key = vm.addr(keyPk);
    address internal deployer = makeAddr("deployer");
    address internal sender = makeAddr("sender");
    address internal operator = makeAddr("operator");

    Attestor internal registry;
    BoardClaims internal claims;
    ImageBoard internal held;

    function setUp() public override {
        super.setUp();
        registry = new Attestor(operator, key);
        claims =
            new BoardClaims(operator, IBoardsCollection(address(collection)), IAttestorRegistry(address(registry)));
        held = _createFor(address(claims), address(usd));
        vm.prank(alice);
        usd.approve(address(held), type(uint256).max);
    }

    function _createFor(address seller_, address token) internal returns (ImageBoard) {
        ImageBoardStorage.Config memory cfg = _config(250, 250, 10);
        cfg.settlementToken = token;
        (address b,) = collection.createBoardFor(seller_, abi.encode(cfg));
        return ImageBoard(b);
    }

    function _sign(uint256 pk, address board_, address to, uint256 deadline) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, claims.claimDigest(board_, to, deadline));
        return abi.encodePacked(r, s, v);
    }

    function _buyOn(ImageBoard b, address payer, uint16 col) internal {
        vm.prank(payer);
        b.buyBlocks(payer, _one(col, 0, 2, 2), type(uint256).max, block.timestamp);
    }

    function _tokenOf(ImageBoard b) internal view returns (uint256) {
        return collection.tokenOfBoard(address(b));
    }

    // -----------------------------------------------------------------
    // A board made for nobody yet
    // -----------------------------------------------------------------

    function test_heldBoardIsCreditedToTheContract() public {
        _buyOn(held, alice, 0);
        assertEq(collection.ownerOf(_tokenOf(held)), address(claims));
        assertGt(held.pendingWithdrawals(address(claims)), 0);
        // Nothing moves until a claim.
        assertEq(usd.balanceOf(address(claims)), 0);
    }

    // -----------------------------------------------------------------
    // Claiming
    // -----------------------------------------------------------------

    function test_claimHandsTheBoardAndEveryCreditToTheRecipient() public {
        _buyOn(held, alice, 0);
        _buyOn(held, alice, 4);
        uint256 credit = held.pendingWithdrawals(address(claims));
        uint256 protocolBefore = held.pendingWithdrawals(protocol);
        uint256 boardBalance = usd.balanceOf(address(held));
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(held), deployer, deadline);

        uint256 deployerBefore = usd.balanceOf(deployer);
        uint256 senderBefore = usd.balanceOf(sender);
        vm.prank(sender);
        claims.claim(address(held), deployer, deadline, sig);

        assertEq(collection.ownerOf(_tokenOf(held)), deployer);
        assertEq(usd.balanceOf(deployer) - deployerBefore, credit);
        assertEq(usd.balanceOf(sender), senderBefore);
        assertEq(usd.balanceOf(address(claims)), 0);
        assertEq(held.pendingWithdrawals(address(claims)), 0);
        assertEq(usd.balanceOf(address(held)), boardBalance - credit);
        // Nobody else's credit moved.
        assertEq(held.pendingWithdrawals(protocol), protocolBefore);
        assertTrue(claims.claimed(address(held)));
    }

    function test_claimEmitsWhatArrived() public {
        _buyOn(held, alice, 0);
        uint256 credit = held.pendingWithdrawals(address(claims));
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(held), deployer, deadline);
        vm.expectEmit(address(claims));
        emit BoardClaims.Claimed(address(held), _tokenOf(held), deployer, address(usd), credit);
        claims.claim(address(held), deployer, deadline, sig);
    }

    function test_salesAfterAClaimAreCreditedToTheRecipient() public {
        uint256 deadline = block.timestamp + 1 hours;
        claims.claim(address(held), deployer, deadline, _sign(keyPk, address(held), deployer, deadline));
        _buyOn(held, alice, 0);
        assertGt(held.pendingWithdrawals(deployer), 0);
        assertEq(held.pendingWithdrawals(address(claims)), 0);
    }

    function test_aBoardWithNoSalesIsClaimedWithNothingToForward() public {
        uint256 deadline = block.timestamp + 1 hours;
        vm.expectEmit(address(claims));
        emit BoardClaims.Claimed(address(held), _tokenOf(held), deployer, address(usd), 0);
        claims.claim(address(held), deployer, deadline, _sign(keyPk, address(held), deployer, deadline));
        assertEq(collection.ownerOf(_tokenOf(held)), deployer);
        assertEq(usd.balanceOf(deployer), 0);
    }

    function test_strayMoneyHereIsNotPartOfAClaim() public {
        _buyOn(held, alice, 0);
        uint256 credit = held.pendingWithdrawals(address(claims));
        usd.mint(address(claims), 7);
        uint256 deadline = block.timestamp + 1 hours;
        claims.claim(address(held), deployer, deadline, _sign(keyPk, address(held), deployer, deadline));
        assertEq(usd.balanceOf(deployer), credit);
        assertEq(usd.balanceOf(address(claims)), 7);
    }

    function test_feeTokenForwardsWhatArrived() public {
        FeeToken fee = new FeeToken("Fee", "FEE", 18, 100);
        collection.allowToken(address(fee), true);
        ImageBoard b = _createFor(address(claims), address(fee));
        fee.mint(alice, 1e24);
        vm.prank(alice);
        fee.approve(address(b), type(uint256).max);
        _buyOn(b, alice, 0);
        uint256 credit = b.pendingWithdrawals(address(claims));
        uint256 arrived = credit - credit * 100 / 10_000;
        uint256 deadline = block.timestamp + 1 hours;
        vm.expectEmit(address(claims));
        emit BoardClaims.Claimed(address(b), _tokenOf(b), deployer, address(fee), arrived);
        claims.claim(address(b), deployer, deadline, _sign(keyPk, address(b), deployer, deadline));
        assertEq(fee.balanceOf(deployer), arrived - arrived * 100 / 10_000);
        assertEq(fee.balanceOf(address(claims)), 0);
    }

    // -----------------------------------------------------------------
    // Refusals
    // -----------------------------------------------------------------

    function test_refusesAnotherKeysSignature() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(0xBAD, address(held), deployer, deadline);
        vm.expectRevert(BoardClaims.BadSignature.selector);
        claims.claim(address(held), deployer, deadline, sig);
    }

    function test_refusesASignatureForAnotherRecipient() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(held), deployer, deadline);
        vm.expectRevert(BoardClaims.BadSignature.selector);
        claims.claim(address(held), sender, deadline, sig);
    }

    function test_refusesASignatureForAnotherBoard() public {
        ImageBoard other = _createFor(address(claims), address(usd));
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(other), deployer, deadline);
        vm.expectRevert(BoardClaims.BadSignature.selector);
        claims.claim(address(held), deployer, deadline, sig);
    }

    function test_refusesASignatureForAnotherDeadline() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(held), deployer, deadline);
        vm.expectRevert(BoardClaims.BadSignature.selector);
        claims.claim(address(held), deployer, deadline + 1, sig);
    }

    function test_refusesAfterTheDeadline() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(held), deployer, deadline);
        vm.warp(deadline + 1);
        vm.expectRevert(BoardClaims.Expired.selector);
        claims.claim(address(held), deployer, deadline, sig);
    }

    function test_acceptsAtTheDeadline() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(held), deployer, deadline);
        vm.warp(deadline);
        claims.claim(address(held), deployer, deadline, sig);
        assertEq(collection.ownerOf(_tokenOf(held)), deployer);
    }

    function test_refusesAZeroRecipient() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(held), address(0), deadline);
        vm.expectRevert(BoardClaims.ZeroAddress.selector);
        claims.claim(address(held), address(0), deadline, sig);
    }

    function test_aRotatedKeyRetiresTheOldOnesSignatures() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(held), deployer, deadline);
        vm.prank(operator);
        registry.setAttestor(vm.addr(0xBEEF));
        vm.expectRevert(BoardClaims.BadSignature.selector);
        claims.claim(address(held), deployer, deadline, sig);
    }

    function test_noKeyMeansNoClaim() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(held), deployer, deadline);
        vm.prank(operator);
        registry.setAttestor(address(0));
        vm.expectRevert(BoardClaims.NoKey.selector);
        claims.claim(address(held), deployer, deadline, sig);
    }

    function test_aBoardIsClaimedOnce() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(held), deployer, deadline);
        claims.claim(address(held), deployer, deadline, sig);
        vm.expectRevert(BoardClaims.AlreadyClaimed.selector);
        claims.claim(address(held), deployer, deadline, sig);
    }

    function test_aBoardReturnedLaterCannotBeClaimedAgain() public {
        uint256 deadline = block.timestamp + 1 hours;
        claims.claim(address(held), deployer, deadline, _sign(keyPk, address(held), deployer, deadline));
        uint256 tokenId = _tokenOf(held);
        vm.prank(deployer);
        collection.transferFrom(deployer, address(claims), tokenId);
        bytes memory again = _sign(keyPk, address(held), sender, deadline);
        vm.expectRevert(BoardClaims.AlreadyClaimed.selector);
        claims.claim(address(held), sender, deadline, again);
    }

    function test_refusesABoardItDoesNotHold() public {
        // `board` from the base was created for `seller`.
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(board), deployer, deadline);
        vm.expectRevert(BoardClaims.NotHeld.selector);
        claims.claim(address(board), deployer, deadline, sig);
    }

    function test_refusesAnAddressThatIsNotABoard() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(keyPk, address(usd), deployer, deadline);
        vm.expectRevert(BoardClaims.NotABoard.selector);
        claims.claim(address(usd), deployer, deadline, sig);
    }

    function test_aTokenCannotReenterAClaim() public {
        ReenteringToken re = new ReenteringToken();
        collection.allowToken(address(re), true);
        ImageBoard first = _createFor(address(claims), address(re));
        ImageBoard second = _createFor(address(claims), address(re));
        re.mint(alice, 1e24);
        vm.startPrank(alice);
        re.approve(address(first), type(uint256).max);
        re.approve(address(second), type(uint256).max);
        vm.stopPrank();
        _buyOn(first, alice, 0);
        _buyOn(second, alice, 0);
        uint256 deadline = block.timestamp + 1 hours;
        re.arm(claims, address(second), sender, deadline, _sign(keyPk, address(second), sender, deadline));
        bytes memory sig = _sign(keyPk, address(first), deployer, deadline);
        vm.expectRevert(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
        claims.claim(address(first), deployer, deadline, sig);
    }

    // -----------------------------------------------------------------
    // The owner's one power
    // -----------------------------------------------------------------

    function test_ownerSweepsEthItHolds() public {
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(claims).call{ value: 1 ether }("");
        assertTrue(ok);
        vm.prank(operator);
        claims.sweep(address(0), deployer, 1 ether);
        assertEq(deployer.balance, 1 ether);
    }

    function test_ownerSweepsATokenItHolds() public {
        usd.mint(address(claims), 7);
        vm.prank(operator);
        claims.sweep(address(usd), deployer, 7);
        assertEq(usd.balanceOf(deployer), 7);
    }

    function test_sweepCannotTouchACreditStillOnTheBoard() public {
        _buyOn(held, alice, 0);
        vm.prank(operator);
        vm.expectRevert();
        claims.sweep(address(usd), operator, 1);
    }

    function test_sweepCannotMoveABoard() public {
        uint256 tokenId = _tokenOf(held);
        vm.prank(operator);
        vm.expectRevert();
        claims.sweep(address(collection), operator, tokenId);
        assertEq(collection.ownerOf(tokenId), address(claims));
    }

    function test_onlyTheOwnerSweeps() public {
        usd.mint(address(claims), 7);
        vm.prank(sender);
        vm.expectRevert();
        claims.sweep(address(usd), sender, 7);
    }

    function test_ownershipMovesOnlyByHandover() public {
        vm.startPrank(operator);
        vm.expectRevert(BoardClaims.HandoverOnly.selector);
        claims.transferOwnership(sender);
        vm.expectRevert(BoardClaims.HandoverOnly.selector);
        claims.renounceOwnership();
        vm.stopPrank();
    }
}
