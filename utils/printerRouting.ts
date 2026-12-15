export type PrinterKind = "receipt" | "kitchen";
export type WindowsPrintMode = "html" | "raster";
export type PrinterMode = "receipt-only" | "shared" | "separate";
export type PrinterPaper = { mode?: PrinterMode; paperWidth?: number; kitchenPaperWidth?: number;
  receiptPrintMode?: WindowsPrintMode; kitchenPrintMode?: WindowsPrintMode };

export function windowsPrintFormat(config: PrinterPaper | null, kind: PrinterKind) {
  const width = kind === "kitchen" && config?.mode !== "shared"
    ? config?.kitchenPaperWidth ?? config?.paperWidth : config?.paperWidth;
  return { paper: (width === 58 ? 58 : 80) as 58 | 80,
    mode: (kind === "kitchen" ? config?.kitchenPrintMode ?? "raster" : config?.receiptPrintMode ?? "html") };
}
export type PrinterTargets = { printerName?: string; kitchenPrinterName?: string; interface?: string; networkAddress?: string;
  mode?: PrinterMode; autoKitchenPrint?: boolean };

export function printerMode(config: PrinterTargets | null): PrinterMode {
  if (config?.mode) return config.mode;
  return config?.autoKitchenPrint ? "separate" : "receipt-only";
}

export class PrintHandoffUnknown extends Error {}

export function salePrintKinds(receiptRequested: boolean, config: PrinterTargets | null): PrinterKind[] {
  const kinds: PrinterKind[] = [];
  if (receiptRequested) kinds.push("receipt");
  if (printerMode(config) !== "receipt-only") kinds.push("kitchen");
  return kinds;
}

export function printerTarget(config: PrinterTargets | null, kind: PrinterKind) {
  if (kind === "kitchen" && config?.mode === "receipt-only") {
    throw new Error("الوضع الحالي يطبع فاتورة العميل فقط. اختر وضعًا يدعم طباعة المطبخ لإعادة المحاولة.");
  }
  const shared = config?.mode === "shared";
  const name = kind === "receipt" || shared ? config?.printerName : config?.kitchenPrinterName;
  const direct = !shared && kind === "receipt" && config?.interface === "network";
  if (name?.trim() && !(direct && config?.mode)) return { name, address: undefined };
  if (direct) {
    const address = config.networkAddress?.trim();
    if (!address) throw new Error("أدخل عنوان شبكة طابعة الفواتير.");
    return { address, name: undefined };
  }
  throw new Error(shared ? "حدد الطابعة المشتركة من إعدادات الطباعة." :
    kind === "receipt" ? "حدد طابعة الفواتير من الإعدادات." : "حدد طابعة المطبخ من الإعدادات.");
}

export function windowsPrinterAvailable(printers: { name: string; status?: number }[], name: string) {
  const printer = printers.find(entry => entry.name === name);
  // Windows PRINTER_STATUS flags for paused, error, jam, paper out, offline, unavailable, user intervention and door open.
  const blocked = 0x01 | 0x02 | 0x08 | 0x10 | 0x80 | 0x1000 | 0x100000 | 0x400000;
  return !!printer && !((printer.status ?? 0) & blocked);
}
