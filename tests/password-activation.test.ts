import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { readDB } from "../db/db";
import { createServer } from "../server";
import { passwordActivation, trialDurationMs, type ActivationVerifiers } from "../utils/passwordActivation";

const trialPassword = "disposable test trial password";
const lifetimePassword = "disposable test lifetime password";
function verifier(password: string) {
  const salt = randomBytes(32);
  return { salt: salt.toString("hex"),
    digest: scryptSync(password, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }).toString("hex") };
}
const config: ActivationVerifiers = { schema: 1, trial: verifier(trialPassword), lifetime: verifier(lifetimePassword) };

function fixture(t: TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-password-activation-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let wall = 1_800_000_000_000, monotonic = 0;
  let available = true;
  function protect() {
    const key = randomBytes(32);
    return {
      available: () => available,
      encrypt(value: string) {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        return Buffer.concat([iv, cipher.update(value), cipher.final(), cipher.getAuthTag()]);
      },
      decrypt(bytes: Buffer) {
        const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        decipher.setAuthTag(bytes.subarray(-16));
        return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString();
      },
    };
  }
  const protection = protect();
  const clocks = { wall: () => wall, monotonic: () => monotonic };
  return {
    directory, file: path.join(directory, "activation.v2.dpapi"),
    open: (legacy = false) => passwordActivation(directory, config, protection, clocks, legacy),
    copied: () => passwordActivation(directory, config, protect(), clocks),
    advance: (ms: number) => { wall += ms; monotonic += ms; },
    adjustWall: (ms: number) => { wall += ms; },
    available: (next: boolean) => { available = next; },
  };
}

test("trial is full length, survives application restart and reinstall, and expires once", async t => {
  const local = fixture(t);
  let activation = local.open();
  assert.equal(activation.status().mode, "unactivated");
  await assert.rejects(activation.activate("incorrect"), /invalid/);
  assert.ok(!fs.existsSync(local.file));
  await activation.activate(trialPassword);
  assert.equal(activation.status().remainingMs, trialDurationMs);
  const saved = fs.readFileSync(local.file);
  assert.ok(!saved.includes(Buffer.from(trialPassword)));
  local.advance(60_000);
  activation = local.open();
  assert.equal(activation.status().remainingMs, trialDurationMs - 60_000);
  await activation.activate(trialPassword);
  assert.equal(activation.status().remainingMs, trialDurationMs - 60_000);
  local.advance(trialDurationMs - 60_001);
  assert.equal(activation.status().remainingMs, 1);
  local.advance(1);
  assert.equal(activation.status().mode, "expired");
  local.adjustWall(-trialDurationMs);
  activation = local.open();
  await assert.rejects(activation.activate(trialPassword), /expired/);
  await activation.activate(lifetimePassword);
  assert.equal(local.open().status().mode, "lifetime");
});

test("clock rollback and temporary storage failure permit legitimate recovery", async t => {
  const local = fixture(t);
  local.available(false);
  const activation = local.open();
  assert.equal(activation.status().mode, "storage");
  local.available(true);
  assert.equal(activation.status().mode, "unactivated");
  await activation.activate(trialPassword);
  local.advance(300_000);
  assert.equal(activation.status().remainingMs, trialDurationMs - 300_000);
  local.adjustWall(-240_000);
  assert.equal(activation.status().mode, "clock");
  assert.equal(local.open().status().mode, "clock");
  local.adjustWall(240_000);
  assert.equal(local.open().status().mode, "trial");
  await activation.activate(lifetimePassword);
  local.adjustWall(-trialDurationMs);
  assert.equal(local.open().status().mode, "lifetime");
});

test("graceful shutdown persists trial progress between periodic checkpoints", async t => {
  const local = fixture(t);
  const activation = local.open();
  await activation.activate(trialPassword);
  local.advance(10_000);
  activation.status(true);
  local.adjustWall(-10_000);
  assert.equal(local.open().status().remainingMs, trialDurationMs - 10_000);
});

