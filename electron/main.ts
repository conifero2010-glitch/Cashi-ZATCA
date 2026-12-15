/**
 * ===================================================
 *  كاشي - نظام الكاشير المتكامل
 *  Cashi POS — Electron Main Process
 * ===================================================
 *
 * هذا الملف هو نقطة الدخول الرئيسية لتطبيق إلكترون.
 * يقوم بتشغيل سيرفر Express داخل عملية إلكترون الرئيسية،
 * ويدير النافذة الرئيسية، وأيقونة شريط النظام، واتصالات IPC.
 */

import {
  app,
  BrowserWindow,
  ipcMain,
  Tray,
  Menu,
  nativeImage,
  screen,
  dialog,
  shell,
  safeStorage,
} from 'electron';
import path from 'path';
import os from 'os';
import fs from 'fs';
import type http from 'http';
import { fileURLToPath } from 'url';

// تعريف __dirname في نطاق ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// استيراد وحدات المشروع — سيتم تجميعها مع البناء
import { createServer } from '../server.js';
import { PrinterManager } from './printer.js';
import { listenerHosts } from '../utils/listener';
import { openVerificationProfile } from '../utils/verification';
import { createActivation, type Activation } from './activation';
import { activationVerifiers, releaseTrust } from './releaseTrust';
import { createUpdater } from '../utils/softwareUpdate';
import { reportPrintStatus } from '../utils/reportPrinting';
import { readDB } from '../db/db';
import { customerReceipt, kitchenTicket } from '../utils/saleDocuments';
import { salePrintQueue } from '../utils/salePrintQueue';
import { type PrinterKind, windowsPrinterAvailable, PrintHandoffUnknown, printerTarget, salePrintKinds } from '../utils/printerRouting';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { assertDatabaseEdition, edition } from '../utils/edition';
import { simulationEnrollment } from '../utils/zatca/simulation';
import type { ZatcaSdk } from '../utils/zatca/sdk';

// ─── متغيرات عامة ────────────────────────────────────────────
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let httpServer: http.Server | null = null;
let appPort: number = edition.port;
let saleJobs: ReturnType<typeof salePrintQueue> | undefined;
let salePrintingPaused = false;
let localIP: string = '127.0.0.1';
let rendererHost = 'localhost';
let activation: Activation | undefined;

// مسار أيقونة التطبيق
const ICON_PATH = path.join(__dirname, '..', 'assets', 'cashi-pos.png');

// مسار ملف إعدادات الطابعة
const verificationArg = process.argv.find(arg => arg === '--verification-profile' || arg.startsWith('--verification-profile='));
const demo = process.argv.includes('--demo');
const verificationId = demo ? "ca511de0000000000000000000000001" : verificationArg?.slice('--verification-profile='.length);
const isolated = verificationId !== undefined;
const appTitle = demo ? 'كاشي — DEMO' : isolated ? 'كاشي — اختبار معزول / ISOLATED TEST' :
  edition.id === "zatca" ? 'كاشي — إصدار الفوترة الإلكترونية' : 'كاشي — نظام الكاشير المتكامل';
if (isolated) {
  try {
    const profile = openVerificationProfile(verificationId);
    app.setPath('userData', profile);
    app.setPath('sessionData', profile);
    app.setAppLogsPath(path.join(profile, 'logs'));
    app.commandLine.appendSwitch('crash-dumps-dir', path.join(profile, 'logs'));
    console.log('[Cashi] Isolated verification profile:', profile);
  } catch (error) {
    console.error('[Cashi] Verification profile rejected:', error instanceof Error ? error.message : String(error));
    app.exit(1);
    throw error;
  }
} else if (edition.id === "zatca") {
  const dataDir = path.join(fs.realpathSync.native(app.getPath("appData")), edition.profile);
  fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.lstatSync(dataDir).isDirectory()) throw new Error("Unsafe Cashi ZATCA data directory");
  app.setPath("userData", dataDir);
  app.setPath("sessionData", dataDir);
} else if (process.env.CASHI_DATA_DIR) {
  const dataDir = path.resolve(process.env.CASHI_DATA_DIR);
  fs.mkdirSync(dataDir, { recursive: true });
  const database = path.join(dataDir, "db.json");
  if (fs.existsSync(database)) assertDatabaseEdition(JSON.parse(fs.readFileSync(database, "utf8")));
  app.setPath('userData', dataDir);
}
const PRINTER_CONFIG_PATH = path.join(
  app.getPath('userData'),
  'printer-config.json'
);

