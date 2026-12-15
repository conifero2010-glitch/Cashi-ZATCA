import { randomUUID } from "node:crypto";
import { generateSalt, hashWithSalt } from "../utils/hashing";
import { isDeepStrictEqual } from "node:util";
import { asyncRoute } from "../middleware/asyncRoute";
import express from "express";
import { readDB, writeDB, appendAuditLog, verifiedBackup, checkDatabase, migrateDatabase, mongoCollection, DB_FILE } from "../db/db";
import { isRestaurantLogo, logoSaveError } from "../utils/restaurantLogo";
import { authenticate } from "../middleware/authenticate";
import os from "os";
import fs from "node:fs";
import path from "node:path";
import { edition } from "../utils/edition";
import { createSnapshot, maintenanceBlocker, parseSnapshot } from "../utils/maintenance";

const router = express.Router();

// الحصول على الإعدادات (مسار مفتوح — يُستخدم عند بدء التشغيل للتحقق من حالة الإعداد)
router.get("/api/settings", (req, res) => {
  const db = readDB();
  if (!db.settings) return res.json(null);
  const { cloudAuthToken, ...publicSettings } = db.settings;
  if (!req.headers.authorization) {
    const fields = ["businessNameAr", "businessNameEn", "branchName", "setupCompletedAt", "logoBase64"];
    return res.json(Object.fromEntries(fields.map(key => [key, publicSettings[key]])));
  }
  return authenticate()(req, res, () => res.json(publicSettings));
});

// تعيين الإعدادات لأول مرة
router.post("/api/settings", (req, res, next) => {
  const db = readDB();
  if (db.users.some((user: any) => user.role === "admin" && user.isActive)) return authenticate(["admin"])(req, res, next);
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "")) return res.sendStatus(403);
  next();
}, asyncRoute(async (req, res) => {
  const { businessNameAr, businessNameEn, branchName, address, phone, taxNumber, currency, vatRate, receiptFooter, logoBase64, commercialReg } = req.body;
  const db = readDB();
  const { adminName, adminUsername, adminPassword, adminPin } = req.body;
  if (db.settings?.setupCompletedAt) return res.sendStatus(409);
  if (!db.users.some((user: any) => user.role === "admin" && user.isActive)) {
    if (typeof adminName !== "string" || !adminName.trim() || typeof adminUsername !== "string" || !/^[a-zA-Z0-9_.-]{3,64}$/.test(adminUsername) ||
        typeof adminPassword !== "string" || adminPassword.length < 10 || adminPassword.length > 256 || typeof adminPin !== "string" || !/^\d{4}$/.test(adminPin)) {
      return res.status(400).json({ error: "أدخل اسم المدير واسم المستخدم وكلمة مرور من 10 أحرف على الأقل ورمز PIN من أربعة أرقام" });
    }
    const pinSalt = generateSalt(), passwordSalt = generateSalt();
    db.ownerUserId = randomUUID();
    db.users.push({ id: db.ownerUserId, role: "admin", fullName: adminName.trim(), username: adminUsername, isActive: true,
      pinSalt, pinHash: hashWithSalt(adminPin, pinSalt), passwordSalt, passwordHash: hashWithSalt(adminPassword, passwordSalt), createdAt: new Date().toISOString() });
  }
  if (vatRate !== undefined && (!Number.isFinite(Number(vatRate)) || Number(vatRate) < 0 || Number(vatRate) > 100)) return res.sendStatus(400);
  db.settings = {
    businessNameAr: businessNameAr || "كاشي",
    businessNameEn: businessNameEn || "Cashi",
    branchName: branchName || "",
    address: address || "",
    phone: phone || "",
    taxNumber: taxNumber || "",
    currency: currency || "ر.س",
    vatRate: vatRate !== undefined ? Number(vatRate) : 15,
    receiptFooter: receiptFooter || "شكراً لزيارتكم!",
    logoBase64: logoBase64 || null,
    commercialReg: commercialReg || "",
    setupCompletedAt: new Date().toISOString()
  };
  await writeDB(db);
  res.json({ success: true, settings: db.settings });
}));

