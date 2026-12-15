import { transactionId } from "../transactionId";
import { finalizedZReportHtml } from "./shiftZReport";
import { escapeHTML } from "../escapeHTML";
import React, { useState, useEffect, useRef } from "react";
import type { ReportPrintStatus } from "../../utils/reportPrinting";
import { printShiftHtml, reportPrintMessages } from "./reportPrinting";
import { X, Check, Save, AlertTriangle, Info, Printer } from "lucide-react";
import { Shift } from "../types";

interface CloseShiftProps {
  shift: Shift;
  onShiftClosed: () => void;
  onCancel: () => void;
}

interface ShiftReport {
  shift: Shift;
  totalSales: number;
  cashSales: number;
  cardSales: number;
  expectedCash: number;
  heldOrderCount?: number;
  orderCount: number;
}

export default function CloseShift({ shift, onShiftClosed, onCancel }: CloseShiftProps) {
  const [report, setReport] = useState<ShiftReport | null>(null);
  const [actualCash, setActualCash] = useState<string>("");
  const [notes, setNotes] = useState<string>("");
  const [movementType, setMovementType] = useState<"deposit" | "withdrawal">("deposit");
  const [movementAmount, setMovementAmount] = useState("");
  const [movementReason, setMovementReason] = useState("");
  const [movementId, setMovementId] = useState(transactionId);
  const [carryOverHeld, setCarryOverHeld] = useState(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>("");
  const [settings, setSettings] = useState<any>(null);
  const [printStatus, setPrintStatus] = useState<ReportPrintStatus>("unavailable");
  const [printOnClose, setPrintOnClose] = useState(false);
  const [closedMessage, setClosedMessage] = useState("");
  const [closing, setClosing] = useState(false);
  const submitLock = useRef(false);

  useEffect(() => {
    async function fetchReport() {
      try {
        const response = await fetch(`/api/shifts/${shift.id}/report`);
        if (response.ok) {
          const data = await response.json();
          setReport(data);
        } else {
          setError("فشل تحميل تقرير الوردية من الخادم");
        }
      } catch (e) {
        setError("خطأ أثناء الاتصال بالخادم لتحميل تقرير الوردية");
      }
    }
    fetchReport();
    window.electronAPI?.getReportPrintStatus?.().then(setPrintStatus).catch(() => {});

    // جلب إعدادات المنشأة للطباعة
    const fetchSettings = async () => {
      try {
        const res = await fetch("/api/settings");
        if (res.ok) {
          const data = await res.json();
          setSettings(data);
        }
      } catch (e) {
        const local = localStorage.getItem("pos_settings");
        if (local) setSettings(JSON.parse(local));
      }
    };
    fetchSettings();
  }, [shift.id]);

  const expectedCashValue = report ? report.expectedCash : 0;
  const actualCashValue = Number(actualCash);
  const differenceValue = actualCash.trim() ? Math.round((actualCashValue - expectedCashValue) * 100) / 100 : 0;

  const handleCloseShiftSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLock.current || closedMessage) return;
    if (!actualCash.trim() || !Number.isFinite(actualCashValue) || actualCashValue < 0 || loading) {
      setError("الرجاء إدخال المبلغ الفعلي المتواجد بالدرج بشكل صحيح");
      return;
    }

    submitLock.current = true;
    setClosing(true);
    setLoading(true);
    setError("");

    try {
      const response = await fetch(`/api/shifts/${shift.id}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actualCash: actualCashValue,
          carryOverHeld,
          notes,
        }),
      });

      if (response.ok) {
        const finalized = await response.json();
        if (!printOnClose) { onShiftClosed(); return; }
        setClosedMessage("تم إغلاق الوردية وحفظ تقرير Z. جارٍ التحقق من الطباعة…");
        const result = await printShiftHtml(finalizedZReportHtml(finalized));
        setClosedMessage("تم إغلاق الوردية وحفظ تقرير Z. " + (result.printed ? "تم إرسال التقرير للطابعة." : result.message));
      } else {
        if (response.status === 409 && await recoverSavedClosure()) return;
        const errData = await response.json();
        setError(errData.error || "فشل إغلاق الوردية");
      }
    } catch (e) {
      if (!await recoverSavedClosure()) setError("تعذّر تأكيد إغلاق الوردية. تحقق من الاتصال ثم أعد المحاولة.");
    } finally {
      submitLock.current = false;
      setClosing(false);
      setLoading(false);
    }
  };

  async function recoverSavedClosure() {
    try {
      const response = await fetch(`/api/shifts/${shift.id}/report`, { cache: "no-store" });
      if (!response.ok) return false;
      const { shift: saved } = await response.json();
      if (saved?.status !== "closed" || !saved.zReport) return false;
      setClosedMessage("الوردية مغلقة وتقرير Z محفوظ. يمكنك إعادة طباعته من سجل الورديات.");
      return true;
    } catch { return false; }
  }

  const handlePrintXReport = async () => {
    const electronAPI = (window as any).electronAPI;
    if (!electronAPI) {
      alert("الطباية الحرارية متاحة فقط داخل برنامج كاشي للويندوز");
      return;
    }

    try {
      const bCurrency = escapeHTML(settings?.currency || "ر.س");
      const bName = escapeHTML(settings?.businessNameAr || "Cashi");
      const html = `
        <html>
        <head>
          <meta charset="utf-8">
          <style>
            @import url('https://fonts.googleapis.com/css2?family=Cairo:wght@400;700&display=swap');
            @page {
              margin: 0;
              size: 80mm auto;
            }
            * {
              box-sizing: border-box;
            }
            body {
              margin: 0;
              padding: 0;
              font-family: 'Cairo', 'Tahoma', sans-serif;
              background: white;
              color: black;
              direction: rtl;
              text-align: right;
            }
            .report-container {
              width: 72mm;
              max-width: 72mm;
              margin: 0 auto;
              padding: 6px 4px;
              font-size: 11px;
              line-height: 1.4;
              box-sizing: border-box;
            }
            .text-center {
              text-align: center;
            }
            .report-header {
              border-bottom: 2px solid black;
              padding-bottom: 6px;
              margin-bottom: 8px;
            }
            .report-title {
              font-size: 13px;
              font-weight: bold;
              margin: 2px 0;
            }
            .report-info-block {
              border-bottom: 1px dashed black;
              padding-bottom: 6px;
              margin-bottom: 8px;
              font-size: 10px;
            }
            .report-info-row {
              display: flex;
              justify-content: space-between;
              margin: 2px 0;
            }
          </style>
        </head>
        <body>
          <div class="report-container">
            <div class="report-header text-center">
              <div class="report-title">${bName}</div>
              <h3 style="margin: 4px 0; font-size: 12px; font-weight: bold; background: #eee; padding: 3px 0;">تقرير إغلاق الوردية (Z-Report)</h3>
              <div style="font-size: 9px;">تاريخ الطباعة: ${new Date().toLocaleString('ar-SA')}</div>
            </div>

            <div class="report-info-block">
              <div class="report-info-row"><span>رقم الوردية:</span><span>#${shift.shiftNumber}</span></div>
              <div class="report-info-row"><span>الكاشير المسؤول:</span><span>${escapeHTML(shift.cashierName)}</span></div>
              <div class="report-info-row"><span>تاريخ الافتتاح:</span><span>${new Date(shift.openedAt).toLocaleString('ar-SA')}</span></div>
            </div>

            <div class="report-info-block" style="border-bottom: 1px dashed black;">
              <div class="report-info-row"><span>الرصيد الافتتاحي:</span><span>${shift.openingCash.toFixed(2)} ${bCurrency}</span></div>
              <div class="report-info-row"><span>إجمالي المبيعات:</span><span>${(report?.totalSales || 0).toFixed(2)} ${bCurrency}</span></div>
              <div class="report-info-row"><span>المبيعات النقدية (كاش):</span><span>${(report?.cashSales || 0).toFixed(2)} ${bCurrency}</span></div>
              <div class="report-info-row"><span>مبيعات الشبكة (مدى/فيزا):</span><span>${(report?.cardSales || 0).toFixed(2)} ${bCurrency}</span></div>
              <div class="report-info-row"><span>عدد الفواتير الكلي:</span><span>${report?.orderCount}</span></div>
            </div>

            <div class="report-info-block" style="border-bottom: none; font-weight: bold;">
              <div class="report-info-row"><span>الكاش المتوقع بالدرج:</span><span>${expectedCashValue.toFixed(2)} ${bCurrency}</span></div>
              <div class="report-info-row"><span>الكاش الفعلي بالدرج:</span><span>${actualCashValue.toFixed(2)} ${bCurrency}</span></div>
              <div class="report-info-row" style="color: ${differenceValue < 0 ? 'red' : differenceValue > 0 ? 'blue' : 'green'}; border-top: 1px solid black; padding-top: 3px; margin-top: 3px;">
                <span>العجز / الزيادة:</span>
                <span>${differenceValue.toFixed(2)} ${bCurrency}</span>
              </div>
            </div>

            ${notes ? `
              <div style="font-size: 10px; background: #f9f9f9; padding: 6px; border: 1px solid #ccc; margin-top: 8px;">
                <strong>الملاحظات:</strong>
                <p style="margin: 3px 0 0 0;">${escapeHTML(notes)}</p>
              </div>
            ` : ''}

            <div class="text-center" style="margin-top: 15px; border-top: 1px dashed black; padding-top: 5px; font-size: 9px; color: #666;">
              نظام كاشي لإدارة نقاط البيع Cashi POS
            </div>
          </div>
        </body>
        </html>
      `;

      const result = await printShiftHtml(html);
      alert(result.printed ? "تم إرسال التقرير المؤقت للطابعة." : result.message);
    } catch (e) {
      console.error(e);
      alert("فشل طباعة تقرير الوردية");
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 z-50 flex pos-scroll-dialog justify-center p-4">
      <div className="w-full max-w-2xl bg-brand-card rounded-2xl shadow-md border border-stone-200 overflow-hidden duration-150">
        
        {/* Header */}
        <div className="bg-brand-primary text-white p-5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            {printStatus === "ready" && !closedMessage && <button
              onClick={handlePrintXReport}
              className="p-1.5 bg-white/10 hover:bg-white/20 rounded-lg border border-white/10 text-white transition-all"
              title="طباعة التقرير"
            >
              <Printer className="w-5 h-5" />
            </button>}
            <span className="text-xs bg-white/20 px-2.5 py-1 rounded-full font-bold">
              رقم الوردية: {shift.shiftNumber}
            </span>
          </div>
          <h3 className="text-xl font-bold">إغلاق الوردية وتسليم الصندوق (Z Report)</h3>
          <button
            onClick={closedMessage ? onShiftClosed : onCancel} disabled={closing}
            className="p-1.5 hover:bg-white/10 rounded-lg text-white/80 hover:text-white transition-all"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        {closedMessage ? <div className="p-6 space-y-3">
          <p role="status">{closedMessage}</p>
          <button type="button" disabled={closing} onClick={onShiftClosed} className="rounded-lg px-4 py-2 bg-brand-primary text-white disabled:opacity-50">تم</button>
        </div> : <>
        {error && (
          <div className="m-4 p-3 bg-red-50 border-r-4 border-red-500 rounded-lg text-red-800 text-sm text-right font-medium">
            {error}
          </div>
        )}

        {!report && !error ? (
          <div className="p-12 text-center space-y-3">
            <div className="w-12 h-12 border-4 border-green-700 border-t-transparent rounded-full animate-spin mx-auto"></div>
            <p className="text-sm text-stone-500 font-medium">جاري حساب إجماليات الصندوق ومبيعات الوردية...</p>
          </div>
        ) : (
          <form onSubmit={handleCloseShiftSubmit} className="p-6 space-y-6">
            
            {/* Quick Shift Summary Cards */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-right">
              <div className="bg-stone-50 border border-stone-200 rounded-xl p-4 shadow-sm">
                <p className="text-xs text-stone-500 font-medium mb-1">إجمالي المبيعات</p>
                <p className="text-lg font-bold text-brand-ink font-mono">{(report?.totalSales || 0).toFixed(2)} <span className="text-xs">ر.س</span></p>
              </div>
              <div className="bg-stone-50 border border-stone-200 rounded-xl p-4 shadow-sm">
                <p className="text-xs text-stone-500 font-medium mb-1">المبيعات النقدية (كاش)</p>
                <p className="text-lg font-bold text-brand-text font-mono">{(report?.cashSales || 0).toFixed(2)} <span className="text-xs">ر.س</span></p>
              </div>
              <div className="bg-stone-50 border border-stone-200 rounded-xl p-4 shadow-sm">
                <p className="text-xs text-stone-500 font-medium mb-1">مبيعات الشبكة (مدى/بطاقة)</p>
                <p className="text-lg font-bold text-brand-text font-mono">{(report?.cardSales || 0).toFixed(2)} <span className="text-xs">ر.س</span></p>
              </div>
              <div className="bg-stone-50 border border-stone-200 rounded-xl p-4 shadow-sm">
                <p className="text-xs text-stone-500 font-medium mb-1">عدد الفواتير المنفذة</p>
                <p className="text-lg font-bold text-brand-text font-mono">{report?.orderCount} <span className="text-xs">فاتورة</span></p>
              </div>
            </div>

            {/* Calculations Zone */}
            <div className="bg-brand-surface border border-green-200 rounded-xl p-5 space-y-4">
              <h4 className="text-sm font-bold text-green-950 text-right border-b border-green-300 pb-2 flex items-center justify-between">
                <span className="text-xs text-green-800 font-normal">معادلة الدرج: الكاش الافتتاحي ({shift.openingCash.toFixed(2)} ر.س) + الكاش المحصل</span>
                <span>مطابقة مبالغ صندوق الكاشير</span>
              </h4>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
                {/* Expected Cash */}
                <div className="text-right">
                  <label className="block text-xs font-bold text-stone-600 mb-1">المبلغ المتوقع في الدرج</label>
                  <p className="text-2xl font-bold font-mono text-brand-text bg-brand-card border border-stone-300 px-4 py-2.5 rounded-xl">
                    {expectedCashValue.toFixed(2)} <span className="text-xs">ر.س</span>
                  </p>
                </div>

                {/* Actual Cash Input */}
                <div className="text-right">
                  <label className="block text-xs font-bold text-green-900 mb-1 flex items-center justify-between">
                    <span className="text-red-500 text-[10px]">* مطلوب عد الصندوق</span>
                    <span>المبلغ الفعلي في الدرج</span>
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={actualCash}
                    onChange={(e) => setActualCash(e.target.value)}
                    placeholder="قم بعد الصندوق وأدخل القيمة هنا..."
                    className="w-full border border-green-300 bg-brand-card px-4 py-2 text-xl font-mono font-bold text-brand-text rounded-xl focus:outline-none focus:ring-2 focus:ring-brand-primary text-left"
                  />
                </div>

                {/* Cash Discrepancy */}
                <div className="text-right">
                  <label className="block text-xs font-bold text-stone-600 mb-1">العجز أو الزيادة في الدرج</label>
                  <div
                    className={`text-2xl font-bold font-mono px-4 py-2.5 rounded-xl border flex items-center justify-between ${
                      differenceValue < 0
                        ? "bg-red-50 text-red-600 border-red-200"
                        : differenceValue > 0
                        ? "bg-blue-50 text-blue-600 border-blue-200"
                        : "bg-green-50 text-green-600 border-green-200"
                    }`}
                  >
                    <span className="text-xs font-sans">
                      {differenceValue < 0 ? "عجز ⚠️" : differenceValue > 0 ? "زيادة 💵" : "مطابق ✅"}
                    </span>
                    <span>
                      {differenceValue.toFixed(2)} <span className="text-xs">ر.س</span>
                    </span>
                  </div>
                </div>
              </div>

              {differenceValue < 0 && (
                <p className="text-xs text-red-700 font-bold text-right flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>تنبيه: يوجد نقص مالي في الصندوق بقيمة {Math.abs(differenceValue).toFixed(2)} ر.س. يرجى تبرير هذا العجز في حقل الملاحظات.</span>
                </p>
              )}
            </div>

            <details className="rounded-xl border border-stone-200 p-3 text-sm">
              <summary className="cursor-pointer font-bold">حركات الدرج النقدية</summary>
              <div className="grid grid-cols-2 gap-2 mt-2">
                <select aria-label="نوع الحركة" value={movementType} onChange={event => setMovementType(event.target.value as "deposit" | "withdrawal")}>
                  <option value="deposit">إيداع</option><option value="withdrawal">سحب</option>
                </select>
                <input aria-label="المبلغ" type="number" min="0.01" step="0.01" value={movementAmount} onChange={event => setMovementAmount(event.target.value)} />
                <input aria-label="سبب الحركة" placeholder="سبب الحركة" value={movementReason} onChange={event => setMovementReason(event.target.value)} />
                <button type="button" disabled={loading || !movementReason.trim() || Number(movementAmount) <= 0} onClick={async () => {
                  setLoading(true);
                  setError("");
                  try {
                    const response = await fetch(`/api/shifts/${shift.id}/cash-movements`, { method: "POST", headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ id: movementId, type: movementType, amount: movementAmount, reason: movementReason }) });
                    if (!response.ok) throw new Error("تعذر تسجيل الحركة");
                    setMovementId(transactionId());
                    setMovementAmount("");
                    setMovementReason("");
                    const updated = await fetch(`/api/shifts/${shift.id}/report`, { cache: "no-store" });
                    if (updated.ok) setReport(await updated.json());
                  } catch (error) { setError((error as Error).message); }
                  finally { setLoading(false); }
                }} className="bg-brand-primary text-white rounded-lg py-1 disabled:opacity-50">حفظ الحركة</button>
              </div>
            </details>
            {!!report?.heldOrderCount && <div className="text-sm text-amber-800">
              <p>طلبات معلقة في هذه الوردية ({report.heldOrderCount}).</p>
              <label><input type="checkbox" checked={carryOverHeld} onChange={event => setCarryOverHeld(event.target.checked)} /> ترحيل الطلبات بموافقة المدير</label>
            </div>}
            {/* Notes and feedback */}
            <div className="text-right">
              <label className="block text-sm font-bold text-brand-ink mb-1">تبريرات وملاحظات تسليم الوردية</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="أدخل أي ملاحظات حول العجز، الزيادة، أو تحديات العمل بالوردية..."
                className="w-full border border-stone-200 rounded-xl bg-stone-50 focus:bg-brand-card focus:outline-none focus:ring-2 focus:ring-brand-primary text-sm text-right p-3"
              />
            </div>

            {printStatus === "ready" ? <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={printOnClose} onChange={event => setPrintOnClose(event.target.checked)} />
              طباعة تقرير Z بعد حفظ إغلاق الوردية
            </label> : <p className="text-xs text-stone-600">{reportPrintMessages[printStatus]}</p>}
            {/* Action buttons */}
            <div className="flex gap-3 justify-end border-t border-stone-100 pt-4">
              <button
                type="button"
                onClick={onCancel} disabled={closing}
                className="px-5 py-3 border border-stone-200 text-stone-600 hover:bg-stone-50 rounded-xl font-bold text-sm transition-all"
              >
                تراجع وإلغاء
              </button>
              <button
                type="submit"
                disabled={loading}
                className="px-8 py-3 bg-red-600 hover:bg-red-700 text-white rounded-xl font-bold text-sm shadow-md flex items-center gap-2 transition-all"
              >
                <Save className="w-4 h-4" />
                <span>{loading ? "جاري قفل الصندوق..." : "قفل الوردية نهائياً (Z-Report)"}</span>
              </button>
            </div>
          </form>
        )}
        </>}
      </div>
    </div>
  );
}
