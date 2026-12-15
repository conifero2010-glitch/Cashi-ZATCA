import { buildSalesReport } from "../utils/salesReport";
import { historicalExceptions } from "../utils/historicalExceptions";
import { allocateMinorUnits, unitShare } from "../utils/allocation";
import { resolveChannel } from "../utils/salesChannel";
import { catalogQuote } from "../utils/catalogPricing";
import { invoiceAmounts } from "../utils/invoiceTax";
import { randomUUID, createHash } from "node:crypto";
import { businessDate, businessTimeZone, shiftBusinessDate } from "../utils/businessDate";
import { money, ordersInBusinessRange, reconcileShift, shiftOrders } from "../utils/financials";
import { buildEndOfDay } from "./reports";
import { asyncRoute } from "../middleware/asyncRoute";
import express from "express";
import { readDB, writeDB, appendAuditLog } from "../db/db";
import { authenticate } from "../middleware/authenticate";

const router = express.Router();

// ─── نظام البث المباشر للطلبات (SSE) ─────────────────────────
const sseClients: express.Response[] = [];

function broadcastOrder(order: any) {
  const data = JSON.stringify(order);
  sseClients.forEach((client, index) => {
    try {
      client.write(`data: ${data}\n\n`);
    } catch (e) {
      sseClients.splice(index, 1);
    }
  });
}

// مسار البث المباشر للطلبات (SSE Stream)
router.get("/api/orders/stream", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive"
  });
  res.write("data: {\"type\":\"connected\"}\n\n");
  sseClients.push(res);
  req.on("close", () => {
    const idx = sseClients.indexOf(res);
    if (idx !== -1) sseClients.splice(idx, 1);
  });
});

// 1. الطاولات
router.get("/api/tables", authenticate(["admin", "manager", "cashier", "waiter"]), (req, res) => {
  const db = readDB();
  res.json(db.restaurant_tables);
});

router.post("/api/tables/merge", authenticate(["admin", "manager", "cashier", "waiter"]), asyncRoute(async (req, res) => {
  const { sourceTableId, targetTableId } = req.body;
  const db = readDB();
  
  const sourceTable = db.restaurant_tables.find((t: any) => t.id === sourceTableId);
  const targetTable = db.restaurant_tables.find((t: any) => t.id === targetTableId);

  if (!sourceTable || !targetTable) {
    return res.status(404).json({ error: "إحدى الطاولتين غير موجودة" });
  }

  // Merge logic (update order tableIds in held orders if any)
  db.held_orders.forEach((o: any) => {
    if (o.tableId === sourceTableId) {
      o.tableId = targetTableId;
    }
  });

  sourceTable.status = "free";
  targetTable.status = "occupied";
  await writeDB(db);
  res.json({ success: true });
}));

router.post("/api/tables/split", authenticate(["admin", "manager", "cashier", "waiter"]), (req, res) => {
  res.json({ success: true, message: "فصل الطلبات متاح في المحطة" });
});

router.post("/api/tables/transfer", authenticate(["admin", "manager", "cashier", "waiter"]), asyncRoute(async (req, res) => {
  const { sourceTableId, targetTableId } = req.body;
  const db = readDB();
  
  const sourceTable = db.restaurant_tables.find((t: any) => t.id === sourceTableId);
  const targetTable = db.restaurant_tables.find((t: any) => t.id === targetTableId);

  if (!sourceTable || !targetTable) {
    return res.status(404).json({ error: "الطاولة غير موجودة" });
  }

  db.held_orders.forEach((o: any) => {
    if (o.tableId === sourceTableId) {
      o.tableId = targetTableId;
    }
  });

  sourceTable.status = "free";
  targetTable.status = "occupied";
  await writeDB(db);
  res.json({ success: true });
}));

// 2. الورديات
router.get("/api/shifts/active", authenticate(["admin", "manager", "cashier"]), (req, res) => {
  const db = readDB();
  const activeShift = db.shifts.find((s: any) => s.status === "open");
  res.set("Cache-Control", "no-store").json(activeShift || null);
});

function canWorkShift(user: any, shift: any) {
  return ["admin", "manager"].includes(user.role) || user.id === shift.cashierId;
}

router.post("/api/shifts/open", authenticate(["admin", "manager", "cashier"]), asyncRoute(async (req, res) => {
  const actor = (req as any).user;
  const openingCash = money(req.body.openingCash);
  if (openingCash === null) return res.status(400).json({ error: "مبلغ افتتاح الوردية غير صالح" });
  const db = readDB();
  if (db.shifts.some((shift: any) => shift.status === "open")) {
    return res.status(409).json({ error: "هناك وردية مفتوحة بالفعل" });
  }
  const openedAt = new Date().toISOString();
  const newShift = {
    id: randomUUID(), shiftNumber: db.shifts.reduce((max: number, shift: any) => Math.max(max, Number(shift.shiftNumber) || 0), 0) + 1,
    openedAt, businessDate: businessDate(openedAt, businessTimeZone(db)), openingCash: openingCash / 100,
    cashierId: actor.id, cashierName: actor.fullName, status: "open",
  };
  db.shifts.push(newShift);
  appendAuditLog(db, "فتح وردية", actor.id, actor.fullName, "فتح وردية", { entityId: newShift.id, after: newShift });
  await writeDB(db);
  res.json(newShift);
}));

