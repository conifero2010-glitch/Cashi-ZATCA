import { transactionId as newTransactionId } from "../transactionId";
import { cashierChannelGroups, cashierChannelOrderType, cashierMode, preferredCashierChannel, type CashierMode } from "../cashierChannels";
import { resolveChannel } from "../../utils/salesChannel";
import { catalogQuote, type Selection } from "../../utils/catalogPricing";
import { invoiceAmounts } from "../../utils/invoiceTax";
import React, { useState, useEffect, useRef } from "react";
import {
  Search,
  UserPlus,
  RefreshCw,
  Heart,
  Grid,
  Truck,
  ShoppingBag,
  Utensils,
  ChevronDown,
  Layers,
  ArrowLeftRight,
  Split,
  Plus,
  Minus,
  Trash2,
  Tag,
  Clock,
  Wifi,
  WifiOff,
  User,
  Coffee,
  X,
  PlusCircle,
  HelpCircle,
  ShoppingCart
} from "lucide-react";
import { Product, Category, RestaurantTable, Shift, Customer, HeldOrder, OrderType, CartLine } from "../types";
import CheckoutColumn from "./pos/CheckoutColumn";
import { useChannels } from "../hooks/useChannels";

interface SaleInvoiceProps {
  shift: Shift;
  key?: string;
  onCloseShift: () => void;
  onOpenAdmin: () => void;
  isOnline: boolean;
  onTriggerPayment: (params: {
    items: CartLine[];
    subtotal: number;
    discount: number;
    discountReason?: string;
    tax: number;
    total: number;
    orderType: "dine_in" | "takeaway" | "delivery";
    tableId?: string | null;
    waiterId?: string | null;
    customerId?: string | null;
    notes?: string;
    defaultPrint?: boolean;
    transactionId: string;
    channelId: string;
    channelName: string;
    heldOrderId: string | null;
  }) => void;
  onOpenHeldList: () => void;
  heldCount: number;
}

