// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/**
 * @title PokerEscrow
 * @notice Trustless USDC escrow for hybrid off-chain Texas Hold'em tables (Cash, Bounty KO, Sit & Go).
 * @dev Isolates escrow accounting per tableId, verifies EIP-712 server payout vouchers with per-table
 *      per-player nonce replay protection, and provides a 24-hour trustless emergency withdrawal safety valve.
 */
contract PokerEscrow is EIP712, Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum GameMode {
        Cash,
        Bounty,
        Tournament
    }

    struct Table {
        bool exists;
        bool settled;
        bool emergencyMode;
        GameMode mode;
        uint8 maxPlayers;
        uint8 currentPlayers;
        address creator;
        uint256 buyIn;
        uint256 escrowBalance;
        uint256 activeDeposits;
        uint256 emergencyEscrowSnapshot;
        uint256 emergencyDepositsSnapshot;
        uint256 createdAt;
        uint256 lastActivityAt;
    }

    uint8 public constant MIN_PLAYERS = 2;
    uint8 public constant MAX_PLAYERS_CAP = 7;
    uint256 public constant EMERGENCY_TIMEOUT = 24 hours;

    bytes32 public constant PAYOUT_TYPEHASH = keccak256(
        "Payout(bytes32 tableId,address player,uint256 amount,uint256 nonce)"
    );

    IERC20 public immutable usdc;
    address public serverSigner;

    mapping(bytes32 => Table) private _tables;
    mapping(bytes32 => mapping(address => uint256)) public playerDeposits;
    mapping(bytes32 => mapping(address => bool)) public isSeated;
    mapping(bytes32 => mapping(address => bool)) public hasJoined;
    mapping(bytes32 => mapping(address => mapping(uint256 => bool))) public usedNonces;

    error InvalidAddress();
    error InvalidTableId();
    error InvalidBuyIn();
    error InvalidMaxPlayers();
    error InvalidAmount();
    error TableAlreadyExists();
    error TableNotFound();
    error TableAlreadySettled();
    error TableInEmergencyMode();
    error TableFull();
    error AlreadyJoined();
    error InvalidBuyInAmount(uint256 expected, uint256 actual);
    error InsufficientTableEscrow(uint256 available, uint256 requested);
    error NonceAlreadyUsed();
    error InvalidSignature();
    error EmergencyTimeoutNotReached(uint256 unlockTime, uint256 currentTime);
    error NothingToWithdraw();
    error InvalidGameMode();
    error NotAuthorized();
    error PlayerNotSeated();

    event TableCreated(
        bytes32 indexed tableId,
        address indexed creator,
        GameMode mode,
        uint256 buyIn,
        uint8 maxPlayers
    );
    event PlayerJoined(
        bytes32 indexed tableId,
        address indexed player,
        uint256 amount,
        uint8 currentPlayers,
        uint256 escrowBalance
    );
    event PayoutClaimed(
        bytes32 indexed tableId,
        address indexed player,
        uint256 amount,
        uint256 nonce
    );
    event EmergencyModeActivated(bytes32 indexed tableId, uint256 escrowSnapshot);
    event EmergencyWithdrawn(
        bytes32 indexed tableId,
        address indexed player,
        uint256 amount
    );
    event TableSettled(bytes32 indexed tableId);
    event SeatReleased(bytes32 indexed tableId, address indexed player);
    event ServerSignerUpdated(address indexed oldSigner, address indexed newSigner);

    constructor(
        address _usdc,
        address _serverSigner,
        address _initialOwner
    ) EIP712("PokerEscrow", "1") Ownable(_initialOwner) {
        if (_usdc == address(0) || _serverSigner == address(0) || _initialOwner == address(0)) {
            revert InvalidAddress();
        }
        usdc = IERC20(_usdc);
        serverSigner = _serverSigner;
    }

    /**
     * @notice Creates a new poker table in escrow.
     * @param tableId Unique table identifier (typically keccak256 of the lobby UUID).
     * @param mode Game mode (Cash, Bounty, or Tournament).
     * @param buyIn Minimum buy-in for Cash mode, or exact fixed buy-in for Bounty/Tournament.
     * @param maxPlayers Maximum seated players allowed (between 2 and 7).
     */
    function createTable(
        bytes32 tableId,
        GameMode mode,
        uint256 buyIn,
        uint8 maxPlayers
    ) external {
        _createTable(tableId, mode, buyIn, maxPlayers, msg.sender);
    }

    /**
     * @notice Joins an existing poker table by depositing USDC into escrow.
     * @dev In Cash mode, `amount` must be >= `table.buyIn` for initial seating, and > 0 for top-ups.
     *      In Bounty/Tournament mode, `amount` must strictly equal `table.buyIn` and players may join once.
     */
    function joinTable(bytes32 tableId, uint256 amount) external nonReentrant {
        _joinTable(tableId, msg.sender, amount);
    }

    /**
     * @notice Convenience helper to create a table and deposit the creator's buy-in in a single transaction.
     */
    function createAndJoinTable(
        bytes32 tableId,
        GameMode mode,
        uint256 buyIn,
        uint8 maxPlayers,
        uint256 joinAmount
    ) external nonReentrant {
        _createTable(tableId, mode, buyIn, maxPlayers, msg.sender);
        _joinTable(tableId, msg.sender, joinAmount);
    }

    /**
     * @notice Claims USDC winnings or remaining cash stack using an EIP-712 voucher signed by `serverSigner`.
     * @param tableId Table identifier covered by the voucher.
     * @param player Recipient player address.
     * @param amount USDC amount (6 decimals) authorized for withdrawal.
     * @param nonce Unique per-table per-player nonce preventing replay attacks.
     * @param signature EIP-712 ECDSA signature from `serverSigner`.
     */
    function claimPayout(
        bytes32 tableId,
        address player,
        uint256 amount,
        uint256 nonce,
        bytes calldata signature
    ) external nonReentrant {
        if (player == address(0)) revert InvalidAddress();
        if (amount == 0) revert InvalidAmount();

        Table storage table = _tables[tableId];
        if (!table.exists) revert TableNotFound();
        if (table.emergencyMode) revert TableInEmergencyMode();
        if (table.settled) revert TableAlreadySettled();
        if (usedNonces[tableId][player][nonce]) revert NonceAlreadyUsed();
        if (amount > table.escrowBalance) {
            revert InsufficientTableEscrow(table.escrowBalance, amount);
        }

        bytes32 digest = _computePayoutDigest(tableId, player, amount, nonce);
        address recovered = ECDSA.recover(digest, signature);
        if (recovered != serverSigner) revert InvalidSignature();

        usedNonces[tableId][player][nonce] = true;

        uint256 deposit = playerDeposits[tableId][player];
        if (deposit > 0) {
            playerDeposits[tableId][player] = 0;
            table.activeDeposits -= deposit;
        }

        table.escrowBalance -= amount;
        table.lastActivityAt = block.timestamp;

        if (table.mode == GameMode.Cash && isSeated[tableId][player]) {
            isSeated[tableId][player] = false;
            table.currentPlayers -= 1;
        }

        if (table.escrowBalance == 0 && table.mode != GameMode.Cash) {
            table.settled = true;
            emit TableSettled(tableId);
        }

        usdc.safeTransfer(player, amount);
        emit PayoutClaimed(tableId, player, amount, nonce);
    }

    /**
     * @notice Trustless safety valve: allows depositors to reclaim their buy-in if the table remains
     *         unsettled and inactive for at least 24 hours.
     * @dev Once activated on a table, `claimPayout` is locked so emergency refunds cannot race vouchers.
     *      If prior partial cashouts reduced table escrow below active deposits, remaining players receive
     *      a pro-rata share of the table's remaining escrow without affecting other tables.
     */
    function emergencyWithdraw(bytes32 tableId) external nonReentrant {
        Table storage table = _tables[tableId];
        if (!table.exists) revert TableNotFound();
        if (table.settled || table.escrowBalance == 0) revert TableAlreadySettled();

        uint256 unlockTime = table.lastActivityAt + EMERGENCY_TIMEOUT;
        if (block.timestamp < unlockTime) {
            revert EmergencyTimeoutNotReached(unlockTime, block.timestamp);
        }

        uint256 deposit = playerDeposits[tableId][msg.sender];
        if (deposit == 0) revert NothingToWithdraw();

        if (!table.emergencyMode) {
            table.emergencyMode = true;
            table.emergencyEscrowSnapshot = table.escrowBalance;
            table.emergencyDepositsSnapshot = table.activeDeposits;
            emit EmergencyModeActivated(tableId, table.emergencyEscrowSnapshot);
        }

        uint256 refund;
        if (table.emergencyEscrowSnapshot >= table.emergencyDepositsSnapshot) {
            refund = deposit;
        } else {
            refund = Math.mulDiv(
                deposit,
                table.emergencyEscrowSnapshot,
                table.emergencyDepositsSnapshot
            );
        }

        if (refund > table.escrowBalance) {
            refund = table.escrowBalance;
        }

        playerDeposits[tableId][msg.sender] = 0;
        table.activeDeposits -= deposit;
        table.escrowBalance -= refund;

        if (table.mode == GameMode.Cash && isSeated[tableId][msg.sender]) {
            isSeated[tableId][msg.sender] = false;
            table.currentPlayers -= 1;
        }

        if (table.escrowBalance == 0) {
            table.settled = true;
            emit TableSettled(tableId);
        }

        if (refund > 0) {
            usdc.safeTransfer(msg.sender, refund);
        }

        emit EmergencyWithdrawn(tableId, msg.sender, refund);
    }

    /**
     * @notice Frees an empty/busted player seat in a Cash table without modifying escrow or deposit accounting.
     * @dev Callable only by owner or serverSigner for Cash tables so long-running Cash tables stay open.
     */
    function releaseSeat(bytes32 tableId, address player) external {
        if (msg.sender != owner() && msg.sender != serverSigner) revert NotAuthorized();
        if (player == address(0)) revert InvalidAddress();

        Table storage table = _tables[tableId];
        if (!table.exists) revert TableNotFound();
        if (table.mode != GameMode.Cash) revert InvalidGameMode();
        if (!isSeated[tableId][player]) revert PlayerNotSeated();

        isSeated[tableId][player] = false;
        table.currentPlayers -= 1;
        emit SeatReleased(tableId, player);
    }

    /**
     * @notice Updates the authorized game server signer address used for EIP-712 payout vouchers.
     */
    function setServerSigner(address newServerSigner) external onlyOwner {
        if (newServerSigner == address(0)) revert InvalidAddress();
        address oldSigner = serverSigner;
        serverSigner = newServerSigner;
        emit ServerSignerUpdated(oldSigner, newServerSigner);
    }

    /**
     * @notice Returns full table state for a given `tableId`.
     */
    function getTable(bytes32 tableId) external view returns (Table memory) {
        return _tables[tableId];
    }

    /**
     * @notice Computes the EIP-712 digest that `serverSigner` must sign for `claimPayout`.
     */
    function getPayoutDigest(
        bytes32 tableId,
        address player,
        uint256 amount,
        uint256 nonce
    ) external view returns (bytes32) {
        return _computePayoutDigest(tableId, player, amount, nonce);
    }

    /**
     * @notice Exposes the EIP-712 domain separator for off-chain verifiers.
     */
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /**
     * @notice Checks whether `player` can currently execute an emergency withdrawal and estimates the refund.
     */
    function canEmergencyWithdraw(
        bytes32 tableId,
        address player
    ) external view returns (bool eligible, uint256 unlockTime, uint256 estimatedRefund) {
        Table storage table = _tables[tableId];
        if (!table.exists || table.settled || table.escrowBalance == 0) {
            return (false, 0, 0);
        }

        unlockTime = table.lastActivityAt + EMERGENCY_TIMEOUT;
        uint256 deposit = playerDeposits[tableId][player];
        if (deposit == 0) {
            return (false, unlockTime, 0);
        }

        uint256 escrowSnap = table.emergencyMode ? table.emergencyEscrowSnapshot : table.escrowBalance;
        uint256 depositsSnap = table.emergencyMode ? table.emergencyDepositsSnapshot : table.activeDeposits;

        if (escrowSnap >= depositsSnap) {
            estimatedRefund = deposit;
        } else {
            estimatedRefund = Math.mulDiv(deposit, escrowSnap, depositsSnap);
        }
        if (estimatedRefund > table.escrowBalance) {
            estimatedRefund = table.escrowBalance;
        }

        eligible = block.timestamp >= unlockTime;
    }

    function _createTable(
        bytes32 tableId,
        GameMode mode,
        uint256 buyIn,
        uint8 maxPlayers,
        address creator
    ) internal {
        if (tableId == bytes32(0)) revert InvalidTableId();
        if (_tables[tableId].exists) revert TableAlreadyExists();
        if (buyIn == 0) revert InvalidBuyIn();
        if (maxPlayers < MIN_PLAYERS || maxPlayers > MAX_PLAYERS_CAP) revert InvalidMaxPlayers();

        _tables[tableId] = Table({
            exists: true,
            settled: false,
            emergencyMode: false,
            mode: mode,
            maxPlayers: maxPlayers,
            currentPlayers: 0,
            creator: creator,
            buyIn: buyIn,
            escrowBalance: 0,
            activeDeposits: 0,
            emergencyEscrowSnapshot: 0,
            emergencyDepositsSnapshot: 0,
            createdAt: block.timestamp,
            lastActivityAt: block.timestamp
        });

        emit TableCreated(tableId, creator, mode, buyIn, maxPlayers);
    }

    function _joinTable(bytes32 tableId, address player, uint256 amount) internal {
        if (amount == 0) revert InvalidAmount();

        Table storage table = _tables[tableId];
        if (!table.exists) revert TableNotFound();
        if (table.settled) revert TableAlreadySettled();
        if (table.emergencyMode) revert TableInEmergencyMode();

        if (table.mode == GameMode.Cash) {
            if (!isSeated[tableId][player]) {
                if (table.currentPlayers >= table.maxPlayers) revert TableFull();
                if (amount < table.buyIn) revert InvalidBuyInAmount(table.buyIn, amount);
                isSeated[tableId][player] = true;
                table.currentPlayers += 1;
            }
        } else {
            if (hasJoined[tableId][player] || isSeated[tableId][player]) revert AlreadyJoined();
            if (table.currentPlayers >= table.maxPlayers) revert TableFull();
            if (amount != table.buyIn) revert InvalidBuyInAmount(table.buyIn, amount);
            hasJoined[tableId][player] = true;
            isSeated[tableId][player] = true;
            table.currentPlayers += 1;
        }

        usdc.safeTransferFrom(player, address(this), amount);

        table.escrowBalance += amount;
        table.activeDeposits += amount;
        playerDeposits[tableId][player] += amount;
        table.lastActivityAt = block.timestamp;

        emit PlayerJoined(tableId, player, amount, table.currentPlayers, table.escrowBalance);
    }

    function _computePayoutDigest(
        bytes32 tableId,
        address player,
        uint256 amount,
        uint256 nonce
    ) internal view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(PAYOUT_TYPEHASH, tableId, player, amount, nonce)
        );
        return _hashTypedDataV4(structHash);
    }
}
