import { isRestaurantLogo, logoSaveError } from "../../utils/restaurantLogo";

export async function resizeRestaurantLogo(file: File) {
  if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 30 * 1024 * 1024) {
    throw new Error("اختر صورة PNG أو JPEG بحجم 30 ميجابايت أو أقل.");
  }
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error(logoSaveError); }
  try {
    const scale = Math.min(1, 384 / bitmap.width, 192 / bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error(logoSaveError);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const optimized = canvas.toDataURL("image/jpeg", 0.86);
    if (!isRestaurantLogo(optimized)) throw new Error(logoSaveError);
    return optimized;
  } finally { bitmap.close(); }
}