// تعطيل تسريع العتاد لمنع الإطارات السوداء عند التقاط الصور للطباعة الحرارية
app.disableHardwareAcceleration();

// ─── قفل النسخة الواحدة ──────────────────────────────────────
// منع تشغيل أكثر من نسخة واحدة من التطبيق في نفس الوقت
if (process.platform === "win32") app.setAppUserModelId(edition.appId);
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  // إذا كانت هناك نسخة أخرى قيد التشغيل، أغلق هذه النسخة فوراً
  app.quit();
} else {
  // عند محاولة فتح نسخة ثانية، أظهر النافذة الحالية
  app.on('second-instance', (_event, _commandLine, _workingDirectory) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// ═══════════════════════════════════════════════════════════════
//  الدوال المساعدة
// ═══════════════════════════════════════════════════════════════

/**
 * الحصول على عنوان IP المحلي للجهاز على الشبكة
 * يُستخدم لعرض رابط لوحة المدير للوصول من أجهزة أخرى
 */
function getLocalIP(): string {
  const interfaces = os.networkInterfaces();

  for (const name of Object.keys(interfaces)) {
    const netInterfaces = interfaces[name];
    if (!netInterfaces) continue;

    for (const iface of netInterfaces) {
      // تجاهل العناوين الداخلية (loopback) وعناوين IPv6
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }

  return '127.0.0.1';
}

// ═══════════════════════════════════════════════════════════════
//  تشغيل سيرفر Express المدمج
// ═══════════════════════════════════════════════════════════════

/**
 * تشغيل سيرفر Express داخل عملية إلكترون
 * قاعدة البيانات تُحفظ في مجلد بيانات المستخدم
 */
async function startEmbeddedServer(): Promise<number> {
  // مسار قاعدة البيانات في مجلد بيانات التطبيق
  const userDataDir = app.getPath('userData');
  const dbPath = path.join(userDataDir, 'db.json');

  // إنشاء سيرفر Express
  if (!isolated) activation = await createActivation(userDataDir, releaseTrust.licensePublicKey, activationVerifiers);
  const updater = isolated ? undefined : createUpdater(path.join(userDataDir, "commercial-updates"), releaseTrust.manifestUrl, releaseTrust.updatePublicKey, app.getVersion(), edition);
  const pending = async () => {
    if (!mainWindow || mainWindow.isDestroyed() || appPort !== edition.port) return true;
    try {
      return await mainWindow.webContents.executeJavaScript(`(() => {
        const raw = localStorage.getItem("pos_offline_orders");
        if (!raw) return false;
        const queue = JSON.parse(raw);
        return !Array.isArray(queue) || queue.length > 0;
      })()`) !== false;
    } catch { return true; }
  };
  const simulationConfig = edition.id === "zatca" && !demo ? process.env.CASHI_SIMULATION_SDK_CONFIG : undefined;
  const simulation = simulationConfig && path.isAbsolute(simulationConfig) ? (() => {
    const value = JSON.parse(fs.readFileSync(simulationConfig, "utf8")) as Omit<ZatcaSdk, "scratch">;
    if (![value.java, value.jar, value.configuration].every(file => typeof file === "string" && path.isAbsolute(file))) {
      throw new Error("ملف إعداد SDK للمحاكاة غير صالح.");
    }
    return simulationEnrollment(userDataDir, { ...value, scratch: path.join(userDataDir, "zatca-sim-sdk-scratch") }, {
      available: () => process.platform === "win32" && safeStorage.isEncryptionAvailable(),
      encrypt: value => safeStorage.encryptString(value),
      decrypt: bytes => safeStorage.decryptString(bytes),
    });
  })() : undefined;
  const { start } = createServer(dbPath, verificationId, activation, demo, updater && {
    updater,
    pending,
    install: async file => {
      const failure = await shell.openPath(file);
      if (failure) {
        console.error("[Cashi] Windows installer launch failed", failure);
        throw new Error("تعذّر فتح مثبّت التحديث في ويندوز. تحقق من نافذة أمان ويندوز وصلاحيات تثبيت البرنامج.");
      }
      setTimeout(() => app.quit(), 700);
    },
    hardware: async action => {
      if (action === "drawer") return PrinterManager.getInstance().openCashDrawer();
      if (!mainWindow) return false;
      await PrinterManager.getInstance().printTo("receipt", "<h2>اختبار طابعة الفواتير — كاشي</h2>", mainWindow);
      return true;
    },
  }, app.getVersion(), isolated ? undefined : {
    kinds: receiptRequested => salePrintKinds(receiptRequested, PrinterManager.getInstance().getConfig()),
    committed: order => saleJobs?.enqueue(order),
  }, isolated ? undefined : {
    pending,
    pausePrints: () => {
      if (salePrintingPaused || saleJobs?.hasActive()) return undefined;
      salePrintingPaused = true;
      return () => { salePrintingPaused = false; saleJobs?.wake(); };
    },
    prints: ids => saleJobs?.forOrders(ids) ?? [],
    forgetPrints: ids => saleJobs?.retainOrders(new Set(readDB().orders.filter((order: any) => !ids.has(order.id)).map((order: any) => order.id))),
  }, simulation);
  const port = isolated ? 49152 + Number.parseInt(verificationId.slice(0, 4), 16) % 16384 : edition.port;
  httpServer = await start(port, !isolated && edition.id === "standard");
  const address = httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Missing TCP port');
  appPort = address.port;

  // الحصول على عنوان IP المحلي
  const hosts = listenerHosts(address.address, getLocalIP);
  localIP = hosts.manager;
  rendererHost = hosts.renderer;

  console.log(`[كاشي] ✅ السيرفر يعمل على المنفذ: ${appPort}`);
  console.log(`[كاشي] 🌐 عنوان IP المحلي: ${localIP}`);
  console.log(
    `[كاشي] 📊 لوحة المدير: http://${localIP}:${appPort}/manager`
  );

  return appPort;
}

// ═══════════════════════════════════════════════════════════════
//  إنشاء النافذة الرئيسية
// ═══════════════════════════════════════════════════════════════

function createMainWindow(port: number): BrowserWindow {
  // تحميل أيقونة التطبيق
  let icon: ReturnType<typeof nativeImage.createFromPath> | undefined;
  try {
    if (fs.existsSync(ICON_PATH)) {
      icon = nativeImage.createFromPath(ICON_PATH);
    }
  } catch {
    console.warn('[كاشي] ⚠️ لم يتم العثور على أيقونة التطبيق');
  }

  // إنشاء النافذة الرئيسية بدون إطار (frameless) وبملء الشاشة
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    fullscreen: true,
    frame: false,
    minWidth: Math.min(1024, width),
    minHeight: Math.min(768, height),
    icon,
    title: appTitle,
    backgroundColor: '#1a1a2e',
    show: false, // لا تعرض حتى يكتمل التحميل
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
      // تعطيل الوصول إلى الموارد البعيدة غير الآمنة
      webSecurity: true,
    },
  });

  // تحميل التطبيق من السيرفر المدمج
  const localOrigin = `http://${rendererHost}:${port}`;
  if (isolated) {
    win.webContents.on('page-title-updated', event => event.preventDefault());
    win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url);
      callback({ cancel: url.origin !== localOrigin && url.protocol !== 'data:' && url.protocol !== 'blob:' });
    });
  }
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[Cashi] renderer exited', details.reason, details.exitCode);
  });
  win.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame) console.error('[Cashi] main window load failed', code, description);
  });
  void win.loadURL(localOrigin).catch(error => console.error('[Cashi] renderer index load failed:', error.code));

  // عرض النافذة عندما يكتمل التحميل
  win.once('ready-to-show', () => {
    if (process.argv.includes('--start-hidden')) return;
    win.show();
    win.focus();
  });

  // ─── منع التنقل لروابط خارجية ──────────────────────────
  // حماية أمنية: منع فتح روابط خارجية داخل نافذة التطبيق
  win.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== localOrigin) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isolated && new URL(url).protocol === 'https:') void shell.openExternal(url);
    return { action: 'deny' };
  });

  // ─── إغلاق التطبيق عند إغلاق النافذة ────────────────
  win.on('close', () => {
    (app as any).isQuitting = true;
    app.quit();
  });

  // ─── أدوات المطور — فقط في وضع التطوير ─────────────────
  if (!app.isPackaged && !(isolated && edition.id === "zatca")) {
    win.webContents.openDevTools({ mode: 'detach' });
    console.log('[كاشي] 🛠️ وضع التطوير — أدوات المطور مفعّلة');
  }

  return win;
}