router.post("/api/shifts/:id/close", authenticate(["admin", "manager", "cashier"]), asyncRoute(async (req, res) => {
  const actor = (req as any).user;
  const db = readDB();
  const shift = db.shifts.find((entry: any) => entry.id === req.params.id);
  if (!shift) return res.status(404).json({ error: "الوردية غير موجودة" });
  if (!canWorkShift(actor, shift)) return res.status(403).json({ error: "لا يمكن إغلاق وردية موظف آخر" });
  if (shift.status !== "open") return res.status(409).json({ error: "الوردية مغلقة بالفعل" });
  const actual = money(req.body.actualCash ?? req.body.closingCash);
  if (actual === null) return res.status(400).json({ error: "أدخل المبلغ النقدي الذي تم عده" });
  const notes = typeof req.body.notes === "string" ? req.body.notes.trim() : "";
  const held = db.held_orders.filter((order: any) => order.shiftId === shift.id);
  if (held.length && !(req.body.carryOverHeld === true && ["admin", "manager"].includes(actor.role))) {
    return res.status(409).json({ error: "توجد طلبات معلقة في الوردية", heldOrderCount: held.length });
  }
  const report = { ...buildSalesReport(db, shiftOrders(db, shift.id), shift.id), ...reconcileShift(db, shift) };
  const difference = actual - Math.round(report.expectedCash * 100);
  const threshold = money(db.settings?.cashDiscrepancyNoteThreshold ?? 0) ?? 0;
  if (Math.abs(difference) > threshold && !notes) return res.status(400).json({ error: "أدخل سبب فرق النقدية" });
  const before = structuredClone(shift);
  Object.assign(shift, {
    status: "closed", closedAt: new Date().toISOString(), actualCash: actual / 100, closingCash: actual / 100,
    expectedCash: report.expectedCash, cashDifference: difference / 100, closingNotes: notes,
    closedBy: actor.id, heldCarryoverIds: held.map((order: any) => order.id),
  });
  shift.reconciliation = { ...report, actualCash: shift.actualCash, cashDifference: shift.cashDifference, finalizedAt: shift.closedAt };
  shift.zReport = buildEndOfDay(db, shiftBusinessDate(shift, db), shift);
  appendAuditLog(db, "إغلاق وردية", actor.id, actor.fullName, "إغلاق وتسوية الوردية", { entityId: shift.id, before, after: shift.reconciliation });
  await writeDB(db);
  res.json(shift);
}));

router.get("/api/shifts/:id/report", authenticate(["admin", "manager", "cashier"]), (req, res) => {
  const db = readDB();
  const shift = db.shifts.find((entry: any) => entry.id === req.params.id);
  if (!shift) return res.status(404).json({ error: "الوردية غير موجودة" });
  if (!canWorkShift((req as any).user, shift)) return res.status(403).json({ error: "لا يمكن عرض وردية موظف آخر" });
  const report = shift.reconciliation || { ...buildSalesReport(db, shiftOrders(db, shift.id), shift.id), ...reconcileShift(db, shift) };
  res.set("Cache-Control", "no-store").json({ shift, report, cashDifference: 0, heldOrderCount: db.held_orders.filter((order: any) => order.shiftId === shift.id).length, ...report });
});

router.post("/api/shifts/:id/cash-movements", authenticate(["admin", "manager", "cashier"]), asyncRoute(async (req, res) => {
  const db = readDB();
  const actor = (req as any).user;
  const shift = db.shifts.find((entry: any) => entry.id === req.params.id);
  if (!shift || shift.status !== "open") return res.status(409).json({ error: "الوردية غير مفتوحة" });
  if (!canWorkShift(actor, shift)) return res.sendStatus(403);
  const { id, type, reason } = req.body;
  const amount = money(req.body.amount);
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{12,128}$/.test(id) || !["deposit", "withdrawal"].includes(type) || !amount || typeof reason !== "string" || !reason.trim()) return res.sendStatus(400);
  const movements = db.cash_movements ??= [];
  const existing = movements.find((entry: any) => entry.id === id);
  if (existing) {
    if (existing.shiftId !== shift.id || existing.type !== type || existing.amount !== amount / 100 || existing.createdBy !== actor.id || existing.reason !== reason.trim()) return res.sendStatus(409);
    return res.json(existing);
  }
  const movement = { id, type, amount: amount / 100, reason: reason.trim(), shiftId: shift.id, createdBy: actor.id, createdAt: new Date().toISOString() };
  movements.push(movement);
  appendAuditLog(db, "cash.movement", actor.id, actor.fullName, movement.reason, { entityId: id, after: movement });
  await writeDB(db);
  res.json(movement);
}));

router.get("/api/shifts", authenticate(["admin", "manager"]), (req, res) => {
  const db = readDB();
  res.json(db.shifts);
});

// 3. الفواتير والطلبات
router.get("/api/orders", authenticate(["admin", "manager"]), (req, res) => {
  const db = readDB();
  res.json(db.orders);
});

router.get("/api/kitchen/orders", authenticate(["admin", "manager", "cashier", "waiter"]), (_req, res) => {
  const db = readDB();
  const shift = db.shifts.find((entry: any) => entry.status === "open");
  res.json(shift ? shiftOrders(db, shift.id).filter((entry: any) => entry.status === "completed").map((entry: any) => ({
    id: entry.id, orderNumber: entry.orderNumber, orderType: entry.orderType, tableId: entry.tableId, status: entry.status, createdAt: entry.createdAt,
    items: entry.items.map(({ id, productId, productNameSnapshot, quantity, notes, status }: any) => ({ id, productId, productNameSnapshot, quantity, notes, status })),
  })) : []);
});

router.get("/api/orders/latest", authenticate(["admin", "manager"]), (req, res) => {
  const limit = Number(req.query.limit) || 20;
  const db = readDB();
  const shift = req.query.scope === "shift" && db.shifts.find((entry: any) => entry.status === "open");
  res.json((req.query.scope === "shift" ? shift ? shiftOrders(db, shift.id) : [] : db.orders).slice(-limit).reverse());
});

