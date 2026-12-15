import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { historyFilename, issueFromStore, keysFilename } from "../owner-tools/key-store";
import { issueLifetime, verifyLifetime } from "../utils/signedDocuments";

test("the generator reads the original key files, preserves issued codes and writes nothing", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-owner-synthetic-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  // Stub the DPAPI boundary using isolated synthetic keys.
  const decrypt = (bytes: Buffer) => bytes.toString("utf8");
  const license = generateKeyPairSync("ed25519");
  const update = generateKeyPairSync("ed25519");
  const device = "CS1-" + "A".repeat(40);
  const next = "CS1-" + "B".repeat(40);
  assert.throws(() => issueFromStore(device, directory, decrypt));
  assert.deepEqual(fs.readdirSync(directory), []);
  const keyFile = path.join(directory, keysFilename);
  const historyFile = path.join(directory, historyFilename);
  const oldCode = issueLifetime(device, "Synthetic legacy customer", license.privateKey);
  const keyBytes = JSON.stringify({ license: license.privateKey.export({ format: "pem", type: "pkcs8" }),
    update: update.privateKey.export({ format: "pem", type: "pkcs8" }) });
  const historyBytes = JSON.stringify([{ deviceId: device, customer: "Synthetic legacy customer", code: oldCode }]);
  fs.writeFileSync(keyFile, keyBytes);
  fs.writeFileSync(historyFile, historyBytes);
  assert.equal(issueFromStore(device.toLowerCase(), directory, decrypt), oldCode);
  const newCode = issueFromStore(next, directory, decrypt);
  assert.equal(newCode, issueFromStore(next, directory, decrypt));
  assert.ok(verifyLifetime(newCode, next, license.publicKey).serial);
  assert.throws(() => verifyLifetime(newCode, device, license.publicKey));
  assert.throws(() => issueFromStore("wrong device format", directory, decrypt));
  assert.equal(fs.readFileSync(keyFile, "utf8"), keyBytes);
  assert.equal(fs.readFileSync(historyFile, "utf8"), historyBytes);
});
