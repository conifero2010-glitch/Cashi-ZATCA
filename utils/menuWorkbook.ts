import ExcelJS from "exceljs";
import yauzl from "yauzl";
import { menuLimit } from "./menu";

const collections = ["salesChannels", "categories", "products"] as const;
const chunkSize = 24000;
const headers = ["id", "nameAr", "nameEn", ...Array.from({ length: 32 }, (_, i) => "properties" + (i + 1))];
const priceHeaders = ["Product ID", "Scope", "Option ID", "Channel ID", "Price (SAR)"];
const workbookBudget = 32 * 1024 * 1024;

function checkZip(bytes: Buffer) {
  return new Promise<void>((resolve, reject) => yauzl.fromBuffer(bytes, { lazyEntries: true, strictFileNames: true }, (error, zip) => {
    if (error) return reject(error);
    let total = 0;
    const names = new Set<string>();
    zip.on("error", reject);
    zip.on("end", resolve);
    zip.on("entry", entry => {
      total += entry.uncompressedSize;
      if (names.size >= 80 || names.has(entry.fileName) || total > workbookBudget ||
          /(?:macros|externalLinks|embeddings|vbaProject|\.bin$)/i.test(entry.fileName)) {
        zip.close();
        return reject(new Error("Workbook contains unsafe or oversized content"));
      }
      names.add(entry.fileName);
      zip.openReadStream(entry, (streamError, stream) => {
        if (streamError) { zip.close(); return reject(streamError); }
        stream.on("error", failure => { zip.close(); reject(failure); });
        stream.on("end", () => zip.readEntry());
        stream.resume();
      });
    });
    zip.readEntry();
  }));
}

export async function readMenuWorkbook(bytes: Buffer) {
  if (bytes.length > menuLimit) throw new Error("Workbook exceeds 8 MiB");
  await checkZip(bytes);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as any);
  const manifest = workbook.getWorksheet("Menu");
  if (manifest?.getCell("A1").value !== "schemaVersion" || manifest.getCell("B1").value !== 1 ||
      manifest.getCell("A2").value !== "currency" || manifest.getCell("B2").value !== "SAR") throw new Error("Invalid Cashi workbook header");
  const entries = collections.map(name => {
    const sheet = workbook.getWorksheet(name);
    if (!sheet || sheet.rowCount > 2001 || sheet.columnCount > headers.length ||
        headers.slice(0, 4).some((heading, i) => sheet.getCell(1, i + 1).value !== heading)) {
      throw new Error("Missing or invalid worksheet " + name);
    }
    const rows: any[] = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const cells: string[] = [];
      for (let i = 1; i <= headers.length; i++) {
        const value = row.getCell(i).value;
        if (value !== null && typeof value !== "string") throw new Error(name + " row " + rowNumber + " requires text cells");
        cells.push(typeof value === "string" ? value : "");
      }
      if (cells.every(value => !value)) return;
      const [id, nameAr, nameEn, ...parts] = cells;
      const properties = JSON.parse(parts.join("") || "{}");
      if (!properties || typeof properties !== "object" || Array.isArray(properties)) throw new Error("Invalid workbook JSON properties");
      rows.push({ ...properties, id, nameAr, nameEn });
    });
    return [name, rows];
  });
  const result = Object.fromEntries(entries);
  const priceSheet = workbook.getWorksheet("Prices");
  if (priceSheet) {
    if (priceSheet.rowCount > 12001 || priceSheet.columnCount !== priceHeaders.length ||
        priceHeaders.some((heading, index) => priceSheet.getCell(1, index + 1).value !== heading)) throw new Error("Invalid Prices worksheet");
    const index = new Map<string, any>(result.products.map(product => [product.id, product]));
    const seen = new Set<string>();
    priceSheet.eachRow((row, number) => {
      if (number === 1) return;
      const [id, scope, option, channel, price] = priceHeaders.map((_, i) => row.getCell(i + 1).value);
      const tuple = JSON.stringify([id, scope, option, channel]);
      if (seen.has(tuple) || typeof id !== "string" || typeof channel !== "string" || typeof price !== "number") throw new Error("Invalid or duplicate Prices row " + number);
      seen.add(tuple);
      const product = index.get(id);
      const target = scope === "product" && !option ? product :
        scope === "variant" ? product?.variants?.find((entry: any) => entry.id === option) :
        scope === "modifier" ? product?.modifierGroups?.flatMap((group: any) => group.options).find((entry: any) => entry.id === option) : null;
      if (!target || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(channel) || ["__proto__", "constructor", "prototype"].includes(channel)) throw new Error("Unknown Prices reference on row " + number);
      target.prices = { ...target.prices, [channel]: price };
    });
  }
  return { schemaVersion: 1, currency: "SAR", ...result };
}

export async function writeMenuWorkbook(menu: any) {
  const workbook = new ExcelJS.Workbook();
  const manifest = workbook.addWorksheet("Menu");
  manifest.addRows([["schemaVersion", 1], ["currency", "SAR"],
    ["Instructions / تعليمات", "Keep IDs as text. Edit channel prices on the Prices tab. See the JSON example for other properties."]]);
  manifest.columns = [{ width: 29 }, { width: 95 }];
  const prices = workbook.addWorksheet("Prices", { views: [{ state: "frozen", ySplit: 1 }] });
  prices.columns = priceHeaders.map((header, index) => ({ header, width: index < 4 ? 24 : 16 }));
  prices.getRow(1).font = { bold: true };
  for (const product of menu.products) {
    const add = (scope: string, option: string, values?: object) => {
      for (const [channel, amount] of Object.entries(values ?? {})) prices.addRow([product.id, scope, option, channel, amount]);
    };
    add("product", "", product.prices);
    product.variants?.forEach(option => add("variant", option.id, option.prices));
    product.modifierGroups?.forEach(group => group.options.forEach(option => add("modifier", option.id, option.prices)));
  }
  if (prices.rowCount > 12001) throw new Error("Too many prices for one workbook");
  for (const name of collections) {
    const sheet = workbook.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1, rightToLeft: true }] });
    sheet.columns = headers.map((header, i) => ({ header, width: i < 3 ? 27 : 55 }));
    for (const { id, nameAr, nameEn, ...properties } of structuredClone(menu[name])) {
      if (name === "products") {
        if (properties.prices !== undefined) properties.prices = {};
        properties.variants?.forEach((option: any) => { option.prices = {}; });
        properties.modifierGroups?.forEach((group: any) => group.options.forEach((option: any) => { option.prices = {}; }));
      }
      const text = JSON.stringify(properties);
      const chunks = [];
      for (let start = 0; start < text.length; start += chunkSize) chunks.push(text.slice(start, start + chunkSize));
      if (chunks.length > 32) throw new Error("Product properties exceed Excel template limits");
      sheet.addRow([id, nameAr ?? "", nameEn ?? "", ...chunks]);
    }
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2E7D32" } };
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
