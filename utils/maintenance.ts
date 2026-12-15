import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { BACKUPS_DIR, checkDatabase, readDB } from "../db/db";
import { businessDate, businessTimeZone } from "./businessDate";
import { edition } from "./edition";

const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const snapshotPrefix = edition.id === "zatca" ? "cashi-zatca-" : "cashi-";
const allowedFile = new RegExp("^" + snapshotPrefix + "(daily|manual|before-update|before-restore|before-live)-[0-9a-z.-]+\\.json$", "i");

export function maintenanceBlocker(db: any): string | null {
  if (db.shifts.some((shift: any) => shift.status === "open")) return "Close all shifts before proceeding";
  if (db.held_orders?.length) return "Resolve held orders before proceeding";
  if (db.sync_reconciliation?.some((entry: any) => entry.status === "pending")) return "Resolve pending financial reconciliation before proceeding";
  return null;
}

export function backupConfig(db: any) {
  return {
    location: edition.id === "standard" && !db._verificationProfile && typeof db.settings?.backupLocation === "string" ? db.settings.backupLocation : BACKUPS_DIR,
    retention: Number.isSafeInteger(db.settings?.backupRetention) && db.settings.backupRetention >= 7 && db.settings.backupRetention <= 365 ? db.settings.backupRetention : 30,
  };
}

export function validateBackupLocation(location: string) {
  if (!path.isAbsolute(location) || location.startsWith("\\\\") || location.startsWith("//") || location.includes("\0")) {
    throw new Error("Select an absolute backup directory on a local drive");
  }
  const resolved = path.resolve(location);
  fs.mkdirSync(resolved, { recursive: true });
  if (fs.realpathSync(resolved).toLowerCase() !== resolved.toLowerCase()) throw new Error("Backup location must be a real directory");
  return resolved;
}

export function backupHistory(db: any) {
  const directory = validateBackupLocation(backupConfig(db).location);
  return fs.readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isFile() && allowedFile.test(entry.name)).map(entry => {
    const file = path.join(directory, entry.name);
    const stat = fs.statSync(file);
    return { id: entry.name, size: stat.size, time: stat.mtime.toISOString() };
  }).sort((a, b) => b.time.localeCompare(a.time));
}

export function verifySnapshot(file: string) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) throw new Error("Snapshot must be a local file");
  const bytes = fs.readFileSync(file);
  return parseSnapshot(JSON.parse(bytes.toString("utf8")));
}

export function parseSnapshot(envelope: any) {
  if (envelope.format !== "cashi-snapshot-1" || typeof envelope.payload !== "string" ||
      envelope.sha256 !== digest(envelope.payload)) throw new Error("Snapshot checksum mismatch");
  const db = checkDatabase(JSON.parse(envelope.payload));
  return { db, sha256: envelope.sha256 };
}

export function createSnapshot(db: any, purpose: "daily" | "manual" | "before-update" | "before-restore" | "before-live") {
  const directory = validateBackupLocation(backupConfig(db).location);
  const day = businessDate(new Date(), businessTimeZone(db));
  const id = purpose === "daily" ? snapshotPrefix + "daily-" + day + ".json" :
    snapshotPrefix + purpose + "-" + Date.now() + "-" + randomUUID() + ".json";
  const file = path.join(directory, id);
  if (purpose === "daily" && fs.existsSync(file)) {
    return { id, sha256: verifySnapshot(file).sha256 };
  }
  const tmp = path.join(directory, "." + randomUUID() + ".tmp");
  const payload = JSON.stringify(checkDatabase(db));
  const sha256 = digest(payload);
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify({ format: "cashi-snapshot-1", sha256, payload }), "utf8");
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (verifySnapshot(tmp).sha256 !== sha256) throw new Error("Snapshot verification failed");
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  if (purpose === "daily") for (const old of backupHistory(db).filter(row => row.id.startsWith(snapshotPrefix + "daily-")).slice(backupConfig(db).retention)) {
    fs.unlinkSync(path.join(directory, old.id));
  }
  return { id, sha256 };
}

export function namedSnapshot(id: string) {
  if (!allowedFile.test(id)) throw new Error("Unknown snapshot");
  return path.join(validateBackupLocation(backupConfig(readDB()).location), id);
}