router.get("/api/orders/by-id/:id", authenticate(["admin", "manager", "cashier"]), (req, res) => {
  const { id } = req.params;
  const db = readDB();
  const order = db.orders.find((o: any) => o.id === id);
  if (!order) return res.status(404).json({ error: "الفاتورة غير موجودة" });
  res.json(order);
});

router.get("/api/orders/held", authenticate(["admin", "manager", "cashier", "waiter"]), (req, res) => {
  const db = readDB();
  const actor = (req as any).user;
  const current = db.shifts.find((shift: any) => shift.status === "open");
  const recovery = req.query.scope === "recovery" && ["admin", "manager"].includes(actor.role);
  res.set("Cache-Control", "no-store").json(db.held_orders.filter((order: any) => recovery ? order.shiftId !== current?.id :
    current && order.shiftId === current.id && canWorkShift(actor, { cashierId: order.cashierId })));
});

function transactionId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{12,128}$/.test(value);
}

function salesFingerprint(order: any) {
  const intent = [order.shiftId, order.customerId, order.orderType, order.tableId, order.channelId, order.heldOrderId, order.waiterId,
    money(order.subtotal), money(order.total), money(order.discountAmount ?? 0), order.discountReason, order.notes,
    order.items.map((item: any) => [item?.productId, item?.quantity, item?.approvalId, item?.unitPrice, item?.notes,
      ...(item?.variantId !== undefined || item?.modifierIds?.length ? [item.variantId ?? null, item.modifierIds ?? []] : [])]),
    order.payments.map((payment: any) => [payment?.method, money(payment?.amount), money(payment?.tendered ?? 0)])];
  return createHash("sha256").update(JSON.stringify(intent)).digest("hex");
}

