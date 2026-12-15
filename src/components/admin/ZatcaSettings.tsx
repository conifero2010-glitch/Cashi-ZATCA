import { useEffect, useState } from "react";
import { zatcaFields, type ZatcaSettings as Configuration } from "../../../utils/zatca/settings";

const blank: Configuration = {
  environment: "sandbox", vatNumber: "", legalName: "", branch: "", street: "",
  building: "", district: "", city: "", postalCode: "", unitId: "",
};
const field = "mt-1 block w-full rounded-lg border border-brand-border bg-brand-bg p-2 text-sm";

async function request(suffix = "", method = "GET", body?: object) {
  const response = await fetch("/api/zatca" + suffix, { method,
    headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error ?? "تعذّر الوصول إلى إعدادات الربط.");
  return data;
}

type SimulationStatus = { available: boolean; stage: string; expires?: number; fingerprint?: string;
  complianceChecks: number; submissionStarted: boolean; busy: boolean;
  submissions: { id: string; status: string; deadlineMissed: boolean }[] };
const simulationLabels: Record<string, string> = {
  unconfigured: "بانتظار رمز المحاكاة", prepared: "طلب الشهادة مُجهّز", compliance: "صدرت شهادة المطابقة",
  ready: "شهادة المحاكاة مطابقة للمفتاح",
};

export function ZatcaSettings() {
  const [draft, setDraft] = useState(blank);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(true);
  const [simulation, setSimulation] = useState<SimulationStatus | null>(null);
  useEffect(() => {
    request().then(data => { setDraft(data.settings ?? blank); setSimulation(data.simulation); })
      .catch(error => setMessage(error.message)).finally(() => setPending(false));
  }, []);

  async function run(action: "save" | "test") {
    setPending(true);
    try {
      if (action === "save") {
        const data = await request("", "PUT", draft);
        setDraft(data.settings);
        setMessage("تم حفظ مسودة بيانات الربط.");
      } else {
        const data = await request("/test-connection", "POST");
        setMessage("تم الوصول إلى بوابة " + data.environment + " (HTTP " + data.httpStatus + "). لم تُرسل أي فاتورة.");
      }
    } catch (error) { setMessage((error as Error).message); }
    finally { setPending(false); }
  }

  return <section dir="rtl" className="rounded-2xl border border-brand-border bg-brand-card p-5 space-y-4">
    <h3 className="font-bold text-brand-ink">الربط مع هيئة الزكاة والضريبة والجمارك</h3>
    <p className="text-sm text-brand-text-muted">هذه نسخة تطوير. العمليات المتاحة أدناه تخص المحاكاة بمستندات اصطناعية، ويظل ربط فواتير الكاشير متوقفًا.</p>
    <details className="rounded-xl border border-brand-border bg-brand-bg p-3 text-sm">
      <summary className="cursor-pointer font-bold">خطوات تجهيز ربط المطعم</summary>
      <ol className="ms-5 mt-2 list-decimal space-y-1 leading-relaxed">
        <li>احفظ الاسم القانوني والرقم الضريبي والعنوان الوطني للفرع كما تظهر في سجلات المنشأة.</li>
        <li>عيّن معرّفًا مختلفًا لكل جهاز يصدر فواتير في الفرع.</li>
        <li>استخدم بيانات اصطناعية في Sandbox واختبر الاتصال. تتطلب الشهادة مطابقة مفتاح الجهاز قبل قبولها.</li>
        <li>انتظر اكتمال التحقق قبل طلب رمز FATOORA للإنتاج. الرمز والشهادة يخصّان بيئة وجهازًا محددين.</li>
      </ol>
    </details>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); void run("save"); }}>
      <label className="block text-xs font-bold">بيئة الربط
      <select className={field} value={draft.environment} disabled={pending || !!simulation && simulation.stage !== "unconfigured"}
          onChange={event => setDraft({ ...draft, environment: event.target.value as Configuration["environment"] })}>
          <option value="sandbox">Sandbox</option>
          <option value="simulation">Simulation</option>
          <option value="production">Production (غير مفعّلة)</option>
        </select>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        {(Object.keys(zatcaFields) as (keyof typeof zatcaFields)[]).map(key => <label className="block text-xs font-bold" key={key}>
          {zatcaFields[key]}
          <input className={field} disabled={pending || !!simulation && simulation.stage !== "unconfigured"} required maxLength={150} value={draft[key]}
            onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
        </label>)}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={pending || !!simulation && simulation.stage !== "unconfigured"} className="rounded-lg bg-brand-primary px-4 py-2 text-xs font-bold text-white disabled:opacity-50">حفظ مسودة الربط</button>
        <button type="button" disabled={pending} onClick={() => void run("test")}
          className="rounded-lg border border-brand-border px-4 py-2 text-xs font-bold disabled:opacity-50">اختبار اتصال بيئة الاختبار</button>
      </div>
    </form>
    {message && <p role="status" className="text-sm">{message}</p>}
    {draft.environment === "simulation" && <SimulationOnboarding status={simulation} onStatus={setSimulation} />}
    <StandardMigration />
  </section>;
}

