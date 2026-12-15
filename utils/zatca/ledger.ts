import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { FiscalDraft } from "./ubl";
import type { SandboxInvoice } from "./sandbox";

const initialHash = Buffer.from(createHash("sha256").update("0").digest("hex"), "ascii").toString("base64");
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const day = 24 * 60 * 60 * 1000;
const safeUnit = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const hashPattern = /^[A-Za-z0-9+/]{43}=$/;
const entryName = /^(\d{12})\.json$/;

export type FiscalSource = Omit<FiscalDraft, "counter" | "uuid" | "previousHash"> & { sourceId: string };
export type FiscalRecord = {
  draft: FiscalSource & FiscalDraft;
  sourceDigest: string;
  signed: SandboxInvoice;
  reportingDeadline?: number;
};
type HistoryEntry = { at: number; kind: "attempt" | "retry" | "accepted" | "rejected" | "uncertain"; http?: number; codes?: string[];
  clearedInvoice?: string; nextAt?: number };
type QueueState = { entries: HistoryEntry[] };

export type FiscalOutcome =
  | { kind: "accepted"; http: number; codes: string[]; clearedInvoice?: string }
  | { kind: "rejected"; http: number; codes: string[] }
  | { kind: "retry"; http?: number; codes?: string[]; retryAfterMs?: number }
  | { kind: "uncertain"; http?: number; codes?: string[] };

function atomicWrite(filename: string, value: unknown, immutable = false) {
  const temp = filename + "." + randomUUID() + ".tmp";
  try {
    const fd = fs.openSync(temp, "wx", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    if (immutable) fs.linkSync(temp, filename);
    else fs.renameSync(temp, filename);
  } finally { fs.rmSync(temp, { force: true }); }
}

function readRegular(file: string) {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.size > 32 * 1024 * 1024) throw new Error("Invalid fiscal evidence file");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function sequence(counter: number) {
  if (!Number.isSafeInteger(counter) || counter < 1 || counter >= 1e12) throw new Error("Fiscal invoice counter exhausted");
  return String(counter).padStart(12, "0") + ".json";
}

export function invoiceBytes(base64: string) {
  if (typeof base64 !== "string" || base64.length > 8 * 1024 * 1024) throw new Error("Invalid fiscal XML length");
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length || bytes.toString("base64") !== base64) throw new Error("Fiscal XML must use canonical Base64");
  return bytes;
}

