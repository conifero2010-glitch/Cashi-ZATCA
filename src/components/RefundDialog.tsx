import React, { useRef, useState } from "react";
import { transactionId } from "../transactionId";

interface RefundDialogProps {
  order: { id: string; orderNumber: number; items: { id: string; productNameSnapshot: string; quantity: number; refundedQuantity?: number }[] };
  onClose: () => void;
  onComplete: () => void;
}

export default function RefundDialog({ order, onClose, onComplete }: RefundDialogProps) {
  const [full, setFull] = useState(true);
  const [reason, setReason] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const submitted = useRef<Record<string, unknown> | null>(null);
  const inFlight = useRef(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const items = order.items.map(line => ({ itemId: line.id, quantity: Number(quantities[line.id] || 0) })).filter(line => line.quantity > 0);
    if (!full && !items.length) { setError("اختر الكميات المراد استردادها"); return; }
    submitted.current ??= { refundId: transactionId(), reason: reason.trim(), items: full ? undefined : items };
    inFlight.current = true;
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/orders/" + encodeURIComponent(order.id) + "/refund", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(submitted.current),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500) submitted.current = null;
        throw new Error(result.error || "تعذر تسجيل الاسترداد");
      }
      alert("تم تسجيل الاسترداد بقيمة " + result.refund.amount.toFixed(2) + " ر.س");
      onComplete();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }

  return <div className="fixed inset-0 z-50 bg-black/60 flex pos-scroll-dialog justify-center p-4" dir="rtl">
    <form onSubmit={submit} className="bg-brand-card rounded-2xl max-w-lg w-full p-5 space-y-4 max-h-[90vh] overflow-auto">
      <h2 className="text-lg font-bold">استرداد الفاتورة #{order.orderNumber}</h2>
      <fieldset disabled={loading || !!submitted.current} className="space-y-3">
        <label className="flex gap-2"><input type="checkbox" checked={full} onChange={event => setFull(event.target.checked)} /> استرداد جميع الكميات المتبقية</label>
        {!full && order.items.filter(item => item.quantity > (item.refundedQuantity ?? 0)).map(item => (
          <label className="flex items-center justify-between gap-3" key={item.id}>{item.productNameSnapshot}
            <input className="w-20 border rounded-lg p-1" type="number" min={0} step={1} max={item.quantity - (item.refundedQuantity ?? 0)}
              value={quantities[item.id] ?? ""} onChange={event => setQuantities({ ...quantities, [item.id]: event.target.value })} />
          </label>
        ))}
        <label className="block">سبب الاسترداد<textarea required maxLength={500} value={reason} onChange={event => setReason(event.target.value)} className="block w-full border rounded-lg p-2 mt-1" /></label>
      </fieldset>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <div className="flex gap-2">
        <button disabled={loading} className="bg-red-700 text-white rounded-lg px-4 py-2" type="submit">{submitted.current ? "إعادة المحاولة" : "تسجيل الاسترداد"}</button>
        <button disabled={loading || !!submitted.current} className="border rounded-lg px-4 py-2" type="button" onClick={onClose}>إلغاء</button>
      </div>
    </form>
  </div>;
}
