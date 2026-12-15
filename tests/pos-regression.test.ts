import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { createServer } from "../server";
import { readDB, setDBPath, writeDB, DatabaseConflict } from "../db/db";
import { businessDate } from "../utils/businessDate";
import { channelPrice, resolveChannel } from "../utils/salesChannel";
import { allocateMinorUnits } from "../utils/allocation";
import { money } from "../utils/financials";
import { historicalExceptions } from "../utils/historicalExceptions";
import { listenerHosts } from "../utils/listener";

test("money, rounding, time zone, and channel rules", () => {
  for (const invalid of [null, "", " ", -1, NaN, Infinity, 0.001, true, [], "1e2"]) assert.equal(money(invalid), null);
  assert.equal(money(0.1 + 0.2), 30);
  assert.deepEqual(allocateMinorUnits(100, [1, 1, 1]), [34, 33, 33]);
  assert.equal(businessDate("2026-11-25T20:59:59Z"), "2026-11-25");
  assert.equal(businessDate("2026-11-25T21:00:00Z"), "2026-11-26");
  assert.equal(businessDate("2026-11-25T21:00:00Z", "UTC"), "2026-11-25");
  const product = { id: "p1", price: 100, deliveryPrice: 140 };
  const channels = ["in-store", "takeaway", "hungerstation", "jahez", "toyou", "ninja", "keeta"].map(id => ({ id, isActive: true, defaultMarkupPercent: 0 }));
  assert.equal(channelPrice(product, resolveChannel(channels, "dine_in"), []), 100);
  assert.equal(channelPrice(product, resolveChannel(channels, "takeaway"), []), 100);
  assert.equal(channelPrice(product, resolveChannel(channels, "delivery"), []), 100);
  for (const channel of channels.slice(2)) assert.equal(channelPrice(product, resolveChannel(channels, "takeaway", channel.id), []), 140);
  assert.equal(channelPrice(product, channels[2], [{ itemId: "p1", channelId: "hungerstation", price: 130 }]), 130);
  assert.equal(resolveChannel(channels, "takeaway", "unknown"), undefined);
});

