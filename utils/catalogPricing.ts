import { money } from "./financials";
import { channelPrice } from "./salesChannel";

export interface CatalogOption {
  id: string;
  nameAr: string;
  nameEn?: string;
  prices: Record<string, number>;
}
export interface ModifierGroup {
  id: string;
  nameAr: string;
  nameEn?: string;
  min: number;
  max: number;
  options: CatalogOption[];
}
export interface Selection {
  variantId?: string;
  modifierIds?: string[];
}

const named = (item: CatalogOption) => ({ id: item.id, nameAr: item.nameAr, nameEn: item.nameEn });

export function catalogQuote(product: any, channel: any, overrides: any[], selection: Selection = {}, vat = 15) {
  if (!channel || product.isActive === false || product.availability?.[channel.id] === false) return null;
  if (selection.variantId !== undefined && typeof selection.variantId !== "string") return null;
  const variants: CatalogOption[] = product.variants ?? [];
  const variant = variants.find(item => item.id === selection.variantId);
  if ((variants.length > 0) !== !!selection.variantId || (selection.variantId && !variant)) return null;
  const ids = selection.modifierIds ?? [];
  if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== "string") || new Set(ids).size !== ids.length) return null;
  const groups: ModifierGroup[] = product.modifierGroups ?? [];
  const selected: CatalogOption[] = [];
  for (const group of groups) {
    const matches = group.options.filter(option => ids.includes(option.id));
    if (matches.length < group.min || matches.length > group.max) return null;
    selected.push(...matches);
  }
  if (selected.length !== ids.length) return null;
  const componentPrice = (item: CatalogOption) => money(item.prices[channel.id] ??
    (channel.fallback === "base" ? item.prices["in-store"] : undefined));
  const base = variant ? componentPrice(variant) : money(channelPrice(product, channel, overrides));
  if (base === null) return null;
  const modifiers = selected.map(item => ({ ...named(item), minor: componentPrice(item) }));
  if (modifiers.some(item => item.minor === null)) return null;
  const configured = base + modifiers.reduce((sum, item) => sum + (item.minor ?? 0), 0);
  const rate = product.taxRate ?? vat;
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return null;
  const minor = product.taxInclusive === false ? configured + Math.round(configured * Math.round(rate * 100) / 10000) : configured;
  if (!Number.isSafeInteger(minor)) return null;
  return { minor, rate, variant: variant && { ...named(variant), minor: base }, modifiers };
}