/** One writer per EGS. POS checkout cannot enter this ledger until the signing and submission services are commissioned. */
export function openFiscalLedger(directory: string, unit: string, now = Date.now) {
  if (!safeUnit.test(unit) || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(unit)) throw new Error("Invalid EGS identifier");
  const root = path.join(directory, unit.toLowerCase());
  const archive = path.join(root, "signed");
  const journal = path.join(root, "queue");
  const head = path.join(root, "head.json");
  const records = new Map<string, FiscalRecord>();
  const identifiers = new Set<string>();
  const state = new Map<string, QueueState>();
  let serial = Promise.resolve();
  let previousHash = initialHash;
  let counter = 0;
  let durableCounter = 0;
  let worker = false;

  for (const folder of [directory, root, archive, journal]) {
    fs.mkdirSync(folder, { recursive: true });
    if (!fs.lstatSync(folder).isDirectory()) throw new Error("Unsafe fiscal evidence directory");
  }
  const checkpoint = fs.existsSync(head) ? readRegular(head) as { counter: number; hash: string } : undefined;
  if (checkpoint && (!Number.isSafeInteger(checkpoint.counter) || checkpoint.counter < 1 ||
      !hashPattern.test(checkpoint.hash))) throw new Error("Invalid archived fiscal chain checkpoint");
  const saveHead = () => {
    atomicWrite(head, { counter, hash: previousHash });
    durableCounter = counter;
  };

  const readState = (name: string) => {
    const file = path.join(journal, name);
    if (!fs.existsSync(file)) return { entries: [] };
    const queue = readRegular(file) as QueueState;
    if (!Array.isArray(queue.entries) || queue.entries.some(entry =>
      !Number.isSafeInteger(entry.at) || !["attempt", "retry", "accepted", "rejected", "uncertain"].includes(entry.kind))) {
      throw new Error("Invalid fiscal queue evidence");
    }
    return queue;
  };
  const last = (id: string) => state.get(id)?.entries.at(-1);
  const push = (record: FiscalRecord, entry: HistoryEntry) => {
    const name = sequence(record.draft.counter);
    const next = { entries: [...(state.get(record.draft.sourceId)?.entries ?? []), entry] };
    atomicWrite(path.join(journal, name), next);
    state.set(record.draft.sourceId, next);
  };

  for (const name of fs.readdirSync(archive).filter(name => entryName.test(name)).sort()) {
    const envelope = readRegular(path.join(archive, name)) as { record: FiscalRecord; digest: string };
    const { record } = envelope;
    if (envelope.digest !== sha(JSON.stringify(record)) || name !== sequence(counter + 1) ||
        record.draft.counter !== counter + 1 || record.draft.previousHash !== previousHash ||
        record.signed.uuid !== record.draft.uuid || !hashPattern.test(record.signed.invoiceHash) ||
        records.has(record.draft.sourceId) || identifiers.has(record.draft.id)) throw new Error("Fiscal chain integrity failure");
    invoiceBytes(record.signed.invoice);
    records.set(record.draft.sourceId, record);
    identifiers.add(record.draft.id);
    const queue = readState(name);
    state.set(record.draft.sourceId, queue);
    if (queue.entries.at(-1)?.kind === "attempt") push(record, { at: now(), kind: "uncertain" });
    previousHash = record.signed.invoiceHash;
    counter++;
    if (checkpoint?.counter === counter && checkpoint.hash !== previousHash) throw new Error("Fiscal chain checkpoint mismatch");
  }
  for (const name of fs.readdirSync(journal).filter(name => entryName.test(name))) {
    if (!fs.existsSync(path.join(archive, name))) throw new Error("Missing archived fiscal invoice");
  }
  if (checkpoint && checkpoint.counter > counter) throw new Error("Fiscal chain was truncated");
  durableCounter = checkpoint?.counter ?? 0;
  if (counter > (checkpoint?.counter ?? 0)) saveHead();

  function issue(source: FiscalSource, sign: (draft: FiscalDraft) => Promise<SandboxInvoice>) {
    const snapshot = structuredClone(source);
    const digest = sha(JSON.stringify(snapshot));
    const operation = serial.then(async () => {
      if (!snapshot.sourceId || !snapshot.id || !Number.isFinite(Date.parse(snapshot.issuedAt))) throw new Error("Missing fiscal source identity");
      const prior = records.get(snapshot.sourceId);
      if (prior) {
        if (prior.sourceDigest !== digest) throw new Error("Fiscal source ID already has different immutable data");
        if (durableCounter < counter) saveHead();
        return structuredClone(prior);
      }
      if (identifiers.has(snapshot.id)) throw new Error("Fiscal invoice number has already been used");
      if (snapshot.type !== "invoice") {
        const original = [...records.values()].find(record => record.draft.id === snapshot.original?.number);
        if (!original || original.draft.type !== "invoice" || original.draft.profile !== snapshot.profile ||
            (original.draft.profile === "standard" && last(original.draft.sourceId)?.kind !== "accepted")) {
          throw new Error("Fiscal note requires an issued original invoice from this unit");
        }
      }
      const draft = { ...snapshot, counter: counter + 1, previousHash, uuid: randomUUID() };
      const signed = await sign(structuredClone(draft));
      if (signed.uuid !== draft.uuid || !hashPattern.test(signed.invoiceHash)) throw new Error("Signing service returned a different fiscal identity");
      invoiceBytes(signed.invoice);
      const record: FiscalRecord = { draft, sourceDigest: digest, signed: structuredClone(signed),
        ...(draft.profile === "simplified" && { reportingDeadline: Date.parse(draft.issuedAt) + day }) };
      const filename = path.join(archive, sequence(draft.counter));
      atomicWrite(filename, { record, digest: sha(JSON.stringify(record)) }, true);
      records.set(snapshot.sourceId, record);
      identifiers.add(draft.id);
      previousHash = signed.invoiceHash;
      counter = draft.counter;
      saveHead();
      return structuredClone(record);
    });
    serial = operation.then(() => {}, () => {});
    return operation;
  }

  async function submitNext(submit: (record: FiscalRecord) => Promise<FiscalOutcome>) {
    if (worker) return false;
    worker = true;
    try {
      const record = [...records.values()].find(item => last(item.draft.sourceId)?.kind !== "accepted");
      if (!record) return false;
      if (durableCounter < counter) saveHead();
      const status = last(record.draft.sourceId);
      if (status && (status.kind !== "retry" || (status.nextAt ?? 0) > now())) return false;
      push(record, { at: now(), kind: "attempt" });
      let outcome: FiscalOutcome;
      try {
        outcome = await submit(structuredClone(record));
        if (outcome.kind === "accepted" && record.draft.profile === "standard") invoiceBytes(outcome.clearedInvoice!);
      } catch { outcome = { kind: "uncertain" }; }
      const { kind, http, codes } = outcome;
      const attempts = state.get(record.draft.sourceId)!.entries.filter(entry => entry.kind === "attempt").length;
      const nextAt = kind === "retry" ? now() + Math.max(Math.min(60_000 * 2 ** Math.min(attempts - 1, 8), 30 * 60_000),
        Math.min(outcome.retryAfterMs ?? 0, day)) : undefined;
      push(record, { at: now(), kind, http,
        codes: codes?.filter(code => /^[\w.-]{1,96}$/.test(code)).slice(0, 64),
        nextAt, clearedInvoice: kind === "accepted" ? outcome.clearedInvoice : undefined });
      return true;
    } finally { worker = false; }
  }

  function customerDocument(id: string) {
    const record = records.get(id);
    if (!record || record.draft.counter > durableCounter) return undefined;
    const latest = last(id);
    if (record.draft.profile === "simplified") return structuredClone(record.signed);
    if (latest?.kind === "accepted" && latest.clearedInvoice) {
      return { ...record.signed, invoice: latest.clearedInvoice };
    }
  }

  function status() {
    return [...records.values()].map(({ draft, reportingDeadline }) => {
      const entry = last(draft.sourceId);
      return {
        id: draft.id, counter: draft.counter, profile: draft.profile,
        status: entry?.kind ?? "queued", warnings: entry?.codes ?? [],
        reportingDeadline, deadlineMissed: reportingDeadline !== undefined &&
          (entry?.kind === "accepted" ? entry.at : now()) > reportingDeadline,
      };
    });
  }
  return { issue, submitNext, customerDocument, status };
}
