import express from "express";
import { authenticate } from "../middleware/authenticate";
import { asyncRoute } from "../middleware/asyncRoute";
import { readDB, writeDB, appendAuditLog } from "../db/db";
import { validateZatcaSettings } from "../utils/zatca/settings";
import { probeTestAuthority } from "../utils/zatca/sandbox";
import type { simulationEnrollment } from "../utils/zatca/simulation";

const simulationFor = (req: express.Request): ReturnType<typeof simulationEnrollment> | undefined => req.app.locals.zatcaSimulation;
const missingSimulation = "إعداد SDK للمحاكاة غير متاح على هذا الجهاز.";

export const zatcaRouter = express.Router();
zatcaRouter.use("/api/zatca", authenticate(["admin"]), (req, res, next) => {
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return res.sendStatus(403);
  res.set("Cache-Control", "no-store");
  next();
});

zatcaRouter.get("/api/zatca", (req, res) => {
  try {
    res.json({ settings: readDB().zatcaSettings ?? null, status: "disabled", simulation: simulationFor(req)?.status() ?? null });
  } catch { res.status(503).json({ error: "تعذّر قراءة مخزن شهادات المحاكاة المحمي." }); }
});

zatcaRouter.put("/api/zatca", asyncRoute(async (req, res) => {
  let settings;
  try { settings = validateZatcaSettings(req.body); }
  catch (error) { return res.status(400).json({ error: (error as Error).message }); }
  const db = readDB();
  if ((simulationFor(req)?.status().stage ?? "unconfigured") !== "unconfigured") {
    return res.status(409).json({ error: "بيانات وحدة المحاكاة مرتبطة بطلب الشهادة المحفوظ." });
  }
  db.zatcaSettings = settings;
  const actor = (req as any).user;
  appendAuditLog(db, "zatca.settings.saved", actor.id, actor.fullName, "حفظ مسودة بيانات الربط");
  await writeDB(db);
  res.json({ settings, status: "disabled", certificateExpiresAt: null });
}));

zatcaRouter.post("/api/zatca/test-connection", asyncRoute(async (_req, res) => {
  const environment = readDB().zatcaSettings?.environment;
  if (environment === "production") return res.status(400).json({ error: "اختبار الاتصال متاح في بيئات الاختبار فقط." });
  const target = environment === "simulation" ? "simulation" : "sandbox";
  try { res.json({ environment: target, httpStatus: await probeTestAuthority(target), checkedAt: new Date().toISOString() }); }
  catch { res.status(502).json({ error: "تعذّر الوصول إلى بيئة ZATCA التجريبية. تحقق من الاتصال بالإنترنت وأعد المحاولة." }); }
}));

for (const action of ["onboard", "complete", "renew", "test-submission"] as const) {
  zatcaRouter.post("/api/zatca/simulation/" + action, asyncRoute(async (req, res) => {
    const service = simulationFor(req);
    if (!service) return res.status(503).json({ error: missingSimulation });
    if (req.body?.confirm !== "SIMULATION_ONLY") return res.status(400).json({ error: "أكّد أن العملية تخص المحاكاة والبيانات الاصطناعية." });
    try {
      const settings = validateZatcaSettings(readDB().zatcaSettings);
      if (settings.environment !== "simulation") return res.status(400).json({ error: "احفظ اختيار بيئة المحاكاة أولًا." });
      if (action === "onboard") res.json(await service.onboard(settings, String(req.body.registration ?? ""), String(req.body.otp ?? "")));
      if (action === "complete") res.json(await service.complete());
      if (action === "renew") res.json(await service.renew(String(req.body.otp ?? "")));
      if (action === "test-submission") res.json(await service.testSubmission());
    } catch (error) {
      const message = error instanceof Error && /^[\u0600-\u06ff]/.test(error.message) ? error.message : "تعذّر إتمام عملية شهادة المحاكاة.";
      res.status(409).json({ error: message });
    }
  }));
}
