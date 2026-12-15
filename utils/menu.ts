import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { money } from "./financials";

export const menuLimit = 8 * 1024 * 1024;
export const menuModes = ["add", "update", "merge", "replace"] as const;
export type MenuMode = typeof menuModes[number];
const identifier = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const reservedIds = ["constructor", "prototype", "__proto__", "toString", "valueOf"];
const imageTypes = /^(?:image\/(png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const selectionLimit = 50;

export function safeId(value: unknown): value is string {
  return typeof value === "string" && identifier.test(value) && !reservedIds.includes(value);
}
function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function record(value: any, label: string): Record<string, any> {
  requireValid(value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype, label + " must be an object");
  return value;
}
function list(value: any, label: string, limit = 2000): any[] {
  requireValid(Array.isArray(value) && value.length <= limit, label + " must be a bounded array");
  return value;
}
function text(value: any, label: string, max = 160): string {
  requireValid(typeof value === "string" && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value), label + " is invalid");
  return value.trim();
}
function named(row: any, label: string) {
  record(row, label);
  requireValid(safeId(row.id), label + " has an invalid stable ID");
  const nameAr = text(row.nameAr ?? "", label + " Arabic name");
  const nameEn = text(row.nameEn ?? "", label + " English name");
  requireValid(nameAr || nameEn, label + " requires a name");
  return { id: row.id as string, nameAr: nameAr || nameEn, nameEn };
}
function boolean(value: any, fallback: boolean) {
  requireValid(value === undefined || typeof value === "boolean", "Expected a boolean");
  return value ?? fallback;
}
function amount(value: any, label: string) {
  const cents = money(value);
  requireValid(typeof value === "number" && cents !== null && cents <= 100000000, label + " must be an amount with up to two decimal places");
  return cents / 100;
}
function channelValues(value: any, channels: Set<string>, label: string, validate: (value: any, key: string) => any) {
  return Object.fromEntries(Object.entries(record(value ?? {}, label)).map(([key, entry]) => {
    requireValid(channels.has(key), label + " references unknown channel " + key);
    return [key, validate(entry, key)];
  }));
}
function unique<T extends { id: string }>(rows: T[], label: string) {
  requireValid(new Set(rows.map(row => row.id)).size === rows.length, "Duplicate ID in " + label);
  return rows;
}
export function embeddedMenuImage(value: string) {
  const match = value.startsWith("data:") && imageTypes.exec(value.slice(5));
  requireValid(match, "Images must be embedded PNG, JPEG or WebP");
  const data = Buffer.from(match[2], "base64");
  requireValid(data.length <= 512 * 1024 && data.toString("base64") === match[2], "Invalid or oversized image");
  const magic = match[1] === "png" ? data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) :
    match[1] === "jpeg" ? data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")) :
    data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP";
  requireValid(magic, "Image file signature does not match its format");
  return value;
}

export function parseMenu(input: any) {
  record(input, "Menu");
  requireValid(input.schemaVersion === 1 && input.currency === "SAR", "Expected menu schema 1 and SAR currency");
  const salesChannels = unique(list(input.salesChannels, "Channels", 100).map((row, i) => {
    const channel = named(row, "Channel " + (i + 1));
    const orderType = row.orderType ?? (row.id === "in-store" ? "dine_in" : row.id === "takeaway" ? "takeaway" : "delivery");
    requireValid(["dine_in", "takeaway", "delivery"].includes(orderType), "Invalid sales channel order type");
    if (row.id === "in-store") requireValid(orderType === "dine_in", "in-store is a dine-in channel");
    if (row.id === "takeaway") requireValid(orderType === "takeaway", "takeaway is a takeaway channel");
    const fallback = row.fallback ?? "none";
    requireValid(["none", "base", "markup", "legacy"].includes(fallback), "Invalid channel fallback");
    return { ...channel, name: channel.nameAr, orderType, fallback, isActive: boolean(row.isActive, true),
      defaultMarkupPercent: amount(row.defaultMarkupPercent ?? 0, "Channel markup") };
  }), "channels");
  const channelIds = new Set(salesChannels.map(row => row.id));
  const sortOrder = (value: any) => {
    requireValid(value === undefined || (Number.isSafeInteger(value) && value >= 0), "Invalid display order");
    return value ?? 0;
  };
  const categories = unique(list(input.categories, "Categories").map((row, i) => {
    const category = named(row, "Category " + (i + 1));
    requireValid(row.parentId == null || safeId(row.parentId), "Invalid parent category");
    return { ...category, parentId: row.parentId ?? null, isActive: boolean(row.isActive, true), sortOrder: sortOrder(row.sortOrder) };
  }), "categories");
  const categoryIds = new Set(categories.map(row => row.id));
  for (const category of categories) {
    const visited = new Set([category.id]);
    for (let parent = category.parentId; parent; parent = categories.find(row => row.id === parent)?.parentId) {
      requireValid(categoryIds.has(parent) && !visited.has(parent), "Missing parent or category cycle");
      visited.add(parent);
    }
  }
  const prices = (value: any) => channelValues(value, channelIds, "Prices", amount) as Record<string, number>;
  const option = (row: any) => ({ ...named(row, "Option"), prices: prices(row.prices) });
  const products = unique(list(input.products, "Products").map((row, i) => {
    const product = named(row, "Product " + (i + 1));
    requireValid(row.categoryId == null || categoryIds.has(row.categoryId), "Unknown product category for " + product.id);
    requireValid(row.recipeId == null || safeId(row.recipeId), "Invalid recipe reference");
    const groups = unique(list(row.modifierGroups ?? [], "Modifier groups", selectionLimit).map(group => {
      const options = unique(list(group?.options, "Modifier options", selectionLimit).map(option), "modifier options");
      requireValid(Number.isInteger(group.min) && Number.isInteger(group.max) && group.min >= 0 && group.max >= group.min && group.max <= options.length, "Invalid modifier selection limits");
      return { ...named(group, "Modifier group"), min: group.min, max: group.max, options };
    }), "modifier groups");
    unique(groups.flatMap(group => group.options), "modifier option IDs for " + product.id);
    const inventoryIds = list(row.inventoryIds ?? [], "Inventory references", 100);
    requireValid(inventoryIds.every(safeId) && new Set(inventoryIds).size === inventoryIds.length, "Invalid inventory references");
    const taxRate = row.taxRate == null ? null : amount(row.taxRate, "Tax rate");
    requireValid(taxRate === null || taxRate <= 100, "Tax rate must be at most 100");
    return { ...product, categoryId: row.categoryId ?? null, sku: text(row.sku ?? "", "SKU", 80),
      barcode: text(row.barcode ?? "", "Barcode", 100), externalId: text(row.externalId ?? "", "External ID", 100),
      descriptionAr: text(row.descriptionAr ?? "", "Arabic description", 2000), descriptionEn: text(row.descriptionEn ?? "", "English description", 2000),
      image: row.image == null ? null : embeddedMenuImage(text(row.image, "Image", 705000)),
      price: amount(row.price ?? row.prices?.["in-store"] ?? 0, "Base price"),
      deliveryPrice: row.deliveryPrice == null ? null : amount(row.deliveryPrice, "Legacy delivery price"),
      ...(row.prices === undefined ? {} : { prices: prices(row.prices) }),
      variants: unique(list(row.variants ?? [], "Variants", selectionLimit).map(option), "variants"), modifierGroups: groups,
      availability: channelValues(row.availability, channelIds, "Availability", value => { requireValid(typeof value === "boolean", "Invalid availability"); return value; }),
      cost: amount(row.cost ?? 0, "Cost"), taxRate, taxInclusive: boolean(row.taxInclusive, true), sortOrder: sortOrder(row.sortOrder),
      isActive: boolean(row.isActive, true), trackInventory: boolean(row.trackInventory, false), recipeId: row.recipeId ?? null, inventoryIds };
  }), "products");
  return { schemaVersion: 1, currency: "SAR", salesChannels, categories, products };
}