// تعديل الإعدادات
router.put("/api/settings", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  const db = readDB();
  if (!db.settings) {
    return res.status(400).json({ error: "لم يتم إعداد النظام بعد" });
  }
  if (req.body.businessTimeZone !== undefined) {
    try { new Intl.DateTimeFormat("en", { timeZone: req.body.businessTimeZone }); } catch { return res.sendStatus(400); }
  }
  if (req.body.vatRate !== undefined && (!Number.isFinite(Number(req.body.vatRate)) || Number(req.body.vatRate) < 0 || Number(req.body.vatRate) > 100)) return res.sendStatus(400);
  const { cloudAuthToken, ...before } = db.settings;
  const updates = { ...req.body };
  if (updates.logoBase64 !== undefined && updates.logoBase64 !== db.settings.logoBase64 &&
      updates.logoBase64 !== null && updates.logoBase64 !== "" && !isRestaurantLogo(updates.logoBase64)) {
    return res.status(400).json({ error: logoSaveError });
  }
  if (updates.printLogo !== undefined && typeof updates.printLogo !== "boolean") return res.status(400).json({ error: "خيار طباعة الشعار غير صالح." });
  delete updates.backupLocation;
  delete updates.backupRetention;
  if (!updates.cloudAuthToken) delete updates.cloudAuthToken;
  db.settings = { ...db.settings, ...updates, updatedAt: new Date().toISOString() };
  const { cloudAuthToken: secret, ...after } = db.settings;
  const actor = (req as any).user;
  const { logoBase64: oldLogo, ...auditBefore } = before;
  const { logoBase64: newLogo, ...auditAfter } = after;
  appendAuditLog(db, "settings.updated", actor.id, actor.fullName, "تعديل الإعدادات", {
    entityId: "settings", before: { ...auditBefore, hasLogo: !!oldLogo }, after: { ...auditAfter, hasLogo: !!newLogo },
  });
  await writeDB(db);
  res.json({ success: true, settings: after });
}));

