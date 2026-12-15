import { money } from "../financials";
import type { FiscalSource } from "./ledger";
import type { InvoiceParty } from "./ubl";

type CommittedSale = {
  id: string; orderNumber: number; status: string; createdAt: string;
  total: number; taxAmount: number; discountAmount?: number;
  items: { productNameSnapshot: string; quantity: number; taxRateSnapshot: number;
    netMinorSnapshot: number; taxMinorSnapshot: number }[];
  payments: { method: string; amount: number }[];
};

/** Maps frozen Cashi totals into the domestic single-rate fiscal checkout pilot. */
export function checkoutFiscalSource(order: CommittedSale, documentId: string, currency: string,
    supplier: InvoiceParty, buyer?: InvoiceParty): FiscalSource {
  if (order.status !== "completed" || !order.id || !Number.isSafeInteger(order.orderNumber) || order.orderNumber < 1 ||
      !Number.isFinite(Date.parse(order.createdAt)) || currency !== "SAR" || money(order.discountAmount ?? 0) !== 0) {
    throw new Error("الفاتورة خارج نطاق اختبار الفوترة المحلية الحالي.");
  }
  const gross = money(order.total);
  const vat = money(order.taxAmount);
  const payment = order.payments.length === 1 ? order.payments[0] : undefined;
  if (gross === null || vat === null || !payment || money(payment.amount) !== gross) {
    throw new Error("يتطلب اختبار الفوترة دفعة واحدة مطابقة للإجمالي.");
  }
  const paymentMeans = payment.method === "cash" ? "10" : payment.method === "card" ? "48" : undefined;
  if (!paymentMeans) throw new Error("طريقة الدفع غير مدعومة في اختبار الفوترة الحالي.");
  let net = 0;
  let tax = 0;
  const lines = order.items.map(item => {
    const { quantity, netMinorSnapshot, taxMinorSnapshot } = item;
    if (!item.productNameSnapshot?.trim() || item.taxRateSnapshot !== 15 ||
        ![quantity, netMinorSnapshot, taxMinorSnapshot].every(Number.isSafeInteger) ||
        quantity <= 0 || netMinorSnapshot < 0 || taxMinorSnapshot < 0) throw new Error("لقطة الصنف الضريبية غير صالحة.");
    net += netMinorSnapshot;
    tax += taxMinorSnapshot;
    return { name: item.productNameSnapshot, quantity, unitNetMinor: netMinorSnapshot / quantity,
      netMinor: netMinorSnapshot, vatMinor: taxMinorSnapshot };
  });
  if (!lines.length || ![net, tax].every(Number.isSafeInteger) || tax !== vat || net + tax !== gross) {
    throw new Error("لقطة الفاتورة الضريبية لا تطابق الإجماليات المحفوظة.");
  }
  return { id: documentId, sourceId: order.id, issuedAt: order.createdAt, profile: buyer ? "standard" : "simplified",
    type: "invoice", supplier, buyer, paymentMeans, lines,
    deliveryDate: buyer ? new Date(order.createdAt).toISOString().slice(0, 10) : undefined,
    totals: { netMinor: net, vatMinor: tax, grossMinor: gross } };
}
