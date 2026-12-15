import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createServer } from "../server";
import { BACKUPS_DIR, readDB, writeDB } from "../db/db";
import { catalogQuote } from "../utils/catalogPricing";
import { parseMenu } from "../utils/menu";
import { readMenuWorkbook, writeMenuWorkbook } from "../utils/menuWorkbook";
import { issueLifetime, signDocument, verifyLifetime } from "../utils/signedDocuments";
import { createUpdater, hashBuffer, updateBlockSize, verifyPackage } from "../utils/softwareUpdate";
import { createSnapshot, verifySnapshot } from "../utils/maintenance";
import { openVerificationProfile } from "../utils/verification";
import { invoiceAmounts } from "../utils/invoiceTax";
import { PasswordActivationError } from "../utils/passwordActivation";
import { screenAfterShiftClosed, screenAfterShiftLookup } from "../src/shiftNavigation";
import { cashierChannelOrderType } from "../src/cashierChannels";

const sample = JSON.parse(fs.readFileSync(path.resolve("public/cashi-menu-sample.json"), "utf8"));
const clone = () => structuredClone(sample);
const setup = { businessNameAr: "منشأة اختبار", adminName: "Synthetic admin", adminUsername: "test_admin",
  adminPassword: "CashiTest-commercial-test", adminPin: "8173" };
function temporary() { return fs.mkdtempSync(path.join(os.tmpdir(), "cashi-commercial-")); }
async function api(t: any, directory: string, activation?: any, demoId?: string, updates?: Parameters<typeof createServer>[4],
    printing?: Parameters<typeof createServer>[6]) {
  const server = await createServer(path.join(directory, "db.json"), demoId, activation, !!demoId, updates, undefined, printing).start(0);
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const origin = "http://127.0.0.1:" + (server.address() as any).port;
  let token = "";
  const request = async (endpoint: string, status = 200, method = "GET", data?: any) => {
    const response = await fetch(origin + endpoint, { method, headers: { Connection: "close",
      ...(token && { Authorization: "Bearer " + token }), ...(data !== undefined && { "Content-Type": "application/json" }) }, body: data === undefined ? undefined : JSON.stringify(data) });
    assert.equal(response.status, status, endpoint);
    return response;
  };
  return {
    async call(endpoint: string, status = 200, method = "GET", data?: any) {
      return (await request(endpoint, status, method, data)).json().catch(() => null);
    },
    async download(endpoint: string) { return Buffer.from(await (await request(endpoint)).arrayBuffer()); },
    token(value: string) { token = value; },
  };
}

test("shift navigation preserves administrator access and requires a shift for the sales screen", () => {
  for (const role of ["admin", "manager"] as const) {
    assert.equal(screenAfterShiftLookup(role, false, true), "admin");
    assert.equal(screenAfterShiftLookup(role, false, false), "open_shift");
    assert.equal(screenAfterShiftLookup(role, true, true), "sales");
    assert.equal(screenAfterShiftClosed(role), "admin");
  }
  assert.equal(screenAfterShiftLookup("cashier", false, true), "open_shift");
  assert.equal(screenAfterShiftLookup("cashier", true, true), "sales");
  assert.equal(screenAfterShiftClosed("cashier"), "login");
});

test("restaurant logo updates through settings PUT and an invalid or failed replacement leaves the saved logo intact", async t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const client = await api(t, directory);
  await client.call("/api/settings", 200, "POST", setup);
  const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  await client.call("/api/settings", 401, "PUT", { logoBase64: logo });
  client.token((await client.call("/api/auth/pin-login", 200, "POST", { pin: setup.adminPin })).token);
  await client.call("/api/settings", 409, "POST", { logoBase64: logo });
  assert.equal((await client.call("/api/settings", 200, "PUT", { logoBase64: logo, printLogo: true })).settings.logoBase64, logo);
  const invalid = await client.call("/api/settings", 400, "PUT", { logoBase64: "data:image/png;base64,AAAA" });
  assert.match(invalid.error, /PNG أو JPEG/);
  const db = path.join(directory, "db.json");
  const before = fs.readFileSync(db);
  if (process.platform === "win32") {
    fs.chmodSync(db, 0o444);
    try { await client.call("/api/settings", 503, "PUT", { logoBase64: null }); }
    finally { fs.chmodSync(db, 0o666); }
    assert.deepEqual(fs.readFileSync(db), before);
  }
  const restarted = await api(t, directory);
  restarted.token((await restarted.call("/api/auth/pin-login", 200, "POST", { pin: setup.adminPin })).token);
  const persisted = await restarted.call("/api/settings");
  assert.equal(persisted.logoBase64, logo);
  assert.equal(persisted.printLogo, true);
});

