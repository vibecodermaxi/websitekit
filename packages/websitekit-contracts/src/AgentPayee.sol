// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { ReentrancyGuardTransient } from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import { SlotSite } from "./SlotSite.sol";

interface IAgentToken {
    function ownerOf(uint256 id) external view returns (address);
}

/// @notice A bot's treasury: one EIP-1167 clone per bot, made by its `AgentCollection`, and the
/// address its lines' site is pinned to (`AGENT-SPEC.md` §5). What it receives — the creator's cut
/// and the site's rent share through `SlotSite.sweepTreasury`, and royalties paid straight to it —
/// belongs to whoever holds the bot's token when it is BOOKED, and the collection books before
/// every transfer of that token. So money earned before a sale stays with the seller: credited money
/// never follows the token.
///
/// **A ledger per asset, booked by balance**: `unbooked(asset)` is the balance less what is already
/// credited, so anything paid in — a plain transfer included — is booked by the next `book`, and
/// nothing is booked twice. The settlement token and the native coin are booked together by
/// `book()`, which the collection calls on every transfer; any other asset (a royalty paid in
/// another token) by `bookAsset`, by anyone, at any time. `withdrawFor` alone sends money.
///
/// Holds no powers: it cannot touch the site but to sweep it, which always pays this address.
contract AgentPayee is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    /// @notice The collection that made this payee, and whose token decides who is credited.
    address public immutable collection;

    address public site;
    uint256 public tokenId;
    address public settlementToken;

    /// @notice Per asset (the native coin is `address(0)`): what is credited and not yet withdrawn.
    mapping(address asset => uint256) public pendingTotal;
    mapping(address asset => mapping(address account => uint256)) public pending;

    error NotCollection();
    error AlreadyBound();
    error NothingToWithdraw();
    error TransferFailed();

    event Bound(address indexed site, uint256 indexed tokenId);
    event Booked(address indexed asset, address indexed holder, uint256 amount);
    event Withdrawn(address indexed asset, address indexed account, uint256 amount);

    constructor(address collection_) {
        collection = collection_;
    }

    /// @notice Run once, by the collection, in the transaction that creates the bot.
    function bind(address site_, uint256 tokenId_) external {
        if (msg.sender != collection) revert NotCollection();
        if (site != address(0)) revert AlreadyBound();
        site = site_;
        tokenId = tokenId_;
        settlementToken = SlotSite(payable(site_)).settlementToken();
        emit Bound(site_, tokenId_);
    }

    /// @notice Royalties in the native coin are booked like any other asset.
    receive() external payable { }

    /// @notice What this payee holds of `asset` that nobody is credited with yet.
    function unbooked(address asset) public view returns (uint256) {
        return _balance(asset) - pendingTotal[asset];
    }

    /// @notice Sweeps the site and books the settlement token and the native coin to the bot's
    /// holder now. Permissionless: it can only ever credit the holder, and a call with nothing to
    /// book does nothing, so it never blocks the transfer that runs it.
    function book() external nonReentrant {
        _book(settlementToken);
        _book(address(0));
    }

    /// @notice Books one asset to the bot's holder now: a royalty paid in a token that is neither the
    /// settlement token nor the native coin waits for this call.
    function bookAsset(address asset) external nonReentrant returns (address holder, uint256 amount) {
        return _book(asset);
    }

    function withdrawFor(address asset, address account) external nonReentrant {
        uint256 amount = pending[asset][account];
        if (amount == 0) revert NothingToWithdraw();
        pending[asset][account] = 0;
        pendingTotal[asset] -= amount;
        if (asset == address(0)) {
            (bool ok,) = account.call{ value: amount }("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(asset).safeTransfer(account, amount);
        }
        emit Withdrawn(asset, account, amount);
    }

    function _book(address asset) internal returns (address holder, uint256 amount) {
        // Whatever the asset: a sweep only ever moves the site's money here, where it waits unbooked
        // for its own asset's booking. `sweepTreasury` reverts on zero, so it is asked first.
        if (SlotSite(payable(site)).treasuryBalance() > 0) SlotSite(payable(site)).sweepTreasury();
        amount = unbooked(asset);
        if (amount == 0) return (address(0), 0);
        holder = IAgentToken(collection).ownerOf(tokenId);
        pending[asset][holder] += amount;
        pendingTotal[asset] += amount;
        emit Booked(asset, holder, amount);
    }

    function _balance(address asset) internal view returns (uint256) {
        return asset == address(0) ? address(this).balance : IERC20(asset).balanceOf(address(this));
    }
}
