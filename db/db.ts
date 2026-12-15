import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { MongoClient, type Collection } from "mongodb";
import { tagTestCommit } from "../utils/liveOperations";
import { edition, assertDatabaseEdition } from "../utils/edition";

export let DB_FILE = path.join(process.cwd(), "db.json");
export let UPLOADS_DIR = path.join(process.cwd(), "uploads");
export let BACKUPS_DIR = path.join(process.cwd(), "backups");
export let LOGS_DIR = path.join(process.cwd(), "logs");

interface CloudState { _id: string; data: any; revision?: number }
export let mongoCollection: Collection<CloudState> | null = null;
const stateId = "cashi_pos";
const schemaVersion = 1;
let cachedDB: any;
let verificationProfile: string | undefined;
let generation = 0;
let cloudRevision: number | undefined;
const generations = new WeakMap<object, number>();
let writeQueue = Promise.resolve();

export class DatabaseConflict extends Error {}

export function logError(message: string, error?: any) {
  try {
    if (!fs.existsSync(LOGS_DIR)) {
      fs.mkdirSync(LOGS_DIR, { recursive: true });
    }
    const logFile = path.join(LOGS_DIR, "error.log");
    const timestamp = new Date().toISOString();
    const errStr = error ? (error.stack || error.message || String(error)) : "";
    const logMessage = `[${timestamp}] ERROR: ${message}\n${errStr}\n----------------------------------------\n`;
    fs.appendFileSync(logFile, logMessage, "utf-8");
  } catch (e) {
    console.error("Failed to write to log file:", e);
  }
}

