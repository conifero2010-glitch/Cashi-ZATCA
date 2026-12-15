const queueKey = "pos_offline_orders";

export function pendingOrders(): any[] {
  const raw = localStorage.getItem(queueKey);
  if (!raw) return [];
  const value = JSON.parse(raw);
  if (!Array.isArray(value)) throw new Error("Invalid pending orders storage");
  return value;
}

export function savePendingOrder(order: any) {
  const queue = pendingOrders();
  if (!queue.some(entry => entry?.id === order.id)) {
    localStorage.setItem(queueKey, JSON.stringify([...queue, order]));
    window.dispatchEvent(new Event("pos-pending-orders-changed"));
  }
  return queue.find(entry => entry?.id === order.id) ?? order;
}

export function acknowledgeOrder(id: string) {
  const queue = pendingOrders();
  localStorage.setItem(queueKey, JSON.stringify(queue.filter(entry => entry?.id !== id)));
  window.dispatchEvent(new Event("pos-pending-orders-changed"));
}