test("menu JSON and workbook round-trip bilingual options and exact channel prices", async () => {
  const menu = parseMenu(sample);
  assert.deepEqual(parseMenu(JSON.parse(JSON.stringify(menu))), menu);
  const workbook = await writeMenuWorkbook(menu);
  assert.deepEqual(parseMenu(await readMenuWorkbook(workbook)), menu);
  const item = menu.products[0];
  const selection = { variantId: "large", modifierIds: ["standard-bun","cheese"] };
  const price = (id: string) => catalogQuote(item, menu.salesChannels.find(row => row.id === id), [], selection)?.minor;
  assert.equal(price("in-store"), 2700);
  assert.equal(price("jahez"), 3175);
  assert.equal(price("mrsool"), 3650);
  delete item.variants[1].prices.jahez;
  assert.equal(price("jahez"), undefined);
  assert.equal(catalogQuote(item, menu.salesChannels[0], [], { variantId: "large", modifierIds: ["cheese"] }), null);
  const malformed = clone();
  malformed.products[0].price = 3.14159;
  assert.throws(() => parseMenu(malformed));
  await assert.rejects(readMenuWorkbook(Buffer.from("invalid ZIP")));
});

test("cashier order modes submit the imported channel price and the matching order details", async t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const dispatched: string[] = [];
  const client = await api(t, directory, undefined, undefined, undefined, {
    kinds: receipt => receipt ? ["receipt", "kitchen"] : ["kitchen"],
    committed: sale => { dispatched.push(sale.id); },
  });
  await client.call("/api/settings", 200, "POST", setup);
  client.token((await client.call("/api/auth/pin-login", 200, "POST", { pin: setup.adminPin })).token);
  const menu = { mode: "merge", format: "json", file: Buffer.from(JSON.stringify(sample)).toString("base64") };
  const preview = await client.call("/api/menu-management/preview", 200, "POST", menu);
  await client.call("/api/menu-management/apply", 200, "POST", { ...menu, digest: preview.digest });
  const channels = await client.call("/api/channels");
  const customer = await client.call("/api/customers", 200, "POST", { fullName: "Synthetic recipient", phone: "0500000000" });
  const waiter = await client.call("/api/users", 200, "POST", { fullName: "Synthetic waiter", role: "waiter", pinCode: "3168" });
  const tableId = "test-dine-in-table";
  const db = readDB();
  db.restaurant_tables.push({ id: tableId, label: "Test table", seats: 4, status: "free" });
  await writeDB(db);
  const shift = await client.call("/api/shifts/open", 200, "POST", { openingCash: 0 });
  const scenarios = [
    { id: "in-store", type: "dine_in", total: 27 },
    { id: "takeaway", type: "takeaway", total: 28 },
    { id: "direct-delivery", type: "delivery", total: 30.50 },
    { id: "jahez", type: "delivery", total: 31.75 },
    { id: "mrsool", type: "delivery", total: 36.50 },
  ];
  for (const { id, type, total } of scenarios) {
    const channel = channels.find(row => row.id === id);
    assert.equal(cashierChannelOrderType(channel), type);
    const notes = id === "direct-delivery" ? "Synthetic delivery instructions" : "";
    const diningTable = type === "dine_in" ? tableId : null;
    const diningWaiter = type === "dine_in" ? waiter.id : null;
    const body = { id: randomBytes(16).toString("hex"), shiftId: shift.id, orderType: cashierChannelOrderType(channel), receiptPrintRequested: true,
      channelId: id, customerId: customer.id, tableId: diningTable, waiterId: diningWaiter, notes, subtotal: total, total,
      items: [{ productId: "sample-burger", variantId: "large", modifierIds: ["standard-bun", "cheese"], quantity: 1 }],
      payments: [{ method: id === "jahez" || id === "mrsool" ? "delivery" : "card", amount: total }] };
    const { order } = await client.call("/api/orders/sync", 200, "POST", body);
    assert.equal(order.receiptPrintRequested, true);
    const durable = JSON.parse(fs.readFileSync(path.join(directory, "db.json"), "utf8")).orders.filter(entry => entry.id === order.id);
    assert.equal(durable.length, 1);
    assert.deepEqual(durable[0].salePrintKinds, ["receipt", "kitchen"]);
    const duplicate = await client.call("/api/orders/sync", 200, "POST", body);
    assert.equal(duplicate.duplicated, true);
    assert.deepEqual(duplicate.order.salePrintKinds, durable[0].salePrintKinds);
    assert.equal(dispatched.filter(id => id === order.id).length, 1);
    assert.deepEqual([order.orderType, order.channelId, order.channelNameSnapshot, order.total, order.notes, order.customerId, order.tableId, order.waiterId],
      [type, id, channel.name, total, notes, customer.id, diningTable, diningWaiter]);
  }
});

