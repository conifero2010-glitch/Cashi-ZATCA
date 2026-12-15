import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PrintHandoffUnknown, printerMode, printerTarget, salePrintKinds, windowsPrintFormat, windowsPrinterAvailable } from "../utils/printerRouting";
import { hasThermalInk, monochromeThermalBitmap, printDocumentMarkup, rasterPrintMarkup, thermalBands } from "../utils/thermalPrintDocument";
import { salePrintQueue } from "../utils/salePrintQueue";
import { customerReceipt, kitchenTicket } from "../utils/saleDocuments";
import { isRestaurantLogo } from "../utils/restaurantLogo";
import { resizeRestaurantLogo } from "../src/components/restaurantLogo";

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("legacy and independent kitchen paper and exact spool names remain supported", () => {
  assert.deepEqual(windowsPrintFormat({ paperWidth: 58 }, "kitchen"), { paper: 58, mode: "raster" });
  assert.deepEqual(windowsPrintFormat({ paperWidth: 80, kitchenPaperWidth: 58, kitchenPrintMode: "html" }, "kitchen"), { paper: 58, mode: "html" });
  assert.deepEqual(windowsPrintFormat({ paperWidth: 80, kitchenPaperWidth: 58 }, "receipt"), { paper: 80, mode: "html" });
  assert.equal(windowsPrinterAvailable([{ name: "INVOICE" }, { name: "KITCHEN" }], "Kitchen"), false);
});

test("thermal markup constrains each width and the raster preflight rejects blank captures", () => {
  const input = "<html dir='rtl'><head></head><body><main>بدون ملح</main></body></html>";
  for (const [paper, width] of [[58, 48], [80, 72]] as const) {
    const html = printDocumentMarkup(input, paper);
    assert.ok(html.includes("max-width:" + width + "mm"));
    assert.ok(html.includes("بدون ملح"));
    assert.match(html, /default-src 'none'/);
    assert.ok(rasterPrintMarkup(["TestBase64"], paper).includes("data:image/png;base64,TestBase64"));
  }
  const white = Buffer.from(Array(16).fill([255, 255, 255, 255]).flat());
  const black = Buffer.from(Array(16).fill([0, 0, 0, 255]).flat());
  for (const blank of [white, black, Buffer.alloc(128)]) assert.equal(hasThermalInk(blank), false);
  assert.equal(hasThermalInk(Buffer.concat([white, black])), true);
  assert.deepEqual(monochromeThermalBitmap(Uint8Array.from([45, 30, 15, 255, 1, 1, 1, 0, 221, 221, 221, 255])),
    Buffer.from([0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255]));
});

test("short thermal tickets use one band and longer bands avoid cutting across text", () => {
  assert.deepEqual(thermalBands(261, [[250, 259]]), [{ offset: 0, height: 261 }]);
  assert.deepEqual(thermalBands(600, [[308, 326], [327, 340]]), [
    { offset: 0, height: 308 }, { offset: 308, height: 292 },
  ]);
  assert.deepEqual(thermalBands(700, [[0, 680]]).map(band => band.height), [320, 360, 20]);
});
const jpeg = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==";

test("exact Windows USB and network printer names route independently, including a separate kitchen flag", () => {
  const config = { printerName: "Cashier USB", kitchenPrinterName: "\\\\PRINTSERV\\Epson Kitchen", autoKitchenPrint: true };
  assert.equal(printerTarget(config, "receipt").name, config.printerName);
  assert.equal(printerTarget(config, "kitchen").name, config.kitchenPrinterName);
  assert.equal(printerTarget({ ...config, interface: "network", networkAddress: "192.0.2.20:9100" }, "receipt").name, config.printerName);
  assert.equal(printerTarget({ interface: "network", networkAddress: "192.0.2.20:9100" }, "receipt").address, "192.0.2.20:9100");
  assert.equal(printerTarget({ ...config, interface: "network" }, "kitchen").name, config.kitchenPrinterName);
  assert.throws(() => printerTarget({ printerName: config.printerName }, "kitchen"), /المطبخ/);
  assert.throws(() => printerTarget(null, "receipt"), /الفواتير/);
  const printers = [{ name: config.printerName, status: 0 }, { name: config.kitchenPrinterName, status: 0x80 }];
  assert.equal(windowsPrinterAvailable(printers, config.printerName), true);
  assert.equal(windowsPrinterAvailable(printers, config.kitchenPrinterName), false);
  assert.equal(windowsPrinterAvailable(printers, "Other printer"), false);
  assert.deepEqual(salePrintKinds(false, config), ["kitchen"]);
  assert.deepEqual(salePrintKinds(true, config), ["receipt", "kitchen"]);
  assert.deepEqual(salePrintKinds(true, {}), ["receipt"]);
});

