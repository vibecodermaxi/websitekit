// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/**
 * @title CostlyToken — a mintable token whose `decimals()` burns gas, for testnets and local chains.
 * @notice NOT A PRODUCTION TOKEN. Anyone can mint it, so a unit of it is worth exactly nothing.
 *
 * @dev The shape whoever pays for a board's creation must be ready for: creating a board reads its
 * token's `decimals()`, and this one spends `burn` gas before it answers. It stands in for any token
 * whose code is made dear on purpose. Same faucet rule as `TestToken`.
 */
contract CostlyToken is ERC20 {
    uint256 public constant MAX_MINT_WHOLE_UNITS = 100_000_000;

    uint8 private immutable _decimals;

    uint256 public immutable burn;

    uint256 public immutable maxMintPerCall;

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 burn_) ERC20(name_, symbol_) {
        _decimals = decimals_;
        burn = burn_;
        maxMintPerCall = MAX_MINT_WHOLE_UNITS * (10 ** uint256(decimals_));
    }

    function decimals() public view override returns (uint8) {
        uint256 start = gasleft();
        while (start - gasleft() < burn) { }
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        require(amount <= maxMintPerCall, "CostlyToken: over the per-call cap");
        _mint(to, amount);
    }
}
