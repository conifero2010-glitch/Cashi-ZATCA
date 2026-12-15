import fs from "node:fs";
import path from "node:path";
import { createHash, createPrivateKey, createPublicKey, randomUUID } from "node:crypto";
import { bindSandboxCertificate } from "./certificate";
import { generateSimulationCsr } from "./simulation-csr";
import { requestTestAuthority, type SandboxCredentials, type SandboxInvoice } from "./sandbox";
import { zatcaSdkSigner, type ZatcaSdk } from "./sdk";
import type { ZatcaSettings } from "./settings";
import { invoiceBytes, openFiscalLedger, type FiscalSource } from "./ledger";
import { startFiscalQueue, testAuthoritySubmission } from "./submit";
import { checkoutFiscalSource } from "./checkout";

type Protection = { available(): boolean; encrypt(value: string): Buffer; decrypt(bytes: Buffer): string };
type Enrollment = {
  environment: "simulation";
  settings: ZatcaSettings;
  registration: string;
  started: string;
  serial: string;
  privateKey: string;
  csr: string;
  stage: "prepared" | "compliance" | "ready";
  credentials?: SandboxCredentials;
  requestId?: string;
  expires?: number;
  fingerprint?: string;
  complianceChecks: number;
  submissionStarted?: string;
};

const variants = [
  ["simplified", "invoice"], ["standard", "invoice"], ["simplified", "credit"],
  ["standard", "credit"], ["simplified", "debit"], ["standard", "debit"],
] as const;

const initialHash = Buffer.from(createHash("sha256").update("0").digest("hex"), "ascii").toString("base64");

function testDraft(record: Enrollment, index: number): FiscalSource {
  const [profile, type] = variants[index];
  const { vatNumber, legalName, street, building, district, city, postalCode } = record.settings;
  const supplier = { vatNumber, legalName, street, building, district, city, postalCode,
    registration: { scheme: "CRN" as const, number: record.registration } };
  const id = "SIM-" + record.serial.slice(0, 8) + "-" + profile + "-" + type;
  return {
    id, sourceId: id, issuedAt: record.started, profile, type, supplier,
    buyer: profile === "standard" ? { ...supplier, registration: undefined, legalName: "Simulation Test Buyer",
      vatNumber: vatNumber === "399999999800003" ? "399999999700003" : "399999999800003" } : undefined,
    deliveryDate: profile === "standard" ? record.started.slice(0, 10) : undefined,
    original: type === "invoice" ? undefined : {
      number: "SIM-" + record.serial.slice(0, 8) + "-" + profile + "-invoice", reason: "Simulation synthetic adjustment",
    },
    lines: [{ name: "Simulation sample item", quantity: 2, unitNetMinor: 1000, netMinor: 2000, vatMinor: 300 }],
    totals: { netMinor: 2000, vatMinor: 300, grossMinor: 2300 },
  };
}

