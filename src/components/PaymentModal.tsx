import { cashierMode, cashierOrderLabel } from "../cashierChannels";
import { acknowledgeOrder, savePendingOrder } from "../pendingOrders";
import React, { useState, useEffect, useRef } from "react";
import { X, Coins, CreditCard, Receipt, Check, AlertCircle, Sparkles, Printer, Info, UserCheck, Search } from "lucide-react";
import { Order, OrderItem, Payment, OrderType, Customer, Product } from "../types";
import { customerReceipt } from "../../utils/saleDocuments";

interface PaymentModalProps {
  total: number;
  subtotal: number;
  tax: number;
  discount: number;
  discountReason?: string;
  items: import("../types").CartLine[];
  orderType: OrderType;
  tableId?: string | null;
  waiterId?: string | null;
  customerId?: string | null;
  shiftId: string;
  cashierId: string;
  cashierName: string;
  onPaymentSuccess: () => void;
  onCancel: () => void;
  isOnline: boolean;
  canCommit: () => boolean;
  notes?: string;
  defaultPrint?: boolean;
  transactionId: string;
  channelId: string;
  channelName?: string;
  heldOrderId?: string | null;
}

export default function PaymentModal({
  total,
  subtotal,
  tax,
  discount,
  discountReason,
  items,
  orderType,
  tableId,
  waiterId,
  customerId,
  shiftId,
  cashierId,
  cashierName,
  onPaymentSuccess,
  onCancel,
  isOnline,
  canCommit,
  notes,
  defaultPrint = true,
  transactionId: clientUuid,
  channelId,
  channelName,
  heldOrderId,
}: PaymentModalProps) {
  const [hasPrintJobs, setHasPrintJobs] = useState(false);
  const [receiptQueued, setReceiptQueued] = useState(false);
  const [requestingReceipt, setRequestingReceipt] = useState(false);
  const isDeliveryApp = cashierMode(orderType, channelId) === "apps";
  const orderLabel = cashierOrderLabel(orderType, channelId, channelName);
  const submitting = useRef(false);
  const [method, setMethod] = useState<"cash" | "card" | "split" | "credit" | "delivery">("cash");
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>("cust-1");
  const [selectedCustomerName, setSelectedCustomerName] = useState<string>("عميل نقدي افتراضي");
  const [customerSearchQuery, setCustomerSearchQuery] = useState<string>("");
  const [customerSearchResults, setCustomerSearchResults] = useState<any[]>([]);
  const [showCustomerDropdown, setShowCustomerDropdown] = useState<boolean>(false);
  const [tendered, setTendered] = useState<string>(String(total));
  const [cashAmount, setCashAmount] = useState<string>(String(total));
  const [cardAmount, setCardAmount] = useState<string>("0");
  const [error, setError] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [success, setSuccess] = useState<boolean>(false);
  const [receiptHTML, setReceiptHTML] = useState<string>("");
  const [settings, setSettings] = useState<any>(null);

  // جلب إعدادات المنشأة لاستخدامها في الإيصال
  useEffect(() => {
    const fetchSettings = async () => {
      try {
        const res = await fetch("/api/settings");
        if (res.ok) {
          const data = await res.json();
          setSettings(data);
        }
      } catch (e) {
        // استخدام الإعدادات المحلية كـ fallback
        const local = localStorage.getItem("pos_settings");
        if (local) setSettings(JSON.parse(local));
      }
    };
    fetchSettings();
  }, []);

  useEffect(() => {
    if (customerId) {
      setSelectedCustomerId(customerId);
      fetch(`/api/customers/${customerId}`)
        .then(r => r.json())
        .then(data => {
          if (data && data.customer) {
            setSelectedCustomerName(data.customer.name);
          }
        })
        .catch(err => console.error(err));
    }
  }, [customerId]);

  useEffect(() => {
    if (customerSearchQuery.trim()) {
      fetch(`/api/customers?search=${encodeURIComponent(customerSearchQuery)}`)
        .then(r => r.json())
        .then(data => {
          setCustomerSearchResults(data || []);
          setShowCustomerDropdown(true);
        })
        .catch(err => console.error(err));
    } else {
      setCustomerSearchResults([]);
      setShowCustomerDropdown(false);
    }
  }, [customerSearchQuery]);

  useEffect(() => {
    if (method === "cash") {
      setTendered(String(total));
    } else if (method === "card") {
      setTendered(String(total));
    } else if (method === "credit") {
      setTendered("0");
    } else {
      // Split default: 50/50
      const half = (total / 2).toFixed(2);
      setCashAmount(half);
      setCardAmount(half);
      setTendered(String(total));
    }
  }, [method, total]);

  const tenderedValue = Number(tendered) || 0;
  const cashAmountValue = Number(cashAmount) || 0;
  const cardAmountValue = Number(cardAmount) || 0;
  const changeDue = method === "cash" ? Math.max(0, tenderedValue - total) : 0;

  const handleQuickCash = (amount: number) => {
    setTendered(String(amount));
  };

  const handleConfirmPayment = async (shouldPrint: boolean = true) => {
    if (submitting.current || success) return;
    if (method === "cash" && tenderedValue < total) {
      setError("المبلغ المستلم أقل من إجمالي الفاتورة!");
      return;
    }
    if (method === "split" && (cashAmountValue + cardAmountValue) < total) {
      setError("إجمالي المبالغ المقسمة أقل من الفاتورة!");
      return;
    }
    if (method === "credit" && selectedCustomerId === "cust-1") {
      setError("الرجاء اختيار عميل حقيقي لتسجيل البيع الآجل!");
      return;
    }

    submitting.current = true;
    setLoading(true);
    setError("");

    // Build the order document
    const orderItems: OrderItem[] = items.map((item, index) => ({
      id: `oi-${Date.now()}-${index}`,
      productId: item.product.id,
      approvalId: item.approvalId,
      variantId: item.variantId,
      modifierIds: item.modifierIds,
      productNameSnapshot: item.product.nameAr,
      unitPrice: item.product.price,
      quantity: item.quantity,
      lineTotal: item.product.price * item.quantity,
      notes: item.notes,
      status: "pending",
    }));

    const paymentsArray: Payment[] = [];
    if (method === "cash") {
      paymentsArray.push({
        id: `pay-${Date.now()}-1`,
        orderId: clientUuid,
        method: "cash",
        amount: total,
        tendered: tenderedValue,
        changeDue: changeDue,
        createdAt: new Date().toISOString(),
      });
    } else if (method === "card" || method === "delivery") {
      paymentsArray.push({
        id: `pay-${Date.now()}-1`,
        orderId: clientUuid,
        method,
        amount: total,
        tendered: total,
        changeDue: 0,
        createdAt: new Date().toISOString(),
      });
    } else if (method === "credit") {
      paymentsArray.push({
        id: `pay-${Date.now()}-1`,
        orderId: clientUuid,
        method: "credit",
        amount: total,
        tendered: 0,
        changeDue: 0,
        createdAt: new Date().toISOString(),
      });
    } else {
      paymentsArray.push(
        {
          id: `pay-${Date.now()}-1`,
          orderId: clientUuid,
          method: "cash",
          amount: cashAmountValue,
          tendered: cashAmountValue,
          changeDue: 0,
          createdAt: new Date().toISOString(),
        },
        {
          id: `pay-${Date.now()}-2`,
          orderId: clientUuid,
          method: "card",
          amount: cardAmountValue,
          tendered: cardAmountValue,
          changeDue: 0,
          createdAt: new Date().toISOString(),
        }
      );
    }

    const orderDoc: Partial<Order> = {
      id: clientUuid,
      shiftId,
      cashierId,
      waiterId,
      tableId,
      customerId: selectedCustomerId,
      orderType,
      status: "completed",
      subtotal,
      discountAmount: discount,
      discountReason,
      taxAmount: tax,
      total,
      notes: notes || "",
      createdAt: new Date().toISOString(),
      items: orderItems,
      payments: total === 0 ? [paymentsArray[0]] : paymentsArray.filter(payment => payment.amount > 0),
      channelId,
      heldOrderId,
      receiptPrintRequested: shouldPrint
    };

    try {
      if (!canCommit()) {
        setError("انتهت الفترة التجريبية. فعّل كاشي مدى الحياة لاعتماد فاتورة جديدة.");
        return;
      }
      // 2. Submit order to DB
      const res = await fetch("/api/orders/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(savePendingOrder(orderDoc)),
      });

      if (!res.ok) {
        const result = await res.json().catch(() => ({}));
        if ([400, 403, 422].includes(res.status) ||
            (res.status === 409 && result.reconciliationId === clientUuid)) acknowledgeOrder(clientUuid);
        setError(result.error || "تعذر اعتماد الفاتورة");
        return;
      }
      const responseData = await res.json();
      const committed = responseData.order;
      if (committed?.id !== clientUuid) throw new Error("Missing committed order");

      setHasPrintJobs(committed.salePrintKinds?.length > 0);
      setReceiptQueued(committed.salePrintKinds?.includes("receipt") === true);
      setSuccess(true);
      try { acknowledgeOrder(clientUuid); }
      catch (error) { console.error("Cannot clear the local sale retry record", error); }
      void customerReceipt(committed, settings, committed.tableId).then(setReceiptHTML)
        .catch(error => console.error("Cannot render the receipt preview", error));
    } catch (error) {
      console.error("Cannot confirm order", error);
      setError("تعذر تأكيد حفظ الفاتورة. تحقق من الاتصال ثم أعد المحاولة بنفس الطلب.");
    } finally {
      submitting.current = false;
      setLoading(false);
    }

  };

  async function requestReceipt() {
    setRequestingReceipt(true);
    try {
      const result = await window.electronAPI.requestSaleReceipt(clientUuid);
      if (!result.success) throw new Error(result.error);
      setReceiptQueued(true);
      setHasPrintJobs(true);
    } catch { setError("تم حفظ الفاتورة. تعذّر تسجيل مهمة طباعة الإيصال."); }
    finally { setRequestingReceipt(false); }
  }

  return (
    <div className="fixed inset-0 bg-black/60 z-50 flex pos-scroll-dialog justify-center p-4">
      <div className="w-full max-w-2xl bg-brand-card rounded-2xl shadow-md border border-stone-200 overflow-hidden duration-150">
        
        {/* Header */}
        <div className="bg-brand-primary text-white p-5 flex items-center justify-between">
          <span className="text-xs bg-white/20 px-2.5 py-1 rounded-full font-bold">
            شاشة تحصيل المبيعات
          </span>
          <h3 className="text-xl font-bold">إكمال عملية الدفع وتسوية الفاتورة</h3>
          <button
            onClick={onCancel}
            disabled={success || loading}
            className="p-1.5 hover:bg-white/10 rounded-lg text-white/80 hover:text-white transition-all disabled:opacity-30"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        {error && (
          <div className="m-4 p-3 bg-red-50 border-r-4 border-red-500 rounded-lg flex items-center gap-2 text-red-800 text-sm">
            <AlertCircle className="w-5 h-5 shrink-0 text-red-600" />
            <span className="font-semibold text-right flex-1">{error}</span>
          </div>
        )}

        {success ? (
          /* Payment success screen, showing simulation of thermal receipt */
          <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
            
            {/* Right side: Congratulations & actions */}
            <div className="flex flex-col items-center justify-center text-center space-y-6 py-12 md:border-l md:border-stone-100 md:pl-6 h-full">
              <div className="w-20 h-20 bg-green-50 border border-green-200 rounded-full flex items-center justify-center shadow-md">
                <Check className="w-12 h-12 text-brand-ink " />
              </div>
              
              <div className="space-y-2">
                <h4 className="text-2xl font-bold text-brand-ink">تم الدفع بنجاح!</h4>
                <p className="text-sm text-stone-500 font-medium">تم حفظ الفاتورة.</p>
                {hasPrintJobs && <p role="status" className="text-sm text-stone-600">تم تسجيل مهام الطباعة. يمكنك بدء الفاتورة التالية.</p>}
                {method === "cash" && changeDue > 0 && (
                  <div className="bg-green-50 border border-green-200 rounded-xl p-3 mt-4 text-center">
                    <p className="text-xs text-green-800 font-bold">المبلغ المتبقي للعميل (الباقي)</p>
                    <p className="text-2xl font-extrabold text-green-950 font-mono mt-1">{changeDue.toFixed(2)} ر.س</p>
                  </div>
                )}
              </div>

              <div className="w-full space-y-2 pt-6">
                {!receiptQueued && window.electronAPI?.requestSaleReceipt && <button type="button" disabled={requestingReceipt}
                  className="w-full py-3 rounded-xl border border-stone-200 text-sm font-bold" onClick={() => void requestReceipt()}>
                  إرسال إيصال العميل للطباعة
                </button>}
                <button
                  onClick={onPaymentSuccess}
                  disabled={loading}
                  className="w-full py-4 bg-brand-primary hover:bg-brand-dark text-white font-bold text-base rounded-xl shadow-md transition-all flex items-center justify-center gap-2"
                >
                  <Sparkles className="w-5 h-5" />
                  <span>بدء فاتورة بيع جديدة</span>
                </button>
              </div>
            </div>

            {/* Left side: Simulated paper thermal receipt */}
            <div className="flex flex-col items-center">
              <span className="text-[10px] text-stone-400 mb-2 font-bold uppercase tracking-widest flex items-center gap-1">
                <Receipt className="w-3.5 h-3.5" />
                معاينة طابعة الفواتير الحرارية (80mm)
              </span>
              
              <div className="bg-stone-50 border border-stone-200 rounded-xl p-4 shadow-inner max-h-[380px] overflow-y-auto w-full flex justify-center">
                <div className="thermal-preview border border-stone-300 p-4 shadow-sm rounded-lg" dangerouslySetInnerHTML={{ __html: receiptHTML }}>
                </div>
              </div>
            </div>

          </div>
        ) : (
          /* Payment forms */
          <div className="p-6 space-y-6">
            
            {/* Amount due highlight */}
            <div className="bg-stone-50 border border-stone-200 rounded-xl p-5 flex items-center justify-between text-right">
              <div>
                <p className="text-xs text-stone-500 font-bold">طريقة الطلب</p>
                <p className="text-sm font-bold text-brand-text mt-1">
                  {orderLabel}
                </p>
              </div>
              <div>
                <p className="text-xs text-stone-500 font-bold text-left">إجمالي الفاتورة المطلوب دفعه</p>
                <p className="text-3xl font-extrabold text-brand-ink font-mono mt-1 text-left">{total.toFixed(2)} <span className="text-xs font-sans">ريال</span></p>
              </div>
            </div>

            {/* Customer Search and Autocomplete */}
            <div className="bg-brand-card border border-stone-200 rounded-xl p-4 space-y-2 text-right relative">
              <label className="block text-xs font-bold text-stone-600">العميل المرتبط بالفاتورة (لنقاط الولاء والآجل)</label>
              <div className="flex gap-2">
                {selectedCustomerId !== "cust-1" ? (
                  <div className="w-full flex items-center justify-between bg-brand-surface border border-green-200 text-brand-ink px-3 py-2 rounded-xl text-xs font-bold">
                    <span>{selectedCustomerName}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCustomerId("cust-1");
                        setSelectedCustomerName("عميل نقدي افتراضي");
                      }}
                      className="text-stone-400 hover:text-stone-600"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <div className="relative w-full">
                    <input
                      type="text"
                      placeholder="ابحث عن عميل باسمه أو رقم هاتفه..."
                      value={customerSearchQuery}
                      onChange={(e) => setCustomerSearchQuery(e.target.value)}
                      className="w-full pl-3 pr-9 py-2 bg-stone-50 border border-stone-200 rounded-xl text-xs text-right focus:outline-none focus:ring-1 focus:ring-brand-primary"
                    />
                    <Search className="w-4 h-4 text-stone-400 absolute top-2.5 right-3" />
                    
                    {showCustomerDropdown && customerSearchResults.length > 0 && (
                      <div className="absolute right-0 left-0 mt-1 bg-brand-card border border-stone-200 rounded-xl shadow-md z-50 max-h-40 overflow-y-auto divide-y divide-stone-100">
                        {customerSearchResults.map(c => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setSelectedCustomerId(c.id);
                              setSelectedCustomerName(c.name);
                              setCustomerSearchQuery("");
                              setShowCustomerDropdown(false);
                            }}
                            className="w-full text-right py-2 px-3 hover:bg-stone-50 text-xs font-bold text-brand-ink flex justify-between items-center"
                          >
                            <span>{c.name}</span>
                            <span className="text-[10px] text-stone-400 font-mono">{c.phone || "بدون هاتف"}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Selector methods */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <button
                type="button"
                onClick={() => setMethod("cash")}
                className={`py-4 px-3 rounded-xl border flex flex-col items-center justify-center gap-2 transition-all font-bold text-sm ${
                  method === "cash"
                    ? "bg-brand-surface border-brand-primary text-brand-ink shadow-sm"
                    : "border-stone-200 hover:bg-stone-50 text-brand-ink"
                }`}
              >
                <Coins className="w-6 h-6" />
                <span>دفع كاش</span>
              </button>
              <button
                type="button"
                onClick={() => setMethod("card")}
                className={`py-4 px-3 rounded-xl border flex flex-col items-center justify-center gap-2 transition-all font-bold text-sm ${
                  method === "card"
                    ? "bg-brand-surface border-brand-primary text-brand-ink shadow-sm"
                    : "border-stone-200 hover:bg-stone-50 text-brand-ink"
                }`}
              >
                <CreditCard className="w-6 h-6" />
                <span>بطاقة / شبكة</span>
              </button>
              <button
                type="button"
                onClick={() => setMethod("split")}
                className={`py-4 px-3 rounded-xl border flex flex-col items-center justify-center gap-2 transition-all font-bold text-sm ${
                  method === "split"
                    ? "bg-brand-surface border-brand-primary text-brand-ink shadow-sm"
                    : "border-stone-200 hover:bg-stone-50 text-brand-ink"
                }`}
              >
                <Receipt className="w-6 h-6" />
                <span>تقسيم (كاش+شبكة)</span>
              </button>
              <button
                type="button"
                onClick={() => setMethod("credit")}
                disabled={selectedCustomerId === "cust-1"}
                className={`py-4 px-3 rounded-xl border flex flex-col items-center justify-center gap-2 transition-all font-bold text-sm ${
                  selectedCustomerId === "cust-1" ? "opacity-40 cursor-not-allowed border-stone-100 text-stone-400" :
                  method === "credit"
                    ? "bg-red-50 border-red-500 text-red-700 shadow-sm"
                    : "border-stone-200 hover:bg-stone-50 text-brand-ink"
                }`}
                title={selectedCustomerId === "cust-1" ? "اختر عميل حقيقي لتفعيل الدفع الآجل" : ""}
              >
                <UserCheck className="w-6 h-6" />
                <span>دفع آجل</span>
              </button>
            </div>

            {/* Dynamic details for selected method */}
            {method === "cash" && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-right">
                <div>
                  <label className="block text-xs font-bold text-stone-600 mb-1">المبلغ المستلم من العميل</label>
                  <input
                    type="number"
                    step="0.01"
                    value={tendered}
                    onChange={(e) => setTendered(e.target.value)}
                    className="w-full border border-stone-200 bg-stone-50 focus:bg-brand-card px-4 py-3 rounded-xl text-xl font-mono font-bold text-brand-text text-left focus:outline-none focus:ring-2 focus:ring-brand-primary"
                  />
                  
                  {/* Quick Cash help desk */}
                  <div className="flex gap-1.5 mt-2 overflow-x-auto pb-1" dir="ltr">
                    {[total, 20, 50, 100, 200, 500].map((amount) => {
                      if (amount < total && amount !== total) return null;
                      return (
                        <button
                          key={amount}
                          type="button"
                          onClick={() => handleQuickCash(amount)}
                          className="px-2.5 py-1 text-xs border border-stone-200 bg-brand-card hover:bg-stone-50 rounded-lg font-mono font-bold text-brand-ink shrink-0"
                        >
                          {amount.toFixed(0)} ر.س
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-stone-600 mb-1">الباقي للعميل (المسترجع)</label>
                  <div className="w-full bg-brand-bg border border-stone-200 px-4 py-3 rounded-xl text-xl font-mono font-bold text-green-700 text-left flex items-center justify-between h-[50px]">
                    <span className="text-xs font-sans text-stone-500">الباقي</span>
                    <span>{changeDue.toFixed(2)} ر.س</span>
                  </div>
                </div>
              </div>
            )}

            {method === "card" && (
              <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 flex gap-3 text-blue-800 text-sm text-right">
                <Info className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold">يرجى توجيه العميل لماكينة الدفع بالبطاقة (مدى / فيزا)</p>
                  <p className="text-xs text-blue-700/90">
                    بمجرد قبول الماكينة للبطاقة وسحب المبلغ بقيمة {total.toFixed(2)} ر.س بنجاح، اضغط على زر "تأكيد التحصيل" بالأسفل لتسجيل الفاتورة.
                  </p>
                </div>
              </div>
            )}

            {method === "split" && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-right">
                <div>
                  <label className="block text-xs font-bold text-stone-600 mb-1">المبلغ كاش (نقدي)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={cashAmount}
                    onChange={(e) => {
                      setCashAmount(e.target.value);
                      const diff = total - Number(e.target.value || 0);
                      setCardAmount(String(Math.max(0, diff).toFixed(2)));
                    }}
                    className="w-full border border-stone-200 bg-stone-50 focus:bg-brand-card px-4 py-3 rounded-xl text-xl font-mono font-bold text-brand-text text-left focus:outline-none focus:ring-2 focus:ring-brand-primary"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-stone-600 mb-1">المبلغ بطاقة (شبكة)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={cardAmount}
                    onChange={(e) => {
                      setCardAmount(e.target.value);
                      const diff = total - Number(e.target.value || 0);
                      setCashAmount(String(Math.max(0, diff).toFixed(2)));
                    }}
                    className="w-full border border-stone-200 bg-stone-50 focus:bg-brand-card px-4 py-3 rounded-xl text-xl font-mono font-bold text-brand-text text-left focus:outline-none focus:ring-2 focus:ring-brand-primary"
                  />
                </div>
              </div>
            )}

            {/* Action buttons */}
            <div className="flex flex-wrap gap-2 justify-end border-t border-stone-100 pt-4">
              <button
                type="button"
                onClick={onCancel}
                disabled={loading}
                className="px-4 py-3 border border-stone-200 text-stone-600 hover:bg-stone-50 rounded-xl font-bold text-xs transition-all"
              >
                إلغاء التراجع
              </button>

              {/* دุ่ม: دفع وحفظ فقط بدون طباعة */}
              {isDeliveryApp && (
                <button type="button" disabled={loading} onClick={() => setMethod("delivery")}
                  aria-pressed={method === "delivery"} className="px-3 py-2 rounded-lg border font-bold text-sm">
                  دفع تطبيق التوصيل
                </button>
              )}
              <button
                type="button"
                onClick={() => handleConfirmPayment(false)}
                disabled={loading}
                className="px-5 py-3.5 bg-stone-800 hover:bg-stone-900 text-white rounded-xl font-bold text-xs shadow-md flex items-center gap-2 transition-all active:scale-[0.98]"
              >
                <Check className="w-4 h-4 text-stone-300" />
                <span>{loading ? "جاري الحفظ..." : "دفع وحفظ فقط (بدون طباعة)"}</span>
              </button>

              {/* زر: تأكيد الدفع والطباعة الفورية */}
              <button
                type="button"
                onClick={() => handleConfirmPayment(true)}
                disabled={loading}
                className="cashi-touch-action px-6 py-3.5 bg-brand-accent hover:bg-brand-accent-hover text-brand-on-accent rounded-xl font-bold text-xs shadow-md flex items-center gap-2 transition-all active:scale-[0.98]"
              >
                <Printer className="w-4 h-4" />
                <span>{loading ? "جارٍ حفظ الفاتورة..." : "دفع وطباعة الفاتورة"}</span>
              </button>
            </div>

          </div>
        )}
      </div>
    </div>
  );
}
