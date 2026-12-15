import { useEffect, useState, type FormEvent } from "react";
import type { ActivationStatus as LocalStatus } from "../../utils/passwordActivation";

const logo = new URL("../../assets/icon.png", import.meta.url).href;

export type ActivationStatus = Partial<LocalStatus> & {
  required: boolean;
  active: boolean;
  legacyAccess?: boolean;
  deadline?: number;
};

export function trialRemaining(status: ActivationStatus) {
  return Math.max(0, (status.deadline ?? 0) - performance.now());
}

export function TrialBanner({ status, onUpgrade }: { status: ActivationStatus; onUpgrade: () => void }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(performance.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const remaining = Math.max(0, (status.deadline ?? 0) - now);
  const minutes = Math.ceil(remaining / 60_000);
  const format = new Intl.NumberFormat("ar", { useGrouping: false });
  return <aside dir="rtl" className="shrink-0 bg-amber-100 px-3 py-1.5 text-amber-950 text-xs flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
    <strong>أنت تستخدم النسخة التجريبية من كاشي</strong>
    <span>المتبقي {format.format(Math.floor(minutes / 1440))} يوم · {format.format(Math.floor(minutes / 60) % 24)} ساعة · {format.format(minutes % 60)} دقيقة</span>
    <progress className="w-20 h-2 accent-amber-700" max={48 * 60 * 60 * 1000} value={remaining} aria-label="الوقت المتبقي من التجربة" />
    <span>أدخل مفتاح التفعيل للاستمتاع بالبرنامج مدى الحياة.</span>
    <button type="button" onClick={onUpgrade} className="bg-brand-primary text-white font-bold rounded-md px-3 py-1">تفعيل مدى الحياة</button>
  </aside>;
}

export default function ActivationPanel({ status, onActivated, upgrade = false }: {
  status: ActivationStatus;
  onActivated: (status: ActivationStatus, requestedAt: number) => void;
  upgrade?: boolean;
}) {
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const expired = status.mode === "expired";
  const lifetimeOnly = upgrade || expired || status.mode === "clock" || status.mode === "storage";
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/activation", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (lifetimeOnly && result.mode !== "lifetime") throw new Error("أدخل كلمة مرور التفعيل مدى الحياة.");
      onActivated(result, performance.now());
    } catch (error) {
      setMessage(error instanceof TypeError || error instanceof SyntaxError ? "تعذّر الاتصال بكاشي. أعد المحاولة." :
        (error as Error).message || "تعذّر التفعيل.");
    } finally {
      setPassword("");
      setVisible(false);
      setBusy(false);
    }
  }
  return <form onSubmit={submit} onKeyDown={event => event.stopPropagation()} dir="rtl"
    className="bg-brand-card rounded-2xl border border-stone-200 p-5 space-y-4 w-full max-w-md text-brand-text">
    <img src={logo} alt="كاشي" className="size-16 rounded-xl object-contain" />
    <h1 className="font-bold text-xl">{expired ? "انتهت الفترة التجريبية لكاشي" : upgrade ? "تفعيل كاشي مدى الحياة" : "تفعيل كاشي"}</h1>
    {expired && <p className="text-sm">بياناتك محفوظة. أدخل كلمة مرور التفعيل مدى الحياة لاستئناف العمليات.</p>}
    {status.mode === "clock" && <p className="text-sm text-amber-900">تحقّق من تاريخ ويندوز ووقته لاستئناف التجربة، أو فعّل كاشي مدى الحياة.</p>}
    {status.mode === "storage" && <p className="text-sm text-amber-900">تعذّر قراءة التفعيل المحمي. أعد المحاولة من حساب ويندوز المعتاد أو أدخل كلمة مرور التفعيل مدى الحياة.</p>}
    {!status.configured && <p className="text-sm text-amber-900">كلمات مرور التفعيل غير مهيأة في هذا الإصدار.</p>}
    <div>
      <label htmlFor="cashi-activation-password" className="block text-sm font-bold mb-1">{lifetimeOnly ? "كلمة مرور التفعيل مدى الحياة" : "كلمة مرور التفعيل"}</label>
      <div className="flex gap-2">
        <input autoFocus id="cashi-activation-password" dir="ltr" type={visible ? "text" : "password"}
          autoComplete="off" spellCheck={false} maxLength={256} required value={password}
          className="min-w-0 flex-1 border border-stone-300 rounded p-2 text-base"
          onChange={event => setPassword(event.target.value)} />
        <button type="button" className="border rounded px-3 text-sm" aria-pressed={visible} onClick={() => setVisible(!visible)}>
          {visible ? "إخفاء" : "إظهار"}
        </button>
      </div>
    </div>
    <div className="flex gap-2 flex-wrap">
      <button disabled={busy || !password || !status.configured || status.protectedStorage === false}
        className="bg-brand-primary text-white rounded px-4 py-2 disabled:opacity-50">{busy ? "جارٍ التحقق…" : "تفعيل"}</button>
      {!upgrade && !expired && typeof window !== "undefined" && window.electronAPI?.openDemo &&
        <button type="button" className="border rounded px-4 py-2"
          onClick={() => window.electronAPI.openDemo().catch(() => setMessage("تعذّر تشغيل العرض التجريبي"))}>فتح العرض التجريبي (DEMO)</button>}
    </div>
    {message && <p role="alert" className="text-sm text-red-800">{message}</p>}
  </form>;
}
