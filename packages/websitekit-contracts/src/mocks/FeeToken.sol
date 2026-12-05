// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/**
 * @title FeeToken — a mintable token that burns a share of every transfer, for testnets and local chains.
 * @notice NOT A PRODUCTION TOKEN. Anyone can mint it, so a unit of it is worth exactly nothing.
 *
 * @dev The shape a board's contracts are not built for: they credit the amount a transfer names, and
 * this one delivers less. It stands in for the many tokens that take a fee on transfer, so a reader
 * that is meant to notice one can be shown one. Minting and burning are not charged; every transfer
 * between two holders burns `feeBps` of it, rounded down. Same faucet rule as `TestToken`.
 */
contract FeeToken is ERC20 {
    uint256 public constant MAX_MINT_WHOLE_UNITS = 100_000_000;

    uint8 private immutable _decimals;

    uint256 public immutable feeBps;

    uint256 public immutable maxMintPerCall;

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 feeBps_) ERC20(name_, symbol_) {
        require(feeBps_ < 10_000, "FeeToken: fee is a share under the whole");
        _decimals = decimals_;
        feeBps = feeBps_;
        maxMintPerCall = MAX_MINT_WHOLE_UNITS * (10 ** uint256(decimals_));
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        require(amount <= maxMintPerCall, "FeeToken: over the per-call cap");
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from == address(0) || to == address(0)) return super._update(from, to, value);
        uint256 fee = value * feeBps / 10_000;
        super._update(from, address(0), fee);
        super._update(from, to, value - fee);
    }
}