export function simulationEnrollment(directory: string, sdk: ZatcaSdk, protection: Protection) {
  const vault = path.join(directory, "zatca-simulation.dpapi");
  const prefix = "com.cashi.pos.zatca/simulation/v1\0";
  let working = false;
  let worker: ReturnType<typeof startFiscalQueue> | undefined;
  let labLedger: ReturnType<typeof openFiscalLedger> | undefined;
  function load(): Enrollment | undefined {
    const info = fs.lstatSync(vault, { throwIfNoEntry: false });
    if (!info) return;
    if (!info.isFile() || info.nlink !== 1 || info.size > 128 * 1024 || !protection.available()) {
      throw new Error("تعذّر فتح مخزن شهادات المحاكاة المحمي.");
    }
    const data = protection.decrypt(fs.readFileSync(vault));
    if (!data.startsWith(prefix)) throw new Error("مخزن الشهادات يخص بيئة مختلفة.");
    const record = JSON.parse(data.slice(prefix.length)) as Enrollment;
    if (record.environment !== "simulation" || record.settings.environment !== "simulation" ||
        !["prepared", "compliance", "ready"].includes(record.stage)) throw new Error("مخزن شهادات المحاكاة غير صالح.");
    return record;
  }
  function save(record: Enrollment) {
    if (!protection.available()) throw new Error("حماية مفاتيح ويندوز غير متاحة.");
    const temp = vault + "." + randomUUID() + ".tmp";
    try {
      const fd = fs.openSync(temp, "wx", 0o600);
      try { fs.writeFileSync(fd, protection.encrypt(prefix + JSON.stringify(record))); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.renameSync(temp, vault);
    } finally { fs.rmSync(temp, { force: true }); }
  }
  function status() {
    const record = load();
    return { available: protection.available(), stage: record?.stage ?? "unconfigured",
      unitId: record?.settings.unitId, expires: record?.expires, fingerprint: record?.fingerprint,
      complianceChecks: record?.complianceChecks ?? 0, busy: working,
      submissionStarted: !!record?.submissionStarted, submissions: labLedger?.status() ?? [] };
  }
  async function exclusive<T>(fn: () => Promise<T>) {
    if (working) throw new Error("تجري عملية شهادة المحاكاة بالفعل.");
    working = true;
    try { return await fn(); } finally { working = false; }
  }
  function binding(record: Enrollment) {
    const publicKey = createPublicKey(createPrivateKey(record.privateKey));
    return { ...bindSandboxCertificate(record.credentials, publicKey), publicKey };
  }
  function attach(record: Enrollment, stage: "compliance" | "ready", data: unknown) {
    const verified = bindSandboxCertificate(data, createPublicKey(createPrivateKey(record.privateKey)));
    return { ...record, stage, credentials: verified.credentials, expires: verified.expires, fingerprint: verified.certificate.fingerprint256 };
  }
  function requestId(value: unknown) {
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ||
        typeof value === "string" && /^[1-9]\d{0,23}$/.test(value)) return String(value);
    throw new Error("معرّف طلب المطابقة غير صالح.");
  }
  async function onboard(settings: ZatcaSettings, registration: string, otp: string) {
    return exclusive(async () => {
      if (settings.environment !== "simulation" || !/^\d{10}$/.test(registration) || !/^\d{6}$/.test(otp)) {
        throw new Error("اختر المحاكاة وأدخل رقم سجل تجاري من 10 أرقام ورمز محاكاة من 6 أرقام.");
      }
      let record = load();
      if (record?.stage === "ready") throw new Error("الوحدة مرتبطة بالفعل. استخدم خيار تجديد الشهادة.");
      if (record && (JSON.stringify(record.settings) !== JSON.stringify(settings) || record.registration !== registration)) {
        throw new Error("استخدم بيانات الوحدة المحفوظة قبل متابعة الربط.");
      }
      if (!record) {
        const csr = await generateSimulationCsr(sdk, settings);
        record = { environment: "simulation", settings, registration, started: new Date().toISOString(), serial: csr.serial,
          privateKey: csr.privateKey, csr: csr.csr, stage: "prepared", complianceChecks: 0 };
        save(record);
      }
      if (record.stage === "prepared") {
        const response = await requestTestAuthority("simulation", "compliance", { csr: record.csr }, { otp });
        if (!response.ok) throw new Error("رفضت المحاكاة طلب شهادة المطابقة (" + response.status + ").");
        record = { ...attach(record, "compliance", response.data), requestId: requestId(response.data?.requestID) };
        save(record);
      }
      return status();
    });
  }
  async function complete() {
    return exclusive(async () => {
      const record = load();
      if (!record || record.stage !== "compliance" || !record.requestId) throw new Error("اطلب شهادة المطابقة أولًا.");
      const current = binding(record);
      const sign = zatcaSdkSigner(sdk, { certificate: current.certificate, privateKey: record.privateKey }).sign;
      if (!/^[a-f0-9-]{36}$/.test(record.serial)) throw new Error("معرّف المحاكاة غير صالح.");
      const pathToProof = path.join(directory, "zatca-simulation-compliance", record.serial);
      fs.mkdirSync(pathToProof, { recursive: true });
      let previousHash = initialHash;
      for (let i = 0; i < variants.length; i++) {
        const source = testDraft(record, i);
        const filename = path.join(pathToProof, String(i + 1) + ".json");
        let item: SandboxInvoice;
        if (fs.existsSync(filename)) {
          const saved = JSON.parse(fs.readFileSync(filename, "utf8"));
          if (saved.previousHash !== previousHash) throw new Error("تسلسل مستندات المطابقة غير صالح.");
          item = saved.item;
          invoiceBytes(item.invoice);
          if (!/^[A-Za-z0-9+/]{43}=$/.test(item.invoiceHash)) throw new Error("بصمة مستند المطابقة غير صالحة.");
        } else {
          if (i < record.complianceChecks) throw new Error("مستند مطابقة سابق مفقود.");
          item = await sign({ ...source, uuid: randomUUID(), counter: i + 1, previousHash });
          const fd = fs.openSync(filename, "wx", 0o600);
          try { fs.writeFileSync(fd, JSON.stringify({ previousHash, item })); fs.fsyncSync(fd); }
          finally { fs.closeSync(fd); }
        }
        previousHash = item.invoiceHash;
        if (i < record.complianceChecks) continue;
        const response = await requestTestAuthority("simulation", "complianceInvoice", item, { credentials: current.credentials });
        const report = response.data?.validationResults as { status?: unknown } | undefined;
        if (![200, 202].includes(response.status) || !["PASS", "WARNING"].includes(String(report?.status))) {
          throw new Error("لم تجتز الفاتورة الاصطناعية اختبار المطابقة رقم " + (i + 1) + " (" + response.status + ").");
        }
        record.complianceChecks = i + 1;
        save(record);
      }
      const response = await requestTestAuthority("simulation", "productionCsid",
        { compliance_request_id: record.requestId }, { credentials: current.credentials });
      if (!response.ok) throw new Error("لم تقبل المحاكاة طلب شهادة الربط (" + response.status + ").");
      save(attach(record, "ready", response.data));
      return status();
    });
  }
  async function renew(otp: string) {
    return exclusive(async () => {
      const record = load();
      if (!record || record.stage !== "ready" || !/^\d{6}$/.test(otp)) throw new Error("يلزم وجود شهادة محاكاة ورمز تجديد صالح.");
      if (record.submissionStarted && (!labLedger || labLedger.status().some(item => item.status !== "accepted"))) {
        throw new Error("تحقق من تسوية مستندات المحاكاة قبل تجديد الشهادة.");
      }
      const old = binding(record);
      const next = await generateSimulationCsr(sdk, record.settings, record.serial);
      const response = await requestTestAuthority("simulation", "renew", { csr: next.csr }, { credentials: old.credentials, otp });
      if (!response.ok) throw new Error("لم تقبل المحاكاة تجديد الشهادة (" + response.status + ").");
      const replacement = attach({ ...record, privateKey: next.privateKey, csr: next.csr }, "ready", response.data);
      await worker?.stop();
      worker = undefined;
      save(replacement);
      return status();
    });
  }

  async function testSubmission() {
    return exclusive(async () => {
      const record = load();
      if (!record || record.stage !== "ready") throw new Error("يلزم إصدار شهادة ربط محاكاة مطابقة لمفتاح الوحدة.");
      if (worker) { worker.wake(); return status(); }
      const current = binding(record);
      const signer = zatcaSdkSigner(sdk, { certificate: current.certificate, privateKey: record.privateKey });
      const submit = testAuthoritySubmission("simulation", current.credentials, current.publicKey, signer.verifyCleared);
      labLedger ??= openFiscalLedger(path.join(directory, "zatca-simulation-fiscal-lab"), record.serial);
      if (!record.submissionStarted) {
        record.submissionStarted = new Date().toISOString();
        save(record);
      }
      for (const index of [0, 1]) {
        const template = testDraft({ ...record, started: record.submissionStarted }, index);
        const id = template.id.replace("SIM-", "SUBMIT-SIM-");
        const draft = checkoutFiscalSource({ id, orderNumber: index + 1, status: "completed", createdAt: record.submissionStarted,
          total: 23, taxAmount: 3, items: [{ productNameSnapshot: "Simulation sample item", quantity: 2,
            netMinorSnapshot: 2000, taxMinorSnapshot: 300, taxRateSnapshot: 15 }], payments: [{ method: index ? "card" : "cash", amount: 23 }] },
        id, "SAR", template.supplier, template.buyer);
        await labLedger.issue(draft, signer.sign);
      }
      worker = startFiscalQueue(labLedger, submit, () => console.error("Cashi: Simulation submission queue storage error"));
      return status();
    });
  }
  return { status, onboard, complete, renew, testSubmission };
}