// فحص الاتصال بالخادم السحابي
router.post("/api/settings/test-cloud-sync", authenticate(["admin", "manager"]), async (req, res) => {
  const { url, token, branchId = readDB().settings?.branchId || "main" } = req.body;
  if (!url) {
    return res.status(400).json({ error: "عنوان الخادم السحابي مطلوب" });
  }
  try {
    const target = new URL("/api/cloud-sync/test", url);
    if (target.protocol !== "https:") return res.sendStatus(400);
    const response = await fetch(target, {
      signal: AbortSignal.timeout(10_000), redirect: "error",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token || readDB().settings?.cloudAuthToken || ""}`,
        "X-Branch-ID": branchId
      },
      body: JSON.stringify({ ping: true })
    });
    if (response.status === 200) {
      res.json({ success: true, message: "تم الاتصال بنجاح بالخادم السحابي" });
    } else {
      res.status(response.status).json({ error: `فشل الاتصال: رمز الحالة ${response.status}` });
    }
  } catch (error: any) {
    res.status(500).json({ error: `فشل الاتصال بالخادم السحابي: ${error.message}` });
  }
});

// المزامنة السحابية اليدوية
router.post("/api/cloud-sync/test", authenticate(["admin", "manager"]), async (req, res) => {
  res.json({ success: true, message: "السيرفر متصل بالإنترنت" });
});

// مزامنة الفواتير سحابياً
router.post("/api/cloud-sync/orders", authenticate(["admin", "manager"]), (req, res) => {
  const orders = req.body.orders;
  if (!Array.isArray(orders) || !orders.length || orders.length > 100 || orders.some(order => !order || typeof order.id !== "string")) return res.sendStatus(400);
  const db = readDB();
  // This POS accepts new financial records through the canonical sale endpoint only.
  const identical = orders.every(order => isDeepStrictEqual(db.orders.find((entry: any) => entry.id === order.id), order));
  if (!identical) return res.status(409).json({ error: "تعارض فاتورة سحابية. استخدم مسار اعتماد المبيعات للمعاملات الجديدة." });
  res.json({ success: true, duplicated: true });
});

// مزامنة المنيو سحابياً
router.get("/api/cloud-sync/menu", authenticate(["admin", "manager"]), (req, res) => {
  const db = readDB();
  res.json({
    categories: db.categories.filter((c: any) => c.isActive),
    products: db.products.filter((p: any) => p.isActive)
  });
});

// معلومات النظام والشبكة المحلية
router.get("/api/system/info", authenticate(["admin", "manager"]), (req, res) => {
  const interfaces = os.networkInterfaces();
  let localIP = "127.0.0.1";
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        localIP = net.address;
        break;
      }
    }
  }
  res.json({
    platform: os.platform(),
    arch: os.arch(),
    totalMemory: os.totalmem(),
    freeMemory: os.freemem(),
    localIP,
    dbPath: DB_FILE,
    mode: mongoCollection ? "cloud" : "local"
  });
});

// تصدير نسخة احتياطية بصيغة .cashi
router.get("/api/backup/export", authenticate(["admin"]), (req, res) => {
  try {
    const db = readDB();
    const backupPayload = {
      app: "cashi-pos",
      version: "1.0.0",
      createdAt: new Date().toISOString(),
      storeName: db.settings?.businessNameAr || "Cashi",
      data: db
    };
    const jsonStr = JSON.stringify(backupPayload, null, 2);
    const dateStr = new Date().toISOString().split("T")[0];
    const filename = `cashi_backup_${dateStr}_${Date.now().toString().slice(-4)}.cashi`;

    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/octet-stream");
    res.send(Buffer.from(jsonStr, "utf-8"));
  } catch (error: any) {
    res.status(500).json({ error: "فشل تصدير النسخة الاحتياطية: " + error.message });
  }
});

// استعادة نسخة احتياطية من ملف .cashi
router.post("/api/backup/restore", authenticate(["admin"]), asyncRoute(async (req, res) => {
  if (req.body.confirm !== "RESTORE_DATABASE") return res.sendStatus(400);
  const db = readDB();
  if (edition.id === "zatca") {
    const directory = path.join(path.dirname(DB_FILE), "fiscal-ledger");
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || fs.readdirSync(directory).length)) {
      return res.status(409).json({ error: "توجد سجلات فوترة مرتبطة بهذا الملف. يلزم استرداد النظام والسجل المالي معًا دون إعادة ضبط التسلسل." });
    }
  }
  const blocked = maintenanceBlocker(db);
  if (blocked || mongoCollection) return res.status(409).json({ error: blocked ?? "Restore shared MongoDB with its approved offline recovery procedure" });
  let restored: any;
  try {
    const raw = typeof req.body.backupContent === "string" ? JSON.parse(req.body.backupContent) : req.body.backupContent;
    restored = raw?.format === "cashi-snapshot-1" ? parseSnapshot(raw).db : checkDatabase(raw?.data ?? raw);
    if (db._cashiMigration && !restored._cashiMigration) {
      return res.status(409).json({ error: "النسخة الاحتياطية لا تحتوي على سجل الترحيل المعتمد لهذا الملف." });
    }
    if (restored._cashiMigration && !isDeepStrictEqual(restored._cashiMigration, db._cashiMigration)) {
      if (edition.id !== "zatca" || raw?.format !== "cashi-snapshot-1" || req.body.confirmMigration !== "MIGRATE_STANDARD_TO_ZATCA" ||
          restored._cashiMigration.origin !== "standard" || restored._cashiMigration.appliedAt ||
          !/^[a-f0-9]{64}$/.test(restored._cashiMigration.report?.sha256 ?? "") ||
          db._cashiMigration || db.zatcaSettings || ["orders", "shifts", "products", "categories", "expenses", "inventory_items"]
            .some(name => Array.isArray(db[name]) && db[name].length)) {
        return res.status(409).json({ error: "ترحيل بيانات Standard يتطلب تأكيدًا مستقلًا وإصدار ZATCA جديدًا بلا معاملات أو إعدادات ربط." });
      }
      if (!restored.orders.every((order: any) => order._cashiHistorical === true && !order.salePrintKinds && !order.fiscalUuid) ||
          restored.print_jobs?.length || restored.zatcaSettings || restored.fiscalLedger) {
        return res.status(409).json({ error: "يجب أن يقتصر ملف الترحيل على السجل التاريخي دون مهام فوترة أو طباعة." });
      }
      restored._cashiMigration.appliedAt = new Date().toISOString();
    }
    if (db.liveOperations?.phase === "testing" || restored.liveOperations?.phase === "testing" ||
        (db.liveOperations?.phase === "live" && (restored.liveOperations?.phase !== "live" ||
          restored.liveOperations.id !== db.liveOperations.id))) {
      return res.status(409).json({ error: "هذه النسخة تحتاج إلى استعادة مُراجَعة على ملف اختبار منفصل لحماية حالة التشغيل الفعلي." });
    }
    if (restored._verificationProfile || maintenanceBlocker(restored)) return res.status(409).json({ error: "Snapshot has an open shift, pending operations or non-production data" });
  } catch {
    return res.status(400).json({ error: "ملف الاستعادة غير صالح" });
  }
  verifiedBackup(db, "pre_restore");
  createSnapshot(db, "before-restore");
  restored = migrateDatabase(restored);
  if (restored.settings) {
    delete restored.settings.backupLocation;
    delete restored.settings.backupRetention;
    if (db.settings?.backupLocation) restored.settings.backupLocation = db.settings.backupLocation;
    if (db.settings?.backupRetention) restored.settings.backupRetention = db.settings.backupRetention;
  }
  const actor = (req as any).user;
  appendAuditLog(restored, "database.restore", actor.id, actor.fullName, "استعادة نسخة احتياطية", { before: { orderCount: db.orders.length }, after: { orderCount: restored.orders.length } });
  await writeDB(restored, db);
  res.json({ success: true, details: { productsCount: restored.products.length, categoriesCount: restored.categories.length, ordersCount: restored.orders.length } });
}));

// Historical records are retained by the POS. Reset actions are unavailable in its HTTP API.
for (const endpoint of ["reset-sales", "reset-system"]) {
  router.post("/api/settings/" + endpoint, authenticate(["admin"]), (_req, res) => {
    res.status(410).json({ error: "تم إيقاف تصفير بيانات المبيعات من التطبيق" });
  });
}

export default router;
