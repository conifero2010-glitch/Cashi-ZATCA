import QRCode from "qrcode";
import { escapeHTML } from "../src/escapeHTML";
import { cashierOrderLabel } from "../src/cashierChannels";
import { printableRestaurantLogo } from "./restaurantLogo";

function generateZatcaString(sellerName: string, vatNumber: string, dateStr: string, total: number, vatAmount: number): string {
  const getTlv = (tag: number, val: string) => {
    const encoder = new TextEncoder();
    const valBuf = encoder.encode(val);
    const tagBuf = new Uint8Array([tag]);
    const lenBuf = new Uint8Array([valBuf.length]);
    const combined = new Uint8Array(tagBuf.length + lenBuf.length + valBuf.length);
    combined.set(tagBuf);
    combined.set(lenBuf, tagBuf.length);
    combined.set(valBuf, tagBuf.length + lenBuf.length);
    return combined;
  };

  const tlv1 = getTlv(1, sellerName);
  const tlv2 = getTlv(2, vatNumber);
  const tlv3 = getTlv(3, dateStr);
  const tlv4 = getTlv(4, total.toFixed(2));
  const tlv5 = getTlv(5, vatAmount.toFixed(2));

  const totalLength = tlv1.length + tlv2.length + tlv3.length + tlv4.length + tlv5.length;
  const finalBuf = new Uint8Array(totalLength);
  let offset = 0;
  [tlv1, tlv2, tlv3, tlv4, tlv5].forEach(buf => {
    finalBuf.set(buf, offset);
    offset += buf.length;
  });

  let binary = '';
  const len = finalBuf.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(finalBuf[i]);
  }
  return btoa(binary);
}