test("isolated API acceptance: two business days, restart, delayed sales, and cash reconciliation", async t => {
  assert.ok(!process.env.MONGODB_URI, "Run regressions without MONGODB_URI");
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-25T20:45:00Z") });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-regression-"));
  const dbFile = path.join(temp, "test.db.json");
  let server: Server | undefined;
  let base: string;
  let token = "";
  t.after(async () => {
    if (server?.listening) await stop();
    fs.rmSync(temp, { recursive: true, force: true });
  });
  async function start() {
    server = await createServer(dbFile).start(0);
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    base = "http://127.0.0.1:" + address.port;
  }
  async function stop() {
    await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
  }
  async function call(endpoint: string, status = 200, body?: unknown, method?: string, auth = token) {
    const response = await fetch(base + endpoint, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: { ...(auth ? { Authorization: "Bearer " + auth } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await response.text();
    if (status) assert.equal(response.status, status, endpoint + " response: " + raw);
    try { return { status: response.status, data: JSON.parse(raw) }; }
    catch { return { status: response.status, data: raw }; }
  }
  function sale(shiftId: string, quantity: number, method = "cash", extra: any = {}) {
    const total = quantity * 100;
    return { id: randomUUID(), shiftId, orderType: "takeaway", subtotal: total, total,
      items: [{ productId: "test-product", quantity, unitPrice: 100 }],
      payments: [{ method, amount: total, tendered: method === "cash" ? total : 0 }], ...extra };
  }
  await start();
  assert.equal((await call("/api/settings", 200, undefined, undefined, "")).data, null);
  await call("/api/settings", 400, { businessNameAr: "Test" });
  await call("/api/settings", 200, { businessNameAr: "Test", adminName: "Test Owner", adminUsername: "test-owner", adminPassword: "test-only-passphrase", adminPin: "5938" });
  const login = (await call("/api/auth/login", 200, { username: "test-owner", password: "test-only-passphrase" })).data;
  token = login.token;
  assert.equal(login.user.passwordHash, undefined);
  const db = readDB();
  db.products.push({ id: "test-product", nameAr: "Test plate", price: 100, deliveryPrice: 140, isActive: true, trackInventory: true, quantity: 500 });
  await writeDB(db);
  await call("/api/shifts/open", 400, { openingCash: -20 });
  const first = await Promise.all([
    call("/api/shifts/open", 0, { openingCash: 200, cashierId: "forged" }),
    call("/api/shifts/open", 0, { openingCash: 200 }),
  ]);
  assert.deepEqual(first.map(result => result.status).sort(), [200, 409]);
  const a = first.find(result => result.status === 200)!.data;
  assert.equal(a.cashierId, login.user.id);
  assert.equal(a.businessDate, "2026-11-25");
  const cash = sale(a.id, 30);
  const card = sale(a.id, 20, "card");
  const invalid = sale(a.id, 1, "cash", { payments: [{ method: "cash", amount: -100, tendered: 100 }] });
  await call("/api/orders/sync", 400, invalid);
  const duplicates = await Promise.all([call("/api/orders/sync", 200, cash), call("/api/orders/sync", 200, cash)]);
  assert.equal(duplicates.filter(result => result.data.duplicated).length, 1);
  assert.deepEqual(duplicates[0].data.order, duplicates[1].data.order);
  assert.equal(duplicates[0].data.order.taxAmount, 391.3);
  t.mock.timers.setTime(Date.parse("2026-11-25T21:05:00Z"));
  await call("/api/orders/sync", 200, card);
  assert.equal((await call("/api/reports/daily?date=2026-11-25")).data.totalSales, 5000);
  assert.equal((await call("/api/reports/daily?date=2026-11-26")).data.totalSales, 0);
  const aReport = (await call("/api/shifts/" + a.id + "/report")).data;
  assert.equal(aReport.totalSales, 5000);
  assert.equal(aReport.expectedCash, 3200);
  await call("/api/shifts/" + a.id + "/close", 400, { expectedCash: 1 });
  const closures = await Promise.all([
    call("/api/shifts/" + a.id + "/close", 0, { actualCash: 3200, expectedCash: 1, cashDifference: 123 }),
    call("/api/shifts/" + a.id + "/close", 0, { actualCash: 3200 }),
  ]);
  assert.deepEqual(closures.map(result => result.status).sort(), [200, 409]);
  const aClosed = closures.find(result => result.status === 200)!.data;
  assert.equal(aClosed.expectedCash, 3200);
  assert.equal(aClosed.cashDifference, 0);
  assert.equal(aClosed.zReport.summary.totalSales, 5000);
  await stop();
  t.mock.timers.setTime(Date.parse("2026-11-26T08:00:00Z"));
  await start();
  assert.equal((await call("/api/shifts/active")).data, null);
  const b = (await call("/api/shifts/open", 200, { openingCash: 150 })).data;
  assert.notEqual(b.id, a.id);
  const bReport = (await call("/api/shifts/" + b.id + "/report")).data;
  for (const field of ["totalSales", "cashSales", "cardSales", "deliverySales", "creditSales", "cashDifference", "orderCount", "totalRefunded"]) assert.equal(bReport[field], 0, field);
  assert.equal(bReport.expectedCash, 150);
  assert.equal((await call("/api/manager/summary")).data.totalSales, 0);
  assert.equal((await call("/api/manager/live")).data.today.orderCount, 0);
  assert.deepEqual((await call("/api/reports/end-of-day?shiftId=" + a.id)).data, aClosed.zReport);
  await call("/api/orders/sync", 200, card);
  const delayed = sale(a.id, 1, "cash", { ignoreShiftValidation: true });
  assert.equal((await call("/api/orders/sync", 409, delayed)).data.reconciliationId, delayed.id);
  await call("/api/orders/sync", 409, delayed);
  await call("/api/orders/sync", 409, { ...delayed, shiftId: b.id });
  const outstanding = (await call("/api/orders/reconciliation")).data;
  assert.equal(outstanding.length, 1);
  assert.equal(outstanding[0].shiftId, a.id);
  assert.equal(outstanding[0].status, "pending");
  await call("/api/orders/reconciliation/" + delayed.id + "/resolve", 400, { disposition: "rejected", reason: " " });
  await call("/api/orders/reconciliation/" + delayed.id + "/resolve", 400, { disposition: "recorded-externally", reason: "Manual posting" });
  await call("/api/orders/reconciliation/" + delayed.id + "/resolve", 200, { disposition: "rejected", reason: "Duplicate external ticket" });
  await call("/api/cloud-sync/orders", 409, { orders: [{ ...duplicates[0].data.order, total: 1 }] });
  await call("/api/settings/reset-sales", 410, {});

  const manager = (await call("/api/users", 200, { fullName: "Cashier", username: "test-cashier", role: "cashier", pinCode: "4312" })).data;
  const cashierToken = (await call("/api/auth/pin-login", 200, { pin: "4312" }, undefined, "")).data.token;
  await call("/api/reports/historical-exceptions", 403, undefined, undefined, cashierToken);
  await call("/api/orders/historical-exceptions/unknown/review", 403, {reason:"review",reference:"test"}, undefined, cashierToken);
  await call("/api/orders/reconciliation", 403, undefined, undefined, cashierToken);
  await call("/api/orders/reconciliation/" + delayed.id + "/resolve", 403, { disposition: "rejected", reason: "Review" }, undefined, cashierToken);
  await call("/api/orders/sync", 403, sale(b.id, 1), undefined, cashierToken);
  await call("/api/shifts/" + b.id + "/close", 403, { actualCash: 150 }, undefined, cashierToken);
  assert.equal(manager.pinHash, undefined);
  await call("/api/users", 200, { fullName: "Kitchen", role: "waiter", pinCode: "5796" });
  const waiterToken = (await call("/api/auth/pin-login", 200, { pin: "5796" }, undefined, "")).data.token;
  await call("/api/customers", 403, undefined, undefined, waiterToken);
  await call("/api/kitchen/orders", 200, undefined, undefined, waiterToken);

  await call("/api/orders/sync", 400, sale(b.id, 1, "card", { orderType: "takeaway", channelId: "unknown" }));
  await call("/api/orders/sync", 400, sale(b.id, 1, "cash", { items: [{ productId: "test-product", quantity: 0 }] }));
  await call("/api/orders/sync", 400, sale(b.id, 1, "cash", { payments: [{ method: "cash", amount: 99, tendered: 100 }] }));
  await call("/api/orders/sync", 400, sale(b.id, 1, "credit"));
  const customer = (await call("/api/customers", 200, { name: "Test Customer", phone: "0550500500" })).data;
  await call("/api/orders/sync", 200, sale(b.id, 1, "credit", { customerId: customer.id }));
  const repayment = { paymentId: randomUUID(), amount: 25, method: "cash" };
  await call("/api/customers/" + customer.id + "/payment", 200, repayment);
  await call("/api/customers/" + customer.id + "/payment", 200, repayment);

  const held = (await call("/api/orders/hold", 200, { shiftId: b.id, cartSnapshot: { items: [{ productId: "test-product" }] } })).data;
  await call("/api/shifts/" + b.id + "/close", 409, { actualCash: 150 });
  const split = sale(b.id, 2, "cash", { heldOrderId: held.id, total: 180, discountAmount: 20, discountReason: "Test discount",
    payments: [{ method: "cash", amount: 60, tendered: 70 }, { method: "card", amount: 120 }] });
  const splitPaid = (await call("/api/orders/sync", 200, split)).data.order;
  assert.equal(splitPaid.payments[0].changeDue, 10);
  assert.equal((await call("/api/orders/held")).data.length, 0);
  await call("/api/orders/sync", 409, { ...split, id: randomUUID() });
  const partial = { refundId: randomUUID(), reason: "Test partial", items: [{ itemId: splitPaid.items[0].id, quantity: 1 }] };
  const refund = (await call("/api/orders/" + split.id + "/refund", 200, partial)).data.refund;
  assert.equal(refund.amount, 90);
  assert.deepEqual(refund.payments, [{ method: "cash", amount: 30 }, { method: "card", amount: 60 }]);
  assert.equal((await call("/api/orders/" + split.id + "/refund", 200, partial)).data.duplicate, true);
  await call("/api/orders/" + split.id + "/refund", 400, { ...partial, refundId: randomUUID(), items: [{ itemId: splitPaid.items[0].id, quantity: 2 }] });
  const historical = (await call("/api/orders/" + cash.id + "/refund", 200, { refundId: randomUUID(), reason: "Test late refund", items: [{ itemId: duplicates[0].data.order.items[0].id, quantity: 1 }] })).data.refund;
  assert.equal(historical.shiftId, b.id);
  assert.deepEqual((await call("/api/reports/end-of-day?shiftId=" + a.id)).data, aClosed.zReport);

  const appSale = sale(b.id, 1, "delivery", { subtotal: 140, total: 140, channelId: "jahez", payments: [{ method: "delivery", amount: 140 }] });
  await call("/api/orders/sync", 200, appSale);
  const override = sale(b.id, 1, "card", { subtotal: 95, total: 95, payments: [{ method: "card", amount: 95 }] });
  override.items[0] = { ...override.items[0], unitPrice: 95, isOverridden: true, approverUserId: login.user.id };
  await call("/api/orders/sync", 403, override);
  const approval = (await call("/api/orders/override-price", 200, { itemId: "test-product", orderId: override.id, shiftId: b.id,
    channelId: "takeaway", orderType: "takeaway", quantity: 1, newPrice: 95, originalPrice: 999, reason: "Test approval" })).data.entry;
  assert.equal(approval.originalPrice, 100);
  override.items[0].approvalId = approval.id;
  await call("/api/orders/sync", 200, override);
  await call("/api/orders/sync", 403, { ...override, id: randomUUID() });
  assert.equal(readDB().products[0].quantity, 447);

  await call("/api/shifts/" + b.id + "/cash-movements", 200, { id: randomUUID(), type: "deposit", amount: 50, reason: "Test deposit" });
  await call("/api/shifts/" + b.id + "/cash-movements", 200, { id: randomUUID(), type: "withdrawal", amount: 10, reason: "Test pickup" });
  await call("/api/expenses", 200, { category: "Test", amount: 15, paymentMethod: "cash" });
  assert.equal((await call("/api/shifts/" + b.id + "/report")).data.expectedCash, 130);
  await call("/api/shifts/" + b.id + "/close", 400, { actualCash: 131 });
  const bFinal = (await call("/api/shifts/" + b.id + "/close", 200, { actualCash: 130 })).data;
  assert.equal(bFinal.zReport.categories.reduce((sum: number, category: any) => sum + category.sales, 0), bFinal.reconciliation.totalSales);
  assert.equal(bFinal.zReport.cashiers.reduce((sum: number, cashier: any) => sum + cashier.sales, 0), bFinal.reconciliation.totalSales);
  const c = (await call("/api/shifts/open", 200, { openingCash: 0 })).data;
  assert.equal((await call("/api/manager/summary")).data.orderCount, 0);
  assert.equal((await call("/api/shifts/" + c.id + "/report")).data.expectedCash, 0);

  const onDisk = dbFile + ".saved";
  fs.renameSync(dbFile, onDisk);
  fs.mkdirSync(dbFile);
  const blockedOrder = sale(c.id, 1, "card");
  await call("/api/orders/sync", 503, blockedOrder);
  fs.rmdirSync(dbFile);
  fs.renameSync(onDisk, dbFile);
  assert.equal(readDB().orders.some((order: any) => order.id === blockedOrder.id), false);
  assert.equal((await call("/api/shifts/" + c.id + "/report")).data.orderCount, 0);
  const concurrent = await Promise.all([
    call("/api/orders/sync", 0, blockedOrder),
    call("/api/shifts/" + c.id + "/close", 0, { actualCash: 0 }),
  ]);
  assert.equal(concurrent[1].status, 200);
  assert.equal(concurrent[1].data.reconciliation.orderCount, concurrent[0].status === 200 ? 1 : 0);
  await call("/api/shifts/" + c.id + "/close", 409, { actualCash: 0 });
  const d = (await call("/api/shifts/open", 200, { openingCash: 100 })).data;
  const full = (await call("/api/orders/" + split.id + "/refund", 200, { refundId: randomUUID(), reason: "Refund remaining balance" })).data;
  assert.equal(full.refund.amount, 90);
  assert.equal(full.order.status, "refunded");
  assert.equal((await call("/api/shifts/" + d.id + "/report")).data.expectedCash, 70);
  const carry = (await call("/api/orders/hold", 200, { shiftId: d.id, cartSnapshot: { items: [{ productId: "test-product" }] } })).data;
  await call("/api/shifts/" + d.id + "/close", 200, { actualCash: 70, carryOverHeld: true });
  const e = (await call("/api/shifts/open", 200, { openingCash: 0 })).data;
  assert.deepEqual((await call("/api/orders/held")).data, []);
  assert.equal((await call("/api/orders/held?scope=recovery")).data[0].id, carry.id);
  const recovered = (await call("/api/orders/held/" + carry.id + "/recover", 200, { shiftId: e.id, reason: "Requested by customer" })).data;
  assert.equal(recovered.shiftId, e.id);
  assert.equal(recovered.originalShiftId, d.id);
  const failedPayment = sale(e.id, 1, "cash", { heldOrderId: carry.id, payments: [{ method: "cash", amount: 1, tendered: 1 }] });
  await call("/api/orders/sync", 400, failedPayment);
  assert.equal((await call("/api/orders/held")).data[0].id, carry.id);
  await call("/api/orders/held/" + carry.id, 200, undefined, "DELETE");
  await call("/api/shifts/" + e.id + "/close", 200, { actualCash: 0 });
  const saved = (await call("/api/backup/export")).data;
  await call("/api/backup/restore", 400, { backupContent: saved });
  await call("/api/backup/restore", 200, { backupContent: saved, confirm: "RESTORE_DATABASE" });
  assert.ok(fs.readdirSync(path.join(temp, "backups")).some(name => name.startsWith("pre_restore_")));
  assert.equal(readDB().orders.find((order: any) => order.id === cash.id).total, 3000);
  await call("/api/auth/logout", 204, {});
  await call("/api/shifts/active", 401);
});

test("migration backs up exact historical bytes, is idempotent, and rejects damaged files", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-storage-"));
  const filename = path.join(temp, "legacy.db.json");
  const original = JSON.stringify({ settings: null, users: [], orders: [{ id: "historic-sale", total: 51 }], shifts: [{ id: "old-shift" }], products: [], categories: [], audit_logs: [{ id: "old-event" }] });
  try {
    fs.writeFileSync(filename, original);
    setDBPath(filename);
    const migrating = readDB();
    assert.equal(migrating._schemaVersion, 1);
    assert.equal(migrating.orders[0].total, 51);
    assert.equal(migrating.audit_logs[0].id, "old-event");
    const backups = fs.readdirSync(path.join(temp, "backups"));
    assert.equal(backups.length, 1);
    assert.equal(fs.readFileSync(path.join(temp, "backups", backups[0]), "utf8"), original);
    setDBPath(filename);
    assert.equal(readDB().audit_logs.length, 2);
    assert.equal(fs.readdirSync(path.join(temp, "backups")).length, 1);
    const first = readDB(), stale = readDB();
    first.orders[0].total = 55;
    await writeDB(first);
    await assert.rejects(writeDB(stale), DatabaseConflict);
    assert.equal(readDB().orders[0].total, 55);
    fs.writeFileSync(filename, "{ damaged");
    setDBPath(filename);
    assert.throws(() => readDB());
    assert.equal(fs.readFileSync(filename, "utf8"), "{ damaged");
    fs.renameSync(filename, filename + ".quarantine");
    setDBPath(filename);
    assert.throws(() => readDB(), /missing/);
    assert.equal(fs.existsSync(filename), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("listener advertises the bound interface and keeps the default renderer origin", () => {
  const lan = () => "192.0.2.3";
  assert.deepEqual(listenerHosts("127.0.0.1",lan), {renderer:"localhost",manager:"127.0.0.1"});
  assert.deepEqual(listenerHosts("0.0.0.0",lan), {renderer:"localhost",manager:lan()});
  assert.deepEqual(listenerHosts(lan(),lan), {renderer:lan(),manager:lan()});
  assert.equal(listenerHosts("::1",lan).manager,"[::1]");
});

test("unposted receipt and orphan stock stay separate through audited manager review and reload", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),"cashi-exceptions-"));
  const file = path.join(directory,"db.json");
  const server = await createServer(file).start(0);
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    assert.equal(address.address,"127.0.0.1");
    const base = "http://127.0.0.1:"+address.port;
    let token = "";
    const post = (url:string, body:unknown) => fetch(base+url,{method:"POST",headers:{
      "Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(body)});
    assert.equal((await post("/api/settings",{ businessNameAr:"Test",adminName:"Audit",adminUsername:"test-audit",adminPassword:"test-audit-passphrase",adminPin:"3928" })).status,200);
    token = (await (await post("/api/auth/login",{username:"test-audit",password:"test-audit-passphrase"})).json()).token;
    const db = readDB();
    const legacy = {id:"original", shiftId:"missing", cashierId:"old",total:36,payments:[{method:"cash",amount:36}],syncedAt:"2025-06-03T12:00:00Z"};
    const movement = {id:"movement",inventoryItemId:"missing",changeQty:-2,orderId:legacy.id};
    db.orders.push(legacy);
    db.inventory_transactions = [movement];
    await writeDB(db);
    const get = async () => (await fetch(base+"/api/reports/historical-exceptions",{headers:{Authorization:"Bearer "+token}})).json();
    const before = await get();
    assert.equal(before.entries.length,2);
    assert.equal(before.postedGross,0);
    assert.equal(before.grossIncludingUnpostedReceipts,36);
    assert.deepEqual(before.unpostedPayments,{cash:36});
    for (const entry of before.entries) {
      const url = "/api/orders/historical-exceptions/"+entry.key+"/review";
      assert.equal((await post(url,{reason:"archived proof",reference:" "})).status,400);
      const replies=await Promise.all([1,2].map(()=>post(url,{reason:"source checked",reference:"fixture-reference"})));
      assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
    }
    setDBPath(file);
    const saved = readDB();
    assert.deepEqual(saved.orders,[legacy]);
    assert.deepEqual(saved.inventory_transactions,[movement]);
    assert.deepEqual(saved.shifts,[]);
    assert.deepEqual(saved.inventory_items,[]);
    assert.equal(saved.audit_logs.filter((a:any)=>a.action==="historical.review").length,2);
    const after=await get();
    assert.equal(after.grossIncludingUnpostedReceipts,36);
    assert.ok(after.entries.every((e:any)=>e.status==="reviewed" && e.decision.reviewedBy));
    const posted = {...legacy,id:"completed-order",status:"completed"};
    const mixed = historicalExceptions({...saved,orders:[legacy,posted]});
    assert.equal(mixed.postedGross,36);
    assert.equal(mixed.grossIncludingUnpostedReceipts,72);
    assert.deepEqual(mixed.postedPayments,{cash:36});
    assert.equal(historicalExceptions({...saved,orders:[legacy,legacy]}).unpostedReceipts,0);
  } finally {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    fs.rmSync(directory,{recursive:true,force:true});
  }
});

test("desktop startup binds a new port when the preferred listener is occupied", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-listen-"));
  const first = await createServer(path.join(directory, "first", "db.json")).start(0);
  t.after(() => fs.rmSync(directory, {recursive:true, force:true}));
  try {
    const address = first.address();
    assert.ok(address && typeof address !== "string");
    const second = await createServer(path.join(directory, "second", "db.json")).start(address.port, true);
    try {
      const next = second.address();
      assert.ok(next && typeof next !== "string" && next.port !== address.port);
      const response = await fetch("http://127.0.0.1:" + next.port + "/api/settings");
      assert.equal(response.status, 200);
    } finally { await new Promise<void>(resolve => second.close(() => resolve())); }
  } finally { await new Promise<void>(resolve => first.close(() => resolve())); }
});

test("cloud reporting acknowledges exact retries and rejects stale revisions", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-cloud-test-"));
  const dbFile = path.join(directory, "replica.json");
  const syncToken = randomUUID();
  const branch = "regression-branch";
  const pin = "839326";
  const legacy = { orders: [{ id: "historical-record", total: 73 }], shifts: [], lowStock: [] };
  fs.writeFileSync(dbFile, JSON.stringify(legacy));
  const child = spawn(process.execPath, ["cloud-manager/server.js"], {
    windowsHide: true,
    env: { ...process.env, DATABASE_URL: "", PORT: "0", CASHI_CLOUD_LISTEN_HOST: "127.0.0.1", CASHI_CLOUD_DATA_FILE: dbFile,
      CASHI_CLOUD_SYNC_TOKEN: syncToken, CASHI_BRANCH_ID: branch, CASHI_CLOUD_MANAGER_PIN: pin, CASHI_CLOUD_SESSION_SECRET: randomUUID() },
  });
  const exited = once(child, "exit");
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk.toString(); });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const port = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Cloud startup timeout: " + stderr)), 5000);
    let stdout = "";
    child.stdout.on("data", chunk => {
      stdout += chunk.toString();
      const match = stdout.match(/running on port (\d+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
    void exited.then(() => { clearTimeout(timeout); reject(new Error("Cloud exited: " + stderr)); });
  });
  const base = "http://127.0.0.1:" + port;
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + syncToken, "X-Branch-ID": branch };
  const post = (endpoint: string, body: unknown, provided = headers) => fetch(base + endpoint, { method: "POST", headers: provided, body: JSON.stringify(body) });
  const replica = { branchId: branch, revision: 2, activeShift: null, lowStock: [], recentOrders: [],
    summary: { totalSales: 36, cashSales: 0, cardSales: 36, totalTax: 4.7, orderCount: 1 } };
  assert.equal((await fetch(base + "/api/reports/sales-summary")).status, 401);
  assert.equal((await post("/api/cloud-sync/reporting", replica, { ...headers, "X-Branch-ID": "wrong-branch" })).status, 403);
  assert.equal((await post("/api/cloud-sync/reporting", replica, { ...headers, Authorization: "" })).status, 401);
  assert.equal((await post("/api/cloud-sync/orders", { orders: [] })).status, 410);
  assert.equal((await post("/api/cloud-sync/reporting", { ...replica, summary: { ...replica.summary, totalTax: "invalid" } })).status, 400);
  const submitted = await Promise.all([post("/api/cloud-sync/reporting", replica), post("/api/cloud-sync/reporting", replica)]);
  for (const response of submitted) {
    assert.equal(response.status, 200);
    assert.equal((await response.json()).revision, 2);
  }
  assert.equal((await post("/api/cloud-sync/reporting", { ...replica, revision: 1 })).status, 409);
  assert.equal((await post("/api/cloud-sync/reporting", { ...replica, summary: { ...replica.summary, totalSales: 37 } })).status, 409);
  const manager = await post("/api/manager/auth", { pin });
  assert.equal(manager.status, 200);
  const viewer = (await manager.json()).token;
  const view = await fetch(base + "/api/reports/sales-summary", { headers: { Authorization: "Bearer " + viewer } });
  assert.deepEqual(await view.json(), replica.summary);
  assert.deepEqual(JSON.parse(fs.readFileSync(dbFile, "utf8")).orders, legacy.orders);
});
