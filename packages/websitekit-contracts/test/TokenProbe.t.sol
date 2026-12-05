// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";

import { FeeToken } from "../src/mocks/FeeToken.sol";
import { TestProxy } from "../src/mocks/TestProxy.sol";
import { TestToken } from "../src/mocks/TestToken.sol";
import { TokenProbe } from "../src/probes/TokenProbe.sol";

/// @notice The probe as a reader runs it: its code put at a holder's address (`vm.etch` standing in
/// for an `eth_call` state override), then called there.
contract TokenProbeTest is Test {
    address internal holder = makeAddr("holder");
    address internal receiver = makeAddr("receiver");
    bytes internal probeCode;

    function setUp() public {
        probeCode = address(new TokenProbe()).code;
    }

    function _probe(address token, uint256 amount) internal returns (uint256, uint256, uint256, uint256) {
        vm.etch(holder, probeCode);
        return TokenProbe(holder).probe(token, receiver, amount);
    }

    function test_aPlainTokenDeliversWhatItNames() public {
        TestToken token = new TestToken("Plain", "PLN", 18);
        token.mint(holder, 1000e18);
        (uint256 fromBefore, uint256 fromAfter, uint256 toBefore, uint256 toAfter) = _probe(address(token), 100e18);
        assertEq(fromBefore - fromAfter, 100e18);
        assertEq(toAfter - toBefore, 100e18);
    }

    function test_aFeeTokenDeliversLess() public {
        FeeToken token = new FeeToken("Fee", "FEE", 6, 200);
        token.mint(holder, 1000e6);
        (uint256 fromBefore, uint256 fromAfter, uint256 toBefore, uint256 toAfter) = _probe(address(token), 100e6);
        assertEq(fromBefore - fromAfter, 100e6, "the holder sends what was named");
        assertEq(toAfter - toBefore, 98e6, "the receiver gets 2% less");
    }

    function test_aRefusedTransferReverts() public {
        TestToken token = new TestToken("Plain", "PLN", 18);
        token.mint(holder, 1e18);
        vm.etch(holder, probeCode);
        vm.expectRevert();
        TokenProbe(holder).probe(address(token), receiver, 2e18);
    }

    /// The proxy reads as the upgradeable shape: its implementation slot set, its decimals the token's,
    /// its symbol empty.
    function test_theProxyStandsInForAnUpgradeableTokenWithNoSymbol() public {
        TestToken implementation = new TestToken("Behind", "BHD", 18);
        TestToken proxied = TestToken(address(new TestProxy(address(implementation))));
        bytes32 slot = vm.load(address(proxied), 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc);
        assertEq(address(uint160(uint256(slot))), address(implementation));
        assertEq(proxied.decimals(), 18);
        assertEq(bytes(proxied.symbol()).length, 0);
        proxied.mint(holder, 5e18);
        (,,, uint256 toAfter) = _probe(address(proxied), 1e18);
        assertEq(toAfter, 1e18);
    }
}
