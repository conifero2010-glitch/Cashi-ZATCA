import type { KeyObject } from "node:crypto";
import { bindSandboxCertificate } from "./certificate";
import { type SandboxCredentials, type TestAuthorityEnvironment, requestTestAuthority } from "./sandbox";
import { invoiceBytes, type FiscalOutcome, type FiscalRecord, type openFiscalLedger } from "./ledger";

type FatooraResponse = Awaited<ReturnType<typeof requestTestAuthority>>;

export async function classifyFiscalResponse(record: FiscalRecord, response: FatooraResponse,
    verifyCleared: (invoice: Buffer, record: FiscalRecord) => Promise<void>): Promise<FiscalOutcome> {
  const { status: http, data } = response;
  const validation = data?.validationResults as { status?: unknown; warningMessages?: unknown; errorMessages?: unknown } | null;
  const codes = [validation?.warningMessages, validation?.errorMessages, data?.errors].flatMap(list =>
    Array.isArray(list) ? list.flatMap(value => typeof value?.code === "string" ? [value.code] : []) : []);
  if (response.ok && (validation?.status === "ERROR" || Array.isArray(validation?.errorMessages) && validation.errorMessages.length)) {
    return { kind: "uncertain", http, codes };
  }
  if (response.ok && record.draft.profile === "simplified" && data?.reportingStatus === "REPORTED") {
    return { kind: "accepted", http, codes };
  }
  if (response.ok && record.draft.profile === "standard" && data?.clearanceStatus === "CLEARED" && typeof data.clearedInvoice === "string") {
    // Treat the authority's returned invoice as untrusted until the caller verifies its stamp, UUID and digest.
    await verifyCleared(invoiceBytes(data.clearedInvoice), record);
    return { kind: "accepted", http, codes, clearedInvoice: data.clearedInvoice };
  }
  // Explicit, documented FATOORA responses where the invoice was not received. A transport exception has no such guarantee.
  if ([429, 500, 503, 504].includes(http)) return { kind: "retry", http, codes, retryAfterMs: response.retryAfterMs };
  if ([400, 401, 403, 413, 422].includes(http)) return { kind: "rejected", http, codes };
  return { kind: "uncertain", http, codes };
}

export function testAuthoritySubmission(environment: TestAuthorityEnvironment, credentials: SandboxCredentials, publicKey: KeyObject,
    verifyCleared: (invoice: Buffer, record: FiscalRecord) => Promise<void>) {
  bindSandboxCertificate(credentials, publicKey);
  return async (record: FiscalRecord) => {
    bindSandboxCertificate(credentials, publicKey);
    const operation = record.draft.profile === "standard" ? "clear" : "report";
    return classifyFiscalResponse(record, await requestTestAuthority(environment, operation, record.signed, { credentials }), verifyCleared);
  };
}

export const sandboxSubmission = (credentials: SandboxCredentials, publicKey: KeyObject,
    verifyCleared: Parameters<typeof testAuthoritySubmission>[3]) => testAuthoritySubmission("sandbox", credentials, publicKey, verifyCleared);

export function startFiscalQueue(ledger: ReturnType<typeof openFiscalLedger>, submit: (record: FiscalRecord) => Promise<FiscalOutcome>,
    onError: () => void, intervalMs = 15_000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let active: Promise<void> | undefined;
  function wake() {
    if (stopped || active) return;
    if (timer) clearTimeout(timer);
    active = (async () => {
      try { while (!stopped && await ledger.submitNext(submit)) { /* drain the ordered outbox */ } }
      catch { onError(); }
      finally {
        active = undefined;
        if (!stopped) timer = setTimeout(wake, intervalMs).unref();
      }
    })();
  }
  wake();
  return { wake, async stop() { stopped = true; if (timer) clearTimeout(timer); await active; } };
}
