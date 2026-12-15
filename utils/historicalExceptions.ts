import { createHash } from "node:crypto";
import { money, paidOrder } from "./financials";

// Decisions annotate immutable source records. They never post sales or stock.
export function historicalExceptions(db: any) {
  const shifts = new Set(db.shifts.map((s: any) => s.id));
  const stock = new Set((db.inventory_items || []).map((i: any) => i.id));
  const decisions = new Map<string, any>((db.historical_decisions || []).map((d: any) => [d.key, d]));
  const entries = [];
  const tenders = new Map<string, number>();
  const postedTenders = new Map<string, number>();
  const idCounts = new Map<string, number>();
  for (const order of db.orders) idCounts.set(order.id, (idCounts.get(order.id) || 0) + 1);
  let postedGross = 0, unpostedReceipts = 0;
  function metadata(kind: string, record: any) {
    const digest = createHash("sha256").update(JSON.stringify(record)).digest("hex");
    const key = kind + "-" + digest;
    const decision = decisions.get(key);
    return { key, kind, sourceId: record.id, status: decision ? "reviewed" : "pending", decision };
  }
  for (const order of db.orders) {
    const posted = paidOrder(order);
    const amount = money(order.total);
    if (posted && amount !== null) postedGross += amount;
    if (posted && Array.isArray(order.payments)) {
      for (const p of order.payments) {
        const value = money(p?.amount);
        if (typeof p?.method === "string" && value !== null) {
          postedTenders.set(p.method, (postedTenders.get(p.method) || 0) + value);
        }
      }
    }
    if ((!posted && order.status) || (posted && shifts.has(order.shiftId))) continue;
    const payments = Array.isArray(order.payments) ? order.payments : [];
    const supported = payments.length > 0 && payments.every((p: any) =>
      typeof p?.method === "string" && p.method.length > 0 && money(p.amount) !== null);
    const balanced = typeof order.id === "string" && order.id.length > 0 && idCounts.get(order.id) === 1 && amount !== null && supported &&
      payments.reduce((sum: number, p: any) => sum + money(p.amount)!, 0) === amount;
    if (!posted && balanced) {
      unpostedReceipts += amount!;
      for (const p of payments) tenders.set(p.method, (tenders.get(p.method) || 0) + money(p.amount)!);
    }
    entries.push({ ...metadata("invoice", order), shiftId: order.shiftId, employeeId: order.cashierId,
      recordedAt: order.createdAt || order.syncedAt, total: order.total, payments,
      missingShift: !shifts.has(order.shiftId), missingStatus: !order.status,
      basis: posted ? "posted" : balanced ? "unposted-receipt" : "unverified-amount" });
  }
  for (const tx of db.inventory_transactions || []) {
    if (stock.has(tx.inventoryItemId)) continue;
    entries.push({ ...metadata("inventory", tx), itemId: tx.inventoryItemId, quantity: tx.changeQty,
      orderId: tx.orderId, recordedAt: tx.createdAt, employeeId: tx.createdBy });
  }
  return { entries, postedGross: postedGross / 100, unpostedReceipts: unpostedReceipts / 100,
    grossIncludingUnpostedReceipts: (postedGross + unpostedReceipts) / 100,
    postedPayments: Object.fromEntries([...postedTenders].map(([method, cents]) => [method, cents / 100])),
    unpostedPayments: Object.fromEntries([...tenders].map(([method, cents]) => [method, cents / 100])) };
}
