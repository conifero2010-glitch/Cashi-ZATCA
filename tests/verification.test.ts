import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createServer } from "../server";
import { openVerificationProfile } from "../utils/verification";

test("verification ignores production connection settings and denies cloud and restore", async t => {
  const id = randomBytes(16).toString("hex");
  const directory = openVerificationProfile(id);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const env = {
    MONGODB_URI: "invalid-protocol://mongo-isolation-test",
    CASHI_SESSION_SECRET: "synthetic-inherited-secret-do-not-use",
    CASHI_LISTEN_HOST: "0.0.0.0",
    CASHI_DATA_DIR: path.join(directory, "ignored"),
  };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const server = await createServer(path.join(directory, "wrong.json"), id).start(0);
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  assert.equal(address.address, "127.0.0.1");
  const origin = "http://127.0.0.1:" + address.port;
  let token = "";
  async function call(route: string, status: number, method = "GET", body?: object) {
    const response = await fetch(origin + route, { method, body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) } });
    assert.equal(response.status, status, route);
    return response;
  }
  assert.deepEqual(await (await call("/api/verification", 200)).json(), { isolated: true });
  assert.equal(await (await call("/api/settings", 200)).json(), null);
  const setup = { adminName: "Test operator", adminUsername: "test_operator", adminPassword: "CashiTest-example-only", adminPin: "8371" };
  await call("/api/settings", 400, "POST", { ...setup, adminUsername: "ordinary-user" });
  await call("/api/settings", 200, "POST", setup);
  token = (await (await call("/api/auth/login", 200, "POST", { username: setup.adminUsername, password: setup.adminPassword })).json()).token;
  assert.ok(token);
  await call("/api/settings", 403, "PUT", { cloudSyncEnabled: true, cloudApiUrl: "https://example.invalid", cloudAuthToken: "synthetic" });
  await call("/api/settings/test-cloud-sync", 403, "POST", { url: "https://example.invalid" });
  await call("/api/cloud-sync/orders", 403, "POST", {});
  await call("/api/backup/restore", 403, "POST", {});
  assert.equal(fs.existsSync(path.join(directory, "wrong.json")), false);
  assert.equal(fs.existsSync(env.CASHI_DATA_DIR), false);
  assert.notEqual(fs.readFileSync(path.join(directory, "session.key"), "utf8").trim(), env.CASHI_SESSION_SECRET);
  const db = JSON.parse(fs.readFileSync(path.join(directory, "db.json"), "utf8"));
  assert.equal(db._verificationProfile, id);
  assert.equal(db.settings.cloudAuthToken, undefined);
  assert.equal(db.users.length, 1);
});

test("verification rejects redirected paths and a copied unmarked database", async t => {
  assert.throws(() => openVerificationProfile("../AppData"));
  const id = randomBytes(16).toString("hex");
  const directory = openVerificationProfile(id);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-link-test-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  const link = path.join(directory, "uploads");
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => openVerificationProfile(id), /Unsafe/);
  fs.unlinkSync(link);
  const db = path.join(directory, "db.json");
  const original = JSON.stringify({ orders: [], users: [], shifts: [], products: [], categories: [] });
  fs.writeFileSync(db, original);
  await assert.rejects(createServer(undefined, id).start(0), /Database is not assigned/);
  assert.equal(fs.readFileSync(db, "utf8"), original);
});