router.post("/api/orders/sync", authenticate(["admin", "manager", "cashier"]), asyncRoute(async (req, res) => {
  const order = req.body;
  const actor = (req as any).user;
  if (!transactionId(order.id) || typeof order.shiftId !== "string" || !Array.isArray(order.items) || !order.items.length ||
      !Array.isArray(order.payments) || !order.payments.length || order.payments.length > 4) {
    return res.status(400).json({ error: "بيانات الفاتورة أو الدفع غير صالحة" });
  }
  const db = readDB();
  const shift = db.shifts.find((entry: any) => entry.id === order.shiftId);
  if (!shift) return res.status(400).json({ error: "الوردية الأصلية غير موجودة" });
  if (!canWorkShift(actor, shift)) return res.sendStatus(403);
  const fingerprint = salesFingerprint(order);
  const existing = db.orders.find((entry: any) => entry.id === order.id);
  if (existing) {
    if (existing.cashierId !== actor.id || existing.shiftId !== shift.id || existing.requestFingerprint !== fingerprint) {
      return res.status(409).json({ error: "معرّف الفاتورة مستخدم بمعاملة مختلفة" });
    }
    return res.json({ success: true, duplicated: true, order: existing });
  }
  const queue = db.sync_reconciliation ??= [];
  const queued = queue.find((entry: any) => entry.id === order.id);
  if (queued && (queued.fingerprint !== fingerprint || queued.requestedBy !== actor.id)) return res.sendStatus(409);
  if (shift.status !== "open") {
    if (!queued) {
      const entry = { id: order.id, shiftId: shift.id, submittedOrder: order, fingerprint, status: "pending", requestedBy: actor.id, createdAt: new Date().toISOString() };
      queue.push(entry);
      appendAuditLog(db, "sync.delayed", actor.id, actor.fullName, "فاتورة متأخرة قيد المراجعة", { entityId: order.id, after: { shiftId: shift.id } });
      await writeDB(db);
    }
    return res.status(409).json({ error: "الوردية الأصلية مغلقة والطلب محفوظ للمراجعة", reconciliationId: order.id });
  }

  const channel = resolveChannel(db.salesChannels, order.orderType, order.channelId);
  if (!channel) return res.status(400).json({ error: "قناة البيع غير صالحة" });
  const held = order.heldOrderId && db.held_orders.find((entry: any) => entry.id === order.heldOrderId);
  if (order.heldOrderId && (!held || held.shiftId !== shift.id || !canWorkShift(actor, { cashierId: held.cashierId }))) {
    return res.status(409).json({ error: "الطلب المعلق غير متاح لهذه الوردية" });
  }

  const now = new Date().toISOString();
  const items: any[] = [];
  const approvals = new Set<any>();
  const stock = new Map<any, number>();
  const vatRate = Number(db.settings?.vatRate ?? 15);
  if (!Number.isFinite(vatRate) || vatRate < 0 || vatRate > 100) return res.sendStatus(503);
  let subtotal = 0;
  for (const line of order.items) {
    if (!line || !Number.isSafeInteger(line.quantity) || line.quantity <= 0) return res.status(400).json({ error: "كمية الصنف غير صالحة" });
    const product = db.products.find((entry: any) => entry.id === line.productId && entry.isActive);
    if (!product) return res.status(400).json({ error: "الصنف غير متاح في القائمة" });
    const quote = catalogQuote(product, channel, db.channelItemPrices, line, vatRate);
    if (!quote) return res.status(400).json({ error: "السعر غير محدد لهذه القناة أو خيارات الصنف غير صالحة" });
    const standard = quote.minor;
    let price = standard;
    if (line.approvalId || line.isOverridden) {
      if (product.variants?.length || product.modifierGroups?.length || product.taxInclusive === false) return res.sendStatus(403);
      const approval = db.priceAuditLog.find((entry: any) => entry.id === line.approvalId && entry.orderId === order.id &&
        entry.shiftId === shift.id && entry.itemId === product.id && entry.quantity === line.quantity && entry.channelId === channel.id &&
        entry.performedByUserId === actor.id && money(entry.newPrice) === money(line.unitPrice) && money(entry.originalPrice) === standard &&
        !entry.usedAt && new Date(entry.expiresAt).getTime() > Date.now() && db.users.some((user: any) => user.id === entry.approvedByUserId && user.isActive && ["admin", "manager"].includes(user.role)));
      if (!approval || approvals.has(approval)) return res.status(403).json({ error: "موافقة تعديل السعر غير صالحة" });
      approvals.add(approval);
      price = money(approval.newPrice);
    }
    subtotal += price * line.quantity;
    if (!Number.isSafeInteger(subtotal)) return res.sendStatus(400);
    const recipe = db.recipes.find((entry: any) => entry.productId === product.id);
    const parts = recipe?.ingredients?.length ? recipe.ingredients.map((ingredient: any) => ({
      item: db.inventory_items.find((entry: any) => entry.id === ingredient.inventoryItemId), amount: ingredient.amount * line.quantity,
    })) : product.trackInventory ? [{ item: product, amount: line.quantity }] : [];
    const inventoryDeductions = [];
    for (const part of parts) {
      const quantity = (stock.get(part.item) ?? 0) + part.amount;
      if (!part.item || !Number.isFinite(part.amount) || part.amount <= 0 || !Number.isFinite(part.item.quantity) || quantity - part.item.quantity > 1e-9) {
        return res.status(409).json({ error: "مخزون غير كاف أو وصفة غير صالحة" });
      }
      stock.set(part.item, quantity);
      inventoryDeductions.push({ inventoryItemId: part.item.id, quantity: part.amount, kind: part.item === product ? "product" : "ingredient" });
    }
    items.push({ id: randomUUID(), orderId: order.id, productId: product.id, productNameSnapshot: product.nameAr || product.nameEn,
      categoryId: product.categoryId, unitCostSnapshot: product.cost, standardPrice: standard / 100, unitPrice: price / 100,
      quantity: line.quantity, lineTotal: price * line.quantity / 100, status: "pending", inventoryDeductions,
      ...(quote.variant && { variantSnapshot: quote.variant }), ...(quote.modifiers.length && { modifierSnapshots: quote.modifiers }),
      taxRateSnapshot: quote.rate,
      notes: typeof line.notes === "string" ? line.notes.slice(0, 500) : "", approvalId: line.approvalId ?? null });
  }

  const discount = money(order.discountAmount ?? 0);
  const roleLimit = ["admin", "manager"].includes(actor.role) ? 100 : 30;
  if (discount === null || discount > Math.floor(subtotal * roleLimit / 100)) return res.status(400).json({ error: "الخصم خارج الحد المسموح" });
  if (discount && (typeof order.discountReason !== "string" || !order.discountReason.trim())) return res.status(400).json({ error: "سبب الخصم مطلوب" });
  const total = subtotal - discount;
  if (money(order.subtotal) !== subtotal || money(order.total) !== total) {
    return res.status(400).json({ error: "إجماليات الفاتورة غير متطابقة مع أسعار المنيو الرسمية" });
  }
  const amounts = invoiceAmounts(total, items.map(line => money(line.lineTotal)), items.map(line => line.taxRateSnapshot));
  const tax = amounts.tax;
  for (const [index, item] of items.entries()) {
    item.netMinorSnapshot = amounts.netLines[index];
    item.taxMinorSnapshot = amounts.taxLines[index];
  }
  const payments: any[] = [];
  const methods = new Set<string>();
  let allocation = 0;
  for (const payment of order.payments) {
    if (!payment || !["cash", "card", "credit", "delivery"].includes(payment.method) || methods.has(payment.method)) return res.status(400).json({ error: "طريقة الدفع غير صالحة" });
    methods.add(payment.method);
    const amount = money(payment.amount);
    const tendered = payment.method === "cash" ? money(payment.tendered) : 0;
    if (amount === null || amount > total || (total > 0 && amount === 0) || tendered === null ||
        (payment.method === "cash" && tendered < amount) ||
        (payment.method === "delivery" && ["in-store", "takeaway"].includes(channel.id))) return res.status(400).json({ error: "مبلغ الدفع أو النقد المستلم غير صالح" });
    allocation += amount;
    payments.push({ id: randomUUID(), orderId: order.id, method: payment.method, amount: amount / 100,
      tendered: tendered / 100, changeDue: payment.method === "cash" ? (tendered - amount) / 100 : 0, createdAt: now });
  }
  if (allocation !== total) return res.status(400).json({ error: "الدفعات لا تساوي إجمالي الفاتورة" });
  const customer = db.customers.find((entry: any) => entry.id === order.customerId && entry.id !== "cust-1");
  const credit = money(payments.find(payment => payment.method === "credit")?.amount ?? 0);
  const balanceValue = Number(customer?.creditBalance ?? 0);
  const balanceMagnitude = money(Math.abs(balanceValue));
  const balance = balanceMagnitude === null ? null : Math.sign(balanceValue) * balanceMagnitude;
  const maxCredit = money(db.settings?.maxCreditLimit ?? 5000);
  if ((methods.has("credit") && !customer) || (credit && (balance === null || maxCredit === null || balance + credit > maxCredit))) {
    return res.status(400).json({ error: "عميل الآجل غير صالح أو تجاوز الحد الائتماني" });
  }
  const table = order.tableId && db.restaurant_tables.find((entry: any) => entry.id === order.tableId);
  if (order.tableId && !table) return res.sendStatus(400);
  const orderNumber = db.orders.reduce((max: number, entry: any) => Math.max(max, Number(entry.orderNumber) || 0), 0) + 1;
  const salePrintKinds = res.locals.salePrinting?.kinds(order.receiptPrintRequested === true);
  const synced = {
    id: order.id, shiftId: shift.id, orderNumber, status: "completed", requestFingerprint: fingerprint,
    ...(typeof order.receiptPrintRequested === "boolean" && { receiptPrintRequested: order.receiptPrintRequested }),
    ...(salePrintKinds?.length && { salePrintKinds }),
    ...(db.liveOperations?.phase === "testing" && { _testingSession: db.liveOperations.id }),
    orderType: order.orderType, channelId: channel.id, channelNameSnapshot: channel.name, cashierId: actor.id, cashierName: actor.fullName,
    waiterId: db.users.find((entry: any) => entry.id === order.waiterId && entry.role === "waiter" && entry.isActive)?.id ?? null,
    customerId: customer?.id ?? "cust-1", tableId: table ? table.id : null, heldOrderId: held ? held.id : null,
    subtotal: subtotal / 100, total: total / 100, taxAmount: tax / 100, vatRate, discountAmount: discount / 100,
    discountReason: discount ? order.discountReason.trim().slice(0, 500) : "", notes: typeof order.notes === "string" ? order.notes.slice(0, 500) : "",
    items, payments, createdAt: now, syncedAt: now,
  };
  if (customer) {
    customer.totalSpent = (Math.round((Number(customer.totalSpent) || 0) * 100) + total) / 100;
    customer.visitsCount = (Number(customer.visitsCount) || 0) + 1;
    customer.loyaltyPoints = (Number(customer.loyaltyPoints) || 0) + Math.floor(synced.total * (db.settings?.loyaltyPointsPerCurrency ?? 0.1));
    if (credit) {
      customer.creditBalance = (balance + credit) / 100;
      db.customer_ledger.push({ id: randomUUID(), customerId: customer.id, type: "purchase", amount: credit / 100,
        shiftId: shift.id, orderId: order.id, createdAt: now, createdBy: actor.id });
    }
  }
  for (const [stockItem, consumed] of stock) {
    stockItem.quantity = Math.max(0, stockItem.quantity - consumed);
    db.inventory_transactions.push({ id: randomUUID(), inventoryItemId: stockItem.id, changeQty: -consumed,
      reason: "sale", shiftId: shift.id, orderId: order.id, createdAt: now, createdBy: actor.id });
  }
  for (const approval of approvals) approval.usedAt = now;
  if (table && order.orderType === "dine_in") table.status = "free";
  if (held) {
    db.held_orders = db.held_orders.filter((entry: any) => entry.id !== held.id);
    (db.held_archive ??= []).push({ ...held, finalizedAt: now, orderId: order.id });
  }
  db.orders.push(synced);
  appendAuditLog(db, "إصدار فاتورة", actor.id, actor.fullName, "إصدار فاتورة", { entityId: order.id,
    after: { shiftId: shift.id, total: synced.total, taxAmount: synced.taxAmount, discountAmount: synced.discountAmount, payments } });
  await writeDB(db);
  if (salePrintKinds?.length) res.locals.salePrinting.committed(synced);
  broadcastOrder({ type: "sale" });
  res.json({ success: true, order: synced });
}));

