import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createPrivateKey, createPublicKey, randomUUID, verify } from "node:crypto";
import type { ZatcaSdk } from "./sdk";
import type { ZatcaSettings } from "./settings";

const run = promisify(execFile);

function objectAt(bytes: Buffer, start: number, tag: number) {
  if (bytes[start] !== tag || start + 2 > bytes.length) throw new Error("Invalid CSR format");
  let offset = start + 2;
  let length = bytes[start + 1];
  if (length & 128) {
    const count = length & 127;
    if (!count || count > 3 || offset + count > bytes.length) throw new Error("Invalid CSR length");
    length = bytes.readUIntBE(offset, count);
    offset += count;
  }
  const end = offset + length;
  if (end > bytes.length) throw new Error("Truncated CSR");
  return { start, offset, end };
}

export function verifySimulationCsr(pem: string, privateKey: string) {
  const csr = Buffer.from(pem.replace(/-----BEGIN CERTIFICATE REQUEST-----|-----END CERTIFICATE REQUEST-----|\s/g, ""), "base64");
  const outer = objectAt(csr, 0, 0x30);
  const info = objectAt(csr, outer.offset, 0x30);
  const version = objectAt(csr, info.offset, 0x02);
  const name = objectAt(csr, version.end, 0x30);
  const spki = objectAt(csr, name.end, 0x30);
  const algorithm = objectAt(csr, info.end, 0x30);
  const signature = objectAt(csr, algorithm.end, 0x03);
  const publicKey = createPublicKey(createPrivateKey(privateKey));
  if (outer.end !== csr.length || signature.end !== outer.end || csr[signature.offset] !== 0 ||
      publicKey.asymmetricKeyDetails?.namedCurve !== "secp256k1" ||
      !publicKey.export({ format: "der", type: "spki" }).equals(csr.subarray(spki.start, spki.end)) ||
      !csr.subarray(spki.end, info.end).includes(Buffer.from("PREZATCA-Code-Signing")) ||
      !verify("sha256", csr.subarray(info.start, info.end), publicKey, csr.subarray(signature.offset + 1, signature.end))) {
    throw new Error("طلب الشهادة لا يطابق مفتاح الوحدة أو قالب المحاكاة.");
  }
  return publicKey;
}

const escapeProperty = (text: string) => text.replace(/[^\x20-\x7e]|[\\]/g,
  c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

export async function generateSimulationCsr(sdk: ZatcaSdk, settings: ZatcaSettings, serial: string = randomUUID()) {
  if (settings.environment !== "simulation") throw new Error("طلب الشهادة متاح في بيئة المحاكاة فقط.");
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(serial)) throw new Error("معرّف وحدة المحاكاة غير صالح.");
  if (!path.isAbsolute(sdk.java) || !path.isAbsolute(sdk.jar) ||
      path.basename(sdk.jar) !== "zatca-einvoicing-sdk-238-R3.4.9.jar") throw new Error("مسار SDK غير صالح.");
  fs.mkdirSync(sdk.scratch, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(sdk.scratch).isDirectory()) throw new Error("مجلد تشغيل SDK غير صالح.");
  const work = fs.mkdtempSync(path.join(sdk.scratch, "csr-sim-"));
  const file = (name: string) => path.join(work, name);
  const props = {
    "common.name": settings.unitId,
    "serial.number": "1-Cashi|2-1.2.0|3-" + serial,
    "organization.identifier": settings.vatNumber,
    "organization.unit.name": settings.branch,
    "organization.name": settings.legalName,
    "country.name": "SA",
    "invoice.type": "1100",
    "location.address": settings.building + " " + settings.street + " " + settings.city,
    "industry.business.category": "Restaurant",
  };
  try {
    fs.writeFileSync(file("request.properties"), Object.entries(props).map(([key, value]) => "csr." + key + "=" + escapeProperty(value)).join("\n"),
      { flag: "wx", mode: 0o600 });
    try {
      await run(sdk.java, ["-Djdk.module.illegalAccess=deny", "-Dfile.encoding=UTF-8", "-jar", sdk.jar, "--globalVersion", "238-R3.4.9",
        "-csr", "-sim", "-pem", "-csrConfig", file("request.properties"), "-generatedCsr", file("request.pem"), "-privateKey", file("unit.pem")],
        { cwd: work, env: { ...process.env, SDK_CONFIG: sdk.configuration, FATOORA_HOME: path.dirname(sdk.jar) },
          windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 });
      const pem = fs.readFileSync(file("request.pem"), "utf8");
      const privateKey = fs.readFileSync(file("unit.pem"), "utf8");
      return { privateKey, publicKey: verifySimulationCsr(pem, privateKey), csr: Buffer.from(pem).toString("base64"), serial };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("طلب الشهادة")) throw error;
      throw new Error("تعذّر إنشاء طلب شهادة المحاكاة باستخدام SDK.");
    }
  } finally {
    for (const name of ["request.properties", "request.pem", "unit.pem"]) fs.rmSync(file(name), { force: true });
    if (!fs.readdirSync(work).length) fs.rmdirSync(work);
  }
}
