import { buildSalesReport } from "./utils/salesReport";
import { authenticate } from "./middleware/authenticate";
import { businessDate, businessTimeZone } from "./utils/businessDate";
import { shiftOrders, ordersInBusinessRange } from "./utils/financials";
import { configureSigningSecret } from "./utils/hashing";
import { openVerificationProfile } from "./utils/verification";
import express from "express";
import path from "path";
import fs from "fs";
import http from "http";
import { fileURLToPath } from "url";


// Modules
import {
  DatabaseConflict,
  DB_FILE,
  logError,
  setDBPath,
  readDB,
  writeDB,
  initCloudDB,
  UPLOADS_DIR,
  BACKUPS_DIR,
  LOGS_DIR,
  runDatabaseBackup
} from "./db/db";



// Routers
import authRouter from "./routes/auth";
import settingsRouter from "./routes/settings";
import productsRouter from "./routes/products";
import ordersRouter from "./routes/orders";
import type { PrinterKind } from "./utils/printerRouting";
import type { SalePrintIntent } from "./utils/salePrintQueue";
import usersRouter from "./routes/users";
import inventoryRouter from "./routes/inventory";
import suppliersRouter from "./routes/suppliers";
import customersRouter from "./routes/customers";
import expensesRouter from "./routes/expenses";
import reportsRouter from "./routes/reports";
import channelsRouter from "./routes/channels";
import priceOverrideRouter from "./routes/priceOverride";
import menuManagementRouter from "./routes/menuManagement";
import maintenanceRouter from "./routes/maintenance";
import { liveOperationsRoutes, type LiveOperationsHost } from "./routes/liveOperations";
import { createSnapshot, maintenanceBlocker } from "./utils/maintenance";
import type { Activation } from "./electron/activation";
import { PasswordActivationError } from "./utils/passwordActivation";
import type { Updater } from "./utils/softwareUpdate";
import { seedDemo } from "./utils/demo";
import { edition } from "./utils/edition";
import { zatcaRouter } from "./routes/zatca";
import type { simulationEnrollment } from "./utils/zatca/simulation";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createServer(dbPath?: string, verificationId?: string, activation?: Activation, demo = false,
    updates?: { updater: Updater; install: (file: string) => Promise<void>; pending: () => Promise<boolean>;
      hardware: (action: "printer" | "drawer") => Promise<boolean> }, appVersion = "1.2.0",
    salePrinting?: { kinds: (receiptRequested: boolean) => PrinterKind[]; committed: (order: SalePrintIntent) => void },
    operations?: Omit<LiveOperationsHost, "exclusive"> & { pausePrints: () => (() => void) | undefined },
    simulation?: ReturnType<typeof simulationEnrollment>) {
  if (verificationId !== undefined) dbPath = path.join(openVerificationProfile(verificationId), "db.json");
  if (!dbPath && edition.id === "zatca") throw new Error("Cashi ZATCA requires its dedicated data directory");
  if (!dbPath && process.env.CASHI_DATA_DIR) dbPath = path.join(process.env.CASHI_DATA_DIR, "db.json");
  if (dbPath) {
    setDBPath(dbPath, verificationId);
  } else {
    // التأكد من تهيئة المجلدات الافتراضية
    [UPLOADS_DIR, BACKUPS_DIR, LOGS_DIR].forEach((d) => {
      if (!fs.existsSync(d)) {
        fs.mkdirSync(d, { recursive: true });
      }
    });
  }

  const app = express();
  if (edition.id === "zatca") app.locals.zatcaSimulation = simulation;
  let installing = false;
  let mutations = 0;
  let updateInstallStage: "backup" | "verify" | "launch" | "closing" | null = null;

  // إعدادات الميدلوير العامة
  app.use("/api/activation", express.json({ limit: "4kb" }));
  if (edition.id === "zatca") app.use("/api/zatca", express.json({ limit: "4kb" }));
  app.use("/api/maintenance/live-operations", express.json({ limit: "4kb" }));
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  app.use("/api", (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    if (installing) return res.status(503).json({ error: "كاشي ينفذ عملية صيانة. أعد المحاولة بعد انتهائها." });
    mutations++;
    res.once("close", () => mutations--);
    next();
  });
  if (updates) app.post("/api/backup/restore", authenticate(["admin"]), async (_req, res, next) => {
    try {
      if (mutations !== 1 || installing) return res.status(409).json({ error: "Wait for other operations before restoring" });
      installing = true;
      res.once("close", () => { installing = false; });
      if (await updates.pending()) return res.status(409).json({ error: "Sync queued invoices before restoring" });
      next();
    } catch (error) { next(error); }
  });

  app.get("/api/verification", (_req, res) => res.json({ isolated: verificationId !== undefined, ...(demo && { demo: true }) }));
  app.get("/api/operations-mode", (_req, res) => res.set("Cache-Control", "no-store")
    .json({ testing: readDB().liveOperations?.phase === "testing" }));
  app.get("/api/activation", (req, res) => {
    const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
    const status = activation?.status();
    res.set("Cache-Control", "no-store").json({ required: !!status, active: status?.active ?? true,
      mode: status?.mode, remainingMs: status?.remainingMs, configured: local && status?.configured === true,
      protectedStorage: local && status?.protectedStorage === true,
      legacyAccess: !!readDB().settings?.setupCompletedAt });
  });
  app.post("/api/activation", async (req, res) => {
    const host = req.get("host") ?? "";
    const origin = req.get("origin");
    if (!activation || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") ||
        !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) || (origin && origin !== "http://" + host) ||
        !req.is("application/json")) return res.sendStatus(403);
    res.set("Cache-Control", "no-store");
    try {
      await activation.activate(req.body?.password);
      res.json({ ...activation.status(), required: true, legacyAccess: !!readDB().settings?.setupCompletedAt });
    } catch (error) {
      const reason = error instanceof PasswordActivationError ? error.reason : "storage";
      const messages = { unconfigured: "كلمات مرور التفعيل غير مهيأة في هذا الإصدار.",
        storage: "تعذّر الوصول إلى تخزين ويندوز المحمي. أعد المحاولة من حساب ويندوز المعتاد.",
        invalid: "كلمة مرور التفعيل غير صحيحة.",
        expired: "انتهت التجربة. أدخل كلمة مرور التفعيل مدى الحياة.",
        clock: "تحقّق من تاريخ ويندوز ووقته، أو أدخل كلمة مرور التفعيل مدى الحياة.",
        busy: "التفعيل قيد المعالجة. أعد المحاولة بعد لحظات." };
      res.status(reason === "busy" ? 429 : reason === "storage" ? 503 : 400).json({ error: messages[reason] });
    }
  });
  app.use("/api", (req, res, next) => {
    if (!activation || activation.status().active) return next();
    const route = req.path.toLowerCase().replace(/\/$/, "");
    if (readDB().settings?.setupCompletedAt) {
      const recoveryRead = (req.method === "GET" || req.method === "HEAD") &&
        /^(?:\/settings|\/shifts(?:\/active|\/[^/]+\/report)?|\/reports\/[^/]+|\/orders(?:\/held|\/latest|\/by-id\/[^/]+)?|\/users|\/maintenance\/backups(?:\/[^/]+\/(?:verify|download))?|\/backup\/export|\/software-updates)$/.test(route);
      const recoveryWrite = req.method === "POST" &&
        /^(?:\/auth\/(?:login|pin-login|logout)|\/shifts\/[^/]+\/close|\/maintenance\/backups|\/backup\/restore)$/.test(route);
      if (recoveryRead || recoveryWrite) return next();
    }
    res.status(423).json({ error: "يلزم تفعيل كاشي قبل هذه العملية" });
  });
  if (demo) app.post("/api/demo/reset", authenticate(["admin"]), async (req, res, next) => {
    try {
      if (req.body?.confirm !== "RESET_DEMO") return res.sendStatus(400);
      await seedDemo(true);
      res.json({ reset: true });
    } catch (error) { next(error); }
  });
  app.get("/api/software-updates", authenticate(["admin", "manager"]), (req, res) => {
    const canManage = !!updates && (req as any).user.role === "admin" &&
      ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
    res.set("Cache-Control", "no-store").json({ current: appVersion, configured: false, latest: null, lastCheck: null, ...updates?.updater.status(),
      canManage, installStage: updateInstallStage, isolated: verificationId !== undefined });
  });
  if (updates) {
    const localAdmin = (req: express.Request, res: express.Response, next: express.NextFunction) =>
      ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") ? authenticate(["admin"])(req, res, next) : res.sendStatus(403);
    app.post("/api/software-updates/:action", localAdmin, async (req, res) => {
      let acquired = false;
      try {
        switch (req.params.action) {
          case "check": return res.json(await updates.updater.check());
          case "download": return res.json(await updates.updater.download());
          case "install": {
            if (mutations !== 1 || installing) throw new Error("انتظر انتهاء عمليات كاشي الأخرى ثم أعد المحاولة.");
            installing = acquired = true;
            const db = readDB();
            if (db.shifts.some((shift: any) => shift.status === "open")) throw new Error("أغلق جميع الورديات قبل التحديث.");
            if (db.held_orders?.length) throw new Error("سوِّ الطلبات المعلّقة قبل التحديث.");
            if (maintenanceBlocker(db) || await updates.pending()) throw new Error("سوِّ الفواتير المعلقة وتحقق من المزامنة قبل التحديث.");
            if (process.env.MONGODB_URI) throw new Error("تحتاج قاعدة البيانات المشتركة إلى صيانة منسّقة قبل التحديث.");
            updateInstallStage = "backup";
            try { createSnapshot(db, "before-update"); }
            catch (error) {
              logError("Unable to write before-update snapshot", error);
              throw new Error("تعذّر إنشاء نسخة احتياطية للتحديث. تحقق من مجلد النسخ الاحتياطي والمساحة المتاحة.");
            }
            updateInstallStage = "verify";
            let verified;
            try { verified = updates.updater.prepare(); }
            catch (error) {
              logError("Unable to verify staged update", error);
              throw new Error("تعذّر التحقق من ملف التحديث. أعد تنزيله ثم حاول مرة أخرى.");
            }
            updateInstallStage = "launch";
            try { await updates.install(verified.file); }
            catch (error) {
              logError("Windows did not launch the verified installer", error);
              throw new Error("تعذّر فتح مثبّت التحديث في ويندوز. تحقق من نافذة أمان ويندوز وصلاحيات التثبيت.");
            }
            updateInstallStage = "closing";
            try { updates.updater.record(verified.manifest.version, "installer-started"); }
            catch (error) { logError("Unable to record installer handoff", error); }
            return res.json({ installing: true });
          }
          default: return res.sendStatus(404);
        }
      } catch (error) {
        if (acquired) { installing = false; updateInstallStage = null; }
        res.status(409).json({ error: (error as Error).message });
      }
    });
  }
  app.get("/api/diagnostics", authenticate(["admin", "manager"]), (_req, res) => {
    const db = readDB();
    const syncing = db.settings?.cloudSyncEnabled === true ? syncStatus.status : "disabled";
    res.json({ version: appVersion, isolated: verificationId !== undefined, demo,
      activation: activation?.status().active ? "active" : activation ? "required" : "isolated",
      database: process.env.MONGODB_URI && verificationId === undefined ? "mongodb-connected" : "local-json",
      storage: "database-readable", synchronization: syncing,
      pendingReconciliation: (db.sync_reconciliation ?? []).filter((entry: any) => entry.status === "pending").length,
      pendingPrintJobs: (db.print_jobs ?? []).filter((entry: any) => entry.status === "pending").length,
      supportContact: typeof db.settings?.supportContact === "string" ? db.settings.supportContact.slice(0, 160) : "" });
  });
  if (updates) app.post("/api/diagnostics/hardware", authenticate(["admin", "manager"]), async (req, res, next) => {
    if (!activation?.status().active || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return res.sendStatus(403);
    const action = req.body?.action;
    if (action !== "printer" && action !== "drawer") return res.sendStatus(400);
    try {
      if (await updates.hardware(action)) return res.json({ tested: true });
      res.status(503).json({ error: "تعذر تشغيل جهاز الاختبار. تحقق من إعدادات الطابعة والدرج." });
    } catch (error) { next(error); }
  });
  if (verificationId !== undefined) {
    app.use(["/api/cloud-sync", "/api/settings/test-cloud-sync", "/api/backup/restore"], (_req, res) => res.sendStatus(403));
    app.post("/api/settings", (req, res, next) => {
      const { adminUsername, adminPassword } = req.body ?? {};
      if (typeof adminUsername !== "string" || !adminUsername.startsWith("test_") ||
          typeof adminPassword !== "string" || !adminPassword.startsWith("CashiTest-")) {
        return res.status(400).json({ error: "استخدم اسم مستخدم يبدأ بـ test_ وكلمة مرور تجريبية تبدأ بـ CashiTest-" });
      }
      next();
    });
    app.use("/api/users", (req, res, next) => {
      const { username, password } = req.body ?? {};
      if (["POST", "PUT"].includes(req.method) &&
          ((username && (typeof username !== "string" || !username.startsWith("test_"))) ||
           (password && (typeof password !== "string" || !password.startsWith("CashiTest-"))))) {
        return res.status(400).json({ error: "استخدم بيانات دخول تجريبية تبدأ بـ test_ و CashiTest-" });
      }
      next();
    });
    app.put("/api/settings", (req, res, next) => {
      if (req.body?.cloudSyncEnabled || req.body?.cloudApiUrl || req.body?.cloudAuthToken) return res.sendStatus(403);
      for (const field of ["cloudSyncEnabled", "cloudApiUrl", "cloudAuthToken"]) delete req.body?.[field];
      next();
    });
  }

  // تقديم مجلد الصور المرفوعة
  app.use("/uploads", express.static(UPLOADS_DIR));

  // خدمة واجهة المستخدم الكاشير (React dist) في وضع الإنتاج
  const appDir = path.basename(__dirname) === "dist-electron" ? path.dirname(__dirname) : __dirname;
  const distPath = path.join(appDir, "dist");
  app.use(express.static(distPath));

  // خدمة لوحة تحكم المدير عن بُعد
  const managerStaticPath = path.join(appDir, "public", "manager");
  app.use("/manager", express.static(managerStaticPath));
  app.get("/manager", (req, res) => {
    const mPath = path.join(managerStaticPath, "index.html");
    if (fs.existsSync(mPath)) {
      res.sendFile(mPath);
    } else {
      res.status(404).send("<h1>لوحة تحكم المدير غير متوفرة</h1>");
    }
  });

  // ربط مسارات الـ Routers الفرعية
  app.use(authRouter);
  if (edition.id === "zatca") app.use(zatcaRouter);
  app.use(settingsRouter);
  app.get("/api/cloud-sync/status", authenticate(["admin", "manager"]), (_req, res) => res.json(syncStatus));
  app.use(productsRouter);
  if (salePrinting) app.use("/api/orders/sync", (_req, res, next) => { res.locals.salePrinting = salePrinting; next(); });
  app.use(ordersRouter);
  app.use(usersRouter);
  app.use(inventoryRouter);
  app.use(suppliersRouter);
  app.use(customersRouter);
  app.use(expensesRouter);
  app.use(reportsRouter);
  app.use(channelsRouter);
  app.use(priceOverrideRouter);
  app.use(menuManagementRouter);
  app.use(maintenanceRouter);
  if (operations && verificationId === undefined && !demo) app.use(liveOperationsRoutes({ ...operations, exclusive: () => {
    if (mutations !== 1 || installing) return undefined;
    const resume = operations.pausePrints();
    if (!resume) return undefined;
    installing = true;
    return () => { installing = false; resume(); };
  } }));

  // توجيه باقي المسارات لواجهة React (SPA Routing)
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api") || req.path.startsWith("/manager")) {
      return next();
    }
    const indexPath = path.join(distPath, "index.html");
    if (fs.existsSync(indexPath)) {
      res.sendFile(indexPath);
    } else {
      next();
    }
  });

  app.use((error: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    if (/^\/api\/activation\/?$/i.test(req.path)) {
      return res.status(error.status === 413 ? 413 : 400).json({ error: "طلب التفعيل غير صالح." });
    }
    if (error instanceof DatabaseConflict) return res.status(409).json({ error: "تغيرت البيانات أثناء الحفظ. يرجى إعادة المحاولة." });
    if (error.status === 400 || error.status === 413) return res.status(error.status).json({ error: "الطلب غير صالح" });
    logError("Request failed", error);
    return res.status(503).json({ error: "تعذر إتمام الطلب أو حفظ البيانات" });
  });

  // تشغيل النسخ الاحتياطي التلقائي للبيانات كل 6 ساعات
  function dailyBackup() {
    try { if (readDB().settings) createSnapshot(readDB(), "daily"); }
    catch (error) { logError("Daily backup failed", error); }
  }

  let syncStatus: { status: string; revision?: number; at?: string; httpStatus?: number } = { status: "idle" };

  function startCloudSyncLoop() {
    let running = false;
    let acknowledged: string | undefined;
    setInterval(async () => {
      if (running) return;
      running = true;
      try {
        if (activation && !activation.status().active) return;
        const db = readDB();
        const settings = db.settings;
        if (db.liveOperations?.phase === "testing" || !settings?.cloudSyncEnabled || !settings.cloudApiUrl || !settings.cloudAuthToken) return;
        const branchId = settings.branchId || "main";
        const url = new URL("/api/cloud-sync/reporting", settings.cloudApiUrl);
        if (url.protocol !== "https:") throw new Error("Cloud reporting requires HTTPS");
        const today = db._lastCommittedAt ? businessDate(db._lastCommittedAt, businessTimeZone(db)) : businessDate(new Date(), businessTimeZone(db));
        const revision = db._syncRevision ?? 0;
        const key = JSON.stringify([url.href, branchId, revision]);
        if (acknowledged === key) return;
        const shift = db.shifts.find((record: any) => record.status === "open");
        const scoped = shift ? shiftOrders(db, shift.id) : ordersInBusinessRange(db, today, today);
        const summary = buildSalesReport(db, scoped, shift?.id, today, today);
        const recentOrders = scoped.slice(-50).map((order: any) => ({
          id: order.id, total: order.total, cashierName: order.cashierName, orderNumber: order.orderNumber,
          orderType: order.orderType, createdAt: order.createdAt, status: order.status,
          items: (order.items || []).map((item: any) => ({ productNameSnapshot: item.productNameSnapshot || "صنف", quantity: item.quantity })),
        }));
        const lowStock = db.inventory_items.filter((item: any) => item.quantity <= (item.lowStockThreshold || 0)).slice(0, 1000)
          .map((item: any) => ({ id: item.id, name: item.name, quantity: item.quantity, unit: item.unit, minStock: item.lowStockThreshold }));
        const activeShift = shift ? { id: shift.id, shiftNumber: shift.shiftNumber, status: shift.status, openedAt: shift.openedAt,
          cashierName: shift.cashierName, openingCash: Number(shift.openingCash) || 0 } : null;
        const response = await fetch(url, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + settings.cloudAuthToken, "X-Branch-ID": branchId },
          body: JSON.stringify({ branchId, revision, activeShift, summary, recentOrders, lowStock }),
        });
        if (!response.ok) {
          const repeated = syncStatus.status === "failed" && syncStatus.revision === revision && syncStatus.httpStatus === response.status;
          syncStatus = { status: "failed", revision, httpStatus: response.status, at: new Date().toISOString() };
          if (!repeated) logError("Cloud reporting rejected revision " + revision + " (HTTP " + response.status + ")");
          return;
        }
        const result = await response.json();
        if (result.revision !== revision) throw new Error("Cloud reporting did not acknowledge revision");
        acknowledged = key;
        syncStatus = { status: "synced", revision, at: new Date().toISOString() };
      } catch (error) {
        if (syncStatus.status !== "failed") logError("Cloud reporting failed", error);
        syncStatus = { status: "failed", at: new Date().toISOString() };
      } finally { running = false; }
    }, 30_000).unref();
  }

  // دالة بدء تشغيل السيرفر
  async function start(port: number, tryNextPort = false): Promise<http.Server> {
    const isolated = verificationId !== undefined;
    if (!isolated && edition.id === "standard" && process.env.MONGODB_URI && !process.env.CASHI_SESSION_SECRET) throw new Error("CASHI_SESSION_SECRET is required for shared MongoDB deployments");
    configureSigningSecret(path.join(path.dirname(DB_FILE), "session.key"), isolated || edition.id === "zatca" ? undefined : process.env.CASHI_SESSION_SECRET);
    await initCloudDB();
    if (demo) await seedDemo();
    if (!isolated && edition.id === "standard" && !process.env.MONGODB_URI) {
      startCloudSyncLoop();
    }

    return new Promise((resolve, reject) => {
      const server = http.createServer(app);
      const host = isolated || edition.id === "zatca" ? "127.0.0.1" : process.env.CASHI_LISTEN_HOST || "127.0.0.1";
      function onError(error: NodeJS.ErrnoException) {
        if (tryNextPort && error.code === "EADDRINUSE" && port < 65535) {
          server.listen(++port, host);
        } else reject(error);
      }
      server.on("error", onError);
      server.once("listening", () => {
        server.removeListener("error", onError);
        const address = server.address();
        const boundPort = typeof address === "object" && address ? address.port : port;
        console.log(`✅ كاشي POS Server يعمل على http://localhost:${boundPort}`);
        dailyBackup();
        const backupTimer = setInterval(dailyBackup, 60 * 60 * 1000).unref();
        server.once("close", () => clearInterval(backupTimer));
        resolve(server);
      });
      server.listen(port, host);
    });
  }

  return { app, start };
}

// التشغيل المباشر (وضع التطوير بدون Electron)
const isDirectRun = process.argv[1] && (
  process.argv[1].endsWith("server.ts") || 
  process.argv[1].endsWith("server.js") ||
  process.argv[1].endsWith("server.cjs")
);

if (isDirectRun) {
  (async () => {
    const { createServer: createViteServer } = await import("vite");
    const unavailable: Activation = {
      status: () => ({ active: false, mode: "unactivated", configured: false, protectedStorage: false }),
      activate: async () => { throw new PasswordActivationError("unconfigured"); },
    };
    const { app: expressApp, start } = createServer(undefined, undefined, unavailable);
    
    if (process.env.NODE_ENV !== "production") {
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: "spa"
      });
      expressApp.use(vite.middlewares);
    } else {
      const distPath = path.join(process.cwd(), "dist");
      expressApp.use(express.static(distPath));
      expressApp.get("*", (req, res) => {
        res.sendFile(path.join(distPath, "index.html"));
      });
    }

    await start(3000);
  })();
}
