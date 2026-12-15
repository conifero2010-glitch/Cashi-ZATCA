import { BrowserWindow, nativeImage } from "electron";
import { PrintHandoffUnknown, windowsPrinterAvailable, type WindowsPrintMode } from "../utils/printerRouting";
import { hasThermalInk, monochromeThermalBitmap, printDocumentMarkup, printLayoutProbe, rasterPrintMarkup, thermalBands, thermalViewport } from "../utils/thermalPrintDocument";

async function withTimeout<T>(promise: Promise<T>, ms: number, error: Error) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(error), ms); })]);
  } finally { clearTimeout(timer); }
}

export async function prepareWindowsPrint(window: BrowserWindow, html: string, paper: 58 | 80, mode: WindowsPrintMode) {
  const load = (markup: string) => window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(markup));
  const content = window.webContents;
  const restricted = printDocumentMarkup(html, paper);
  await load(restricted);
  const layout = await content.executeJavaScript(printLayoutProbe);
  if (!layout || !Number.isFinite(layout.height) || layout.height < 1 || layout.width < 1 ||
      layout.width > thermalViewport(paper) + 1 || layout.height > 25000) {
    throw new Error("مستند الطباعة فارغ أو أبعاده غير صالحة.");
  }
  if (mode === "html") return { layout, restricted };
  const debuggerSession = content.debugger;
  const bands: string[] = [];
  let hasInk = false;
  try {
    debuggerSession.attach();
    await debuggerSession.sendCommand("Page.enable");
    for (const band of thermalBands(layout.height, layout.inkRows)) {
      const { data } = await debuggerSession.sendCommand("Page.captureScreenshot", {
        format: "png", fromSurface: true, captureBeyondViewport: true,
        clip: { x: layout.x, y: layout.y + band.offset, width: layout.width, height: band.height, scale: 2 },
      });
      const image = nativeImage.createFromBuffer(Buffer.from(data, "base64"));
      if (image.isEmpty()) throw new Error("تعذّر التقاط صورة تذكرة الطباعة.");
      const size = image.getSize();
      const expectedHeight = size.width / layout.width * band.height;
      if (Math.abs(size.height - expectedHeight) > 4) throw new Error("صورة تذكرة الطباعة غير مكتملة. لم تُرسل المهمة إلى ويندوز.");
      const bitmap = monochromeThermalBitmap(image.toBitmap());
      hasInk ||= hasThermalInk(bitmap);
      const monochrome = nativeImage.createFromBitmap(bitmap, size);
      if (monochrome.isEmpty()) throw new Error("تعذّر تجهيز صورة الطباعة بالأبيض والأسود.");
      bands.push(monochrome.toPNG().toString("base64"));
    }
  } finally { if (debuggerSession.isAttached()) debuggerSession.detach(); }
  if (!hasInk) throw new Error("صورة الطباعة فارغة. لم تُرسل مهمة إلى ويندوز.");
  const raster = rasterPrintMarkup(bands, paper);
  await load(printDocumentMarkup(raster, paper));
  const ready = await content.executeJavaScript(printLayoutProbe);
  if (!ready || ready.images !== bands.length) throw new Error("لم تكتمل تهيئة صورة تذكرة الطباعة.");
  return { layout, restricted, bands };
}

export async function printWindowsQueue(html: string, parent: BrowserWindow, name: string, paper: 58 | 80, mode: WindowsPrintMode) {
  let printers: Electron.PrinterInfo[];
  try {
    printers = await withTimeout(parent.webContents.getPrintersAsync(), 8000, new Error("printer enumeration timeout"));
  } catch { throw new Error("تعذّر قراءة طابعات ويندوز. تحقق من خدمة الطباعة."); }
  if (!windowsPrinterAvailable(printers, name)) throw new Error("قائمة انتظار ويندوز المحددة غير متاحة: " + name);
  const window = new BrowserWindow({
    show: false, parent, useContentSize: true, width: thermalViewport(paper), height: 720,
    backgroundColor: "#ffffff", paintWhenInitiallyHidden: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  let rasterWindow: BrowserWindow | undefined;
  try {
    const prepare = async () => {
      if (mode === "html") return prepareWindowsPrint(window, html, paper, mode);
      // Hidden ordinary windows do not always provide a compositor surface for capture on Windows.
      // Render the bitmap offscreen, then submit the image document through the normal driver window.
      rasterWindow = new BrowserWindow({ show: false, useContentSize: true, width: thermalViewport(paper), height: 720,
        backgroundColor: "#ffffff", paintWhenInitiallyHidden: true,
        webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
      });
      const image = await prepareWindowsPrint(rasterWindow, html, paper, "raster");
      return prepareWindowsPrint(window, rasterPrintMarkup(image.bands!, paper), paper, "html");
    };
    await withTimeout(prepare(), 15000, new Error("انتهت مهلة تجهيز مستند الطباعة."));
    await withTimeout(new Promise<void>((resolve, reject) => {
      window.webContents.print({
        deviceName: name, silent: true, printBackground: true, color: false,
        margins: { marginType: "printableArea" }, usePrinterDefaultPageSize: true,
      }, (success, reason) => success ? resolve() : reject(reason === "Invalid printer settings" ?
        new Error("إعدادات الورق أو تعريف الطابعة غير صالحة في ويندوز.") : new PrintHandoffUnknown()));
    }), 25000, new PrintHandoffUnknown());
  } finally {
    if (rasterWindow && !rasterWindow.isDestroyed()) rasterWindow.destroy();
    if (!window.isDestroyed()) window.destroy();
  }
}
