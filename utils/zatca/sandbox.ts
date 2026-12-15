import { zatcaEnvironments } from "./settings";

export type SandboxCredentials = { binarySecurityToken: string; secret: string };
export type SandboxInvoice = { uuid: string; invoiceHash: string; invoice: string };
export type TestAuthorityEnvironment = "sandbox" | "simulation";
type SandboxOperation = "compliance" | "complianceInvoice" | "productionCsid" | "renew" | "report" | "clear";
const endpoints: Record<SandboxOperation, string> = {
  compliance: "/compliance",
  complianceInvoice: "/compliance/invoices",
  productionCsid: "/production/csids",
  renew: "/production/csids",
  report: "/invoices/reporting/single",
  clear: "/invoices/clearance/single",
};

function testAuthorityBase(environment: TestAuthorityEnvironment) {
  if (environment === "sandbox") return zatcaEnvironments.sandbox;
  if (environment === "simulation") return zatcaEnvironments.simulation;
  throw new Error("استخدم بيئة ZATCA للاختبار فقط.");
}

export async function probeTestAuthority(environment: TestAuthorityEnvironment) {
  const response = await fetch(testAuthorityBase(environment) + endpoints.compliance,
    { method: "GET", redirect: "error", signal: AbortSignal.timeout(12_000) });
  await response.body?.cancel();
  if (response.status >= 500) throw new Error("بيئة الاختبار غير متاحة حاليًا.");
  return response.status;
}
export const probeSandbox = () => probeTestAuthority("sandbox");

// Used by isolated synthetic verification only. Keep authority credentials out of renderer state and logs.
export async function requestTestAuthority(environment: TestAuthorityEnvironment, operation: SandboxOperation, body: { csr: string } |
    { compliance_request_id: string } | SandboxInvoice, options: { credentials?: SandboxCredentials; otp?: string }) {
  const headers: Record<string, string> = {
    "Accept-Version": "V2", "Accept-Language": "ar", "Content-Type": "application/json", Accept: "application/json",
  };
  if (operation === "compliance" || operation === "renew") {
    if (!options.otp || !/^\d{6}$/.test(options.otp)) throw new Error("أدخل رمز اختبار مكوّنًا من ستة أرقام.");
    headers.OTP = options.otp;
  }
  if (operation !== "compliance") {
    const { binarySecurityToken, secret } = options.credentials ?? {} as SandboxCredentials;
    if (!binarySecurityToken || !secret) throw new Error("شهادة بيئة الاختبار غير متاحة.");
    headers.Authorization = "Basic " + Buffer.from(binarySecurityToken + ":" + secret).toString("base64");
  }
  if (operation === "clear" || operation === "report") headers["Clearance-Status"] = operation === "clear" ? "1" : "0";
  const endpoint = endpoints[operation];
  if (!endpoint) throw new Error("مسار الاختبار غير صالح.");
  const response = await fetch(testAuthorityBase(environment) + endpoint, {
    method: operation === "renew" ? "PATCH" : "POST", headers, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(25_000),
  });
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (reader) try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > 8 * 1024 * 1024) throw new Error("استجابة بيئة الاختبار تجاوزت الحجم المتوقع.");
      chunks.push(part.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  let data: Record<string, unknown> | null;
  try { data = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"); }
  catch { throw new Error("استجابة بيئة ZATCA ليست بصيغة JSON صالحة."); }
  const retryAfter = response.headers.get("Retry-After");
  const retryAfterMs = retryAfter && /^\d{1,8}$/.test(retryAfter) ? Number(retryAfter) * 1000 : undefined;
  return { status: response.status, ok: response.ok, data, retryAfterMs };
}

export function requestSandbox(operation: Parameters<typeof requestTestAuthority>[1],
    body: Parameters<typeof requestTestAuthority>[2], options: Parameters<typeof requestTestAuthority>[3]) {
  return requestTestAuthority("sandbox", operation, body, options);
}