// ═══════════════════════════════════════════════════════════════
//  إنشاء أيقونة شريط النظام (System Tray)
// ═══════════════════════════════════════════════════════════════

function createSystemTray(): Tray {
  // تحميل أيقونة شريط النظام
  let trayIcon: ReturnType<typeof nativeImage.createFromPath>;
  try {
    if (fs.existsSync(ICON_PATH)) {
      trayIcon = nativeImage.createFromPath(ICON_PATH).resize({ width: 32, height: 32 });
    } else {
      // أيقونة فارغة احتياطية
      trayIcon = nativeImage.createEmpty();
    }
  } catch {
    trayIcon = nativeImage.createEmpty();
  }

  const systemTray = new Tray(trayIcon);
  systemTray.setToolTip(appTitle);

  // رابط لوحة المدير
  const managerUrl = `http://${localIP}:${appPort}/manager`;

  // قائمة أيقونة شريط النظام
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'إظهار / إخفاء النافذة',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isVisible()) {
            mainWindow.hide();
          } else {
            mainWindow.show();
            mainWindow.focus();
          }
        }
      },
    },
    {
      label: `📊 لوحة المدير (${managerUrl})`,
      enabled: !isolated,
      click: () => {
        // فتح لوحة المدير في المتصفح الافتراضي
        shell.openExternal(managerUrl);
      },
    },
    { type: 'separator' },
    {
      label: 'إنهاء التطبيق',
      click: () => {
        // تعيين علامة الإغلاق والخروج
        (app as any).isQuitting = true;
        app.quit();
      },
    },
  ]);

  systemTray.setContextMenu(contextMenu);

  // النقر المزدوج على أيقونة شريط النظام يُظهر/يُخفي النافذة
  systemTray.on('double-click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isVisible()) {
        mainWindow.hide();
      } else {
        mainWindow.show();
        mainWindow.focus();
      }
    }
  });

  return systemTray;
}

