import { escapeHTML } from "../escapeHTML";

export function finalizedZReportHtml(shift: any): string {
  if (!shift.zReport || !shift.reconciliation || shift.status !== "closed") throw new Error("لا يوجد تقرير نهائي محفوظ لهذه الوردية");
  const eodData = shift.zReport;
  const report = shift.reconciliation;
  const { expectedCash: expectedCashValue, actualCash: actualCashValue, cashDifference: differenceValue } = report;
  const notes = shift.closingNotes;
  const { businessName, currency, timeZone } = eodData.presentation ?? {};
  const bName = escapeHTML(businessName || "Cashi");
  const bCurrency = escapeHTML(currency || "ر.س");
  const formatDate = (value: string) => new Date(value).toLocaleString("ar-SA", { timeZone: timeZone || "Asia/Riyadh" });
  const fmt = (n: number) => (Number(n) || 0).toFixed(2);

  let categoriesHtml = "";
  if (eodData && eodData.categories && eodData.categories.length > 0) {
    categoriesHtml = `
      <div style="margin-top: 10px; border-top: 2px solid black; padding-top: 6px;">
        <div style="font-size: 11px; font-weight: bold; text-align: center; margin-bottom: 6px; background: #eee; padding: 3px 0;">
          تفاصيل مبيعات الأقسام والأصناف
        </div>
        ${eodData.categories.map((c: any) => `
          <div style="margin-bottom: 8px;">
            <div style="font-weight: bold; font-size: 11px; border-bottom: 1px solid #333; padding-bottom: 2px; margin-bottom: 3px;">
              📁 ${escapeHTML(c.name)} (${c.qty} قطعة - ${fmt(c.sales)} ${bCurrency})
            </div>
            <table style="width: 100%; border-collapse: collapse; font-size: 10px;" dir="rtl">
              <thead>
                <tr style="border-bottom: 1px dashed #666; color: #555;">
                  <th style="text-align: right; padding: 2px 0;">الصنف</th>
                  <th style="text-align: center; width: 30px;">الكمية</th>
                  <th style="text-align: left; width: 55px;">الإجمالي</th>
                </tr>
              </thead>
              <tbody>
                ${(c.items || []).map((i: any) => `
                  <tr style="border-bottom: 1px dotted #ccc;">
                    <td style="text-align: right; padding: 2px 0;">${escapeHTML(i.name)}</td>
                    <td style="text-align: center;">${i.qty}</td>
                    <td style="text-align: left; font-family: monospace;">${fmt(i.sales)}</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        `).join("")}
      </div>
    `;
  }

  return `
    <!DOCTYPE html>
    <html dir="rtl" lang="ar">
    <head>
      <meta charset="utf-8">
      <style>
        @import url('https://fonts.googleapis.com/css2?family=Cairo:wght@400;700&display=swap');
        @page { margin: 0; size: 80mm auto; }
        * { box-sizing: border-box; }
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
        }
        .text-center { text-align: center; }
        .report-header {
          border-bottom: 2px solid black;
          padding-bottom: 6px;
          margin-bottom: 8px;
        }
        .report-title {
          font-size: 14px;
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
          <h3 style="margin: 4px 0; font-size: 12px; font-weight: bold; background: #eee; padding: 3px 0;">تقرير إغلاق الوردية واليومية الشامل (Z-Report)</h3>
          <div style="font-size: 9px;">تاريخ التقرير: ${formatDate(eodData.generatedAt)}</div>
        </div>

        <div class="report-info-block">
          <div class="report-info-row"><span>رقم الوردية:</span><span>#${shift.shiftNumber}</span></div>
          <div class="report-info-row"><span>الكاشير المسؤول:</span><span>${escapeHTML(shift.cashierName)}</span></div>
          <div class="report-info-row"><span>وقت الافتتاح:</span><span>${formatDate(shift.openedAt)}</span></div>
          <div class="report-info-row"><span>وقت الإغلاق:</span><span>${formatDate(shift.closedAt)}</span></div>
        </div>

        <div class="report-info-block" style="border-bottom: 1px dashed black;">
          <div class="report-info-row"><span>الرصيد الافتتاحي:</span><span>${shift.openingCash.toFixed(2)} ${bCurrency}</span></div>
          <div class="report-info-row" style="font-weight: bold;"><span>إجمالي المبيعات:</span><span>${(report.totalSales || 0).toFixed(2)} ${bCurrency}</span></div>
          <div class="report-info-row"><span>المبيعات النقدية (كاش):</span><span>${(report.cashSales || 0).toFixed(2)} ${bCurrency}</span></div>
          <div class="report-info-row"><span>مبيعات الشبكة (مدى/فيزا):</span><span>${(report.cardSales || 0).toFixed(2)} ${bCurrency}</span></div>
          <div class="report-info-row"><span>عدد الفواتير الكلي:</span><span>${report.orderCount} فاتورة</span></div>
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

        ${categoriesHtml}

        <div class="text-center" style="margin-top: 15px; border-top: 1px dashed black; padding-top: 5px; font-size: 9px; color: #666;">
          نظام كاشي لإدارة نقاط البيع Cashi POS — تقرير مُقفل نهائياً
        </div>
      </div>
    </body>
    </html>
  `;
}
