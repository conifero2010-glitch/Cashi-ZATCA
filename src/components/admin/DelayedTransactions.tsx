import { FormEvent, useEffect, useState } from "react";

type Entry = {
  id: string; shiftId: string; requestedBy: string; createdAt: string; status: string;
  reason?: string; reference?: string;
  submittedOrder: { total?: number; payments?: { method: string; amount: number }[] };
};
type Event = { id: string; entityId: string; action: string; userName: string; createdAt: string; details: string };
const endpoint = "/api/orders/reconciliation";
type HistoricalRow = {
  key: string; kind: string; sourceId: string; employeeId?: string; recordedAt?: string;
  shiftId?: string; itemId?: string; quantity?: number; total?: number; basis?: string;
  payments?: {method:string; amount:number}[]; status: string;
  missingShift?:boolean; missingStatus?:boolean;
  decision?: { reason:string; reference:string; reviewedAt:string; reviewedBy:string };
};
type HistoricalReport = { entries: HistoricalRow[]; postedGross:number; unpostedReceipts:number;
  grossIncludingUnpostedReceipts:number; postedPayments:Record<string,number>; unpostedPayments:Record<string,number> };

export default function DelayedTransactions() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [historical, setHistorical] = useState<HistoricalReport>();
  async function refresh() {
    setBusy(true);
    try {
      const [queue, history, exceptions] = await Promise.all([fetch(endpoint), fetch("/api/audit-logs"), fetch("/api/reports/historical-exceptions")]);
      if (!queue.ok || !history.ok || !exceptions.ok) throw new Error();
      setHistorical(await exceptions.json());
      setEntries(await queue.json());
      setEvents(await history.json());
      setError("");
    } catch { setEntries([]); setHistorical(undefined); setError("تعذر تحميل قائمة التسويات. أعد المحاولة."); }
    finally { setBusy(false); }
  }
  useEffect(() => { void refresh(); }, []);
  async function resolve(event: FormEvent<HTMLFormElement>, id: string, historicalReview = false) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const url = historicalReview ? "/api/orders/historical-exceptions/" + encodeURIComponent(id) + "/review" :
        endpoint + "/" + encodeURIComponent(id) + "/resolve";
      const response = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(data)),
      });
      if (!response.ok) throw new Error();
      await refresh();
    } catch { setError("تعذر تأكيد القرار. حدّث القائمة للتحقق من الحالة والمرجع."); }
    finally { setBusy(false); }
  }
  return <section dir="rtl" className="space-y-3 rounded-2xl border bg-brand-card p-6">
    <h3 className="font-bold">تسوية العمليات المتأخرة</h3>
    <button type="button" disabled={busy} onClick={refresh}>تحديث القائمة</button>
    {error && <p role="alert">{error}</p>}
    {!busy && !error && !entries.length && <p>لا توجد عمليات متأخرة.</p>}
    {entries.map(entry => <details key={entry.id} className="rounded border p-3">
      <summary>فاتورة {entry.id} · {entry.status} · {String(entry.submittedOrder.total ?? "—")} ر.س</summary>
      <p>الوردية الأصلية {entry.shiftId} · الموظف {entry.requestedBy} · {entry.createdAt}</p>
      {(entry.submittedOrder.payments || []).map((p,i) => <p key={i}>{String(p?.method ?? "—")} · {String(p?.amount ?? "—")} ر.س</p>)}
      <p>حالة المزامنة والتسوية · {entry.status} {entry.reason} {entry.reference}</p>
      {entry.status === "pending" && <Decision disabled={busy} submit={e=>resolve(e,entry.id)} />}
      <h4>سجل العملية</h4>
      {events.filter(e=>e.entityId===entry.id).map(e=><p key={e.id}>{e.createdAt} · {e.userName} · {e.action} · {e.details}</p>)}
    </details>)}
    {historical && <div className="space-y-3 border-t pt-3">
      <h3 className="font-bold">تقرير الاستثناءات المالية والمخزنية التاريخية</h3>
      <p>إجمالي الفواتير المعتمدة قبل المرتجعات {historical.postedGross} ر.س · إيصالات خارج المبيعات المعتمدة {historical.unpostedReceipts} ر.س · الإجمالي شاملاً الإيصالات {historical.grossIncludingUnpostedReceipts} ر.س</p>
      {Object.entries(historical.postedPayments).map(([method,amount])=><p key={method}>{method} · {amount} ر.س ضمن المبيعات المعتمدة</p>)}
      {Object.entries(historical.unpostedPayments).map(([method,amount])=><p key={method}>{method} · {amount} ر.س خارج المبيعات المعتمدة</p>)}
      {historical.entries.map((row,index)=><details key={row.key + index} className="rounded border p-3">
        <summary>{row.kind==="invoice" ? "فاتورة" : "حركة مخزون معزولة"} {row.sourceId} · {row.status==="pending" ? "بانتظار المراجعة" : "تم توثيق المراجعة"}</summary>
        <p>الموظف {row.employeeId} · {row.recordedAt}</p>
        {row.missingShift && <p>الوردية المشار إليها غير موجودة</p>}
        {row.missingStatus && <p>حالة الفاتورة الأصلية غير مسجلة</p>}
        {row.kind==="invoice" ? <p>مرجع الوردية {row.shiftId} · {row.total} ر.س · {row.basis==="posted" ? "محتسبة في المبيعات المعتمدة" : row.basis==="unposted-receipt" ? "إيصال مستقل خارج مبيعات الورديات" : "المبلغ يحتاج إلى تحقق"}</p> :
          <p>مرجع الصنف المفقود {row.itemId} · التغير المسجل {row.quantity}</p>}
        {row.payments?.map((p,i)=><p key={i}>{String(p?.method)} · {String(p?.amount)} ر.س</p>)}
        {row.decision ? <p>{row.decision.reviewedAt} · {row.decision.reviewedBy} · {row.decision.reason} · {row.decision.reference}</p> :
          <form onSubmit={e=>resolve(e,row.key,true)}><fieldset disabled={busy} className="grid gap-2 py-2">
            <label>نتيجة المراجعة <input className="border" name="reason" required /></label>
            <label>مرجع المستند المؤيد <input className="border" name="reference" required /></label>
            <button>توثيق المراجعة دون ترحيل مالي أو مخزني</button>
          </fieldset></form>}
      </details>)}
    </div>}
  </section>;
}

function Decision({disabled, submit}: {disabled: boolean; submit: (e: FormEvent<HTMLFormElement>)=>void}) {
  const [choice, setChoice] = useState("rejected");
  return <form onSubmit={submit}><fieldset disabled={disabled} className="grid gap-2 py-3">
    <label>القرار <select name="disposition" value={choice} onChange={e=>setChoice(e.target.value)}>
      <option value="rejected">رفض العملية</option><option value="recorded-externally">تم القيد خارج النظام</option>
    </select></label>
    <label>سبب القرار <input required name="reason" className="border" /></label>
    {choice==="recorded-externally" && <label>مرجع القيد المحاسبي <input required name="reference" className="border" /></label>}
    <button className="justify-self-start rounded border px-3 py-1">تسجيل القرار</button>
  </fieldset></form>;
}