// ═══════════════════════════════════════════════════════════════
//  تسجيل معالجات IPC
// ═══════════════════════════════════════════════════════════════

/**
 * تسجيل جميع معالجات IPC للتواصل بين الواجهة الأمامية والعملية الرئيسية
 * هذه المعالجات تُمكّن الواجهة من الوصول لميزات النظام بأمان
 */
function registerIPCHandlers(): void {
  ipcMain.handle("open-demo", async event => {
    if (isolated || event.sender !== mainWindow?.webContents) throw new Error("Demo launcher unavailable");
    const args = app.isPackaged ? ["--demo"] : [app.getAppPath(), "--demo"];
    const child = spawn(process.execPath, args, { detached: true, stdio: "ignore" });
    await once(child, "spawn");
    child.unref();
  });
  const printerManager = PrinterManager.getInstance();
  const assertPrintAccess = (event: Electron.IpcMainInvokeEvent) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error("أمر الطباعة غير متاح.");
    }
    if (isolated || !activation?.status().active) throw new Error("الطباعة متاحة في النسخة المفعلة فقط.");
    if (salePrintingPaused) throw new Error("الطباعة متوقفة مؤقتاً أثناء صيانة كاشي.");
    return mainWindow;
  };
  const message = (error: unknown) => error instanceof PrintHandoffUnknown ?
    "تحقق من قائمة انتظار ويندوز قبل إعادة الإرسال." :
    error instanceof Error && /[\u0600-\u06ff]/.test(error.message) ? error.message : "تعذّرت الطباعة. تحقق من الطابعة المحددة.";
  const jobs = isolated ? undefined : salePrintQueue(path.join(app.getPath("userData"), "sale-print-jobs"), async job => {
    if (!mainWindow || mainWindow.isDestroyed() || isolated || !activation?.status().active) throw new Error("الطباعة غير متاحة حالياً.");
    const db = readDB();
    const sale = db.orders.find((order: any) => order.id === job.orderId);
    if (!sale) throw new Error("تعذّر العثور على الفاتورة المحفوظة.");
    const table = db.restaurant_tables.find((entry: any) => entry.id === sale.tableId)?.label ?? sale.tableId;
    try {
      const html = job.kind === "receipt" ? await customerReceipt(sale, db.settings, table) : kitchenTicket(sale, table);
      await printerManager.printTo(job.kind, html, mainWindow);
    }
    catch (error) { if (error instanceof PrintHandoffUnknown) throw error; throw new Error(message(error)); }
  }, () => !salePrintingPaused && !!mainWindow && !mainWindow.isDestroyed() && activation?.status().active === true, kind => {
    try {
      const target = printerTarget(printerManager.getConfig(), kind);
      return target.name ? "windows:" + target.name : "tcp:" + target.address;
    }
    catch { return kind; }
  });
  saleJobs = jobs;
  ipcMain.handle("report-print-status", async event => {
    if (event.sender !== mainWindow?.webContents) return "unavailable";
    return reportPrintStatus(isolated, activation?.status().active === true, printerManager.getConfig(), async () => {
      const printers = await event.sender.getPrintersAsync();
      return printers.filter(printer => windowsPrinterAvailable(printers, printer.name));
    });
  });
  for (const kind of ["receipt", "kitchen"] as const) {
    ipcMain.handle("print-" + kind, async (event, data) => {
      try {
        const parent = assertPrintAccess(event);
        if (typeof data?.html !== "string" || !data.html || data.html.length > 2_000_000) throw new Error("محتوى الطباعة غير صالح.");
        await printerManager.printTo(kind, data.html, parent);
        return { success: true };
      } catch (error) { return { success: false, error: message(error) }; }
    });
  }
  ipcMain.handle("test-print", async (event, kind: PrinterKind) => {
    try {
      const parent = assertPrintAccess(event);
      if (kind !== "receipt" && kind !== "kitchen") throw new Error("نوع الطباعة غير صالح.");
      const sample = { orderNumber: 117, orderType: "dine_in", channelId: "in-store", createdAt: new Date().toISOString(),
        _testingSession: "diagnostic", total: 0, taxAmount: 0, payments: [],
        items: [{ productNameSnapshot: "وجبة اختبار", quantity: 2, unitPrice: 0, lineTotal: 0,
          modifierSnapshots: [{ nameAr: "صلصة إضافية" }], notes: "بدون ملح" }] };
      const html = kind === "kitchen" ? kitchenTicket(sample, "7") : await customerReceipt(sample, { businessNameAr: "اختبار طابعة الفواتير" }, "7");
      const diagnostics = await printerManager.printTo(kind, html, parent);
      return { success: true, diagnostics };
    } catch (error) { return { success: false, error: message(error) }; }
  });
  ipcMain.handle("list-sale-prints", event => {
    try {
      if (!jobs) return { success: true, jobs: [] };
      assertPrintAccess(event);
      return { success: true, jobs: jobs.list(true) };
    } catch (error) { return { success: false, error: message(error) }; }
  });
  ipcMain.handle("request-sale-receipt", (event, id: string) => {
    try {
      assertPrintAccess(event);
      const order = readDB().orders.find((sale: any) => sale.id === id);
      if (!order) throw new Error("تعذّر العثور على الفاتورة المحفوظة.");
      jobs!.requestReceipt(order);
      return { success: true };
    } catch (error) { return { success: false, error: message(error) }; }
  });
  ipcMain.handle("retry-sale-print", async (event, id: string, kind: PrinterKind, confirmed: boolean) => {
    try {
      assertPrintAccess(event);
      const job = jobs!.retry(id, kind, confirmed === true);
      return { success: true, jobs: [job] };
    } catch (error) { return { success: false, error: message(error) }; }
  });

  ipcMain.handle('open-drawer', async () => {
    if (isolated || !activation?.status().active) return { success: false, error: 'Cash drawer requires an activated, non-isolated device' };
    try {
      const result = await printerManager.openCashDrawer();
      return { success: result };
    } catch (error) {
      console.error('[كاشي] ❌ خطأ في فتح درج النقود:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'خطأ غير معروف',
      };
    }
  });

  // ─── قائمة الطابعات المتاحة ────────────────────────────
  ipcMain.handle('get-printers', async event => {
    try {
      if (event.sender !== mainWindow?.webContents) return { success: false, printers: [] };
      const printers = [...new Set((await event.sender.getPrintersAsync()).map(printer => printer.name))];
      return { success: true, printers };
    } catch (error) {
      console.error('[كاشي] ❌ خطأ في جلب قائمة الطابعات:', error);
      return { success: false, printers: [], error: "تعذّر قراءة قائمة الطابعات المثبتة في ويندوز." };
    }
  });

  // ─── معلومات التطبيق ───────────────────────────────────
  ipcMain.handle('get-app-info', () => {
    return {
      version: app.getVersion(),
      localIP,
      port: appPort,
      managerUrl: `http://${localIP}:${appPort}/manager`,
    };
  });

  // ─── حفظ إعدادات الطابعة ──────────────────────────────
  ipcMain.handle('save-printer-settings', async (_event, settings) => {
    if (_event.sender !== mainWindow?.webContents || (!isolated && !activation?.status().active)) {
      return { success: false, error: "إعدادات الطباعة غير متاحة." };
    }
    try {
      if (!settings || !["usb", "network"].includes(settings.interface) ||
          ![58, 80].includes(settings.paperWidth) || !["epson", "star", "generic"].includes(settings.type) ||
          (settings.mode !== undefined && !["receipt-only", "shared", "separate"].includes(settings.mode)) ||
          (settings.receiptPrintMode !== undefined && !["html", "raster"].includes(settings.receiptPrintMode)) ||
          (settings.kitchenPaperWidth !== undefined && ![58, 80].includes(settings.kitchenPaperWidth)) ||
          (settings.kitchenPrintMode !== undefined && !["html", "raster"].includes(settings.kitchenPrintMode)) ||
          (settings.networkAddress !== undefined && (typeof settings.networkAddress !== "string" || settings.networkAddress.length > 1024)) ||
          ![settings.printerName, settings.kitchenPrinterName].every(name => typeof name === "string" && name.length <= 1024) ||
          typeof settings.autoKitchenPrint !== "boolean") throw new Error("إعدادات الطباعة غير صالحة.");
      if (saleJobs?.hasActive()) throw new Error("انتظر انتهاء إرسال مهام الطباعة الحالية قبل تغيير الإعدادات.");
      if (settings.mode) {
        const receipt = printerTarget(settings, "receipt");
        if (settings.mode === "separate" && printerTarget(settings, "kitchen").name === receipt.name) {
          throw new Error("اختر طابعتين مختلفتين أو استخدم وضع الطابعة المشتركة.");
        }
      } else if (settings.autoKitchenPrint && !settings.kitchenPrinterName.trim()) {
        throw new Error("اختر طابعة المطبخ أولاً لتفعيل الطباعة التلقائية.");
      }
      printerManager.saveConfig(PRINTER_CONFIG_PATH, settings);
      console.log('[كاشي] ✅ تم حفظ إعدادات الطابعة');
      return { success: true };
    } catch (error) {
      console.error('[كاشي] ❌ خطأ في حفظ إعدادات الطابعة:', error);
      return {
        success: false,
        error: error instanceof Error && /[\u0600-\u06ff]/.test(error.message) ? error.message : "تعذّر حفظ إعدادات الطباعة في مجلد البيانات.",
      };
    }
  });

  // ─── قراءة إعدادات الطابعة ─────────────────────────────
  ipcMain.handle('get-printer-settings', () => {
    try {
      printerManager.loadConfig(PRINTER_CONFIG_PATH);
      return { success: true, settings: printerManager.getConfig() };
    } catch (error) {
      console.error('[كاشي] ❌ خطأ في قراءة إعدادات الطابعة:', error);
      return { success: false, settings: null };
    }
  });
}

