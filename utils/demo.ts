import { readDB, writeDB, freshDatabase } from "../db/db";
import { hashWithSalt, generateSalt } from "./hashing";
import { businessDate } from "./businessDate";

export async function seedDemo(reset = false) {
  const current = readDB();
  if (!current._verificationProfile) throw new Error("Demo requires an isolated database");
  if (current.settings && !reset) return;
  const db = freshDatabase(current._verificationProfile);
  const now = new Date().toISOString();
  const salt = generateSalt();
  db.settings = { businessNameAr: "مطعم كاشي التجريبي", businessNameEn: "Cashi Demo Restaurant", currency: "SAR",
    vatRate: 15, businessTimeZone: "Asia/Riyadh", setupCompletedAt: now };
  db.users.push({ id: "demo-manager", fullName: "مدير تجريبي", username: "test_demo", role: "admin", isActive: true,
    pinSalt: salt, pinHash: hashWithSalt("6482", salt), createdAt: now, authVersion: (current.users[0]?.authVersion ?? 0) + 1 });
  db.categories.push({ id: "demo-menu", nameAr: "وجبات تجريبية", nameEn: "Demo meals", isActive: true, sortOrder: 0 });
  db.products.push({ id: "demo-burger", nameAr: "برجر تجريبي", nameEn: "Demo burger", categoryId: "demo-menu",
    price: 20, cost: 8, isActive: true, trackInventory: false, quantity: 0 });
  db.customers.push({ id: "demo-customer", name: "عميل تجريبي", email: "", phone: "", creditBalance: 0 });
  const day = businessDate(now, "Asia/Riyadh");
  db.shifts.push({ id: "demo-shift", shiftNumber: 1, cashierId: "demo-manager", cashierName: "مدير تجريبي",
    status: "closed", businessDate: day, openingCash: 100, openedAt: now, closedAt: now, actualCash: 120, expectedCash: 120 });
  db.orders.push({ id: "demo-order", orderNumber: 1, shiftId: "demo-shift", status: "completed", orderType: "dine_in", channelId: "in-store",
    subtotal: 20, total: 20, taxAmount: 2.61, createdAt: now, businessDate: day, cashierId: "demo-manager", cashierName: "مدير تجريبي",
    items: [{ id: "demo-line", productId: "demo-burger", productNameSnapshot: "برجر تجريبي", unitPrice: 20, unitCostSnapshot: 8, quantity: 1, lineTotal: 20 }],
    payments: [{ method: "cash", amount: 20, tendered: 20, changeDue: 0 }] });
  await writeDB(db, current);
}
