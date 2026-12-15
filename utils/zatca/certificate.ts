import { X509Certificate, type KeyObject } from "node:crypto";
import { requestSandbox, type SandboxCredentials } from "./sandbox";

export function bindSandboxCertificate(data: unknown, publicKey: KeyObject, timestamp = Date.now()) {
  const input = data as Partial<SandboxCredentials> | null;
  const token = input?.binarySecurityToken;
  const secret = input?.secret;
  if (typeof token !== "string" || typeof secret !== "string" || !secret || secret.length > 2048 ||
      token.length > 16 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(token)) {
    throw new Error("بيانات شهادة الاختبار غير صالحة.");
  }
  const encoded = Buffer.from(token, "base64");
  let certificate: X509Certificate;
  try {
    try { certificate = new X509Certificate(encoded); }
    catch { certificate = new X509Certificate(Buffer.from(encoded.toString("ascii"), "base64")); }
  } catch { throw new Error("تعذّر قراءة شهادة الاختبار."); }
  if (publicKey.type !== "public" || publicKey.asymmetricKeyDetails?.namedCurve !== "secp256k1" ||
      !certificate.publicKey.equals(publicKey)) throw new Error("مفتاح شهادة الاختبار لا يطابق مفتاح وحدة الفوترة.");
  const expires = Date.parse(certificate.validTo);
  if (!Number.isFinite(expires) || expires <= timestamp || !(Date.parse(certificate.validFrom) <= timestamp)) {
    throw new Error("شهادة الاختبار خارج فترة الصلاحية.");
  }
  return { credentials: { binarySecurityToken: token, secret }, certificate, expires };
}

export async function issueSandboxProductionCertificate(requestId: unknown, compliance: SandboxCredentials, publicKey: KeyObject) {
  bindSandboxCertificate(compliance, publicKey);
  if (!(typeof requestId === "number" && Number.isSafeInteger(requestId) && requestId > 0) &&
      !(typeof requestId === "string" && /^[1-9]\d{0,23}$/.test(requestId))) {
    throw new Error("معرّف طلب شهادة المطابقة غير صالح.");
  }
  const issued = await requestSandbox("productionCsid", { compliance_request_id: String(requestId) }, { credentials: compliance });
  if (!issued.ok) throw new Error("لم تقبل بيئة الاختبار طلب شهادة الربط (" + issued.status + ").");
  return bindSandboxCertificate(issued.data, publicKey);
}

export async function renewSandboxCertificate(current: SandboxCredentials, currentKey: KeyObject,
    otp: string, nextCsr: string, nextKey: KeyObject) {
  bindSandboxCertificate(current, currentKey);
  if (currentKey.equals(nextKey)) throw new Error("استخدم زوج مفاتيح جديدًا لتجديد شهادة وحدة الفوترة.");
  const renewal = await requestSandbox("renew", { csr: nextCsr }, { otp, credentials: current });
  if (!renewal.ok) throw new Error("لم تقبل بيئة الاختبار طلب تجديد الشهادة (" + renewal.status + ").");
  return bindSandboxCertificate(renewal.data, nextKey);
}
