const byId = id => document.getElementById(id);
const buttons = [...document.querySelectorAll("[data-action]")];
let ready;

function controls(busy) {
  byId("releases").hidden = !ready;
  for (const button of buttons) {
    const initialOnly = ["initialize", "recover"].includes(button.dataset.action);
    button.disabled = busy || ready === undefined || (initialOnly ? ready : !ready);
  }
}

async function run(action) {
  controls(true);
  const passphrase = byId("pass").value;
  byId("pass").value = "";
  try {
    const result = await window.cashiOwner.command(action, {
      passphrase, url: byId("url").value, notes: byId("notes").value,
    });
    if (result?.ready !== undefined) ready = result.ready;
    byId("status").textContent = action === "status" ?
      (ready ? "تم العثور على مفاتيح كاشي الحالية." : "لا توجد مفاتيح في حساب ويندوز الحالي.") : "اكتملت العملية.";
  } catch (error) {
    byId("status").textContent = String(error.message).replace(/^Error invoking remote method 'owner-command': Error: /, "");
  } finally {
    controls(false);
  }
}

for (const button of buttons) button.addEventListener("click", () => run(button.dataset.action));
byId("export-trust").addEventListener("click", async () => {
  const button = byId("export-trust");
  const status = byId("trust-status");
  button.disabled = true;
  status.textContent = "جارٍ فتح مربع حفظ ملف الثقة العام…";
  try {
    const result = await window.cashiOwner.savePublicTrust(byId("url").value);
    status.textContent = result.error || (result.cancelled ? "تم إلغاء حفظ الملف." : "تم حفظ ملف الثقة العام: " + result.path);
  } catch { status.textContent = "تعذّر فتح مربع الحفظ. يمكنك نسخ JSON العام."; }
  finally { button.disabled = false; }
});
byId("copy-trust").addEventListener("click", async () => {
  const status = byId("trust-status");
  status.textContent = "جارٍ تجهيز بيانات الثقة العامة…";
  try {
    const result = await window.cashiOwner.copyPublicTrust(byId("url").value);
    status.textContent = result.error || "تم نسخ JSON العام. يمكنك لصقه وحفظه في ملف.";
  } catch { status.textContent = "تعذّر نسخ JSON العام."; }
});
void run("status");
