import { app, BrowserWindow, clipboard, ipcMain, safeStorage } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { issueFromStore } from "./key-store";

const root = app.getAppPath();
const page = pathToFileURL(path.join(root, "index.html")).href;
// Same application name and Windows profile as the original generator.
const keyDirectory = app.getPath("userData");
let window: BrowserWindow;
let generated: { deviceId: string; code: string } | undefined;

function trustedFrame(event: Electron.IpcMainInvokeEvent) {
  if (event.sender !== window?.webContents || event.senderFrame?.url !== page) throw new Error("Owner command unavailable");
}

ipcMain.handle("activation-generate", (event, deviceId: unknown) => {
  trustedFrame(event);
  generated = undefined;
  if (process.platform !== "win32" || !safeStorage.isEncryptionAvailable()) {
    return { error: "تعذّر الوصول إلى التخزين المحمي في ويندوز." };
  }
  try {
    const code = issueFromStore(deviceId, keyDirectory, bytes => safeStorage.decryptString(bytes));
    generated = { deviceId: (deviceId as string).trim().toUpperCase(), code };
    return { code };
  } catch (error) {
    const message = (error as Error).message;
    return { error: /[\u0600-\u06ff]/.test(message) ? message : "تعذّرت قراءة مفاتيح كاشي أو التحقق من رمز التفعيل المحفوظ." };
  }
});

ipcMain.handle("activation-copy", (event, deviceId: unknown) => {
  trustedFrame(event);
  if (!generated || typeof deviceId !== "string" || deviceId.trim().toUpperCase() !== generated.deviceId) return false;
  clipboard.writeText(generated.code);
  return true;
});

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(() => {
  window = new BrowserWindow({
    width: 560, height: 440, minWidth: 390, minHeight: 400, autoHideMenuBar: true,
    title: "كاشي | مولّد رموز التفعيل", icon: path.join(process.resourcesPath, "icon.png"),
    backgroundColor: "#f4f8f5", webPreferences: {
      preload: path.join(root, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
    },
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  void window.loadURL(page);
});
app.on("window-all-closed", () => app.quit());
