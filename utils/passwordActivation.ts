import fs from "node:fs";
import path from "node:path";
import { randomUUID, scrypt, timingSafeEqual } from "node:crypto";

export const trialDurationMs = 48 * 60 * 60 * 1000;
const checkpointMs = 30_000;
const rollbackToleranceMs = 120_000;
export type PasswordVerifier = { salt: string; digest: string };
export type ActivationVerifiers = { schema: 1; trial: PasswordVerifier; lifetime: PasswordVerifier };
export type ActivationMode = "unactivated" | "trial" | "expired" | "lifetime" | "clock" | "storage";
export type ActivationStatus = { active: boolean; configured: boolean; protectedStorage: boolean;
  mode: ActivationMode; remainingMs?: number };
export class PasswordActivationError extends Error {
  constructor(public reason: "unconfigured" | "storage" | "invalid" | "expired" | "clock" | "busy") { super(reason); }
}
type Protection = { available: () => boolean; encrypt: (value: string) => Buffer; decrypt: (bytes: Buffer) => string };
type Record = { schema: 2; kind: "lifetime" } |
  { schema: 2; kind: "trial"; startedAt: number; lastSeenAt: number; expired: boolean };

function derive(password: string, verifier: PasswordVerifier) {
  return new Promise<boolean>((resolve, reject) => {
    scrypt(password, Buffer.from(verifier.salt, "hex"), 32, { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (error, key) => {
      if (error) return reject(error);
      try { resolve(timingSafeEqual(key, Buffer.from(verifier.digest, "hex"))); }
      finally { key.fill(0); }
    });
  });
}

function parse(bytes: Buffer, protection: Protection): Record {
  const data = JSON.parse(protection.decrypt(bytes));
  if (data?.schema === 2 && data.kind === "lifetime") return { schema: 2, kind: "lifetime" };
  if (data?.schema === 2 && data.kind === "trial" && Number.isSafeInteger(data.startedAt) &&
      data.startedAt > 0 && Number.isSafeInteger(data.lastSeenAt) && data.lastSeenAt >= data.startedAt &&
      data.startedAt <= Number.MAX_SAFE_INTEGER - trialDurationMs && typeof data.expired === "boolean") return data;
  throw new Error("Invalid protected activation state");
}

export function passwordActivation(directory: string, config: ActivationVerifiers | null, protection: Protection,
    clocks = { wall: Date.now, monotonic: () => performance.now() }, legacyLifetime = false) {
  const file = path.join(directory, "activation.v2.dpapi");
  let record: Record | undefined;
  let storageFault = false;
  let anchorWall = 0, anchorMonotonic = 0;
  let busy = false;

  function save(next: Record) {
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      if (!protection.available()) throw new Error("DPAPI unavailable");
      fs.mkdirSync(directory, { recursive: true });
      const fd = fs.openSync(temp, "wx", 0o600);
      try { fs.writeFileSync(fd, protection.encrypt(JSON.stringify(next))); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.renameSync(temp, file);
      record = next;
      storageFault = false;
    } catch {
      storageFault = true;
      throw new PasswordActivationError("storage");
    } finally {
      try { fs.rmSync(temp, { force: true }); } catch { /* The committed state is authoritative. */ }
    }
  }

  function load() {
    try {
      if (!protection.available()) throw new Error("DPAPI unavailable");
      record = parse(fs.readFileSync(file), protection);
      storageFault = false;
      if (record.kind === "trial") {
        anchorWall = Math.max(clocks.wall(), record.lastSeenAt);
        anchorMonotonic = clocks.monotonic();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        storageFault = false;
        if (legacyLifetime && config) {
          try { save({ schema: 2, kind: "lifetime" }); } catch { /* Recheck on the next status request. */ }
        }
      } else {
        storageFault = true;
      }
    }
  }
  load();

  function status(checkpoint = false): ActivationStatus {
    const available = protection.available();
    const flags = { configured: !!config, protectedStorage: available };
    if (!record && storageFault && available) load();
    if (record?.kind === "lifetime") return { ...flags, mode: "lifetime", active: true };
    if (!available || (!record && storageFault)) return { ...flags, mode: "storage", active: false };
    if (!record) return { ...flags, mode: "unactivated", active: false };
    const wall = clocks.wall(), monotonic = clocks.monotonic();
    const projected = anchorWall + Math.max(0, monotonic - anchorMonotonic);
    const effective = Math.floor(Math.max(wall, record.lastSeenAt, projected));
    if (wall > projected) {
      anchorWall = wall;
      anchorMonotonic = monotonic;
    }
    const clockFault = wall + rollbackToleranceMs < effective;
    const remainingMs = Math.max(0, record.startedAt + trialDurationMs - effective);
    const expired = record.expired || remainingMs === 0;
    if ((expired && !record.expired) || storageFault ||
        (!record.expired && effective > record.lastSeenAt && (checkpoint || effective - record.lastSeenAt >= checkpointMs))) {
      try { save({ ...record, lastSeenAt: effective, expired }); }
      catch { return { ...flags, mode: "storage", active: false }; }
    }
    if (expired) return { ...flags, mode: "expired", active: false };
    if (clockFault) return { ...flags, mode: "clock", active: false };
    return { ...flags, mode: "trial", active: true, remainingMs };
  }

  return {
    status,
    async activate(input: unknown) {
      if (!config) throw new PasswordActivationError("unconfigured");
      if (busy) throw new PasswordActivationError("busy");
      if (typeof input !== "string" || !input || Buffer.byteLength(input, "utf8") > 256) {
        throw new PasswordActivationError("invalid");
      }
      busy = true;
      try {
        const trial = await derive(input, config.trial);
        const lifetime = await derive(input, config.lifetime);
        if (lifetime) {
          if (record?.kind !== "lifetime") save({ schema: 2, kind: "lifetime" });
          return;
        }
        if (!trial) throw new PasswordActivationError("invalid");
        const current = status();
        if (current.mode === "lifetime" || current.mode === "trial") return;
        if (current.mode === "storage") throw new PasswordActivationError("storage");
        if (current.mode === "clock") throw new PasswordActivationError("clock");
        if (current.mode === "expired") throw new PasswordActivationError("expired");
        const startedAt = clocks.wall();
        save({ schema: 2, kind: "trial", startedAt, lastSeenAt: startedAt, expired: false });
        anchorWall = startedAt;
        anchorMonotonic = clocks.monotonic();
      } finally { busy = false; }
    },
  };
}

export type PasswordActivation = ReturnType<typeof passwordActivation>;
