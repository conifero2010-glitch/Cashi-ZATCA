import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PrintHandoffUnknown, type PrinterKind } from "./printerRouting";

export type PrintState = "pending" | "printing" | "submitted" | "failed" | "uncertain";
export type SalePrintJob = { orderId: string; orderNumber: number; kind: PrinterKind; state: PrintState; error?: string };
export type SalePrintIntent = { id: string; orderNumber: number; salePrintKinds?: PrinterKind[] };

const uncertainMessage = "تحقق من الورق وقائمة انتظار ويندوز قبل إعادة الإرسال لتجنب طباعة نسخة مكررة.";

export function salePrintQueue(directory: string, send: (job: SalePrintJob) => Promise<void>,
    canPrint: () => boolean = () => true, lane: (kind: PrinterKind) => string = kind => kind) {
  const jobs = new Map<string, SalePrintJob>();
  const pending = new Set<string>();
  const active = new Set<string>();
  const keyOf = (orderId: string, kind: PrinterKind) => {
    if (!/^[\w-]{12,128}$/.test(orderId) || !["receipt", "kitchen"].includes(kind)) throw new Error("معرّف الطباعة غير صالح.");
    return `${orderId}.${kind}.json`;
  };
  const uncertain = (job: SalePrintJob): SalePrintJob => ({ ...job, state: "uncertain", error: uncertainMessage });

  if (fs.existsSync(directory)) for (const key of fs.readdirSync(directory)) {
    if (!/^[\w-]{12,128}\.(receipt|kitchen)\.json$/.test(key)) continue;
    try {
      const job = JSON.parse(fs.readFileSync(path.join(directory, key), "utf8")) as SalePrintJob;
      if (key !== keyOf(job.orderId, job.kind) || !Number.isSafeInteger(job.orderNumber) ||
          !["pending", "printing", "submitted", "failed", "uncertain"].includes(job.state)) throw new Error("Invalid print record");
      jobs.set(key, job.state === "printing" ? uncertain(job) : job);
      if (job.state === "pending") pending.add(key);
    } catch (error) {
      // A damaged handoff record must never be treated as an unsent job.
      const match = /^(.*)\.(receipt|kitchen)\.json$/.exec(key)!;
      jobs.set(key, uncertain({ orderId: match[1], kind: match[2] as PrinterKind, orderNumber: 0, state: "uncertain" }));
      console.error("[Cashi] Cannot read print record", (error as Error).name);
    }
  }

  function persist(key: string, job: SalePrintJob) {
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, key);
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      const fd = fs.openSync(temp, "wx", 0o600);
      try { fs.writeFileSync(fd, JSON.stringify(job)); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
    jobs.set(key, job);
  }

  async function dispatch(key: string, job: SalePrintJob) {
    try { persist(key, { ...job, state: "printing", error: undefined }); }
    catch {
      jobs.set(key, { ...job, state: "failed", error: "تعذّر حفظ حالة مهمة الطباعة. تحقق من مساحة القرص وصلاحيات الملف." });
      return;
    }
    let completed: SalePrintJob;
    try {
      await send(job);
      completed = { ...job, state: "submitted", error: undefined };
    } catch (error) {
      completed = error instanceof PrintHandoffUnknown ? uncertain(job) :
        { ...job, state: "failed", error: error instanceof Error ? error.message : "تعذّرت الطباعة." };
    }
    try { persist(key, completed); }
    catch { jobs.set(key, uncertain(job)); }
  }

  let scheduled = false;
  function wake() {
    if (scheduled || !pending.size) return;
    scheduled = true;
    setImmediate(() => {
      scheduled = false;
      if (!canPrint()) return;
      const ordered = [...pending].sort((a, b) => {
        const first = jobs.get(a)!;
        const second = jobs.get(b)!;
        return first.orderNumber - second.orderNumber ||
          Number(first.kind === "kitchen") - Number(second.kind === "kitchen");
      });
      for (const key of ordered) {
        const job = jobs.get(key)!;
        const printer = lane(job.kind);
        if (active.has(printer)) continue;
        active.add(printer);
        pending.delete(key);
        void dispatch(key, job).finally(() => { active.delete(printer); wake(); });
      }
    });
  }

  return {
    enqueue(order: SalePrintIntent) {
      // A new pending job is already durable in the committed sale outbox.
      for (const kind of order.salePrintKinds ?? []) {
        const key = keyOf(order.id, kind);
        const previous = jobs.get(key);
        if (previous) {
          if (!previous.orderNumber) jobs.set(key, { ...previous, orderNumber: order.orderNumber });
          continue;
        }
        jobs.set(key, { orderId: order.id, orderNumber: order.orderNumber, kind, state: "pending" });
        pending.add(key);
      }
      wake();
    },
    wake,
    hasActive: () => active.size > 0,
    forOrders(ids: Set<string>) { return [...jobs.values()].filter(job => ids.has(job.orderId)); },
    retainOrders(ids: Set<string>) {
      for (const [key, job] of jobs) if (!ids.has(job.orderId)) {
        jobs.delete(key);
        pending.delete(key);
      }
    },
    requestReceipt(order: SalePrintIntent) {
      const key = keyOf(order.id, "receipt");
      if (jobs.has(key)) return;
      persist(key, { orderId: order.id, orderNumber: order.orderNumber, kind: "receipt", state: "pending" });
      pending.add(key);
      wake();
    },
    list(includeSubmitted = false) {
      const sorted = [...jobs.values()].sort((a, b) => b.orderNumber - a.orderNumber);
      const unresolved = sorted.filter(job => job.state !== "submitted");
      return includeSubmitted ? [...unresolved, ...sorted.filter(job => job.state === "submitted").slice(0, 20)] : unresolved;
    },
    retry(orderId: string, kind: PrinterKind, confirmed: boolean) {
      const key = keyOf(orderId, kind);
      const job = jobs.get(key);
      if (!job) throw new Error("مهمة الطباعة غير موجودة.");
      if (job.state === "uncertain" || job.state === "submitted") {
        if (!confirmed) throw new Error(uncertainMessage);
      }
      if (job.state === "printing" || job.state === "pending") return job;
      const next: SalePrintJob = { ...job, state: "pending", error: undefined };
      // Resolve the requested retry durably before it can reach the spooler.
      persist(key, next);
      pending.add(key);
      wake();
      return next;
    },
  };
}