router.get("/api/orders/reconciliation", authenticate(["admin", "manager"]), (_req, res) => {
  res.json(readDB().sync_reconciliation || []);
});

router.get("/api/reports/historical-exceptions", authenticate(["admin", "manager"]), (_req, res) => {
  res.set("Cache-Control", "no-store").json(historicalExceptions(readDB()));
});

router.post("/api/orders/historical-exceptions/:key/review", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  const { reason, reference } = req.body;
  if (typeof reason !== "string" || !reason.trim() || typeof reference !== "string" || !reference.trim()) return res.sendStatus(400);
  const db = readDB();
  const matches = historicalExceptions(db).entries.filter(entry => entry.key === req.params.key);
  if (!matches.length) return res.sendStatus(404);
  if (matches.length !== 1 || matches[0].status !== "pending") return res.sendStatus(409);
  const actor = (req as any).user;
  const decision = { key: req.params.key, sourceId: matches[0].sourceId, reason: reason.trim(),
    reference: reference.trim(), reviewedBy: actor.id, reviewedAt: new Date().toISOString() };
  (db.historical_decisions ??= []).push(decision);
  appendAuditLog(db, "historical.review", actor.id, actor.fullName, decision.reason, { entityId: decision.key, after: decision });
  await writeDB(db);
  res.json(decision);
}));

router.post("/api/orders/reconciliation/:id/resolve", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  const actor = (req as any).user;
  const db = readDB();
  const entry = (db.sync_reconciliation || []).find((record: any) => record.id === req.params.id);
  if (!entry) return res.sendStatus(404);
  if (entry.status !== "pending") return res.sendStatus(409);
  const { reason, disposition, reference } = req.body;
  if (typeof reason !== "string" || !reason.trim() || !["rejected", "recorded-externally"].includes(disposition) ||
      (disposition === "recorded-externally" && (typeof reference !== "string" || !reference.trim()))) return res.sendStatus(400);
  Object.assign(entry, { status: disposition, reason: reason.trim(), reference: reference || null, resolvedAt: new Date().toISOString(), resolvedBy: actor.id });
  appendAuditLog(db, "sync.reconciled", actor.id, actor.fullName, entry.reason, { entityId: entry.id, before: { status: "pending" }, after: { status: disposition, reference: entry.reference } });
  await writeDB(db);
  res.json(entry);
}));

