import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createServer } from "../server";
import { readDB, writeDB } from "../db/db";
import { verifySnapshot } from "../utils/maintenance";

const sample = JSON.parse(fs.readFileSync(path.resolve("public/cashi-menu-sample.json"), "utf8"));
const setup = { businessNameAr: "منشأة اختبار", adminName: "Synthetic admin", adminUsername: "test_admin",
  adminPassword: "CashiTest-commercial-test", adminPin: "8173" };
function temporary() { return fs.mkdtempSync(path.join(os.tmpdir(), "cashi-commercial-")); }
async function api(t: any, directory: string, activation?: any, demoId?: string, updates?: Parameters<typeof createServer>[4],
    printing?: Parameters<typeof createServer>[6], operations?: Parameters<typeof createServer>[7]) {
  const server = await createServer(path.join(directory, "db.json"), demoId, activation, !!demoId, updates, undefined, printing, operations).start(0);
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const origin = "http://127.0.0.1:" + (server.address() as any).port;
  let token = "";
  const request = async (endpoint: string, status = 200, method = "GET", data?: any) => {
    const response = await fetch(origin + endpoint, { method, headers: { Connection: "close",
      ...(token && { Authorization: "Bearer " + token }), ...(data !== undefined && { "Content-Type": "application/json" }) }, body: data === undefined ? undefined : JSON.stringify(data) });
    assert.equal(response.status, status, response.status === status ? endpoint : endpoint + " " + await response.clone().text());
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

test("owner explicitly previews and atomically archives test operations while preserving commercial setup and stock", async t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const { beginTestingPhrase, startLivePhrase } = await import("../utils/liveOperations");
  let pending = false;
  let printerBusy = false;
  let forgotten = new Set<string>();
  const client = await api(t, directory, undefined, undefined, undefined, {
    kinds: receipt => receipt ? ["receipt", "kitchen"] : ["kitchen"],
    committed: () => {},
  }, {
    pending: async () => pending,
    pausePrints: () => printerBusy ? undefined : () => {},
    prints: ids => [...ids].map(orderId => ({ orderId, orderNumber: 1, kind: "kitchen", state: "failed" })),
    forgetPrints: ids => { forgotten = ids; },
  });
  const route = "/api/maintenance/live-operations";
  const action = (kind, token, password = setup.adminPassword, phrase = kind === "begin" ? beginTestingPhrase : startLivePhrase, status = 200) =>
    client.call(route + "/" + kind, status, "POST", { token, password, phrase });
  await client.call("/api/settings", 200, "POST", setup);
  await client.call(route, 401);
  const owner = await client.call("/api/auth/pin-login", 200, "POST", { pin: setup.adminPin });
  client.token(owner.token);
  await client.call("/api/users", 200, "POST", { fullName: "Other admin", role: "admin", pinCode: "1182", password: "Synthetic other admin" });
  client.token((await client.call("/api/auth/pin-login", 200, "POST", { pin: "1182" })).token);
  await client.call(route, 403);
  await client.call("/api/users/" + owner.user.id, 403, "PUT", { password: "Synthetic replacement" });
  client.token(owner.token);

  const db = readDB();
  db.inventory_items.push({ id: "raw-test", nameAr: "Opening stock", quantity: 20 });
  db.inventory_transactions.push({ id: "opening", inventoryItemId: "raw-test", reason: "Opening stock", changeQty: 20 });
  db.suppliers.push({ id: "supplier-1", name: "Supplier retained" });
  db.purchase_orders.push({ id: "purchase-original", status: "received" });
  await writeDB(db);
  let plan = await client.call(route);
  assert.equal(plan.phase, "available");
  await action("begin", plan.token, "incorrect", beginTestingPhrase, 401);
  await action("begin", plan.token, setup.adminPassword, "wrong phrase", 400);
  await action("begin", plan.token);
  assert.equal((await client.call("/api/operations-mode")).testing, true);

  const menu = { mode: "merge", format: "json", file: Buffer.from(JSON.stringify(sample)).toString("base64") };
  const preview = await client.call("/api/menu-management/preview", 200, "POST", menu);
  await client.call("/api/menu-management/apply", 200, "POST", { ...menu, digest: preview.digest });
  const customer = await client.call("/api/customers", 200, "POST", { fullName: "Customer retained", phone: "0500123456" });
  const master = readDB();
  master.recipes.push({ id: "recipe", productId: "sample-burger", ingredients: [{ inventoryItemId: "raw-test", amount: 2 }] });
  await writeDB(master);
  const shift = await client.call("/api/shifts/open", 200, "POST", { openingCash: 20 });
  plan = await client.call(route);
  assert.ok(plan.errors.some(error => /الورديات/.test(error)));
  await action("finish", plan.token, setup.adminPassword, startLivePhrase, 409);

  const body = { id: randomBytes(16).toString("hex"), shiftId: shift.id, orderType: "dine_in",
    receiptPrintRequested: true, channelId: "in-store", customerId: customer.id, subtotal: 54, total: 54,
    items: [{ productId: "sample-burger", variantId: "large", modifierIds: ["standard-bun", "cheese"], quantity: 2 }],
    payments: [{ method: "cash", amount: 54, tendered: 54 }] };
  const { order } = await client.call("/api/orders/sync", 200, "POST", body);
  assert.ok(order._testingSession);
  assert.deepEqual(order.salePrintKinds, ["receipt", "kitchen"]);
  await client.call("/api/orders/" + order.id + "/refund", 200, "POST", { refundId: randomBytes(16).toString("hex"),
    reason: "Synthetic partial refund", items: [{ itemId: order.items[0].id, quantity: 1 }] });
  await client.call("/api/expenses", 200, "POST", { category: "Other", amount: 3, paymentMethod: "external" });
  await client.call("/api/shifts/" + shift.id + "/close", 200, "POST", { actualCash: 47 });
  const bought = readDB();
  bought.inventory_items[0].quantity += 5;
  bought.inventory_transactions.push({ id: "received-during-testing", type: "purchase", itemId: "raw-test", quantityChange: 5 });
  bought.purchase_orders.push({ id: "purchase-retained", status: "received" });
  await writeDB(bought);
  assert.equal(readDB().inventory_items[0].quantity, 23);
  plan = await client.call(route);
  assert.equal(plan.phase, "testing");
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.groups.find(group => group.key === "orders").rows[0].id, order.id);
  assert.equal(plan.groups.find(group => group.key === "refunds").rows.length, 1);
  assert.equal(plan.prints[0].state, "failed");
  assert.deepEqual(plan.stock.map(item => [item.before, item.after]), [[23, 25]]);

  const invalidBackup = path.join(directory, "invalid-backup");
  fs.writeFileSync(invalidBackup, "synthetic non-directory");
  const broken = readDB();
  broken.settings.backupLocation = invalidBackup;
  await writeDB(broken);
  assert.match((await action("finish", plan.token, setup.adminPassword, startLivePhrase, 409)).error, /تغيّرت/);
  plan = await client.call(route);
  pending = true;
  assert.match((await action("finish", plan.token, setup.adminPassword, startLivePhrase, 409)).error, /المعلّقة/);
  pending = false;
  printerBusy = true;
  await action("finish", plan.token, setup.adminPassword, startLivePhrase, 409);
  printerBusy = false;
  assert.match((await action("finish", plan.token, setup.adminPassword, startLivePhrase, 409)).error, /الاحتياطية/);
  assert.equal(readDB().orders[0].id, order.id);
  assert.equal(readDB().inventory_items[0].quantity, 23);
  assert.equal(forgotten.size, 0);
  const corrected = readDB();
  delete corrected.settings.backupLocation;
  await writeDB(corrected);
  plan = await client.call(route);

  const result = await action("finish", plan.token);
  assert.equal(result.phase, "live");
  const backup = verifySnapshot(path.join(directory, "backups", result.backup));
  assert.equal(backup.db.orders[0].id, order.id);
  assert.equal(backup.db.testingPrintEvidence[0].orderId, order.id);
  assert.deepEqual(forgotten, new Set([order.id]));
  const live = readDB();
  for (const key of ["orders", "refunds", "shifts", "expenses"]) assert.deepEqual(live[key], []);
  assert.equal(live.inventory_items[0].quantity, 25);
  assert.equal(live.inventory_transactions.length, 2);
  assert.equal(live.purchase_orders.length, 2);
  assert.equal(live.suppliers[0].id, "supplier-1");
  assert.equal(live.customers.find(row => row.id === customer.id).visitsCount, 0);
  assert.equal(live.customers.find(row => row.id === customer.id).name, "Customer retained");
  assert.deepEqual(live.settings, corrected.settings);
  assert.deepEqual(live.products, corrected.products);
  assert.deepEqual(live.salesChannels, corrected.salesChannels);
  assert.equal(live.testingArchive.records.orders[0].id, order.id);
  assert.ok(live.audit_logs.some(entry => entry.action === "operations.live.begin"));
  assert.ok(live.audit_logs.some(entry => entry.action === "إصدار فاتورة"));
  assert.equal((await client.call("/api/operations-mode")).testing, false);
  await action("finish", plan.token, setup.adminPassword, startLivePhrase, 409);
  await client.call("/api/backup/restore", 409, "POST", { confirm: "RESTORE_DATABASE", backupContent: JSON.stringify(backup.db) });
  const liveShift = await client.call("/api/shifts/open", 200, "POST", { openingCash: 0 });
  assert.equal(liveShift.openingCash, 0);
});