async function waitFor(check: () => boolean) {
  const deadline = Date.now() + 3_000;
  while (!check()) {
    if (Date.now() >= deadline) assert.fail("Print worker did not reach expected state");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test("receipt-only and separate modes honor the selected queues and preserve legacy settings", () => {
  const settings = { printerName: "INVOICE", kitchenPrinterName: "KITCHEN", autoKitchenPrint: true,
    paperWidth: 80, kitchenPaperWidth: 58, receiptPrintMode: "raster" as const };
  assert.equal(printerMode(settings), "separate");
  assert.equal(printerMode({ ...settings, autoKitchenPrint: false }), "receipt-only");
  const only = { ...settings, mode: "receipt-only" as const };
  const separate = { ...settings, mode: "separate" as const, autoKitchenPrint: false };
  assert.deepEqual(salePrintKinds(true, only), ["receipt"]);
  assert.deepEqual(salePrintKinds(false, only), []);
  assert.throws(() => printerTarget(only, "kitchen"), /فاتورة العميل فقط/);
  assert.deepEqual(salePrintKinds(true, separate), ["receipt", "kitchen"]);
  assert.deepEqual(salePrintKinds(false, separate), ["kitchen"]);
  assert.equal(printerTarget(separate, "receipt").name, "INVOICE");
  assert.equal(printerTarget(separate, "kitchen").name, "KITCHEN");
  assert.throws(() => printerTarget({ ...separate, kitchenPrinterName: "" }, "kitchen"), /المطبخ/);
  assert.deepEqual(windowsPrintFormat(separate, "receipt"), { paper: 80, mode: "raster" });
  assert.deepEqual(windowsPrintFormat(separate, "kitchen"), { paper: 58, mode: "raster" });
});

test("a shared queue sends each receipt before its kitchen ticket and retries a failed ticket individually", async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-shared-printer-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const settings = { mode: "shared" as const, printerName: "INVOICE", kitchenPrinterName: "KITCHEN",
    interface: "network", networkAddress: "192.0.2.10:9100", paperWidth: 80, kitchenPaperWidth: 58 };
  assert.deepEqual(salePrintKinds(true, settings), ["receipt", "kitchen"]);
  assert.equal(printerTarget(settings, "receipt").name, "INVOICE");
  assert.equal(printerTarget(settings, "kitchen").name, "INVOICE");
  assert.throws(() => printerTarget({ ...settings, printerName: "" }, "kitchen"), /المشتركة/);
  assert.equal(windowsPrintFormat(settings, "kitchen").paper, 80);
  const sent: string[] = [];
  let busy = false;
  let failKitchen = true;
  const queue = salePrintQueue(folder, async job => {
    assert.equal(busy, false);
    busy = true;
    sent.push(job.orderNumber + ":" + job.kind);
    try {
      await new Promise(resolve => setTimeout(resolve, 5));
      if (failKitchen && job.orderNumber === 1 && job.kind === "kitchen") throw new Error("نفد الورق");
    } finally { busy = false; }
  }, () => true, kind => printerTarget(settings, kind).name!);
  const first = { id: "shared-order-first", orderNumber: 1, salePrintKinds: salePrintKinds(true, settings).reverse() };
  const second = { id: "shared-order-second", orderNumber: 2, salePrintKinds: salePrintKinds(true, settings) };
  queue.enqueue(second);
  queue.enqueue(first);
  queue.enqueue(first);
  await waitFor(() => queue.list(true).filter(job => job.state === "submitted").length === 3);
  assert.deepEqual(sent, ["1:receipt", "1:kitchen", "2:receipt", "2:kitchen"]);
  assert.equal(queue.list()[0].state, "failed");
  failKitchen = false;
  queue.retry(first.id, "kitchen", false);
  await waitFor(() => !queue.list().length);
  assert.deepEqual(sent, ["1:receipt", "1:kitchen", "2:receipt", "2:kitchen", "1:kitchen"]);
});

test("durable per-printer state suppresses duplicates and retries only the failed job", async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-print-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const order = { id: "synthetic-order-1", orderNumber: 5, salePrintKinds: ["receipt", "kitchen"] as const };
  const intent = { ...order, salePrintKinds: [...order.salePrintKinds] };
  const sent: string[] = [];
  let failure = true;
  const send = async job => { sent.push(job.kind); if (job.kind === "kitchen" && failure) throw new Error("الطابعة غير متاحة"); };
  const queue = salePrintQueue(folder, send);
  queue.enqueue(intent);
  queue.enqueue(intent);
  assert.deepEqual(sent, []);
  await waitFor(() => queue.list().some(job => job.state === "failed"));
  assert.deepEqual(sent, ["receipt", "kitchen"]);
  const restarted = salePrintQueue(folder, send);
  assert.deepEqual(restarted.list().map(job => [job.kind, job.state]), [["kitchen", "failed"]]);
  restarted.enqueue(intent);
  assert.deepEqual(sent, ["receipt", "kitchen"]);
  failure = false;
  assert.equal(restarted.retry(order.id, "kitchen", false).state, "pending");
  assert.throws(() => restarted.retry(order.id, "receipt", false), /قائمة انتظار/);
  await waitFor(() => !restarted.list().length);
  assert.deepEqual(sent, ["receipt", "kitchen", "kitchen"]);
});

