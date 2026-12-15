import { useEffect, useRef, useState } from "react";
import type { PrintState, SalePrintJob } from "../../utils/salePrintQueue";

export function useSalePrintJobs() {
  const [jobs, setJobs] = useState<SalePrintJob[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.listSalePrints) return;
    let mounted = true;
    let inFlight = false;
    async function refresh() {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await api.listSalePrints();
        if (!mounted) return;
        setError(result.success ? "" : result.error || "تعذّر قراءة مهام الطباعة.");
        if (result.success) setJobs(result.jobs ?? []);
      } catch {
        if (mounted) setError("تعذّر قراءة مهام الطباعة.");
      } finally { inFlight = false; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 2_000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, []);
  return { jobs, error };
}

const labels: Record<PrintState, string> = {
  pending: "المهمة بانتظار الإرسال.",
  printing: "جارٍ تجهيز المهمة وإرسالها إلى قائمة انتظار ويندوز.",
  submitted: "قبل ويندوز المهمة. تحقق من خروج الورق.",
  failed: "تعذّر إرسال مهمة الطباعة.",
  uncertain: "تعذّر تأكيد حالة الإرسال.",
};

export function SalePrintJobs({ jobs, error, onClose }: ReturnType<typeof useSalePrintJobs> & { onClose: () => void }) {
  const [retryError, setRetryError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<SalePrintJob>();
  const lock = useRef(false);

  async function retry(job: SalePrintJob, confirmed: boolean) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setConfirming(undefined);
    setRetryError("");
    try {
      const result = await window.electronAPI.retrySalePrint(job.orderId, job.kind, confirmed);
      if (!result.success) throw new Error(result.error || "تعذّرت إعادة الإرسال.");
    } catch (error) { setRetryError((error as Error).message); }
    finally { setBusy(false); lock.current = false; }
  }

  return <div className="fixed inset-0 z-[100] bg-black/45 flex pos-scroll-dialog p-4"
    role="dialog" aria-modal="true" aria-label="مهام الطباعة">
    <section dir="rtl" className="bg-brand-card p-4 rounded-xl w-full max-w-lg space-y-2 text-sm">
      <div className="flex justify-between"><strong>مهام الطباعة</strong><button onClick={onClose}>إغلاق</button></div>
      {!jobs.length && !error && <p>لا توجد مهام طباعة.</p>}
      {confirming && <div className="border rounded p-2">
        <p>تحقق من أن المهمة #{confirming.orderNumber} لم تُطبع وليست في قائمة انتظار ويندوز.</p>
        <button type="button" onClick={() => void retry(confirming, true)} className="underline font-bold ml-4">تأكيد إعادة الإرسال</button>
        <button type="button" onClick={() => setConfirming(undefined)}>إلغاء</button>
      </div>}
      {jobs.map(job => <div className="border rounded p-2" key={job.orderId + job.kind}>
        <strong>{job.kind === "receipt" ? "إيصال العميل" : "تذكرة المطبخ"} · #{job.orderNumber}</strong>
        <p>{labels[job.state]}</p>
        {job.error && <p>{job.error}</p>}
        {["failed", "uncertain", "submitted"].includes(job.state) && <button type="button" disabled={busy || !!confirming}
          onClick={() => job.state === "failed" ? void retry(job, false) : setConfirming(job)}
          className="underline font-bold">إعادة إرسال هذه المهمة</button>}
      </div>)}
      {(error || retryError) && <p role="alert" className="text-red-800">{retryError || error}</p>}
    </section>
  </div>;
}