function getInitialData(): any {
  return {
    settings: null,
    users: [],
    categories: [],
    products: [],
    restaurant_tables: [],
    orders: [],
    held_orders: [],
    shifts: [],
    customers: [
      { id: "cust-1", name: "عميل نقدي افتراضي", phone: "", email: "", points: 0,
        loyaltyPoints: 0, creditBalance: 0, totalSpent: 0, visitsCount: 0, notes: "",
        createdAt: new Date().toISOString() }
    ],
    customer_ledger: [],
    inventory_items: [],
    inventory_transactions: [],
    suppliers: [],
    purchase_orders: [],
    expenses: [],
    recipes: [],
    print_jobs: [],
    audit_logs: [],
    salesChannels: [
      { id: "in-store", name: "بيع من المحل (صالة)", defaultMarkupPercent: 0, isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      { id: "takeaway", name: "سفري / محلي استلام", defaultMarkupPercent: 0, isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      { id: "hungerstation", name: "هنقرستيشن 🛵", defaultMarkupPercent: 15, isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      { id: "jahez", name: "جاهز 🛵", defaultMarkupPercent: 15, isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      { id: "toyou", name: "تويو 🛵", defaultMarkupPercent: 15, isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      { id: "ninja", name: "نينجا 🛵", defaultMarkupPercent: 15, isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      { id: "keeta", name: "كيتا 🛵", defaultMarkupPercent: 15, isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
    ],
    channelItemPrices: [],
    priceAuditLog: []
  };
}

export function freshDatabase(profile?: string) {
  return { ...getInitialData(), _schemaVersion: schemaVersion, _verificationProfile: profile,
    ...(edition.id === "zatca" && { _cashiEdition: edition.id }) };
}


export function checkDatabase(data: any) {
  if (!data || typeof data !== "object" ||
      !["users", "orders", "shifts", "products", "categories"].every(key => Array.isArray(data[key]))) {
    throw new Error("Invalid database structure");
  }
  if (data._schemaVersion !== undefined &&
      (!Number.isInteger(data._schemaVersion) || data._schemaVersion < 0 || data._schemaVersion > schemaVersion)) {
    throw new Error("Unsupported database schema version");
  }
  assertDatabaseEdition(data);
  return data;
}

function atomicWrite(filename: string, contents: string) {
  const temp = filename + "." + randomUUID() + ".tmp";
  let fd: number | undefined;
  try {
    fd = fs.openSync(temp, "wx", 0o600);
    fs.writeFileSync(fd, contents, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, filename);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temp, { force: true });
  }
}

export function verifiedBackup(data: any, label: string, source?: string) {
  checkDatabase(data);
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  const filename = path.join(BACKUPS_DIR, label + "_" + new Date().toISOString().replace(/[:.]/g, "-") + "_" + randomUUID() + ".json");
  const contents = source ?? JSON.stringify(data, null, 2);
  atomicWrite(filename, contents);
  const saved = fs.readFileSync(filename, "utf8");
  if (saved !== contents) throw new Error("Backup verification failed");
  checkDatabase(JSON.parse(saved));
  return filename;
}

export function migrateDatabase(data: any) {
  checkDatabase(data);
  if (data._schemaVersion === schemaVersion) return data;
  const migrated = structuredClone(data);
  for (const key of ["restaurant_tables", "held_orders", "customers", "customer_ledger", "inventory_items", "inventory_transactions", "suppliers", "purchase_orders", "expenses", "recipes", "print_jobs", "audit_logs", "channelItemPrices", "priceAuditLog"] as const) {
    migrated[key] ??= [];
    if (!Array.isArray(migrated[key])) throw new Error("Invalid database collection: " + key);
  }
  migrated.salesChannels ??= getInitialData().salesChannels;
  if (!Array.isArray(migrated.salesChannels)) throw new Error("Invalid database collection: salesChannels");
  migrated._schemaVersion = schemaVersion;
  appendAuditLog(migrated, "database.migrate", "system", "System", "Add missing collections", { before: data._schemaVersion ?? 0, after: schemaVersion });
  return migrated;
}

function loadLocalDB() {
  if (!fs.existsSync(DB_FILE)) {
    if (fs.existsSync(BACKUPS_DIR) && fs.readdirSync(BACKUPS_DIR).some(file => file.endsWith(".json"))) {
      throw new Error("Database file is missing. Restore the verified backup before restarting Cashi.");
    }
    const data = freshDatabase(verificationProfile);
    atomicWrite(DB_FILE, JSON.stringify(data, null, 2));
    return data;
  }
  const raw = fs.readFileSync(DB_FILE, "utf8");
  const data = checkDatabase(JSON.parse(raw));
  if (data._verificationProfile !== verificationProfile) {
    throw new Error("Database is not assigned to this Cashi profile");
  }
  const migrated = migrateDatabase(data);
  if (migrated !== data) {
    verifiedBackup(data, "pre_migration", raw);
    atomicWrite(DB_FILE, JSON.stringify(migrated, null, 2));
  }
  return migrated;
}

export async function initCloudDB() {
  const uri = verificationProfile || edition.id === "zatca" ? undefined : process.env.MONGODB_URI;
  if (!uri) {
    if (verificationProfile) mongoCollection = null;
    cachedDB ??= loadLocalDB();
    return;
  }
  const client = new MongoClient(uri);
  try {
    await client.connect();
    const collection = client.db(process.env.MONGODB_DB || "cashi_db").collection<CloudState>("cashi_pos_state");
    let document = await collection.findOne({ _id: stateId });
    if (!document) {
      const initial = loadLocalDB();
      await collection.updateOne({ _id: stateId }, { $setOnInsert: { data: initial, revision: 0 } }, { upsert: true, writeConcern: { w: "majority", j: true } });
      document = await collection.findOne({ _id: stateId });
    }
    if (!document) throw new Error("Cloud database unavailable");
    cachedDB = checkDatabase(document.data);
    cloudRevision = document.revision;
    mongoCollection = collection;
    const migrated = migrateDatabase(cachedDB);
    if (migrated !== cachedDB) {
      const current = readDB();
      verifiedBackup(current, "pre_cloud_migration");
      await writeDB(migrated, current);
    }
  } catch (error) {
    await client.close();
    mongoCollection = null;
    cachedDB = undefined;
    throw error;
  }
}

export function readDB() {
  cachedDB ??= loadLocalDB();
  const snapshot = structuredClone(cachedDB);
  generations.set(snapshot, generation);
  return snapshot;
}

export async function writeDB(data: any, basedOn = data) {
  const expectedGeneration = generations.get(basedOn);
  const next = structuredClone(checkDatabase(data));
  tagTestCommit(cachedDB, next);
  next._syncRevision = (cachedDB?._syncRevision ?? 0) + 1;
  next._lastCommittedAt = new Date().toISOString();
  const commit = () => {
    cachedDB = next;
    generation++;
  };
  if (!mongoCollection) {
    if (expectedGeneration !== generation) throw new DatabaseConflict("Database state changed");
    atomicWrite(DB_FILE, JSON.stringify(next, null, 2));
    commit();
    return;
  }
  const collection = mongoCollection;
  const queued = writeQueue.then(async () => {
    if (expectedGeneration !== generation) throw new DatabaseConflict("Database state changed");
    const revision = (cloudRevision ?? 0) + 1;
    const currentRevision = cloudRevision ?? { $exists: false };
    const result = await collection.updateOne(
      { _id: stateId, revision: currentRevision },
      { $set: { data: next, revision } },
      { writeConcern: { w: "majority", j: true } }
    );
    if (!result.matchedCount) {
      const current = await collection.findOne({ _id: stateId });
      if (!current) throw new Error("Cloud database state disappeared");
      cachedDB = checkDatabase(current.data);
      cloudRevision = current.revision;
      generation++;
      throw new DatabaseConflict("Cloud database state changed");
    }
    cloudRevision = revision;
    commit();
  });
  writeQueue = queued.catch(() => {});
  await queued;
}

export function appendAuditLog(db: any, action: string, userId: string, userName: string, details: string, values?: { entityId?: string; before?: unknown; after?: unknown }) {
  (db.audit_logs ??= []).push({ id: randomUUID(), action, userId, userName, details, createdAt: new Date().toISOString(), ...values });
}

export async function writeAuditLog(action: string, userId: string, userName: string, details: string) {
  const db = readDB();
  appendAuditLog(db, action, userId, userName, details);
  await writeDB(db);
}

export function runDatabaseBackup() {
  try {
    verifiedBackup(readDB(), "automatic");
  } catch (error) {
    logError("Automatic backup failed", error);
  }
}

export function setDBPath(dbPath: string, verificationId?: string) {
  const existing = fs.lstatSync(dbPath, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile() || existing.nlink !== 1) throw new Error("Unsafe Cashi database path");
  }
  verificationProfile = verificationId;
  DB_FILE = path.resolve(dbPath);
  const dir = path.dirname(DB_FILE);
  UPLOADS_DIR = path.join(dir, "uploads");
  BACKUPS_DIR = path.join(dir, "backups");
  LOGS_DIR = path.join(dir, "logs");
  for (const folder of [dir, UPLOADS_DIR, BACKUPS_DIR, LOGS_DIR]) fs.mkdirSync(folder, { recursive: true });
  cachedDB = undefined;
  generation++;
}
