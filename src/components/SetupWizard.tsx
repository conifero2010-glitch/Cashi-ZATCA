import React, { useEffect, useState, useRef } from "react";
// No framer motion
import {
  Store,
  MapPin,
  Phone,
  FileText,
  Palette,
  ChevronLeft,
  ChevronRight,
  Upload,
  Check,
  DollarSign,
  Image as ImageIcon,
  Building2,
  Globe
} from "lucide-react";

interface SetupWizardProps {
  onSetupComplete: (settings: any) => void;
}

export default function SetupWizard({ onSetupComplete }: SetupWizardProps) {
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const screenRef = useRef<HTMLElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const logoRead = useRef(0);
  const prevStepRef = useRef(0);
  useEffect(() => {
    screenRef.current?.scrollTo(0, 0);
    if (prevStepRef.current !== step) {
      prevStepRef.current = step;
      screenRef.current?.focus({ preventScroll: true });
    }
  }, [step]);

  useEffect(() => {
    if (error) {
      errorRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [error]);

  // بيانات النموذج
  const [form, setForm] = useState({
    adminName: "",
    adminUsername: "",
    adminPassword: "",
    adminPin: "",
    businessNameAr: "",
    businessNameEn: "",
    branchName: "",
    address: "",
    phone: "",
    taxNumber: "",
    currency: "ر.س",
    vatRate: 15,
    receiptFooter: "شكراً لزيارتكم! نتمنى لكم يوماً سعيداً",
    logoBase64: "" as string
  });

  const steps = [
    { icon: Store, title: "معلومات المنشأة", subtitle: "اسم المطعم أو المحل" },
    { icon: MapPin, title: "العنوان والتواصل", subtitle: "بيانات الموقع والهاتف" },
    { icon: FileText, title: "المعلومات الضريبية", subtitle: "الرقم الضريبي والعملة" },
    { icon: ImageIcon, title: "الشعار والمظهر", subtitle: "شعار المنشأة ورسالة الإيصال" }
  ];

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    const request = ++logoRead.current;

    if (file.size > 2 * 1024 * 1024) {
      setError("حجم الصورة يجب أن لا يتجاوز 2 ميجابايت");
      return;
    }

    const reader = new FileReader();
    reader.onload = (ev) => {
      if (logoRead.current !== request) return;
      const result = ev.target?.result as string;
      setForm((prev) => ({ ...prev, logoBase64: result }));
      setError("");
    };
    reader.onerror = () => {
      if (logoRead.current === request) setError("تعذرت قراءة صورة الشعار");
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async () => {
    if (!form.businessNameAr.trim()) {
      setError("يرجى إدخال اسم المنشأة بالعربية");
      setStep(0);
      return;
    }

    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form)
      });

      if (res.ok) {
        const data = await res.json();
        onSetupComplete(data.settings);
      } else {
        const result = await res.json().catch(() => ({}));
        setError(result.error || "حدث خطأ في حفظ الإعدادات. حاول مرة أخرى.");
      }
    } catch (e) {
      setError("فشل الاتصال بالخادم. تأكد من تشغيل النظام.");
    } finally {
      setLoading(false);
    }
  };

  const nextStep = () => {
    if (step === 0 && !form.businessNameAr.trim()) {
      setError("يرجى إدخال اسم المنشأة بالعربية");
      return;
    }
    setError("");
    if (step < steps.length - 1) {
      setStep(step + 1);
    } else {
      handleSubmit();
    }
  };

  const prevStep = () => {
    setError("");
    if (step > 0) setStep(step - 1);
  };

  return (
    <main
      ref={screenRef}
      tabIndex={0}
      aria-label="إعداد كاشي"
      onFocusCapture={(e) => {
        const container = screenRef.current;
        const target = e.target;
        if (!container || !(target instanceof HTMLElement) || target === container) return;
        const cRect = container.getBoundingClientRect();
        const tRect = target.getBoundingClientRect();
        const pad = 16;
        if (tRect.bottom > cRect.bottom - pad) {
          container.scrollTop += tRect.bottom - (cRect.bottom - pad);
        } else if (tRect.top < cRect.top + pad) {
          container.scrollTop -= (cRect.top + pad) - tRect.top;
        }
      }}
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
        const container = screenRef.current;
        if (!container) return;
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        const isEditable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(target?.isContentEditable);
        const pageStep = Math.max(120, Math.round(container.clientHeight * 0.85));
        if (isEditable) return;
        if (e.key === "PageDown") {
          e.preventDefault();
          container.scrollTop += pageStep;
        } else if (e.key === "PageUp") {
          e.preventDefault();
          container.scrollTop -= pageStep;
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          container.scrollTop += 60;
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          container.scrollTop -= 60;
        } else if (e.key === "Home") {
          e.preventDefault();
          container.scrollTop = 0;
        } else if (e.key === "End") {
          e.preventDefault();
          container.scrollTop = container.scrollHeight;
        }
      }}
      className="pos-scroll-screen bg-brand-bg text-brand-text p-3 sm:p-6 selection:bg-brand-surface focus:outline-none"
    >
      <div className="w-full max-w-2xl">
        {/* الهيدر مع اللوجو */}
        <div className="text-center mb-4 sm:mb-8">
          <div className="w-16 h-16 sm:w-20 sm:h-20 mx-auto mb-3 sm:mb-4 bg-brand-surface rounded-2xl flex items-center justify-center border border-brand-border shadow-md">
            <Store className="w-8 h-8 sm:w-10 sm:h-10 text-brand-ink" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-brand-text mb-2">مرحباً بك في كاشي</h1>
          <p className="text-brand-ink text-sm">قم بإعداد بيانات منشأتك لبدء استخدام النظام</p>
        </div>

        {/* مؤشر الخطوات */}
        <div className="flex items-center justify-center gap-1 sm:gap-2 mb-4 sm:mb-6">
          {steps.map((s, i) => (
            <React.Fragment key={i}>
              <button
                onClick={() => { if (i <= step) { setStep(i); setError(""); } }}
                className={`flex items-center gap-2 px-2.5 sm:px-3 py-2 rounded-xl transition-all text-sm
                  ${i === step
                    ? "bg-brand-card text-brand-ink shadow-md font-bold"
                    : i < step
                      ? "bg-brand-surface text-brand-text cursor-pointer hover:bg-brand-surface"
                      : "bg-brand-surface text-brand-ink cursor-default"
                  }`}
              >
                {i < step ? (
                  <Check className="w-4 h-4 text-brand-ink" />
                ) : (
                  <s.icon className="w-4 h-4" />
                )}
                <span className="hidden sm:inline">{s.title}</span>
                <span className="sm:hidden">{i + 1}</span>
              </button>
              {i < steps.length - 1 && (
                <div className={`w-3 sm:w-6 h-0.5 ${i < step ? "bg-brand-secondary" : "bg-brand-surface"} rounded-full`} />
              )}
            </React.Fragment>
          ))}
        </div>

        {/* الكارت الرئيسي */}
        <div className="bg-brand-surface backdrop-blur-xl rounded-3xl border border-brand-border shadow-md overflow-hidden">
          <div className="p-4 sm:p-8">
            <>
              {/* ===================== الخطوة 1: معلومات المنشأة ===================== */}
              {step === 0 && (
                <div className="space-y-5">
                  <div className="text-center mb-6">
                    <Building2 className="w-12 h-12 text-brand-ink mx-auto mb-3" />
                    <h2 className="text-xl font-bold text-brand-text">معلومات المنشأة</h2>
                    <p className="text-brand-ink text-sm mt-1">هذه البيانات ستظهر في الفواتير والإيصالات</p>
                  </div>

                  <div>
                    <label className="block text-brand-ink text-sm font-bold mb-2">
                      اسم المنشأة بالعربية <span className="text-red-400">*</span>
                    </label>
                    <input
                      type="text"
                      value={form.businessNameAr}
                      onChange={(e) => setForm({ ...form, businessNameAr: e.target.value })}
                      placeholder="مثال: مطعم الذواقة"
                      className="w-full px-4 py-3 rounded-xl bg-brand-surface border border-brand-border text-brand-text placeholder-brand-text-muted focus:outline-none focus:ring-2 focus:ring-brand-focus focus:border-brand-focus transition-all text-lg"
                      autoFocus
                    />
                  </div>

                  <div>
                    <label className="block text-brand-ink text-sm font-bold mb-2">
                      اسم المنشأة بالإنجليزية (اختياري)
                    </label>
                    <input
                      type="text"
                      value={form.businessNameEn}
                      onChange={(e) => setForm({ ...form, businessNameEn: e.target.value })}
                      placeholder="Example: Al-Thawwaqa Restaurant"
                      dir="ltr"
                      className="w-full px-4 py-3 rounded-xl bg-brand-surface border border-brand-border text-brand-text placeholder-brand-text-muted focus:outline-none focus:ring-2 focus:ring-brand-focus focus:border-brand-focus transition-all"
                    />
                  </div>

                  <div>
                    <label className="block text-brand-ink text-sm font-bold mb-2">
                      اسم الفرع (اختياري)
                    </label>
                    <input
                      type="text"
                      value={form.branchName}
                      onChange={(e) => setForm({ ...form, branchName: e.target.value })}
                      placeholder="مثال: الفرع الرئيسي - الرياض"
                      className="w-full px-4 py-3 rounded-xl bg-brand-surface border border-brand-border text-brand-text placeholder-brand-text-muted focus:outline-none focus:ring-2 focus:ring-brand-focus focus:border-brand-focus transition-all"
                    />
                  </div>
                </div>
              )}

              {/* ===================== الخطوة 2: العنوان والتواصل ===================== */}
              {step === 1 && (
                <div className="space-y-5">
                  <div className="text-center mb-6">
                    <MapPin className="w-12 h-12 text-brand-ink mx-auto mb-3" />
                    <h2 className="text-xl font-bold text-brand-text">العنوان والتواصل</h2>
                    <p className="text-brand-ink text-sm mt-1">عنوان المنشأة وأرقام التواصل للطباعة على الفواتير</p>
                  </div>

                  <div>
                    <label className="block text-brand-ink text-sm font-bold mb-2">
                      العنوان
                    </label>
                    <textarea
                      value={form.address}
                      onChange={(e) => setForm({ ...form, address: e.target.value })}
                      placeholder="مثال: حي العليا، شارع الملك فهد، الرياض"
                      rows={2}
                      className="w-full px-4 py-3 rounded-xl bg-brand-surface border border-brand-border text-brand-text placeholder-brand-text-muted focus:outline-none focus:ring-2 focus:ring-brand-focus focus:border-brand-focus transition-all resize-none"
                    />
                  </div>

                  <div>
                    <label className="block text-brand-ink text-sm font-bold mb-2">
                      رقم الهاتف
                    </label>
                    <input
                      type="tel"
                      value={form.phone}
                      onChange={(e) => setForm({ ...form, phone: e.target.value })}
                      placeholder="مثال: 0112345678"
                      dir="ltr"
                      className="w-full px-4 py-3 rounded-xl bg-brand-surface border border-brand-border text-brand-text placeholder-brand-text-muted focus:outline-none focus:ring-2 focus:ring-brand-focus focus:border-brand-focus transition-all"
                    />
                  </div>
                </div>
              )}

              {/* ===================== الخطوة 3: المعلومات الضريبية ===================== */}
              {step === 2 && (
                <div className="space-y-5">
                  <div className="text-center mb-6">
                    <FileText className="w-12 h-12 text-brand-ink mx-auto mb-3" />
                    <h2 className="text-xl font-bold text-brand-text">المعلومات الضريبية</h2>
                    <p className="text-brand-ink text-sm mt-1">بيانات الضريبة والعملة المستخدمة</p>
                  </div>

                  <div>
                    <label className="block text-brand-ink text-sm font-bold mb-2">
                      الرقم الضريبي
                    </label>
                    <input
                      type="text"
                      value={form.taxNumber}
                      onChange={(e) => setForm({ ...form, taxNumber: e.target.value })}
                      placeholder="مثال: 300058472900003"
                      dir="ltr"
                      className="w-full px-4 py-3 rounded-xl bg-brand-surface border border-brand-border text-brand-text placeholder-brand-text-muted focus:outline-none focus:ring-2 focus:ring-brand-focus focus:border-brand-focus transition-all"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-brand-ink text-sm font-bold mb-2">
                        العملة
                      </label>
                      <select
                        value={form.currency}
                        onChange={(e) => setForm({ ...form, currency: e.target.value })}
                        className="w-full px-4 py-3 rounded-xl bg-brand-surface border border-brand-border text-brand-text focus:outline-none focus:ring-2 focus:ring-brand-focus transition-all"
                      >
                        <option value="ر.س" className="bg-brand-card">ر.س (ريال سعودي)</option>
                        <option value="د.إ" className="bg-brand-card">د.إ (درهم إماراتي)</option>
                        <option value="ر.ع" className="bg-brand-card">ر.ع (ريال عُماني)</option>
                        <option value="د.ك" className="bg-brand-card">د.ك (دينار كويتي)</option>
                        <option value="ر.ق" className="bg-brand-card">ر.ق (ريال قطري)</option>
                        <option value="د.ب" className="bg-brand-card">د.ب (دينار بحريني)</option>
                        <option value="ج.م" className="bg-brand-card">ج.م (جنيه مصري)</option>
                        <option value="د.ج" className="bg-brand-card">د.ج (دينار جزائري)</option>
                        <option value="د.أ" className="bg-brand-card">د.أ (دينار أردني)</option>
                        <option value="ل.ل" className="bg-brand-card">ل.ل (ليرة لبنانية)</option>
                        <option value="$" className="bg-brand-card">$ (دولار أمريكي)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-brand-ink text-sm font-bold mb-2">
                        نسبة ضريبة القيمة المضافة %
                      </label>
                      <input
                        type="number"
                        value={form.vatRate}
                        onChange={(e) => setForm({ ...form, vatRate: Number(e.target.value) })}
                        min={0}
                        max={100}
                        className="w-full px-4 py-3 rounded-xl bg-brand-surface border border-brand-border text-brand-text focus:outline-none focus:ring-2 focus:ring-brand-focus transition-all"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* ===================== الخطوة 4: الشعار والمظهر ===================== */}
              {step === 3 && (
                <div className="space-y-5">
                  <div className="text-center mb-4 sm:mb-6">
                    <Palette className="w-12 h-12 text-brand-ink mx-auto mb-3" />
                    <h2 className="text-xl font-bold text-brand-text">الشعار والمظهر</h2>
                    <p className="text-brand-ink text-sm mt-1">ارفع شعار منشأتك وخصص رسالة الإيصال</p>
                  </div>

                  {/* منطقة رفع الشعار */}
                  <div>
                    <label className="block text-brand-ink text-sm font-bold mb-2">
                      شعار المنشأة (اختياري)
                    </label>
                    <button type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="w-full border-2 border-dashed border-brand-border rounded-2xl p-4 sm:p-6 text-center cursor-pointer hover:border-brand-focus hover:bg-brand-surface transition-all group"
                    >
                      {form.logoBase64 ? (
                        <div className="flex flex-col items-center gap-3">
                          <img
                            src={form.logoBase64}
                            alt="شعار المنشأة"
                            className="w-24 h-24 object-contain rounded-xl bg-brand-surface p-2"
                          />
                          <span className="text-brand-ink text-sm">اضغط لتغيير الشعار</span>
                        </div>
                      ) : (
                        <div className="flex flex-col items-center gap-3">
                          <div className="w-16 h-16 rounded-2xl bg-brand-surface flex items-center justify-center group-hover:bg-brand-surface transition-all">
                            <Upload className="w-8 h-8 text-brand-ink group-hover:text-brand-ink transition-colors" />
                          </div>
                          <div>
                            <p className="text-brand-text font-bold text-sm">اضغط لرفع الشعار</p>
                            <p className="text-brand-ink text-xs mt-1">PNG, JPG — حد أقصى 2 ميجابايت</p>
                          </div>
                        </div>
                      )}
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/jpg,image/webp"
                      onChange={handleLogoUpload}
                      className="hidden"
                    />
                  </div>

                  <div className="space-y-2">
                    {([
                      ["adminName", "اسم المدير", "text", undefined, "name", undefined, undefined],
                      ["adminUsername", "اسم المستخدم", "text", "ltr", "username", undefined, undefined],
                      ["adminPassword", "كلمة المرور (10 أحرف على الأقل)", "password", "ltr", "new-password", undefined, undefined],
                      ["adminPin", "رمز PIN (أربعة أرقام)", "password", "ltr", "off", "numeric", 4],
                    ] as const).map(([field, label, type, dir, autoComplete, inputMode, maxLength]) => (
                      <label key={field} className="block text-brand-ink text-sm">
                        {label}
                        <input
                          type={type}
                          dir={dir}
                          autoComplete={autoComplete}
                          inputMode={inputMode}
                          maxLength={maxLength}
                          value={form[field]}
                          onChange={event => setForm({ ...form, [field]: event.target.value })}
                          className="block w-full px-4 py-2 mt-1 rounded-xl bg-brand-surface border border-brand-border text-brand-text focus:outline-none focus:ring-2 focus:ring-brand-focus transition-all"
                        />
                      </label>
                    ))}
                  </div>
                  {/* رسالة أسفل الإيصال */}
                  <div>
                    <label className="block text-brand-ink text-sm font-bold mb-2">
                      رسالة أسفل الإيصال
                    </label>
                    <textarea
                      value={form.receiptFooter}
                      onChange={(e) => {
                        const receiptFooter = e.target.value;
                        setForm(previous => ({ ...previous, receiptFooter }));
                      }}
                      placeholder="شكراً لزيارتكم!"
                      rows={2}
                      className="w-full px-4 py-3 rounded-xl bg-brand-surface border border-brand-border text-brand-text placeholder-brand-text-muted focus:outline-none focus:ring-2 focus:ring-brand-focus transition-all resize-none"
                    />
                  </div>

                  {/* معاينة الإيصال */}
                  <div className="thermal-preview rounded-xl p-4 text-xs text-center space-y-1 shadow-inner max-w-[280px] mx-auto" dir="rtl">
                    {form.logoBase64 && (
                      <img src={form.logoBase64} alt="logo" className="w-14 h-14 mx-auto mb-2 object-contain" />
                    )}
                    <p className="font-bold text-sm">{form.businessNameAr || "اسم المنشأة"}</p>
                    {form.businessNameEn && <p className="text-[10px] text-stone-500">{form.businessNameEn}</p>}
                    {form.branchName && <p className="text-[10px]">{form.branchName}</p>}
                    {form.address && <p className="text-[10px] text-stone-500">{form.address}</p>}
                    {form.phone && <p className="text-[10px]">هاتف: {form.phone}</p>}
                    {form.taxNumber && <p className="text-[10px]">الرقم الضريبي: {form.taxNumber}</p>}
                    <div className="border-t border-dashed border-stone-300 my-2" />
                    <p className="text-[10px] text-stone-400">— معاينة رأس الإيصال —</p>
                    <div className="border-t border-dashed border-stone-300 my-2" />
                    <p className="text-[10px] text-stone-500">{form.receiptFooter}</p>
                    <p className="text-[9px] text-stone-300 mt-1">مشغّل بواسطة كاشي Cashi</p>
                  </div>
                </div>
              )}
            </>
          </div>

          {/* رسالة الخطأ */}
          {error && (
            <div ref={errorRef} role="alert" className="mx-4 sm:mx-8 mb-4 px-4 py-2 bg-red-50 border border-red-200 rounded-xl text-red-800 text-sm text-center">
              {error}
            </div>
          )}

          {/* أزرار التنقل */}
          <div className="px-4 pb-4 sm:px-8 sm:pb-8 flex flex-wrap items-center justify-between gap-2 sm:gap-4">
            <button
              onClick={prevStep}
              disabled={step === 0}
              className="flex items-center gap-2 px-3 sm:px-6 py-3 rounded-xl bg-brand-surface text-brand-text hover:bg-brand-surface transition-all disabled:opacity-30 disabled:cursor-not-allowed font-bold"
            >
              <ChevronRight className="w-5 h-5" />
              <span>السابق</span>
            </button>

            <div className="text-brand-ink text-sm font-bold">
              {step + 1} / {steps.length}
            </div>

            <button
              onClick={nextStep}
              disabled={loading}
              className={`flex items-center gap-2 px-3 sm:px-8 py-3 rounded-xl font-bold transition-all shadow-md
                ${step === steps.length - 1
                  ? "bg-brand-primary hover:bg-brand-dark text-white"
                  : "bg-brand-card text-brand-ink hover:bg-brand-surface "
                }
                disabled:opacity-50 disabled:cursor-not-allowed
              `}
            >
              {loading ? (
                <>
                  <RefreshCw className="w-5 h-5 animate-spin" />
                  <span>جاري الحفظ...</span>
                </>
              ) : step === steps.length - 1 ? (
                <>
                  <Check className="w-5 h-5" />
                  <span>ابدأ استخدام كاشي</span>
                </>
              ) : (
                <>
                  <span>التالي</span>
                  <ChevronLeft className="w-5 h-5" />
                </>
              )}
            </button>
          </div>
        </div>

        {/* رسالة أسفل الكارت */}
        <p className="text-center text-brand-ink text-xs mt-4 sm:mt-6">
          يمكنك تعديل هذه البيانات لاحقاً من لوحة التحكم → الإعدادات
        </p>
      </div>
    </main>
  );
}

// لإصلاح خطأ missing import
function RefreshCw(props: any) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
      <path d="M16 16h5v5" />
    </svg>
  );
}
