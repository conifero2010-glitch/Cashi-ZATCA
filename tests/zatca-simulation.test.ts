import assert from "node:assert/strict";
import { test } from "node:test";
import { requestTestAuthority, type TestAuthorityEnvironment } from "../utils/zatca/sandbox";
import { checkoutFiscalSource } from "../utils/zatca/checkout";
import { unsignedInvoice } from "../utils/zatca/ubl";

test("Simulation calls use the fixed test authority, explicit OTP and PATCH for renewal", async t => {
  const calls: { url: string; method?: string; headers: Headers }[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    calls.push({ url: String(url), method: options.method, headers: new Headers(options.headers) });
    assert.equal(options.redirect, "error");
    return new Response('{"validationResults":{"status":"PASS"}}', { status: 200 });
  });
  const creds = { binarySecurityToken: "synthetic", secret: "fixture" };
  await assert.rejects(requestTestAuthority("production" as TestAuthorityEnvironment, "compliance", { csr: "CSR" }, { otp: "123456" }));
  await assert.rejects(requestTestAuthority("simulation", "compliance", { csr: "CSR" }, {}), /رمز/);
  await requestTestAuthority("simulation", "compliance", { csr: "CSR" }, { otp: "123456" });
  await requestTestAuthority("simulation", "renew", { csr: "CSR2" }, { otp: "654321", credentials: creds });
  for (const operation of ["report", "clear"] as const) {
    await requestTestAuthority("simulation", operation, { uuid: "fixture", invoiceHash: "fixture", invoice: "fixture" }, { credentials: creds });
  }
  assert.deepEqual(calls.map(({ method, url }) => [method, url]), [
    ["POST", "https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation/compliance"],
    ["PATCH", "https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation/production/csids"],
    ["POST", "https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation/invoices/reporting/single"],
    ["POST", "https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation/invoices/clearance/single"],
  ]);
  assert.equal(calls[0].headers.get("OTP"), "123456");
  assert.equal(calls[0].headers.has("Authorization"), false);
  assert.equal(calls[1].headers.get("OTP"), "654321");
  assert.match(calls[1].headers.get("Authorization") ?? "", /^Basic /);
  assert.equal(calls[2].headers.get("Clearance-Status"), "0");
  assert.equal(calls[3].headers.get("Clearance-Status"), "1");
});

test("fiscal checkout uses original line snapshots and leaves customer and Cashi totals untouched", () => {
  const supplier = { legalName: "Synthetic Seller", vatNumber: "399999999900003", street: "Test", district: "Test", city: "Riyadh",
    building: "1234", postalCode: "12345", registration: { scheme: "CRN" as const, number: "1010000999" } };
  const order = {
    id: "sale-1", orderNumber: 1, status: "completed", createdAt: "2026-12-09T10:00:00.000Z", total: 23.01, taxAmount: 3,
    items: [{ productNameSnapshot: "Synthetic item", quantity: 3, taxRateSnapshot: 15, netMinorSnapshot: 2001, taxMinorSnapshot: 300 }],
    payments: [{ method: "card", amount: 23.01 }],
  };
  const before = structuredClone(order);
  const source = checkoutFiscalSource(order, "SIM-P-1", "SAR", supplier);
  assert.deepEqual(source.totals, { netMinor: 2001, vatMinor: 300, grossMinor: 2301 });
  assert.equal(source.paymentMeans, "48");
  assert.equal(source.profile, "simplified");
  assert.match(unsignedInvoice({ ...source, uuid: "12345678-0000-0000-0000-123456789abc", counter: 1,
    previousHash: "A".repeat(43) + "=" }), /<cbc:PaymentMeansCode>48/);
  assert.deepEqual(order, before);
  assert.throws(() => checkoutFiscalSource({ ...order, discountAmount: 1 }, "SIM-P-1", "SAR", supplier));
  assert.throws(() => checkoutFiscalSource({ ...order, taxAmount: 2 }, "SIM-P-1", "SAR", supplier));
});
