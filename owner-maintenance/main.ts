import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createCipheriv, createDecipheriv, createHash, generateKeyPairSync, randomBytes, scryptSync } from "node:crypto";
import { signDocument, signingKey } from "../utils/signedDocuments";
import { keysFilename, ownerProfileName, validateKeys, type OwnerKeys as Keys } from "../owner-tools/key-store";
import { updateBlockSize, validateManifest } from "../utils/softwareUpdate";
import { publicTrustConfiguration } from "./public-trust";

const root = app.getAppPath();
const page = pathToFileURL(path.join(root, "index.html")).href;
// Match the original Key Generator profile. Keep this utility's browser data separate.
const directory = path.join(app.getPath("appData"), ownerProfileName);
const keysPath = path.join(directory, keysFilename);
let window: BrowserWindow;

function assertStorage() {
  if (process.platform !== "win32" || !safeStorage.isEncryptionAvailable()) throw new Error("Windows DPAPI is required");
}
function privateKey() {
  return generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString();
}
function readProtected(file: string) {
  assertStorage();
  return JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
}
function keys() { return validateKeys(readProtected(keysPath)); }
function encryptBackup(value: Keys, passphrase: string) {
  const salt = randomBytes(24), iv = randomBytes(12);
  const derived = scryptSync(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  try {
    const cipher = createCipheriv("aes-256-gcm", derived, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return JSON.stringify({ format: "cashi-key-backup-1", salt: salt.toString("base64"), iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") });
  } finally { derived.fill(0); }
}
function decryptBackup(input: string, passphrase: string) {
  const backup = JSON.parse(input);
  if (backup.format !== "cashi-key-backup-1") throw new Error("Wrong backup format");
  const parts = ["salt", "iv", "tag", "ciphertext"].map(key => Buffer.from(backup[key], "base64"));
  const [salt, iv, tag, data] = parts;
  if (salt.length !== 24 || iv.length !== 12 || tag.length !== 16 || data.length > 5000) throw new Error("Invalid key backup");
  const derived = scryptSync(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  try {
    const decipher = createDecipheriv("aes-256-gcm", derived, iv);
    decipher.setAuthTag(tag);
    return validateKeys(JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8")));
  } finally { derived.fill(0); }
}
async function save(name: string, contents: string) {
  const selection = await dialog.showSaveDialog(window, { defaultPath: name });
  if (selection.canceled || !selection.filePath) throw new Error("Save cancelled");
  fs.writeFileSync(selection.filePath, contents, { flag: "wx", mode: 0o600 });
}
function assertOwnerFrame(event: Electron.IpcMainInvokeEvent) {
  if (event.sender !== window?.webContents || event.senderFrame?.url !== page) throw new Error("Owner command unavailable");
}
const publicFilename = "Cashi-release-trust.public.json";
let exporting = false;
ipcMain.handle("owner-public-trust", async (event, action: unknown, url: unknown) => {
  try {
    assertOwnerFrame(event);
    if (action !== "save" && action !== "copy") return { error: "عملية تصدير غير معروفة." };
    if (action === "save" && exporting) return { error: "انتظر إغلاق مربع حفظ الملف الحالي." };
    if (action === "save") exporting = true;
    try {
      if (action === "save") {
        // Native Windows file dialogs work best with an absolute default path and a visible owner window.
        window.show();
        window.focus();
        const selected = await dialog.showSaveDialog(window, {
          title: "حفظ ملف الثقة العام لكاشي",
          defaultPath: path.join(app.getPath("documents"), publicFilename),
          filters: [{ name: "JSON", extensions: ["json"] }],
        });
        if (selected.canceled || !selected.filePath) return { cancelled: true };
        const file = selected.filePath.toLowerCase().endsWith(".json") ? selected.filePath : selected.filePath + ".json";
        const json = publicTrustConfiguration(readProtected(keysPath), url);
        fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n", { flag: "wx", mode: 0o600 });
        return { path: file };
      }
      clipboard.writeText(JSON.stringify(publicTrustConfiguration(readProtected(keysPath), url), null, 2));
      return { copied: true };
    } finally {
      if (action === "save") exporting = false;
    }
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    if (failure.code === "EEXIST") return { error: "يوجد ملف بالاسم المحدد. اختر اسماً آخر." };
    if (failure.code === "EACCES" || failure.code === "EPERM") return { error: "لا يمكن الكتابة في هذا المجلد. اختر مجلداً تملك صلاحية الكتابة فيه." };
    return { error: /[\u0600-\u06ff]/.test(failure.message) ? failure.message :
      "تعذّر تصدير ملف الثقة. تحقق من حساب ويندوز ومفاتيح كاشي الحالية، أو استخدم خيار النسخ." };
  }
});
let handling = false;
ipcMain.handle("owner-command", async (event, action: string, args: any = {}) => {
  assertOwnerFrame(event);
  if (handling) throw new Error("Owner command unavailable");
  handling = true;
  try {
    assertStorage();
    switch (action) {
      case "status": return { ready: fs.existsSync(keysPath) };
      case "initialize":
      case "recover": {
        if (fs.existsSync(keysPath)) throw new Error("Signing keys already exist. The utility never replaces active keys.");
        if (typeof args.passphrase !== "string" || args.passphrase.length < 16 || args.passphrase.length > 256) throw new Error("Use a backup passphrase of at least 16 characters");
        let value: Keys;
        if (action === "initialize") {
          value = { license: privateKey(), update: privateKey() };
          await save("Cashi-signing-keys.encrypted", encryptBackup(value, args.passphrase));
        } else {
          const chosen = await dialog.showOpenDialog(window, { properties: ["openFile"] });
          if (chosen.canceled) throw new Error("Recovery cancelled");
          if (fs.statSync(chosen.filePaths[0]).size > 16000) throw new Error("Invalid backup size");
          try { value = decryptBackup(fs.readFileSync(chosen.filePaths[0], "utf8"), args.passphrase); }
          catch { throw new Error("Wrong passphrase or invalid encrypted key backup"); }
        }
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(keysPath, safeStorage.encryptString(JSON.stringify(value)), { flag: "wx", mode: 0o600 });
        return { ready: true };
      }
      case "backup":
        if (typeof args.passphrase !== "string" || args.passphrase.length < 16 || args.passphrase.length > 256) throw new Error("Use a backup passphrase of at least 16 characters");
        return await save("Cashi-signing-keys.encrypted", encryptBackup(keys(), args.passphrase));
      case "sign-update": {
        const selection = await dialog.showOpenDialog(window, { properties: ["openFile"], filters: [{ name: "Cashi installer", extensions: ["exe"] }] });
        if (selection.canceled) throw new Error("No installer selected");
        const file = selection.filePaths[0];
        const filename = path.basename(file);
        const version = /^Cashi-Setup-(\d+\.\d+\.\d+)\.exe$/.exec(filename)?.[1];
        const size = fs.statSync(file).size;
        if (!version || size > 512 * 1024 * 1024) throw new Error("Invalid Cashi installer name or size");
        const blocks = [];
        const hash = createHash("sha256"), buffer = Buffer.alloc(updateBlockSize);
        const fd = fs.openSync(file, "r");
        try {
          let count: number;
          while ((count = fs.readSync(fd, buffer)) > 0) {
            const block = buffer.subarray(0, count);
            hash.update(block);
            blocks.push(createHash("sha256").update(block).digest("hex"));
          }
        } finally { fs.closeSync(fd); }
        const release = { schema: 1, product: "com.cashi.pos", platform: "win32-x64", file: filename, version,
          size, notes: String(args.notes ?? ""), sha256: hash.digest("hex"), blocks };
        validateManifest(release);
        return await save("cashi-update.signed", signDocument("update", release, signingKey(keys().update, "private")));
      }
      default: throw new Error("Unknown owner action");
    }
  } finally { handling = false; }
});

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(() => {
  window = new BrowserWindow({ width: 660, height: 590, minWidth: 460, minHeight: 480, title: "كاشي | صيانة مفاتيح المالك",
    icon: path.join(process.resourcesPath, "icon.png"),
    webPreferences: { preload: path.join(root, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  void window.loadURL(page);
});
app.on("window-all-closed", () => app.quit());
