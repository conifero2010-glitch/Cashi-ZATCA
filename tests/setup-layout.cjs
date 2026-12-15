// Start after npm run build, then open the printed URL in a browser, or run via: electron tests/setup-layout.cjs --electron
const express = require("express");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const app = express();
const useElectron = process.argv.includes("--electron");
let electronApp = null;
let win = null;
let tmpUserData = null;

if (useElectron) {
  electronApp = require("electron").app;
  tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-setup-layout-"));
  electronApp.setPath("userData", tmpUserData);
  electronApp.disableHardwareAcceleration();
}

function cleanup(code) {
  clearTimeout(timeout);
  server.close();
  server.closeIdleConnections();
  process.exitCode = code;
  if (win && !win.isDestroyed()) {
    try { if (win.webContents.debugger.isAttached()) win.webContents.debugger.detach(); } catch {}
    win.destroy();
  }
  if (tmpUserData) {
    try { fs.rmSync(tmpUserData, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }); } catch {}
  }
  if (electronApp) electronApp.exit(code);
}

app.use(express.json());
app.use((_req, res, next) => {
  res.set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'");
  next();
});
app.get("/api/settings", (_req, res) => res.json(null));
app.get("/api/activation", (_req, res) => res.json({ required: false, active: true }));
app.post("/api/settings", (_req, res) => res.json({ settings: { businessNameAr: "اختبار" } }));
app.get("/layout-test", (_req, res) => res.sendFile(path.join(__dirname, "setup-layout.html")));
app.post("/layout-result", (req, res) => {
  console.log(JSON.stringify(req.body));
  res.sendStatus(204);
  cleanup(req.body.status === "PASS" ? 0 : 1);
});
app.use(express.static(path.resolve(__dirname, "../dist")));
const server = app.listen(0, "127.0.0.1", () => {
  const url = "http://127.0.0.1:" + server.address().port + "/layout-test";
  console.log(url);
  if (useElectron) {
    const { app: eApp, BrowserWindow } = require("electron");
    eApp.whenReady().then(async () => {
      win = new BrowserWindow({
        show: false,
        width: 1960,
        height: 1160,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
        },
      });
      win.webContents.on("render-process-gone", (_e, details) => {
        console.error("Renderer exited:", details.reason, details.exitCode);
        cleanup(1);
      });
      try {
        await win.loadURL("about:blank");
        win.webContents.debugger.attach("1.3");
        await win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
        await win.loadURL(url);
      } catch (err) {
        console.error(err);
        cleanup(1);
      }
    });
  }
});
const timeout = setTimeout(() => {
  console.error("No completed browser run");
  server.closeAllConnections();
  cleanup(1);
}, 300000);
