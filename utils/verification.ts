import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { edition } from "./edition";

export function openVerificationProfile(id: string): string {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error("Invalid Cashi verification profile ID");
  const root = path.join(fs.realpathSync(os.tmpdir()), (edition.id === "zatca" ? "Cashi-zatca-verification-" : "Cashi-verification-") + id);
  const marker = path.join(root, ".cashi-verification");
  try {
    fs.mkdirSync(root, { mode: 0o700 });
    fs.writeFileSync(marker, id, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }

  function verifyDirectory(dir: string) {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error("Unsafe Cashi verification profile directory");
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) verifyDirectory(file);
      else if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unsafe file in Cashi verification profile");
    }
  }

  verifyDirectory(root);
  if (fs.readFileSync(marker, "utf8") !== id) throw new Error("Invalid Cashi verification profile marker");
  return root;
}
