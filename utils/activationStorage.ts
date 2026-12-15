import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { signingKey, verifyLifetime } from "./signedDocuments";

export class ActivationError extends Error {
  constructor(public reason: "unconfigured" | "device" | "storage" | "invalid") { super(reason); }
}

export function activationStorage(directory: string, publicKey: string, deviceId: string,
    protection: { available: () => boolean; encrypt: (value: string) => Buffer; decrypt: (bytes: Buffer) => string }) {
  const file = path.join(directory, "activation.v1.dpapi");
  const key = publicKey ? signingKey(publicKey, "public") : null;
  let active = false;
  try {
    if (key && deviceId && protection.available() && fs.lstatSync(file).isFile()) {
      verifyLifetime(protection.decrypt(fs.readFileSync(file)), deviceId, key);
      active = true;
    }
  } catch { /* Retain recovery access when the stored code cannot be read or validated. */ }
  return {
    status: () => ({ active, deviceId, configured: !!key, protectedStorage: protection.available() }),
    activate(input: unknown) {
      if (!key) throw new ActivationError("unconfigured");
      if (!deviceId) throw new ActivationError("device");
      if (!protection.available()) throw new ActivationError("storage");
      // Trim pasted line breaks and spaces without changing the signed bytes.
      const code = typeof input === "string" && input.length <= 4300 ? input.trim() : "";
      try { verifyLifetime(code, deviceId, key); }
      catch (error) {
        if (error instanceof Error && error.message === "Activation does not authorize this device") throw new ActivationError("device");
        throw new ActivationError("invalid");
      }
      const temp = file + "." + randomUUID() + ".tmp";
      try {
        const fd = fs.openSync(temp, "wx", 0o600);
        try { fs.writeFileSync(fd, protection.encrypt(code)); fs.fsyncSync(fd); }
        finally { fs.closeSync(fd); }
        fs.renameSync(temp, file);
      } catch { throw new ActivationError("storage"); }
      finally { fs.rmSync(temp, { force: true }); }
      active = true;
    },
  };
}
