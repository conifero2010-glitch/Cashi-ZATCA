import React, { useState } from "react";
import { ShoppingBag, Clock, UserPlus, Search, Trash2, Plus, Minus, Tag, Edit3, ShieldAlert, Check, Printer, Save, Pause } from "lucide-react";
import { Product, Customer, Shift, SalesChannel, OrderType } from "../../types";
import { cashierMode } from "../../cashierChannels";
import { SalePrintJobs, useSalePrintJobs } from "../SalePrintJobs";

interface CheckoutColumnProps {
  isOnline: boolean;
  shift: Shift;
  onCloseShift: () => void;
  onOpenHeldList: () => void;
  heldCount: number;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  customers: Customer[];
  selectedCustomer: Customer | null;
  setSelectedCustomer: (cust: Customer | null) => void;
  setShowAddCustomerModal: (show: boolean) => void;
  cart: { product: Product; quantity: number; notes?: string; isOverridden?: boolean; originalPrice?: number }[];
  setCart: React.Dispatch<React.SetStateAction<any[]>>;
  totals: {
    subtotal: number;
    discountAmount: number;
    taxableAmount: number;
    taxAmount: number;
    grandTotal: number;
  };
  appliedDiscount: { value: number; type: "fixed" | "percent"; reason: string };
  orderType: OrderType;
  channels: SalesChannel[];
  selectedChannelId: string;
  setSelectedChannelId: (id: string) => void;
  deliveryNotes: string;
  setDeliveryNotes: (value: string) => void;
  updateQuantity: (index: number, change: number) => void;
  removeFromCart: (index: number) => void;
  handleOpenDiscountModal: () => void;
  handleHoldOrder: () => void;
  handleProceedToPayment: (shouldPrint?: boolean) => void;
  onOpenPriceOverrideModal?: (itemIndex: number) => void;
}

