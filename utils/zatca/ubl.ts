import type { ZatcaSettings } from "./settings";

export type InvoiceParty = Pick<ZatcaSettings, "vatNumber" | "legalName" | "street" | "building" | "district" | "city" | "postalCode"> &
  { registration?: { scheme: "CRN" | "NAT" | "OTH"; number: string } };

type InvoiceLine = { name: string; quantity: number; unitNetMinor: number; netMinor: number; vatMinor: number };
export type FiscalDraft = {
  id: string; uuid: string; counter: number; previousHash: string;
  issuedAt: string; profile: "simplified" | "standard"; type: "invoice" | "credit" | "debit";
  supplier: InvoiceParty; buyer?: InvoiceParty; deliveryDate?: string;
  original?: { number: string; reason: string };
  paymentMeans?: "10" | "30" | "42" | "48";
  lines: InvoiceLine[];
  totals: { netMinor: number; vatMinor: number; grossMinor: number };
};

const escape = (value: string) => {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)) throw new Error("Invalid XML text");
  return value.replace(/[<>&"']/g, character => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[character]!));
};
const cbc = (tag: string, text: string | number, attributes = "") => "<cbc:" + tag + attributes + ">" + escape(String(text)) + "</cbc:" + tag + ">";
const cac = (tag: string, contents: string) => "<cac:" + tag + ">" + contents + "</cac:" + tag + ">";
const amount = (tag: string, minor: number) => {
  if (!Number.isSafeInteger(minor) || minor < 0) throw new Error("Invalid fiscal monetary snapshot");
  return cbc(tag, (minor / 100).toFixed(2), ' currencyID="SAR"');
};

const vatScheme = cac("TaxScheme", cbc("ID", "VAT"));
function vatCategory(tag: "TaxCategory" | "ClassifiedTaxCategory") {
  return cac(tag, cbc("ID", "S") + cbc("Percent", 15) + vatScheme);
}

function party(info: InvoiceParty) {
  if (!/^3\d{13}3$/.test(info.vatNumber) || !/^\d{4}$/.test(info.building) || !/^\d{5}$/.test(info.postalCode) ||
      ![info.legalName, info.street, info.district, info.city].every(value => value.trim())) throw new Error("Missing fiscal party data");
  const address = cbc("StreetName", info.street) + cbc("BuildingNumber", info.building) +
    cbc("CitySubdivisionName", info.district) + cbc("CityName", info.city) + cbc("PostalZone", info.postalCode) +
    cac("Country", cbc("IdentificationCode", "SA"));
  const identity = info.registration ? cac("PartyIdentification",
    cbc("ID", info.registration.number, ' schemeID="' + info.registration.scheme + '"')) : "";
  return cac("Party", identity + cac("PostalAddress", address) +
    cac("PartyTaxScheme", cbc("CompanyID", info.vatNumber) + vatScheme) +
    cac("PartyLegalEntity", cbc("RegistrationName", info.legalName)));
}

/** Generates unsigned UBL for the domestic single-rate, no-document-discount pilot.
 * Cashi must supply reconciled immutable amounts. This function does not allocate discounts or create payment records.
 */
export function unsignedInvoice(draft: FiscalDraft) {
  const time = new Date(draft.issuedAt);
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(draft.uuid) ||
      !Number.isSafeInteger(draft.counter) || draft.counter < 1 ||
      !/^(?:[A-Za-z0-9+/]{43}=|[A-Za-z0-9+/]{86}==)$/.test(draft.previousHash) ||
      !draft.id.trim() || !Number.isFinite(time.valueOf()) || !draft.lines.length || !draft.supplier.registration?.number) {
    throw new Error("Missing invoice identity or chain data");
  }
  if (draft.profile === "standard" && (!draft.buyer || !/^\d{4}-\d\d-\d\d$/.test(draft.deliveryDate ?? ""))) {
    throw new Error("Standard invoices require buyer and delivery data");
  }
  if (draft.type !== "invoice" && (!draft.original?.number.trim() || !draft.original.reason.trim())) {
    throw new Error("Debit and credit notes require an original invoice and reason");
  }
  const { netMinor, vatMinor, grossMinor } = draft.totals;
  let net = 0;
  let vat = 0;
  const lines = draft.lines.map((line, index) => {
    if (!line.name.trim() || !Number.isFinite(line.quantity) || line.quantity <= 0 ||
        !Number.isFinite(line.unitNetMinor) || line.unitNetMinor < 0 ||
        Math.abs(line.quantity * line.unitNetMinor - line.netMinor) > 0.50001 ||
        Math.abs(line.netMinor * 0.15 - line.vatMinor) > 0.50001) throw new Error("Invalid line snapshot or rounding");
    net += line.netMinor;
    vat += line.vatMinor;
    return cac("InvoiceLine", cbc("ID", index + 1) + cbc("InvoicedQuantity", line.quantity, ' unitCode="PCE"') +
      amount("LineExtensionAmount", line.netMinor) + cac("TaxTotal", amount("TaxAmount", line.vatMinor) +
        amount("RoundingAmount", line.netMinor + line.vatMinor)) +
      cac("Item", cbc("Name", line.name) + vatCategory("ClassifiedTaxCategory")) +
      cac("Price", cbc("PriceAmount", (line.unitNetMinor / 100).toFixed(8), ' currencyID="SAR"')));
  });
  if (net !== netMinor || vat !== vatMinor || net + vat !== grossMinor) throw new Error("Invoice totals do not match its frozen lines");
  const iso = time.toISOString();
  const typeCode = { invoice: 388, credit: 381, debit: 383 }[draft.type];
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">' +
    cbc("ProfileID", "reporting:1.0") + cbc("ID", draft.id) + cbc("UUID", draft.uuid) + cbc("IssueDate", iso.slice(0, 10)) +
    cbc("IssueTime", iso.slice(11, 19) + "Z") +
    cbc("InvoiceTypeCode", typeCode, draft.profile === "standard" ? ' name="0100000"' : ' name="0200000"') +
    cbc("DocumentCurrencyCode", "SAR") + cbc("TaxCurrencyCode", "SAR") +
    (draft.original ? cac("BillingReference", cac("InvoiceDocumentReference", cbc("ID", draft.original.number))) : "") +
    cac("AdditionalDocumentReference", cbc("ID", "ICV") + cbc("UUID", draft.counter)) +
    cac("AdditionalDocumentReference", cbc("ID", "PIH") + cac("Attachment",
      cbc("EmbeddedDocumentBinaryObject", draft.previousHash, ' mimeCode="text/plain"'))) +
    cac("AccountingSupplierParty", party(draft.supplier)) + cac("AccountingCustomerParty", draft.buyer ? party(draft.buyer) : "") +
    (draft.deliveryDate ? cac("Delivery", cbc("ActualDeliveryDate", draft.deliveryDate)) : "") +
    cac("PaymentMeans", cbc("PaymentMeansCode", draft.paymentMeans ?? "10") + (draft.original ? cbc("InstructionNote", draft.original.reason) : "")) +
    cac("TaxTotal", amount("TaxAmount", vat)) +
    cac("TaxTotal", amount("TaxAmount", vat) + cac("TaxSubtotal", amount("TaxableAmount", net) + amount("TaxAmount", vat) + vatCategory("TaxCategory"))) +
    cac("LegalMonetaryTotal", amount("LineExtensionAmount", net) + amount("TaxExclusiveAmount", net) +
      amount("TaxInclusiveAmount", grossMinor) + amount("PayableAmount", grossMinor)) +
    lines.join("") + "</Invoice>";
}
