// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Attestor } from "../src/Attestor.sol";
import { EscrowFactory } from "../src/EscrowFactory.sol";
import { EscrowVault } from "../src/EscrowVault.sol";
import { SlotSiteBase } from "./SlotSiteBase.t.sol";

/// @notice How large an amount the contracts hold, measured for boards priced in any token
/// (2026-12-03). A token's decimals matter to the contracts only through `SlotSite`'s minimum floor,
/// `10 ** (decimals - 4)`, which overflows from 82 decimals. What binds first is an AMOUNT: an escrow
/// vault keeps each booking in 128 bits. These tests pin that limit, so whatever refuses a token for
/// it learns when it moves.
contract EscrowAmountLimitTest is SlotSiteBase {
    EscrowVault internal vault;

    function USE_TOKEN() internal pure override returns (bool) {
        return true;
    }

    function setUp() public override {
        super.setUp();
        address[] memory tokens = new address[](1);
        tokens[0] = address(token);
        EscrowFactory escrow = new EscrowFactory(
            address(this),
            factory,
            address(new Attestor(address(this), makeAddr("attestorKey"))),
            EscrowVault.Params({
                windowSecs: 14 days, claimDelaySecs: 12 hours, minTransitionSecs: 6 hours, minBooking: 1
            }),
            tokens
        );
        (bytes32[] memory keys, uint256[] memory floors) = _defaultSlots();
        (, address vaultAddr) = escrow.createEscrowedSite(siteOwner, _defaultConfig(), keys, floors);
        vault = EscrowVault(payable(vaultAddr));
    }

    /// The vault's booking is a plain `uint128(amount)`: at or above 2^128 units the deposit is
    /// recorded cut while `bookedTotal` counts it whole, and the difference can never be released.
    /// A token whose total supply stays under 2^128 cannot reach it, since a booking is at most the
    /// vault's balance.
    function test_aBookingAtOrAbove2To128UnitsIsRecordedCut() public {
        uint256 amount = uint256(type(uint128).max) + 6;
        token.mint(address(vault), amount);
        (uint256 id, uint256 booked) = vault.book();
        assertEq(booked, amount);
        assertEq(vault.bookedTotal(), amount);
        assertEq(vault.depositAt(id).amount, 5, "cut to its low 128 bits");
    }

    function test_justUnder2To128UnitsABookingIsWhole() public {
        uint256 amount = type(uint128).max;
        token.mint(address(vault), amount);
        (uint256 id, uint256 booked) = vault.book();
        assertEq(booked, amount);
        assertEq(vault.depositAt(id).amount, amount);
    }
}
