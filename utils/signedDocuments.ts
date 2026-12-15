import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";

function decode(value: string, max: number) {
  if (typeof value !== "string" || value.length > max || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid signed document encoding");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw new Error("Noncanonical signed document encoding");
  return bytes;
}
const domain = (purpose: string, payload: Buffer) => Buffer.concat([Buffer.from("Cashi POS 1\0" + purpose + "\0"), payload]);
export function signingKey(pem: string, type: "public" | "private") {
  const key = type === "public" ? createPublicKey(pem) : createPrivateKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Ed25519 signing key required");
  return key;
}
export function signDocument(purpose: "license" | "update", payload: unknown, key: KeyObject) {
  const bytes = Buffer.from(JSON.stringify(payload));
  return bytes.toString("base64url") + "." + sign(null, domain(purpose, bytes), key).toString("base64url");
}
export function readDocument(purpose: "license" | "update", token: string, key: KeyObject, limit = 200000): any {
  if (typeof token !== "string" || token.length > limit + 100) throw new Error("Invalid signed document size");
  const [encoded, sig, extra] = token.trim().split(".");
  if (extra !== undefined) throw new Error("Invalid signed document");
  const bytes = decode(encoded, limit);
  const signature = decode(sig, 88);
  if (signature.length !== 64 || !verify(null, domain(purpose, bytes), key, signature)) throw new Error("Signature verification failed");
  return JSON.parse(bytes.toString("utf8"));
}
export const devicePattern = /^CS1-[0-9A-F]{40}$/;
export function issueLifetime(deviceId: string, customer: string, key: KeyObject) {
  if (!devicePattern.test(deviceId) || typeof customer !== "string" || !customer.trim() || customer.length > 120) throw new Error("Valid device ID and customer name required");
  const publicDer = createPublicKey(key).export({ type: "spki", format: "der" });
  const bytes = createHash("sha256").update("Cashi lifetime serial\0").update(publicDer).update(deviceId).digest();
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const id = bytes.subarray(0, 16).toString("hex");
  const serial = [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join("-");
  return signDocument("license", { schema: 1, product: "com.cashi.pos", kind: "lifetime", deviceId, serial }, key);
}
export function verifyLifetime(code: string, deviceId: string, key: KeyObject) {
  const payload = readDocument("license", code, key, 4096);
  if (payload?.schema !== 1 || payload.product !== "com.cashi.pos" || payload.kind !== "lifetime" ||
      !devicePattern.test(deviceId) || payload.deviceId !== deviceId || typeof payload.serial !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.serial)) {
    throw new Error("Activation does not authorize this device");
  }
  return { serial: payload.serial as string };
}