test("interrupted or timed-out spool handoff requires confirmation after restart", async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-print-uncertain-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const id = "synthetic-order-2";
  const queue = salePrintQueue(folder, async () => { throw new PrintHandoffUnknown(); });
  queue.enqueue({ id, orderNumber: 6, salePrintKinds: ["kitchen"] });
  await waitFor(() => queue.list()[0]?.state === "uncertain");
  fs.writeFileSync(path.join(folder, id + ".kitchen.json"), JSON.stringify({ orderId: id, orderNumber: 6, kind: "kitchen", state: "printing" }));
  let calls = 0;
  const restarted = salePrintQueue(folder, async () => { calls++; });
  restarted.enqueue({ id, orderNumber: 6, salePrintKinds: ["kitchen"] });
  assert.equal(restarted.list()[0].state, "uncertain");
  assert.throws(() => restarted.retry(id, "kitchen", false), /قائمة انتظار/);
  assert.equal(calls, 0);
  restarted.retry(id, "kitchen", true);
  restarted.retry(id, "kitchen", true);
  await waitFor(() => !restarted.list().length);
  assert.equal(calls, 1);
});

test("recovery starts a durable outbox in invoice order and a blocked kitchen does not delay receipts", async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-print-fifo-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const kinds = ["receipt", "kitchen"] as const;
  const sent: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const queue = salePrintQueue(folder, async job => {
    sent.push(job.kind + job.orderNumber);
    if (job.kind === "kitchen" && job.orderNumber === 11) await blocked;
  }, undefined, kind => kind === "kitchen" ? "KITCHEN" : "INVOICE");
  for (const orderNumber of [12, 11, 13]) queue.enqueue({ id: "synthetic-sale-" + orderNumber, orderNumber, salePrintKinds: [...kinds] });
  await waitFor(() => sent.includes("receipt13"));
  assert.deepEqual(sent.filter(entry => entry.startsWith("receipt")), ["receipt11", "receipt12", "receipt13"]);
  assert.deepEqual(sent.filter(entry => entry.startsWith("kitchen")), ["kitchen11"]);
  release();
  await waitFor(() => !queue.list().length);
  assert.deepEqual(sent.filter(entry => entry.startsWith("kitchen")), ["kitchen11", "kitchen12", "kitchen13"]);
});


