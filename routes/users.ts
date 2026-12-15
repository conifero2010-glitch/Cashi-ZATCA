import { randomUUID } from "node:crypto";
import { asyncRoute } from "../middleware/asyncRoute";
import express from "express";
import { readDB, writeDB, appendAuditLog } from "../db/db";
import { generateSalt, hashWithSalt, verifyCredential, publicUser } from "../utils/hashing";
import { authenticate } from "../middleware/authenticate";
import { primaryOwner } from "../utils/liveOperations";

const router = express.Router();

// عرض الموظفين النشطين
router.get("/api/users", authenticate(["admin", "manager", "cashier"]), (req, res) => {
  const db = readDB();
  const users = (db.users || []).filter((u: any) => u.isActive);
  res.json(users.map(publicUser));
});

// إضافة موظف جديد
router.post("/api/users", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  const { fullName, username, role, pinCode, password } = req.body;
  const actor = (req as any).user;
  if (actor.role !== "admin" && ["admin", "manager"].includes(role)) return res.sendStatus(403);
  if (!fullName || !["admin", "manager", "cashier", "waiter"].includes(role) || typeof pinCode !== "string" || !/^\d{4}$/.test(pinCode) || (password && (typeof password !== "string" || password.length < 10 || password.length > 256))) {
    return res.status(400).json({ error: "الرجاء تعبئة الحقول المطلوبة (الاسم الكامل، الدور، رمز PIN)" });
  }
  const db = readDB();
  
  // التحقق من تكرار الـ PIN للموظفين النشطين
  const pinDuplicate = db.users.some((u: any) => {
    if (!u.isActive) return false;
    return verifyCredential(pinCode, u.pinHash ?? u.pinCode, u.pinSalt);
  });
  if (pinDuplicate) {
    return res.status(400).json({ error: "رمز PIN هذا مستخدم بالفعل من قبل موظف آخر" });
  }
  
  if (username && db.users.some((u: any) => u.username === username && u.isActive)) {
    return res.status(400).json({ error: "اسم المستخدم هذا مكرر بالفعل" });
  }

  const salt = generateSalt();
  const passwordSalt = password ? generateSalt() : undefined;
  const newUser = {
    id: randomUUID(),
    fullName,
    username: username || "",
    role,
    pinSalt: salt,
    pinHash: hashWithSalt(pinCode, salt),
    passwordSalt,
    passwordHash: password ? hashWithSalt(password, passwordSalt) : undefined,
    isActive: true,
    createdAt: new Date().toISOString()
  };

  db.users.push(newUser);
  
  const userId = (req as any).user ? (req as any).user.id : "system";
  const userName = (req as any).user ? (req as any).user.fullName : "مسؤول";
  appendAuditLog(db, "إضافة موظف", userId, userName, `تم تسجيل موظف جديد: ${fullName} بدور: ${role}`, { entityId: newUser.id, after: publicUser(newUser) });
  await writeDB(db);
  res.json(publicUser(newUser));
}));

// تعديل بيانات موظف
router.put("/api/users/:id", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { fullName, username, role, pinCode, password, isActive } = req.body;
  const db = readDB();
  const user = db.users.find((u: any) => u.id === id);

  if (!user) {
    return res.status(404).json({ error: "المستخدم غير موجود" });
  }

  const actor = (req as any).user;
  if (id === primaryOwner(db) && actor.id !== id) return res.sendStatus(403);
  if (actor.role !== "admin" && (["admin", "manager"].includes(user.role) || ["admin", "manager"].includes(role))) return res.sendStatus(403);
  if (role !== undefined && !["admin", "manager", "cashier", "waiter"].includes(role)) return res.sendStatus(400);
  if ((pinCode && (typeof pinCode !== "string" || !/^\d{4}$/.test(pinCode))) || (password && (typeof password !== "string" || password.length < 10 || password.length > 256))) return res.sendStatus(400);
  if (user.role === "admin" && (isActive === false || (role && role !== "admin")) && !db.users.some((entry: any) => entry.id !== id && entry.role === "admin" && entry.isActive)) return res.sendStatus(409);
  const before = publicUser(user);

  // التحقق من عدم تكرار الـ PIN
  if (pinCode) {
    const pinDuplicate = db.users.some((u: any) => {
      if (u.id === id || !u.isActive) return false;
      return verifyCredential(pinCode, u.pinHash ?? u.pinCode, u.pinSalt);
    });
    if (pinDuplicate) {
      return res.status(400).json({ error: "رمز PIN هذا مستخدم بالفعل من قبل موظف آخر" });
    }
    const salt = generateSalt();
    delete user.pinCode;
    user.pinSalt = salt;
    user.pinHash = hashWithSalt(pinCode, salt);
  }

  if (username && db.users.some((u: any) => u.username === username && u.id !== id && u.isActive)) {
    return res.status(400).json({ error: "اسم المستخدم هذا مكرر بالفعل لموظف آخر" });
  }

  user.fullName = fullName || user.fullName;
  user.username = username !== undefined ? username : user.username;
  user.role = role || user.role;
  if (isActive !== undefined) user.isActive = !!isActive;

  if (password) {
    const salt = generateSalt();
    user.passwordSalt = salt;
    user.passwordHash = hashWithSalt(password, salt);
  }

  user.updatedAt = new Date().toISOString();
  if (pinCode || password || role !== undefined || isActive !== undefined) user.authVersion = (user.authVersion ?? 0) + 1;

  const userId = (req as any).user ? (req as any).user.id : "system";
  const userName = (req as any).user ? (req as any).user.fullName : "مسؤول";
  appendAuditLog(db, "تعديل موظف", userId, userName, `تم تعديل بيانات الموظف: ${user.fullName}`, { entityId: user.id, before, after: publicUser(user) });
  await writeDB(db);
  res.json(publicUser(user));
}));

// حذف موظف (تعطيله)
router.delete("/api/users/:id", authenticate(["admin", "manager"]), asyncRoute(async (req, res) => {
  const { id } = req.params;
  const db = readDB();
  const user = db.users.find((u: any) => u.id === id);

  if (user) {
    const actor = (req as any).user;
    if (id === primaryOwner(db) && actor.id !== id) return res.sendStatus(403);
    if (actor.role !== "admin" && ["admin", "manager"].includes(user.role)) return res.sendStatus(403);
    if (user.role === "admin" && !db.users.some((entry: any) => entry.id !== id && entry.role === "admin" && entry.isActive)) return res.sendStatus(409);
    const before = publicUser(user);
    user.authVersion = (user.authVersion ?? 0) + 1;
    user.isActive = false;
    user.deletedAt = new Date().toISOString();
    
    const userId = (req as any).user ? (req as any).user.id : "system";
    const userName = (req as any).user ? (req as any).user.fullName : "مسؤول";
    appendAuditLog(db, "تعطيل موظف", userId, userName, `تم تعطيل/حذف الموظف: ${user.fullName}`, { entityId: user.id, before, after: publicUser(user) });
    await writeDB(db);
    res.json({ success: true });
  } else {
    res.status(404).json({ error: "المستخدم غير موجود" });
  }
}));

export default router;
