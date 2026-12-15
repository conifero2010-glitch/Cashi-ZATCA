import express from "express";
import { authenticate } from "../middleware/authenticate";
import { asyncRoute } from "../middleware/asyncRoute";
import { appendAuditLog, readDB, writeDB } from "../db/db";
import { backupConfig, backupHistory, createSnapshot, namedSnapshot, validateBackupLocation, verifySnapshot } from "../utils/maintenance";
import { edition } from "../utils/edition";

const router = express.Router();
const admin = authenticate(["admin"]);
const local = (req: express.Request, res: express.Response, next: express.NextFunction) =>
  ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") ? next() : res.sendStatus(403);

router.get("/api/maintenance/backups", local, admin, (_req, res) => {
  const db = readDB();
  res.json({ ...backupConfig(db), backups: backupHistory(db) });
});
router.put("/api/maintenance/backups", local, admin, asyncRoute(async (req, res) => {
  const db = readDB();
  if (db._verificationProfile) return res.sendStatus(403);
  const { location, retention } = req.body ?? {};
  if (!db.settings || typeof location !== "string" || location.length > 350 ||
      !Number.isSafeInteger(retention) || retention < 7 || retention > 365) return res.sendStatus(400);
  if (edition.id === "zatca" && location !== backupConfig(db).location) {
    return res.status(400).json({ error: "نسخ إصدار ZATCA تُحفظ في مجلد النسخ الاحتياطية الخاص به." });
  }
  db.settings.backupLocation = validateBackupLocation(location);
  db.settings.backupRetention = retention;
  const user = (req as any).user;
  appendAuditLog(db, "backup.configure", user.id, user.fullName, "Backup schedule configured");
  await writeDB(db);
  res.json(backupConfig(db));
}));
router.post("/api/maintenance/backups", local, admin, (_req, res) => {
  res.json(createSnapshot(readDB(), "manual"));
});
router.get("/api/maintenance/backups/:id/verify", local, admin, (req, res) => {
  const { sha256 } = verifySnapshot(namedSnapshot(req.params.id));
  res.json({ verified: true, sha256 });
});
router.get("/api/maintenance/backups/:id/download", local, admin, (req, res) => {
  const file = namedSnapshot(req.params.id);
  verifySnapshot(file);
  res.download(file, req.params.id + ".cashi");
});

export default router;
