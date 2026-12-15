import type { OrderType, SalesChannel } from "./types";

export type CashierMode = "dine-in" | "off-premises" | "apps";

export function cashierChannelOrderType(channel: Pick<SalesChannel, "id" | "orderType">): OrderType {
  return channel.orderType ?? (channel.id === "in-store" ? "dine_in" : channel.id === "takeaway" ? "takeaway" : "delivery");
}

export function cashierMode(orderType: OrderType, channelId: string): CashierMode {
  if (orderType === "dine_in") return "dine-in";
  return orderType === "takeaway" || channelId === "direct-delivery" ? "off-premises" : "apps";
}

export function cashierChannelGroups<T extends SalesChannel>(channels: T[]): Record<CashierMode, T[]> {
  const groups: Record<CashierMode, T[]> = { "dine-in": [], "off-premises": [], apps: [] };
  for (const channel of channels) {
    if (channel.isActive) groups[cashierMode(cashierChannelOrderType(channel), channel.id)].push(channel);
  }
  return groups;
}

export function preferredCashierChannel<T extends SalesChannel>(mode: CashierMode, choices: T[]): T | undefined {
  const preferredId = mode === "dine-in" ? "in-store" : mode === "off-premises" ? "direct-delivery" : "";
  return choices.find(channel => channel.id === preferredId) ?? choices[0];
}

export function cashierOrderLabel(orderType: OrderType, channelId: string, channelName?: string) {
  if (cashierMode(orderType, channelId) === "apps") {
    return channelName ? "تطبيق توصيل · " + channelName : "تطبيق توصيل";
  }
  return orderType === "dine_in" ? "صالة داخلية" : orderType === "takeaway" ? "سفري / استلام" : "توصيل مباشر";
}
