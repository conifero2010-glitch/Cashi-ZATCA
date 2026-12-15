import path from "node:path";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { safeStorage } from "electron";
import { activationStorage } from "../utils/activationStorage";
import { passwordActivation, type ActivationVerifiers } from "../utils/passwordActivation";
import { edition, protectEditionState } from "../utils/edition";

const run = promisify(execFile);
const validUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function hashDevice(uuid: string, fallback: string) {
  const value = uuid.toLowerCase();
  const usable = validUuid.test(value) && !/^(?:0|-)+$/.test(value) && !/^(?:f|-)+$/.test(value) &&
    value !== "03000200-0400-0500-0006-000700080009" && value !== "12345678-1234-1234-1234-123456789abc";
  if (!validUuid.test(fallback) || /^(?:0|-)+$/.test(fallback)) throw new Error("Stable Windows device identifier unavailable");
  return "CS1-" + createHash("sha256").update("com.cashi.pos/device/v1/windows/" + fallback.toLowerCase() + (usable ? "/smbios/" + value : ""))
    .digest("hex").slice(0, 40).toUpperCase();
}

export async function windowsDeviceId() {
  if (process.platform !== "win32") throw new Error("Windows activation is required");
  const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
  const options = { windowsHide: true, timeout: 8000, maxBuffer: 8192 };
  const [hardware, machine] = await Promise.allSettled([
    run(path.join(system, "WindowsPowerShell/v1.0/powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance -ClassName Win32_ComputerSystemProduct -ErrorAction Stop).UUID"], options),
    run(path.join(system, "reg.exe"), ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid", "/reg:64"], options),
  ]);
  const uuid = hardware.status === "fulfilled" ? hardware.value.stdout.trim() : "";
  const fallback = machine.status === "fulfilled" ? /MachineGuid\s+REG_SZ\s+([\da-f-]+)/i.exec(machine.value.stdout)?.[1] ?? "" : "";
  return hashDevice(uuid, fallback);
}

export async function createActivation(directory: string, publicKey: string, verifiers: ActivationVerifiers | null) {
  const protection = protectEditionState({
    available: () => process.platform === "win32" && safeStorage.isEncryptionAvailable(),
    encrypt: (value: string) => safeStorage.encryptString(value),
    decrypt: (bytes: Buffer) => safeStorage.decryptString(bytes),
  }, edition.appId);
  let legacy = false;
  // Existing licensed installations can migrate once without asking for another password.
  if (edition.id === "standard" && verifiers && publicKey && fs.existsSync(path.join(directory, "activation.v1.dpapi")) &&
      !fs.existsSync(path.join(directory, "activation.v2.dpapi"))) {
    try {
      const deviceId = await windowsDeviceId();
      legacy = activationStorage(directory, publicKey, deviceId, protection).status().active;
    } catch { /* Password activation remains available if legacy validation is unavailable. */ }
  }
  return passwordActivation(directory, verifiers, protection, undefined, legacy);
}
export type Activation = Awaited<ReturnType<typeof createActivation>>;
