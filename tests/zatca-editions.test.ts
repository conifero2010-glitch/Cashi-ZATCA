import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { editions, getBuildEdition } from "../editions.js";
import { assertDatabaseEdition, protectEditionState } from "../utils/edition";
import { assetFor, validateManifest } from "../utils/softwareUpdate";
import { validateZatcaSettings } from "../utils/zatca/settings";
import { unsignedInvoice, type FiscalDraft } from "../utils/zatca/ubl";
import { previewStandardMigration } from "../tools/zatca-migration-preview";

test("edition pins distinct profile, application ID, port and signed update assets", () => {
  const { standard, zatca } = editions;
  for (const key of ["appId", "profile", "port", "shortcutName", "installer", "manifestAsset"] as const) {
    assert.notEqual(standard[key], zatca[key]);
  }
  assert.equal(getBuildEdition(), standard);
  assert.throws(() => getBuildEdition("unknown"));
  assert.doesNotThrow(() => assertDatabaseEdition({}, "standard"));
  assert.throws(() => assertDatabaseEdition({}, "zatca"));
  assert.throws(() => assertDatabaseEdition({ _cashiEdition: "zatca" }, "standard"));
  assert.doesNotThrow(() => assertDatabaseEdition({ _cashiEdition: "zatca" }, "zatca"));
  const common = { schema: 1, platform: "win32-x64", notes: "", version: "1.2.0", size: 256, sha256: "a".repeat(64) };
  const normal = { ...common, product: standard.appId, file: "Cashi-Setup-1.2.0.exe" };
  const fiscal = { ...common, product: zatca.appId, file: "Cashi-ZATCA-Setup.exe" };
  assert.throws(() => validateManifest(normal, zatca));
  assert.throws(() => validateManifest(fiscal, standard));
  assert.equal(validateManifest(normal, standard).file, normal.file);
  assert.equal(validateManifest(fiscal, zatca).file, fiscal.file);
  const root = "https://github.com/conifero2010-glitch/Cashi-Updates/releases/latest/download/";
  assert.throws(() => assetFor(new URL(root + zatca.manifestAsset), fiscal, zatca));
  assert.throws(() => assetFor(new URL(root + standard.manifestAsset), fiscal, zatca));
  assert.match(assetFor(new URL(root + standard.manifestAsset), normal, standard).href, /\/v1\.2\.0\/Cashi-Setup-1\.2\.0\.exe$/);
  assert.match(assetFor(new URL("https://github.com/example/zan/releases/latest/download/" + zatca.manifestAsset), fiscal, zatca).href,
    /\/v1\.2\.0\/Cashi-ZATCA-Setup\.exe$/);
});

test("the ZATCA activation envelope rejects copied Standard state under the same Windows identity", () => {
  const fixture = { encrypt: (value: string) => Buffer.from(value), decrypt: (bytes: Buffer) => bytes.toString() };
  const standard = protectEditionState(fixture, editions.standard.appId);
  const zatca = protectEditionState(fixture, editions.zatca.appId);
  const record = JSON.stringify({ schema: 2, kind: "lifetime" });
  assert.equal(standard.decrypt(standard.encrypt(record)), record);
  assert.equal(zatca.decrypt(zatca.encrypt(record)), record);
  assert.throws(() => zatca.decrypt(standard.encrypt(record)), /different/);
  assert.throws(() => JSON.parse(standard.decrypt(zatca.encrypt(record))), SyntaxError);
});

const organization = {
  environment: "sandbox" as const, vatNumber: "399999999900003", legalName: "مختبر كاشي & اختبار",
  branch: "Test", street: "Test", district: "Test", city: "Riyadh", building: "1234", postalCode: "12345", unitId: "LAB-1",
};

test("migration preview checks backup integrity and reconciles refunds per original invoice", () => {
  const data = { users: [], shifts: [], products: [], categories: [],
    orders: [{ id: "A", status: "partially_refunded", total: 23, taxAmount: 3, refundedAmount: 11.50 },
      { id: "B", status: "completed", total: 46, taxAmount: 6 }],
    refunds: [{ id: "REF-A", orderId: "A", amount: 11.50 }] };
  const bytes = Buffer.from(JSON.stringify({ app: "cashi-pos", data }));
  const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  assert.equal(previewStandardMigration(bytes, hash(bytes)).netAfterRefundsMinor, 5750);
  assert.throws(() => previewStandardMigration(bytes, "0".repeat(64)), /SHA-256/);
  const incorrect = Buffer.from(JSON.stringify({ app: "cashi-pos", data: { ...data, refunds: [{ ...data.refunds[0], orderId: "B" }] } }));
  assert.throws(() => previewStandardMigration(incorrect, hash(incorrect)), /refund references/);
});

test("fiscal setup validates national address and never persists supplied credential fields", () => {
  const normalized = validateZatcaSettings({ ...organization, enabled: true, otp: "123345", privateKey: "dummy" });
  assert.deepEqual(normalized, organization);
  assert.throws(() => validateZatcaSettings({ ...organization, environment: "https://example.org" }));
  assert.throws(() => validateZatcaSettings({ ...organization, vatNumber: "123" }));
  assert.throws(() => validateZatcaSettings({ ...organization, building: "12" }));
});

test("unsigned fiscal UBL retains identity, rejects unreconciled totals and requires original-note reference", () => {
  const draft: FiscalDraft = { id: "SYN-1", uuid: randomUUID(), previousHash: "A".repeat(43) + "=", counter: 17,
    issuedAt: "2026-12-09T10:00:00Z", profile: "simplified", type: "invoice",
    supplier: { ...organization, registration: { scheme: "CRN", number: "1010000999" } },
    lines: [{ name: "قهوة", quantity: 2, unitNetMinor: 1000, netMinor: 2000, vatMinor: 300 }],
    totals: { netMinor: 2000, vatMinor: 300, grossMinor: 2300 } };
  const xml = unsignedInvoice(draft);
  for (const expected of [draft.uuid, "<cbc:UUID>17</cbc:UUID>", draft.previousHash, "كاشي &amp; اختبار", 'currencyID="SAR">23.00']) {
    assert.ok(xml.includes(expected), expected);
  }
  assert.throws(() => unsignedInvoice({ ...draft, totals: { ...draft.totals, grossMinor: 2301 } }));
  assert.throws(() => unsignedInvoice({ ...draft, profile: "standard" }));
  assert.throws(() => unsignedInvoice({ ...draft, type: "credit" }));
  assert.match(unsignedInvoice({ ...draft, type: "debit", original: { number: "ORIGINAL-1", reason: "Synthetic adjustment" } }),
    /<cac:BillingReference>.*ORIGINAL-1.*<\/cac:BillingReference>/);
});
