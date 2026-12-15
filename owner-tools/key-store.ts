import fs from "node:fs";
import path from "node:path";
import { createPublicKey } from "node:crypto";
import { devicePattern, issueLifetime, signingKey, verifyLifetime } from "../utils/signedDocuments";

export const ownerProfileName = "Cashi Key Generator";
export const keysFilename = "signing-keys.dpapi";
export const historyFilename = "license-history.dpapi";
export type OwnerKeys = { license: string; update: string };

export function validateKeys(value: unknown): OwnerKeys {
  const keys = value as OwnerKeys;
  if (!keys || typeof keys.license !== "string" || typeof keys.update !== "string" || keys.license === keys.update) {
    throw new Error("Invalid signing-key backup");
  }
  signingKey(keys.license, "private");
  signingKey(keys.update, "private");
  return { license: keys.license, update: keys.update };
}

export function issueFromStore(input: unknown, directory: string, decrypt: (encrypted: Buffer) => string) {
  if (typeof input !== "string" || input.length > 120) throw new Error("أدخل معرّف الجهاز الصحيح.");
  const deviceId = input.trim().toUpperCase();
  if (!devicePattern.test(deviceId)) throw new Error("أدخل معرّف جهاز كاشي الذي يبدأ بـ CS1-.");

  const keyFile = path.join(directory, keysFilename);
  if (!fs.existsSync(keyFile)) throw new Error("مفاتيح كاشي غير متاحة في حساب ويندوز الحالي.");
  const keys = validateKeys(JSON.parse(decrypt(fs.readFileSync(keyFile))));
  const signing = signingKey(keys.license, "private");
  const historyFile = path.join(directory, historyFilename);
  if (fs.existsSync(historyFile)) {
    const history = JSON.parse(decrypt(fs.readFileSync(historyFile)));
    if (!Array.isArray(history)) throw new Error("Invalid activation history");
    const previous = history.find(entry => entry?.deviceId === deviceId);
    if (previous) {
      verifyLifetime(previous.code, deviceId, createPublicKey(signing));
      return previous.code as string;
    }
  }
  // The Phase 6 issuer produces the same signed code for a device and key pair.
  return issueLifetime(deviceId, "Cashi", signing);
}
