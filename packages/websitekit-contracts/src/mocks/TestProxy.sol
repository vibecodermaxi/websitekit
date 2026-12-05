// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { ERC1967Proxy } from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

/**
 * @title TestProxy — an upgradeable proxy in front of a test token, for testnets and local chains.
 * @notice NOT A PRODUCTION CONTRACT.
 *
 * @dev What a token whose code its issuer can change looks like to a reader: its EIP-1967 implementation
 * slot is set. In front of a `TestToken` it answers that token's `decimals` (an immutable, in the code)
 * and an empty name and symbol (set in the implementation's own storage, never the proxy's), so it also
 * stands in for a token with no symbol to show.
 */
contract TestProxy is ERC1967Proxy {
    constructor(address implementation) ERC1967Proxy(implementation, "") { }

    /// @dev `TestToken` has nothing to initialize: its decimals are in its code and it is minted freely.
    function _unsafeAllowUninitialized() internal pure override returns (bool) {
        return true;
    }
}
