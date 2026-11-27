// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "./interfaces/IERC20.sol";
import {SafeERC20} from "./libraries/SafeERC20.sol";

/// @title AevumPay
/// @author Aevum Pay Agent team
/// @notice Invoice and settlement primitive for a single ERC-20 stablecoin.
///         A merchant creates an invoice, a payer settles it with
///         `transferFrom`, and the merchant may cancel an unpaid invoice or
///         refund a paid one. There is no owner, no admin, no fee switch and no
///         upgrade path: once deployed, the rules are fixed.
/// @dev Security model:
///      - Checks-effects-interactions on every state-changing path.
///      - A reentrancy lock additionally guards the two functions that move
///        tokens (`payInvoice`, `refund`).
///      - Token transfers go through a vendored SafeERC20 that rejects
///        non-contract tokens and tokens that return `false`.
///      - Funds are segregated by invoice amount; the contract never sweeps
///        balances, so one invoice can never spend another invoice's money.
contract AevumPay {
    using SafeERC20 for IERC20;

    // ---------------------------------------------------------------------
    // Types
    // ---------------------------------------------------------------------

    enum Status {
        Unpaid,
        Paid,
        Cancelled,
        Refunded
    }

    struct Invoice {
        address merchant;
        address payer;
        uint64 createdAt;
        uint64 dueAt;
        uint64 paidAt;
        Status status;
        uint256 amount;
        string memo;
    }

    // ---------------------------------------------------------------------
    // Constants & immutables
    // ---------------------------------------------------------------------

    /// @notice Maximum memo length in bytes. Keeps invoice creation cheap and
    ///         prevents unbounded calldata/storage griefing.
    uint256 public constant MAX_MEMO_BYTES = 512;

    /// @notice The ERC-20 token used for settlement (tUSD8 on Aevum testnet).
    IERC20 public immutable token;

    // ---------------------------------------------------------------------
    // Storage
    // ---------------------------------------------------------------------

    /// @notice Number of invoices ever created. Invoice ids start at 1.
    uint256 public invoiceCount;

    mapping(uint256 id => Invoice invoice) private _invoices;

    /// @dev 1 = unlocked, 2 = locked. Initialised in the constructor.
    uint256 private _reentrancyLock = 1;

    // ---------------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------------

    event InvoiceCreated(
        uint256 indexed id,
        address indexed merchant,
        uint256 amount,
        uint64 dueAt,
        string memo
    );
    event InvoicePaid(uint256 indexed id, address indexed payer, uint256 amount);
    event InvoiceCancelled(uint256 indexed id, address indexed merchant);
    event InvoiceRefunded(
        uint256 indexed id,
        address indexed merchant,
        address indexed payer,
        uint256 amount
    );

    // ---------------------------------------------------------------------
    // Errors
    // ---------------------------------------------------------------------

    error ZeroAddress();
    error ZeroAmount();
    error MemoTooLong(uint256 length, uint256 maxLength);
    error DueAtInPast(uint64 dueAt);
    error InvoiceNotFound(uint256 id);
    error NotMerchant(uint256 id, address caller);
    error InvalidStatus(uint256 id, Status status);
    error InvoiceExpired(uint256 id, uint64 dueAt);
    error Reentrancy();

    // ---------------------------------------------------------------------
    // Modifiers
    // ---------------------------------------------------------------------

    modifier nonReentrant() {
        if (_reentrancyLock != 1) revert Reentrancy();
        _reentrancyLock = 2;
        _;
        _reentrancyLock = 1;
    }

    // ---------------------------------------------------------------------
    // Constructor
    // ---------------------------------------------------------------------

    /// @param token_ Address of the settlement ERC-20 (tUSD8).
    constructor(IERC20 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    // ---------------------------------------------------------------------
    // Merchant actions
    // ---------------------------------------------------------------------

    /// @notice Create an invoice payable in `token`.
    /// @param amount Amount in token base units (tUSD8 has 6 decimals).
    /// @param memo Human-readable description, max `MAX_MEMO_BYTES` bytes.
    /// @param dueAt Unix timestamp after which payment is rejected. Use 0 for
    ///        an invoice that never expires.
    /// @return id The new invoice id (starts at 1).
    function createInvoice(
        uint256 amount,
        string calldata memo,
        uint64 dueAt
    ) external returns (uint256 id) {
        if (amount == 0) revert ZeroAmount();

        uint256 memoLength = bytes(memo).length;
        if (memoLength > MAX_MEMO_BYTES) revert MemoTooLong(memoLength, MAX_MEMO_BYTES);
        // forge-lint: disable-next-line(block-timestamp)
        if (dueAt != 0 && dueAt <= block.timestamp) revert DueAtInPast(dueAt);

        id = ++invoiceCount;
        _invoices[id] = Invoice({
            merchant: msg.sender,
            payer: address(0),
            createdAt: uint64(block.timestamp),
            dueAt: dueAt,
            paidAt: 0,
            status: Status.Unpaid,
            amount: amount,
            memo: memo
        });

        emit InvoiceCreated(id, msg.sender, amount, dueAt, memo);
    }

    /// @notice Cancel an unpaid invoice. Merchant only.
    /// @param id Invoice id.
    function cancelInvoice(uint256 id) external {
        Invoice storage invoice = _getInvoice(id);
        if (msg.sender != invoice.merchant) revert NotMerchant(id, msg.sender);
        if (invoice.status != Status.Unpaid) revert InvalidStatus(id, invoice.status);

        invoice.status = Status.Cancelled;

        emit InvoiceCancelled(id, msg.sender);
    }

    /// @notice Refund a paid invoice in full to the original payer. Merchant only.
    /// @param id Invoice id.
    function refund(uint256 id) external nonReentrant {
        Invoice storage invoice = _getInvoice(id);
        if (msg.sender != invoice.merchant) revert NotMerchant(id, msg.sender);
        if (invoice.status != Status.Paid) revert InvalidStatus(id, invoice.status);

        address payer = invoice.payer;
        uint256 amount = invoice.amount;

        // Effects before interactions.
        invoice.status = Status.Refunded;

        emit InvoiceRefunded(id, msg.sender, payer, amount);

        token.safeTransfer(payer, amount);
    }

    // ---------------------------------------------------------------------
    // Payer actions
    // ---------------------------------------------------------------------

    /// @notice Pay an invoice. The caller must have approved this contract for
    ///         at least `amount` of `token`.
    /// @param id Invoice id.
    function payInvoice(uint256 id) external nonReentrant {
        Invoice storage invoice = _getInvoice(id);

        if (invoice.status != Status.Unpaid) revert InvalidStatus(id, invoice.status);
        // forge-lint: disable-next-line(block-timestamp)
        if (invoice.dueAt != 0 && block.timestamp > invoice.dueAt) {
            revert InvoiceExpired(id, invoice.dueAt);
        }

        // Effects before interactions.
        invoice.status = Status.Paid;
        invoice.payer = msg.sender;
        invoice.paidAt = uint64(block.timestamp);

        emit InvoicePaid(id, msg.sender, invoice.amount);

        token.safeTransferFrom(msg.sender, address(this), invoice.amount);
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    /// @notice Read the full invoice record.
    function getInvoice(uint256 id)
        external
        view
        returns (
            address merchant,
            address payer,
            uint256 amount,
            uint64 createdAt,
            uint64 dueAt,
            uint64 paidAt,
            Status status,
            string memory memo
        )
    {
        Invoice storage invoice = _getInvoice(id);
        return (
            invoice.merchant,
            invoice.payer,
            invoice.amount,
            invoice.createdAt,
            invoice.dueAt,
            invoice.paidAt,
            invoice.status,
            invoice.memo
        );
    }

    /// @notice True when the invoice can currently be paid.
    function isPayable(uint256 id) external view returns (bool) {
        Invoice storage invoice = _invoices[id];
        if (invoice.merchant == address(0)) return false;
        if (invoice.status != Status.Unpaid) return false;
        // forge-lint: disable-next-line(block-timestamp)
        if (invoice.dueAt != 0 && block.timestamp > invoice.dueAt) return false;
        return true;
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    function _getInvoice(uint256 id) private view returns (Invoice storage invoice) {
        invoice = _invoices[id];
        if (invoice.merchant == address(0)) revert InvoiceNotFound(id);
    }
}