test("receipt uses committed VAT and payments and kitchen ticket contains only operational details", async () => {
  const order = { orderNumber: 187, createdAt: "2026-11-26T10:30:00Z", cashierName: "Synthetic cashier",
    orderType: "dine_in", channelId: "in-store", total: 36.5, taxAmount: 4.76, vatRate: 15,
    notes: "Order note", items: [{ productNameSnapshot: "Meal", unitPrice: 18.25, lineTotal: 36.5, quantity: 2,
      variantSnapshot: { nameAr: "Large" }, modifierSnapshots: [{ nameAr: "Extra cheese", minor: 250 }], notes: "<No salt>" }],
    payments: [{ method: "delivery", amount: 36.5 }] };
  const settings = { businessNameAr: "Synthetic restaurant", currency: "SAR", logoBase64: png };
  const receipt = await customerReceipt(order, settings, "7");
  for (const value of ["36.50", "4.76", "18.25", "تطبيق توصيل", "grayscale", png]) assert.ok(receipt.includes(value), value);
  assert.ok(!(await customerReceipt(order, { ...settings, printLogo: false })).includes(png));
  const kitchen = kitchenTicket(order, "7");
  for (const value of ["#187", "Meal", "2 ×", "Large", "Extra cheese", "&lt;No salt&gt;", "Order note", "الطاولة: 7"]) {
    assert.ok(kitchen.includes(value), value);
  }
  assert.doesNotMatch(kitchen, /36\.50|4\.76|18\.25|250|VAT|SAR|الدفع|الضريبة/);
  assert.doesNotMatch(kitchenTicket({ ...order, orderType: "takeaway" }, "7"), /الطاولة/);
});

test("logo upload resizes large decoded images and uses bounded JPEG compression", async () => {
  assert.ok(isRestaurantLogo(png));
  assert.ok(isRestaurantLogo(jpeg));
  assert.equal(isRestaurantLogo("data:image/png;base64,AAAA"), false);
  const globals = globalThis as any;
  const previous = { document: globals.document, createImageBitmap: globals.createImageBitmap };
  let closed = false;
  const canvas = { width: 0, height: 0, getContext: () => ({ fillRect() {}, drawImage() {} }),
    toDataURL: (mime: string, quality: number) => { assert.equal(mime, "image/jpeg"); assert.equal(quality, 0.86); return jpeg; } };
  globals.createImageBitmap = async () => ({ width: 6000, height: 3000, close: () => { closed = true; } });
  globals.document = { createElement: () => canvas };
  try {
    assert.equal(await resizeRestaurantLogo(new File(["fixture"], "logo.png", { type: "image/png" })), jpeg);
    assert.deepEqual([canvas.width, canvas.height], [384, 192]);
    assert.equal(closed, true);
    await assert.rejects(resizeRestaurantLogo(new File(["fixture"], "logo.svg", { type: "image/svg+xml" })), /PNG أو JPEG/);
  } finally { Object.assign(globals, previous); }
});

test("multiple committed sales continue to route receipts while the kitchen queue is offline", async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-print-offline-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const receipts: number[] = [];
  const kitchen: number[] = [];
  let kitchenOnline = false;
  const queue = salePrintQueue(folder, async job => {
    if (job.kind === "receipt") receipts.push(job.orderNumber);
    else {
      if (!kitchenOnline) throw new Error("قائمة انتظار المطبخ غير متاحة.");
      kitchen.push(job.orderNumber);
    }
  });
  for (const orderNumber of [21, 22, 23]) {
    const order = { id: "synthetic-offline-" + orderNumber, orderNumber, salePrintKinds: ["receipt", "kitchen"] as const };
    queue.enqueue({ ...order, salePrintKinds: [...order.salePrintKinds] });
    queue.enqueue({ ...order, salePrintKinds: [...order.salePrintKinds] });
  }
  assert.deepEqual(receipts, []);
  await waitFor(() => receipts.length === 3 && queue.list().every(job => job.state === "failed"));
  assert.deepEqual(receipts, [21,22,23]);
  assert.deepEqual(queue.list().map(job => job.kind), ["kitchen","kitchen","kitchen"]);
  kitchenOnline = true;
  queue.retry("synthetic-offline-22", "kitchen", false);
  await waitFor(() => kitchen.length === 1 && queue.list().length === 2);
  assert.deepEqual(kitchen, [22]);
  assert.deepEqual(receipts, [21,22,23]);
});
