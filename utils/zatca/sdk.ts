import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { invoiceBytes, type FiscalRecord } from "./ledger";
import { unsignedInvoice, type FiscalDraft } from "./ubl";
import type { SandboxInvoice } from "./sandbox";

const run = promisify(execFile);
export type ZatcaSdk = { java: string; jar: string; configuration: string; scratch: string };
export type UnitSigner = { certificate: X509Certificate; privateKey: string };
const sdkRelease = "238-R3.4.9";

function validateSigner(signer: UnitSigner) {
  const key = createPrivateKey(signer.privateKey);
  if (key.asymmetricKeyDetails?.namedCurve !== "secp256k1" || !signer.certificate.checkPrivateKey(key)) {
    throw new Error("مفتاح توقيع المستند لا يطابق الشهادة.");
  }
  const now = Date.now();
  if (!(Date.parse(signer.certificate.validFrom) <= now && now < Date.parse(signer.certificate.validTo))) {
    throw new Error("شهادة توقيع المستند خارج فترة الصلاحية.");
  }
  return key;
}

export function zatcaSdkSigner(sdk: ZatcaSdk, signer: UnitSigner) {
  validateSigner(signer);
  async function processInvoice(draft: FiscalDraft, cleared?: Buffer): Promise<SandboxInvoice> {
    const key = validateSigner(signer);
    if (!path.isAbsolute(sdk.java) || !path.isAbsolute(sdk.jar)
        || path.basename(sdk.jar) !== "zatca-einvoicing-sdk-" + sdkRelease + ".jar") throw new Error("مسار SDK غير صالح.");
    fs.mkdirSync(sdk.scratch, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(sdk.scratch).isDirectory()) throw new Error("مجلد تشغيل SDK غير صالح.");
    const work = fs.mkdtempSync(path.join(sdk.scratch, "zatca-"));
    const file = (name: string) => path.join(work, name);
    const paths = ["input.xml", "signed.xml", "request.json", "sdk.json", "previous.txt", "key.b64", "cert.b64"];
    const configFile = file("sdk.json");
    const args = ["-Djdk.module.illegalAccess=deny", "-Dfile.encoding=UTF-8", "-jar", sdk.jar, "--globalVersion", sdkRelease];
    const execute = async (step: string, ...flags: string[]) => {
      try {
        const result = await run(sdk.java, [...args, ...flags], { cwd: work,
          env: { ...process.env, SDK_CONFIG: configFile, FATOORA_HOME: path.dirname(sdk.jar) },
          encoding: "utf8", windowsHide: true, timeout: 120_000, maxBuffer: 1024 * 1024 });
        return result.stdout + result.stderr;
      } catch (error) {
        const failure = error as { killed?: boolean; code?: string | number };
        const detail = failure.killed ? "انتهت المهلة" : String(failure.code ?? "خطأ");
        throw new Error("تعذّر تنفيذ خطوة SDK: " + step + " (" + detail + ")");
      }
    };
    try {
      const configuration = JSON.parse(fs.readFileSync(sdk.configuration, "utf8"));
      const signedFile = file("signed.xml");
      const write = (name: string, bytes: string | Buffer) => fs.writeFileSync(file(name), bytes, { mode: 0o600, flag: "wx" });
      write("previous.txt", draft.previousHash);
      write("cert.b64", signer.certificate.raw.toString("base64"));
      if (!cleared) write("key.b64", key.export({ format: "der", type: "sec1" }).toString("base64"));
      write("sdk.json", JSON.stringify({ ...configuration, pihPath: file("previous.txt"),
        privateKeyPath: file("key.b64"), certPath: file("cert.b64") }));
      if (cleared) write("signed.xml", cleared);
      else {
        write("input.xml", unsignedInvoice(draft));
        await execute("توقيع المستند", "-sign", "-invoice", file("input.xml"), "-signedInvoice", signedFile);
        if (!fs.existsSync(signedFile)) throw new Error("لم ينتج SDK مستندًا موقعًا.");
      }
      const validation = await execute("التحقق من المستند", "-validate", "-invoice", signedFile);
      if (!/GLOBAL VALIDATION RESULT\s*=\s*PASSED\b/.test(validation)) throw new Error("رفض SDK المستند الإلكتروني.");
      await execute("حساب بصمة المستند", "-invoiceRequest", "-invoice", signedFile, "-apiRequest", file("request.json"));
      const request = JSON.parse(fs.readFileSync(file("request.json"), "utf8")) as SandboxInvoice;
      if (request.uuid !== draft.uuid || !/^[A-Za-z0-9+/]{43}=$/.test(request.invoiceHash) ||
          !invoiceBytes(request.invoice).equals(fs.readFileSync(signedFile))) throw new Error("بيانات المستند الموقع غير متطابقة.");
      return { uuid: request.uuid, invoiceHash: request.invoiceHash, invoice: request.invoice };
    } finally {
      for (const name of paths) fs.rmSync(file(name), { force: true });
      // No recursive cleanup. Preserve unexpected SDK diagnostics in the isolated scratch directory.
      if (!fs.readdirSync(work).length) fs.rmdirSync(work);
    }
  }
  return {
    sign: (draft: FiscalDraft) => processInvoice(draft),
    async verifyCleared(invoice: Buffer, record: FiscalRecord) {
      const result = await processInvoice(record.draft, invoice);
      if (result.invoiceHash !== record.signed.invoiceHash) throw new Error("بصمة مستند الاعتماد تختلف عن المستند الأصلي.");
    },
  };
}
