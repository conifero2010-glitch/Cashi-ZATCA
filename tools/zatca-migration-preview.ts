import { createHash } from "node:crypto";
import fs from "node:fs";
import { checkDatabase } from "../db/db";
import { assertDatabaseEdition } from "../utils/edition";
import { money } from "../utils/financials";
import { maintenanceBlocker } from "../utils/maintenance";

const sha256 = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");

function inspectStandardBackup(bytes: Buffer, expectedHash: string) {
  const hash = sha256(bytes);
  if (hash !== expectedHash.toLowerCase() || !/^[a-f0-9]{64}$/.test(hash)) {
    throw new Error("Backup does not match the supplied SHA-256");
  }
  const envelope = JSON.parse(bytes.toString("utf8"));
  const db = envelope?.format === "cashi-snapshot-1" ? (() => {
    if (typeof envelope.payload !== "string" || sha256(envelope.payload) !== envelope.sha256) {
      throw new Error("Invalid Cashi snapshot checksum");
    }
    return JSON.parse(envelope.payload);
  })() : envelope?.app === "cashi-pos" ? envelope.data : undefined;
  checkDatabase(db);
  assertDatabaseEdition(db, "standard");
  if (db._verificationProfile || db.liveOperations?.phase === "testing" ||
      db.orders.some((order: any) => order._testingSession || order.fiscalUuid || order.fiscalReceiptId || order.zatcaStatus)) {
    throw new Error("Use a verified production Standard backup without test or fiscal records");
  }
  const blocked = maintenanceBlocker(db);
  if (blocked) throw new Error(blocked);
  const historical = new Set(["completed", "partially_refunded", "refunded"]);
  const expectedRefunds = new Map<string, number>();
  const count = { invoiceCount: 0, refundCount: 0, grossMinor: 0, vatMinor: 0, refundedMinor: 0 };
  for (const order of db.orders) {
    if (!historical.has(order.status)) throw new Error("A historical order requires manual classification");
    const gross = money(order.total);
    const vat = money(order.taxAmount);
    const refunded = money(order.refundedAmount ?? 0);
    if (gross === null || vat === null || refunded === null || vat > gross || refunded > gross ||
        typeof order.id !== "string" || !order.id || expectedRefunds.has(order.id)) {
      throw new Error("Historical invoice values require reconciliation");
    }
    expectedRefunds.set(order.id, refunded);
    count.invoiceCount++;
    count.grossMinor += gross;
    count.vatMinor += vat;
    count.refundedMinor += refunded;
  }
  const refunds = db.refunds ?? [];
  const refundIds = new Set<string>();
  for (const refund of refunds) {
    const amount = money(refund.amount);
    const remaining = expectedRefunds.get(refund.orderId);
    if (amount === null || remaining === undefined || amount > remaining || typeof refund.id !== "string" || refundIds.has(refund.id)) {
      throw new Error("Historical refund references require reconciliation");
    }
    refundIds.add(refund.id);
    expectedRefunds.set(refund.orderId, remaining - amount);
  }
  if (![count.grossMinor, count.vatMinor, count.refundedMinor].every(Number.isSafeInteger) ||
      [...expectedRefunds.values()].some(value => value !== 0)) throw new Error("Recorded refunds do not tie to invoice refund totals");
  count.refundCount = refunds.length;
  return { db, report: { sha256: hash, currency: db.settings?.currency ?? "SAR", ...count,
    netAfterRefundsMinor: count.grossMinor - count.refundedMinor } };
}

export function previewStandardMigration(bytes: Buffer, expectedHash: string) {
  return inspectStandardBackup(bytes, expectedHash).report;
}

export function stageStandardMigration(bytes: Buffer, expectedHash: string, now = Date.now) {
  const { db, report } = inspectStandardBackup(bytes, expectedHash);
  if (db._cashiMigration || db.zatcaSettings || db.fiscalLedger) throw new Error("Backup contains prior fiscal migration state");
  db._cashiEdition = "zatca";
  db._cashiMigration = { origin: "standard", report, stagedAt: new Date(now()).toISOString() };
  for (const order of db.orders) {
    order._cashiHistorical = true;
    delete order.salePrintKinds;
  }
  // The destination owns these configurations and never replays external actions.
  db.print_jobs = [];
  db.revoked_sessions = [];
  if (db.settings) {
    for (const key of ["cloudApiUrl", "cloudAuthToken", "backupLocation", "backupRetention"]) delete db.settings[key];
    db.settings.cloudSyncEnabled = false;
  }
  const payload = JSON.stringify(db);
  return { format: "cashi-snapshot-1", sha256: sha256(payload), payload };
}

if (process.argv[1]?.endsWith("zatca-migration-preview.ts")) {
  const [, , filename, checksum, flag, destination] = process.argv;
  try {
    if (!filename || !checksum || !(process.argv.length === 4 || process.argv.length === 6 && flag === "--stage" && destination?.endsWith(".cashi"))) {
      throw new Error("Usage: tsx tools/zatca-migration-preview.ts <backup> <sha256> [--stage <new file.cashi>]");
    }
    const info = fs.lstatSync(filename);
    if (!info.isFile() || info.size > 256 * 1024 * 1024) throw new Error("Expected an ordinary backup file no larger than 256 MiB");
    const bytes = fs.readFileSync(filename);
    console.log(JSON.stringify(previewStandardMigration(bytes, checksum), null, 2));
    if (destination) {
      const staged = JSON.stringify(stageStandardMigration(bytes, checksum));
      const fd = fs.openSync(destination, "wx", 0o600);
      try { fs.writeFileSync(fd, staged, "utf8"); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      if (fs.readFileSync(destination, "utf8") !== staged) throw new Error("Staged migration failed its read-back verification");
    }
  } catch (error) {
    console.error(error instanceof Error && !(error instanceof SyntaxError) ? error.message : "Invalid backup JSON");
    process.exitCode = 1;
  }
}
