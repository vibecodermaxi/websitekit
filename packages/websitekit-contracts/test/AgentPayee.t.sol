// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { AgentPayee } from "../src/AgentPayee.sol";
import { SlotSite } from "../src/SlotSite.sol";
import { AgentBase } from "./AgentBase.t.sol";
import { MockToken } from "./SlotSiteBase.t.sol";

/// @notice `AGENT-SPEC.md` §5: a bot's money goes to whoever holds the bot when it arrives. Every
/// test measures money across the call that moves it, because a ledger that agrees with itself is
/// not money reaching the right party.
contract AgentPayeeTest is AgentBase {
    event Booked(address indexed asset, address indexed holder, uint256 amount);

    /// The creator's cut of a first sale, as the site holds it before any sweep.
    function _sale(address buyer, bytes32 key) internal returns (uint256 cut) {
        uint256 before = site.treasuryBalance();
        _claim(buyer, key);
        cut = site.treasuryBalance() - before;
        assertGt(cut, 0);
    }

    function _withdraw(address asset, address account) internal returns (uint256 paid) {
        uint256 before = asset == address(0) ? account.balance : token.balanceOf(account);
        payee.withdrawFor(asset, account);
        paid = (asset == address(0) ? account.balance : token.balanceOf(account)) - before;
    }

    // -----------------------------------------------------------------
    // Booking
    // -----------------------------------------------------------------

    function test_bookingSweepsTheSiteAndCreditsTheHolder() public {
        uint256 cut = _sale(alice, HERO_HEADLINE);
        vm.expectEmit(true, true, false, true, address(payee));
        emit Booked(address(token), creator, cut);
        vm.prank(keeper);
        payee.book();
        assertEq(site.treasuryBalance(), 0);
        assertEq(payee.pending(address(token), creator), cut);
        assertEq(payee.unbooked(address(token)), 0);
        assertEq(_withdraw(address(token), creator), cut);
        assertEq(payee.pendingTotal(address(token)), 0);
    }

    function test_theRentShareArrivesTheSameWay() public {
        _claim(alice, HERO_HEADLINE);
        vm.prank(keeper);
        payee.book();
        uint256 credited = payee.pending(address(token), creator);
        _list(alice, HERO_HEADLINE, _fairRatePerDay(HERO_HEADLINE), 7 days);
        _rent(advertiser, HERO_HEADLINE, 2 days);
        uint256 share = site.treasuryBalance();
        assertGt(share, 0);
        payee.book();
        assertEq(payee.pending(address(token), creator) - credited, share);
        assertEq(site.treasuryBalance(), 0);
    }

    function test_bookingNothingDoesNothingAndNeverReverts() public {
        payee.book();
        (address holder, uint256 amount) = payee.bookAsset(address(token));
        assertEq(holder, address(0));
        assertEq(amount, 0);
        assertEq(payee.pendingTotal(address(token)), 0);
    }

    function test_withdrawingNothingIsRefused() public {
        vm.expectRevert(AgentPayee.NothingToWithdraw.selector);
        payee.withdrawFor(address(token), creator);
    }

    function test_onlyTheCollectionBindsAPayee_andOnlyOnce() public {
        vm.expectRevert(AgentPayee.NotCollection.selector);
        payee.bind(address(site), 9);
        vm.prank(address(collection));
        vm.expectRevert(AgentPayee.AlreadyBound.selector);
        payee.bind(address(site), 9);
    }

    // -----------------------------------------------------------------
    // Money across a transfer of the bot
    // -----------------------------------------------------------------

    function test_aSellerKeepsWhatWasEarnedBeforeTheSale_andTheBuyerGetsWhatComesAfter() public {
        uint256 before = _sale(alice, HERO_HEADLINE);
        vm.prank(creator);
        collection.transferFrom(creator, bob, BOT);
        // The transfer itself swept and booked: nothing waits for the buyer.
        assertEq(site.treasuryBalance(), 0);
        assertEq(payee.pending(address(token), creator), before);
        assertEq(payee.pending(address(token), bob), 0);

        uint256 after_ = _sale(carol, HERO_IMAGE);
        payee.book();
        assertEq(payee.pending(address(token), bob), after_);
        assertEq(payee.pending(address(token), creator), before);
        assertEq(_withdraw(address(token), creator), before);
        assertEq(_withdraw(address(token), bob), after_);
    }

    function test_theSameWhenAnApprovedOperatorMovesIt() public {
        uint256 before = _sale(alice, HERO_HEADLINE);
        vm.prank(creator);
        collection.approve(keeper, BOT);
        vm.prank(keeper);
        collection.transferFrom(creator, bob, BOT);
        assertEq(payee.pending(address(token), creator), before);
        assertEq(payee.pending(address(token), keeper), 0);
    }

    function test_theSameWhenAMarketplaceMovesIt_operatorForAll_safeTransfer() public {
        uint256 before = _sale(alice, HERO_HEADLINE);
        address market = makeAddr("market");
        vm.prank(creator);
        collection.setApprovalForAll(market, true);
        vm.prank(market);
        collection.safeTransferFrom(creator, bob, BOT);
        assertEq(payee.pending(address(token), creator), before);
        assertEq(payee.pending(address(token), market), 0);
    }

    function test_aRoyaltyPaidStraightToThePayeeFollowsTheHolderAtArrival() public {
        // A marketplace pays the lines' royalty as a plain transfer.
        token.mint(address(payee), 7e6);
        vm.prank(creator);
        collection.transferFrom(creator, bob, BOT);
        token.mint(address(payee), 3e6);
        payee.book();
        assertEq(payee.pending(address(token), creator), 7e6);
        assertEq(payee.pending(address(token), bob), 3e6);
    }

    function test_theNativeCoinIsBookedOnTheTransferToo() public {
        (bool ok,) = address(payee).call{ value: 1 ether }("");
        assertTrue(ok);
        vm.prank(creator);
        collection.transferFrom(creator, bob, BOT);
        assertEq(payee.pending(address(0), creator), 1 ether);
        assertEq(_withdraw(address(0), creator), 1 ether);
        assertEq(address(payee).balance, 0);
    }

    function test_anotherTokenWaitsForBookAsset_andGoesToTheHolderThen() public {
        MockToken weth = new MockToken();
        weth.mint(address(payee), 5e6);
        vm.prank(creator);
        collection.transferFrom(creator, bob, BOT);
        // The transfer booked the settlement token and the native coin, not this one.
        assertEq(payee.pending(address(weth), creator), 0);
        (address holder, uint256 amount) = payee.bookAsset(address(weth));
        assertEq(holder, bob);
        assertEq(amount, 5e6);
        payee.withdrawFor(address(weth), bob);
        assertEq(weth.balanceOf(bob), 5e6);
    }

    function test_aTransferWhoseSweepCannotRunDoesNotHappen() public {
        _sale(alice, HERO_HEADLINE);
        // The token's issuer freezes the payee: the site cannot pay it, so the sweep reverts.
        token.freeze(address(payee));
        vm.prank(creator);
        vm.expectRevert(bytes("frozen"));
        collection.transferFrom(creator, bob, BOT);
        assertEq(collection.ownerOf(BOT), creator);
    }

    /// A payee is a CREATE clone, so its address is known before the bot exists. Money sent there
    /// first must not stop the bot being made — booking at mint would credit a token not minted
    /// yet and revert — and it is the holder's once booked.
    function test_moneySentAheadToTheNextPayeeCannotBlockCreation() public {
        address next = vm.computeCreateAddress(address(collection), vm.getNonce(address(collection)));
        token.mint(next, 5e6);
        address other = _createBot(bob);
        AgentPayee second = AgentPayee(payable(SlotSite(payable(other)).treasury()));
        assertEq(address(second), next);
        second.book();
        assertEq(second.pending(address(token), bob), 5e6);
    }

    function test_mintingBooksNothing() public {
        // A second bot is minted with its payee untouched: there was nothing to book and no holder.
        address other = _createBot(bob);
        AgentPayee second = AgentPayee(payable(SlotSite(payable(other)).treasury()));
        assertEq(second.pendingTotal(address(token)), 0);
        assertEq(second.tokenId(), 2);
    }

    // -----------------------------------------------------------------
    // Nobody else's money moves
    // -----------------------------------------------------------------

    function test_bookingPaysNoOneButCreditsTheHolder() public {
        uint256 cut = _sale(alice, HERO_HEADLINE);
        uint256 keeperBefore = token.balanceOf(keeper);
        vm.prank(keeper);
        payee.book();
        assertEq(token.balanceOf(keeper), keeperBefore);
        assertEq(token.balanceOf(address(payee)), cut);
    }

    function test_withdrawingForSomeonePaysThemNotTheCaller() public {
        uint256 cut = _sale(alice, HERO_HEADLINE);
        payee.book();
        uint256 keeperBefore = token.balanceOf(keeper);
        vm.prank(keeper);
        payee.withdrawFor(address(token), creator);
        assertEq(token.balanceOf(keeper), keeperBefore);
        assertEq(payee.pending(address(token), creator), 0);
        assertEq(token.balanceOf(address(payee)), 0);
        assertGt(cut, 0);
    }
}
