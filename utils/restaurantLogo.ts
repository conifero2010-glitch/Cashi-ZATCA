export const logoSaveError = "اختر شعارًا صالحًا بصيغة PNG أو JPEG ثم أعد المحاولة.";
export const logoMaxDataLength = 400_000;

export function isRestaurantLogo(value: unknown): value is string {
  if (typeof value !== "string" || value.length > logoMaxDataLength) return false;
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[2].length % 4 !== 0) return false;
  try {
    const bytes = atob(match[2]);
    const word = (offset: number) => bytes.charCodeAt(offset) * 256 + bytes.charCodeAt(offset + 1);
    const dimensions = (width: number, height: number) => width > 0 && width <= 1024 && height > 0 && height <= 1024;
    if (match[1] === "png") return bytes.startsWith("\x89PNG\r\n\x1a\n") && bytes.length > 32 &&
      bytes.slice(12, 16) === "IHDR" && bytes.slice(-8, -4) === "IEND" &&
      dimensions(word(16) * 65536 + word(18), word(20) * 65536 + word(22));
    if (!bytes.startsWith("\xff\xd8\xff") || !bytes.endsWith("\xff\xd9")) return false;
    let frame = false;
    for (let position = 2; position + 4 < bytes.length;) {
      if (bytes.charCodeAt(position++) !== 255) return false;
      const marker = bytes.charCodeAt(position++);
      const length = word(position);
      if (length < 2 || position + length >= bytes.length) return false;
      if (marker === 0xda) return frame && position + length < bytes.length - 2;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        frame = length >= 8 && dimensions(word(position + 5), word(position + 3));
      }
      position += length;
    }
    return false;
  } catch { return false; }
}

// Older saved logos remain readable even when larger than the replacement limit.
export function printableRestaurantLogo(value: unknown, enabled: unknown): string {
  return enabled !== false && typeof value === "string" && /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : "";
}