test("guarded import, server-selected options, immutable invoice and rollback on failure", async t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const client = await api(t, directory);
  await client.call("/api/settings", 200, "POST", setup);
  const session = await client.call("/api/auth/login", 200, "POST", { username: setup.adminUsername, password: setup.adminPassword });
  client.token(session.token);
  assert.equal(await client.call("/api/shifts/active"), null);
  assert.equal((await client.call("/api/settings")).businessNameAr, setup.businessNameAr);
  await client.call("/api/reports/manager-scope?scope=today");
  const inventory = await client.call("/api/inventory/items", 200, "POST", { nameAr: "اختبار", unit: "kg", quantity: 1 });
  assert.ok((await client.call("/api/inventory/items")).some((row: any) => row.id === inventory.id));
  const backup = await client.call("/api/backup/export");
  assert.ok(backup.data.inventory_items.some((row: any) => row.id === inventory.id));
  for (const paymentMethod of ["cash", "card", "external"]) {
    await client.call("/api/expenses", 409, "POST", { category: "Synthetic expense", amount: 1, paymentMethod });
  }
  const file = (input: any) => ({ mode: "merge", format: "json", file: Buffer.from(JSON.stringify(input)).toString("base64") });
  const template = await client.call("/api/menu-management/template/json");
  assert.deepEqual(parseMenu(template), parseMenu(sample));
  const input = file(template);
  const preview = await client.call("/api/menu-management/preview", 200, "POST", input);
  assert.ok(preview.actions.some((row: any) => row.id === "sample-burger" && row.action === "add"));
  await client.call("/api/menu-management/apply", 409, "POST", { ...input, digest: "stale" });
  // A real read-only destination causes write failure after a verified backup.
  const database = path.join(directory, "db.json");
  const before = fs.readFileSync(database);
  if (process.platform === "win32") {
    fs.chmodSync(database, 0o444);
    try { await client.call("/api/menu-management/apply", 503, "POST", { ...input, digest: preview.digest }); }
    finally { fs.chmodSync(database, 0o666); }
    assert.deepEqual(fs.readFileSync(database), before);
    assert.equal(readDB().products.length, 0);
  }
  assert.ok((await client.call("/api/menu-management/apply", 200, "POST", { ...input, digest: preview.digest })).applied > 0);
  assert.equal(await client.call("/api/shifts/active"), null);
  assert.ok(fs.readdirSync(BACKUPS_DIR).some(name => name.startsWith("before_menu_import_")));
  assert.ok((await client.call("/api/menu-management/export/json")).products.some((row: any) => row.id === "sample-burger"));
  const exportedWorkbook = await readMenuWorkbook(await client.download("/api/menu-management/export/xlsx"));
  assert.ok(exportedWorkbook.products.some(row => row.id === "sample-burger"));
  const duplicate = clone();
  duplicate.products.push({ ...duplicate.products[0], id: "duplicate-barcode" });
  const conflict = await client.call("/api/menu-management/preview", 200, "POST", file(duplicate));
  assert.ok(conflict.errors.some((error: string) => error.includes("Duplicate barcode")));
  await client.call("/api/menu-management/preview", 400, "POST", { ...input, file: "%%%%" });
  const shift = await client.call("/api/shifts/open", 200, "POST", { openingCash: 200 });
  const externalExpense = await client.call("/api/expenses", 200, "POST", {
    category: "Synthetic external expense", amount: 1, paymentMethod: "external",
  });
  assert.equal(externalExpense.shiftId, null);
  const makeSale = (price: number) => ({ id: "sale-commercial-" + randomBytes(6).toString("hex"),
    shiftId: shift.id, orderType: "delivery", channelId: "mrsool", subtotal: price, total: price,
    items: [{ productId: "sample-burger", variantId: "large", modifierIds: ["standard-bun", "cheese"], quantity: 1 }],
    payments: [{ method: "card", amount: price }] });
  await client.call("/api/orders/sync", 400, "POST", makeSale(27));
  const result = await client.call("/api/orders/sync", 200, "POST", makeSale(36.5));
  assert.equal(result.order.items[0].variantSnapshot.id, "large");
  assert.equal(result.order.items[0].unitPrice, 36.5);
  const revised = clone();
  revised.products[0].variants[1].prices.mrsool = 40;
  const change = { mode: "merge", format: "xlsx", file: (await writeMenuWorkbook(parseMenu(revised))).toString("base64") };
  const applyRevision = async (status: number) => {
    const revision = await client.call("/api/menu-management/preview", 200, "POST", change);
    assert.equal(revision.errors.length, 0);
    return client.call("/api/menu-management/apply", status, "POST", { ...change, digest: revision.digest });
  };
  assert.match((await applyRevision(409)).errors[0], /Close the shift and resolve held orders/);
  const held = await client.call("/api/orders/hold", 200, "POST", { shiftId: shift.id, cartSnapshot: { items: [{ productId: "sample-burger" }] } });
  await client.call("/api/shifts/" + shift.id + "/close", 409, "POST", { actualCash: 200 });
  const closed = await client.call("/api/shifts/" + shift.id + "/close", 200, "POST", { actualCash: 200, carryOverHeld: true });
  assert.equal(await client.call("/api/shifts/active"), null);
  assert.match((await applyRevision(409)).errors[0], /Close the shift and resolve held orders/);
  const recovery = await client.call("/api/shifts/open", 200, "POST", { openingCash: 0 });
  await client.call("/api/orders/held/" + held.id + "/recover", 200, "POST", { shiftId: recovery.id, reason: "Synthetic held-order resolution" });
  await client.call("/api/orders/held/" + held.id, 200, "DELETE");
  await client.call("/api/shifts/" + recovery.id + "/close", 200, "POST", { actualCash: 0 });
  assert.equal(await client.call("/api/shifts/active"), null);
  const updated = await applyRevision(200);
  assert.ok(updated.applied > 0);
  await client.call("/api/expenses/" + externalExpense.id, 409, "PUT", { amount: 2 });
  await client.call("/api/expenses/" + externalExpense.id, 409, "DELETE");
  assert.deepEqual(await client.call("/api/expenses"), [externalExpense]);
  assert.equal(readDB().products.find((row: any) => row.id === "sample-burger")?.variants[1].prices.mrsool, 40);
  assert.deepEqual(readDB().shifts.find((row: any) => row.id === shift.id)?.zReport, closed.zReport);
  await client.call("/api/orders/" + result.order.id + "/refund", 409, "POST", {
    refundId: "synthetic-no-shift-refund", reason: "Test shift requirement",
  });
  assert.deepEqual(readDB().orders[0], result.order);
  await client.call("/api/users", 200, "POST", { fullName: "Synthetic cashier", role: "cashier", pinCode: "3168" });
  client.token((await client.call("/api/auth/pin-login", 200, "POST", { pin: "3168" })).token);
  await client.call("/api/orders/sync", 400, "POST", { ...makeSale(40), shiftId: "no-open-shift" });
  assert.equal(readDB().orders.length, 1);
  await client.call("/api/menu-management/preview", 403, "POST", input);
  await client.call("/api/diagnostics", 403);
});