// تعليق وحفظ مسودة فاتورة (تعليق الطلب)
router.post("/api/orders/hold", authenticate(["admin", "manager", "cashier" ]), asyncRoute(async (req, res) => {
  const db = readDB();
  const actor = (req as any).user;
  const { shiftId, cartSnapshot, tableId, customerId, heldOrderId } = req.body;
  const shift = db.shifts.find((entry: any) => entry.id === shiftId && entry.status === "open");
  if (!shift) return res.sendStatus(409);
  if (!canWorkShift(actor, shift)) return res.sendStatus(403);
  if (!Array.isArray(cartSnapshot?.items) || !cartSnapshot.items.length) return res.sendStatus(400);
  const existing = heldOrderId && db.held_orders.find((entry: any) => entry.id === heldOrderId && entry.shiftId === shiftId);
  if (heldOrderId && (!existing || !canWorkShift(actor, { cashierId: existing.cashierId }))) return res.sendStatus(409);
  const held = existing || { id: randomUUID(), shiftId, cashierId: actor.id, createdAt: new Date().toISOString() };
  Object.assign(held, { cartSnapshot, tableId, customerId });
  if (!existing) db.held_orders.push(held);
  await writeDB(db);
  res.json(held);
}));

router.post("/api/orders/held/:id/recover", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  const db = readDB();
  const actor = (req as any).user;
  const held = db.held_orders.find((entry: any) => entry.id === req.params.id);
  const shift = db.shifts.find((entry: any) => entry.id === req.body.shiftId && entry.status === "open");
  if (!held || !shift || held.shiftId === shift.id || typeof req.body.reason !== "string" || !req.body.reason.trim()) return res.sendStatus(400);
  const before = { shiftId: held.shiftId, cashierId: held.cashierId };
  held.originalShiftId ??= held.shiftId ?? null;
  held.originalCashierId ??= held.cashierId;
  held.shiftId = shift.id;
  held.cashierId = shift.cashierId;
  appendAuditLog(db, "held.recovered", actor.id, actor.fullName, req.body.reason.trim(), { entityId: held.id, before, after: { shiftId: shift.id, cashierId: shift.cashierId } });
  await writeDB(db);
  res.json(held);
}));

router.delete("/api/orders/held/:id", authenticate(["admin", "manager", "cashier"]), asyncRoute(async (req, res) => {
  const db = readDB();
  const actor = (req as any).user;
  const held = db.held_orders.find((entry: any) => entry.id === req.params.id);
  if (!held) return res.sendStatus(404);
  if (!canWorkShift(actor, { cashierId: held.cashierId })) return res.sendStatus(403);
  if (!db.shifts.some((entry: any) => entry.id === held.shiftId && entry.status === "open")) return res.sendStatus(409);
  db.held_orders = db.held_orders.filter((entry: any) => entry.id !== held.id);
  (db.held_archive ??= []).push({ ...held, voidedAt: new Date().toISOString(), voidedBy: actor.id });
  appendAuditLog(db, "held.voided", actor.id, actor.fullName, "إلغاء طلب معلق", { entityId: held.id, before: held });
  await writeDB(db);
  res.json({ success: true });
}));

router.post("/api/print/receipt", authenticate(["admin", "manager", "cashier"]), asyncRoute(async (req, res) => {
  const printJob = req.body;
  const db = readDB();
  const newJob = {
    id: `pj-${Date.now()}`,
    type: "receipt",
    data: printJob,
    createdAt: new Date().toISOString()
  };
  if (!db.print_jobs) db.print_jobs = [];
  db.print_jobs.push(newJob);
  await writeDB(db);
  res.json({ success: true, printJobId: newJob.id });
}));

router.post("/api/print/kitchen", authenticate(["admin", "manager", "cashier", "waiter"]), asyncRoute(async (req, res) => {
  const printJob = req.body;
  const db = readDB();
  const newJob = {
    id: `pj-${Date.now()}`,
    type: "kitchen",
    data: printJob,
    createdAt: new Date().toISOString()
  };
  if (!db.print_jobs) db.print_jobs = [];
  db.print_jobs.push(newJob);
  await writeDB(db);
  res.json({ success: true, printJobId: newJob.id });
}));

router.get("/api/print/latest", authenticate(["admin", "manager", "cashier", "waiter"]), (req, res) => {
  const db = readDB();
  if (!db.print_jobs) return res.json(null);
  res.json(db.print_jobs[db.print_jobs.length - 1] || null);
});


router.get("/api/audit-logs", authenticate(["admin", "manager"]), (req, res) => {
  const db = readDB();
  res.json(db.audit_logs || []);
});

router.get("/api/reports/channel", authenticate(["admin", "manager"]), (req, res) => {
  const { from, to, channelId } = req.query;
  if (![from, to].every(value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) || typeof channelId !== "string") return res.sendStatus(400);
  const db = readDB();
  const orders = ordersInBusinessRange(db, String(from), String(to)).filter(order => order.channelId === channelId);
  res.json(buildSalesReport(db, orders, undefined, String(from), String(to)));
});

router.get("/api/reports/date-range", authenticate(["admin", "manager"]), (req, res) => {
  const { from, to } = req.query;
  const db = readDB();
  const filtered = ordersInBusinessRange(db, from as string, to as string);
  res.json(buildSalesReport(db, filtered, undefined, String(from), String(to)));
});

