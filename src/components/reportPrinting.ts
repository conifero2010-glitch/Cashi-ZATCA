export const reportPrintMessages = {
  isolated: "الطباعة الفعلية غير متاحة في العرض التجريبي أو الاختبار المعزول.",
  inactive: "يلزم تفعيل الجهاز للطباعة.",
  unconfigured: "يمكن حفظ تقرير الوردية دون طباعة. حدد طابعة من الإعدادات لإعادة طباعة التقرير.",
  unavailable: "الطابعة المحددة غير متاحة. يمكنك إعادة طباعة التقرير بعد توصيلها.",
};

export async function printShiftHtml(html: string) {
  const api = window.electronAPI;
  const status = await api?.getReportPrintStatus?.().catch(() => "unavailable" as const) ?? "unavailable";
  if (status !== "ready") return { printed: false, attempted: false, message: reportPrintMessages[status] };
  try {
    if ((await api.printReceipt({ html })).success) return { printed: true, attempted: true, message: "" };
  } catch { /* Preserve closure even if the Electron print path rejects. */ }
  return { printed: false, attempted: true, message: "لم تُطبع النسخة. تحقق من الطابعة وأعد الطباعة من سجل الورديات." };
}