function SimulationOnboarding({ status, onStatus }: { status: SimulationStatus | null; onStatus: (status: SimulationStatus) => void }) {
  const [otp, setOtp] = useState("");
  const [registration, setRegistration] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const stage = status?.stage;
  useEffect(() => {
    if (!status?.submissionStarted) return;
    const timer = setInterval(() => { request().then(data => { if (data.simulation) onStatus(data.simulation); }).catch(() => {}); }, 3_000);
    return () => clearInterval(timer);
  }, [status?.submissionStarted, onStatus]);

  async function run(action: "onboard" | "complete" | "renew" | "test-submission") {
    if (pending || !confirmed) return;
    const code = otp;
    setOtp("");
    setPending(true);
    setMessage("");
    try {
      onStatus(await request("/simulation/" + action, "POST", {
        confirm: "SIMULATION_ONLY", ...(action === "onboard" || action === "renew" ? { otp: code } : {}),
        ...(action === "onboard" ? { registration } : {}),
      }));
    } catch (error) { setMessage((error as Error).message); }
    finally { setPending(false); }
  }

  return <section className="rounded-xl border border-brand-border p-3 space-y-2 text-sm">
    <h4 className="font-bold">ربط وحدة إصدار الفواتير في المحاكاة</h4>
    {!status?.available ? <p>شغّل إصدار ZATCA بإعداد SDK المحلي ومخزن مفاتيح ويندوز قبل طلب رمز المحاكاة.</p> : <>
      <p>{simulationLabels[stage!] ?? stage} · اختبارات المطابقة {status.complianceChecks} من 6</p>
      {status.expires && <p>صلاحية الشهادة إلى {new Date(status.expires).toLocaleString("ar-SA")}</p>}
      {status.expires !== undefined && status.expires - Date.now() <= 30 * 86_400_000 && <p role="status" className="text-brand-ink">
        {status.expires <= Date.now() ? "انتهت صلاحية الشهادة. راجع حالة الوحدة في بوابة المحاكاة." : "تنتهي صلاحية الشهادة خلال 30 يومًا أو أقل."}
      </p>}
      {status.fingerprint && <p className="break-all text-xs">بصمة الشهادة <bdi>{status.fingerprint}</bdi></p>}
      <label className="flex gap-2 items-center">
        <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={pending} />
        أؤكد أن العملية في المحاكاة وتستخدم مستندات اصطناعية
      </label>
      {(stage === "unconfigured" || stage === "prepared") && <label className="block">رقم السجل التجاري المصرّح به للاختبار
        <input className={field} dir="ltr" value={registration} onChange={event => setRegistration(event.target.value)}
          inputMode="numeric" maxLength={10} disabled={pending} />
      </label>}
      {stage !== "compliance" && <label className="block">{stage === "ready" ? "رمز تجديد المحاكاة" : "رمز المحاكاة من بوابة فاتورة"}
        <input className={field} dir="ltr" type="password" autoComplete="off" inputMode="numeric" maxLength={6}
          value={otp} onChange={event => setOtp(event.target.value)} disabled={pending} />
      </label>}
      <div className="flex flex-wrap gap-2">
        {(stage === "unconfigured" || stage === "prepared") && <button type="button" className="rounded-lg border border-brand-border px-3 py-2 disabled:opacity-50"
          disabled={pending || !confirmed || !/^\d{6}$/.test(otp) || !/^\d{10}$/.test(registration)}
          onClick={() => void run("onboard")}>طلب شهادة المطابقة</button>}
        {stage === "compliance" && <button type="button" className="rounded-lg border border-brand-border px-3 py-2 disabled:opacity-50"
          disabled={pending || !confirmed} onClick={() => void run("complete")}>فحص المستندات وطلب شهادة الربط</button>}
        {stage === "ready" && <>
          <button type="button" className="rounded-lg border border-brand-border px-3 py-2 disabled:opacity-50"
            disabled={pending || !confirmed || !/^\d{6}$/.test(otp)} onClick={() => void run("renew")}>تجديد الشهادة</button>
          <button type="button" className="rounded-lg border border-brand-border px-3 py-2 disabled:opacity-50"
            disabled={pending || !confirmed} onClick={() => void run("test-submission")}>اختبار الإبلاغ والاعتماد بمستندين اصطناعيين</button>
        </>}
      </div>
      {status.submissions.length > 0 && <ul className="list-disc ps-5">{status.submissions.map(row => <li key={row.id}>
        <bdi>{row.id}</bdi> · {({ queued: "في الانتظار", attempt: "قيد الإرسال", retry: "بانتظار إعادة المحاولة",
          accepted: "مقبول", rejected: "مرفوض", uncertain: "يتطلب مراجعة" } as Record<string, string>)[row.status] ?? row.status}
        {row.deadlineMissed && " · تجاوز مهلة الإبلاغ"}
      </li>)}</ul>}
    </>}
    {pending && <p role="status">جارٍ تنفيذ عملية المحاكاة…</p>}
    {message && <p role="alert">{message}</p>}
  </section>;
}

