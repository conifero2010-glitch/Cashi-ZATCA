import crypto from "node:crypto";
import fs from "node:fs";

let signingSecret = crypto.randomBytes(32);

export function configureSigningSecret(location: string, configured?: string) {
  if (configured !== undefined) {
    if (configured.length < 32) throw new Error("CASHI_SESSION_SECRET must contain at least 32 characters");
    signingSecret = Buffer.from(configured);
    return;
  }
  try {
    fs.writeFileSync(location, crypto.randomBytes(32), { flag: "wx", mode: 0o600, flush: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const saved = fs.readFileSync(location);
  if (saved.length !== 32) throw new Error("Invalid session signing key");
  signingSecret = saved;
}

export function generateSalt(): string {
  return crypto.randomBytes(16).toString("hex");
}

export function hashWithSalt(input: string, salt: string): string {
  return "scrypt$" + crypto.scryptSync(input, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex");
}

function equal(first: string, second: string): boolean {
  const a = Buffer.from(first);
  const b = Buffer.from(second);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyCredential(input: unknown, hash?: string, salt?: string): boolean {
  if (typeof input !== "string" || !input || input.length > 256 || typeof hash !== "string") return false;
  if (hash.startsWith("scrypt$")) return !!salt && equal(hash, hashWithSalt(input, salt));
  if (!/^[a-f0-9]{64}$/.test(hash)) return false;
  const legacy = crypto.createHmac("sha256", salt || "cashi_secure_salt_2026").update(input).digest("hex");
  return equal(hash, legacy);
}

interface Session { id: string; username: string; role: string; sid: string; version: number; expiry: number }

export function generateToken(payload: Pick<Session, "id" | "username" | "role"> & { version?: number }): string {
  const data = Buffer.from(JSON.stringify({ ...payload, version: payload.version ?? 0, sid: crypto.randomUUID(), expiry: Date.now() + 12 * 60 * 60 * 1000 })).toString("base64url");
  return data + "." + crypto.createHmac("sha256", signingSecret).update(data).digest("hex");
}

export function verifyToken(token: string): Session | null {
  if (token.length > 4096) return null;
  try {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [encoded, signature] = parts;
    if (!equal(signature, crypto.createHmac("sha256", signingSecret).update(encoded).digest("hex"))) return null;
    const data = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    return typeof data.id === "string" && typeof data.sid === "string" && Number.isInteger(data.version) && Number.isFinite(data.expiry) && data.expiry > Date.now() ? data : null;
  } catch {
    return null;
  }
}

export function publicUser(user: any) {
  const { id, fullName, username, role, isActive, createdAt, updatedAt } = user;
  return { id, fullName, username, role, isActive, createdAt, updatedAt };
}
