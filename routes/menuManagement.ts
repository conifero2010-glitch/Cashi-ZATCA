import express from "express";
import fs from "node:fs";
import path from "node:path";
import { TextDecoder } from "node:util";
import { fileURLToPath } from "node:url";
import { authenticate } from "../middleware/authenticate";
import { asyncRoute } from "../middleware/asyncRoute";
import { appendAuditLog, readDB, UPLOADS_DIR, verifiedBackup, writeDB } from "../db/db";
import { embeddedMenuImage, menuDigest, menuLimit, menuModes, parseMenu, planMenu } from "../utils/menu";
import { readMenuWorkbook, writeMenuWorkbook } from "../utils/menuWorkbook";

const router = express.Router();
const managers = authenticate(["admin", "manager"]);
export const emptyMenu = { schemaVersion: 1, currency: "SAR", salesChannels: [], categories: [], products: [] };
function templateMenu() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sample = path.join(here, "..", "public", "cashi-menu-sample.json");
  return parseMenu(JSON.parse(fs.readFileSync(sample, "utf8")));
}

function inventoryMapping(db: any, id: string) {
  const recipe = db.recipes.find((entry: any) => entry.productId === id);
  return { recipeId: recipe?.id ?? null,
    inventoryIds: [...new Set(recipe?.ingredients?.map((item: any) => item.inventoryItemId) ?? [])] };
}

function exportMenu(db: any) {
  const warnings: string[] = [];
  const products = db.products.map((product: any) => {
    let image = product.image ?? null;
    try {
      const match = typeof image === "string" && /^\/uploads\/(img_[A-Za-z0-9_.-]+\.(png|jpg|webp))$/.exec(image);
      if (match) {
        const file = path.join(UPLOADS_DIR, match[1]);
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > 512 * 1024) throw new Error("Not a portable image");
        image = "data:image/" + (match[2] === "jpg" ? "jpeg" : match[2]) + ";base64," + fs.readFileSync(file).toString("base64");
      }
      if (image) embeddedMenuImage(image);
    } catch {
      warnings.push("Image omitted for " + product.id);
      image = null;
    }
    const { quantity, createdAt, updatedAt, deletedAt, ...catalog } = product;
    const overrides = db.channelItemPrices.filter((entry: any) => entry.itemId === product.id && db.salesChannels.some((channel: any) => channel.id === entry.channelId));
    return { ...catalog, image, ...inventoryMapping(db, product.id),
      ...(product.prices || overrides.length ? { prices: { ...product.prices, ...Object.fromEntries(overrides.map((entry: any) => [entry.channelId, entry.price])) } } : {}) };
  });
  const salesChannels = db.salesChannels.map((channel: any) => ({ ...channel, nameAr: channel.nameAr ?? channel.name,
    ...(channel.fallback === undefined && { fallback: "legacy" }),
    orderType: channel.orderType ?? (channel.id === "in-store" ? "dine_in" : channel.id === "takeaway" ? "takeaway" : "delivery") }));
  return { ...parseMenu({ ...emptyMenu, salesChannels, categories: db.categories, products }), warnings };
}

router.get("/api/menu-management/:action/:format", managers, asyncRoute(async (req, res) => {
  const { action, format } = req.params;
  if (!["template","export"].includes(action) || !["json","xlsx"].includes(format)) return res.sendStatus(404);
  const menu = action === "template" ? templateMenu() : exportMenu(readDB());
  res.attachment("cashi-menu-" + action + "." + format);
  if (format === "json") return res.json(menu);
  res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").send(await writeMenuWorkbook(menu));
}));

router.post("/api/menu-management/:action", managers, asyncRoute(async (req, res) => {
  const action = req.params.action;
  const mode = req.body?.mode;
  if (!["preview", "apply"].includes(action) || !menuModes.includes(mode)) return res.sendStatus(400);
  const payload = req.body?.file;
  let menu: ReturnType<typeof parseMenu>;
  try {
    if (typeof payload !== "string" || payload.length > Math.ceil(menuLimit / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) {
      throw new Error("Select a JSON or Excel file up to 8 MiB");
    }
    const bytes = Buffer.from(payload, "base64");
    if (bytes.length > menuLimit || bytes.toString("base64") !== payload) throw new Error("Invalid file encoding");
    const parsed = req.body.format === "xlsx" ? await readMenuWorkbook(bytes) :
      req.body.format === "json" ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) : null;
    menu = parseMenu(parsed);
  } catch (error) {
    return res.status(400).json({ errors: [error instanceof SyntaxError ? "Malformed JSON or workbook properties" : String((error as Error).message).slice(0, 220)] });
  }
  const db = readDB();
  const plan = planMenu(db, menu, mode);
  const digest = menuDigest(menu, mode, db._syncRevision ?? 0);
  if (action === "preview") {
    const warnings: string[] = [];
    for (const product of menu.products.filter(row => row.isActive)) for (const channel of menu.salesChannels) {
      if (!channel.isActive || channel.fallback !== "none" || product.availability[channel.id] === false) continue;
      const missingBase = product.variants.length ? product.variants.some(variant => variant.prices[channel.id] === undefined) : product.prices?.[channel.id] === undefined;
      const missingOptions = product.modifierGroups.some(group => group.options.some(option => option.prices[channel.id] === undefined));
      if ((missingBase || missingOptions) && warnings.length < 500) warnings.push("Missing channel price · " + product.id + " · " + channel.id);
    }
    return res.json({ digest, actions: plan.actions, errors: plan.errors, warnings });
  }
  if (req.body.digest !== digest || (mode === "replace" && req.body.confirm !== "REPLACE") || plan.errors.length) {
    return res.status(409).json({ errors: plan.errors.length ? plan.errors : ["Preview again and confirm replacement when required"] });
  }
  if (!plan.actions.some(entry => entry.action !== "skip")) return res.json({ applied: 0 });
  if (db.shifts.some((shift: any) => shift.status === "open") || db.held_orders.length) {
    return res.status(409).json({ errors: ["Close the shift and resolve held orders before applying a menu import"] });
  }
  verifiedBackup(db, "before_menu_import");
  Object.assign(db, plan.next);
  const withPrices = new Set(plan.actions.filter(entry => entry.table === "products" && ["add","update"].includes(entry.action)).map(entry => entry.id));
  db.channelItemPrices = db.channelItemPrices.filter((entry: any) => !withPrices.has(entry.itemId));
  const actor = (req as any).user;
  const applied = plan.actions.filter(entry => entry.action !== "skip").length;
  appendAuditLog(db, "menu.import", actor.id, actor.fullName, "Menu import " + mode, { after: { applied } });
  await writeDB(db);
  res.json({ applied });
}));

export default router;
