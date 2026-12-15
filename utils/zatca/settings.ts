export const zatcaEnvironments = {
  sandbox: "https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal",
  simulation: "https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation",
  production: "https://gw-fatoora.zatca.gov.sa/e-invoicing/core",
} as const;

export type ZatcaEnvironment = keyof typeof zatcaEnvironments;
export const zatcaFields = {
  vatNumber: "الرقم الضريبي",
  legalName: "الاسم القانوني للمنشأة",
  branch: "اسم الفرع",
  street: "الشارع",
  building: "رقم المبنى",
  district: "الحي",
  city: "المدينة",
  postalCode: "الرمز البريدي",
  unitId: "معرّف وحدة إصدار الفواتير",
} as const;

export type ZatcaSettings = Record<keyof typeof zatcaFields, string> & { environment: ZatcaEnvironment };

export function validateZatcaSettings(value: unknown): ZatcaSettings {
  if (!value || typeof value !== "object") throw new Error("بيانات الربط غير صالحة.");
  const input = value as Partial<ZatcaSettings>;
  if (input.environment !== "sandbox" && input.environment !== "simulation" && input.environment !== "production") {
    throw new Error("اختر بيئة ربط صالحة.");
  }
  const fields = Object.keys(zatcaFields) as (keyof typeof zatcaFields)[];
  const result = {} as Record<keyof typeof zatcaFields, string>;
  for (const key of fields) {
    const field = input[key];
    if (typeof field !== "string" || !field.trim() || field.length > 150 || /[\x00-\x1f\x7f]/u.test(field)) {
      throw new Error("راجع الحقل: " + zatcaFields[key]);
    }
    result[key] = field.trim();
  }
  if (!/^3\d{13}3$/.test(result.vatNumber)) throw new Error("الرقم الضريبي يجب أن يكون 15 رقمًا ويبدأ وينتهي بالرقم 3.");
  if (!/^\d{4}$/.test(result.building) || !/^\d{5}$/.test(result.postalCode)) {
    throw new Error("أدخل رقم مبنى من 4 أرقام ورمزًا بريديًا من 5 أرقام.");
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(result.unitId)) throw new Error("استخدم حروفًا لاتينية أو أرقامًا في معرّف الوحدة.");
  return { ...result, environment: input.environment };
}
