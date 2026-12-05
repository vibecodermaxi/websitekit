// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Ownable } from "solady/auth/Ownable.sol";

/// @notice What this contract asks of each contract it owns: the list of settlement tokens new boards
/// may use, and solady's `Ownable` handover, which all three share.
interface ITokenListOwned {
    function owner() external view returns (address);
    function tokenAllowed(address token) external view returns (bool);
    function allowToken(address token, bool allowed) external;
    function requestOwnershipHandover() external payable;
    function completeOwnershipHandover(address pendingOwner) external payable;
}

/// @notice The escrow factory's policy for vaults bound from now on: field for field its
/// `EscrowVault.Params`, declared here so this source stands alone.
struct EscrowParams {
    uint64 windowSecs;
    uint64 claimDelaySecs;
    uint64 minTransitionSecs;
    uint128 minBooking;
}

interface IEscrowFactoryPolicy {
    function setParams(EscrowParams calldata params) external;
}

interface IImageBoardCollectionCode {
    function setImplementation(address implementation) external;
}

interface IEscrowVaultReserve {
    function withdrawReserve(uint256 amount, address to) external;
}

/// @notice Owns the three contracts that keep a list of settlement tokens (the escrow factory, which
/// creates page boards; the image boards' collection; the agents' collection) and lets ANYONE add a
/// token to all three. Nothing here ever takes one off.
///
/// Before this contract, each list was its owner's: a board could be priced only in a token the owner
/// had allowed. `allow` opens it. An allowed token can be the settlement token of NEW boards and
/// nothing more: a board's token is fixed when it is created, and each board holds its own money in
/// that one token, so a token that misbehaves (a fee on transfer, a pause, a rebase) can hurt only the
/// boards created in it. Whether a token is worth anything is not checked here and cannot be. The token
/// is never called by this contract, so nothing it does can reach it.
///
/// **The owner keeps the other powers, by name and nothing more**: the escrow factory's policy for new
/// vaults (`setEscrowParams`); the implementation new image boards are cloned from
/// (`setImplementation`); taking back escrow reserve (`withdrawReserve`: a vault pays reserve out only
/// to its factory's owner, which is this contract once it owns the factory); and handing any of the
/// three on (`handOn`), to a later version of this contract or back to a wallet. The last is the way
/// out if this contract proves wrong. It also means a later owner could close a list again, so an open
/// list is a commitment its owner states, not one this code makes forever.
///
/// **Ownership of this contract moves only by the two-step handover**, as the collections' does: the
/// one-step transfer and renouncing revert, so its powers can be neither sent to a mistyped address
/// nor thrown away.
contract OpenOwner is Ownable {
    address public immutable escrowFactory;
    address public immutable imageBoards;
    address public immutable agents;

    error ZeroAddress();
    error NotAContract();
    error NotATarget();
    error HandoverOnly();

    /// @notice `token` was added to at least one list, by `by`.
    event Allowed(address indexed token, address indexed by);

    constructor(address owner_, address escrowFactory_, address imageBoards_, address agents_) {
        if (owner_ == address(0)) revert ZeroAddress();
        if (escrowFactory_.code.length == 0 || imageBoards_.code.length == 0 || agents_.code.length == 0) {
            revert NotAContract();
        }
        _initializeOwner(owner_);
        escrowFactory = escrowFactory_;
        imageBoards = imageBoards_;
        agents = agents_;
    }

    // ---------------------------------------------------------------------
    // Anyone
    // ---------------------------------------------------------------------

    /// @notice New boards of every kind may settle in `token`, on each of the three this contract still
    /// owns. A list it has handed on is passed over rather than reverting the rest.
    ///
    /// Refuses an address with no code, zero included: no board can settle in something that is not a
    /// contract. A token already allowed everywhere changes nothing and does not revert, so a caller
    /// that loses a race to allow the same token is not refused.
    function allow(address token) external {
        if (token.code.length == 0) revert NotAContract();
        bool changed = _allowOn(escrowFactory, token);
        changed = _allowOn(imageBoards, token) || changed;
        changed = _allowOn(agents, token) || changed;
        if (changed) emit Allowed(token, msg.sender);
    }

    /// @notice Asks each of the three to hand itself over to this contract. Each one's owner then has 48
    /// hours to call `completeOwnershipHandover(<this contract>)` on it; ask again after that. Open to
    /// anyone: a request moves nothing, and only each contract's own owner can complete it. Asking one
    /// this contract already owns changes nothing.
    function requestHandovers() external {
        ITokenListOwned(escrowFactory).requestOwnershipHandover();
        ITokenListOwned(imageBoards).requestOwnershipHandover();
        ITokenListOwned(agents).requestOwnershipHandover();
    }

    // ---------------------------------------------------------------------
    // The owner's powers
    // ---------------------------------------------------------------------

    function setEscrowParams(EscrowParams calldata params) external onlyOwner {
        IEscrowFactoryPolicy(escrowFactory).setParams(params);
    }

    function setImplementation(address implementation) external onlyOwner {
        IImageBoardCollectionCode(imageBoards).setImplementation(implementation);
    }

    /// @notice Reserve an escrow vault holds, paid to `to`. The vault decides: it pays only its factory's
    /// owner, only while its board is live, and never more than its reserve.
    function withdrawReserve(address vault, uint256 amount, address to) external onlyOwner {
        IEscrowVaultReserve(vault).withdrawReserve(amount, to);
    }

    /// @notice Hands one of the three to `next`, which must have asked it for the handover within the
    /// last 48 hours (`requestOwnershipHandover` on that contract).
    function handOn(address target, address next) external onlyOwner {
        if (target != escrowFactory && target != imageBoards && target != agents) revert NotATarget();
        ITokenListOwned(target).completeOwnershipHandover(next);
    }

    /// @dev The one-step transfer would let a mistyped address take the powers; the handover makes the
    /// new owner ask first. Renouncing would end `handOn` for good, and with it the way out.
    function transferOwnership(address) public payable override {
        revert HandoverOnly();
    }

    function renounceOwnership() public payable override {
        revert HandoverOnly();
    }

    // ---------------------------------------------------------------------
    // Internal
    // ---------------------------------------------------------------------

    function _allowOn(address target, address token) internal returns (bool) {
        ITokenListOwned list = ITokenListOwned(target);
        if (list.owner() != address(this) || list.tokenAllowed(token)) return false;
        list.allowToken(token, true);
        return true;
    }
}
