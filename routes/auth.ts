import express from "express";
import { appendAuditLog, readDB, writeDB } from "../db/db";
import { generateSalt, hashWithSalt, generateToken, publicUser, verifyCredential } from "../utils/hashing";
import { asyncRoute } from "../middleware/asyncRoute";
import { authenticate } from "../middleware/authenticate";
import { attemptLimit } from "../middleware/attemptLimit";

const router = express.Router();
const limit = attemptLimit(10, 60_000);

function loginBy(field: "password" | "pin", remoteManager = false) {
  return asyncRoute(async (req, res) => {
    const db = readDB();
    const credential = req.body[field];
    if (typeof credential !== "string" || !credential.length || credential.length > 256 || (field === "pin" && !/^\d{4,8}$/.test(credential))) return res.sendStatus(400);
    const hashKey = field + "Hash";
    const saltKey = field + "Salt";
    const user = db.users.find((entry: any) => entry.isActive &&
      (field !== "password" || entry.username === req.body.username) &&
      (!remoteManager || ["admin", "manager"].includes(entry.role)) &&
      verifyCredential(credential, entry[hashKey] ?? (field === "pin" ? entry.pinCode : undefined), entry[saltKey]));
    if (!user) return res.status(401).json({ error: "بيانات الدخول غير صحيحة" });
    if (!user[hashKey]?.startsWith("scrypt$")) {
      user[saltKey] = generateSalt();
      user[hashKey] = hashWithSalt(credential, user[saltKey]);
      if (field === "pin") delete user.pinCode;
    }
    appendAuditLog(db, "دخول", user.id, user.fullName, remoteManager ? "لوحة المدير" : "تسجيل الدخول", { entityId: user.id });
    await writeDB(db);
    const token = generateToken({ id: user.id, username: user.username, role: user.role, version: user.authVersion ?? 0 });
    res.json({ success: true, token, user: publicUser(user) });
  });
}

router.post("/api/auth/login", limit, loginBy("password"));
router.post("/api/auth/pin-login", limit, loginBy("pin"));
router.post("/api/manager/auth", limit, loginBy("pin", true));
router.post("/api/auth/logout", authenticate(), asyncRoute(async (req, res) => {
  const { sid, expiry } = (req as any).session;
  const db = readDB();
  db.revoked_sessions = (db.revoked_sessions || []).filter((session: any) => session.expiry > Date.now());
  db.revoked_sessions.push({ sid, expiry });
  await writeDB(db);
  res.sendStatus(204);
}));

export default router;
