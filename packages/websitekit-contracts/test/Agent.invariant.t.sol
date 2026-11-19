// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";

import { AgentCollection } from "../src/AgentCollection.sol";
import { AgentPayee } from "../src/AgentPayee.sol";
import { SlotSite } from "../src/SlotSite.sol";
import { AgentBase } from "./AgentBase.t.sol";
import { MockToken } from "./SlotSiteBase.t.sol";

/// @notice Drives a bot through any order of: its lines sold, taken and rented; royalties paid
/// straight to its payee in the settlement token and the native coin; the bot token moved by its
/// holder, by an approved operator and by an operator-for-all with a safe transfer; bookings and
/// withdrawals by anyone. Every amount that reaches the bot is MEASURED across the call that moves
/// it and written down against whoever held the bot at that moment — the property is about money
/// reaching the right party, which a ledger that agrees with itself does not show.
contract AgentHandler is Test {
    AgentCollection internal collection;
    SlotSite internal site;
    AgentPayee internal payee;
    MockToken internal token;
    uint256 internal immutable bot;
    address[] internal actors;
    bytes32[] internal keys;

    /// Per account: what reached the bot while they held it, and what was paid out to them.
    mapping(address => uint256) public earned;
    mapping(address => uint256) public earnedNative;
    mapping(address => uint256) public withdrawn;
    mapping(address => uint256) public withdrawnNative;

    uint256 public calls;
    uint256 public sales;
    uint256 public rents;
    uint256 public royalties;
    uint256 public bookings;
    uint256 public withdrawals;
    /// Transfers by route: the holder, an approved operator, an operator-for-all.
    uint256[3] public transfers;

    constructor(
        AgentCollection collection_,
        SlotSite site_,
        AgentPayee payee_,
        MockToken token_,
        uint256 bot_,
        address[] memory actors_,
        bytes32[] memory keys_
    ) {
        collection = collection_;
        site = site_;
        payee = payee_;
        token = token_;
        bot = bot_;
        actors = actors_;
        keys = keys_;
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function actorAt(uint256 i) external view returns (address) {
        return actors[i];
    }

    function _holder() internal view returns (address) {
        return collection.ownerOf(bot);
    }

    function _actor(uint256 seed) internal view returns (address) {
        return actors[seed % actors.length];
    }

    /// What the site holds for the bot changed by `delta` during a call; it is the holder's.
    function _credit(uint256 treasuryBefore) internal {
        uint256 delta = site.treasuryBalance() - treasuryBefore;
        earned[_holder()] += delta;
    }

    function buyLine(uint256 actorSeed, uint256 keySeed) external {
        calls++;
        address buyer = _actor(actorSeed);
        bytes32 key = keys[keySeed % keys.length];
        if (site.ownerOfOrZero(key) == buyer) return;
        (uint256 floor, uint256 takePrice) = site.quote(key);
        uint256 price = site.ownerOfOrZero(key) == address(0) ? floor : takePrice;
        bytes32 terms = site.encumbranceHash(key);
        uint256 before = site.treasuryBalance();
        vm.prank(buyer);
        try site.buy(key, price, terms, block.timestamp) {
            _credit(before);
            sales++;
        } catch { }
    }

    function rentLine(uint256 tenantSeed, uint256 keySeed, uint256 daysSeed) external {
        calls++;
        bytes32 key = keys[keySeed % keys.length];
        address owner = site.ownerOfOrZero(key);
        address tenant = _actor(tenantSeed);
        if (owner == address(0) || owner == tenant) return;
        (uint256 floor,) = site.quote(key);
        uint256 rate = (floor * 164) / 10_000;
        vm.prank(owner);
        try site.listForRent(key, rate, 7 days) { }
        catch {
            return;
        }
        uint256 before = site.treasuryBalance();
        vm.prank(tenant);
        try site.rent(key, uint64(1 days + (daysSeed % 3) * 1 days), rate) {
            _credit(before);
            rents++;
        } catch { }
    }

    /// A marketplace pays the lines' royalty to the payee, as a plain transfer.
    function payRoyalty(uint256 amountSeed, bool native) external {
        calls++;
        uint256 amount = 1 + (amountSeed % 50e6);
        if (native) {
            vm.deal(address(this), amount);
            (bool ok,) = address(payee).call{ value: amount }("");
            require(ok, "payee refused the native coin");
            earnedNative[_holder()] += amount;
        } else {
            token.mint(address(payee), amount);
            earned[_holder()] += amount;
        }
        royalties++;
    }

    function transferBot(uint256 toSeed, uint256 routeSeed) external {
        calls++;
        address from = _holder();
        address to = _actor(toSeed);
        if (to == from) return;
        uint256 route = routeSeed % 3;
        if (route == 0) {
            vm.prank(from);
            collection.transferFrom(from, to, bot);
        } else if (route == 1) {
            address operator = _actor(toSeed + 1);
            vm.prank(from);
            collection.approve(operator, bot);
            vm.prank(operator);
            collection.transferFrom(from, to, bot);
        } else {
            address market = address(0x0A11CE);
            vm.prank(from);
            collection.setApprovalForAll(market, true);
            vm.prank(market);
            collection.safeTransferFrom(from, to, bot);
        }
        transfers[route]++;
    }

    function book(uint256 callerSeed) external {
        calls++;
        vm.prank(_actor(callerSeed));
        payee.book();
        bookings++;
    }

    function withdraw(uint256 accountSeed, bool native) external {
        calls++;
        address account = _actor(accountSeed);
        address asset = native ? address(0) : address(token);
        if (payee.pending(asset, account) == 0) return;
        uint256 before = native ? account.balance : token.balanceOf(account);
        payee.withdrawFor(asset, account);
        uint256 paid = (native ? account.balance : token.balanceOf(account)) - before;
        if (native) withdrawnNative[account] += paid;
        else withdrawn[account] += paid;
        withdrawals++;
    }

    function wait(uint256 secondsSeed) external {
        calls++;
        vm.warp(block.timestamp + 1 + (secondsSeed % 3 days));
    }

    receive() external payable { }
}

/// One `invariant_` on purpose: each is a separate campaign.
/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 300
contract AgentInvariantTest is AgentBase {
    AgentHandler internal handler;

    /// A run with fewer handler calls than this is a shrink replay; see `afterInvariant`.
    uint256 internal constant FULL_RUN = 200;

    function setUp() public override {
        super.setUp();
        address[] memory actors = new address[](4);
        actors[0] = creator;
        actors[1] = alice;
        actors[2] = bob;
        actors[3] = carol;
        (bytes32[] memory keys,) = _defaultSlots();
        handler = new AgentHandler(collection, site, payee, token, BOT, actors, keys);
        for (uint256 i = 0; i < actors.length; i++) {
            token.mint(actors[i], 1_000_000_000e6);
            vm.prank(actors[i]);
            token.approve(address(site), type(uint256).max);
        }
        targetContract(address(handler));
    }

    function invariant_everyAccountIsOwedExactlyWhatReachedTheBotWhileTheyHeldIt() public view {
        address holder = collection.ownerOf(BOT);
        for (uint256 i = 0; i < handler.actorCount(); i++) {
            address a = handler.actorAt(i);
            // Not yet booked is the current holder's: every transfer booked before it moved.
            uint256 waiting = a == holder ? payee.unbooked(address(token)) + site.treasuryBalance() : 0;
            assertEq(payee.pending(address(token), a) + handler.withdrawn(a) + waiting, handler.earned(a), "token");
            uint256 waitingNative = a == holder ? payee.unbooked(address(0)) : 0;
            assertEq(
                payee.pending(address(0), a) + handler.withdrawnNative(a) + waitingNative,
                handler.earnedNative(a),
                "native"
            );
        }
        assertGe(token.balanceOf(address(payee)), payee.pendingTotal(address(token)), "solvent: token");
        assertGe(address(payee).balance, payee.pendingTotal(address(0)), "solvent: native");
    }

    function afterInvariant() public view {
        if (handler.calls() < FULL_RUN) return;
        assertGt(handler.sales(), 0, "no line was sold");
        assertGt(handler.rents(), 0, "no line was rented");
        assertGt(handler.royalties(), 0, "no royalty was paid");
        assertGt(handler.bookings(), 0, "nothing was booked");
        assertGt(handler.withdrawals(), 0, "nothing was withdrawn");
        for (uint256 route = 0; route < 3; route++) {
            assertGt(handler.transfers(route), 0, "a transfer route was never taken");
        }
    }
}