export default function CheckoutColumn({
  isOnline,
  shift,
  onCloseShift,
  onOpenHeldList,
  heldCount,
  searchQuery,
  setSearchQuery,
  customers,
  selectedCustomer,
  setSelectedCustomer,
  setShowAddCustomerModal,
  cart,
  setCart,
  totals,
  appliedDiscount,
  orderType,
  channels,
  selectedChannelId,
  setSelectedChannelId,
  deliveryNotes,
  setDeliveryNotes,
  updateQuantity,
  removeFromCart,
  handleOpenDiscountModal,
  handleHoldOrder,
  handleProceedToPayment,
  onOpenPriceOverrideModal
}: CheckoutColumnProps) {
  const currentChannel = channels.find(c => c.id === selectedChannelId);
  const [showPrintJobs, setShowPrintJobs] = useState(false);
  const printing = useSalePrintJobs();
  const failedPrints = printing.jobs.filter(job => job.state === "failed" || job.state === "uncertain").length;
  const mode = currentChannel && cashierMode(orderType, currentChannel.id);
  const directDelivery = mode === "off-premises" && orderType === "delivery";
  const customerLabel = directDelivery ? "عميل التوصيل" : "العميل";

  return (
    <aside className="w-full md:w-[32%] lg:w-[30%] h-full max-h-full bg-brand-card border-l border-stone-200 flex flex-col overflow-hidden shrink-0">
      
      {/* Header toolbar */}
      <div className="bg-brand-primary text-white p-4 shrink-0 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className={`w-3.5 h-3.5 rounded-full ${isOnline ? "bg-green-400" : "bg-orange-400"} `}></span>
          <span className="text-[10px] font-bold">
            {isOnline ? "متصل بالخادم" : "أوفلاين - البيع محلي"}
          </span>
        </div>

        <div className="text-center">
          <h3 className="font-bold text-base flex items-center gap-1.5 justify-center">
            <ShoppingBag className="w-5 h-5" />
            <span>فاتورة البيع الجارية</span>
          </h3>
          {currentChannel ? (
            <span className={`text-[10px] font-extrabold px-2.5 py-0.5 rounded-full shadow-sm inline-block ${
              mode === "dine-in" ? "bg-white/25 text-white" : "bg-amber-400 text-brand-text"
            }`}>
              {currentChannel.name}
            </span>
          ) : (
            <span className="text-[10px] bg-white/20 text-white font-bold px-2 py-0.5 rounded-full inline-block">
              اختر قناة بيع نشطة
            </span>
          )}
        </div>

        <button
          onClick={onCloseShift}
          className="text-xs bg-red-700/80 hover:bg-red-800 border border-red-600/50 px-2.5 py-1.5 rounded-lg transition-all font-bold flex items-center gap-1"
        >
          <Clock className="w-3.5 h-3.5" />
          <span>إقفال الوردية</span>
        </button>
      </div>

      {/* Sales Channel Selector */}
      {channels.length > 0 && (
        <div className="px-3 py-2 bg-brand-bg/80 border-b border-stone-200 flex items-center gap-2 text-right">
          <span className="text-[10px] font-bold text-stone-600 shrink-0">قناة البيع:</span>
          <select
            aria-label="قناة البيع"
            value={selectedChannelId}
            onChange={(e) => setSelectedChannelId(e.target.value)}
            className="flex-1 bg-brand-card border border-stone-300 rounded-lg px-2.5 py-1.5 text-xs font-bold text-brand-text focus:outline-none focus:ring-1 focus:ring-brand-primary"
          >
            {!selectedChannelId && <option value="" disabled>اختر قناة بيع</option>}
            {channels.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.name} {ch.defaultMarkupPercent > 0 ? `(+${ch.defaultMarkupPercent}%)` : ""}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Client Selector Row */}
      <div className="p-3 border-b border-stone-100 bg-stone-50 flex items-center gap-2 shrink-0 text-right">
        <button
          onClick={() => setShowAddCustomerModal(true)}
          className="w-10 h-10 rounded-full bg-green-50 border border-green-200 text-brand-ink hover:bg-green-100 flex items-center justify-center shrink-0 shadow-sm transition-all"
          title="إضافة عميل جديد"
        >
          <UserPlus className="w-5 h-5" />
        </button>

        <div className="flex-1 text-right">
          {directDelivery && <span className="block text-xs text-stone-600 mb-1">{customerLabel}</span>}
          <select
            aria-label={customerLabel}
            value={selectedCustomer ? selectedCustomer.id : ""}
            onChange={(e) => {
              const found = customers.find((c) => c.id === e.target.value);
              setSelectedCustomer(found || null);
            }}
            className="w-full bg-brand-card border border-stone-200 rounded-xl px-3 py-2 text-xs font-bold text-brand-ink focus:outline-none"
          >
            <option value="">عميل نقدي عام (افتراضي)</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.fullName} ({c.phone})
              </option>
            ))}
          </select>
        </div>
      </div>
      {directDelivery && (
        <label className="block shrink-0 px-3 pb-3 text-right text-xs bg-stone-50">
          عنوان أو ملاحظات التوصيل (اختياري)
          <input value={deliveryNotes} onChange={event => setDeliveryNotes(event.target.value)} maxLength={500}
            className="mt-1 w-full bg-brand-card border border-stone-200 rounded-lg px-2 py-1.5" />
        </label>
      )}

      {/* Product Fast Search Input / Barcode Scanner */}
      <div className="p-3 border-b border-stone-100 shrink-0">
        <div className="relative">
          <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4.5 h-4.5 text-stone-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="ابحث فورا بالاسم أو الباركود..."
            className="w-full pr-10 pl-3 py-2.5 border border-stone-200 rounded-xl bg-stone-50 focus:bg-brand-card text-xs text-right focus:outline-none focus:ring-2 focus:ring-brand-primary"
          />
        </div>
      </div>

      {/* CART ROWS SCROLL AREA */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5 bg-stone-50/50">
        {cart.length === 0 ? (
          <div className="py-24 text-center space-y-4">
            <div className="w-16 h-16 bg-brand-bg rounded-full flex items-center justify-center mx-auto text-stone-300">
              <ShoppingBag className="w-8 h-8" />
            </div>
            <p className="text-sm font-extrabold text-stone-500">السلة فارغة حالياً</p>
            <p className="text-xs text-stone-400 max-w-xs mx-auto">أضف منتجات من قائمة الأصناف المقابلة للبدء في إنشاء الفاتورة</p>
            <button
              onClick={() => setSearchQuery("")}
              className="text-[11px] font-bold text-brand-ink bg-green-50 px-3 py-1.5 rounded-lg border border-green-200 hover:bg-green-100 transition-all"
            >
              اضغط على المنتجات لإضافتها 👆
            </button>
          </div>
        ) : (
          cart.map((item, index) => (
            <div
              key={`${item.product.id}-${index}`}
              className="bg-brand-card border border-stone-200 rounded-xl p-3 shadow-sm hover:border-green-300 transition-all flex flex-col gap-2 text-right"
            >
              <div className="flex items-center justify-between">
                <button
                  onClick={() => removeFromCart(index)}
                  className="p-1.5 text-stone-300 hover:text-red-600 rounded-lg hover:bg-red-50 transition-all shrink-0 ml-1"
                  title="حذف الصنف"
                >
                  <Trash2 className="w-4 h-4" />
                </button>

                <div className="flex items-center gap-1 font-mono shrink-0 ml-4">
                  <button
                    onClick={() => updateQuantity(index, 1)}
                    className="w-7 h-7 bg-brand-bg hover:bg-stone-200 text-brand-ink rounded-lg flex items-center justify-center font-bold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                  <span className="w-8 text-center text-sm font-bold text-brand-text">{item.quantity}</span>
                  <button
                    onClick={() => updateQuantity(index, -1)}
                    className="w-7 h-7 bg-brand-bg hover:bg-stone-200 text-brand-ink rounded-lg flex items-center justify-center font-bold"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex-1 pr-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-brand-text">{item.product.nameAr}</h4>
                    {onOpenPriceOverrideModal && (
                      <button
                        type="button"
                        onClick={() => onOpenPriceOverrideModal(index)}
                        className="p-1 hover:bg-brand-bg rounded text-stone-400 hover:text-amber-600 transition-all"
                        title="تعديل السعر يدوياً (موافقة المدير)"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="flex items-center justify-between mt-1 text-[10px]">
                    <span className="font-bold text-brand-ink font-mono">{(item.product.price * item.quantity).toFixed(2)} ر.س</span>
                    <div className="flex items-center gap-1.5">
                      {item.isOverridden && (
                        <span className="bg-amber-100 text-amber-800 text-[9px] font-bold px-1.5 py-0.2 rounded border border-amber-300">
                          سعر معدل
                        </span>
                      )}
                      <span className="text-stone-400 font-mono">سعر الحبة: {item.product.price.toFixed(2)}</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="border-t border-stone-100 pt-2 flex items-center gap-2">
                <span className="text-[10px] text-stone-400 shrink-0 font-bold">الملاحظة:</span>
                <input
                  type="text"
                  value={item.notes || ""}
                  onChange={(e) => {
                    const value = e.target.value;
                    setCart((prev) => {
                      const newCart = [...prev];
                      newCart[index] = { ...newCart[index], notes: value };
                      return newCart;
                    });
                  }}
                  placeholder="مثال: بدون بصل، زيادة ثوم، إلخ..."
                  className="flex-1 bg-stone-50 border border-stone-200 rounded-lg px-2 py-1 text-[11px] text-right text-brand-ink focus:outline-none focus:ring-1 focus:ring-brand-primary focus:bg-brand-card transition-all"
                />
              </div>
            </div>
          ))
        )}
      </div>

      {/* PRICING MATH BOX */}
      <div className="border-t border-stone-200 p-4 bg-stone-50 space-y-3 shrink-0">
        {cart.length === 0 ? (
          <p className="text-xs text-stone-400 text-center py-4 font-medium">
            ستظهر هنا تفاصيل الفاتورة بعد إضافة المنتجات
          </p>
        ) : (
          <div className="space-y-2 text-right text-xs">
            <div className="flex justify-between text-stone-500">
              <span>الإجمالي الفرعي:</span>
              <span className="font-mono">{totals.subtotal.toFixed(2)} ر.س</span>
            </div>

            {totals.discountAmount > 0 && (
              <div className="flex justify-between text-red-600 font-bold">
                <div className="flex items-center gap-1">
                  <Tag className="w-3.5 h-3.5" />
                  <span>الخصم {appliedDiscount.value > 0 ? `(${appliedDiscount.reason})` : ""}:</span>
                </div>
                <span className="font-bold font-mono">-{totals.discountAmount.toFixed(2)} ر.س</span>
              </div>
            )}

            {totals.taxAmount > 0 && (
              <div className="flex justify-between text-stone-500">
                <span>ضريبة القيمة المضافة (15%):</span>
                <span className="font-bold font-mono">{totals.taxAmount.toFixed(2)} ر.س</span>
              </div>
            )}

            <div className="flex justify-between text-lg font-extrabold text-brand-text border-t border-stone-200 pt-2">
              <span>الإجمالي الكلي:</span>
              <span className="font-mono text-brand-ink">{totals.grandTotal.toFixed(2)} ر.س</span>
            </div>
          </div>
        )}

        {/* Action row */}
        <div className="space-y-2 pt-2">
          <div className="grid grid-cols-2 gap-2">
            {/* دفع وطباعة فوري */}
            <button
              onClick={() => handleProceedToPayment(true)}
              disabled={cart.length === 0}
              className="cashi-touch-action py-2.5 bg-brand-accent hover:bg-brand-accent-hover disabled:opacity-40 text-brand-on-accent rounded-xl text-xs font-bold shadow flex items-center justify-center gap-1.5 transition-all active:scale-[0.98]"
              title="دفع الفاتورة وطباعة الإيصال الحراري"
            >
              <Printer aria-hidden="true" className="h-4 w-4" /><span>دفع وطباعة</span>
            </button>

            {/* دفع وحفظ فقط بدون طباعة */}
            <button
              onClick={() => handleProceedToPayment(false)}
              disabled={cart.length === 0}
              className="py-2.5 bg-stone-800 hover:bg-stone-900 disabled:opacity-40 text-white rounded-xl text-xs font-bold shadow flex items-center justify-center gap-1.5 transition-all active:scale-[0.98]"
              title="تسجيل الدفع وحفظ الفاتورة بدون طباعة ورقية"
            >
              <Save aria-hidden="true" className="h-4 w-4" /><span>دفع وحفظ فقط</span>
            </button>
          </div>

          <button
            onClick={handleHoldOrder}
            disabled={cart.length === 0}
            className="w-full py-2 bg-amber-50 hover:bg-amber-100 disabled:opacity-40 text-amber-800 rounded-xl text-xs font-bold border border-amber-200 transition-all flex items-center justify-center gap-1"
          >
            <Pause aria-hidden="true" className="h-4 w-4" /><span>تعليق الفاتورة الحالية</span>
          </button>
        </div>

        {/* Held bills bar */}
        <button
          onClick={onOpenHeldList}
          className="w-full mt-2.5 py-1.5 bg-stone-200 hover:bg-stone-300 text-brand-ink text-[10px] font-bold rounded-lg flex items-center justify-center gap-1 border-0"
        >
          <span>الفواتير المعلقة والباركينج</span>
          <span className="bg-stone-600 text-white font-bold w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-mono">
            {heldCount}
          </span>
        </button>
        {typeof window !== "undefined" && window.electronAPI?.listSalePrints && <button type="button" onClick={() => setShowPrintJobs(true)}
          className="w-full mt-2 text-xs underline font-bold">متابعة مهام الطباعة</button>}
        {failedPrints > 0 && <p role="status" className="text-xs font-bold text-amber-900 bg-amber-50 rounded p-2">
          توجد مهام طباعة تحتاج إلى متابعة ({failedPrints}). الفواتير محفوظة.
        </p>}
      </div>
      {showPrintJobs && <SalePrintJobs {...printing} onClose={() => setShowPrintJobs(false)} />}

    </aside>
  );
}