router.get("/api/reports/monthly", authenticate(["admin", "manager"]), (req, res) => {
  const { month, year } = req.query;
  const db = readDB();
  const from = `${year}-${month}-01`;
  const to = `${year}-${month}-31`; // Simplified date range end
  const filtered = ordersInBusinessRange(db, from, to);
  res.json(buildSalesReport(db, filtered, undefined, String(from), String(to)));
});

router.get("/api/reports/daily", authenticate(["admin", "manager"]), (req, res) => {
  const { date } = req.query;
  const db = readDB();
  const filtered = ordersInBusinessRange(db, date as string, date as string);
  res.json(buildSalesReport(db, filtered, undefined, String(date), String(date)));
});

router.get("/api/manager/summary", authenticate(["admin", "manager"]), (req, res) => {
  const db = readDB();
  const today = businessDate(new Date(), businessTimeZone(db));
  const activeShift = db.shifts.find((shift: any) => shift.status === "open");
  const todayOrders = activeShift ? shiftOrders(db, activeShift.id) : ordersInBusinessRange(db, today, today);
  const summary = buildSalesReport(db, todayOrders, activeShift?.id, today, today);
  res.json({
    ...summary,
    activeShift: activeShift || null,
    scope: activeShift ? "shift" : "business-day",
    lowStockItems: (db.inventory_items || []).filter((item: any) => item.quantity <= (item.lowStockThreshold || 0)),
    todayOrderCount: todayOrders.length,
    settings: db.settings ? { businessNameAr: db.settings.businessNameAr, currency: db.settings.currency } : null
  });
});

router.get("/api/reports/sales-summary", authenticate(["admin", "manager"]), (req, res) => {
  const db = readDB();
  const today = businessDate(new Date(), businessTimeZone(db));
  if (req.query.scope === "shift") {
    const shift = db.shifts.find((entry: any) => entry.status === "open");
    return res.json(shift ? buildSalesReport(db, shiftOrders(db, shift.id), shift.id) : buildSalesReport(db, ordersInBusinessRange(db, today, today), undefined, today, today));
  }
  const from = String(req.query.from || today.slice(0, 7) + "-01");
  const to = String(req.query.to || today);
  return res.json(buildSalesReport(db, ordersInBusinessRange(db, from, to), undefined, from, to));
});