test("authenticated storage rejects tampering and copying and honors existing lifetime licenses", async t => {
  const local = fixture(t);
  await local.open().activate(lifetimePassword);
  assert.equal(local.copied().status().mode, "storage");
  const bytes = fs.readFileSync(local.file);
  bytes[15] ^= 8;
  fs.writeFileSync(local.file, bytes);
  const recovery = local.open();
  assert.equal(recovery.status().mode, "storage");
  await assert.rejects(recovery.activate(trialPassword), /storage/);
  await recovery.activate(lifetimePassword);
  assert.equal(local.open().status().mode, "lifetime");
  const legacy = fixture(t);
  assert.equal(legacy.open(true).status().mode, "lifetime");
  assert.equal(legacy.open().status().mode, "lifetime");
});

test("trial sales use the normal database and expiring leaves reports, backups and shift closure available", async t => {
  const local = fixture(t);
  const server = await createServer(path.join(local.directory, "db.json"), undefined, local.open()).start(0);
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address() as import("node:net").AddressInfo;
  const origin = "http://127.0.0.1:" + address.port;
  let token: string | undefined;
  async function call(url: string, expected: number, body?: unknown, headers = {}) {
    const response = await fetch(origin + url, { method: body === undefined ? "GET" : "POST", headers: {
      Connection: "close", ...(token && { Authorization: "Bearer " + token }),
      ...(body !== undefined && { "Content-Type": "application/json" }), ...headers,
    }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal(response.status, expected, url);
    return response.json().catch(() => null);
  }
  const setup = { businessNameAr: "اختبار التفعيل", adminName: "Synthetic Admin", adminUsername: "trial-admin",
    adminPassword: "synthetic admin password", adminPin: "8164" };
  await call("/api/settings", 423, setup);
  await call("/api/activation", 403, { password: trialPassword }, { Origin: "http://different.local" });
  const started = await call("/api/activation", 200, { password: trialPassword });
  assert.equal(started.mode, "trial");
  assert.equal(started.deviceId, undefined);
  assert.equal((await call("/api/verification", 200)).isolated, false);
  await call("/api/settings", 200, setup);
  token = (await call("/api/auth/pin-login", 200, { pin: setup.adminPin })).token;
  const catalog = { mode: "merge", format: "json", file: fs.readFileSync("public/cashi-menu-sample.json").toString("base64") };
  const preview = await call("/api/menu-management/preview", 200, catalog);
  await call("/api/menu-management/apply", 200, { ...catalog, digest: preview.digest });
  const shift = await call("/api/shifts/open", 200, { openingCash: 200 });
  const invoice = { id: "trial-activation-sale", shiftId: shift.id, orderType: "delivery", channelId: "mrsool",
    subtotal: 36.5, total: 36.5,
    items: [{ productId: "sample-burger", variantId: "large", modifierIds: ["standard-bun", "cheese"], quantity: 1 }],
    payments: [{ method: "card", amount: 36.5 }] };
  const committed = (await call("/api/orders/sync", 200, invoice)).order;
  assert.equal(committed.total, 36.5);

  // Existing auth session uses wall-clock time independently of the activation clock under test.
  local.advance(trialDurationMs);
  assert.equal((await call("/api/activation", 200)).mode, "expired");
  await call("/api/activation", 400, { password: trialPassword });
  await call("/api/orders/sync", 423, { ...invoice, id: "expired-sale" });
  await call("/api/shifts/open", 423, { openingCash: 0 });
  await call("/api/menu-management/preview", 423, catalog);
  await call("/api/inventory/items", 423, {});
  await call("/api/reports/manager-scope?scope=today", 200);
  await call("/api/backup/export", 200);
  const closed = await call("/api/shifts/" + shift.id + "/close", 200, { actualCash: 200 });
  assert.equal(closed.status, "closed");
  assert.equal((await call("/api/activation", 200, { password: lifetimePassword })).mode, "lifetime");
  assert.equal(local.open().status().mode, "lifetime");
  assert.deepEqual(readDB().orders, [committed]);
  assert.ok(readDB().shifts[0].zReport);
  assert.ok(readDB().products.some(row => row.id === "sample-burger"));
});