export default function SaleInvoice({
  shift,
  onCloseShift,
  onOpenAdmin,
  isOnline,
  onTriggerPayment,
  onOpenHeldList,
  heldCount
}: SaleInvoiceProps) {
  // POS States
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [tables, setTables] = useState<RestaurantTable[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [selectedTable, setSelectedTable] = useState<string>("");
  const [selectedWaiter, setSelectedWaiter] = useState<string>("");
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [deliveryNotes, setDeliveryNotes] = useState("");
  const [staffList, setStaffList] = useState<any[]>([]);
  
  // Table status filter
  const [tableStatusFilter, setTableStatusFilter] = useState<string>("all");

  // Favorites filter
  const [showOnlyFavorites, setShowOnlyFavorites] = useState(false);

  // Cart State
  const [cart, setCart] = useState<CartLine[]>([]);
  const [vatRate, setVatRate] = useState(15);
  const [configure, setConfigure] = useState<{ product: Product; selection: Selection } | null>(null);

  const { channels, loading: channelsLoading, refreshChannels } = useChannels();
  const [transactionId, setTransactionId] = useState(() => newTransactionId());
  const [heldOrderId, setHeldOrderId] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ orderType: OrderType; channelId: string }>();

  // Price Override Modal states
  const [overrideItemIndex, setOverrideItemIndex] = useState<number | null>(null);
  const [overrideNewPrice, setOverrideNewPrice] = useState<string>("");
  const [overrideReason, setOverrideReason] = useState<string>("");
  const [overridePin, setOverridePin] = useState<string>("");
  const [overrideLoading, setOverrideLoading] = useState<boolean>(false);
  const [overrideError, setOverrideError] = useState<string | null>(null);

  // Modals state
  const [showAddCustomerModal, setShowAddCustomerModal] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState("");
  const [newCustomerPhone, setNewCustomerPhone] = useState("");
  const [newCustomerNotes, setNewCustomerNotes] = useState("");

  const [showDiscountModal, setShowDiscountModal] = useState(false);
  const [discountType, setDiscountType] = useState<"fixed" | "percent">("fixed");
  const [discountValue, setDiscountValue] = useState("");
  const [discountReason, setDiscountReason] = useState("");
  const [appliedDiscount, setAppliedDiscount] = useState({ value: 0, type: "fixed" as "fixed" | "percent", reason: "" });

  const [editingCartItemIndex, setEditingCartItemIndex] = useState<number | null>(null);
  const [itemNotesInput, setItemNotesInput] = useState("");

  // Sizing modal for items with sizes (e.g. Pizza small/medium/large)
  const [selectedGroupForSize, setSelectedGroupForSize] = useState<{
    baseName: string;
    image?: string | null;
    categoryName?: string;
    variants: Array<{ product: Product; sizeName: string }>;
  } | null>(null);

  const [loadingMenu, setLoadingMenu] = useState(false);

  // Load core categories and products
  const fetchMenuData = async () => {
    setLoadingMenu(true);
    try {
      const res = await fetch("/api/menu");
      if (res.ok) {
        const data = await res.json();
        setCategories(data.categories);
        setProducts(data.products);
      }
      
      const resTables = await fetch("/api/tables");
      if (resTables.ok) {
        setTables(await resTables.json());
      }

      const resCust = await fetch("/api/customers");
      if (resCust.ok) {
        setCustomers(await resCust.json());
      }

      const resStaff = await fetch("/api/users");
      if (resStaff.ok) {
        const staffData = await resStaff.json();
        setStaffList(staffData);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingMenu(false);
    }
  };

  useEffect(() => {
    fetchMenuData();
    fetch("/api/settings").then(response => response.ok ? response.json() : null)
      .then(settings => { if (Number.isFinite(settings?.vatRate)) setVatRate(settings.vatRate); }).catch(() => {});
  }, []);

  // Sync state trigger on mount
  useEffect(() => {
    // Clear cart if shift changes
    setCart([]);
    setAppliedDiscount({ value: 0, type: "fixed", reason: "" });
  }, [shift]);

  // حساب السعر الفعال للصنف وفق القناة المختارة
  const groups = cashierChannelGroups(channels);
  const [showAppsNotice, setShowAppsNotice] = useState(false);
  const defaultDineIn = preferredCashierChannel("dine-in", groups["dine-in"]);
  const { orderType, channelId: selectedChannelId } = selection ?? { orderType: "dine_in", channelId: defaultDineIn?.id ?? "in-store" };
  const mode = cashierMode(orderType, selectedChannelId);
  const directDelivery = mode === "off-premises" && orderType === "delivery";
  const currentChannel = resolveChannel(channels, orderType, selectedChannelId);
  const quote = (product: Product, selection: Selection = {}) =>
    catalogQuote(product, currentChannel, currentChannel?.itemPrices || [], selection, vatRate);
  const getProductEffectivePrice = (product: Product, selection: Selection = {}) => (quote(product, selection)?.minor ?? NaN) / 100;
  const canPriceCart = (channel: (typeof channels)[number]) => cart.every(item =>
    !!catalogQuote(products.find(product => product.id === item.product.id) ?? item.product, channel, channel.itemPrices ?? [], item, vatRate));
  const changeChannel = (id: string) => {
    const channel = channels.find(channel => channel.id === id);
    const type = channel && cashierChannelOrderType(channel);
    const next = type && resolveChannel(channels, type, id);
    if (!next) {
      alert("قناة البيع غير متاحة.");
      return;
    }
    if (type === orderType && id === selectedChannelId) return;
    if (!canPriceCart(next)) {
      alert("أزل الأصناف التي لا تتوفر أسعارها في القناة الجديدة قبل التبديل.");
      return;
    }
    if (cart.length && !window.confirm("سيتم إعادة حساب أسعار السلة عند تغيير قناة البيع. متابعة؟")) return;
    setCart(previous => previous.map(({ approvalId, ...item }) => item));
    setSelection({ orderType: type, channelId: id });
    if (type !== "dine_in") {
      setSelectedTable("");
      setSelectedWaiter("");
    }
    if (cashierMode(type, id) !== "off-premises" || type !== "delivery") setDeliveryNotes("");
  };
  const selectMode = (next: CashierMode) => {
    const unavailable = next === "apps" && !groups.apps.length;
    setShowAppsNotice(unavailable);
    if (unavailable) return;
    const channel = (mode === next && groups[next].find(channel => channel.id === selectedChannelId)) ||
      preferredCashierChannel(next, groups[next].filter(canPriceCart)) || preferredCashierChannel(next, groups[next]);
    if (channel) changeChannel(channel.id);
  };

  // Cart operations
  const handleAddToCart = (product: Product, selection?: Selection) => {
    if (!selection && (product.variants?.length || product.modifierGroups?.length)) {
      setConfigure({ product, selection: { modifierIds: [] } });
      return;
    }
    const effectivePrice = getProductEffectivePrice(product, selection);
    if (!Number.isFinite(effectivePrice)) { alert("السعر غير متوفر للقناة المحددة أو الخيارات غير مكتملة."); return; }
    const normalized = { variantId: selection?.variantId, modifierIds: selection?.modifierIds?.length ? [...selection.modifierIds].sort() : undefined };
    setCart((prev) => {
      const index = prev.findIndex((item) => item.product.id === product.id && item.variantId === normalized.variantId &&
        JSON.stringify(item.modifierIds) === JSON.stringify(normalized.modifierIds));
      if (index !== -1) {
        const newCart = [...prev];
        // إذا كان السعر معدلاً يدوياً مسبقاً نحتفظ به، وإلا نحدث للسعر الفعال للقناة
        const currentPrice = effectivePrice;
        newCart[index] = {
          ...newCart[index],
          approvalId: undefined,
          product: { ...newCart[index].product, price: currentPrice },
          quantity: newCart[index].quantity + 1
        };
        return newCart;
      }
      return [...prev, { ...normalized, product: { ...product, price: effectivePrice }, quantity: 1, notes: "" }];
    });
  };

  // تحديث أسعار أصناف السلة فوراً عند التبديل بين القنوات أو الصالة/التطبيقات
  useEffect(() => {
    setCart((prev) =>
      prev.map((item) => {
        // إذا كان الصنف تم تعديل سعره يدوياً (Price Override) لا نلغيه تلقائياً
        if (item.approvalId) {
          return item;
        }
        const originalProd = products.find((p) => p.id === item.product.id) || item.product;
        const quoted = getProductEffectivePrice(originalProd, item);
        const newPrice = Number.isFinite(quoted) ? quoted : item.product.price;
        return {
          ...item,
          product: {
            ...item.product,
            price: newPrice
          }
        };
      })
    );
  }, [selectedChannelId, orderType, products, channels, vatRate]);

  const handleUpdateQuantity = (index: number, change: number) => {
    setCart((prev) => {
      const newCart = [...prev];
      const newQty = newCart[index].quantity + change;
      if (newQty <= 0) {
        newCart.splice(index, 1);
      } else {
        const item = newCart[index];
        const quoted = getProductEffectivePrice(products.find(product => product.id === item.product.id) ?? item.product, item);
        newCart[index] = { ...item, approvalId: undefined, quantity: newQty, product: { ...item.product, price: Number.isFinite(quoted) ? quoted : item.product.price } };
      }
      return newCart;
    });
  };

  const handleRemoveFromCart = (index: number) => {
    setCart((prev) => prev.filter((_, i) => i !== index));
  };

  const handleOpenItemNotes = (index: number) => {
    setEditingCartItemIndex(index);
    setItemNotesInput(cart[index].notes || "");
  };

  const handleSaveItemNotes = () => {
    if (editingCartItemIndex !== null) {
      setCart((prev) => {
        const newCart = [...prev];
        newCart[editingCartItemIndex] = { ...newCart[editingCartItemIndex], notes: itemNotesInput };
        return newCart;
      });
      setEditingCartItemIndex(null);
    }
  };

  // Pricing math
  const subtotal = cart.reduce((sum, item) => sum + Math.round(item.product.price * 100) * item.quantity, 0) / 100;
  
  let discountAmount = 0;
  if (appliedDiscount.value > 0) {
    if (appliedDiscount.type === "percent") {
      discountAmount = (subtotal * appliedDiscount.value) / 100;
    } else {
      discountAmount = appliedDiscount.value;
    }
  }
  discountAmount = Math.round(Math.min(subtotal, discountAmount) * 100) / 100;

  const taxableAmount = Math.max(0, subtotal - discountAmount);
  const taxAmount = invoiceAmounts(Math.round(taxableAmount * 100),
    cart.map(item => Math.round(item.product.price * 100) * item.quantity),
    cart.map(item => item.product.taxRate ?? vatRate)).tax / 100;
  const grandTotal = taxableAmount;

  // Table management endpoints helpers
  const handleTableStatusChange = async (tableId: string, status: "free" | "occupied" | "reserved") => {
    try {
      const res = await fetch(`/api/tables/${tableId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status })
      });
      if (res.ok) {
        fetchMenuData(); // refresh
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleSplitTable = () => {
    if (!selectedTable) {
      alert("الرجاء اختيار طاولة مشغولة أولاً!");
      return;
    }
    alert(`تم فتح طلب فصل الحسابات للطاولة ${selectedTable}. يمكنك تحديد الأصناف وتوزيعها على الفواتير الفرعية الآن.`);
  };

  const handleMergeTables = async () => {
    const mainTable = prompt("أدخل رقم الطاولة الرئيسية المُراد الدمج إليها (مثال: t-1):");
    const targetTable = prompt("أدخل رقم الطاولة الثانية المراد دمجها:");
    if (!mainTable || !targetTable) return;

    try {
      const res = await fetch("/api/tables/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mainTableId: mainTable, mergeWithTableId: targetTable })
      });
      if (res.ok) {
        alert("تم دمج الطاولات بنجاح في مخطط الصالة.");
        fetchMenuData();
      } else {
        alert("فشل دمج الطاولات. يرجى التحقق من الأكواد.");
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleTransferTable = async () => {
    if (!selectedTable) {
      alert("يرجى اختيار الطاولة الحالية التي ترغب بنقل الطلبات منها");
      return;
    }
    const toTable = prompt("أدخل كود الطاولة الجديدة المُراد النقل إليها (مثال: t-5):");
    if (!toTable) return;

    try {
      const res = await fetch("/api/tables/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromTableId: selectedTable, toTableId: toTable })
      });
      if (res.ok) {
        alert("تم ترحيل وتحويل الفاتورة للطاولة الجديدة بنجاح.");
        setSelectedTable(toTable);
        fetchMenuData();
      } else {
        alert("خطأ أثناء نقل الطاولة. تأكد من تفرغ الطاولة المستهدفة.");
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Add customer callback
  const handleAddCustomerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCustomerName || !newCustomerPhone) {
      alert("الرجاء إدخال الاسم ورقم الهاتف للعميل");
      return;
    }

    try {
      const res = await fetch("/api/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: newCustomerName,
          phone: newCustomerPhone,
          notes: newCustomerNotes
        })
      });

      const data = await res.json();
      if (res.ok) {
        setCustomers((prev) => [...prev, data]);
        setSelectedCustomer(data);
        setShowAddCustomerModal(false);
        setNewCustomerName("");
        setNewCustomerPhone("");
        setNewCustomerNotes("");
      } else {
        alert(data.error || "فشل تسجيل العميل");
      }
    } catch (err) {
      console.error(err);
    }
  };

  // Suspend/Hold order
  const handleHoldOrder = async () => {
    if (cart.length === 0) {
      alert("لا يمكن تعليق سلة فارغة!");
      return;
    }
    if (!currentChannel) {
      alert("تعذر تحديد قناة البيع. أعد تحميل القائمة.");
      return;
    }

    try {
      const res = await fetch("/api/orders/hold", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shiftId: shift.id,
          heldOrderId,
          cartSnapshot: {
            items: cart.map(({ approvalId, ...item }) => item),
            channelId: currentChannel.id,
            orderType,
            tableId: mode === "dine-in" ? selectedTable || null : null,
            waiterId: mode === "dine-in" ? selectedWaiter || null : null,
            customerId: selectedCustomer?.id || null,
            ...(directDelivery && deliveryNotes.trim() && { notes: deliveryNotes.trim() })
          },
          tableId: mode === "dine-in" ? selectedTable || null : null,
          customerId: selectedCustomer?.id || null
        })
      });

      if (res.ok) {
        alert("تم تعليق وحفظ الفاتورة الحالية مؤقتاً بنجاح.");
        setCart([]);
        setHeldOrderId(null);
        setTransactionId(newTransactionId());
        setSelectedTable("");
        setSelectedWaiter("");
        setSelectedCustomer(null);
        setDeliveryNotes("");
        setAppliedDiscount({ value: 0, type: "fixed", reason: "" });
        onOpenHeldList(); // refresh held trigger list
      } else {
        alert("فشل تعليق الفاتورة");
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Checkout payment bridge
  const handleProceedToPayment = (defaultPrint: boolean = true) => {
    if (cart.length === 0) {
      alert("السلة فارغة! أضف أطباقاً أولاً للبدء.");
      return;
    }

    if (!currentChannel) {
      alert("تعذر تحديد قناة البيع. أعد تحميل القائمة.");
      return;
    }
    if (cart.some(item => !quote(products.find(product => product.id === item.product.id) ?? item.product, item))) {
      alert("راجع الأصناف التي لا تتوفر أسعارها في القناة المحددة.");
      return;
    }
    let finalTable = mode === "dine-in" ? selectedTable : "";
    if (orderType === "dine_in" && !finalTable) {
      // إذا لم يحدد طاولة، حدد أول طاولة متاحة تلقائياً أو رمز طاولة عامة حتى لا يتعطل البيع
      if (tables.length > 0) {
        finalTable = tables[0].id;
        setSelectedTable(finalTable);
      }
    }

    onTriggerPayment({
      items: cart,
      subtotal,
      discount: Math.round(discountAmount * 100) / 100,
      discountReason: appliedDiscount.reason || undefined,
      tax: taxAmount,
      total: Math.round(grandTotal * 100) / 100,
      orderType,
      tableId: finalTable || null,
      waiterId: mode === "dine-in" ? selectedWaiter || null : null,
      customerId: selectedCustomer?.id || null,
      notes: directDelivery ? deliveryNotes.trim() || undefined : undefined,
      transactionId,
      channelId: currentChannel.id,
      channelName: currentChannel.name,
      heldOrderId,
      defaultPrint
    });
  };

  // Reset checkout after successful payment
  const handleClearTerminal = () => {
    setCart([]);
    setHeldOrderId(null);
    setTransactionId(newTransactionId());
    setSelectedTable("");
    setSelectedWaiter("");
    setSelectedCustomer(null);
    setDeliveryNotes("");
    setAppliedDiscount({ value: 0, type: "fixed", reason: "" });
  };

  // Public methods mapping
  useEffect(() => {
    const handleRestoreHeld = (e: Event) => {
      const customEvent = e as CustomEvent<HeldOrder>;
      if (customEvent.detail && customEvent.detail.cartSnapshot) {
        const snap = customEvent.detail.cartSnapshot;
        if (heldOrderId === customEvent.detail.id) return;
        if (cart.length && !window.confirm("استبدال السلة الحالية بالطلب المحفوظ؟")) return;
        setHeldOrderId(customEvent.detail.id);
        setTransactionId(newTransactionId());
        const snapType = snap.orderType || "dine_in";
        const channelId = snap.channelId || (snapType === "dine_in" ? defaultDineIn?.id ?? "in-store" :
          snapType === "delivery" && groups["off-premises"].some(channel => channel.id === "direct-delivery") ? "direct-delivery" : "takeaway");
        const restoredChannel = channels.find(channel => channel.id === channelId && channel.isActive);
        const restoredType = restoredChannel ? cashierChannelOrderType(restoredChannel) : snapType;
        setSelection({ orderType: restoredType, channelId });
        setCart(snap.items || []);
        setSelectedTable(restoredType === "dine_in" ? snap.tableId || "" : "");
        setSelectedWaiter(restoredType === "dine_in" ? snap.waiterId || "" : "");
        setDeliveryNotes(restoredType === "delivery" && channelId === "direct-delivery" ? snap.notes || "" : "");
        if (snap.customerId) {
          const found = customers.find((c) => c.id === snap.customerId);
          setSelectedCustomer(found || null);
        } else {
          setSelectedCustomer(null);
        }
      }
    };

    window.addEventListener("pos-clear-cart", handleClearTerminal);
    window.addEventListener("pos-restore-held", handleRestoreHeld);
    return () => {
      window.removeEventListener("pos-clear-cart", handleClearTerminal);
      window.removeEventListener("pos-restore-held", handleRestoreHeld);
    };
  }, [channels, defaultDineIn, customers, heldOrderId, cart.length]);

  // Filter products based on search inputs, category tabs, and favorites
  const filteredProducts = products.filter((prod) => {
    // 1. Search Query
    const matchesSearch =
      prod.nameAr.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (prod.nameEn && prod.nameEn.toLowerCase().includes(searchQuery.toLowerCase())) ||
      (prod.barcode && prod.barcode.includes(searchQuery));

    // 2. Category Tab
    const matchesCategory = selectedCategory === "all" || prod.categoryId === selectedCategory;

    // 3. Favorites filter
    const matchesFavorites = !showOnlyFavorites || prod.price >= 15; // Mock top tier priced as favorites

    return matchesSearch && matchesCategory && matchesFavorites;
  });

  // تجميع الأصناف الذكي للأحجام (صغير / وسط / كبير) لتسهيل الاختيار
  const sizeWords = ["صغير", "وسط", "كبير", "عائلي", "ميني", "دبل", "صاروخ", "جامبو"];
  const sizeRegex = new RegExp(`\\s*(${sizeWords.join("|")})\\s*$`, "i");

  const displayGroups = React.useMemo(() => {
    const groupMap = new Map<string, {
      id: string;
      baseName: string;
      nameEn?: string;
      image?: string | null;
      categoryId: string;
      variants: Array<{ product: Product; sizeName: string }>;
      minPrice: number;
      maxPrice: number;
      singleProduct?: Product;
    }>();

    filteredProducts.forEach((prod) => {
      const effPrice = getProductEffectivePrice(prod);
      const match = prod.nameAr.match(sizeRegex);
      const baseName = match ? prod.nameAr.replace(sizeRegex, "").trim() : prod.nameAr.trim();
      const sizeName = match ? match[1] : "";

      const groupKey = `${prod.categoryId}___${baseName}`;

      if (!groupMap.has(groupKey)) {
        groupMap.set(groupKey, {
          id: prod.id,
          baseName,
          nameEn: prod.nameEn ? prod.nameEn.replace(/\b(small|medium|large|jumbo|double)\b/gi, "").trim() : "",
          image: prod.image,
          categoryId: prod.categoryId,
          variants: [{ product: prod, sizeName: sizeName || "قياسي" }],
          minPrice: effPrice,
          maxPrice: effPrice,
          singleProduct: prod
        });
      } else {
        const existing = groupMap.get(groupKey)!;
        existing.variants.push({ product: prod, sizeName: sizeName || "قياسي" });
        existing.minPrice = Math.min(existing.minPrice, effPrice);
        existing.maxPrice = Math.max(existing.maxPrice, effPrice);
        // إذا كان هناك أكثر من منتج في المجموعة يلغى singleProduct
        existing.singleProduct = undefined;
      }
    });

    return Array.from(groupMap.values());
  }, [filteredProducts, currentChannel, vatRate]);

  return (
    <div className="flex-1 h-full flex flex-col md:flex-row overflow-hidden bg-brand-bg">
      
      {/* LEFT COLUMN: Checkout Details (30% width) */}
      <CheckoutColumn
        isOnline={isOnline}
        shift={shift}
        onCloseShift={onCloseShift}
        onOpenHeldList={onOpenHeldList}
        heldCount={heldCount}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        customers={customers}
        selectedCustomer={selectedCustomer}
        setSelectedCustomer={setSelectedCustomer}
        setShowAddCustomerModal={setShowAddCustomerModal}
        cart={cart}
        setCart={setCart}
        totals={{
          subtotal,
          discountAmount,
          taxableAmount,
          taxAmount,
          grandTotal
        }}
        appliedDiscount={appliedDiscount}
        orderType={orderType}
        channels={channels.filter(channel => channel.isActive)}
        selectedChannelId={currentChannel?.id ?? ""}
        setSelectedChannelId={changeChannel}
        deliveryNotes={deliveryNotes}
        setDeliveryNotes={setDeliveryNotes}
        updateQuantity={handleUpdateQuantity}
        removeFromCart={handleRemoveFromCart}
        handleOpenDiscountModal={() => setShowDiscountModal(true)}
        handleHoldOrder={handleHoldOrder}
        handleProceedToPayment={handleProceedToPayment}
        onOpenPriceOverrideModal={(itemIdx) => {
          const item = cart[itemIdx];
          if (!item) return;
          if (item.product.variants?.length || item.product.modifierGroups?.length || item.product.taxInclusive === false) {
            alert("عدّل سعر الخيار من إدارة المنيو.");
            return;
          }
          setOverrideItemIndex(itemIdx);
          setOverrideNewPrice(item.product.price.toString());
          setOverrideReason("");
          setOverridePin("");
          setOverrideError(null);
        }}
      />

      {/* RIGHT COLUMN: Menu and Controls (70% width) */}
      <section className="flex-1 flex flex-col overflow-hidden">
        
        {/* UPPER TOOLBAR (Refresh, search, favorites, dine-in toggle) */}
        <div className="bg-brand-card border-b border-stone-200 p-4 shrink-0 flex flex-col md:flex-row gap-4 items-center justify-between">
          
          {/* Right side: terminal actions */}
          <div className="flex flex-col md:flex-row gap-3 items-center w-full md:w-auto shrink-0">
            <div className="flex bg-brand-bg p-1 rounded-xl w-full md:w-auto">
              {([
                ["off-premises", "توصيل سفري", Truck],
                ["apps", "تطبيقات", ShoppingBag],
                ["dine-in", "داخلي صالة", Utensils],
              ] as const).map(([target, label, Icon]) => (
                <button key={target} type="button"
                  disabled={channelsLoading || (target !== "apps" && !groups[target].length)}
                  title={!channelsLoading && !groups[target].length ? "لا توجد قناة بيع نشطة لهذا النوع" : undefined}
                  aria-pressed={mode === target && !!currentChannel}
                  onClick={() => selectMode(target)}
                  className={`flex-1 md:flex-none px-4 py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1 disabled:opacity-40 ${
                    mode === target && currentChannel ? "bg-brand-primary text-white shadow-sm" : "text-stone-600 hover:bg-stone-200/50"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            {(mode === "apps" || (mode === "off-premises" && groups[mode].length > 1)) && (
              <div role="group" aria-label={mode === "apps" ? "تطبيقات التوصيل" : "الاستلام والتوصيل المباشر"}
                className="flex bg-amber-50 border border-amber-200 p-1 rounded-lg gap-1.5 w-full md:w-auto text-xs font-bold overflow-x-auto select-none">
                {groups[mode].map(channel => (
                  <button type="button"
                    key={channel.id}
                    aria-pressed={currentChannel?.id === channel.id}
                    onClick={() => changeChannel(channel.id)}
                    className={`px-3 py-1.5 rounded-md transition-all text-[11px] ${
                      currentChannel?.id === channel.id
                        ? "bg-amber-600 text-white shadow-sm"
                        : "bg-brand-card border border-amber-200 hover:bg-amber-100 text-brand-ink"
                    }`}
                  >
                    {channel.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Left side: Search & Refresh & Favorites */}
          <div className="flex items-center gap-2 w-full md:w-auto justify-end">
            <div className="relative w-full md:w-60">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="البحث السريع في الأصناف..."
                className="w-full pr-9 pl-3 py-1.5 border border-stone-200 rounded-xl bg-stone-50 focus:bg-brand-card text-xs text-right focus:outline-none focus:ring-2 focus:ring-brand-primary"
              />
            </div>

            <button
              onClick={() => setShowOnlyFavorites((prev) => !prev)}
              className={`p-2 rounded-xl border transition-all ${
                showOnlyFavorites
                  ? "bg-red-50 border-red-300 text-red-600"
                  : "border-stone-200 hover:bg-stone-50 text-stone-400"
              }`}
              title="المفضلة (الأصناف الفاخرة)"
            >
              <Heart className="w-5 h-5 fill-current" />
            </button>

            <button
              onClick={onOpenAdmin}
              className="px-4.5 py-2 text-xs font-bold border border-stone-200 hover:bg-stone-50 text-brand-ink rounded-xl flex items-center gap-1.5"
            >
              <span>لوحة الإدارة</span>
              <Coffee className="w-4 h-4 text-brand-ink" />
            </button>

            <button
              onClick={() => { void fetchMenuData(); refreshChannels(); }}
              className="p-2 border border-stone-200 hover:bg-stone-50 text-stone-500 rounded-xl"
              title="تحديث قائمة الأصناف والمنتجات"
            >
              <RefreshCw className="w-5 h-5" />
            </button>
          </div>

        </div>

        {showAppsNotice && !channelsLoading && !groups.apps.length && (
          <p role="status" className="shrink-0 border-b border-brand-border bg-brand-surface px-4 py-3 text-sm text-brand-text">
            لا توجد تطبيقات توصيل مفعّلة. فعّل التطبيق المطلوب وحدد أسعاره من إعدادات النظام والطباعة ← قنوات البيع والأسعار.
          </p>
        )}

        {/* DINE-IN OPTIONS: Tables, waiter list, split/merge (Only shows when orderType = dine_in) */}
        {mode === "dine-in" && (
          <div className="bg-brand-card border-b border-stone-200 px-4 py-3 shrink-0 flex flex-col md:flex-row gap-4 items-center justify-between text-right">
            
            {/* Table and Waiter Selectors */}
            <div className="flex gap-3 w-full md:w-auto">
              <div className="flex items-center gap-2">
                <span className="text-xs text-stone-500 font-bold">النادل:</span>
                <select
                  aria-label="النادل"
                  value={selectedWaiter}
                  onChange={(e) => setSelectedWaiter(e.target.value)}
                  className="bg-stone-50 border border-stone-200 rounded-xl px-3 py-1.5 text-xs font-bold text-brand-ink focus:outline-none"
                >
                  <option value="">اختر نادل الخدمة (اختياري)...</option>
                  {staffList.filter(u => u.role === 'waiter' || u.role === 'cashier' || u.role === 'manager' || u.role === 'admin').map(s => (
                    <option key={s.id} value={s.id}>{s.fullName} ({s.role === 'waiter' ? 'نادل' : s.role === 'cashier' ? 'كاشير' : 'إدارة'})</option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs text-stone-500 font-bold">طاولة الصالة:</span>
                <select
                  aria-label="طاولة الصالة"
                  value={selectedTable}
                  onChange={(e) => setSelectedTable(e.target.value)}
                  className="bg-stone-50 border border-stone-200 rounded-xl px-3 py-1.5 text-xs font-bold text-brand-ink focus:outline-none"
                >
                  <option value="">اختر الطاولة...</option>
                  {tables.map((tbl) => (
                    <option key={tbl.id} value={tbl.id}>
                      {tbl.label} ({tbl.seats} مقاعد) - {tbl.status === 'free' ? 'متاحة' : tbl.status === 'occupied' ? 'مشغولة' : 'محجوزة'}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Table operational commands & indicators */}
            <div className="flex flex-wrap gap-1.5 w-full md:w-auto justify-end">
              <button
                onClick={handleTransferTable}
                className="px-2.5 py-1 text-[10px] font-bold border border-stone-200 text-stone-600 hover:bg-stone-50 rounded-lg flex items-center gap-1 transition-all"
                title="نقل الطلبات إلى طاولة أخرى"
              >
                <ArrowLeftRight className="w-3 h-3" />
                <span>نقل طاولة</span>
              </button>
              <button
                onClick={handleMergeTables}
                className="px-2.5 py-1 text-[10px] font-bold border border-stone-200 text-stone-600 hover:bg-stone-50 rounded-lg flex items-center gap-1 transition-all"
                title="دمج طاولتين معاً"
              >
                <Layers className="w-3 h-3" />
                <span>دمج طاولات</span>
              </button>
              <button
                onClick={handleSplitTable}
                className="px-2.5 py-1 text-[10px] font-bold border border-stone-200 text-stone-600 hover:bg-stone-50 rounded-lg flex items-center gap-1 transition-all"
                title="فصل حسابات الفاتورة لصالح زبائن الطاولة"
              >
                <Split className="w-3 h-3" />
                <span>فصل طاولة</span>
              </button>

              {/* Status micro chips */}
              <div className="flex gap-1.5 items-center bg-brand-bg px-2 py-1 rounded-lg">
                <span className="inline-flex items-center gap-1 text-[9px] font-bold text-green-700">
                  <span className="w-2 h-2 rounded-full bg-green-500"></span>متاحة
                </span>
                <span className="inline-flex items-center gap-1 text-[9px] font-bold text-orange-700">
                  <span className="w-2 h-2 rounded-full bg-orange-500"></span>مشغولة
                </span>
                <span className="inline-flex items-center gap-1 text-[9px] font-bold text-red-700">
                  <span className="w-2 h-2 rounded-full bg-red-500"></span>محجوزة
                </span>
              </div>
            </div>

          </div>
        )}

        {/* CATEGORY SELECTOR SLIDER */}
        <div className="bg-brand-card border-b border-stone-200 px-4 py-3 shrink-0 overflow-x-auto flex gap-2 justify-start scrollbar-none">
          <button
            onClick={() => setSelectedCategory("all")}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shrink-0 border ${
              selectedCategory === "all"
                ? "bg-brand-primary border-brand-primary text-white"
                : "border-stone-200 hover:bg-stone-50 text-stone-600"
            }`}
          >
            كل الأصناف
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              onClick={() => setSelectedCategory(cat.id)}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shrink-0 border ${
                selectedCategory === cat.id
                  ? "bg-brand-primary border-brand-primary text-white"
                  : "border-stone-200 hover:bg-stone-50 text-stone-600"
              }`}
            >
              {cat.nameAr}
            </button>
          ))}
        </div>

        {/* PRODUCTS TOUCH GRID (5 columns on large screen) */}
        <div className="flex-1 overflow-y-auto p-4">
          
          {loadingMenu ? (
            <div className="py-24 text-center space-y-3">
              <div className="w-10 h-10 border-4 border-brand-primary border-t-transparent rounded-full animate-spin mx-auto"></div>
              <p className="text-sm text-stone-500 font-bold">جاري تحميل قائمة المأكولات والمشروبات من السيرفر...</p>
            </div>
          ) : displayGroups.length === 0 ? (
            <div className="py-24 text-center space-y-2">
              <ShoppingCart className="w-12 h-12 text-stone-300 mx-auto" />
              <p className="text-sm font-bold text-stone-500">لا توجد نتائج للبحث حالياً</p>
              <p className="text-xs text-stone-400">تأكد من كتابة اسم الصنف بالشكل الصحيح أو امسح شريط البحث</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
              {displayGroups.map((group) => {
                const isMulti = group.variants.length > 1;
                const catObj = categories.find(c => c.id === group.categoryId);

                return (
                  <div
                    key={group.id}
                    onClick={() => {
                      if (isMulti) {
                        setSelectedGroupForSize({
                          baseName: group.baseName,
                          image: group.image,
                          categoryName: catObj?.nameAr,
                          variants: group.variants
                        });
                      } else {
                        handleAddToCart(group.variants[0].product);
                      }
                    }}
                    className="bg-brand-card border border-stone-200 hover:border-green-500 hover:shadow-md rounded-2xl p-3 shadow-sm transition-all cursor-pointer flex flex-col justify-between text-right h-44 group relative overflow-hidden active:scale-95"
                  >
                    {/* Multi-size badge / Plus indicator */}
                    <div className="absolute left-2.5 top-2.5 z-10 flex items-center gap-1">
                      {isMulti ? (
                        <span className="bg-amber-500 text-white text-[9px] font-extrabold px-1.5 py-0.5 rounded-md shadow-sm">
                          {group.variants.length} أحجام
                        </span>
                      ) : (
                        <span className="bg-green-500 text-white w-6 h-6 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all shadow shadow-green-200">
                          <Plus className="w-4 h-4" />
                        </span>
                      )}
                    </div>

                    {/* Thumbnail / placeholder circle */}
                    {group.image ? (
                      <img
                        src={group.image.startsWith("data:") || group.image.startsWith("/uploads/") ? group.image : `/uploads/${group.image}`}
                        alt={group.baseName}
                        className="w-12 h-12 rounded-xl object-cover shadow-sm shrink-0 border border-stone-100"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-2xl bg-brand-surface flex items-center justify-center text-brand-ink shrink-0 font-extrabold text-sm shadow-sm group-hover:bg-brand-primary group-hover:text-white transition-all">
                        {group.baseName.slice(0, 2)}
                      </div>
                    )}

                    {/* Body text */}
                    <div className="space-y-1 mt-2">
                      <h4 className="text-xs font-extrabold text-brand-text line-clamp-2 leading-snug">
                        {group.baseName}
                      </h4>
                      {group.nameEn && (
                        <p className="text-[9px] text-stone-400 font-mono font-medium truncate uppercase">
                          {group.nameEn}
                        </p>
                      )}
                    </div>

                    {/* Pricing footer */}
                    <div className="flex items-center justify-between border-t border-stone-100 pt-2 mt-2">
                      <div className="flex items-center gap-1">
                        {isMulti ? (
                          <span className={`text-[10px] font-bold font-mono px-2 py-0.5 rounded ${mode === "apps" ? "bg-amber-100 text-amber-900" : "text-amber-700 bg-amber-50"}`}>
                            {Number.isFinite(group.minPrice) ? "من " + group.minPrice.toFixed(2) + " ر.س" : "اختر الخيارات"}
                          </span>
                        ) : (
                          <span className={`text-[10px] font-bold font-mono px-2 py-0.5 rounded ${mode === "apps" ? "bg-amber-100 text-amber-900 font-extrabold" : "text-brand-ink bg-green-50"}`}>
                            {Number.isFinite(group.minPrice) ? group.minPrice.toFixed(2) + " ر.س" :
                              group.variants[0].product.variants?.length || group.variants[0].product.modifierGroups?.length ? "اختر الخيارات" : "السعر غير محدد"}
                          </span>
                        )}
                        {mode === "apps" && (
                          <span className="text-[8px] bg-amber-200 text-amber-900 font-bold px-1 py-0.5 rounded">
                            تطبيقات 🛵
                          </span>
                        )}
                      </div>
                      
                      {isMulti ? (
                        <span className="text-[9px] font-bold text-brand-ink bg-green-50 px-1.5 py-0.5 rounded flex items-center gap-0.5">
                          اختر الحجم 👈
                        </span>
                      ) : (
                        group.variants[0]?.product?.trackInventory && (
                          <span className="text-[8px] font-bold text-stone-400">
                            متاح: {group.variants[0].product.quantity}
                          </span>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

        </div>

      </section>

      {/* QUICK ADD CUSTOMER MODAL */}
      {showAddCustomerModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex pos-scroll-dialog justify-center p-4">
          <div className="w-full max-w-md bg-brand-card rounded-2xl shadow-md border border-stone-200 overflow-hidden text-right duration-150">
            <div className="bg-brand-primary text-white p-5 flex items-center justify-between">
              <span className="text-xs bg-white/20 px-2.5 py-1 rounded-full font-bold">تسجيل سريع</span>
              <h3 className="text-lg font-bold">إضافة عميل جديد للنظام</h3>
              <button onClick={() => setShowAddCustomerModal(false)} className="p-1 hover:bg-white/15 rounded text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddCustomerSubmit} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">الاسم الكامل *</label>
                <input
                  type="text"
                  required
                  value={newCustomerName}
                  onChange={(e) => setNewCustomerName(e.target.value)}
                  placeholder="أدخل الاسم الثنائي أو الثلاثي للعميل..."
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">رقم الهاتف الجوال *</label>
                <input
                  type="text"
                  required
                  value={newCustomerPhone}
                  onChange={(e) => setNewCustomerPhone(e.target.value)}
                  placeholder="مثال: 0551234567..."
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">ملاحظات العميل (اختياري)</label>
                <textarea
                  rows={2}
                  value={newCustomerNotes}
                  onChange={(e) => setNewCustomerNotes(e.target.value)}
                  placeholder="مثال: يفضل شاورما بدون مخلل، عميل دائم..."
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                />
              </div>

              <div className="flex gap-2 justify-end border-t border-stone-100 pt-4">
                <button
                  type="button"
                  onClick={() => setShowAddCustomerModal(false)}
                  className="px-4 py-2 border border-stone-200 rounded-xl text-stone-600 hover:bg-stone-50 text-xs font-bold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-6 py-2 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-bold shadow"
                >
                  تسجيل واختيار العميل
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ITEM NOTES MODIFIERS MODAL */}
      {editingCartItemIndex !== null && (
        <div className="fixed inset-0 bg-black/60 z-50 flex pos-scroll-dialog justify-center p-4">
          <div className="w-full max-w-md bg-brand-card rounded-2xl shadow-md border border-stone-200 overflow-hidden text-right duration-150">
            <div className="bg-brand-primary text-white p-5 flex items-center justify-between">
              <span className="text-xs bg-white/20 px-2.5 py-1 rounded-full font-bold">تعديل المكونات</span>
              <h3 className="text-lg font-bold">تعديلات وملاحظات الصنف</h3>
              <button onClick={() => setEditingCartItemIndex(null)} className="p-1 hover:bg-white/15 rounded text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <p className="text-xs text-stone-500 font-bold">
                أدخل طلبات الزبون الخاصة لتحضير طبق: <strong className="text-brand-text font-extrabold">{cart[editingCartItemIndex]?.product.nameAr}</strong>
              </p>

              {/* Fast presets */}
              <div className="flex flex-wrap gap-1.5 justify-end">
                {["بدون مخلل", "زيادة ثوم", "محمص زيادة", "بدون بصل", "سبايسي حار 🔥", "شطة خفيفة", "بدون طماطم"].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setItemNotesInput((prev) => prev ? `${prev}، ${preset}` : preset)}
                    className="px-2.5 py-1 border border-stone-200 hover:bg-stone-50 rounded-lg text-xs text-brand-ink transition-all font-bold"
                  >
                    {preset}
                  </button>
                ))}
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">تعليمات التحضير المكتوبة</label>
                <textarea
                  rows={3}
                  value={itemNotesInput}
                  onChange={(e) => setItemNotesInput(e.target.value)}
                  placeholder="أدخل أي ملاحظات مخصصة تظهر في بون طباعة المطبخ..."
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                />
              </div>

              <div className="flex gap-2 justify-end border-t border-stone-100 pt-4">
                <button
                  type="button"
                  onClick={() => setEditingCartItemIndex(null)}
                  className="px-4 py-2 border border-stone-200 rounded-xl text-stone-600 hover:bg-stone-50 text-xs font-bold"
                >
                  تراجع
                </button>
                <button
                  type="button"
                  onClick={handleSaveItemNotes}
                  className="px-6 py-2 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-bold shadow"
                >
                  حفظ التعليمات للسلة
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* INVOICE DISCOUNT MODAL */}
      {showDiscountModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex pos-scroll-dialog justify-center p-4">
          <div className="w-full max-w-md bg-brand-card rounded-2xl shadow-md border border-stone-200 overflow-hidden text-right duration-150">
            <div className="bg-brand-primary text-white p-5 flex items-center justify-between">
              <span className="text-xs bg-white/20 px-2.5 py-1 rounded-full font-bold">تسوية الأسعار</span>
              <h3 className="text-lg font-bold">تطبيق خصم مالي على الفاتورة</h3>
              <button onClick={() => setShowDiscountModal(false)} className="p-1 hover:bg-white/15 rounded text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {/* Type toggle */}
              <div className="flex bg-brand-bg p-1 rounded-xl w-full">
                <button
                  onClick={() => setDiscountType("percent")}
                  className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all ${
                    discountType === "percent" ? "bg-brand-card text-brand-ink shadow-sm" : "text-stone-600"
                  }`}
                >
                  خصم نسبة مئوية (%)
                </button>
                <button
                  onClick={() => setDiscountType("fixed")}
                  className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all ${
                    discountType === "fixed" ? "bg-brand-card text-brand-ink shadow-sm" : "text-stone-600"
                  }`}
                >
                  خصم مبلغ مقطوع (ريال)
                </button>
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">قيمة الخصم المطلوبة</label>
                <input
                  type="number"
                  value={discountValue}
                  onChange={(e) => setDiscountValue(e.target.value)}
                  placeholder={discountType === "percent" ? "مثال: 10..." : "مثال: 5.00..."}
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">سبب ومبرر الخصم *</label>
                <input
                  type="text"
                  required
                  value={discountReason}
                  onChange={(e) => setDiscountReason(e.target.value)}
                  placeholder="مثال: خصم موظف، تعويض عميل دائم..."
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                />
              </div>

              <div className="flex gap-2 justify-end border-t border-stone-100 pt-4">
                <button
                  type="button"
                  onClick={() => {
                    setAppliedDiscount({ value: 0, type: "fixed", reason: "" });
                    setDiscountValue("");
                    setDiscountReason("");
                    setShowDiscountModal(false);
                  }}
                  className="px-4 py-2 border border-stone-200 text-stone-600 hover:bg-stone-50 text-xs font-bold"
                >
                  إلغاء وحذف الخصم
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!discountValue || isNaN(Number(discountValue)) || Number(discountValue) < 0) {
                      alert("يرجى إدخال قيمة خصم صحيحة");
                      return;
                    }
                    if (!discountReason) {
                      alert("الرجاء توضيح سبب تطبيق الخصم للمراجعة الإدارية");
                      return;
                    }
                    setAppliedDiscount({
                      value: Number(discountValue),
                      type: discountType,
                      reason: discountReason
                    });
                    setShowDiscountModal(false);
                  }}
                  className="px-6 py-2 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-bold shadow"
                >
                  تطبيق الخصم للسلة
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: QUICK SIZE SELECTION (صغير / وسط / كبير) */}
        {configure && (
          <div className="fixed inset-0 bg-black/60 z-50 flex pos-scroll-dialog p-4" dir="rtl">
            <div className="bg-brand-card rounded-2xl w-full max-w-md p-5 space-y-4" role="dialog" aria-label="خيارات الصنف">
              <h3 className="text-lg font-bold">{configure.product.nameAr}</h3>
              {!!configure.product.variants?.length && (
                <label className="block">الحجم
                  <select className="block border rounded p-2 w-full" value={configure.selection.variantId ?? ""}
                    onChange={event => setConfigure({ ...configure, selection: { ...configure.selection, variantId: event.target.value || undefined } })}>
                    <option value="">اختر الحجم</option>
                    {configure.product.variants.map(option => <option key={option.id} value={option.id}>{option.nameAr}</option>)}
                  </select>
                </label>
              )}
              {configure.product.modifierGroups?.map(group => (
                <fieldset className="rounded border p-2" key={group.id}>
                  <legend>{group.nameAr} ({group.min}–{group.max})</legend>
                  {group.options.map(option => (
                    <label className="block" key={option.id}><input type="checkbox" className="me-2"
                      checked={configure.selection.modifierIds?.includes(option.id) ?? false}
                      onChange={event => {
                        const previous = configure.selection.modifierIds ?? [];
                        const modifierIds = event.target.checked ? [...previous, option.id] : previous.filter(id => id !== option.id);
                        setConfigure({ ...configure, selection: { ...configure.selection, modifierIds } });
                      }}/>{option.nameAr}</label>
                  ))}
                </fieldset>
              ))}
              <p>{Number.isFinite(getProductEffectivePrice(configure.product, configure.selection))
                ? getProductEffectivePrice(configure.product, configure.selection).toFixed(2) + " ر.س"
                : "الخيارات غير مكتملة أو السعر غير محدد لهذه القناة"}</p>
              <div className="flex gap-2">
                <button className="bg-brand-primary text-white rounded px-4 py-2 disabled:opacity-40"
                  disabled={!quote(configure.product, configure.selection)}
                  onClick={() => { handleAddToCart(configure.product, configure.selection); setConfigure(null); }}>إضافة للسلة</button>
                <button className="border rounded px-4 py-2" onClick={() => setConfigure(null)}>إلغاء</button>
              </div>
            </div>
          </div>
        )}
        {selectedGroupForSize && (
        <div className="fixed inset-0 bg-black/65 z-50 flex pos-scroll-dialog justify-center p-4 duration-150">
          <div className="w-full max-w-md bg-brand-card rounded-3xl shadow-md border border-stone-200 overflow-hidden text-right duration-150">
            {/* Modal Header */}
            <div className="bg-brand-primary text-white p-5 flex items-center justify-between">
              <span className="text-xs bg-white/20 px-3 py-1 rounded-full font-bold">
                {selectedGroupForSize.categoryName || "اختيار الحجم"}
              </span>
              <h3 className="text-base font-extrabold flex items-center gap-1.5">
                <span>{selectedGroupForSize.baseName}</span>
              </h3>
              <button
                onClick={() => setSelectedGroupForSize(null)}
                className="p-1 hover:bg-white/20 rounded-lg text-white transition-all"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 space-y-4">
              <p className="text-xs text-stone-500 font-bold text-center">
                اختر الحجم المطلوب لإضافته مباشرة إلى الفاتورة:
              </p>

              <div className="grid grid-cols-1 gap-3">
                {selectedGroupForSize.variants.map((v) => (
                  <button
                    key={v.product.id}
                    onClick={() => {
                      handleAddToCart(v.product);
                      setSelectedGroupForSize(null);
                    }}
                    className="w-full p-4 rounded-2xl border-2 border-stone-200 hover:border-brand-primary hover:bg-green-50/60 bg-brand-card flex items-center justify-between group transition-all shadow-sm active:scale-[0.98]"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-green-100 group-hover:bg-brand-primary text-brand-ink group-hover:text-white flex items-center justify-center font-extrabold text-sm transition-all shadow-sm">
                        <Plus className="w-5 h-5" />
                      </div>
                      <div className="text-right">
                        <span className="font-extrabold text-sm text-brand-text group-hover:text-brand-ink block">
                          حجم {v.sizeName}
                        </span>
                        <span className="text-[11px] text-stone-400">
                          {v.product.nameAr}
                        </span>
                      </div>
                    </div>

                    <div className="text-left">
                      <span className={`text-base font-mono font-extrabold px-3 py-1 rounded-xl block ${mode === "apps" ? "text-amber-900 bg-amber-100 group-hover:bg-amber-200" : "text-brand-ink bg-green-50 group-hover:bg-green-100"}`}>
                        {getProductEffectivePrice(v.product).toFixed(2)} ر.س
                      </span>
                      {v.product.trackInventory && (
                        <span className="text-[9px] font-bold text-stone-400 block mt-0.5">
                          متاح: {v.product.quantity}
                        </span>
                      )}
                    </div>
                  </button>
                ))}
              </div>

              <div className="pt-2 text-center">
                <button
                  type="button"
                  onClick={() => setSelectedGroupForSize(null)}
                  className="px-6 py-2 text-xs font-bold text-stone-500 hover:text-brand-text hover:bg-brand-bg rounded-xl transition-all"
                >
                  إلغاء التراجع
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: استثناء وتعديل السعر وقت الدفع مع موافقة المدير وتوثيق التدقيق */}
      {overrideItemIndex !== null && cart[overrideItemIndex] && (
        <div className="fixed inset-0 bg-black/65 z-50 flex pos-scroll-dialog justify-center p-4 duration-150">
          <div className="w-full max-w-md bg-brand-card rounded-3xl shadow-md border border-stone-200 overflow-hidden text-right duration-150">
            <div className="bg-amber-600 text-white p-5 flex items-center justify-between">
              <span className="text-xs bg-white/20 px-3 py-1 rounded-full font-bold">تعديل سعر استثنائي</span>
              <h3 className="text-base font-extrabold flex items-center gap-1.5">
                <Tag className="w-5 h-5" />
                <span>تعديل سعر: {cart[overrideItemIndex].product.nameAr}</span>
              </h3>
              <button
                onClick={() => setOverrideItemIndex(null)}
                className="p-1 hover:bg-white/20 rounded-lg text-white transition-all"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 text-xs text-amber-900 leading-relaxed">
                <p className="font-bold">⚠️ تنبيه رقابي مالي:</p>
                <p>أي تعديل للسعر وقت الدفع يُسجّل فوراً في سجل التدقيق المالي مع اسم الموظف والسبب.</p>
                <p className="mt-1 font-mono text-stone-600">السعر الأصلي للصنف: <strong>{cart[overrideItemIndex].product.price.toFixed(2)} ر.س</strong></p>
              </div>

              {overrideError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 font-bold">
                  {overrideError}
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">السعر الجديد للحبة (ر.س) *</label>
                <input
                  type="number"
                  step="0.25"
                  autoFocus
                  value={overrideNewPrice}
                  onChange={(e) => setOverrideNewPrice(e.target.value)}
                  placeholder="مثال: 12.00"
                  className="w-full border-2 border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-left font-mono font-bold focus:outline-none focus:border-amber-600"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">سبب التعديل الاستثنائي *</label>
                <input
                  type="text"
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="مثال: خصم خاص لعميل VIP، اتفاق إدارة..."
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none focus:border-amber-600"
                />
              </div>

              {/* حقل PIN للمدير/المشرف */}
              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">رمز PIN السري للمدير للموافقة *</label>
                <input
                  type="password"
                  maxLength={6}
                  value={overridePin}
                  onChange={(e) => setOverridePin(e.target.value)}
                  placeholder="أدخل رمز المشرف (مثال: 0000 أو 2222)"
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-center font-mono font-bold tracking-widest focus:outline-none focus:border-amber-600"
                />
                <p className="text-[10px] text-stone-400 mt-1">إذا كان المستخدم الحالي مديراً أو مشرفاً، يمكن استخدام رمزه أو رمز الأدمن.</p>
              </div>

              <div className="flex gap-2 justify-end pt-2 border-t border-stone-100">
                <button
                  type="button"
                  disabled={overrideLoading}
                  onClick={() => setOverrideItemIndex(null)}
                  className="px-4 py-2 border border-stone-200 rounded-xl text-stone-600 hover:bg-stone-50 text-xs font-bold"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  disabled={overrideLoading || !overrideNewPrice}
                  onClick={async () => {
                    const newPriceNum = Number(overrideNewPrice);
                    if (isNaN(newPriceNum) || newPriceNum < 0) {
                      setOverrideError("يرجى إدخال سعر صحيح");
                      return;
                    }

                    try {
                      setOverrideLoading(true);
                      setOverrideError(null);

                      const res = await fetch("/api/orders/override-price", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          itemId: cart[overrideItemIndex].product.id,
                          orderId: transactionId,
                          shiftId: shift.id,
                          quantity: cart[overrideItemIndex].quantity,
                          channelId: currentChannel?.id,
                          orderType,
                          newPrice: newPriceNum,
                          reason: overrideReason || "تعديل وقت البيع",
                          approverPin: overridePin
                        })
                      });

                      const data = await res.json();
                      if (!res.ok) {
                        throw new Error(data.error || "فشل تعديل السعر");
                      }

                      // تطبيق السعر الجديد على بند السلة
                      setCart((prev) => {
                        const updated = [...prev];
                        const target = updated[overrideItemIndex];
                        updated[overrideItemIndex] = {
                          ...target,
                          approvalId: data.entry.id,
                          product: {
                            ...target.product,
                            price: newPriceNum
                          }
                        };
                        return updated;
                      });

                      alert("✅ تم اعتماد وتوثيق السعر الجديد بنجاح!");
                      setOverrideItemIndex(null);
                    } catch (err: any) {
                      setOverrideError(err.message || "حدث خطأ أثناء اعتماد السعر");
                    } finally {
                      setOverrideLoading(false);
                    }
                  }}
                  className="px-6 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow flex items-center gap-1.5"
                >
                  <span>{overrideLoading ? "جاري الاعتماد..." : "اعتماد وتطبيق السعر ⚡"}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
