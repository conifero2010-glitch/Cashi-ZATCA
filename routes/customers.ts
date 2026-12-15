import { randomUUID } from "node:crypto";
import { money } from "../utils/financials";
import { asyncRoute } from "../middleware/asyncRoute";
import express from "express";
import { readDB, writeDB, appendAuditLog } from "../db/db";
import { authenticate } from "../middleware/authenticate";

const router = express.Router();

router.get("/api/customers", authenticate(["admin", "manager", "cashier"]), (req, res) => {
  const { search } = req.query;
  const db = readDB();
  let list = db.customers || [];
  if (search) {
    const q = String(search).toLowerCase();
    list = list.filter((c: any) => String(c.name || "").toLowerCase().includes(q) || (c.phone || "").includes(q));
  }
  res.json(list);
});

router.get("/api/customers/:id", authenticate(["admin", "manager", "cashier"]), (req, res) => {
  const { id } = req.params;
  const db = readDB();
  const customer = (db.customers || []).find((c: any) => c.id === id);
  if (!customer) return res.status(404).json({ error: "العميل غير موجود" });
  const orders = (db.orders || []).filter((o: any) => o.customerId === id);
  res.json({ customer, orders });
});

router.post("/api/customers", authenticate(["admin", "manager", "cashier"]), asyncRoute(async (req, res) => {
  const { name = req.body.fullName, phone, email, notes } = req.body;
  const db = readDB();
  if (!db.customers) db.customers = [];
  if (!name || !String(name).trim()) return res.status(400).json({ error: "اسم العميل مطلوب" });

  const existing = phone && db.customers.find((entry: any) => entry.phone === phone);
  if (existing) return res.json(existing);
  const newCustomer = {
    id: "cust-" + randomUUID(),
    name: String(name).trim(),
    phone: phone || "",
    email: email || "",
    points: 0,
    loyaltyPoints: 0,
    creditBalance: 0,
    totalSpent: 0,
    visitsCount: 0,
    notes: notes || "",
    createdAt: new Date().toISOString(),
  };
  db.customers.push(newCustomer);
  await writeDB(db);
  res.json(newCustomer);
}));

router.put("/api/customers/:id", authenticate(["admin", "manager", "cashier"]), asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { name, phone, email, notes } = req.body;
  const db = readDB();
  const customer = (db.customers || []).find((c: any) => c.id === id);
  if (!customer) return res.status(404).json({ error: "العميل غير موجود" });
  customer.name = name ?? customer.name;
  customer.phone = phone ?? customer.phone;
  customer.email = email ?? customer.email;
  customer.notes = notes ?? customer.notes;
  await writeDB(db);
  res.json(customer);
}));

router.get("/api/customers/:id/ledger", authenticate(["admin", "manager"]), (req, res) => {
  const { id } = req.params;
  const db = readDB();
  const ledger = (db.customer_ledger || []).filter((l: any) => l.customerId === id);
  res.json(ledger.slice().reverse());
});

// تسجيل دفعة على حساب آجل
router.post("/api/customers/:id/payment", authenticate(["admin", "manager", "cashier"]), asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { amount, notes, method = "cash", paymentId } = req.body;
  const actor = (req as any).user;
  const db = readDB();
  const customer = db.customers.find((entry: any) => entry.id === id && id !== "cust-1");
  if (!customer) return res.sendStatus(404);
  const payment = money(amount);
  if (!payment || !["cash", "card"].includes(method) || typeof paymentId !== "string" || !/^[a-zA-Z0-9_-]{12,128}$/.test(paymentId)) return res.sendStatus(400);
  const existing = db.customer_ledger.find((entry: any) => entry.id === paymentId);
  if (existing) {
    if (existing.type !== "payment" || existing.customerId !== id || existing.amount !== payment / 100 || existing.method !== method || existing.createdBy !== actor.id) return res.sendStatus(409);
    return res.json(customer);
  }
  const shift = db.shifts.find((entry: any) => entry.status === "open");
  if (!shift) return res.status(409).json({ error: "تحصيل الدفعة يتطلب وردية مفتوحة" });
  if (actor.role === "cashier" && actor.id !== shift.cashierId) return res.sendStatus(403);
  const balance = money(customer.creditBalance);
  if (balance === null || payment > balance) return res.status(400).json({ error: "الدفعة أكبر من الرصيد المستحق" });
  customer.creditBalance = (balance - payment) / 100;
  const entry = { id: paymentId, customerId: id, type: "payment", amount: payment / 100, method,
    notes: typeof notes === "string" ? notes.slice(0, 500) : "", shiftId: shift.id, createdAt: new Date().toISOString(), createdBy: actor.id };
  db.customer_ledger.push(entry);
  appendAuditLog(db, "تحصيل دفعة عميل", actor.id, actor.fullName, entry.notes, { entityId: paymentId, before: { balance: balance / 100 }, after: { balance: customer.creditBalance, ...entry } });
  await writeDB(db);
  res.json(customer);
}));

export default router;
