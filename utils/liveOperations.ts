import { createHash } from "node:crypto";

export const beginTestingPhrase = "بدء تسجيل بيانات الاختبار";
export const startLivePhrase = "بدء التشغيل الفعلي";
const collections = ["orders", "refunds", "shifts", "cash_movements", "expenses", "held_orders",
  "held_archive", "print_jobs", "customer_ledger", "sync_reconciliation", "historical_decisions"] as const;
const balanceFields = ["totalSpent", "visitsCount", "loyaltyPoints", "creditBalance"] as const;
const validId = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= 180;
const testingMarker = "_testingSession";

export function primaryOwner(db: any) {
  if (validId(db.ownerUserId)) return db.ownerUserId;
  const setup = Date.parse(db.settings?.setupCompletedAt ?? "");
  if (!Number.isFinite(setup)) return undefined;
  const candidates = db.users.filter((user: any) => {
    const date = Date.parse(user.createdAt);
    return user.role === "admin" && typeof user.passwordHash === "string" && date <= setup && setup - date <= 5_000;
  });
  return candidates.length === 1 ? candidates[0].id : undefined;
}

export function canStartTesting(db: any) {
  return !db.liveOperations && collections.every(key => db[key] === undefined || (Array.isArray(db[key]) && !db[key].length)) &&
    (db.inventory_transactions ?? []).every((row: any) => !row.orderId && !row.refundId && !["sale", "refund"].includes(row.reason));
}

export function openTesting(db: any, id: string, time: string) {
  db.liveOperations = { phase: "testing", id, startedAt: time, stockReviews: [],
    balances: Object.fromEntries((db.customers ?? []).map((customer: any) => [customer.id,
      Object.fromEntries(balanceFields.filter(field => Object.hasOwn(customer, field)).map(field => [field, customer[field]]))])) };
}

function stockKey(kind: string, id: string) { return kind + ":" + id; }
function stockById(db: any, id: string) {
  const raw = (db.inventory_items ?? []).some((row: any) => row.id === id);
  const product = (db.products ?? []).some((row: any) => row.id === id && typeof row.quantity === "number");
  return raw === product ? undefined : stockKey(raw ? "inventory_items" : "products", id);
}

export function tagTestCommit(previous: any, next: any) {
  const testing = previous?.liveOperations;
  if (testing?.phase !== "testing" || next.liveOperations?.id !== testing.id || next.liveOperations.phase !== "testing") return;
  const newMoves: any[] = [];
  for (const key of [...collections, "inventory_transactions"] as const) {
    const old = new Map((previous[key] ?? []).map((row: any) => [row.id, row[testingMarker]]));
    for (const row of next[key] ?? []) {
      if (old.has(row.id)) continue;
      if (key !== "inventory_transactions" || ["sale", "refund"].includes(row.reason)) row[testingMarker] = testing.id;
      if (key === "inventory_transactions") newMoves.push(row);
    }
  }
  const known = new Map<string, number>();
  for (const row of newMoves) {
    const purchase = row.type === "purchase";
    const key = purchase ? stockKey("inventory_items", row.itemId) : stockById(next, row.inventoryItemId);
    const quantity = purchase ? row.quantityChange : row.changeQty;
    if (key && (purchase || row[testingMarker] === testing.id) && Number.isFinite(quantity)) {
      known.set(key, (known.get(key) ?? 0) + quantity);
    }
  }
  const reviews = new Set<string>(testing.stockReviews);
  for (const kind of ["inventory_items", "products"] as const) {
    const now = new Map<string, number>((next[kind] ?? []).map((item: any) => [item.id, item.quantity]));
    for (const item of previous[kind] ?? []) {
      if (item.quantity === undefined && !now.has(item.id)) continue;
      const key = stockKey(kind, item.id);
      const quantity = now.get(item.id);
      if (quantity === item.quantity && !known.has(key)) continue;
      if (!Number.isFinite(quantity) || !Number.isFinite(item.quantity) ||
          Math.abs((quantity! - item.quantity) - (known.get(key) ?? 0)) > 1e-7) reviews.add(key);
    }
  }
  next.liveOperations.stockReviews = [...reviews];
}

