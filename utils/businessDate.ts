export function businessTimeZone(db: any): string {
  return db.settings?.businessTimeZone || "Asia/Riyadh";
}

export function businessDate(value: string | Date, timeZone = "Asia/Riyadh"): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  return ["year", "month", "day"].map(type => parts.find(part => part.type === type)?.value).join("-");
}

export function shiftBusinessDate(shift: any, db: any): string {
  return shift.businessDate || businessDate(shift.openedAt, businessTimeZone(db));
}

export function getOrderBusinessDate(order: any, db: any): string {
  const shift = db.shifts.find((entry: any) => entry.id === order.shiftId);
  return shift ? shiftBusinessDate(shift, db) : businessDate(order.createdAt, businessTimeZone(db));
}
