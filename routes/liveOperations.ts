import express from "express";
import { randomUUID } from "node:crypto";
import { authenticate } from "../middleware/authenticate";
import { asyncRoute } from "../middleware/asyncRoute";
import { attemptLimit } from "../middleware/attemptLimit";
import { appendAuditLog, readDB, writeDB } from "../db/db";
import { verifyCredential } from "../utils/hashing";
import { createSnapshot, namedSnapshot, verifySnapshot } from "../utils/maintenance";
import { beginTestingPhrase, closeTesting, livePlan, openTesting, primaryOwner, startLivePhrase } from "../utils/liveOperations";
import type { SalePrintJob } from "../utils/salePrintQueue";

export type LiveOperationsHost = {
  pending: () => Promise<boolean>;
  exclusive: () => (() => void) | undefined;
  prints: (ids: Set<string>) => SalePrintJob[];
  forgetPrints: (ids: Set<string>) => void;
};
const prefix = "/api/maintenance/live-operations";
const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
const rate = attemptLimit(8, 60_000, req => `${req.ip}:${req.params.action}`);

export function liveOperationsRoutes(host: LiveOperationsHost) {
  const router = express.Router();
  const auth = authenticate(["admin"]);
  const owner: express.RequestHandler = (req, res, next) => {
    if (!loopback.includes(req.socket.remoteAddress ?? "") || primaryOwner(readDB()) !== (req as any).user.id) {
      return res.status(403).json({ error: "هذه العملية متاحة فقط لحساب مالك كاشي من هذا الجهاز." });
    }
    next();
  };
  const sharedHost = () => !!process.env.MONGODB_URI ||
    !!(process.env.CASHI_LISTEN_HOST && !["localhost", ...loopback].includes(process.env.CASHI_LISTEN_HOST));
  function preview(db: any) {
    const plan = livePlan(db);
    const ids = new Set<string>(plan.groups.find(group => group.key === "orders")?.rows.map(row => row.id));
    const prints = host.prints(ids);
    if (sharedHost() || db.settings?.cloudSyncEnabled) plan.errors.push("يتطلب الانتقال قاعدة بيانات محلية بدون مزامنة خارجية.");
    if (prints.some(job => job.state === "printing")) plan.errors.push("انتظر انتهاء مهام الطباعة الجارية.");
    return { plan, ids, prints };
  }
  router.get(prefix, auth, owner, (_req, res) => {
    const { plan, prints } = preview(readDB());
    res.set("Cache-Control", "no-store").json({ ...plan, prints });
  });
  router.post(prefix + "/:action", rate, auth, owner, asyncRoute(async (req, res) => {
    const finish = req.params.action === "finish";
    if (!finish && req.params.action !== "begin") return res.sendStatus(404);
    const body = req.body ?? {};
    if (!req.is("application/json") || body.phrase !== (finish ? startLivePhrase : beginTestingPhrase)) {
      return res.status(400).json({ error: "أدخل عبارة التأكيد كما تظهر." });
    }
    const actor = (req as any).user;
    if (!verifyCredential(body.password, actor.passwordHash, actor.passwordSalt)) {
      return res.status(401).json({ error: "كلمة مرور المالك غير صحيحة." });
    }
    const release = host.exclusive();
    if (!release) return res.status(409).json({ error: "انتظر انتهاء عمليات كاشي الأخرى ثم أعد المحاولة." });
    try {
      if (await host.pending()) return res.status(409).json({ error: "سوِّ الفواتير المعلّقة على هذا الجهاز قبل المتابعة." });
      const db = readDB();
      const { plan, ids, prints } = preview(db);
      if (plan.errors.length || plan.phase !== (finish ? "testing" : "available")) {
        return res.status(409).json({ error: plan.errors[0] ?? "هذه العملية غير متاحة في الحالة الحالية." });
      }
      if (body.token !== plan.token) return res.status(409).json({ error: "تغيّرت البيانات بعد المعاينة. افتح معاينة جديدة." });
      db.ownerUserId = actor.id;
      if (!finish) {
        openTesting(db, randomUUID(), new Date().toISOString());
        appendAuditLog(db, "operations.testing.begin", actor.id, actor.fullName, "بدء جلسة اختبار صريحة", { entityId: db.liveOperations.id });
        await writeDB(db);
        return res.json({ phase: "testing" });
      }
      let backup;
      try {
        backup = createSnapshot({ ...db, testingPrintEvidence: prints }, "before-live");
        if (verifySnapshot(namedSnapshot(backup.id)).sha256 !== backup.sha256) throw new Error();
      } catch {
        return res.status(409).json({ error: "تعذّر إنشاء النسخة الاحتياطية الكاملة أو التحقق منها. لم تتغير البيانات." });
      }
      const state = closeTesting(db, plan, backup, actor, prints);
      appendAuditLog(db, "operations.live.begin", actor.id, actor.fullName, "بدء التشغيل الفعلي وأرشفة سجلات الاختبار", {
        entityId: state.id, after: { backup, records: plan.groups.map(group => ({ name: group.key, count: group.rows.length })),
          stockChanges: plan.stock }
      });
      await writeDB(db);
      host.forgetPrints(ids);
      return res.json({ phase: "live", backup: backup.id });
    } finally { release(); }
  }));
  return router;
}

