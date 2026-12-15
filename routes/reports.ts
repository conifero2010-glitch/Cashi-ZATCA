import { buildSalesReport } from "../utils/salesReport";
import { businessDate, businessTimeZone, shiftBusinessDate } from "../utils/businessDate";
import { ordersInBusinessRange, shiftOrders, summarizeSales } from "../utils/financials";
import express from "express";
import { readDB } from "../db/db";
import { authenticate } from "../middleware/authenticate";
import { managerReport } from "../utils/managerReport";

const router = express.Router();
router.get("/api/reports/manager-scope", authenticate(["admin", "manager"]), (req, res) => {
  const report = managerReport(readDB(), req.query.scope, req.query.payment, req.query.from, req.query.to);
  if (!report) return res.status(400).json({ error: "اختر فترة صالحة للتقرير." });
  res.set("Cache-Control", "no-store").json(report);
});

// تقريب لمنزلتين عشريتين
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function buildEndOfDay(db: any, date: string, targetShift?: any) {
    const orders = targetShift ? shiftOrders(db, targetShift.id) : ordersInBusinessRange(db, date, date);
    const { categoryDetails: categories, hourly, staffPerformance, categorySales, chartData, topSelling, ...financials } = buildSalesReport(db, orders, targetShift?.id, date, date);
    const expenses = (db.expenses || []).filter((e: any) => targetShift ? e.shiftId === targetShift.id : e.date === date);
    const totalExpenses = r2(expenses.reduce((s: number, e: any) => s + (Number(e.amount) || 0), 0));

    const shifts = db.shifts
      .filter((s: any) => targetShift ? s.id === targetShift.id : shiftBusinessDate(s, db) === date)
      .map((s: any) => ({
        id: s.id,
        shiftNumber: s.shiftNumber,
        cashierName: s.cashierName,
        openedAt: s.openedAt,
        closedAt: s.closedAt || null,
        status: s.status,
        openingCash: Number(s.openingCash) || 0,
        actualCash: s.actualCash != null ? Number(s.actualCash) : (s.closingCash != null ? Number(s.closingCash) : null),
        expectedCash: s.expectedCash != null ? Number(s.expectedCash) : null,
        cashDifference: s.cashDifference != null ? Number(s.cashDifference) : null,
      }));

    const topItems = categories
      .flatMap((c: any) => c.items.map((i: any) => ({ ...i, category: c.name })))
      .sort((a: any, b: any) => b.qty - a.qty)
      .slice(0, 10);

    return {
      date,
      generatedAt: targetShift?.closedAt || new Date().toISOString(),
      presentation: { businessName: db.settings?.businessNameAr || "Cashi", currency: db.settings?.currency || "ر.س", timeZone: businessTimeZone(db) },
      summary: {
        ...financials,
        otherSales: r2(financials.deliverySales + financials.creditSales),
        avgOrderValue: orders.length ? r2(financials.totalSales / orders.length) : 0,
        grossCost: financials.totalCost, grossProfit: financials.profit,
        totalExpenses, netProfit: r2(financials.profit - totalExpenses),
      },
      categories,
      cashiers: staffPerformance,
      hourly,
      expenses,
      shifts,
      topItems,
    };
}

router.get("/api/reports/end-of-day", authenticate(["admin", "manager", "cashier"]), (req, res) => {
  const db = readDB();
  const targetShift = req.query.shiftId ? db.shifts.find((shift: any) => shift.id === req.query.shiftId) : undefined;
  if (req.query.shiftId && !targetShift) return res.sendStatus(404);
  const actor = (req as any).user;
  if (targetShift && actor.role === "cashier" && targetShift.cashierId !== actor.id) return res.sendStatus(403);
  const date = targetShift ? shiftBusinessDate(targetShift, db) : String(req.query.date || businessDate(new Date(), businessTimeZone(db)));
  return res.set("Cache-Control", "no-store").json(targetShift?.zReport ?? buildEndOfDay(db, date, targetShift));
});

// ═══════════════════════════════════════════════════════
// المراقبة اللحظية — حالة الكاشير والتعاملات اليومية
// GET /api/manager/live
// ═══════════════════════════════════════════════════════
router.get("/api/manager/live", authenticate(["admin", "manager"]), (_req, res) => {
  const db = readDB();
  const today = businessDate(new Date(), businessTimeZone(db));
  const activeShift = db.shifts.find((shift: any) => shift.status === "open") || null;
  const orders = activeShift ? shiftOrders(db, activeShift.id) : ordersInBusinessRange(db, today, today);
  const { totalSales: todaySales, cashSales: todayCash, cardSales: todayCard } = summarizeSales(db, orders, activeShift?.id, today, today);
  const cashierMap: any = {};

  for (const o of orders) {
    const net = r2((o.total || 0) - (o.refundedAmount || 0));
    const id = o.cashierId || "unknown";
    if (!cashierMap[id]) cashierMap[id] = { id, name: o.cashierName || "كاشير", orders: 0, sales: 0, lastActivityAt: o.createdAt };
    cashierMap[id].orders++;
    cashierMap[id].sales = r2(cashierMap[id].sales + net);
    if (new Date(o.createdAt) > new Date(cashierMap[id].lastActivityAt)) {
      cashierMap[id].lastActivityAt = o.createdAt;
    }
  }


  // آخر عمليات دخول اليوم (من سجل التدقيق)
  const lastLogins = (db.audit_logs || [])
    .filter((l: any) => {
      const d = new Date(l.createdAt);
      return businessDate(d, businessTimeZone(db)) === today && l.action && l.action.includes("دخول");
    })
    .slice(-10)
    .reverse()
    .map((l: any) => ({ userName: l.userName, action: l.action, at: l.createdAt }));

  const recentOrders = orders
    .slice(-10)
    .reverse()
    .map((o: any) => ({
      id: o.id,
      orderNumber: o.orderNumber,
      cashierName: o.cashierName,
      total: o.total,
      orderType: o.orderType,
      status: o.status,
      createdAt: o.createdAt,
      itemsCount: (o.items || []).length,
    }));

  res.json({
    scope: activeShift ? "shift" : "business-day",
    now: new Date().toISOString(),
    activeShift: activeShift
      ? {
          shiftNumber: activeShift.shiftNumber,
          cashierName: activeShift.cashierName,
          openedAt: activeShift.openedAt,
          openingCash: activeShift.openingCash,
        }
      : null,
    today: {
      date: today,
      sales: r2(todaySales),
      cash: r2(todayCash),
      card: r2(todayCard),
      orderCount: orders.length,
      heldOrdersCount: activeShift ? db.held_orders.filter((order: any) => order.shiftId === activeShift.id).length : 0,
    },
    cashiers: Object.values(cashierMap).sort((a: any, b: any) => b.sales - a.sales),
    recentOrders,
    lastLogins,
    lowStockCount: (db.inventory_items || []).filter((i: any) => i.quantity <= (i.lowStockThreshold || 0)).length,
  });
});

export default router;
