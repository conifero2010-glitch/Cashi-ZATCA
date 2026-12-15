import { createPublicKey } from "node:crypto";
import { signingKey } from "../utils/signedDocuments";

export function publicTrustConfiguration(value: unknown, input: unknown) {
  if (typeof input !== "string" || input.length > 300) throw new Error("رابط التحديث غير صالح.");
  const manifestUrl = input.trim();
  if (manifestUrl && !/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases\/latest\/download\/cashi-update\.signed$/.test(manifestUrl)) {
    throw new Error("أدخل رابط بيان GitHub Releases العام، أو اترك الحقل فارغاً.");
  }
  const keys = value as { license?: string; update?: string };
  if (!keys || typeof keys.license !== "string" || typeof keys.update !== "string") throw new Error("تعذّرت قراءة مفاتيح التوقيع الحالية.");
  const publicPem = (key: string) => createPublicKey(signingKey(key, "private")).export({ format: "pem", type: "spki" }).toString();
  const licensePublicKey = publicPem(keys.license);
  const updatePublicKey = publicPem(keys.update);
  if (licensePublicKey === updatePublicKey) throw new Error("يجب أن يكون مفتاح التفعيل مختلفاً عن مفتاح التحديث.");
  return { licensePublicKey, updatePublicKey, manifestUrl };
}
