import { useEffect, useState } from "react";

const label = "إنهاء التجربة وبدء التشغيل الفعلي";
const beginPhrase = "بدء تسجيل بيانات الاختبار";
const finishPhrase = "بدء التشغيل الفعلي";
const groups: Record<string, string> = {
  orders: "الفواتير والمبيعات", refunds: "المرتجعات", shifts: "الورديات",
  cash_movements: "حركات النقد", expenses: "المصروفات", held_orders: "الطلبات المعلّقة",
  held_archive: "أرشيف الطلبات المعلّقة", print_jobs: "مهام الطباعة", customer_ledger: "حركات حسابات العملاء",
  sync_reconciliation: "تسوية المزامنة", historical_decisions: "قرارات المراجعة",
};
const printLabels: Record<string, string> = {
  pending: "بانتظار الإرسال", printing: "جارٍ الإرسال", submitted: "قُبلت في ويندوز",
  failed: "متعثّرة", uncertain: "حالة الإرسال غير مؤكدة",
};

export function LiveOperationsPanel({ json, button, field }: {
  json: (url: string, method?: string, body?: unknown) => Promise<any>;
  button: string; field: string;
}) {
  const [plan, setPlan] = useState<any>();
  const [reviewing, setReviewing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const endpoint = "/api/maintenance/live-operations";
  const finish = plan?.phase === "testing";
  const required = finish ? finishPhrase : beginPhrase;

  useEffect(() => { void json(endpoint).then(setPlan).catch(() => {}); }, [json]);
  async function loadPreview() {
    setReviewing(true);
    setLoading(true);
    setFailed(false);
    setMessage("");
    setPhrase("");
    setPassword("");
    try { setPlan(await json(endpoint)); }
    catch (error) { setFailed(true); setMessage((error as Error).message); }
    finally { setLoading(false); }
  }
  async function confirm() {
    if (loading || !plan || plan.errors.length || phrase !== required || !password) return;
    setLoading(true);
    setFailed(false);
    setMessage("");
    try {
      const result = await json(endpoint + (finish ? "/finish" : "/begin"), "POST", { phrase, password, token: plan.token });
      setReviewing(false);
      setMessage(result.phase === "live"
        ? "بدأ التشغيل الفعلي. تم التحقق من النسخة الاحتياطية وأرشفة سجلات الاختبار."
        : "تم بدء تسجيل بيانات الاختبار. استخدم بيانات وهمية فقط حتى تبدأ التشغيل الفعلي.");
      setPlan(await json(endpoint));
      window.dispatchEvent(new Event("cashi-operations-changed"));
    } catch (error) { setFailed(true); setMessage((error as Error).message); }
    finally { setPassword(""); setPhrase(""); setLoading(false); }
  }

  if (!plan) return null;
  return <div dir="rtl" className="mt-4 border-t border-stone-200 pt-4 space-y-3">
    {plan.phase === "live" ? <p>التشغيل الفعلي نشط. انتهت إمكانية إعادة ضبط الاختبار.</p> : <>
      {plan.phase === "available" && <button className={button} disabled={loading} onClick={() => void loadPreview()}>{beginPhrase}</button>}
      <button className={button} disabled={loading || plan.phase === "available"}
        onClick={() => void loadPreview()}>{label}</button>
    </>}
    {message && <p role={failed ? "alert" : "status"} className={failed ? "text-red-800" : "text-green-900"}>{message}</p>}
    {reviewing && <section aria-label="معاينة الانتقال" className="border rounded-xl p-3 space-y-3">
      <h4 className="font-bold">{finish ? "معاينة أرشفة بيانات الاختبار" : plan.phase === "review" ? "تحتاج السجلات الحالية إلى مراجعة" : beginPhrase}</h4>
      {plan.errors.map((error: string) => <p key={error} className="text-red-800">{error}</p>)}
      {plan.phase === "review" && <ol className="list-decimal pr-6">
        <li>أنشئ نسخة يدوية كاملة وتحقّق منها، واحتفظ بالفواتير والتقارير الحالية.</li>
        <li>راجع المعاملات مع مسؤول الحسابات اعتماداً على الإيصالات والمدفوعات والمخزون ومراجع الفواتير الضريبية.</li>
        <li>جهّز نسخة مراجعة منفصلة واستورد الإعدادات والمنيو وأرصدة الافتتاح المعتمدة إليها. احتفظ بتاريخ التشغيل الأصلي للرجوع إليه.</li>
      </ol>}
      {finish && <p>ستحفظ كاشي نسخة احتياطية كاملة وتتحقق منها قبل أرشفة السجلات أدناه. ستبقى الإعدادات والتفعيل والمشتريات وسجل التدقيق محفوظة.</p>}
      {plan.phase === "available" && <p>تُوسم المعاملات الجديدة في هذا الوضع كسجلات اختبار. استخدم بيانات وهمية فقط. إيصالات الاختبار غير صالحة كفواتير ضريبية.</p>}
      {(finish || plan.phase === "review") && <div className="max-h-64 overflow-auto space-y-2">
        {plan.groups.filter((group: any) => group.total).map((group: any) => <details key={group.key}>
          <summary className="cursor-pointer">{groups[group.key]} ({group.total})</summary>
          {group.rows.map((row: any) => <p key={row.id} className="text-xs py-1 border-b">
            <bdi>{row.number ?? row.id}</bdi> · {row.time ? new Date(row.time).toLocaleString("ar") : "بدون تاريخ"}
            {typeof row.amount === "number" && <> · مبلغ {row.amount.toLocaleString("ar")}</>}
          </p>)}
        </details>)}
        {plan.prints.length > 0 && <details><summary>مهام طباعة ويندوز ({plan.prints.length})</summary>
          {plan.prints.map((job: any) => <p key={job.orderId + job.kind}>#{job.orderNumber} · {job.kind === "receipt" ? "إيصال العميل" : "تذكرة المطبخ"} · {printLabels[job.state]}</p>)}
        </details>}
        {plan.stock.length > 0 && <details><summary>تصحيح المخزون ({plan.testMovementCount} حركة)</summary>
          {plan.stock.map((item: any) => <p key={item.kind + item.id}>{item.name} · من {item.before} إلى {item.after}</p>)}
        </details>}
      </div>}
      {plan.phase !== "review" && <p>أغلق الورديات وسوِّ المعاملات المعلّقة وتحقق من قوائم انتظار الطباعة قبل التأكيد.</p>}
      {!plan.errors.length && (plan.phase === "testing" || plan.phase === "available") && <form
        className="space-y-2" onSubmit={event => { event.preventDefault(); void confirm(); }}>
        <label className="block">كلمة مرور المالك <input type="password" autoComplete="current-password" maxLength={256} className={field}
          value={password} onChange={event => setPassword(event.target.value)} /></label>
        <label className="block">اكتب «{required}» <input autoComplete="off" className={field} value={phrase}
          onChange={event => setPhrase(event.target.value)} /></label>
        <button type="submit" className={button} disabled={loading || !password || phrase !== required}>
          {loading ? "جارٍ التنفيذ…" : "تأكيد"}
        </button>
        <button type="button" className={button} disabled={loading} onClick={() => void loadPreview()}>تحديث المعاينة</button>
      </form>}
      <button type="button" className={button} disabled={loading} onClick={() => { setPassword(""); setPhrase(""); setReviewing(false); }}>إغلاق</button>
    </section>}
  </div>;
}

