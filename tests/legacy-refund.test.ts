import assert from "node:assert/strict";
import test from "node:test";
import { summarizeSales } from "../utils/financials";

test("one refunded halala is allocated once across two equal historical tenders", () => {
  const order = { total: 2, refundedAmount: 0.01, payments: [{method:"cash",amount:1},{method:"card",amount:1}] };
  const report = summarizeSales({}, [order]);
  assert.equal(report.totalSales, 1.99);
  assert.equal(report.cashSales, 0.99);
  assert.equal(report.cardSales, 1);
});
