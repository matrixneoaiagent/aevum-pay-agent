// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";

import {AevumPay} from "../src/AevumPay.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";
import {SafeERC20} from "../src/libraries/SafeERC20.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {ReentrantERC20} from "./mocks/ReentrantERC20.sol";
import {FalseReturnERC20} from "./mocks/FalseReturnERC20.sol";

contract AevumPayTest is Test {
    // Mirrored events so `vm.expectEmit` can match the contract's logs.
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

    uint256 internal constant ONE_TUSD8 = 1e6;

    MockERC20 internal token;
    AevumPay internal pay;

    address internal merchant;
    address internal payer;
    address internal stranger;

    function setUp() public {
        // Realistic clock: invoice deadlines and createdAt depend on it.
        vm.warp(1_763_000_000); // 2025-11-12T00:00:00Z

        token = new MockERC20("tUSD8", "tUSD8", 6);
        pay = new AevumPay(IERC20(address(token)));

        merchant = makeAddr("merchant");
        payer = makeAddr("payer");
        stranger = makeAddr("stranger");

        token.mint(payer, 1_000 * ONE_TUSD8);

        vm.prank(payer);
        token.approve(address(pay), type(uint256).max);
    }

    // ---------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------

    function _create(uint256 amount, string memory memo, uint64 dueAt) internal returns (uint256) {
        vm.prank(merchant);
        return pay.createInvoice(amount, memo, dueAt);
    }

    function _createDefault() internal returns (uint256) {
        return _create(100 * ONE_TUSD8, "Design work - March", 0);
    }

    // ---------------------------------------------------------------------
    // createInvoice
    // ---------------------------------------------------------------------

    function test_CreateInvoice_StoresInvoice() public {
        uint64 dueAt = uint64(block.timestamp + 7 days);
        uint256 id = _create(125 * ONE_TUSD8, "Landing page sprint", dueAt);

        assertEq(id, 1, "first id");
        assertEq(pay.invoiceCount(), 1, "invoice count");

        (
            address invMerchant,
            address invPayer,
            uint256 amount,
            uint64 createdAt,
            uint64 invDueAt,
            uint64 paidAt,
            AevumPay.Status status,
            string memory memo
        ) = pay.getInvoice(id);

        assertEq(invMerchant, merchant, "merchant");
        assertEq(invPayer, address(0), "payer");
        assertEq(amount, 125 * ONE_TUSD8, "amount");
        assertEq(createdAt, block.timestamp, "createdAt");
        assertEq(invDueAt, dueAt, "dueAt");
        assertEq(paidAt, 0, "paidAt");
        assertEq(uint8(status), uint8(AevumPay.Status.Unpaid), "status");
        assertEq(memo, "Landing page sprint", "memo");
    }

    function test_CreateInvoice_AssignsSequentialIds() public {
        uint256 first = _create(1 * ONE_TUSD8, "one", 0);
        uint256 second = _create(2 * ONE_TUSD8, "two", 0);
        uint256 third = _create(3 * ONE_TUSD8, "three", 0);

        assertEq(first, 1);
        assertEq(second, 2);
        assertEq(third, 3);
        assertEq(pay.invoiceCount(), 3);
    }

    function test_CreateInvoice_EmitsEvent() public {
        uint64 dueAt = uint64(block.timestamp + 1 days);

        vm.expectEmit(true, true, false, true, address(pay));
        emit InvoiceCreated(1, merchant, 42 * ONE_TUSD8, dueAt, "Event memo");

        _create(42 * ONE_TUSD8, "Event memo", dueAt);
    }

    function test_CreateInvoice_RevertsOnZeroAmount() public {
        vm.prank(merchant);
        vm.expectRevert(AevumPay.ZeroAmount.selector);
        pay.createInvoice(0, "zero", 0);
    }

    function test_CreateInvoice_RevertsOnMemoTooLong() public {
        bytes memory raw = new bytes(513);
        for (uint256 i = 0; i < raw.length; i++) {
            raw[i] = "a";
        }

        vm.prank(merchant);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPay.MemoTooLong.selector, 513, pay.MAX_MEMO_BYTES())
        );
        pay.createInvoice(1 * ONE_TUSD8, string(raw), 0);
    }

    function test_CreateInvoice_AcceptsMaxLengthMemo() public {
        bytes memory raw = new bytes(512);
        for (uint256 i = 0; i < raw.length; i++) {
            raw[i] = "b";
        }

        uint256 id = _create(1 * ONE_TUSD8, string(raw), 0);
        (, , , , , , , string memory memo) = pay.getInvoice(id);
        assertEq(bytes(memo).length, 512);
    }

    function test_CreateInvoice_RevertsOnPastDueAt() public {
        uint64 dueAt = uint64(block.timestamp - 1);

        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.DueAtInPast.selector, dueAt));
        pay.createInvoice(1 * ONE_TUSD8, "late", dueAt);
    }

    function test_CreateInvoice_RevertsOnDueAtNow() public {
        uint64 dueAt = uint64(block.timestamp);

        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.DueAtInPast.selector, dueAt));
        pay.createInvoice(1 * ONE_TUSD8, "now", dueAt);
    }

    function test_CreateInvoice_AllowsZeroDueAt() public {
        uint256 id = _create(1 * ONE_TUSD8, "no deadline", 0);
        (, , , , uint64 dueAt, , , ) = pay.getInvoice(id);
        assertEq(dueAt, 0);
    }

    function test_CreateInvoice_AllowsFutureDueAt() public {
        uint64 dueAt = uint64(block.timestamp + 30 days);
        uint256 id = _create(1 * ONE_TUSD8, "later", dueAt);
        (, , , , uint64 stored, , , ) = pay.getInvoice(id);
        assertEq(stored, dueAt);
    }

    function test_CreateInvoice_MerchantIsCaller() public {
        vm.prank(stranger);
        uint256 id = pay.createInvoice(1 * ONE_TUSD8, "stranger invoice", 0);

        (address invMerchant, , , , , , , ) = pay.getInvoice(id);
        assertEq(invMerchant, stranger);
    }

    // ---------------------------------------------------------------------
    // getInvoice / isPayable
    // ---------------------------------------------------------------------

    function test_GetInvoice_RevertsForUnknownId() public {
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceNotFound.selector, 99));
        pay.getInvoice(99);
    }

    function test_IsPayable_ReflectsLifecycle() public {
        uint256 id = _createDefault();
        assertTrue(pay.isPayable(id));

        vm.prank(payer);
        pay.payInvoice(id);
        assertFalse(pay.isPayable(id));

        assertFalse(pay.isPayable(999));
        assertFalse(pay.isPayable(0));
    }

    // ---------------------------------------------------------------------
    // payInvoice
    // ---------------------------------------------------------------------

    function test_PayInvoice_MovesTokensAndUpdatesState() public {
        uint256 id = _createDefault();
        uint256 payerBefore = token.balanceOf(payer);

        vm.prank(payer);
        pay.payInvoice(id);

        (
            ,
            address invPayer,
            uint256 amount,
            ,
            ,
            uint64 paidAt,
            AevumPay.Status status,
            string memory memo
        ) = pay.getInvoice(id);

        assertEq(invPayer, payer, "payer recorded");
        assertEq(uint8(status), uint8(AevumPay.Status.Paid), "status paid");
        assertEq(paidAt, block.timestamp, "paidAt");
        assertEq(memo, "Design work - March");
        assertEq(token.balanceOf(address(pay)), amount, "contract holds funds");
        assertEq(token.balanceOf(payer), payerBefore - amount, "payer debited");
    }

    function test_PayInvoice_EmitsEvent() public {
        uint256 id = _createDefault();

        vm.expectEmit(true, true, false, true, address(pay));
        emit InvoicePaid(id, payer, 100 * ONE_TUSD8);

        vm.prank(payer);
        pay.payInvoice(id);
    }

    function test_PayInvoice_RevertsOnDoublePay() public {
        uint256 id = _createDefault();

        vm.prank(payer);
        pay.payInvoice(id);

        vm.prank(payer);
        vm.expectRevert(
            abi.encodeWithSelector(
                AevumPay.InvalidStatus.selector, id, AevumPay.Status.Paid
            )
        );
        pay.payInvoice(id);
    }

    function test_PayInvoice_RevertsOnSecondPayer() public {
        uint256 id = _createDefault();

        vm.prank(payer);
        pay.payInvoice(id);

        token.mint(stranger, 100 * ONE_TUSD8);
        vm.prank(stranger);
        token.approve(address(pay), type(uint256).max);

        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPay.InvalidStatus.selector, id, AevumPay.Status.Paid)
        );
        pay.payInvoice(id);
    }

    function test_PayInvoice_RevertsWithoutAllowance() public {
        uint256 id = _createDefault();
        address noApproval = makeAddr("noApproval");
        token.mint(noApproval, 100 * ONE_TUSD8);

        vm.prank(noApproval);
        vm.expectRevert(bytes("MockERC20: insufficient allowance"));
        pay.payInvoice(id);
    }

    function test_PayInvoice_RevertsWithInsufficientBalance() public {
        uint256 id = _createDefault();
        address broke = makeAddr("broke");

        vm.prank(broke);
        token.approve(address(pay), type(uint256).max);

        vm.prank(broke);
        vm.expectRevert(bytes("MockERC20: insufficient balance"));
        pay.payInvoice(id);
    }

    function test_PayInvoice_RevertsAfterDueDate() public {
        uint64 dueAt = uint64(block.timestamp + 1 days);
        uint256 id = _create(100 * ONE_TUSD8, "due soon", dueAt);

        vm.warp(uint256(dueAt) + 1);

        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceExpired.selector, id, dueAt));
        pay.payInvoice(id);
    }

    function test_PayInvoice_AllowedExactlyAtDueDate() public {
        uint64 dueAt = uint64(block.timestamp + 1 days);
        uint256 id = _create(100 * ONE_TUSD8, "due soon", dueAt);

        vm.warp(uint256(dueAt));

        vm.prank(payer);
        pay.payInvoice(id);

        (, , , , , , AevumPay.Status status, ) = pay.getInvoice(id);
        assertEq(uint8(status), uint8(AevumPay.Status.Paid));
    }

    function test_PayInvoice_RevertsForUnknownId() public {
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceNotFound.selector, 1234));
        pay.payInvoice(1234);
    }

    // ---------------------------------------------------------------------
    // cancelInvoice
    // ---------------------------------------------------------------------

    function test_CancelInvoice_ByMerchant() public {
        uint256 id = _createDefault();

        vm.prank(merchant);
        pay.cancelInvoice(id);

        (, , , , , , AevumPay.Status status, ) = pay.getInvoice(id);
        assertEq(uint8(status), uint8(AevumPay.Status.Cancelled));
        assertFalse(pay.isPayable(id));
    }

    function test_CancelInvoice_EmitsEvent() public {
        uint256 id = _createDefault();

        vm.expectEmit(true, true, false, true, address(pay));
        emit InvoiceCancelled(id, merchant);

        vm.prank(merchant);
        pay.cancelInvoice(id);
    }

    function test_CancelInvoice_RevertsForNonMerchant() public {
        uint256 id = _createDefault();

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotMerchant.selector, id, stranger));
        pay.cancelInvoice(id);
    }

    function test_CancelInvoice_RevertsWhenPaid() public {
        uint256 id = _createDefault();

        vm.prank(payer);
        pay.payInvoice(id);

        vm.prank(merchant);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPay.InvalidStatus.selector, id, AevumPay.Status.Paid)
        );
        pay.cancelInvoice(id);
    }

    function test_PayInvoice_RevertsWhenCancelled() public {
        uint256 id = _createDefault();

        vm.prank(merchant);
        pay.cancelInvoice(id);

        vm.prank(payer);
        vm.expectRevert(
            abi.encodeWithSelector(
                AevumPay.InvalidStatus.selector, id, AevumPay.Status.Cancelled
            )
        );
        pay.payInvoice(id);
    }

    // ---------------------------------------------------------------------
    // refund
    // ---------------------------------------------------------------------

    function test_Refund_ReturnsFundsAndUpdatesState() public {
        uint256 id = _createDefault();
        uint256 payerBefore = token.balanceOf(payer);

        vm.prank(payer);
        pay.payInvoice(id);

        vm.prank(merchant);
        pay.refund(id);

        (, address invPayer, uint256 amount, , , , AevumPay.Status status, ) = pay.getInvoice(id);

        assertEq(uint8(status), uint8(AevumPay.Status.Refunded));
        assertEq(invPayer, payer, "payer retained for audit");
        assertEq(token.balanceOf(payer), payerBefore, "payer made whole");
        assertEq(token.balanceOf(address(pay)), 0, "contract drained by refund");
        assertGt(amount, 0);
    }

    function test_Refund_EmitsEvent() public {
        uint256 id = _createDefault();

        vm.prank(payer);
        pay.payInvoice(id);

        vm.expectEmit(true, true, true, true, address(pay));
        emit InvoiceRefunded(id, merchant, payer, 100 * ONE_TUSD8);

        vm.prank(merchant);
        pay.refund(id);
    }

    function test_Refund_RevertsForNonMerchant() public {
        uint256 id = _createDefault();

        vm.prank(payer);
        pay.payInvoice(id);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.NotMerchant.selector, id, stranger));
        pay.refund(id);
    }

    function test_Refund_RevertsWhenUnpaid() public {
        uint256 id = _createDefault();

        vm.prank(merchant);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPay.InvalidStatus.selector, id, AevumPay.Status.Unpaid)
        );
        pay.refund(id);
    }

    function test_Refund_RevertsOnDoubleRefund() public {
        uint256 id = _createDefault();

        vm.prank(payer);
        pay.payInvoice(id);

        vm.prank(merchant);
        pay.refund(id);

        vm.prank(merchant);
        vm.expectRevert(
            abi.encodeWithSelector(
                AevumPay.InvalidStatus.selector, id, AevumPay.Status.Refunded
            )
        );
        pay.refund(id);
    }

    function test_CancelInvoice_RevertsWhenRefunded() public {
        uint256 id = _createDefault();

        vm.prank(payer);
        pay.payInvoice(id);

        vm.prank(merchant);
        pay.refund(id);

        vm.prank(merchant);
        vm.expectRevert(
            abi.encodeWithSelector(
                AevumPay.InvalidStatus.selector, id, AevumPay.Status.Refunded
            )
        );
        pay.cancelInvoice(id);
    }

    function test_Refund_RevertsForUnknownId() public {
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPay.InvoiceNotFound.selector, 77));
        pay.refund(77);
    }

    // ---------------------------------------------------------------------
    // Solvency / accounting
    // ---------------------------------------------------------------------

    function test_ContractBalanceEqualsPaidMinusRefunded() public {
        uint256 a = _create(10 * ONE_TUSD8, "a", 0);
        uint256 b = _create(20 * ONE_TUSD8, "b", 0);
        uint256 c = _create(30 * ONE_TUSD8, "c", 0);

        vm.startPrank(payer);
        pay.payInvoice(a);
        pay.payInvoice(b);
        pay.payInvoice(c);
        vm.stopPrank();

        assertEq(token.balanceOf(address(pay)), 60 * ONE_TUSD8);

        vm.prank(merchant);
        pay.refund(b);

        assertEq(token.balanceOf(address(pay)), 40 * ONE_TUSD8);
    }

    // ---------------------------------------------------------------------
    // Reentrancy & token safety
    // ---------------------------------------------------------------------

    function test_Reentrancy_BlockedOnPay() public {
        ReentrantERC20 evilToken = new ReentrantERC20();
        AevumPay evilPay = new AevumPay(IERC20(address(evilToken)));

        vm.startPrank(merchant);
        uint256 targetId = evilPay.createInvoice(1 * ONE_TUSD8, "target", 0);
        uint256 paidId = evilPay.createInvoice(1 * ONE_TUSD8, "paid", 0);
        vm.stopPrank();

        evilToken.arm(evilPay, targetId, 1 * ONE_TUSD8);

        evilToken.mint(payer, 1 * ONE_TUSD8);
        vm.prank(payer);
        evilToken.approve(address(evilPay), type(uint256).max);

        vm.prank(payer);
        vm.expectRevert(AevumPay.Reentrancy.selector);
        evilPay.payInvoice(paidId);

        // The reentrant callback fired inside `transferFrom`; the lock made it
        // revert with `Reentrancy` and the whole outer payment rolled back.
        // (The token's own `reentryAttempted` flag is rolled back too, which is
        // exactly why the selector check above is the proof.)
    }

    function test_SafeERC20_RevertsOnFalseReturn() public {
        FalseReturnERC20 badToken = new FalseReturnERC20();
        AevumPay badPay = new AevumPay(IERC20(address(badToken)));

        vm.prank(merchant);
        uint256 id = badPay.createInvoice(1 * ONE_TUSD8, "bad token", 0);

        vm.prank(payer);
        vm.expectRevert(
            abi.encodeWithSelector(SafeERC20.SafeERC20FalseReturn.selector, address(badToken))
        );
        badPay.payInvoice(id);
    }

    function test_SafeERC20_RevertsOnNonContractToken() public {
        AevumPay brokenPay = new AevumPay(IERC20(address(0xBEEF)));

        vm.prank(merchant);
        uint256 id = brokenPay.createInvoice(1 * ONE_TUSD8, "no code", 0);

        vm.prank(payer);
        vm.expectRevert(
            abi.encodeWithSelector(SafeERC20.SafeERC20NotContract.selector, address(0xBEEF))
        );
        brokenPay.payInvoice(id);
    }

    function test_Constructor_RevertsOnZeroToken() public {
        vm.expectRevert(AevumPay.ZeroAddress.selector);
        new AevumPay(IERC20(address(0)));
    }

    function test_ContractRejectsEther() public {
        (bool ok, ) = address(pay).call{value: 1 ether}("");
        assertFalse(ok, "plain ETH transfer must revert");
        assertEq(address(pay).balance, 0);
    }

    // ---------------------------------------------------------------------
    // Fuzz
    // ---------------------------------------------------------------------

    function testFuzz_CreateAndPay(uint96 rawAmount, uint64 rawDueAt) public {
        uint256 amount = bound(uint256(rawAmount), 1, 1_000 * ONE_TUSD8);
        uint64 dueAt = rawDueAt == 0 ? 0 : uint64(bound(uint256(rawDueAt), block.timestamp + 1, block.timestamp + 365 days));

        token.mint(payer, amount);

        uint256 id = _create(amount, "fuzz", dueAt);
        (, , uint256 stored, , , , , ) = pay.getInvoice(id);
        assertEq(stored, amount);

        vm.prank(payer);
        pay.payInvoice(id);

        (, , , , , , AevumPay.Status status, ) = pay.getInvoice(id);
        assertEq(uint8(status), uint8(AevumPay.Status.Paid));
        assertEq(token.balanceOf(address(pay)), amount);
    }
}