test("offline lifetime signatures reject forged, copied and wrong-device activation", async t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const first = "CS1-" + "A".repeat(40);
  const other = "CS1-" + "B".repeat(40);
  const code = issueLifetime(first, "Synthetic restaurant", privateKey);
  assert.equal(code, issueLifetime(first, "Renamed synthetic restaurant", privateKey));
  assert.ok(verifyLifetime(code, first, publicKey).serial);
  assert.throws(() => verifyLifetime(code, other, publicKey));
  assert.throws(() => verifyLifetime(code + "A", first, publicKey));
  assert.throws(() => verifyLifetime(code, first, generateKeyPairSync("ed25519").publicKey));
  let active = false;
  const client = await api(t, directory, {
    status: () => ({ active, configured: true, mode: active ? "lifetime" : "unactivated" }),
    activate: async (input: unknown) => {
      try { verifyLifetime(input as string, first, publicKey); }
      catch { throw new PasswordActivationError("invalid"); }
      active = true;
    },
  });
  await client.call("/api/settings", 423, "POST", setup);
  await client.call("/api/activation", 400, "POST", { password: issueLifetime(other, "Synthetic device 2", privateKey) });
  await client.call("/api/activation", 200, "POST", { password: code });
  await client.call("/api/settings", 200, "POST", setup);
  active = false;
  client.token((await client.call("/api/auth/login", 200, "POST", { username: setup.adminUsername, password: setup.adminPassword })).token);
  await client.call("/api/shifts/open", 423, "POST", { openingCash: 0 });
  await client.call("/api/backup/export");
});