// =============================================
// المرحلة 8: ميزة المرتجعات وإلغاء الفواتير (Refund Endpoint)
// =============================================
router.post("/api/orders/:id/refund", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  const db = readDB();
  const actor = (req as any).user;
  const order = db.orders.find((entry: any) => entry.id === req.params.id);
  if (!order) return res.sendStatus(404);
  const id = req.body.refundId;
  const reason = typeof req.body.reason === "string" ? req.body.reason.trim() : "";
  if (!transactionId(id) || !reason || reason.length > 500) return res.status(400).json({ error: "سبب المرتجع ومعرّف العملية مطلوبان" });
  const filters = req.body.items ?? req.body.refundItems ?? null;
  if (filters !== null && (!Array.isArray(filters) || !filters.length)) return res.sendStatus(400);
  const fingerprint = createHash("sha256").update(JSON.stringify([order.id, reason, filters])).digest("hex");
  const refunds = db.refunds ??= [];
  const duplicate = refunds.find((entry: any) => entry.id === id);
  if (duplicate) {
    if (duplicate.fingerprint !== fingerprint || duplicate.createdBy !== actor.id) return res.sendStatus(409);
    return res.json({ success: true, duplicate: true, refund: duplicate, order });
  }
  const shift = db.shifts.find((entry: any) => entry.status === "open");
  if (!shift || (req.body.shiftId && req.body.shiftId !== shift.id) || !["completed", "partially_refunded"].includes(order.status)) {
    return res.status(409).json({ error: "يلزم وجود وردية مفتوحة وفاتورة قابلة للاسترداد" });
  }
  const finalizedTotal = money(order.total);
  const tax = Math.round((Number(order.taxAmount) || 0) * 100);
  const previousAmount = money(order.refundedAmount ?? 0);
  if (finalizedTotal === null || previousAmount === null || previousAmount > finalizedTotal || !Array.isArray(order.items)) return res.sendStatus(409);
  const invoiceWeights = order.items.map((line: any) => money(line.lineTotal));
  if (invoiceWeights.some(weight => weight === null) || (finalizedTotal && !invoiceWeights.some(Boolean))) return res.sendStatus(409);
  const netLines = allocateMinorUnits(finalizedTotal, invoiceWeights);
  const taxSnapshots = order.items.map((line: any) => line.taxMinorSnapshot);
  const taxLines = taxSnapshots.every((minor: number) => Number.isSafeInteger(minor) && minor >= 0) &&
    taxSnapshots.reduce((sum: number, minor: number) => sum + minor, 0) === tax ? taxSnapshots : allocateMinorUnits(tax, netLines);
  const selection = new Map<any, number>();
  if (filters) {
    for (const requested of filters) {
      if (!requested || !Number.isSafeInteger(requested.quantity) || requested.quantity <= 0) return res.sendStatus(400);
      const lineId = requested.itemId ?? requested.id;
      const candidates = order.items.filter((item: any) => lineId ? item.id === lineId : item.productId === requested.productId);
      if (candidates.length !== 1 || selection.has(candidates[0])) return res.sendStatus(400);
      selection.set(candidates[0], requested.quantity);
    }
  } else {
    for (const item of order.items) {
      const remaining = item.quantity - (item.refundedQuantity || 0);
      if (remaining > 0) selection.set(item, remaining);
    }
  }
  if (!selection.size) return res.sendStatus(409);
  let amount = 0, vat = 0;
  const lines: any[] = [];
  const now = new Date().toISOString();
  for (const [line, quantity] of selection) {
    const previous = line.refundedQuantity || 0;
    const next = previous + quantity;
    if (!Number.isSafeInteger(line.quantity) || !Number.isSafeInteger(previous) || previous < 0 || next > line.quantity) return res.sendStatus(400);
    const index = order.items.indexOf(line);
    const lineAmount = unitShare(netLines[index], next, line.quantity) - unitShare(netLines[index], previous, line.quantity);
    const lineTax = unitShare(taxLines[index], next, line.quantity) - unitShare(taxLines[index], previous, line.quantity);
    amount += lineAmount;
    vat += lineTax;
    lines.push({ itemId: line.id, productId: line.productId, quantity, amount: lineAmount / 100, taxAmount: lineTax / 100 });
    line.refundedQuantity = next;
    // Historical invoices without a deduction snapshot require manual stock reconciliation.
    for (const movement of line.inventoryDeductions || []) {
      const source = movement.kind === "product" ? db.products : db.inventory_items;
      const stock = source.find((entry: any) => entry.id === movement.inventoryItemId);
      const restored = movement.quantity * quantity / line.quantity;
      if (!stock || !Number.isFinite(stock.quantity) || !Number.isFinite(restored) || restored <= 0) return res.status(409).json({ error: "تعذر عكس حركة المخزون" });
      stock.quantity += restored;
      db.inventory_transactions.push({ id: randomUUID(), inventoryItemId: stock.id, changeQty: restored,
        reason: "refund", shiftId: shift.id, orderId: order.id, refundId: id, createdAt: now, createdBy: actor.id });
    }
  }
  if (previousAmount + amount > finalizedTotal) return res.status(409).json({ error: "إجمالي المرتجع يتجاوز المبلغ المدفوع" });
  const paidBalances = new Map<string, number>();
  for (const payment of order.payments || []) {
    const value = money(payment.amount);
    if (value === null || !["cash", "card", "credit", "delivery"].includes(payment.method)) return res.sendStatus(409);
    paidBalances.set(payment.method, (paidBalances.get(payment.method) ?? 0) + value);
  }
  const paymentMethods = [...paidBalances.keys()];
  const settled = [...paidBalances.values()];
  if (settled.reduce((sum, value) => sum + value, 0) !== finalizedTotal) return res.status(409).json({ error: "دفعات الفاتورة التاريخية تحتاج إلى مراجعة" });
  const legacy = money(order.legacyRefundedAmount ?? previousAmount / 100) ?? 0;
  const legacyShares = allocateMinorUnits(legacy, settled);
  const priorRefunds = refunds.filter((entry: any) => entry.orderId === order.id);
  const remaining = settled.map((value, index) => value - legacyShares[index] - priorRefunds.reduce((sum: number, entry: any) =>
    sum + (money(entry.payments.find((payment: any) => payment.method === paymentMethods[index])?.amount ?? 0) ?? 0), 0));
  if (remaining.some(value => value < 0) || remaining.reduce((sum, value) => sum + value, 0) < amount) return res.sendStatus(409);
  const payments = allocateMinorUnits(amount, remaining).map((value, index) => ({ method: paymentMethods[index], amount: value / 100 })).filter(payment => payment.amount > 0);
  const credit = money(payments.find(payment => payment.method === "credit")?.amount ?? 0);
  if (credit) {
    const customer = db.customers.find((entry: any) => entry.id === order.customerId);
    const balanceValue = Number(customer?.creditBalance);
    const magnitude = Number.isFinite(balanceValue) ? money(Math.abs(balanceValue)) : null;
    const balance = magnitude === null ? null : Math.sign(balanceValue) * magnitude;
    if (!customer || balance === null) return res.sendStatus(409);
    customer.creditBalance = (balance - credit) / 100;
    db.customer_ledger.push({ id: randomUUID(), type: "refund", amount: credit / 100, customerId: customer.id,
      shiftId: shift.id, orderId: order.id, refundId: id, createdBy: actor.id, createdAt: now });
  }
  const refund = { id, orderId: order.id, shiftId: shift.id, businessDate: shiftBusinessDate(shift, db), reason,
    payments, lines, amount: amount / 100, taxAmount: vat / 100, createdAt: now, createdBy: actor.id, fingerprint };
  refunds.push(refund);
  order.legacyRefundedAmount = legacy / 100;
  order.refundedAmount = (previousAmount + amount) / 100;
  order.status = order.items.every((item: any) => item.quantity === item.refundedQuantity) ? "refunded" : "partially_refunded";
  order.refundReason = reason;
  appendAuditLog(db, "order.refund", actor.id, actor.fullName, reason, { entityId: order.id, before: { refundedAmount: previousAmount / 100 }, after: refund });
  await writeDB(db);
  res.json({ success: true, refund, order });
}));

// تحديث حالة صنف في الطلب بالمطبخ
router.post("/api/orders/:orderId/items/:itemId/status", authenticate(["admin", "manager", "cashier", "waiter"]), asyncRoute(async (req, res) => {
  const { orderId, itemId } = req.params;
  const { status } = req.body; // pending | preparing | ready | delivered
  const db = readDB();
  const order = db.orders.find((o: any) => o.id === orderId);
  if (!order) return res.status(404).json({ error: "الطلب غير موجود" });
  if (!order.items) order.items = [];
  const item = order.items.find((i: any) => i.id === itemId);
  if (!item) return res.status(404).json({ error: "الصنف غير موجود بالطلب" });
  
  item.status = status;
  await writeDB(db);
  broadcastOrder({ type: "order_item_updated" });
  res.json({ success: true, order });
}));

export default router;