const paymentNames: Record<string, string> = { cash: "نقداً", card: "شبكة", credit: "آجل", delivery: "تطبيق توصيل" };
export async function customerReceipt(committed: any, settings: any, table?: string) {
  const ordNum = committed.orderNumber;
  const testing = typeof committed._testingSession === "string";
  const cashierName = escapeHTML(committed.cashierName ?? "");
  const discount = committed.discountAmount ?? 0;
  const cash = committed.payments.find((payment: any) => payment.method === "cash");
  const method = cash ? "cash" : "";
  const tenderedValue = cash?.tendered ?? 0;
  const changeDue = cash?.changeDue ?? 0;
  const logo = printableRestaurantLogo(settings?.logoBase64, settings?.printLogo);
  const orderLabel = cashierOrderLabel(committed.orderType, committed.channelId, committed.channelNameSnapshot);
  const printedOrderLabel = table && committed.orderType === "dine_in" ? orderLabel + " (طاولة " + table + ")" : orderLabel;
  const bName = escapeHTML(settings?.businessNameAr || "");
    const bNameEn = escapeHTML(settings?.businessNameEn || "");
    const bBranch = escapeHTML(settings?.branchName || "");
    const bTax = escapeHTML(settings?.taxNumber || "");
    const bCR = escapeHTML((settings as any)?.commercialReg || "");
    const bAddress = escapeHTML(settings?.address || "");
    const bPhone = escapeHTML(settings?.phone || "");
    const bFooter = escapeHTML(settings?.receiptFooter || "");
    const bCurrency = escapeHTML(settings?.currency || "");

      const { total, taxAmount: tax, items: orderItems, payments: paymentsArray } = committed;
      const invoiceDate = committed.createdAt;
      const now = new Date(invoiceDate);
      let qrCodeDataUrl = "";
      if (bTax && !testing) {
        try {
          qrCodeDataUrl = await QRCode.toDataURL(generateZatcaString(settings?.businessNameAr || "Cashi", settings.taxNumber, invoiceDate, total, tax), { margin: 1, width: 200, errorCorrectionLevel: "H" });
        } catch (error) { console.error("Receipt QR generation failed", error); }
      }
      return `
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          @page {
            margin: 0;
          }
          * {
            box-sizing: border-box;
          }
          body {
            margin: 0;
            padding: 0;
            font-family: 'Tahoma', 'Arial', 'Segoe UI', sans-serif;
            background: white;
            color: black;
            direction: rtl;
            text-align: right;
            -webkit-print-color-adjust: exact;
          }
          .receipt-container {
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
          .receipt-header {
            border-bottom: 1px dashed black;
            padding-bottom: 8px;
            margin-bottom: 8px;
          }
          .receipt-logo {
            width: 70px;
            height: 70px;
            object-fit: contain;
            margin: 0 auto 6px;
            display: block;
          }
          .receipt-title {
            font-size: 13px;
            font-weight: bold;
            margin: 2px 0;
          }
          .receipt-subtitle {
            font-size: 10px;
            margin: 1px 0;
            color: #444;
          }
          .receipt-info-block {
            border-bottom: 1px dashed black;
            padding-bottom: 6px;
            margin-bottom: 8px;
            font-size: 10px;
          }
          .receipt-info-row {
            display: flex;
            justify-content: space-between;
            margin: 1px 0;
          }
          .receipt-table {
            width: 100%;
            border-collapse: collapse;
            margin: 8px 0;
          }
          .receipt-table th {
            border-bottom: 1px solid black;
            font-weight: bold;
            padding: 4px 0;
            font-size: 10px;
          }
          .receipt-table td {
            padding: 5px 0;
            font-size: 11px;
            vertical-align: middle;
          }
          .receipt-totals {
            border-top: 1px dashed black;
            padding-top: 6px;
            margin-top: 6px;
          }
          .receipt-total-row {
            display: flex;
            justify-content: space-between;
            margin: 2px 0;
          }
          .receipt-grand-total {
            font-size: 13px;
            font-weight: bold;
            border-top: 1px solid black;
            border-bottom: 1px solid black;
            padding: 5px 0;
            margin-top: 4px;
          }
          .qr-container {
            display: flex;
            justify-content: center;
            align-items: center;
            margin: 10px 0;
          }
          .qr-code {
            width: 125px;
            height: 125px;
            display: block;
            margin: 0 auto;
          }
          .receipt-footer {
            text-align: center;
            font-size: 9px;
            border-top: 1px dashed black;
            padding-top: 8px;
            margin-top: 8px;
          }
        </style>
      </head>
      <body>
        <div class="receipt-container">
          <div class="receipt-header text-center">
            ${logo ? `<img src="${logo}" class="receipt-logo" style="filter:grayscale(1) contrast(1.45)" />` : ''}
            <div class="receipt-title">${bName}</div>
            <div class="receipt-subtitle">${bNameEn}</div>
            <div style="font-size: 12px; font-weight: bold; margin-top: 6px; border: 1.5px solid black; padding: 3px 6px; display: inline-block; border-radius: 4px;">${testing ? "إيصال اختبار — غير صالح كفاتورة ضريبية" : "فاتورة ضريبية مبسطة"}</div>
            ${bBranch ? `<div class="receipt-subtitle" style="margin-top: 4px;">فرع: ${bBranch}</div>` : ''}
            ${bAddress ? `<div class="receipt-subtitle">${bAddress}</div>` : ''}
            ${bPhone ? `<div class="receipt-subtitle">هاتف: ${bPhone}</div>` : ''}
            ${bTax && !testing ? `<div class="receipt-subtitle">الرقم الضريبي: ${bTax}</div>` : ''}
            ${bCR ? `<div class="receipt-subtitle">رقم السجل التجاري: ${bCR}</div>` : ''}
          </div>

          <div class="receipt-info-block">
            <div class="receipt-info-row"><span>${testing ? "رقم إيصال الاختبار:" : "رقم الفاتورة:"}</span><span>#${testing ? "TEST" : "FT"}-${ordNum}</span></div>
            <div class="receipt-info-row"><span>التاريخ والوقت:</span><span>${now.toLocaleString('ar-SA')}</span></div>
            <div class="receipt-info-row"><span>الكاشير:</span><span>${cashierName}</span></div>
            <div class="receipt-info-row"><span>نوع الطلب:</span><span>${escapeHTML(printedOrderLabel)}</span></div>
          </div>

          <table class="receipt-table">
            <thead>
              <tr>
                <th style="text-align: right; width: 50%;">الصنف</th>
                <th style="text-align: center; width: 20%;">الكمية</th>
                <th style="text-align: left; width: 30%;">المجموع</th>
              </tr>
            </thead>
            <tbody>
              ${orderItems.map(item => {
                const unitPrice = item.unitPrice || (item.lineTotal / item.quantity);
                return `
                  <tr>
                    <td style="text-align: right; padding-bottom: 4px;">
                      <div style="font-weight: bold;">${escapeHTML(item.productNameSnapshot)}</div>
                      <div style="font-size: 10px; color: #333; margin-top: 1.5px;">${item.quantity} * ${unitPrice.toFixed(2)} = ${item.lineTotal.toFixed(2)} ${bCurrency}</div>
                    </td>
                    <td style="text-align: center;">${item.quantity}</td>
                    <td style="text-align: left; font-weight: bold; vertical-align: bottom;">${item.lineTotal.toFixed(2)} ${bCurrency}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>

          <div class="receipt-totals">
            <div class="receipt-total-row"><span>الإجمالي الفرعي (خاضع للضريبة):</span><span>${(total - tax).toFixed(2)} ${bCurrency}</span></div>
            ${discount > 0 ? `<div class="receipt-total-row" style="color: red;"><span>الخصم:</span><span>-${discount.toFixed(2)} ${bCurrency}</span></div>` : ''}
            ${tax > 0 ? `<div class="receipt-total-row"><span>ضريبة القيمة المضافة ${committed.vatRate ?? settings?.vatRate ?? 15}%:</span><span>${tax.toFixed(2)} ${bCurrency}</span></div>` : ''}
            <div class="receipt-total-row receipt-grand-total"><span>الإجمالي الكلي (شامل الضريبة):</span><span>${total.toFixed(2)} ${bCurrency}</span></div>
          </div>

          <div class="receipt-totals" style="border-top: none; margin-top: 4px;">
            <div class="receipt-total-row" style="font-weight: bold;"><span>طريقة الدفع:</span><span></span></div>
            ${paymentsArray.map(p => `
              <div class="receipt-total-row">
                <span>${paymentNames[p.method] ?? 'دفع'}:</span>
                <span>${p.amount.toFixed(2)} ${bCurrency}</span>
              </div>
            `).join('')}
            ${method === 'cash' ? `
              <div class="receipt-total-row"><span>المبلغ المدفوع:</span><span>${tenderedValue.toFixed(2)} ${bCurrency}</span></div>
              <div class="receipt-total-row" style="font-weight: bold; color: green;"><span>المتبقي للعميل:</span><span>${changeDue.toFixed(2)} ${bCurrency}</span></div>
            ` : ''}
          </div>

          ${qrCodeDataUrl ? `
            <div class="qr-container">
              <img src="${qrCodeDataUrl}" class="qr-code" />
            </div>
          ` : ''}

          <div class="receipt-footer">
            <p>${bFooter}</p>
            ${testing ? "" : '<p style="margin-top: 4px; font-weight: bold;">فاتورة مبسطة خاضعة للمواصفات الضريبية</p>'}
            <p>نظام كاشي لإدارة نقاط البيع Cashi POS</p>
          </div>
        </div>
      </body>
      </html>
    `;

}

export function kitchenTicket(order: any, table?: string) {
  const label = cashierOrderLabel(order.orderType, order.channelId, order.channelNameSnapshot);
  const lineDetails = (item: any) => [
    item.variantSnapshot?.nameAr ?? item.variantSnapshot?.nameEn,
    ...(item.modifierSnapshots ?? []).map((modifier: any) => modifier.nameAr ?? modifier.nameEn),
    item.notes,
  ].filter(Boolean).map(value => `<div class="detail">${escapeHTML(value)}</div>`).join("");
  const showTable = order.orderType === "dine_in" && table;
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>تذكرة المطبخ</title>
    <style>body{font:14px Tahoma,Arial,"Segoe UI",sans-serif;margin:0;color:#000;background:#fff}
    .kitchen-ticket{box-sizing:border-box;width:100%;max-width:72mm;margin:0 auto;padding:2mm;overflow-wrap:anywhere}
    h2,p{margin:4px 0}
    header{text-align:center;border-bottom:2px solid;padding-bottom:6px}
    .line{border-bottom:1px dashed;padding:7px 0;break-inside:avoid}.detail{font-size:12px;margin:2px 10px}</style></head>
    <body><main class="kitchen-ticket"><header>${order._testingSession ? "<p><strong>اختبار — لا تُحضّر الطلب</strong></p>" : ""}<h2>تذكرة المطبخ #${escapeHTML(String(order.orderNumber))}</h2>
    <p>${escapeHTML(label)}</p><p>${escapeHTML(new Date(order.createdAt).toLocaleString("ar-SA"))}</p>
    ${showTable ? `<p>الطاولة: ${escapeHTML(table)}</p>` : ""}</header>
    ${order.items.map((item: any) => `<div class="line"><strong>${escapeHTML(String(item.quantity))} ×
      ${escapeHTML(item.productNameSnapshot ?? "")}</strong>${lineDetails(item)}</div>`).join("")}
    ${order.notes ? `<p>ملاحظات الطلب: ${escapeHTML(order.notes)}</p>` : ""}</main></body></html>`;
}