type MigrationSummary = { sha256: string; currency: string; invoiceCount: number; refundCount: number; netAfterRefundsMinor: number };
const migrationPhrase = "MIGRATE_STANDARD_TO_ZATCA";

function StandardMigration() {
  const [backup, setBackup] = useState<{ text: string; report: MigrationSummary } | null>(null);
  const [phrase, setPhrase] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);

  async function inspect(file: File | undefined) {
    setBackup(null);
    setPhrase("");
    setMessage("");
    if (!file) return;
    setPending(true);
    try {
      if (file.size > 40 * 1024 * 1024) throw new Error("حجم ملف الترحيل يتجاوز 40 ميجابايت.");
      const text = await file.text();
      const envelope = JSON.parse(text);
      if (envelope.format !== "cashi-snapshot-1" || typeof envelope.payload !== "string") throw new Error("اختر ملف الترحيل المُجهّز.");
      const bytes = new TextEncoder().encode(envelope.payload);
      const checksum = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
        .map(byte => byte.toString(16).padStart(2, "0")).join("");
      if (checksum !== envelope.sha256) throw new Error("بصمة ملف الترحيل غير مطابقة.");
      const data = JSON.parse(envelope.payload);
      const report: MigrationSummary | undefined = data._cashiMigration?.report;
      if (data._cashiEdition !== "zatca" || data._cashiMigration?.origin !== "standard" || !report ||
          !/^[a-f0-9]{64}$/.test(report.sha256) || ![report.invoiceCount, report.refundCount, report.netAfterRefundsMinor].every(Number.isSafeInteger)) {
        throw new Error("ملف ترحيل Standard غير صالح.");
      }
      setBackup({ text, report });
    } catch (error) { setMessage(error instanceof SyntaxError ? "ملف الترحيل ليس بتنسيق صالح." : (error as Error).message); }
    finally { setPending(false); }
  }

  async function apply() {
    if (!backup || phrase !== migrationPhrase || pending) return;
    setPending(true);
    try {
      const response = await fetch("/api/backup/restore", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "RESTORE_DATABASE", confirmMigration: phrase, backupContent: backup.text }) });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error ?? "تعذّر تطبيق ملف الترحيل.");
      localStorage.removeItem("pos_token");
      window.location.reload();
    } catch (error) { setMessage((error as Error).message); }
    finally { setPending(false); }
  }

  return <details className="border-t border-brand-border pt-3 text-sm">
    <summary className="cursor-pointer font-bold">ترحيل بيانات Standard إلى ZATCA</summary>
    <p className="my-2 text-brand-text-muted">استعرض ملف الترحيل المُجهّز بعد مطابقة أرصدة النسخة الأصلية. يتطلب التطبيق نسخة ZATCA جديدة ويحتفظ بالفواتير السابقة كسجل تاريخي.</p>
    <input type="file" accept=".cashi" aria-label="ملف ترحيل Standard" disabled={pending} onChange={event => void inspect(event.target.files?.[0])} />
    {backup && <div className="mt-3 space-y-2">
      <p>{backup.report.invoiceCount} فاتورة و{backup.report.refundCount} استرداد. صافي المبلغ بعد الاسترداد {(backup.report.netAfterRefundsMinor / 100).toFixed(2)} {backup.report.currency}.</p>
      <p className="break-all text-xs">بصمة نسخة Standard <bdi>{backup.report.sha256}</bdi></p>
      <label className="block">اكتب <bdi>{migrationPhrase}</bdi> للتأكيد
        <input className={field} dir="ltr" value={phrase} onChange={event => setPhrase(event.target.value)} disabled={pending} />
      </label>
      <button type="button" disabled={pending || phrase !== migrationPhrase} onClick={() => void apply()}
        className="rounded-lg bg-brand-primary px-4 py-2 text-xs font-bold text-white disabled:opacity-50">تطبيق الترحيل</button>
    </div>}
    {message && <p role="status" className="mt-2">{message}</p>}
  </details>;
}
