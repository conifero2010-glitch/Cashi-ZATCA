// Real Electron UI regression suite for SetupWizard scrolling, DPI scaling, mouse wheel, keyboard navigation, validation, logo upload, receipt preview, and completion.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow } = require("electron");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cashi-wizard-ui-"));
const userDataDir = path.join(tmpRoot, "electron-userdata");
const dbDataDir = path.join(tmpRoot, "pos-data");
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(dbDataDir, { recursive: true });

app.setPath("userData", userDataDir);
app.disableHardwareAcceleration();

const RESOLUTIONS = [
  [1280, 720],
  [1366, 768],
  [1600, 900],
  [1920, 1080],
];
const SCALES = [1.0, 1.25, 1.5];

// Valid 1x1 emerald PNG base64
const VALID_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runWizardScenario(win, baseUrl, w, h, scale, opts) {
  const dipW = Math.round(w / scale);
  const dipH = Math.round(h / scale);
  win.setResizable(true);
  win.setMinimumSize(100, 100);
  win.setContentSize(dipW, dipH);
  await win.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
    width: dipW,
    height: dipH,
    deviceScaleFactor: scale,
    mobile: false,
  });

  await win.loadURL(`${baseUrl}/?matrix=${w}x${h}@${Math.round(scale * 100)}`);
  await win.webContents.executeJavaScript(`
    new Promise((resolve, reject) => {
      const deadline = Date.now() + 12000;
      const tick = () => {
        const main = document.querySelector('main[aria-label="إعداد كاشي"]');
        if (main) return resolve(true);
        if (Date.now() > deadline) return reject(new Error("Timed out waiting for SetupWizard main"));
        setTimeout(tick, 100);
      };
      tick();
    })
  `);

  const envCheck = await win.webContents.executeJavaScript(`(() => ({
    dpr: window.devicePixelRatio,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
  }))()`);
  assert.ok(Math.abs(envCheck.dpr - scale) < 0.05, `Expected DPR ${scale}, got ${envCheck.dpr}`);
  assert.ok(Math.abs(envCheck.innerWidth - dipW) <= 2, `Expected width ~${dipW}, got ${envCheck.innerWidth}`);
  assert.ok(Math.abs(envCheck.innerHeight - dipH) <= 2, `Expected height ~${dipH}, got ${envCheck.innerHeight}`);

  const setInputScript = (selector, value, isTextarea = false) => `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("Missing field: " + ${JSON.stringify(selector)});
    const proto = ${isTextarea ? "window.HTMLTextAreaElement.prototype" : "window.HTMLInputElement.prototype"};
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  })()`;

  const clickButtonByText = (text) => `(() => {
    const btn = [...document.querySelectorAll("button")].find(b => b.textContent.trim().includes(${JSON.stringify(text)}));
    if (!btn) throw new Error("Missing button: " + ${JSON.stringify(text)});
    btn.click();
  })()`;

  // Step 1 layout check + client validation test
  const step1Check = await win.webContents.executeJavaScript(`(() => {
    const main = document.querySelector("main");
    const r = main.getBoundingClientRect();
    return {
      dir: getComputedStyle(main).direction,
      scrollWidth: main.scrollWidth,
      clientWidth: main.clientWidth,
      bottom: r.bottom,
      innerHeight: window.innerHeight,
    };
  })()`);
  assert.equal(step1Check.dir, "rtl", `RTL lost at ${w}x${h}@${scale}`);
  assert.ok(step1Check.scrollWidth <= step1Check.clientWidth + 1, `Horizontal overflow Step 1 at ${w}x${h}@${scale}: ${JSON.stringify(step1Check)}`);
  assert.ok(step1Check.bottom <= step1Check.innerHeight + 1, `Bottom overflow Step 1 at ${w}x${h}@${scale}`);

  if (opts.testValidation) {
    await win.webContents.executeJavaScript(clickButtonByText("التالي"));
    await pause(50);
    const errText = await win.webContents.executeJavaScript(`document.querySelector('[role="alert"]')?.textContent?.trim() || ""`);
    assert.ok(errText.includes("يرجى إدخال اسم المنشأة بالعربية"), `Expected Step 1 validation error, got: ${errText}`);
  }

  // Fill Step 1 -> Step 2 -> Step 3 -> Step 4
  await win.webContents.executeJavaScript(setInputScript('main input[type="text"]', "مطعم النخبة"));
  await win.webContents.executeJavaScript(`(() => {
    const inputs = [...document.querySelectorAll("main input")];
    const proto = window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(inputs[1], "Elite Grill");
    inputs[1].dispatchEvent(new Event("input", { bubbles: true }));
    Object.getOwnPropertyDescriptor(proto, "value").set.call(inputs[2], "الفرع الرئيسي");
    inputs[2].dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await win.webContents.executeJavaScript(clickButtonByText("التالي"));
  await pause(80);

  // Step 2
  const step2Metrics = await win.webContents.executeJavaScript(`(() => {
    const main = document.querySelector("main");
    return { sw: main.scrollWidth, cw: main.clientWidth, top: main.scrollTop };
  })()`);
  assert.ok(step2Metrics.sw <= step2Metrics.cw + 1, `Horizontal overflow Step 2 at ${w}x${h}@${scale}`);
  await win.webContents.executeJavaScript(setInputScript("main textarea", "طريق الملك فهد - الرياض", true));
  await win.webContents.executeJavaScript(setInputScript('main input[type="tel"]', "0501234567"));
  await win.webContents.executeJavaScript(clickButtonByText("التالي"));
  await pause(80);

  // Step 3
  const step3Metrics = await win.webContents.executeJavaScript(`(() => {
    const main = document.querySelector("main");
    return { sw: main.scrollWidth, cw: main.clientWidth };
  })()`);
  assert.ok(step3Metrics.sw <= step3Metrics.cw + 1, `Horizontal overflow Step 3 at ${w}x${h}@${scale}`);
  await win.webContents.executeJavaScript(setInputScript('main input[type="text"]', "300058472900003"));
  await win.webContents.executeJavaScript(clickButtonByText("التالي"));
  await pause(120);

  // Step 4: Logo & Appearance + Admin inputs + Receipt preview + Navigation buttons
  const step4Initial = await win.webContents.executeJavaScript(`(() => {
    const main = document.querySelector("main");
    const r = main.getBoundingClientRect();
    return {
      heading: document.querySelector("h2")?.textContent?.trim(),
      dir: getComputedStyle(main).direction,
      scrollWidth: main.scrollWidth,
      clientWidth: main.clientWidth,
      scrollHeight: main.scrollHeight,
      clientHeight: main.clientHeight,
      initialScrollTop: main.scrollTop,
      bottom: r.bottom,
      innerHeight: window.innerHeight,
      activeTag: document.activeElement?.tagName,
    };
  })()`);
  assert.equal(step4Initial.heading, "الشعار والمظهر", `Not on Step 4 at ${w}x${h}@${scale}`);
  assert.equal(step4Initial.dir, "rtl");
  assert.ok(step4Initial.scrollWidth <= step4Initial.clientWidth + 1, `Horizontal overflow Step 4 at ${w}x${h}@${scale}`);
  assert.ok(step4Initial.bottom <= step4Initial.innerHeight + 1, `Main extends past viewport at ${w}x${h}@${scale}`);
  assert.equal(step4Initial.activeTag, "MAIN", `Step 4 did not focus <main> for keyboard scroll at ${w}x${h}@${scale}`);

  // Test keyboard PageDown scrolling via CDP when oversized
  let keyboardScrolled = false;
  if (step4Initial.scrollHeight > step4Initial.clientHeight + 2) {
    await win.webContents.executeJavaScript(`document.querySelector("main").focus({ preventScroll: true })`);
    for (let i = 0; i < 4; i++) {
      await win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "PageDown",
        code: "PageDown",
        windowsVirtualKeyCode: 34,
        nativeVirtualKeyCode: 34,
      });
      await win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "PageDown",
        code: "PageDown",
        windowsVirtualKeyCode: 34,
        nativeVirtualKeyCode: 34,
      });
      await pause(40);
    }
    const afterKey = await win.webContents.executeJavaScript(`document.querySelector("main").scrollTop`);
    keyboardScrolled = afterKey > 0;
    assert.ok(keyboardScrolled, `Keyboard PageDown failed to scroll Step 4 at ${w}x${h}@${scale} (scrollHeight=${step4Initial.scrollHeight}, clientHeight=${step4Initial.clientHeight})`);
    await win.webContents.executeJavaScript(`document.querySelector("main").scrollTop = 0`);
    await pause(40);
  }

  // Test real Chromium CDP mouseWheel scrolling down to reveal bottom submit button
  let wheelScrolled = false;
  if (step4Initial.scrollHeight > step4Initial.clientHeight + 2) {
    const cx = Math.floor(dipW / 2);
    const cy = Math.floor(dipH / 2);
    for (let i = 0; i < 16; i++) {
      await win.webContents.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: cx,
        y: cy,
        deltaX: 0,
        deltaY: 240,
      });
      await pause(30);
    }
    const afterWheel = await win.webContents.executeJavaScript(`(() => {
      const m = document.querySelector("main");
      return { scrollTop: m.scrollTop, maxScroll: m.scrollHeight - m.clientHeight };
    })()`);
    wheelScrolled = afterWheel.scrollTop > 0;
    assert.ok(wheelScrolled, `Mouse wheel failed to scroll Step 4 at ${w}x${h}@${scale}`);
    assert.ok(
      afterWheel.scrollTop >= Math.max(0, afterWheel.maxScroll - 6),
      `Mouse wheel did not reach bottom at ${w}x${h}@${scale}: ${JSON.stringify(afterWheel)}`
    );
  }

  // Check completion and back button accessibility & hit-testing at bottom
  const navAccess = await win.webContents.executeJavaScript(`(() => {
    const usable = (el) => {
      if (!el) return { ok: false, reason: "missing" };
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      const midX = r.left + r.width / 2;
      const midY = r.top + r.height / 2;
      const hit = document.elementFromPoint(midX, midY);
      return {
        ok: r.width > 0 && r.height > 0 && r.top >= -1 && r.bottom <= window.innerHeight + 1 && !!hit && el.contains(hit),
        rect: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) },
        innerHeight: window.innerHeight,
        hitTag: hit ? hit.tagName : null,
      };
    };
    const btns = [...document.querySelectorAll("main button")];
    const submitBtn = btns.find(b => b.textContent.includes("ابدأ استخدام كاشي"));
    const prevBtn = btns.find(b => b.textContent.trim().includes("السابق"));
    const uploadBtn = btns.find(b => b.textContent.includes("لرفع الشعار"));
    const previewText = document.body.innerText;
    return {
      submit: usable(submitBtn),
      prev: usable(prevBtn),
      uploadTab: uploadBtn ? uploadBtn.tabIndex >= 0 : false,
      previewHasStore: previewText.includes("مطعم النخبة") && previewText.includes("Elite Grill") && previewText.includes("300058472900003"),
    };
  })()`);
  assert.ok(navAccess.submit.ok, `Submit button unreachable/clipped at ${w}x${h}@${scale}: ${JSON.stringify(navAccess.submit)}`);
  assert.ok(navAccess.prev.ok, `Prev button unreachable/clipped at ${w}x${h}@${scale}: ${JSON.stringify(navAccess.prev)}`);
  assert.ok(navAccess.uploadTab, `Upload button not keyboard focusable at ${w}x${h}@${scale}`);
  assert.ok(navAccess.previewHasStore, `Receipt preview missing store info at ${w}x${h}@${scale}`);

  // Test focus traversal & CDP Tab on inputs, upload button, textarea, and action buttons
  const tabCheck = await win.webContents.executeJavaScript(`(() => {
    const main = document.querySelector("main");
    const controls = [...main.querySelectorAll('button:not([disabled]), input:not([type=file]), textarea')];
    for (const el of controls) {
      el.focus();
      if (document.activeElement !== el) return { ok: false, reason: "focus failed on " + el.tagName };
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || r.top < -1 || r.bottom > window.innerHeight + 1) {
        return { ok: false, reason: "focused control clipped: " + el.tagName + " bottom=" + r.bottom + " vh=" + window.innerHeight };
      }
    }
    return { ok: true, count: controls.length };
  })()`);
  assert.ok(tabCheck.ok, `Keyboard focus traversal check failed at ${w}x${h}@${scale}: ${JSON.stringify(tabCheck)}`);

  // Real Tab key traversal test on one tight viewport
  if (opts.testLogoAndValidation) {
    await win.webContents.executeJavaScript(`document.querySelector('main').focus({ preventScroll: true })`);
    const visitedLabels = [];
    for (let i = 0; i < 8; i++) {
      await win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Tab",
        code: "Tab",
        windowsVirtualKeyCode: 9,
        nativeVirtualKeyCode: 9,
      });
      await win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Tab",
        code: "Tab",
        windowsVirtualKeyCode: 9,
        nativeVirtualKeyCode: 9,
      });
      await pause(25);
      const focused = await win.webContents.executeJavaScript(`(() => {
        const el = document.activeElement;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const index = [...document.querySelectorAll("main, main button, main input, main textarea")].indexOf(el);
        return { tag: el.tagName, index, inView: r.top >= -1 && r.bottom <= window.innerHeight + 1 };
      })()`);
      assert.ok(focused && focused.inView, `Real Tab moved focus outside viewport: ${JSON.stringify(focused)}`);
      assert.ok(focused.index >= 0, "Tab left the setup controls");
      visitedLabels.push(focused.index);
    }
    assert.ok(new Set(visitedLabels).size >= 5, "Tab did not traverse distinct setup controls");
  }

  // Optional upload, receipt preview, and validation tests
  if (opts.testLogoAndValidation) {
    // 1. Oversize logo (> 2MB) rejection
    const bigErr = await win.webContents.executeJavaScript(`(async () => {
      const inp = document.querySelector('input[type="file"]');
      const dt = new DataTransfer();
      const bigBytes = new Uint8Array(2 * 1024 * 1024 + 512);
      dt.items.add(new File([bigBytes], "huge.png", { type: "image/png" }));
      Object.defineProperty(inp, "files", { value: dt.files, configurable: true });
      inp.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise(r => setTimeout(r, 80));
      return document.querySelector('[role="alert"]')?.textContent?.trim() || "";
    })()`);
    assert.ok(bigErr.includes("2 ميجابايت"), `Expected >2MB error, got: ${bigErr}`);

    // 2. Valid PNG upload + custom footer -> receipt preview check
    const logoPreview = await win.webContents.executeJavaScript(`(async () => {
      const inp = document.querySelector('input[type="file"]');
      const bin = atob(${JSON.stringify(VALID_PNG_BASE64)});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], "logo.png", { type: "image/png" }));
      Object.defineProperty(inp, "files", { value: dt.files, configurable: true });
      inp.dispatchEvent(new Event("change", { bubbles: true }));
      const ta = document.querySelector("main textarea");
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(ta, "أهلاً بكم دائماً");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !document.querySelector('img[alt="logo"]')?.naturalWidth) {
        await new Promise(r => setTimeout(r, 25));
      }
      const dropImg = document.querySelector('img[alt="شعار المنشأة"]');
      const receiptImg = document.querySelector('img[alt="logo"]');
      return {
        hasDropImg: dropImg?.naturalWidth === 1 && dropImg.src.startsWith("data:image/png;base64,"),
        hasReceiptImg: receiptImg?.naturalWidth === 1 && receiptImg.src.startsWith("data:image/png;base64,"),
        hasFooter: document.body.innerText.includes("أهلاً بكم دائماً"),
      };
    })()`);
    assert.ok(logoPreview.hasDropImg, "Logo preview in dropzone missing");
    assert.ok(logoPreview.hasReceiptImg, "Logo preview in receipt missing");
    assert.ok(logoPreview.hasFooter, "Custom receipt footer missing in preview");

    // 3. Server-side validation when admin fields empty
    await win.webContents.executeJavaScript(clickButtonByText("ابدأ استخدام كاشي"));
    await pause(200);
    const serverErr = await win.webContents.executeJavaScript(`(() => {
      const alertEl = document.querySelector('[role="alert"]');
      if (!alertEl) return { text: "", visible: false };
      const r = alertEl.getBoundingClientRect();
      return { text: alertEl.textContent.trim(), visible: r.top >= -1 && r.bottom <= window.innerHeight + 1 };
    })()`);
    assert.ok(serverErr.text.includes("اسم المدير") && serverErr.visible, `Step 4 server validation error missing/clipped: ${JSON.stringify(serverErr)}`);
  }

  // Optional final full setup submission & post-setup PinLogin -> OpenShift verification
  if (opts.completeSetup) {
    await win.webContents.executeJavaScript(`(() => {
      const inputs = [...document.querySelectorAll('main input:not([type=file])')];
      const vals = ["مدير النظام", "admin_pos", "StrongPass!2026", "4829"];
      const proto = window.HTMLInputElement.prototype;
      inputs.forEach((el, idx) => {
        Object.getOwnPropertyDescriptor(proto, "value").set.call(el, vals[idx]);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    })()`);
    await pause(50);

    // Wheel-scroll to bottom button and click via real script on verified visible button
    if (step4Initial.scrollHeight > step4Initial.clientHeight + 2) {
      const cx = Math.floor(dipW / 2);
      const cy = Math.floor(dipH / 2);
      for (let i = 0; i < 16; i++) {
        await win.webContents.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: cx,
          y: cy,
          deltaX: 0,
          deltaY: 240,
        });
        await pause(20);
      }
    }
    await win.webContents.executeJavaScript(clickButtonByText("ابدأ استخدام كاشي"));

    // Wait for PinLogin screen
    await win.webContents.executeJavaScript(`
      new Promise((resolve, reject) => {
        const deadline = Date.now() + 8000;
        const tick = () => {
          if (document.body.innerText.includes("تسجيل الدخول للمحطة")) return resolve(true);
          if (Date.now() > deadline) return reject(new Error("Did not transition to PinLogin; body=" + document.body.innerText.slice(0, 200)));
          setTimeout(tick, 100);
        };
        tick();
      })
    `);

    // Check PinLogin fits or scrolls cleanly at 853x480 DIP, then log in with PIN 4829
    const pinCheck = await win.webContents.executeJavaScript(`(() => {
      const sc = document.querySelector(".pos-scroll-screen");
      return { exists: !!sc, sw: sc?.scrollWidth || 0, cw: sc?.clientWidth || 0 };
    })()`);
    assert.ok(pinCheck.exists && pinCheck.sw <= pinCheck.cw + 1, `PinLogin scroll container issue: ${JSON.stringify(pinCheck)}`);

    await win.webContents.executeJavaScript(`(async () => {
      const press = (digit) => {
        const b = [...document.querySelectorAll("button")].find(x => x.textContent.trim() === digit);
        if (!b) throw new Error("Missing keypad digit " + digit);
        b.click();
      };
      for (const d of ["4","8","2","9"]) {
        press(d);
        await new Promise(r => setTimeout(r, 30));
      }
      await new Promise(r => setTimeout(r, 50));
      const submit = [...document.querySelectorAll("button")].find(x => x.textContent.includes("تأكيد الدخول"));
      if (!submit) throw new Error("Missing تأكيد الدخول button");
      submit.scrollIntoView({ block: "nearest" });
      submit.click();
    })()`);

    // Wait for OpenShift screen
    await win.webContents.executeJavaScript(`
      new Promise((resolve, reject) => {
        const deadline = Date.now() + 8000;
        const tick = () => {
          if (document.body.innerText.includes("فتح الوردية الجديدة")) return resolve(true);
          if (Date.now() > deadline) return reject(new Error("Did not transition to OpenShift; body=" + document.body.innerText.slice(0, 200)));
          setTimeout(tick, 100);
        };
        tick();
      })
    `);
    const openShiftCheck = await win.webContents.executeJavaScript(`(() => {
      const sc = document.querySelector(".pos-scroll-screen");
      const btn = [...document.querySelectorAll("button")].find(b => b.textContent.includes("فتح الوردية وبدء البيع"));
      if (sc) sc.scrollTop = sc.scrollHeight;
      if (btn) btn.scrollIntoView({ block: "nearest" });
      const r = btn ? btn.getBoundingClientRect() : null;
      const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
      return {
        hasScrollContainer: !!sc,
        noHorizOverflow: sc ? sc.scrollWidth <= sc.clientWidth + 1 : false,
        btnUsable: !!btn && !!r && r.top >= -1 && r.bottom <= window.innerHeight + 1 && !!hit && btn.contains(hit),
      };
    })()`);
    assert.ok(openShiftCheck.hasScrollContainer && openShiftCheck.noHorizOverflow && openShiftCheck.btnUsable,
      `OpenShift usability check failed at ${w}x${h}@${scale}: ${JSON.stringify(openShiftCheck)}`);
  }

  return {
    resolution: `${w}x${h}`,
    scalePercent: Math.round(scale * 100),
    dipViewport: `${dipW}x${dipH}`,
    scrollHeight: step4Initial.scrollHeight,
    clientHeight: step4Initial.clientHeight,
    overflowNeeded: step4Initial.scrollHeight > step4Initial.clientHeight + 2,
    wheelScrolled,
    keyboardScrolled,
    submitRect: navAccess.submit.rect,
    status: "PASS",
  };
}

async function main() {
  let httpServer = null;
  let win = null;
  try {
    const serverEntry = pathToFileURL(path.resolve(__dirname, "../dist-electron/server.js")).href;
    const { createServer } = await import(serverEntry);
    const srv = createServer(path.join(dbDataDir, "db.json"));
    httpServer = await srv.start(0, true);
    const addr = httpServer.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    await app.whenReady();
    win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 720,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    win.webContents.on("render-process-gone", (_e, details) => {
      throw new Error(`Renderer crashed: ${details.reason} (${details.exitCode})`);
    });
    await win.loadURL("about:blank");
    win.webContents.debugger.attach("1.3");
    await win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });

    const results = [];
    for (let rIdx = 0; rIdx < RESOLUTIONS.length; rIdx++) {
      const [w, h] = RESOLUTIONS[rIdx];
      for (let sIdx = 0; sIdx < SCALES.length; sIdx++) {
        const scale = SCALES[sIdx];
        const isLast = rIdx === 0 && sIdx === SCALES.length - 1;
        // Run full completion on tightest viewport (1280x720 @ 150% = 853x480 DIP) last so DB stays unset for all earlier matrix checks!
        if (isLast) continue;
        const row = await runWizardScenario(win, baseUrl, w, h, scale, {
          testValidation: rIdx === 0 && sIdx === 0,
          testLogoAndValidation: w === 1366 && h === 768 && scale === 1.25,
          completeSetup: false,
        });
        results.push(row);
      }
    }

    // Final run at tightest viewport: 1280x720 @ 150% (853x480 DIP) including full form completion -> db.json -> PinLogin -> OpenShift
    const tightestRow = await runWizardScenario(win, baseUrl, 1280, 720, 1.5, {
      testValidation: true,
      testLogoAndValidation: true,
      completeSetup: true,
    });
    results.push(tightestRow);

    const savedDb = JSON.parse(fs.readFileSync(path.join(dbDataDir, "db.json"), "utf8"));
    assert.equal(savedDb.settings?.businessNameAr, "مطعم النخبة");
    assert.equal(savedDb.settings?.logoBase64, "data:image/png;base64," + VALID_PNG_BASE64);
    assert.equal(savedDb.settings?.receiptFooter, "أهلاً بكم دائماً");
    assert.ok(savedDb.users.some((u) => u.username === "admin_pos" && u.role === "admin"));

    console.log(JSON.stringify({ status: "PASS", matrixCount: results.length, results }, null, 2));
    try { win.webContents.debugger.detach(); } catch {}
    if (win && !win.isDestroyed()) win.destroy();
    httpServer.close();
    httpServer.closeAllConnections?.();
    try { fs.rmSync(dbDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }); } catch {}
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }); } catch {}
    app.exit(0);
  } catch (err) {
    console.error("UI TEST FAILED:", err);
    if (win && !win.isDestroyed()) win.destroy();
    if (httpServer) {
      httpServer.close();
      httpServer.closeAllConnections?.();
    }
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }); } catch {}
    app.exit(1);
  }
}

main();
