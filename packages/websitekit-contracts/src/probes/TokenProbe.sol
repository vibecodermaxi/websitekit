// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IBalanceOf {
    function balanceOf(address account) external view returns (uint256);
}

/// @notice Never deployed. A reader puts this contract's runtime code at a token holder's address with a
/// state override in an `eth_call`, so it runs AS the holder: it sends `amount` of `token` to `to` and
/// answers both balances before and after. A token that delivers less than a transfer names (a fee, a
/// burn, a rebase) shows it here, without anybody sending anything.
contract TokenProbe {
    function probe(address token, address to, uint256 amount)
        external
        returns (uint256 fromBefore, uint256 fromAfter, uint256 toBefore, uint256 toAfter)
    {
        fromBefore = IBalanceOf(token).balanceOf(address(this));
        toBefore = IBalanceOf(token).balanceOf(to);
        // A low-level call: a token whose `transfer` returns nothing still counts; one returning false does not.
        (bool ok, bytes memory data) = token.call(abi.encodeWithSignature("transfer(address,uint256)", to, amount));
        require(ok && (data.length == 0 || abi.decode(data, (bool))), "transfer refused");
        fromAfter = IBalanceOf(token).balanceOf(address(this));
        toAfter = IBalanceOf(token).balanceOf(to);
    }
}
