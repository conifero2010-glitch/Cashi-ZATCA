const form = document.querySelector("form");
const device = document.querySelector("#device");
const generate = document.querySelector("#generate");
const output = document.querySelector("#code");
const copy = document.querySelector("#copy");

function display(text, isError = false) {
  output.dir = isError ? "rtl" : "ltr";
  output.value = text;
  output.setAttribute("aria-invalid", String(isError));
  copy.disabled = isError || !text;
  copy.textContent = "نسخ رمز التفعيل";
}

device.addEventListener("input", () => display(""));
form.addEventListener("submit", async event => {
  event.preventDefault();
  generate.disabled = true;
  device.readOnly = true;
  display("");
  try {
    const result = await window.cashiActivation.generate(device.value);
    if (result.code) display(result.code);
    else display(result.error, true);
  } catch {
    display("تعذّر إنشاء رمز التفعيل.", true);
  } finally {
    generate.disabled = false;
    device.readOnly = false;
  }
});

copy.addEventListener("click", async () => {
  try {
    if (await window.cashiActivation.copy(device.value)) copy.textContent = "تم النسخ";
  } catch {
    copy.textContent = "تعذّر النسخ";
  }
});
