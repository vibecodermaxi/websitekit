// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Ownable } from "solady/auth/Ownable.sol";
import { EIP712 } from "solady/utils/EIP712.sol";
import { SignatureCheckerLib } from "solady/utils/SignatureCheckerLib.sol";
import { SafeTransferLib } from "solady/utils/SafeTransferLib.sol";
import { ReentrancyGuardTransient } from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

interface IAttestorRegistry {
    function attestor() external view returns (address);
}

/// What this contract asks of the Boards collection.
interface IBoardsCollection {
    function tokenOfBoard(address board) external view returns (uint256);
    function ownerOf(uint256 tokenId) external view returns (address);
    function transferFrom(address from, address to, uint256 tokenId) external;
}

/// What this contract asks of a board.
interface IClaimableBoard {
    function settlementToken() external view returns (address);
    function pendingWithdrawals(address account) external view returns (uint256);
    function withdrawFor(address account) external;
}

/// @notice Holds image boards made for someone who has not come for them yet, and hands each one,
/// with everything it has earned, to the address a claims key names.
///
/// **How a board comes to be here.** It is created with this contract as its seller, so the board's
/// NFT is minted here and every sale while it waits is credited to this contract on the board's own
/// ledger. Nothing is moved out of that ledger until the board is claimed.
///
/// **A claim** carries a signature by the key `keys.attestor()` names, over the board, the address
/// it goes to and a deadline. Anyone may send it: the recipient need not pay or sign. In one call
/// the board's credit is withdrawn and forwarded to the recipient (the amount that arrived, so a
/// token that charges a fee on transfer cannot make the forward fail), and the board's NFT is
/// handed to them. A board is claimed once, ever: a board returned here later cannot be claimed
/// again with any signature.
///
/// **What the key can do.** It decides who receives a board waiting here, and nothing else: it
/// cannot move a board that has been claimed, take money a board owes anyone else, or touch any
/// board this contract does not hold. A key of zero means no claim can be made.
///
/// **What the owner can do.** Move money this contract holds itself, which is never a board's
/// credit (that stays on the board until a claim forwards it in the same call). What can rest here:
/// royalties a marketplace pays to a board's creator or holder, and anything sent by mistake. The
/// owner cannot move a board's NFT. Ownership moves only by the two-step handover.
contract BoardClaims is Ownable, EIP712, ReentrancyGuardTransient {
    bytes32 public constant CLAIM_TYPEHASH = keccak256("Claim(address board,address to,uint256 deadline)");

    IBoardsCollection public immutable collection;
    IAttestorRegistry public immutable keys;

    /// @notice Whether a board has been claimed. Set once, never cleared.
    mapping(address => bool) public claimed;

    error ZeroAddress();
    error Expired();
    error NotABoard();
    error NotHeld();
    error AlreadyClaimed();
    error NoKey();
    error BadSignature();
    error HandoverOnly();

    /// @notice `amount` is what reached `to`'s side of the forward: the board's credit as it arrived here.
    event Claimed(address indexed board, uint256 indexed tokenId, address indexed to, address token, uint256 amount);
    event Swept(address indexed token, address indexed to, uint256 amount);

    constructor(address owner_, IBoardsCollection collection_, IAttestorRegistry keys_) {
        if (owner_ == address(0) || address(collection_) == address(0) || address(keys_) == address(0)) {
            revert ZeroAddress();
        }
        _initializeOwner(owner_);
        collection = collection_;
        keys = keys_;
    }

    function _domainNameAndVersion() internal pure override returns (string memory, string memory) {
        return ("Board Claims", "1");
    }

    /// @notice The digest the claims key signs for one claim.
    function claimDigest(address board, address to, uint256 deadline) public view returns (bytes32) {
        return _hashTypedData(keccak256(abi.encode(CLAIM_TYPEHASH, board, to, deadline)));
    }

    /// @notice Hand `board` and everything it has earned to `to`.
    function claim(address board, address to, uint256 deadline, bytes calldata signature) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (block.timestamp > deadline) revert Expired();
        if (claimed[board]) revert AlreadyClaimed();
        uint256 tokenId = collection.tokenOfBoard(board);
        if (tokenId == 0) revert NotABoard();
        if (collection.ownerOf(tokenId) != address(this)) revert NotHeld();
        address key = keys.attestor();
        if (key == address(0)) revert NoKey();
        if (!SignatureCheckerLib.isValidSignatureNowCalldata(key, claimDigest(board, to, deadline), signature)) {
            revert BadSignature();
        }

        claimed[board] = true;
        // The NFT first: from here on, every sale on the board is credited to `to`.
        collection.transferFrom(address(this), to, tokenId);

        address token = IClaimableBoard(board).settlementToken();
        uint256 amount;
        if (IClaimableBoard(board).pendingWithdrawals(address(this)) > 0) {
            uint256 before = SafeTransferLib.balanceOf(token, address(this));
            IClaimableBoard(board).withdrawFor(address(this));
            amount = SafeTransferLib.balanceOf(token, address(this)) - before;
            if (amount > 0) SafeTransferLib.safeTransfer(token, to, amount);
        }
        emit Claimed(board, tokenId, to, token, amount);
    }

    /// @notice Move money this contract holds itself (never a board's credit). `token` zero is ETH.
    function sweep(address token, address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        if (token == address(0)) SafeTransferLib.safeTransferETH(to, amount);
        else SafeTransferLib.safeTransfer(token, to, amount);
        emit Swept(token, to, amount);
    }

    /// Marketplaces pay royalties in ETH; refusing it would make a board's NFT unsellable there.
    receive() external payable { }

    function transferOwnership(address) public payable override {
        revert HandoverOnly();
    }

    function renounceOwnership() public payable override {
        revert HandoverOnly();
    }
}
