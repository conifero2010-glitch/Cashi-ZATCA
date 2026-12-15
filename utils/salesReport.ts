import { allocateMinorUnits } from "./allocation";
import { businessTimeZone, getOrderBusinessDate, businessDate } from "./businessDate";
import { refundsInScope, summarizeSales } from "./financials";

const minor = (value: unknown) => Math.round((Number(value) || 0) * 100);

interface ItemBucket { name: string; qty: number; sales: number; cost: number }
interface CategoryBucket extends ItemBucket { id: string; items: Map<string, ItemBucket> }

export function buildSalesReport(db: any, orders: any[], shiftId?: string, from?: string, to?: string, selectRefund?: (refund: any) => boolean) {
  const sales = summarizeSales(db, orders, shiftId, from, to, selectRefund);
  const stock = new Map(db.products.map((item: any) => [item.id, item])) as Map<string, any>;
  const categoryNames = new Map(db.categories.map((item: any) => [item.id, item.nameAr || item.nameEn])) as Map<string, string>;
  const userNames = new Map(db.users.map((entry: any) => [entry.id, entry.fullName])) as Map<string, string>;
  const categories = new Map<string, CategoryBucket>();
  const cashiers = new Map<string, { id: string; name: string; sales: number; orders: number }>();
  const days = new Map<string, number>();
  const hours = new Map<string, { sales: number; orders: number }>();
  const timezone = businessTimeZone(db);
  const hourFormat = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", hourCycle: "h23" });
  const recordedRefundedQuantities = new Map<string, number>();
  let totalCost = 0;
  for (const refund of db.refunds || []) {
    for (const line of refund.lines || []) {
      const key = refund.orderId + ":" + line.itemId;
      recordedRefundedQuantities.set(key, (recordedRefundedQuantities.get(key) || 0) + line.quantity);
    }
  }

  function addActivity(date: string, timestamp: string, userId: string, userName: string, value: number, count: number) {
    days.set(date, (days.get(date) || 0) + value);
    const at = new Date(timestamp);
    if (Number.isFinite(at.getTime())) {
      const key = hourFormat.format(at) + ":00";
      const hour = hours.get(key) || { sales: 0, orders: 0 };
      hour.sales += value;
      hour.orders += count;
      hours.set(key, hour);
    }
    const cashier = cashiers.get(userId) || { id: userId, name: userName || userNames.get(userId) || "كاشير", sales: 0, orders: 0 };
    cashier.sales += value;
    cashier.orders += count;
    cashiers.set(userId, cashier);
  }

  function addItem(line: any, quantity: number, value: number, reverseCost = true) {
    const product = stock.get(line.productId);
    const categoryId = line.categoryId || product?.categoryId || "other";
    const category = categories.get(categoryId) || { id: categoryId, name: categoryNames.get(categoryId) || "أخرى", qty: 0, sales: 0, cost: 0, items: new Map() };
    const productId = line.productId || line.productNameSnapshot || "unassigned";
    const item = category.items.get(productId) || { name: line.productNameSnapshot || product?.nameAr || product?.nameEn || "صنف", qty: 0, cost: 0, sales: 0 };
    const cost = reverseCost ? minor(line.unitCostSnapshot ?? product?.cost) * quantity : 0;
    item.qty += quantity;
    item.cost += cost;
    item.sales += value;
    category.qty += quantity;
    category.sales += value;
    category.cost += cost;
    totalCost += cost;
    category.items.set(productId, item);
    categories.set(categoryId, category);
  }

  for (const order of orders) {
    const legacyRefund = minor(order.legacyRefundedAmount ?? order.refundedAmount);
    const net = minor(order.total) - legacyRefund;
    addActivity(getOrderBusinessDate(order, db), order.createdAt, order.cashierId || "unknown", order.cashierName, net, 1);
    const lines = order.items || [];
    const weights = lines.map((line: any) => Math.max(0, minor(line.lineTotal ?? Number(line.unitPrice) * line.quantity)));
    const shared = net >= 0 && weights.some(Boolean) ? allocateMinorUnits(net, weights) : weights.map(() => 0);
    lines.forEach((line: any, index: number) => {
      const legacyQty = Math.max(0, (line.refundedQuantity || 0) - (recordedRefundedQuantities.get(order.id + ":" + line.id) || 0));
      addItem(line, Number(line.quantity) - legacyQty, shared[index]);
    });
    if (net && !weights.some(Boolean)) addItem({ productNameSnapshot: "أصناف غير مصنفة" }, 0, net);
  }

  const refunds = refundsInScope(db, shiftId, from, to).filter(selectRefund ?? (() => true));
  const originalOrders = new Map(db.orders.map((entry: any) => [entry.id, entry])) as Map<string, any>;
  for (const refund of refunds) {
    addActivity(refund.businessDate || businessDate(refund.createdAt, timezone), refund.createdAt, refund.createdBy, "", -minor(refund.amount), 0);
    const original = originalOrders.get(refund.orderId);
    for (const line of refund.lines || []) {
      const item = original?.items?.find((entry: any) => entry.id === line.itemId) || line;
      addItem(item, -line.quantity, -minor(line.amount), !!item.inventoryDeductions?.length);
    }
  }

  const present = <T extends ItemBucket>(item: T) => ({ ...item, sales: item.sales / 100, cost: item.cost / 100, profit: (item.sales - item.cost) / 100 });
  const categoryDetails = [...categories.values()].map(category => ({ ...present(category),
    items: [...category.items.values()].map(present).sort((a, b) => b.sales - a.sales) })).sort((a, b) => b.sales - a.sales);
  return {
    ...sales, totalCost: totalCost / 100, profit: (minor(sales.totalSales) - totalCost) / 100,
    avgOrderValue: sales.orderCount ? Math.round(minor(sales.totalSales) / sales.orderCount) / 100 : 0,
    categoryDetails,
    categorySales: categoryDetails.map(category => ({ name: category.name, value: category.sales })),
    chartData: [...days].filter(([date]) => date).sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, sales: value / 100 })),
    hourly: [...hours].sort(([a], [b]) => a.localeCompare(b)).map(([hour, line]) => ({ hour, ...line, sales: line.sales / 100 })),
    staffPerformance: [...cashiers.values()].map(cashier => ({ ...cashier, sales: cashier.sales / 100 })).sort((a, b) => b.sales - a.sales),
    topSelling: categoryDetails.flatMap(category => category.items).sort((a, b) => b.qty - a.qty).slice(0, 5),
  };
}
