import { buildSalesReport } from "../utils/salesReport";
import { randomUUID } from "node:crypto";
import { businessDate, businessTimeZone } from "../utils/businessDate";
import { money, ordersInBusinessRange } from "../utils/financials";
import { asyncRoute } from "../middleware/asyncRoute";
import express from "express";
import { readDB, writeDB, appendAuditLog } from "../db/db";
import { authenticate } from "../middleware/authenticate";

const router = express.Router();

router.get("/api/expenses", authenticate(["admin", "manager"]), (req, res) => {
  const db = readDB();
  res.json(db.expenses || []);
});

router.post("/api/expenses", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  const { category, amount, description, date, paymentMethod = "external" } = req.body;
  const actor = (req as any).user;
  const value = money(amount);
  if (!category || !value || !["cash", "card", "external"].includes(paymentMethod)) {
    return res.status(400).json({ error: "الفئة والقيمة مطلوبة" });
  }

  const db = readDB();
  if (!db.expenses) db.expenses = [];

  const shift = db.shifts.find((entry: any) => entry.status === "open");
  if (!shift) return res.status(409).json({ error: "تسجيل المصروف يتطلب وردية مفتوحة" });
  const newExpense = {
    id: randomUUID(), paymentMethod, shiftId: paymentMethod === "cash" ? shift.id : null,
    category: String(category).trim(),
    amount: value / 100,
    description: description || "",
    date: date || businessDate(new Date(), businessTimeZone(db)),
    createdAt: new Date().toISOString(),
    createdBy: (req as any).user?.fullName || "مدير",
  };

  db.expenses.push(newExpense);
  appendAuditLog(db, "expense.created", actor.id, actor.fullName, newExpense.description, { entityId: newExpense.id, after: newExpense });
  await writeDB(db);
  res.json(newExpense);
}));

router.put("/api/expenses/:id", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { category, amount, description, date } = req.body;
  const value = money(amount);
  const actor = (req as any).user;

  const db = readDB();
  const expense = (db.expenses || []).find((e: any) => e.id === id);
  if (!expense) return res.status(404).json({ error: "المصروف غير موجود" });

  if (!db.shifts.some((shift: any) => shift.status === "open" && (!expense.shiftId || shift.id === expense.shiftId))) {
    return res.status(409).json({ error: "تعديل المصروف يتطلب وردية مفتوحة" });
  }
  const before = { ...expense };
  if (amount !== undefined && !value) return res.sendStatus(400);
  expense.category = category ?? expense.category;
  expense.amount = amount !== undefined ? value / 100 : expense.amount;
  expense.description = description ?? expense.description;
  expense.date = date ?? expense.date;

  appendAuditLog(db, "expense.updated", actor.id, actor.fullName, "تعديل مصروف", { entityId: expense.id, before, after: expense });
  await writeDB(db);
  res.json(expense);
}));

router.delete("/api/expenses/:id", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  const { id } = req.params;
  const db = readDB();
  if (!db.expenses) db.expenses = [];
  const index = db.expenses.findIndex((e: any) => e.id === id);
  if (index === -1) return res.status(404).json({ error: "المصروف غير موجود" });

  const actor = (req as any).user;
  const expense = db.expenses[index];
  if (!db.shifts.some((shift: any) => shift.status === "open" && (!expense.shiftId || shift.id === expense.shiftId))) {
    return res.status(409).json({ error: "حذف المصروف يتطلب وردية مفتوحة" });
  }
  const removed = db.expenses.splice(index, 1)[0];
  appendAuditLog(db, "expense.deleted", actor.id, actor.fullName, "حذف مصروف", { entityId: removed.id, before: removed });
  await writeDB(db);
  res.json({ success: true });
}));

router.get("/api/finances/summary", authenticate(["admin", "manager"]), (req, res) => {
  const { from, to } = req.query;
  const db = readDB();

  const start = from ? String(from) : "0001-01-01";
  const end = to ? String(to) : businessDate(new Date(), businessTimeZone(db));
  const completedOrders = ordersInBusinessRange(db, start, end);
  const { totalSales, totalCost: totalCOGS } = buildSalesReport(db, completedOrders, undefined, start, end);

  // 3. Filter expenses in range
  const expensesList = (db.expenses || []).filter((e: any) => {
    return e.date >= start && e.date <= end;
  });

  const totalExpenses = expensesList.reduce((sum: number, e: any) => sum + Math.round((Number(e.amount) || 0) * 100), 0) / 100;

  // 4. Net Profit calculation
  const netProfit = Math.round((totalSales - totalExpenses - totalCOGS) * 100) / 100;

  res.json({
    totalSales,
    totalExpenses,
    totalCOGS,
    netProfit,
    ordersCount: completedOrders.length,
    expensesCount: expensesList.length,
  });
});

export default router;
