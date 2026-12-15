import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { openFiscalLedger, type FiscalSource } from "../utils/zatca/ledger";
import { classifyFiscalResponse, startFiscalQueue } from "../utils/zatca/submit";
import { stageStandardMigration } from "../tools/zatca-migration-preview";
import { unsignedInvoice, type FiscalDraft } from "../utils/zatca/ubl";

const date = "2026-12-09T10:00:00Z";
const supplier = { legalName: "مطعم اختبار", vatNumber: "399999999900003", street: "Test", city: "Riyadh", district: "Test",
  building: "1234", postalCode: "12345", registration: { scheme: "CRN" as const, number: "1010000999" } };
function source(id: string, profile: FiscalSource["profile"] = "simplified"): FiscalSource {
  return { sourceId: id, id, issuedAt: date, profile, type: "invoice", supplier,
    buyer: profile === "standard" ? { ...supplier, vatNumber: "399999999800003" } : undefined,
    deliveryDate: profile === "standard" ? date.slice(0, 10) : undefined,
    lines: [{ name: "صنف اختبار", quantity: 2, unitNetMinor: 1000, netMinor: 2000, vatMinor: 300 }],
    totals: { netMinor: 2000, vatMinor: 300, grossMinor: 2300 } };
}
async function fixtureSigner(draft: FiscalDraft) {
  const xml = unsignedInvoice(draft);
  return { uuid: draft.uuid, invoice: Buffer.from(xml).toString("base64"), invoiceHash: createHash("sha256").update(xml).digest("base64") };
}