export function livePlan(db: any) {
  const phase = db.liveOperations?.phase === "live" ? "live" : db.liveOperations?.phase === "testing" ? "testing" :
    canStartTesting(db) ? "available" : "review";
  const id = db.liveOperations?.id;
  const groups = collections.map(key => {
    const rows = db[key] ?? [];
    return { key, total: rows.length, rows: phase === "testing" ?
      rows.filter((row: any) => row[testingMarker] === id).map((row: any) => ({
        id: row.id, number: row.orderNumber ?? row.shiftNumber, time: row.createdAt ?? row.openedAt ?? row.closedAt ?? row.date,
        amount: row.total ?? row.amount ?? row.openingCash, state: row.status,
      })) : [] };
  });
  const errors: string[] = [];
  if (phase === "review") errors.push("توجد معاملات سابقة لا تحمل تعريف اختبار موثوقاً. يلزم فصلها في مسار مراجعة مستقل.");
  if (phase === "testing" && groups.some(group => group.rows.length !== group.total)) errors.push("توجد سجلات مالية غير معرّفة ضمن جلسة الاختبار.");
  if ((db.shifts ?? []).some((row: any) => row.status !== "closed")) errors.push("أغلق جميع الورديات قبل المتابعة.");
  if ((db.held_orders ?? []).length) errors.push("سوِّ الطلبات المعلّقة قبل المتابعة.");
  if ((db.sync_reconciliation ?? []).some((row: any) => row.status === "pending")) errors.push("سوِّ المعاملات غير المزامنة أو قيد المراجعة.");
  const stock = new Map<string, number>();
  const testMoves = (db.inventory_transactions ?? []).filter((row: any) => phase === "testing" && row[testingMarker] === id);
  const orderIds = new Set(groups.find(group => group.key === "orders")?.rows.map((row: any) => row.id));
  const refundIds = new Set(groups.find(group => group.key === "refunds")?.rows.map((row: any) => row.id));
  for (const row of testMoves) {
    const key = stockById(db, row.inventoryItemId);
    if (!key || !Number.isFinite(row.changeQty) || !orderIds.has(row.orderId) ||
        (row.reason === "refund" ? (!(row.changeQty > 0) || !refundIds.has(row.refundId)) : (row.reason !== "sale" || !(row.changeQty < 0)))) {
      errors.push("تعذّر إسناد إحدى الحركات المخزنية بوضوح إلى فاتورة أو مرتجع اختبار.");
      continue;
    }
    stock.set(key, (stock.get(key) ?? 0) + row.changeQty);
  }
  const stockChanges = [...stock].flatMap(([key, delta]) => {
    const [kind, ...parts] = key.split(":");
    const id = parts.join(":");
    const item = db[kind].find((row: any) => row.id === id);
    const after = item.quantity - delta;
    if (!Number.isFinite(after) || after < -1e-7 || db.liveOperations.stockReviews.includes(key)) {
      errors.push("يحتاج رصيد صنف مخزني متأثر إلى مراجعة يدوية قبل بدء التشغيل الفعلي.");
      return [];
    }
    return [{ kind, id, name: item.nameAr ?? item.name ?? id, before: item.quantity, after: Math.max(0, Number(after.toFixed(9))) }];
  });
  if (phase === "testing") {
    for (const row of db.orders) {
      if (row.fiscalReceiptId || row.fiscalUuid || row.zatcaSubmission || row.zatcaStatus || row.taxAuthorityReceipt) {
        errors.push("توجد فاتورة مرتبطة بإصدار ضريبي فعلي وتحتاج إلى مراجعة محاسبية.");
        break;
      }
    }
  }
  const token = createHash("sha256").update(JSON.stringify([db._syncRevision ?? 0, id, phase, groups, stockChanges])).digest("hex");
  return { phase, errors: [...new Set(errors)], groups, stock: stockChanges, testMovementCount: testMoves.length, token };
}

export function closeTesting(db: any, plan: ReturnType<typeof livePlan>, backup: { id: string; sha256: string },
    actor: { id: string }, externalPrints: unknown[]) {
  if (plan.phase !== "testing" || plan.errors.length) throw new Error("لم تكتمل شروط الانتقال.");
  const { id, startedAt, balances } = db.liveOperations;
  const archived = Object.fromEntries(collections.map(key => [key, db[key] ?? []]));
  for (const key of collections) if (Array.isArray(db[key])) db[key] = [];
  archived.inventory_transactions = (db.inventory_transactions ?? []).filter((row: any) => row[testingMarker] === id);
  db.inventory_transactions = (db.inventory_transactions ?? []).filter((row: any) => row[testingMarker] !== id);
  for (const row of plan.stock) db[row.kind].find((item: any) => item.id === row.id).quantity = row.after;
  for (const customer of db.customers ?? []) {
    const original = Object.hasOwn(balances, customer.id) ? balances[customer.id] : Object.fromEntries(balanceFields.map(field => [field, 0]));
    for (const field of balanceFields) {
      if (Object.hasOwn(original, field)) customer[field] = original[field];
      else delete customer[field];
    }
  }
  const finishedAt = new Date().toISOString();
  db.liveOperations = { phase: "live", id, startedAt, finishedAt, actorId: actor.id, backup };
  db.testingArchive = { id, startedAt, finishedAt, records: archived, externalPrints };
  return db.liveOperations;
}

