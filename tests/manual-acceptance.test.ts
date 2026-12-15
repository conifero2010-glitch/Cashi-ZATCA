import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { managerReport } from "../utils/managerReport";
import { reportPrintStatus } from "../utils/reportPrinting";
import { activationStorage } from "../utils/activationStorage";
import { issueLifetime } from "../utils/signedDocuments";
import { createUpdater } from "../utils/softwareUpdate";
import { publicTrustConfiguration } from "../owner-maintenance/public-trust";

test("manager scopes distinguish a new shift from today's earlier shifts and respect Riyadh midnight", () => {
  const orders = [
    { id: "yesterday", shiftId: "old", createdAt: "2026-11-24T20:55:00Z", total: 40, status: "completed", payments: [{ method: "cash", amount: 40 }] },
    { id: "today", shiftId: "same", createdAt: "2026-11-24T21:05:00Z", total: 80, status: "completed", payments: [{ method: "card", amount: 80 }] },
    { id: "cross-midnight", shiftId: "old", createdAt: "2026-11-24T21:10:00Z", total: 20, status: "completed", payments: [{ method: "cash", amount: 20 }] },
  ];
  const db = { settings: { businessTimeZone: "Asia/Riyadh" }, orders, refunds: [], products: [], categories: [], users: [],
    shifts: [{ id: "old", businessDate: "2026-11-24", status: "closed" }, { id: "same", businessDate: "2026-11-25", status: "closed" },
      { id: "new", businessDate: "2026-11-25", status: "open", openingCash: 150 }] };
  const now = new Date("2026-11-24T21:20:00Z");
  const scope = (name: string, payment = "all") => managerReport(db, name, payment, undefined, undefined, now)!;
  assert.equal(scope("shift").totalSales, 0);
  assert.equal(scope("shift").orderCount, 0);
  assert.deepEqual(scope("shift").drawer, { openingCash: 150, expectedCash: 150 });
  assert.equal(scope("today").totalSales, 80);
  assert.equal(scope("today").chartData[0].date, "2026-11-25");
  assert.equal(scope("today", "cash").totalSales, 0);
  assert.equal(scope("today", "card").orders[0].id, "today");
  assert.equal(scope("today", "card").exportRows[0].amount, 80);
  assert.equal(scope("yesterday").totalSales, 60);
  assert.equal(scope("week").from, "2026-11-19");
  assert.equal(scope("month").from, "2026-10-27");
  assert.equal(managerReport(db, "custom", "all", "2026-02-30", "2026-03-01", now), null);
  assert.equal(managerReport({ ...db, shifts: db.shifts.slice(0, 2) }, "shift", "all", undefined, undefined, now)?.totalSales, 0);
});

test("payment cohorts keep refund activity, chart and export amounts consistent", () => {
  const now = new Date("2026-11-25T10:00:00Z");
  const orders = [
    { id: "cash", createdAt: now.toISOString(), total: 60, status: "partially_refunded", legacyRefundedAmount: 0,
      payments: [{ method: "cash", amount: 60 }] },
    { id: "card", createdAt: now.toISOString(), total: 80, status: "partially_refunded", legacyRefundedAmount: 0,
      payments: [{ method: "card", amount: 80 }] },
  ];
  const refunds = orders.map(order => ({ id: order.id + "-refund", orderId: order.id, amount: 10,
    createdAt: now.toISOString(), payments: [{ method: order.id, amount: 10 }] }));
  const data = managerReport({ orders, refunds, shifts: [], categories: [], users: [], products: [] }, "today", "cash", undefined, undefined, now)!;
  assert.equal(data.totalSales, 50);
  assert.equal(data.profit, 50);
  assert.equal(data.chartData[0].sales, 50);
  assert.equal(data.exportRows.reduce((sum, row) => sum + row.amount, 0), 50);
});

test("shift print preflight stays offline and skips prohibited or missing printers", async () => {
  const forbidden = async () => { throw new Error("must not enumerate printers"); };
  assert.equal(await reportPrintStatus(true, true, null, forbidden), "isolated");
  assert.equal(await reportPrintStatus(false, false, null, forbidden), "inactive");
  assert.equal(await reportPrintStatus(false, true, null, forbidden), "unconfigured");
  assert.equal(await reportPrintStatus(false, true, { interface: "network", networkAddress: " " }, forbidden), "unconfigured");
  assert.equal(await reportPrintStatus(false, true, { interface: "network", networkAddress: "printer.local" }, forbidden), "ready");
  assert.equal(await reportPrintStatus(false, true, { printerName: "Thermal" }, async () => []), "unavailable");
  assert.equal(await reportPrintStatus(false, true, { printerName: "Thermal" }, async () => [{ name: "Thermal" }]), "ready");
});

test("protected activation storage reloads a valid lifetime code and refuses a copied code on another device", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-activation-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const device = "CS1-" + "A".repeat(40), other = "CS1-" + "B".repeat(40);
  // Exercise the storage contract without reading the owner's Windows DPAPI store.
  const protection = { available: () => true, encrypt: (value: string) => Buffer.from(value), decrypt: (bytes: Buffer) => bytes.toString("utf8") };
  const code = issueLifetime(device, "Synthetic", privateKey);
  const store = activationStorage(directory, pem, device, protection);
  assert.throws(() => store.activate(issueLifetime(other, "Synthetic", privateKey)), /device/);
  assert.throws(() => store.activate("invalid"), /invalid/);
  assert.throws(() => activationStorage(directory, "", device, protection).activate(code), /unconfigured/);
  store.activate("\n" + code + " ");
  assert.equal(activationStorage(directory, pem, device, protection).status().active, true);
  assert.equal(activationStorage(directory, pem, other, protection).status().active, false);
});

test("update service reports an empty endpoint without attempting a download", async () => {
  const updater = createUpdater("unused", "", "", "1.1.1");
  const status = updater.status();
  assert.equal(status.current, "1.1.1");
  assert.equal(status.configured, false);
  assert.equal(status.lastCheck, null);
  await assert.rejects(updater.check());
  await assert.rejects(updater.download());
});

test("maintenance exports only public Ed25519 trust and accepts an empty endpoint", () => {
  const license = generateKeyPairSync("ed25519");
  const update = generateKeyPairSync("ed25519");
  const keys = { license: license.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    update: update.privateKey.export({ format: "pem", type: "pkcs8" }).toString() };
  const config = publicTrustConfiguration(keys, " ");
  assert.deepEqual(config, { licensePublicKey: license.publicKey.export({ format: "pem", type: "spki" }),
    updatePublicKey: update.publicKey.export({ format: "pem", type: "spki" }), manifestUrl: "" });
  assert.equal(JSON.stringify(config).includes("PRIVATE KEY"), false);
  assert.throws(() => publicTrustConfiguration(keys, "http://example.invalid/update"));
});
