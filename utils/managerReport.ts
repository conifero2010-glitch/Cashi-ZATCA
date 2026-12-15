import { businessDate, businessTimeZone, getOrderBusinessDate, shiftBusinessDate } from "./businessDate";
import { money, ordersInBusinessRange, reconcileShift, refundsInScope, shiftOrders } from "./financials";
import { buildSalesReport } from "./salesReport";

export const reportScopes = ["shift", "today", "yesterday", "week", "month", "custom"] as const;
export const reportPayments = ["all", "cash", "card", "credit", "delivery"] as const;
export type ReportScope = typeof reportScopes[number];
export type ReportPayment = typeof reportPayments[number];

function calendarDate(input: unknown): input is string {
  if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return false;
  const date = new Date(input + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === input;
}
function offset(date: string, days: number) {
  const utc = new Date(date + "T00:00:00Z");
  utc.setUTCDate(utc.getUTCDate() + days);
  return utc.toISOString().slice(0, 10);
}

export function managerReport(db: any, scope: unknown, payment: unknown = "all", customFrom?: unknown, customTo?: unknown, now = new Date()) {
  if (!reportScopes.includes(scope as ReportScope) || !reportPayments.includes(payment as ReportPayment)) return null;
  const timeZone = businessTimeZone(db);
  const today = businessDate(now, timeZone);
  const shift = scope === "shift" ? db.shifts.find((entry: any) => entry.status === "open") : undefined;
  let from = today, to = today;
  if (scope === "shift" && shift) from = to = shiftBusinessDate(shift, db);
  if (scope === "yesterday") from = to = offset(today, -1);
  if (scope === "week") from = offset(today, -6);
  if (scope === "month") from = offset(today, -29);
  if (scope === "custom") {
    if (!calendarDate(customFrom) || !calendarDate(customTo) || customFrom > customTo) return null;
    from = customFrom;
    to = customTo;
  }
  const selected = (order: any) => payment === "all" || order?.payments?.some((entry: any) => entry.method === payment);
  const all = scope === "shift" ? (shift ? shiftOrders(db, shift.id) : []) : ordersInBusinessRange(db, from, to);
  const orders = all.filter(selected);
  const byId = payment === "all" ? null : new Map(db.orders.map((order: any) => [order.id, order]));
  const selectRefund = (refund: any) => !byId || selected(byId.get(refund.orderId));
  const dateFrom = scope === "shift" && !shift ? undefined : from;
  const dateTo = scope === "shift" && !shift ? undefined : to;
  const report = buildSalesReport(db, orders, shift?.id, dateFrom, dateTo, selectRefund);
  const exportRows = orders.map((order: any) => ({
    kind: "sale", id: order.orderNumber ?? order.id, date: getOrderBusinessDate(order, db), timestamp: order.createdAt,
    methods: (order.payments || []).map((entry: any) => entry.method).join(" + "),
    amount: (Math.round((Number(order.total) || 0) * 100) - (money(order.legacyRefundedAmount ?? order.refundedAmount ?? 0) ?? 0)) / 100,
  }));
  for (const refund of refundsInScope(db, shift?.id, dateFrom, dateTo).filter(selectRefund)) {
    exportRows.push({ kind: "refund", id: refund.id, date: refund.businessDate || businessDate(refund.createdAt, timeZone),
      timestamp: refund.createdAt, methods: (refund.payments || []).map((entry: any) => entry.method).join(" + "),
      amount: -(Number(refund.amount) || 0) });
  }
  return { ...report, scope, payment, timeZone, from, to,
    drawer: shift ? { openingCash: shift.openingCash, expectedCash: reconcileShift(db, shift).expectedCash } : null,
    orders: orders.slice().sort((a: any, b: any) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 50),
    exportRows };
}