test("legacy or fiscal records and untraceable inventory prevent any automatic transition", async () => {
  const { livePlan, openTesting, tagTestCommit } = await import("../utils/liveOperations");
  const legacy = { orders: [{ id: "genuine-invoice", orderNumber: 1, total: 99 }], inventory_transactions: [] };
  assert.equal(livePlan(legacy).phase, "review");
  assert.deepEqual(livePlan(legacy).groups.find(group => group.key === "orders")?.rows, []);
  const old = { orders: [] as any[], inventory_items: [{ id: "on-hand", quantity: 10 }], products: [], inventory_transactions: [] as any[] };
  openTesting(old, "dedicated-synthetic-test", "2026-01-01T12:00:00Z");
  const tested = structuredClone(old);
  tested.orders.push({ id: "test-operation", fiscalReceiptId: "tax-existing" });
  tested.inventory_items[0].quantity = 4; // The log proves only one unit was consumed.
  tested.inventory_transactions.push({ id: "event", reason: "sale", inventoryItemId: "on-hand", orderId: "test-operation", changeQty: -1 });
  tagTestCommit(old, tested);
  const plan = livePlan(tested);
  assert.ok(plan.errors.some(error => /مخزني/.test(error)));
  assert.ok(plan.errors.some(error => /ضريبي/.test(error)));
  assert.deepEqual(plan.stock, []);
});
