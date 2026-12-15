export function thermalViewport(paper: 58 | 80) { return paper === 58 ? 220 : 303; }

export function printDocumentMarkup(html: string, paper: 58 | 80) {
  const rules = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">
    <style>:root { color-scheme:only light; }
      .receipt-container, .kitchen-ticket, .thermal-raster { box-sizing:border-box; width:100% !important;
      max-width:${paper === 58 ? 48 : 72}mm !important; }
      .thermal-raster img { display:block; width:100%; height:auto; margin:0; break-inside:avoid; }
    </style>`;
  const content = html.replace(/^\s*<!doctype html>/i, "");
  return "<!doctype html>" + (/<head\b[^>]*>/i.test(content) ? content.replace(/<head\b[^>]*>/i, head => head + rules) : rules + content);
}

export const printLayoutProbe = `(async () => {
  await document.fonts.ready;
  await Promise.all(Array.from(document.images, image => image.decode().catch(() => {})));
  const content = document.querySelector('main, .receipt-container') ?? document.body;
  const text = content.innerText.trim();
  const images = Array.from(content.querySelectorAll('img')).filter(img => img.naturalWidth > 0 && img.getClientRects().length).length;
  if (!text && !images || ["hidden", "collapse"].includes(getComputedStyle(content).visibility) ||
      Number(getComputedStyle(content).opacity) === 0) return null;
  const bounds = content.getBoundingClientRect();
  const x = Math.max(0, Math.floor(bounds.left + scrollX));
  const y = Math.max(0, Math.floor(bounds.top + scrollY));
  const inkRows = [];
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const remember = rect => {
    if (rect.width > 0 && rect.height > 0) inkRows.push([Math.floor(rect.top + scrollY) - y, Math.ceil(rect.bottom + scrollY) - y]);
  };
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim()) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) remember(rect);
  }
  for (const img of content.querySelectorAll('img')) if (img.naturalWidth) remember(img.getBoundingClientRect());
  return { x, y, width: Math.ceil(bounds.right + scrollX) - x, height: Math.ceil(bounds.bottom + scrollY) - y,
    images, inkRows, direction: getComputedStyle(content).direction, font: getComputedStyle(content).fontFamily, textLength: text.length };
})()`;

export function thermalBands(height: number, inkRows: [number, number][]) {
  const target = 320;
  const occupied = new Uint8Array(height + 1);
  for (const [start, end] of inkRows) occupied.fill(1, Math.max(0, start + 1), Math.min(height, end));
  const bands: { offset: number; height: number }[] = [];
  for (let offset = 0; offset < height;) {
    let cut = Math.min(offset + target, height);
    if (cut < height && occupied[cut]) {
      // Prefer a nearby gap so a driver page break cannot cut Arabic glyphs in half.
      const before = occupied.lastIndexOf(0, cut);
      const after = occupied.indexOf(0, cut);
      if (before >= cut - 72) cut = before;
      else if (after >= 0 && after <= cut + 72) cut = after;
    }
    bands.push({ offset, height: cut - offset });
    offset = cut;
  }
  return bands;
}

export function hasThermalInk(bitmap: Uint8Array) {
  let dark = 0, light = 0;
  for (let i = 0; i + 3 < bitmap.length; i += 4) {
    if (bitmap[i + 3] < 200) continue;
    if (Math.max(bitmap[i], bitmap[i + 1], bitmap[i + 2]) < 170) dark++;
    if (Math.min(bitmap[i], bitmap[i + 1], bitmap[i + 2]) > 235) light++;
  }
  return dark >= 8 && light >= 8;
}

// Electron bitmaps are BGRA. Flatten transparency onto white before thresholding.
export function monochromeThermalBitmap(bitmap: Uint8Array) {
  const result = Buffer.allocUnsafe(bitmap.length);
  for (let i = 0; i < bitmap.length; i += 4) {
    const opacity = bitmap[i + 3] / 255;
    const gray = 0.0722 * bitmap[i] + 0.7152 * bitmap[i + 1] + 0.2126 * bitmap[i + 2];
    const pixel = gray * opacity + 255 * (1 - opacity) < 185 ? 0 : 255;
    result[i] = result[i + 1] = result[i + 2] = pixel;
    result[i + 3] = 255;
  }
  return result;
}

export function rasterPrintMarkup(bands: string[], paper: 58 | 80) {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>Cashi</title>
    <style>body{background:white;margin:0}.thermal-raster{margin:0 auto;max-width:${paper === 58 ? 48 : 72}mm}</style>
    </head><body><main class="thermal-raster">${bands.map(band => `<img alt="" src="data:image/png;base64,${band}">`).join("")}</main></body></html>`;
}