export function planMenu(db: any, menu: ReturnType<typeof parseMenu>, mode: MenuMode) {
  const errors: string[] = [];
  const actions: { table: string; id: string; action: "add" | "update" | "archive" | "skip" }[] = [];
  const tables = (["salesChannels", "categories", "products"] as const).map(table => {
    const existing: any[] = db[table];
    const next = new Map(existing.map(row => [row.id, row]));
    for (const row of menu[table]) {
      const old = next.get(row.id);
      if ((mode === "add" && old) || (mode === "update" && !old)) {
        actions.push({ table, id: row.id, action: "skip" });
        continue;
      }
      const merged = { ...old, ...row };
      if (table === "products") {
        const product = row as typeof menu.products[number];
        const recipe = db.recipes.find((entry: any) => entry.productId === product.id);
        if (product.recipeId && recipe?.id !== product.recipeId) errors.push("Existing recipe mapping required for " + row.id);
        const actual = new Set(recipe?.ingredients?.map((entry: any) => entry.inventoryItemId) ?? []);
        if (product.inventoryIds.some(id => !actual.has(id) || !db.inventory_items.some((item: any) => item.id === id))) {
          errors.push("Existing inventory mapping required for " + row.id);
        }
        merged.quantity = old?.quantity ?? 0;
        if (old) merged.trackInventory = old.trackInventory;
        if (!Object.hasOwn(row, "prices")) delete merged.prices;
      }
      next.set(row.id, merged);
      if (!old || !isDeepStrictEqual(old, merged)) actions.push({ table, id: row.id, action: old ? "update" : "add" });
    }
    if (mode === "replace") for (const old of existing) {
      if (!menu[table].some(row => row.id === old.id) && old.isActive !== false) {
        next.set(old.id, { ...old, isActive: false });
        actions.push({ table, id: old.id, action: "archive" });
      }
    }
    return [table, [...next.values()]] as const;
  });
  const next = Object.fromEntries(tables);
  const active = (rows: readonly any[], id: string) => rows.some(row => row.id === id && row.isActive !== false);
  const claimed = new Map<string, string>();
  for (const product of next.products) {
    if (product.isActive && product.categoryId && !active(next.categories, product.categoryId)) errors.push("Inactive or missing category for " + product.id);
    for (const field of ["externalId", "sku", "barcode"]) {
      const value = String(product[field] ?? "").trim().toLowerCase();
      if (!value) continue;
      const key = field + ":" + value;
      const previous = claimed.get(key);
      if (previous !== undefined && previous !== product.id && actions.some(row => row.table === "products" && row.action !== "skip" && [previous, product.id].includes(row.id))) {
        errors.push("Duplicate " + field + " on products " + previous + " and " + product.id);
      }
      claimed.set(key, product.id);
    }
  }
  return { next, actions, errors };
}

export function menuDigest(menu: unknown, mode: MenuMode, revision: number) {
  return createHash("sha256").update(JSON.stringify([menu, mode, revision])).digest("hex");
}
