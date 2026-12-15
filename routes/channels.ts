import { asyncRoute } from "../middleware/asyncRoute";
import express from "express";
import { readDB, writeDB, appendAuditLog } from "../db/db";
import { authenticate } from "../middleware/authenticate";
import { SalesChannel, ChannelItemPrice } from "../src/types";
import { money } from "../utils/financials";
import { safeId } from "../utils/menu";
import { channelPrice } from "../utils/salesChannel";

const router = express.Router();

/**
 * جلب جميع قنوات البيع النشطة (للكاشير وللإدارة)
 */
router.get("/api/channels", authenticate(["admin", "manager", "cashier", "waiter"]), (req, res) => {
  try {
    const db = readDB();
    const channels: SalesChannel[] = db.salesChannels || [];
    const includeDisabled = req.query.all === "1" && ["admin", "manager"].includes((req as any).user.role);
    res.json(channels.filter(c => includeDisabled || c.isActive !== false).map(channel => ({ ...channel, itemPrices: db.channelItemPrices.filter((price: any) => price.channelId === channel.id) })));
  } catch (err: any) {
    res.status(500).json({ error: "فشل في جلب قنوات البيع: " + err.message });
  }
});

/**
 * إضافة أو تعديل قناة بيع (مدير أو مشرف فقط)
 */
router.post("/api/channels", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  try {
    const { id, name, defaultMarkupPercent, isActive, orderType, fallback } = req.body;
    if (!safeId(id) || typeof name !== "string" || !name.trim() || name.length > 160 || money(defaultMarkupPercent) === null ||
        defaultMarkupPercent > 1000 || (fallback !== undefined && !["none", "base", "markup", "legacy"].includes(fallback)) ||
        (orderType !== undefined && !["dine_in", "takeaway", "delivery"].includes(orderType)) ||
        (id === "in-store" && orderType && orderType !== "dine_in") || (id === "takeaway" && orderType && orderType !== "takeaway")) {
      return res.status(400).json({ error: "بيانات قناة البيع غير مكتملة (المعرف والاسم ونسبة الزيادة مطلوبة)" });
    }

    const db = readDB();
    if (!db.salesChannels) db.salesChannels = [];

    const now = new Date().toISOString();
    const existingIndex = db.salesChannels.findIndex((c: SalesChannel) => c.id === id);

    const channelData: SalesChannel = {
      ...db.salesChannels[existingIndex],
      id,
      name: name.trim(),
      ...(orderType !== undefined && { orderType }),
      ...(fallback !== undefined ? { fallback } : existingIndex < 0 ? { fallback: "none" } : {}),
      defaultMarkupPercent: Number(defaultMarkupPercent) || 0,
      isActive: isActive !== false,
      createdAt: existingIndex >= 0 ? (db.salesChannels[existingIndex].createdAt || now) : now,
      updatedAt: now
    };

    if (existingIndex >= 0) {
      db.salesChannels[existingIndex] = channelData;
    } else {
      db.salesChannels.push(channelData);
    }

    appendAuditLog(db,
      existingIndex >= 0 ? "تعديل قناة بيع" : "إضافة قناة بيع",
      (req as any).user?.id || "system",
      (req as any).user?.fullName || "مدير النظام",
      `تم حفظ قناة البيع ${name} بنسبة زيادة افتراضية ${defaultMarkupPercent}%`
    );

    await writeDB(db);
    res.json(channelData);
  } catch (err: any) {
    res.status(500).json({ error: "فشل في حفظ قناة البيع: " + err.message });
  }
}));

/**
 * جلب جميع أسعار الأصناف المخصصة لقناة معينة
 */
router.get("/api/channels/:channelId/prices", authenticate(["admin", "manager"]), (req, res) => {
  try {
    const { channelId } = req.params;
    const db = readDB();
    const allPrices: ChannelItemPrice[] = db.channelItemPrices || [];
    const filtered = allPrices.filter(p => p.channelId === channelId);
    res.json(filtered);
  } catch (err: any) {
    res.status(500).json({ error: "فشل في جلب أسعار القناة: " + err.message });
  }
});

/**
 * تحديد سعر ثابت لصنف معين داخل قناة معينة (مدير أو مشرف فقط)
 */
router.put("/api/channels/:channelId/items/:itemId/price", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  try {
    const { channelId, itemId } = req.params;
    const { price } = req.body;

    if (typeof price !== "number" || money(price) === null) {
      return res.status(400).json({ error: "قيمة السعر غير صالحة" });
    }

    const db = readDB();
    if (!db.products.some((row: any) => row.id === itemId) || !db.salesChannels.some((row: any) => row.id === channelId)) return res.sendStatus(404);
    if (!db.channelItemPrices) db.channelItemPrices = [];

    const now = new Date().toISOString();
    const existingIndex = db.channelItemPrices.findIndex(
      (p: ChannelItemPrice) => p.itemId === itemId && p.channelId === channelId
    );

    const priceEntry: ChannelItemPrice = {
      itemId,
      channelId,
      price: Number(price),
      updatedBy: (req as any).user?.id || "system",
      updatedAt: now
    };

    if (existingIndex >= 0) {
      db.channelItemPrices[existingIndex] = priceEntry;
    } else {
      db.channelItemPrices.push(priceEntry);
    }

    await writeDB(db);
    res.json(priceEntry);
  } catch (err: any) {
    res.status(500).json({ error: "فشل في حفظ سعر الصنف للقناة: " + err.message });
  }
}));

/**
 * حساب السعر الفعلي لصنف معين في قناة معينة:
 * 1) إذا وجد سعر مخصص محفوظ للصنف في هذه القناة -> يستخدمه
 * 2) غير ذلك -> السعر الأساسي + نسبة الزيادة الافتراضية للقناة
 */
router.get("/api/channels/:channelId/items/:itemId/resolved-price", authenticate(["admin", "manager", "cashier", "waiter"]), (req, res) => {
  try {
    const { channelId, itemId } = req.params;
    const db = readDB();

    const prod = (db.products || []).find((p: any) => p.id === itemId);
    if (!prod) {
      return res.status(404).json({ error: "الصنف غير موجود" });
    }

    const channels: SalesChannel[] = db.salesChannels || [];
    const channel = channels.find(c => c.id === channelId && c.isActive !== false);
    if (!channel || !prod.isActive || prod.availability?.[channelId] === false) return res.sendStatus(404);
    const price = channelPrice(prod, channel, db.channelItemPrices);
    if (money(price) === null) return res.status(409).json({ error: "Missing channel price" });
    res.json({ itemId, channelId, price });
  } catch (err: any) {
    res.status(500).json({ error: "خطأ في حساب السعر: " + err.message });
  }
});

export default router;