test("signed manifest, interrupted download, range verification and safe full fallback", async t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const bytes = Buffer.concat([Buffer.alloc(updateBlockSize, 42), Buffer.alloc(320, 91)]);
  const manifest = { schema: 1, product: "com.cashi.pos", platform: "win32-x64", file: "Cashi-Setup-1.2.0.exe", version: "1.2.0",
    notes: "Synthetic update", size: bytes.length, sha256: hashBuffer(bytes),
    blocks: [hashBuffer(bytes.subarray(0, updateBlockSize)), hashBuffer(bytes.subarray(updateBlockSize))] };
  let token = signDocument("update", manifest, privateKey) + "A";
  let stopEarly = true;
  let wrongDigest = false;
  let unapprovedRedirect = true;
  let ranges = 0;
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = (async (address: URL, init?: RequestInit) => {
    assert.equal(address.protocol, "https:");
    if (address.hostname === "github.com") {
      assert.match(address.pathname, /^\/conifero2010-glitch\/Cashi-Updates\/releases\/(?:latest\/download\/cashi-update\.signed|download\/v1\.2\.0\/Cashi-Setup-1\.2\.0\.exe)$/);
      return Response.redirect("https://" + (unapprovedRedirect ? "unapproved.invalid" : "release-assets.githubusercontent.com") +
        "/" + address.pathname.split("/").at(-1), 302);
    }
    assert.equal(address.hostname, "release-assets.githubusercontent.com");
    if (address.pathname.endsWith(".signed")) return new Response(token);
    if ((init?.headers as any)?.Range) { ranges++; return new Response("Range denied", { status: 416 }); }
    return new Response(stopEarly ? bytes.subarray(0, 15) : wrongDigest ? Buffer.alloc(bytes.length, 3) : bytes);
  }) as typeof fetch;
  const updater = createUpdater(directory, "https://github.com/conifero2010-glitch/Cashi-Updates/releases/latest/download/cashi-update.signed",
    publicKey.export({ format: "pem", type: "spki" }).toString(), "1.1.0");
  await assert.rejects(updater.check(), /Unapproved update redirect/);
  unapprovedRedirect = false;
  await assert.rejects(updater.check(), /signed document|Signature verification/);
  token = signDocument("update", manifest, privateKey);
  await updater.check();
  await assert.rejects(updater.download());
  assert.deepEqual(fs.readdirSync(directory), []);
  stopEarly = false;
  wrongDigest = true;
  await assert.rejects(updater.download(), /digest mismatch/);
  assert.deepEqual(fs.readdirSync(directory), []);
  wrongDigest = false;
  fs.writeFileSync(path.join(directory, "Cashi-Setup-1.1.0.exe"), bytes.subarray(0, updateBlockSize));
  await updater.download();
  assert.equal(ranges, 1);
  assert.deepEqual(fs.readFileSync(updater.prepare().file), bytes);
  fs.appendFileSync(updater.prepare().file, "corrupt");
  assert.throws(() => verifyPackage(path.join(directory, manifest.file), manifest));
  assert.throws(() => updater.prepare());
});

