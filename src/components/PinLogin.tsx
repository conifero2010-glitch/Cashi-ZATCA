import React, { useState, useEffect, useCallback, useRef } from "react";
import { ArrowLeft, Delete, Lock, Monitor, ShieldAlert } from "lucide-react";
import { User as UserType } from "../types";

const cashiLogo = new URL("../../assets/cashi-login.png", import.meta.url).href;

interface PinLoginProps {
  onLoginSuccess: (user: UserType, token: string) => void;
  onOpenKitchen?: () => void;
}

/**
 * شاشة دخول موحّدة — باسورد واحد (PIN) لجميع المستخدمين.
 * - الكاشير يدخل بـ PIN الخاص به
 * - الأدمن/المدير يدخل بـ PIN الخاص به (الافتراضي 0000) ويفتح له صلاحياته تلقائياً
 * - يدعم كيبورد الجهاز الفعلي (أرقام + Enter + Backspace + Escape)
 */
export default function PinLogin({ onLoginSuccess, onOpenKitchen }: PinLoginProps) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const submitting = useRef(false);

  const handleKeyPress = useCallback((num: string) => {
    setError("");
    setPin((prev) => (prev.length < 6 ? prev + num : prev));
  }, []);

  const handleClear = useCallback(() => {
    setPin("");
    setError("");
  }, []);

  const handleDelete = useCallback(() => {
    setPin((prev) => prev.slice(0, -1));
  }, []);

  const handlePinSubmit = useCallback(async (code: string) => {
    if (code.length < 4 || submitting.current) return;
    submitting.current = true;
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/auth/pin-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: code }),
      });
      const data = await response.json();
      if (response.ok && data.success) {
        onLoginSuccess(data.user, data.token);
      } else {
        setError(data.error || "رمز PIN غير صحيح");
        setPin("");
      }
    } catch (err) {
      setError("حدث خطأ أثناء الاتصال بالخادم. يرجى المحاولة لاحقاً.");
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  }, [onLoginSuccess]);

  // ═══ دعم الكيبورد الفعلي للجهاز ═══
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key >= "0" && e.key <= "9") {
        handleKeyPress(e.key);
      } else if (e.key === "Backspace") {
        e.preventDefault();
        handleDelete();
      } else if (e.key === "Enter") {
        if (e.target instanceof HTMLElement && e.target.closest("[data-pin-shortcut]")) return;
        e.preventDefault();
        void handlePinSubmit(pin);
      } else if (e.key === "Escape") {
        handleClear();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleKeyPress, handleDelete, handleClear, handlePinSubmit, pin]);

  const keyClass = "keypad-button min-h-11 rounded-xl border border-brand-border bg-brand-bg text-xl font-bold text-brand-text hover:bg-brand-surface active:bg-brand-border";
  return (
    <main className="pos-scroll-screen bg-brand-bg p-3 sm:p-4" dir="rtl" aria-labelledby="pin-login-heading">
      <div className="grid w-full max-w-[856px] overflow-hidden rounded-3xl border border-brand-border bg-brand-card shadow-sm sm:grid-cols-[0.9fr_1.1fr]">
        <div className="relative flex items-center justify-center overflow-hidden border-b border-brand-border bg-brand-card p-4 sm:border-b-0 sm:border-l sm:p-8">
          <div aria-hidden="true" className="pointer-events-none absolute -end-14 -top-16 hidden h-36 w-36 rotate-[-12deg] rounded-[2.5rem] border border-brand-border bg-brand-bg sm:block" />
          <div aria-hidden="true" className="pointer-events-none absolute -bottom-5 -start-7 hidden rotate-[-12deg] grid-cols-2 gap-2 sm:grid">
            {[0, 1, 2, 3].map(tile => <span key={tile} className="h-11 w-11 rounded-xl border border-brand-border bg-brand-bg" />)}
          </div>
          <img src={cashiLogo} alt="كاشي" width={482} height={640}
            className="relative h-28 w-auto object-contain sm:h-auto sm:max-h-[300px] sm:max-w-full" />
        </div>

        <section className="px-4 py-3 sm:px-8">
          <div className="mx-auto max-w-[336px]">
            <header className="mb-2 flex items-center gap-3">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-primary text-white">
                <Lock aria-hidden="true" size={19} />
              </div>
              <div>
                <h1 id="pin-login-heading" className="text-xl font-extrabold leading-snug text-brand-text">تسجيل الدخول للمحطة</h1>
                <p className="mt-1 text-xs text-brand-text-muted">أدخل رمز الدخول الخاص بك</p>
              </div>
            </header>

            <div className="mb-2 flex min-h-10 items-center justify-center gap-3 rounded-xl border border-brand-border bg-brand-bg"
              dir="ltr" role="status" aria-label={`تم إدخال ${pin.length} أرقام من رمز الدخول`}>
              {Array.from({ length: 6 }, (_, index) => <span key={index} aria-hidden="true"
                className={`h-3 w-3 rounded-full border-2 ${index < pin.length ? "border-brand-primary bg-brand-primary" : "border-brand-secondary bg-brand-card"}`} />)}
            </div>

            {error && <p role="alert" className="mb-2 flex items-center gap-2 rounded-xl bg-red-50 p-2 text-xs text-red-800">
              <ShieldAlert className="shrink-0" aria-hidden="true" size={17} />
              {error}
            </p>}

            <div className="grid grid-cols-3 gap-2" dir="ltr" role="group" aria-label="لوحة الأرقام">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(number =>
                <button type="button" key={number} onClick={() => handleKeyPress(number)} className={keyClass}>{number}</button>)}
              <button type="button" onClick={handleClear} className="keypad-button min-h-11 rounded-xl border border-red-100 bg-red-50 text-xs font-bold text-red-700 hover:bg-red-100">
                مسح
              </button>
              <button type="button" onClick={() => handleKeyPress("0")} className={keyClass}>0</button>
              <button type="button" onClick={handleDelete} className={`${keyClass} grid place-items-center`} aria-label="حذف الرقم الأخير">
                <Delete aria-hidden="true" size={19} />
              </button>
            </div>

            <button type="button" onClick={() => handlePinSubmit(pin)} disabled={loading || pin.length < 4}
              className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-primary px-3 text-sm font-bold text-white hover:bg-brand-dark disabled:bg-brand-surface disabled:text-brand-text-muted">
              <ArrowLeft aria-hidden="true" size={18} />
              {loading ? "جارٍ التحقق…" : "تأكيد الدخول"}
            </button>
            <p className="mt-2 text-center text-xs leading-relaxed text-brand-text-muted">
              <kbd dir="ltr">Enter</kbd> للتأكيد و<kbd dir="ltr">Backspace</kbd> لحذف آخر رقم
            </p>
            {onOpenKitchen && <button type="button" onClick={onOpenKitchen} data-pin-shortcut="kitchen"
              className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-brand-border px-3 text-xs font-bold text-brand-text hover:bg-brand-bg">
              <Monitor aria-hidden="true" size={17} />
              الانتقال لشاشة المطبخ (KDS)
            </button>}
          </div>
        </section>
      </div>
    </main>
  );
}
