export function resolveChannel(channels: any[], orderType: string, requestedId?: string) {
  if (!["dine_in", "takeaway", "delivery"].includes(orderType)) return undefined;
  const id = requestedId ?? (orderType === "dine_in" ? "in-store" : orderType === "delivery" && channels.some(channel => channel.id === "direct-delivery" && channel.isActive) ? "direct-delivery" : "takeaway");
  return channels.find(channel => channel.id === id && channel.isActive && (
    channel.orderType ? channel.orderType === orderType : id === "in-store" ? orderType === "dine_in" : orderType !== "dine_in"
  ));
}

export function channelPrice(product: any, channel: any, prices: any[]): number {
  const custom = prices.find(price => price.itemId === product.id && price.channelId === channel.id);
  if (custom) return Number(custom.price);
  if (Object.hasOwn(product.prices ?? {}, channel.id)) return Number(product.prices[channel.id]);
  if (channel.fallback === "none" || (product.prices && channel.fallback === undefined)) return NaN;
  if (channel.fallback === "base") return Number(product.prices?.["in-store"] ?? product.price);
  if (channel.fallback === "markup") {
    return Math.round((Number(product.prices?.["in-store"] ?? product.price) * (1 + Number(channel.defaultMarkupPercent ?? 0) / 100) + Number.EPSILON) * 100) / 100;
  }
  if (channel.id !== "in-store" && channel.id !== "takeaway" && Number(product.deliveryPrice) > 0) return Number(product.deliveryPrice);
  return Math.round((Number(product.price) * (1 + Number(channel.defaultMarkupPercent ?? 0) / 100) + Number.EPSILON) * 100) / 100;
}