// ═══════════════════════════════════════════════════════════════
//  بدء تشغيل التطبيق
// ═══════════════════════════════════════════════════════════════

/**
 * الدالة الرئيسية لتهيئة وتشغيل جميع مكونات التطبيق
 */
async function bootstrap(): Promise<void> {
  if (!gotTheLock) {
    app.quit();
    return;
  }
  try {
    console.log('[كاشي] 🚀 جاري تشغيل نظام كاشي...');

    // 1. تشغيل السيرفر المدمج
    const port = await startEmbeddedServer();

    // 2. تسجيل معالجات IPC
    registerIPCHandlers();

    // 3. إنشاء النافذة الرئيسية
    mainWindow = createMainWindow(port);

    // 4. إنشاء أيقونة شريط النظام
    tray = createSystemTray();

    // 5. تحميل إعدادات الطابعة المحفوظة
    const printerManager = PrinterManager.getInstance();
    try {
      printerManager.loadConfig(PRINTER_CONFIG_PATH);
      console.log('[كاشي] ✅ تم تحميل إعدادات الطابعة');
    } catch {
      console.log('[كاشي] ℹ️ لا توجد إعدادات طابعة محفوظة — سيتم استخدام الإعدادات الافتراضية');
    }
    if (saleJobs) {
      const orders = readDB().orders;
      saleJobs.retainOrders(new Set(orders.map((order: any) => order.id)));
      for (const order of orders) saleJobs.enqueue(order);
      saleJobs.wake();
      setInterval(saleJobs.wake, 3_000).unref();
    }

    console.log('[كاشي] ✅ تم تشغيل النظام بنجاح!');
  } catch (error) {
    console.error('[كاشي] ❌ فشل تشغيل النظام:', error);

    // عرض رسالة خطأ للمستخدم
    dialog.showErrorBox(
      'خطأ في تشغيل كاشي',
      `حدث خطأ أثناء تشغيل النظام:\n\n${
        error instanceof Error ? error.message : String(error)
      }\n\nيرجى إعادة تشغيل التطبيق.`
    );

    app.quit();
  }
}

// ─── أحداث دورة حياة التطبيق ─────────────────────────────────

// عندما يكون إلكترون جاهزاً، ابدأ التطبيق
app.whenReady().then(bootstrap);

// ─── إغلاق رشيق (Graceful Shutdown) ──────────────────────────
// عند إنهاء التطبيق، أغلق السيرفر بشكل صحيح
app.on('before-quit', () => {
  (app as any).isQuitting = true;
  activation?.status(true);
});

app.on('will-quit', () => {
  if (httpServer) {
    try {
      console.log('[كاشي] 🔄 جاري إغلاق السيرفر...');
      httpServer.close();
    } catch (e) {
      console.error(e);
    }
  }
});

// على macOS، لا تغلق التطبيق عند إغلاق جميع النوافذ
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    // على Windows و Linux، أخفِ فقط (التطبيق يبقى في شريط النظام)
    // لا نغلق التطبيق هنا لأنه يعمل كخدمة
  }
});

// على macOS، عند إعادة تنشيط التطبيق
app.on('activate', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
  }
});
