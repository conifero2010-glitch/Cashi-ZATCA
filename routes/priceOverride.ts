import express from "express";
import { randomUUID } from "node:crypto";
import { appendAuditLog, readDB, writeDB } from "../db/db";
import { authenticate } from "../middleware/authenticate";
import { asyncRoute } from "../middleware/asyncRoute";
import { attemptLimit } from "../middleware/attemptLimit";
import { verifyCredential } from "../utils/hashing";
import { resolveChannel } from "../utils/salesChannel";
import { catalogQuote } from "../utils/catalogPricing";
import { money } from "../utils/financials";

const router = express.Router();
const pinLimit = attemptLimit(5, 60_000, req => (req as any).user.id);
const configuredLimit = Number(process.env.CASHI_MAX_PRICE_OVERRIDE_PERCENT ?? 35);
const maxOverride = Number.isFinite(configuredLimit) && configuredLimit >= 0 ? configuredLimit : 35;

router.post("/api/orders/override-price", authenticate(["admin", "manager", "cashier"]), pinLimit, asyncRoute(async (req, res) => {
  const { itemId, orderId, shiftId, channelId, orderType, quantity, newPrice, reason, approverPin } = req.body;
  const requester = (req as any).user;
  const price = money(newPrice);
  if (price === null || typeof orderId !== "string" || !/^[a-zA-Z0-9_-]{12,128}$/.test(orderId) || !Number.isSafeInteger(quantity) || quantity <= 0 || typeof reason !== "string" || !reason.trim()) return res.sendStatus(400);
  const db = readDB();
  const shift = db.shifts.find((entry: any) => entry.id === shiftId && entry.status === "open");
  if (!shift || db.orders.some((entry: any) => entry.id === orderId)) return res.sendStatus(409);
  if (requester.role === "cashier" && shift.cashierId !== requester.id) return res.sendStatus(403);
  const channel = resolveChannel(db.salesChannels, orderType, channelId);
  const product = db.products.find((entry: any) => entry.id === itemId && entry.isActive);
  if (!channel || !product) return res.sendStatus(400);
  if (product.variants?.length || product.modifierGroups?.length || product.taxInclusive === false) return res.sendStatus(400);
  const quote = catalogQuote(product, channel, db.channelItemPrices);
  if (!quote) return res.sendStatus(400);
  const base = quote.minor;
  const approver = ["admin", "manager"].includes(requester.role) ? requester :
    (typeof approverPin === "string" && /^\d{4,8}$/.test(approverPin) && db.users.find((entry: any) => entry.isActive &&
      ["admin", "manager"].includes(entry.role) && verifyCredential(approverPin, entry.pinHash ?? entry.pinCode, entry.pinSalt)));
  if (!approver) return res.status(403).json({ error: "يتطلب التعديل موافقة مدير" });
  if (approver.role !== "admin" && (base ? Math.abs(price - base) * 100 > base * maxOverride : price > 0)) {
    return res.status(403).json({ error: "قيمة التعديل تتجاوز الحد المسموح للمدير" });
  }
  const started = Date.now();
  const entry = { id: randomUUID(), itemId, itemName: product.nameAr || product.nameEn, orderId, shiftId, channelId: channel.id, quantity,
    originalPrice: base / 100, newPrice: price / 100, deltaPercent: base ? (price - base) * 100 / base : 0, reason: reason.trim().slice(0, 500),
    performedByUserId: requester.id, performedByUsername: requester.fullName, approvedByUserId: approver.id,
    timestamp: new Date(started).toISOString(), expiresAt: new Date(started + 10 * 60_000).toISOString() };
  db.priceAuditLog.push(entry);
  appendAuditLog(db, "price.approved", requester.id, requester.fullName, entry.reason, { entityId: orderId, before: { price: entry.originalPrice }, after: entry });
  await writeDB(db);
  res.json({ success: true, entry, newPrice: entry.newPrice, originalPrice: entry.originalPrice });
}));

router.get("/api/price-audit-log", authenticate(["admin", "manager"]), (_req, res) => {
  res.json(readDB().priceAuditLog.slice(-200).reverse());
});

export default router;