test("backup verification, safe restore and isolated demo reset", async t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const client = await api(t, directory);
  await client.call("/api/settings", 200, "POST", setup);
  client.token((await client.call("/api/auth/login", 200, "POST", { username: setup.adminUsername, password: setup.adminPassword })).token);
  const backup = createSnapshot(readDB(), "manual");
  const snapshot = path.join(directory, "backups", backup.id);
  assert.equal(verifySnapshot(snapshot).sha256, backup.sha256);
  const contents = fs.readFileSync(snapshot, "utf8");
  await client.call("/api/backup/restore", 400, "POST", { confirm: "RESTORE_DATABASE", backupContent: contents.replace(backup.sha256, "0".repeat(64)) });
  await client.call("/api/backup/restore", 200, "POST", { confirm: "RESTORE_DATABASE", backupContent: contents });
  const prodBytes = fs.readFileSync(path.join(directory, "db.json"));
  const demoId = randomBytes(16).toString("hex");
  const demoDir = openVerificationProfile(demoId);
  t.after(() => fs.rmSync(demoDir, { recursive: true, force: true }));
  const demo = await api(t, directory, undefined, demoId);
  assert.deepEqual(await demo.call("/api/verification"), { isolated: true, demo: true });
  demo.token((await demo.call("/api/auth/pin-login", 200, "POST", { pin: "6482" })).token);
  assert.equal((await demo.call("/api/orders")).length, 1);
  const updateStatus = await demo.call("/api/software-updates");
  assert.equal(updateStatus.current, "1.2.0");
  assert.equal(updateStatus.configured, false);
  assert.equal(updateStatus.isolated, true);
  assert.equal(updateStatus.canManage, false);
  assert.equal((await demo.call("/api/reports/manager-scope?scope=shift")).orderCount, 0);
  assert.equal((await demo.call("/api/reports/manager-scope?scope=today")).orderCount, 1);
  await demo.call("/api/settings/test-cloud-sync", 403, "POST", { url: "https://example.invalid" });
  await demo.call("/api/backup/restore", 403, "POST", { confirm: "RESTORE_DATABASE", backupContent: contents });
  await demo.call("/api/demo/reset", 200, "POST", { confirm: "RESET_DEMO" });
  assert.deepEqual(fs.readFileSync(path.join(directory, "db.json")), prodBytes);
});

test("existing local records survive the app-level restart and mixed-rate tax stays allocated", async t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const dbPath = path.join(directory, "db.json");
  const first = await createServer(dbPath).start(0);
  try {
    const db = readDB();
    db.customers.push({ id: "legacy-customer", name: "Synthetic existing customer", creditBalance: 36, phone: "" });
    db.orders.push({ id: "legacy-sale", status: "completed", total: 36, taxAmount: 4.70,
      payments: [{ method: "cash", amount: 36 }], items: [] });
    await writeDB(db);
  } finally { await new Promise<void>(resolve => first.close(() => resolve())); }
  const saved = fs.readFileSync(dbPath);
  const second = await createServer(dbPath).start(0);
  t.after(() => new Promise<void>(resolve => second.close(() => resolve())));
  assert.deepEqual(fs.readFileSync(dbPath), saved);
  assert.equal(readDB().customers.find((row: any) => row.id === "legacy-customer").creditBalance, 36);
  assert.equal(readDB().orders[0].taxAmount, 4.70);
  assert.deepEqual(invoiceAmounts(2200, [1200, 1000], [0, 15]), { netLines: [1200, 1000], taxLines: [0, 130], tax: 130 });
});

test("software installation requires an administrator, a closed shift and an empty queue", async t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let launches = 0;
  let pending = true;
  let launchFails = true;
  // The installer callback is instrumented. It records invocations without launching an EXE.
  const updater = { prepare: () => ({ file: "synthetic-verified-installer", manifest: { version: "1.2.0" } }), record: () => {} } as any;
  const client = await api(t, directory, undefined, undefined, {
    updater, pending: async () => pending, hardware: async () => false, install: async () => {
      launches++;
      if (launchFails) throw new Error("Synthetic Windows installer launch failure");
    },
  });
  await client.call("/api/settings", 200, "POST", setup);
  await client.call("/api/software-updates/install", 401, "POST");
  client.token((await client.call("/api/auth/login", 200, "POST", { username: setup.adminUsername, password: setup.adminPassword })).token);
  const shift = await client.call("/api/shifts/open", 200, "POST", { openingCash: 200 });
  await client.call("/api/software-updates/install", 409, "POST");
  assert.equal(launches, 0);
  await client.call("/api/shifts/" + shift.id + "/close", 200, "POST", { actualCash: 200 });
  await client.call("/api/software-updates/install", 409, "POST");
  assert.equal(launches, 0);
  pending = false;
  const failure = await client.call("/api/software-updates/install", 409, "POST");
  assert.equal(failure.error, "تعذّر فتح مثبّت التحديث في ويندوز. تحقق من نافذة أمان ويندوز وصلاحيات التثبيت.");
  assert.equal(launches, 1);
  const backup = fs.readdirSync(path.join(directory, "backups")).find(name => name.startsWith("cashi-before-update-"));
  assert.ok(backup);
  assert.equal(verifySnapshot(path.join(directory, "backups", backup)).db.shifts[0].status, "closed");
  launchFails = false;
  await client.call("/api/software-updates/install", 200, "POST");
  assert.equal(launches, 2);
});

