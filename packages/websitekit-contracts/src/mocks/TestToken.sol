// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/**
 * @title TestToken — a mintable settlement token WITHOUT permit, for testnets and local chains.
 * @notice NOT A PRODUCTION TOKEN. Anyone can mint it, so a unit of it is worth exactly nothing.
 *
 * @dev `TestUSD` stands in for a dollar token with EIP-2612 `permit`. This one stands in for the
 * other common shape: an ordinary ERC-20 with no `permit`, often at 18 decimals. A board settling
 * in it can only be paid by `approve` then the call, so a testnet run against it proves the path a
 * permit token never takes, and its decimals are an input where 6 and 18 can disagree.
 *
 * Same faucet rule as `TestUSD`: `mint` is permissionless, capped per call so one call cannot park
 * `totalSupply` below overflow. Same reason for OpenZeppelin's `ERC20`: it holds state boards settle
 * against, and a bespoke `transferFrom` is a place to put a bug for no gain.
 */
contract TestToken is ERC20 {
    /// @dev Whole units mintable in one call. Not a scarcity measure; see `TestUSD`.
    uint256 public constant MAX_MINT_WHOLE_UNITS = 100_000_000;

    uint8 private immutable _decimals;

    /// @notice The raw-unit ceiling on one `mint`, derived from this token's own decimals.
    uint256 public immutable maxMintPerCall;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        _decimals = decimals_;
        maxMintPerCall = MAX_MINT_WHOLE_UNITS * (10 ** uint256(decimals_));
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    /// @notice Mints to any address, for anyone who asks. `to` is explicit so a relayer can fund a buyer.
    function mint(address to, uint256 amount) external {
        require(amount <= maxMintPerCall, "TestToken: over the per-call cap");
        _mint(to, amount);
    }
}
