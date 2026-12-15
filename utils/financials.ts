import { businessDate, businessTimeZone, getOrderBusinessDate } from "./businessDate";
import { allocateMinorUnits } from "./allocation";

export const paidOrder = (order: any) => ["completed", "partially_refunded", "refunded"].includes(order.status);

export function money(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(value))) return null;
  const amount = Number(value);
  const cents = Math.round(amount * 100);
  return Number.isSafeInteger(cents) && amount >= 0 && Math.abs(amount * 100 - cents) < 0.000001 ? cents : null;
}

const cents = (value: unknown) => Math.round((Number(value) || 0) * 100);

export function shiftOrders(db: any, id: string) {
  return db.orders.filter((order: any) => order.shiftId === id && paidOrder(order));
}

export function ordersInBusinessRange(db: any, from: string, to: string) {
  return db.orders.filter((order: any) => {
    const date = getOrderBusinessDate(order, db);
    return paidOrder(order) && date && date >= from && date <= to;
  });
}

export function refundsInScope(db: any, shiftId?: string, from?: string, to?: string): any[] {
  return (db.refunds || []).filter((refund: any) => {
    if (shiftId) return refund.shiftId === shiftId;
    const date = refund.businessDate || businessDate(refund.createdAt, businessTimeZone(db));
    return !!from && !!to && !!date && date >= from && date <= to;
  });
}

export function summarizeSales(db: any, orders: any[], shiftId?: string, from?: string, to?: string, selectRefund?: (refund: any) => boolean) {
  let gross = 0, discounts = 0, tax = 0, paid = 0, refunds = 0;
  const sales = { cash: 0, card: 0, credit: 0, delivery: 0 };
  const refunded = { cash: 0, card: 0, credit: 0, delivery: 0 };
  for (const order of orders) {
    const amount = cents(order.total);
    const legacyRefund = cents(order.legacyRefundedAmount ?? order.refundedAmount);
    gross += cents(order.subtotal ?? order.total);
    discounts += cents(order.discountAmount);
    tax += cents(order.taxAmount);
    paid += amount;
    refunds += legacyRefund;
    const payments = order.payments || [];
    const weights = payments.map((payment: any) => cents(payment.amount));
    const completeAllocation = legacyRefund > 0 && amount > 0 &&
      weights.every((value: number) => Number.isSafeInteger(value) && value >= 0) &&
      weights.reduce((sum: number, value: number) => sum + value, 0) === amount;
    const shares = completeAllocation ? allocateMinorUnits(legacyRefund, weights) : null;
    for (const [index, payment] of payments.entries()) {
      if (!Object.hasOwn(sales, payment.method)) continue;
      const key = payment.method as keyof typeof sales;
      sales[key] += cents(payment.amount);
      if (amount) refunded[key] += shares?.[index] ?? Math.round(weights[index] * legacyRefund / amount);
    }
    if (amount) tax -= Math.round(cents(order.taxAmount) * legacyRefund / amount);
  }
  for (const refund of refundsInScope(db, shiftId, from, to).filter(selectRefund ?? (() => true))) {
    refunds += cents(refund.amount);
    tax -= cents(refund.taxAmount);
    for (const payment of refund.payments) {
      if (Object.hasOwn(refunded, payment.method)) refunded[payment.method as keyof typeof refunded] += cents(payment.amount);
    }
  }
  return {
    grossSales: gross / 100, totalDiscount: discounts / 100, totalTax: tax / 100,
    totalSales: (paid - refunds) / 100, totalRefunded: refunds / 100,
    cashSales: (sales.cash - refunded.cash) / 100, cardSales: (sales.card - refunded.card) / 100,
    deliverySales: (sales.delivery - refunded.delivery) / 100, creditSales: (sales.credit - refunded.credit) / 100,
    grossCashSales: sales.cash / 100, cashRefunds: refunded.cash / 100,
    orderCount: orders.length,
  };
}

export function reconcileShift(db: any, shift: any) {
  const sales = summarizeSales(db, shiftOrders(db, shift.id), shift.id);
  const collections = (db.customer_ledger || []).filter((entry: any) => entry.shiftId === shift.id && entry.type === "payment" && entry.method === "cash")
    .reduce((sum: number, entry: any) => sum + cents(entry.amount), 0);
  const cashExpenses = (db.expenses || []).filter((entry: any) => entry.shiftId === shift.id && entry.paymentMethod === "cash")
    .reduce((sum: number, entry: any) => sum + cents(entry.amount), 0);
  const drawer = (db.cash_movements || []).filter((entry: any) => entry.shiftId === shift.id);
  const deposits = drawer.filter((entry: any) => entry.type === "deposit").reduce((sum: number, entry: any) => sum + cents(entry.amount), 0);
  const withdrawals = drawer.filter((entry: any) => entry.type === "withdrawal").reduce((sum: number, entry: any) => sum + cents(entry.amount), 0);
  return {
    ...sales, cashCollections: collections / 100, cashExpenses: cashExpenses / 100,
    deposits: deposits / 100, withdrawals: withdrawals / 100,
    expectedCash: (cents(shift.openingCash) + cents(sales.cashSales) + collections - cashExpenses + deposits - withdrawals) / 100,
  };
}