function scratch(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-fiscal-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("durable fiscal sequence serializes signing, links PIH and preserves immutable signed bytes over restart", async t => {
  const root = scratch(t);
  const ledger = openFiscalLedger(root, "EGS-A");
  const [first, second] = await Promise.all([ledger.issue(source("A"), fixtureSigner), ledger.issue(source("B"), fixtureSigner)]);
  assert.equal(first.draft.counter, 1);
  assert.equal(second.draft.counter, 2);
  assert.equal(second.draft.previousHash, first.signed.invoiceHash);
  const reused = await ledger.issue(source("A"), async () => { throw new Error("A replay must not sign again"); });
  assert.deepEqual(reused.signed, first.signed);
  await assert.rejects(ledger.issue({ ...source("A"), issuedAt: "2026-12-09T10:01:00Z" }, fixtureSigner), /different/);
  const after = openFiscalLedger(root, "EGS-A");
  assert.deepEqual(after.customerDocument("B"), second.signed);
  const note = await after.issue({ ...source("CN"), type: "credit", original: { number: "A", reason: "Synthetic adjustment" } }, fixtureSigner);
  assert.equal(note.draft.counter, 3);
  assert.equal(note.draft.previousHash, second.signed.invoiceHash);
  await assert.rejects(after.issue({ ...source("DN"), type: "debit", original: { number: "Z", reason: "Missing" } }, fixtureSigner), /issued original/);
  const tail = path.join(root, "egs-a", "signed", "000000000003.json");
  const held = fs.readFileSync(tail);
  fs.unlinkSync(tail);
  assert.throws(() => openFiscalLedger(root, "EGS-A"), /truncated/);
  fs.writeFileSync(tail, held);
  const file = path.join(root, "egs-a", "signed", "000000000001.json");
  const damaged = JSON.parse(fs.readFileSync(file,"utf8"));
  damaged.record.draft.id = "Corrupt";
  fs.writeFileSync(file, JSON.stringify(damaged));
  assert.throws(() => openFiscalLedger(root, "EGS-A"), /integrity/);
});

test("known upstream outage retries the same invoice and an ambiguous attempt survives restart without replay", async t => {
  const root = scratch(t);
  let now = Date.parse(date);
  const ledger = openFiscalLedger(root, "EGS-A", () => now);
  const first = await ledger.issue(source("A"), fixtureSigner);
  await ledger.issue(source("B"), fixtureSigner);
  await ledger.submitNext(async item => {
    assert.deepEqual(item.signed, first.signed);
    return { kind: "retry", http: 503 };
  });
  const after = openFiscalLedger(root, "EGS-A", () => now);
  assert.equal(await after.submitNext(async () => { throw new Error("Backoff failed"); }), false);
  now += 60_000;
  await after.submitNext(async item => {
    assert.deepEqual(item.signed, first.signed);
    throw new Error("Connection closed without authority acknowledgement");
  });
  now += 24 * 60 * 60 * 1000;
  const recovered = openFiscalLedger(root, "EGS-A", () => now);
  assert.equal(recovered.status()[0].status, "uncertain");
  assert.equal(recovered.status()[0].deadlineMissed, true);
  assert.equal(await recovered.submitNext(async () => { throw new Error("Ambiguous records cannot be replayed"); }), false);
});

test("standard invoice remains unissued until a verified clearance document is archived", async t => {
  const root = scratch(t);
  const ledger = openFiscalLedger(root, "EGS-A");
  const standard = await ledger.issue(source("A", "standard"), fixtureSigner);
  assert.equal(ledger.customerDocument("A"), undefined);
  const verifiedXml = Buffer.from("<synthetic-cleared-test/>");
  const authority = { status: 202, ok: true, retryAfterMs: undefined, data: { clearanceStatus: "CLEARED",
    clearedInvoice: verifiedXml.toString("base64"), validationResults: { warningMessages: [{ code: "BR-TEST" }] } } };
  await ledger.submitNext(item => classifyFiscalResponse(item, authority, async (xml, invoice) => {
    assert.deepEqual(xml, verifiedXml);
    assert.equal(invoice.signed.invoiceHash, standard.signed.invoiceHash);
  }));
  assert.equal(openFiscalLedger(root, "EGS-A").customerDocument("A")?.invoice, verifiedXml.toString("base64"));
  assert.deepEqual(ledger.status()[0].warnings, ["BR-TEST"]);
  assert.equal((await classifyFiscalResponse(standard, { ...authority, data: {} }, async () => {})).kind, "uncertain");
});

test("automatic worker resumes a persisted queue and stops without submitting an accepted record again", async t => {
  const root = scratch(t);
  await openFiscalLedger(root, "EGS-A").issue(source("A"), fixtureSigner);
  const recovered = openFiscalLedger(root, "EGS-A");
  let attempts = 0;
  let workerFailures = 0;
  const queue = startFiscalQueue(recovered, async () => {
    attempts++;
    return { kind: "accepted", http: 200, codes: [] };
  }, () => workerFailures++, 10);
  try {
    const deadline = Date.now() + 2_000;
    while (recovered.status()[0].status !== "accepted" && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(recovered.status()[0].status, "accepted");
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(attempts, 1);
    assert.equal(workerFailures, 0);
  } finally { await queue.stop(); }
});

test("staged migration marks history, keeps totals and strips external credentials and print replay", () => {
  const data = { users: [], shifts: [], products: [], categories: [], print_jobs: [{ id: "p1" }],
    settings: { cloudAuthToken: "SYNTHETIC", cloudSyncEnabled: true },
    orders: [{ id: "A", status: "completed", total: 23, taxAmount: 3, salePrintKinds: ["receipt"] }] };
  const input = Buffer.from(JSON.stringify({ app: "cashi-pos", data }));
  const staged = stageStandardMigration(input, createHash("sha256").update(input).digest("hex"));
  const migrated = JSON.parse(staged.payload);
  assert.equal(createHash("sha256").update(staged.payload).digest("hex"), staged.sha256);
  assert.equal(migrated._cashiEdition, "zatca");
  assert.equal(migrated.orders[0]._cashiHistorical, true);
  assert.equal(migrated.orders[0].total, 23);
  assert.equal(migrated.orders[0].salePrintKinds, undefined);
  assert.equal(migrated.settings.cloudAuthToken, undefined);
  assert.deepEqual(migrated.print_jobs, []);
  assert.equal(data.settings.cloudAuthToken, "SYNTHETIC");
});
