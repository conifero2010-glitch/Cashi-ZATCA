import { printerMode, type PrinterMode, type WindowsPrintMode } from "../../utils/printerRouting";
import { customerReceipt } from "../../utils/saleDocuments";
import RefundDialog from "./RefundDialog";
import DelayedTransactions from "./admin/DelayedTransactions";
import { finalizedZReportHtml } from "./shiftZReport";
import { Tag } from "lucide-react";
import React, { useState, useEffect } from "react";
import QRCode from "qrcode";

function generateZatcaString(sellerName: string, vatNumber: string, dateStr: string, total: number, vatAmount: number): string {
  // Normalize date to strict ISO 8601 without milliseconds as required by ZATCA
  let normalizedDate = dateStr;
  try {
    const d = new Date(dateStr);
    const pad = (n: number) => n.toString().padStart(2, '0');
    normalizedDate = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}Z`;
  } catch (e) {
    normalizedDate = dateStr.split('.')[0];
    if (!normalizedDate.endsWith('Z')) {
      normalizedDate += 'Z';
    }
  }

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
  const tlv3 = getTlv(3, normalizedDate);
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

import {
  TrendingUp,
  BarChart2,
  List,
  Map,
  Users,
  Database,
  Calendar,
  Plus,
  Edit2,
  Trash2,
  RefreshCw,
  Search,
  Package,
  ArrowRight,
  AlertTriangle,
  Download,
  DollarSign,
  ShoppingCart,
  Check,
  X,
  Settings,
  Printer,
  Clock,
  Globe,
  Sliders,
  Store,
  ShoppingBag,
  UserCheck,
  FileText,
  Radio
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell
} from "recharts";
import { Category, Product, RestaurantTable, User, Shift } from "../types";
import PurchasingTab from "./admin/PurchasingTab";
import CustomersTab from "./admin/CustomersTab";
import FinancesTab from "./admin/FinancesTab";
import EndOfDayReport from "./EndOfDayReport";
import LiveStatus from "./LiveStatus";

interface AdminDashboardProps {
  onBack: () => void;
  currentUser: User;
  recoveryOnly?: boolean;
  hasOpenShift: boolean;
}

const COLORS = ["var(--color-brand-chart-primary)", "var(--color-brand-accent)", "var(--color-brand-chart-alt)", "var(--color-brand-dark)", "var(--color-brand-chart-deep)", "var(--color-brand-chart-muted)"];

import type { ReportPayment, ReportScope } from "../../utils/managerReport";
import { printShiftHtml } from "./reportPrinting";
import CommercialSettings from "./admin/CommercialSettings";
import { ZatcaSettings } from "./admin/ZatcaSettings";
import { edition } from "../../utils/edition";
import { resizeRestaurantLogo } from "./restaurantLogo";
import { printableRestaurantLogo } from "../../utils/restaurantLogo";

const scopeLabels: Record<ReportScope, string> = { shift: "الوردية الحالية", today: "اليوم", yesterday: "أمس", week: "آخر 7 أيام", month: "آخر 30 يوم", custom: "تاريخ مخصص" };
const paymentLabels: Record<ReportPayment, string> = { all: "الكل", cash: "نقدي", card: "شبكة", credit: "آجل", delivery: "دفع تطبيقات التوصيل" };

export default function AdminDashboard({ onBack, currentUser, recoveryOnly = false, hasOpenShift }: AdminDashboardProps) {
  const [activeTab, setActiveTab] = useState<"overview" | "eod" | "live" | "menu" | "tables" | "staff" | "inventory" | "shifts" | "reports" | "settings" | "audit" | "purchasing" | "customers" | "finances">("overview");
  const [purchaseRequestItemId, setPurchaseRequestItemId] = useState<string | null>(null);
  const [dateFilter, setDateFilter] = useState<ReportScope>("shift");
  const [customFromDate, setCustomFromDate] = useState<string>("");
  const [customToDate, setCustomToDate] = useState<string>("");
  const [transactionType, setTransactionType] = useState<ReportPayment>("all");
  
  // إعدادات المنشأة وتطبيق الويب
  const [settingsForm, setSettingsForm] = useState({
    businessNameAr: "",
    businessNameEn: "",
    branchName: "",
    address: "",
    phone: "",
    taxNumber: "",
    commercialReg: "",
    currency: "ر.س",
    vatRate: 15,
    receiptFooter: "",
    logoBase64: "",
    printLogo: true
  });
  const [settingsFeedback, setSettingsFeedback] = useState("");
  const [logoLoading, setLogoLoading] = useState(false);
  const [logoChanged, setLogoChanged] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [appInfo, setAppInfo] = useState<any>(null);
  
  // إعدادات الطباعة
  const [printersList, setPrintersList] = useState<string[]>([]);
  const [printerSettings, setPrinterSettings] = useState({
    mode: undefined as PrinterMode | undefined,
    receiptPrintMode: "html" as WindowsPrintMode,
    type: "generic",
    interface: "usb",
    networkAddress: "",
    paperWidth: 80,
    kitchenPaperWidth: undefined as number | undefined,
    kitchenPrintMode: "raster" as "raster" | "html",
    autoCut: true,
    openDrawerOnCash: true,
    printerName: "",
    kitchenPrinterName: "",
    autoKitchenPrint: false
  });
  const [printerTestRunning, setPrinterTestRunning] = useState(false);
  const [savedPrinterConfig, setSavedPrinterConfig] = useState("");
  const printerSettingsSaved = JSON.stringify(printerSettings) === savedPrinterConfig;
  const [printerFeedback, setPrinterFeedback] = useState("");
  
  // حالات صفحة التقارير والفواتير
  const [scopedReport, setScopedReport] = useState<{ key: string; data?: any; error?: string } | null>(null);
  const [reportRevision, setReportRevision] = useState(0);
  const reportKey = new URLSearchParams({ scope: dateFilter, payment: transactionType, ...(dateFilter === "custom" && { from: customFromDate, to: customToDate }) }).toString();
  const reportResult = scopedReport?.key === reportKey ? scopedReport.data : null;
  const reportError = scopedReport?.key === reportKey ? scopedReport.error : null;
  const rangeIncomplete = dateFilter === "custom" && (!customFromDate || !customToDate);
  const reportLoading = !rangeIncomplete && !reportResult && !reportError;
  const latestOrders: any[] = reportResult?.orders ?? [];
  const [invoiceSearchQuery, setInvoiceSearchQuery] = useState("");
  const [invoiceFilterType, setInvoiceFilterType] = useState<"all" | "dine_in" | "takeaway" | "delivery">("all");
  const [refundOrder, setRefundOrder] = useState<any>(null);
  
  // Data lists
  const analytics = reportResult;
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [tables, setTables] = useState<RestaurantTable[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [inventory, setInventory] = useState<any[]>([]);

  // Inventory recipes states
  const [recipes, setRecipes] = useState<any[]>([]);
  const [inventorySubTab, setInventorySubTab] = useState<"items" | "recipes">("items");
  const [showInventoryModal, setShowInventoryModal] = useState(false);
  const [editingInventory, setEditingInventory] = useState<any | null>(null);
  const [inventoryForm, setInventoryForm] = useState({
    nameAr: "",
    unit: "كجم",
    quantity: "",
    lowStockThreshold: "",
    reason: "تحديث المخزون"
  });

  const [selectedProductForRecipe, setSelectedProductForRecipe] = useState<any | null>(null);
  const [recipeIngredients, setRecipeIngredients] = useState<Array<{ inventoryItemId: string, amount: string }>>([]);

  // CRUD state
  const [showProductModal, setShowProductModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [productForm, setProductForm] = useState({
    nameAr: "",
    nameEn: "",
    categoryId: "",
    price: "",
    deliveryPrice: "",
    cost: "",
    trackInventory: false,
    quantity: "",
    image: "",
    imageBase64: ""
  });

  // Menu management subtab and category editing states
  const [menuSubTab, setMenuSubTab] = useState<"products" | "categories">("products");
  const [selectedMenuCategory, setSelectedMenuCategory] = useState<string>("all");
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [categoryForm, setCategoryForm] = useState({
    nameAr: "",
    nameEn: "",
    sortOrder: 1
  });

  // Staff Management State
  const [showUserModal, setShowUserModal] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [userForm, setUserForm] = useState({
    fullName: "",
    username: "",
    role: "cashier" as "admin" | "manager" | "cashier" | "waiter",
    pinCode: "",
    password: ""
  });

  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [priceAuditLogs, setPriceAuditLogs] = useState<any[]>([]);

  // Backup & Restore states
  const [backupLoading, setBackupLoading] = useState(false);
  const [restoreLoading, setRestoreLoading] = useState(false);
  const [restoreStatus, setRestoreStatus] = useState<string | null>(null);
  // تصدير وتحميل ملف النسخة الاحتياطية بصيغة .cashi
  const handleExportBackup = async () => {
    try {
      setBackupLoading(true);
      const res = await fetch("/api/backup/export");
      if (!res.ok) {
        throw new Error("فشل تصدير النسخة الاحتياطية من السيرفر");
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const dateStr = new Date().toISOString().split("T")[0];
      a.download = `cashi_backup_${dateStr}.cashi`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      alert("✅ تم تحميل ملف النسخة الاحتياطية (.cashi) بنجاح على جهازك! احتفظ به في مكان آمن.");
    } catch (e: any) {
      alert("❌ خطأ أثناء إنشاء النسخة الاحتياطية: " + e.message);
    } finally {
      setBackupLoading(false);
    }
  };

  // استعادة قاعدة البيانات من ملف .cashi
  const handleRestoreBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!confirm("⚠️ تحذير أمني هام:\nهل أنت متأكد من استعادة هذه النسخة الاحتياطية؟ سيتم استبدال البيانات الحالية بالبيانات الموجودة في الملف.\n(يقوم النظام تلقائياً بأخذ نسخة أمان احتياطية قبل الاستعادة).")) {
      e.target.value = "";
      return;
    }

    try {
      setRestoreLoading(true);
      setRestoreStatus("جاري قراءة ملف النسخة الاحتياطية والتحقق منه...");
      const text = await file.text();

      const res = await fetch("/api/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ backupContent: text, confirm: "RESTORE_DATABASE" })
      });

      const result = await res.json();
      if (!res.ok) {
        throw new Error(result.error || "فشل استعادة النسخة الاحتياطية");
      }

      alert(`✅ ${result.message}\nعدد الأصناف المستعادة: ${result.details?.productsCount || 0}\nعدد الفئات المستعادة: ${result.details?.categoriesCount || 0}`);
      // إعادة تحميل بيانات لوحة التحكم
      fetchAllData();
      // إعادة تحميل الصفحة بالكامل لضمان تحديث كل الحالات
      window.location.reload();
    } catch (err: any) {
      alert("❌ خطأ أثناء استعادة النسخة الاحتياطية: " + err.message);
    } finally {
      setRestoreLoading(false);
      setRestoreStatus(null);
      e.target.value = "";
    }
  };

  const fetchAllData = async () => {
    setLoading(true);
    try {
      if (recoveryOnly) {
        const response = await fetch("/api/shifts");
        if (response.ok) setShifts(await response.json());
        return;
      }
      const [resMenu, resTables, resShifts, resUsers, resInventory, resAuditLogs, resRecipes, resPriceAudit] = await Promise.all([
        fetch("/api/menu"),
        fetch("/api/tables"),
        fetch("/api/shifts"),
        fetch("/api/users"),
        fetch("/api/inventory"),
        fetch("/api/audit-logs"),
        fetch("/api/recipes"),
        fetch("/api/price-audit-log")
      ]);

      if (resMenu.ok) {
        const menu = await resMenu.json();
        setCategories(menu.categories);
        setProducts(menu.products);
      }
      if (resTables.ok) {
        const tbls = await resTables.json();
        setTables(tbls);
      }
      if (resShifts.ok) {
        const shs = await resShifts.json();
        setShifts(shs);
      }
      if (resInventory.ok) {
        const inv = await resInventory.json();
        setInventory(inv);
      }
      if (resUsers.ok) {
        const usrs = await resUsers.json();
        setUsers(usrs);
      }
      if (resAuditLogs.ok) {
        const logs = await resAuditLogs.json();
        setAuditLogs(logs);
      }
      if (resRecipes.ok) {
        const recs = await resRecipes.json();
        setRecipes(recs);
      }
      if (resPriceAudit.ok) {
        const pLogs = await resPriceAudit.json();
        setPriceAuditLogs(pLogs);
      }

    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  // جلب إعدادات المنشأة وإعدادات طابعات الويندوز
  const fetchSettingsAndAppInfo = async () => {
    try {
      const res = await fetch("/api/settings");
      if (res.ok) {
        const data = await res.json();
        if (data) {
          setSettingsForm(previous => ({ ...previous, ...data, printLogo: data.printLogo !== false }));
          setLogoChanged(false);
        }
      }
    } catch (e) {
      console.error(e);
    }

    if (recoveryOnly) return;
    const electronAPI = (window as any).electronAPI;
    if (electronAPI) {
      try {
        const info = await electronAPI.getAppInfo();
        setAppInfo(info);
        
        const printersRes = await electronAPI.getPrinterList();
        if (printersRes && printersRes.success) {
          setPrintersList(printersRes.printers || []);
        }
        
        const printSettingsRes = await electronAPI.getPrinterSettings();
        if (printSettingsRes && printSettingsRes.success && printSettingsRes.settings) {
          let loadedSettings = printSettingsRes.settings;
          if (loadedSettings.settings) {
            loadedSettings = loadedSettings.settings;
          }
          const configuration = { ...printerSettings, ...loadedSettings,
            printerName: loadedSettings.printerName ?? "", kitchenPrinterName: loadedSettings.kitchenPrinterName ?? "",
            kitchenPrintMode: loadedSettings.kitchenPrintMode ?? "raster", receiptPrintMode: loadedSettings.receiptPrintMode ?? "html",
            autoKitchenPrint: loadedSettings.autoKitchenPrint === true };
          setPrinterSettings(configuration);
          setSavedPrinterConfig(JSON.stringify(configuration));
        }
      } catch (e) {
        console.error(e);
      }
    }
  };

  useEffect(() => {
    fetchAllData();
    fetchSettingsAndAppInfo();
  }, [activeTab]);

  useEffect(() => {
    if ((activeTab !== "overview" && activeTab !== "reports") || rangeIncomplete) return;
    const controller = new AbortController();
    let inFlight = false;
    async function load() {
      if (inFlight || controller.signal.aborted) return;
      inFlight = true;
      try {
        const response = await fetch("/api/reports/manager-scope?" + reportKey, { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "تعذّر تحميل التقرير");
        if (!controller.signal.aborted) setScopedReport({ key: reportKey, data });
      } catch (error) {
        if (!controller.signal.aborted) setScopedReport({ key: reportKey, error: (error as Error).message });
      } finally { inFlight = false; }
    }
    void load();
    const timer = window.setInterval(load, 30000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [activeTab, reportKey, rangeIncomplete, reportRevision]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (settingsSaving || logoLoading) return;
    setSettingsSaving(true);
    setSettingsFeedback("");
    try {
      const { businessNameAr, businessNameEn, branchName, address, phone, taxNumber, currency, vatRate,
        receiptFooter, commercialReg, printLogo, logoBase64 } = settingsForm;
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessNameAr, businessNameEn, branchName, address, phone, taxNumber, currency, vatRate,
          receiptFooter, commercialReg, printLogo, ...(logoChanged && { logoBase64 }) })
      });
      if (res.ok) {
        setSettingsFeedback("تم حفظ إعدادات المنشأة والشعار.");
        setLogoChanged(false);
      } else {
        const result = await res.json().catch(() => null);
        setSettingsFeedback(res.status === 413 ? "حجم الشعار أكبر من الحد المسموح. أعد اختيار الصورة." :
          result?.error || "تعذّر حفظ الإعدادات. بقي الشعار المحفوظ سابقًا كما هو.");
      }
    } catch (e) {
      console.error(e);
      setSettingsFeedback("تعذّر الاتصال بالخادم لحفظ الشعار. أعد المحاولة.");
    } finally { setSettingsSaving(false); }
  };


  const selectedPrinterMode = printerMode(printerSettings);
  const directReceiptPrinter = selectedPrinterMode !== "shared" && printerSettings.interface === "network";
  const printerField = "mt-1 block w-full rounded-xl border border-stone-200 bg-stone-50 p-2.5 text-xs";
  const renderPrinterQueue = (field: "printerName" | "kitchenPrinterName", label: string) => (
    <label className="block text-xs font-bold text-brand-ink">{label}
      <select className={printerField} value={printerSettings[field]}
        onChange={event => setPrinterSettings(previous => ({ ...previous, [field]: event.target.value }))}>
        <option value="">اختر طابعة ويندوز…</option>
        {printerSettings[field] && !printersList.includes(printerSettings[field]) &&
          <option value={printerSettings[field]}>{printerSettings[field]} (غير متاحة)</option>}
        {printersList.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
    </label>
  );
  const renderPrintFormat = (field: "receiptPrintMode" | "kitchenPrintMode", label: string) => (
    <label className="block text-xs font-bold text-brand-ink">{label}
      <select className={printerField} value={printerSettings[field]}
        onChange={event => setPrinterSettings(previous => ({ ...previous, [field]: event.target.value as WindowsPrintMode }))}>
        <option value="html">مستند عبر تعريف ويندوز</option>
        <option value="raster">صورة عبر تعريف ويندوز</option>
      </select>
    </label>
  );

  const handleSavePrinterSettings = async () => {
    const electronAPI = (window as any).electronAPI;
    if (electronAPI) {
      try {
        const result = await electronAPI.savePrinterSettings(printerSettings);
        if (result.success) setSavedPrinterConfig(JSON.stringify(printerSettings));
        setPrinterFeedback(result.success ? "تم حفظ إعدادات الطباعة." : result.error || "تعذّر حفظ إعدادات الطباعة.");
      } catch (e) {
        console.error(e);
        setPrinterFeedback("تعذّر حفظ إعدادات الطباعة.");
      }
    } else {
      alert("إعدادات الطابعة متاحة فقط عند تشغيل التطبيق كبرنامج ويندوز");
    }
  };

  const handleReprintOrder = async (order: any) => {
    if (order._testingSession) {
      const api = window.electronAPI;
      if (!api?.printReceipt) return alert("الطباعة الحرارية متاحة داخل برنامج ويندوز.");
      try {
        const result = await api.printReceipt({ html: await customerReceipt(order, settingsForm, order.tableId) });
        if (!result.success) alert(result.error || "تعذّر إرسال إيصال الاختبار.");
      } catch { alert("تعذّر إرسال إيصال الاختبار."); }
      return;
    }
    const electronAPI = (window as any).electronAPI;
    if (!electronAPI) {
      alert("الطباعة الحرارية متاحة فقط داخل برنامج الويندوز");
      return;
    }

    try {
      const bCurrency = settingsForm.currency || "ر.س";
      const bFooter = settingsForm.receiptFooter || "شكراً لزيارتكم!";
      const bName = settingsForm.businessNameAr || "مؤسسة مقبوله مران غازي الهفيل للتجارة";
      const bNameEn = settingsForm.businessNameEn || "Double Fast Food Restaurants";
      const bBranch = settingsForm.branchName || "الخرج";
      const bTax = settingsForm.taxNumber || "311798679800003";
      const bCR = (settingsForm as any).commercialReg || "7034371000";
      const bAddress = settingsForm.address || "الخرج، طريق ثمامه - حي الورود";
      const bPhone = settingsForm.phone || "0555107546";

      // ZATCA QR Code generation
      let qrCodeDataUrl = "";
      try {
        const zatcaString = generateZatcaString(bName, bTax, order.createdAt, order.total, order.taxAmount);
        qrCodeDataUrl = await QRCode.toDataURL(zatcaString, { margin: 1, width: 120 });
      } catch (err) {
        console.error("Error generating ZATCA QR Code:", err);
      }

      const html = `
        <html>
        <head>
          <meta charset="utf-8">
          <style>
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
              width: 110px;
              height: 110px;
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
              ${printableRestaurantLogo(settingsForm.logoBase64, settingsForm.printLogo) ?
                `<img src="${printableRestaurantLogo(settingsForm.logoBase64, settingsForm.printLogo)}" class="receipt-logo" style="filter:grayscale(1) contrast(1.4)" />` : ''}
              <div class="receipt-title">${bName}</div>
              <div class="receipt-subtitle">${bNameEn}</div>
              ${bBranch ? `<div class="receipt-subtitle">فرع: ${bBranch}</div>` : ''}
              ${bAddress ? `<div class="receipt-subtitle">${bAddress}</div>` : ''}
              ${bPhone ? `<div class="receipt-subtitle">هاتف: ${bPhone}</div>` : ''}
              ${bTax ? `<div class="receipt-subtitle">الرقم الضريبي: ${bTax}</div>` : ''}
              ${bCR ? `<div class="receipt-subtitle">رقم السجل التجاري: ${bCR}</div>` : ''}
            </div>

            <div class="receipt-info-block">
              <div class="receipt-info-row" style="font-weight: bold;"><span>نسخة معادة من الفاتورة</span><span></span></div>
              <div class="receipt-info-row"><span>رقم الفاتورة:</span><span>#FT-${order.orderNumber}</span></div>
              <div class="receipt-info-row"><span>تاريخ الفاتورة:</span><span>${new Date(order.createdAt).toLocaleString('ar-SA')}</span></div>
              <div class="receipt-info-row"><span>تاريخ إعادة الطباعة:</span><span>${new Date().toLocaleString('ar-SA')}</span></div>
              <div class="receipt-info-row"><span>نوع الطلب:</span><span>${
                order.orderType === 'dine_in' 
                  ? 'داخلي' 
                  : order.orderType === 'takeaway' 
                  ? 'سفري / تطبيقات' 
                  : 'توصيل للمنزل'
              }</span></div>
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
                ${order.items.map((item: any) => {
                  const unitPrice = item.unitPrice || (item.lineTotal / item.quantity);
                  return `
                    <tr>
                      <td style="text-align: right; padding-bottom: 4px;">
                        <div style="font-weight: bold;">${item.productNameSnapshot}</div>
                        <div style="font-size: 9px; color: #555; margin-top: 1.5px;">${item.quantity} × ${unitPrice.toFixed(2)} ${bCurrency}</div>
                      </td>
                      <td style="text-align: center;">${item.quantity}</td>
                      <td style="text-align: left; font-weight: bold; vertical-align: bottom;">${item.lineTotal.toFixed(2)} ${bCurrency}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>

            <div class="receipt-totals">
              <div class="receipt-total-row"><span>الإجمالي الفرعي:</span><span>${order.subtotal.toFixed(2)} ${bCurrency}</span></div>
              ${order.discountAmount > 0 ? `<div class="receipt-total-row" style="color: red;"><span>الخصم:</span><span>-${order.discountAmount.toFixed(2)} ${bCurrency}</span></div>` : ''}
              ${order.taxAmount > 0 ? `<div class="receipt-total-row"><span>ضريبة القيمة المضافة:</span><span>${order.taxAmount.toFixed(2)} ${bCurrency}</span></div>` : ''}
              <div class="receipt-total-row receipt-grand-total"><span>الإجمالي الكلي (شامل الضريبة):</span><span>${order.total.toFixed(2)} ${bCurrency}</span></div>
            </div>

            ${qrCodeDataUrl ? `
              <div class="qr-container">
                <img src="${qrCodeDataUrl}" class="qr-code" />
              </div>
            ` : ''}

            <div class="receipt-footer">
              <p>${bFooter}</p>
              <p style="margin-top: 4px; font-weight: bold;">فاتورة مبسطة خاضعة للمواصفات الضريبية</p>
              <p>نظام كاشي لإدارة نقاط البيع Cashi POS</p>
            </div>
          </div>
        </body>
        </html>
      `;

      await electronAPI.printReceipt({ html });
      alert("تم إعادة إرسال الفاتورة للطابعة بنجاح! 🖨️");
    } catch (e) {
      console.error(e);
      alert("حدث خطأ في الطباعة");
    }
  };

  const handlePrintReport = async () => {
    const electronAPI = (window as any).electronAPI;
    if (!electronAPI || !reportResult) {
      alert("الطباعة متاحة فقط من داخل برنامج كاشي للويندوز");
      return;
    }

    try {
      const bCurrency = settingsForm.currency || "ر.س";
      const bName = settingsForm.businessNameAr || "كاشي";
      const reportTitle = "تقرير المبيعات · " + scopeLabels[dateFilter];
      const dateText = reportResult.from + " — " + reportResult.to + " · " + paymentLabels[transactionType];

      const html = `
        <html>
        <head>
          <meta charset="utf-8">
          <style>
            @page { margin: 0; size: 80mm auto; }
            * { box-sizing: border-box; }
            body { margin: 0; padding: 0; font-family: 'Tahoma', 'Cairo', sans-serif; direction: rtl; text-align: right; }
            .receipt-container { width: 72mm; max-width: 72mm; margin: 0 auto; padding: 6px 4px; font-size: 11px; }
          </style>
        </head>
        <body>
          <div class="receipt-container">
            <div style="text-align: center; border-bottom: 1px dashed #000; padding-bottom: 6px; margin-bottom: 8px;">
              <h2 style="font-size: 14px; font-weight: bold; margin: 0;">${bName}</h2>
              <h3 style="font-size: 12px; font-weight: bold; margin: 4px 0; background: #f0f0f0; padding: 3px;">${reportTitle}</h3>
              <p style="font-size: 9px; margin: 2px 0; color: #555;">${dateText}</p>
              <p style="font-size: 9px; margin: 2px 0;">تاريخ الطباعة: ${new Date().toLocaleString('ar-SA')}</p>
            </div>
            <div style="border-bottom: 1px dashed #000; padding-bottom: 6px; margin-bottom: 8px; line-height: 1.6;">
              <div style="display: flex; justify-content: space-between;"><span>إجمالي المبيعات:</span><span style="font-weight: bold;">${reportResult.totalSales.toFixed(2)} ${bCurrency}</span></div>
              <div style="display: flex; justify-content: space-between;"><span>إجمالي التكلفة:</span><span>${reportResult.totalCost.toFixed(2)} ${bCurrency}</span></div>
              <div style="display: flex; justify-content: space-between; font-weight: bold;"><span>صافي الأرباح:</span><span style="color: green;">${reportResult.profit.toFixed(2)} ${bCurrency}</span></div>
              <div style="display: flex; justify-content: space-between;"><span>إجمالي الضريبة:</span><span>${reportResult.totalTax.toFixed(2)} ${bCurrency}</span></div>
              <div style="display: flex; justify-content: space-between;"><span>عدد الفواتير:</span><span>${reportResult.orderCount} فاتورة</span></div>
              <div style="display: flex; justify-content: space-between;"><span>متوسط الفاتورة:</span><span>${reportResult.avgOrderValue.toFixed(2)} ${bCurrency}</span></div>
            </div>
            <div style="border-bottom: 1px dashed #000; padding-bottom: 6px; margin-bottom: 8px;">
              <p style="font-weight: bold; text-align: center; margin: 2px 0 4px 0;">المبيعات حسب التصنيفات</p>
              ${reportResult.categorySales.map((c: any) => `
                <div style="display: flex; justify-content: space-between; font-size: 10px; margin: 2px 0;"><span>${c.name}:</span><span>${c.value.toFixed(2)} ${bCurrency}</span></div>
              `).join('')}
            </div>
            <div style="border-bottom: 1px dashed #000; padding-bottom: 6px; margin-bottom: 8px;">
              <p style="font-weight: bold; text-align: center; margin: 2px 0 4px 0;">المنتجات الأكثر مبيعاً</p>
              ${reportResult.topSelling.map((p: any, idx: number) => `
                <div style="display: flex; justify-content: space-between; font-size: 10px; margin: 2px 0;"><span>${idx+1}. ${p.name}:</span><span>${p.qty} وحدة</span></div>
              `).join('')}
            </div>
            <div style="text-align: center; margin-top: 8px; font-size: 9px; color: #666;">
              <p style="margin: 2px 0;">نظام كاشي لإدارة نقاط البيع Cashi POS</p>
            </div>
          </div>
        </body>
        </html>
      `;

      await electronAPI.printReceipt({ html });
      alert("تم إرسال تقرير المبيعات للطابعة الحرارية بنجاح! 🖨️");
    } catch (e) {
      console.error(e);
      alert("فشل طباعة التقرير");
    }
  };

  const handleLogoUploadSettings = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setLogoLoading(true);
    setSettingsFeedback("");
    try {
      const logo = await resizeRestaurantLogo(file);
      setSettingsForm(previous => ({ ...previous, logoBase64: logo }));
      setLogoChanged(true);
      setSettingsFeedback("راجع معاينة الشعار ثم احفظ الإعدادات.");
    } catch (error) {
      setSettingsFeedback((error as Error).message);
    } finally { setLogoLoading(false); }
  };

  const handleProductImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (ev) => {
      setProductForm(p => ({
        ...p,
        imageBase64: ev.target?.result as string
      }));
    };
    reader.readAsDataURL(file);
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!productForm.nameAr || !productForm.categoryId || !productForm.price || !productForm.cost) {
      alert("الرجاء ملء الحقول الأساسية المطلوبة");
      return;
    }

    const payload = {
      ...productForm,
      price: Number(productForm.price),
      deliveryPrice: productForm.deliveryPrice !== "" && Number(productForm.deliveryPrice) > 0 ? Number(productForm.deliveryPrice) : null,
      cost: Number(productForm.cost),
      quantity: Number(productForm.quantity) || 0
    };

    try {
      let res;
      if (editingProduct) {
        res = await fetch(`/api/products/${editingProduct.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
      } else {
        res = await fetch("/api/products", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
      }

      if (res.ok) {
        setShowProductModal(false);
        setEditingProduct(null);
        setProductForm({
          nameAr: "",
          nameEn: "",
          categoryId: "",
          price: "",
          deliveryPrice: "",
          cost: "",
          trackInventory: false,
          quantity: "",
          image: "",
          imageBase64: ""
        });
        fetchAllData();
      } else {
        alert("حدث خطأ أثناء حفظ المنتج");
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleOpenAddUser = () => {
    setEditingUser(null);
    setUserForm({
      fullName: "",
      username: "",
      role: "cashier",
      pinCode: "",
      password: ""
    });
    setShowUserModal(true);
  };

  const handleOpenEditUser = (u: User) => {
    setEditingUser(u);
    setUserForm({
      fullName: u.fullName || "",
      username: u.username || "",
      role: u.role || "cashier",
      pinCode: u.pinCode || "",
      password: ""
    });
    setShowUserModal(true);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userForm.fullName.trim() || !userForm.pinCode.trim()) {
      alert("الرجاء إدخال الاسم الكامل ورمز الـ PIN للدخول السريع");
      return;
    }
    if (userForm.pinCode.length < 4 || userForm.pinCode.length > 6) {
      alert("رمز الـ PIN يجب أن يكون من 4 إلى 6 أرقام");
      return;
    }

    try {
      let res;
      if (editingUser) {
        res = await fetch(`/api/users/${editingUser.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(userForm)
        });
      } else {
        res = await fetch("/api/users", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(userForm)
        });
      }

      if (res.ok) {
        setShowUserModal(false);
        setEditingUser(null);
        fetchAllData();
        alert(editingUser ? "تم تحديث بيانات الموظف بنجاح" : "تمت إضافة الموظف الجديد بنجاح! 🎉");
      } else {
        const data = await res.json();
        alert(data.error || "فشل حفظ الموظف");
      }
    } catch (err) {
      console.error(err);
      alert("خطأ في الاتصال بالخادم أثناء حفظ الموظف");
    }
  };

  const handleDeleteUser = async (userToDelete: User) => {
    if (userToDelete.id === currentUser.id) {
      alert("لا يمكنك حذف الحساب الذي قمت بتسجيل الدخول به حالياً!");
      return;
    }
    if (!confirm(`هل أنت متأكد من رغبتك في حذف / تعطيل الموظف (${userToDelete.fullName})؟`)) {
      return;
    }

    try {
      const res = await fetch(`/api/users/${userToDelete.id}`, {
        method: "DELETE"
      });
      if (res.ok) {
        fetchAllData();
        alert("تم تعطيل وحذف الموظف بنجاح");
      } else {
        const data = await res.json();
        alert(data.error || "فشل حذف الموظف");
      }
    } catch (err) {
      console.error(err);
      alert("خطأ في الاتصال بالخادم أثناء حذف الموظف");
    }
  };

  const handleSaveInventoryItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inventoryForm.nameAr || inventoryForm.quantity === "" || inventoryForm.lowStockThreshold === "") {
      alert("الرجاء تعبئة كافة الحقول الأساسية");
      return;
    }

    const payload = {
      nameAr: inventoryForm.nameAr,
      unit: inventoryForm.unit,
      quantity: Number(inventoryForm.quantity),
      lowStockThreshold: Number(inventoryForm.lowStockThreshold),
      reason: inventoryForm.reason
    };

    try {
      let res;
      if (editingInventory) {
        res = await fetch(`/api/inventory/${editingInventory.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
      } else {
        res = await fetch("/api/inventory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
      }

      if (res.ok) {
        setShowInventoryModal(false);
        setEditingInventory(null);
        setInventoryForm({
          nameAr: "",
          unit: "كجم",
          quantity: "",
          lowStockThreshold: "",
          reason: "تحديث المخزون"
        });
        fetchAllData();
      } else {
        alert("فشل حفظ المادة الخام في المستودع");
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleDeleteInventoryItem = async (id: string) => {
    if (!confirm("هل أنت متأكد من حذف هذه المادة الخام من المستودع؟ سيؤدي ذلك أيضاً لإلغائها من وصفات المنتجات المرتبطة بها.")) return;
    try {
      const res = await fetch(`/api/inventory/${id}`, { method: "DELETE" });
      if (res.ok) {
        fetchAllData();
      } else {
        alert("فشل حذف المادة الخام");
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleSaveRecipe = async () => {
    if (!selectedProductForRecipe) return;
    
    // تصفية السطور الفارغة
    const ingredients = recipeIngredients
      .filter(ing => ing.inventoryItemId && ing.amount && Number(ing.amount) > 0)
      .map(ing => ({
        inventoryItemId: ing.inventoryItemId,
        amount: Number(ing.amount)
      }));

    try {
      const res = await fetch("/api/recipes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId: selectedProductForRecipe.id,
          ingredients
        })
      });

      if (res.ok) {
        setSelectedProductForRecipe(null);
        setRecipeIngredients([]);
        fetchAllData();
        alert("تم حفظ وصفة استهلاك المنتج بنجاح! 💾");
      } else {
        alert("فشل حفظ وصفة المنتج");
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleOpenAddCategory = () => {
    setEditingCategory(null);
    setCategoryForm({
      nameAr: "",
      nameEn: "",
      sortOrder: categories.length + 1
    });
    setShowCategoryModal(true);
  };

  const handleOpenEditCategory = (cat: Category) => {
    setEditingCategory(cat);
    setCategoryForm({
      nameAr: cat.nameAr,
      nameEn: cat.nameEn || "",
      sortOrder: cat.sortOrder || 1
    });
    setShowCategoryModal(true);
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!categoryForm.nameAr) {
      alert("يرجى إدخال اسم الفئة بالعربي");
      return;
    }

    try {
      const url = editingCategory ? `/api/categories/${editingCategory.id}` : "/api/categories";
      const method = editingCategory ? "PUT" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(categoryForm)
      });

      if (res.ok) {
        setShowCategoryModal(false);
        setEditingCategory(null);
        setCategoryForm({ nameAr: "", nameEn: "", sortOrder: 1 });
        fetchAllData();
      } else {
        alert("فشل حفظ الفئة");
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleDeleteCategory = async (id: string, name: string) => {
    if (!confirm(`هل أنت متأكد من رغبتك في حذف قسم "${name}"؟ لن يتم حذف الأصناف التابعة له بل ستصبح غير محددة.`)) return;
    try {
      const res = await fetch(`/api/categories/${id}`, {
        method: "DELETE"
      });
      if (res.ok) {
        fetchAllData();
      } else {
        alert("فشل حذف الفئة");
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleDeleteProduct = async (id: string) => {
    if (!confirm("هل أنت متأكد من رغبتك في حذف هذا الصنف من المنيو؟")) return;
    try {
      const res = await fetch(`/api/products/${id}`, {
        method: "DELETE"
      });
      if (res.ok) {
        fetchAllData();
      } else {
        alert("فشل حذف المنتج");
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleExportCSV = () => {
    if (!reportResult) return;
    const rows = [
      ["الفترة", scopeLabels[dateFilter], reportResult.from, reportResult.to, reportResult.timeZone, paymentLabels[transactionType]],
      ["النوع", "المرجع", "تاريخ العمل", "الوقت المحلي", "الدفع", "الصافي"],
      ...reportResult.exportRows.map((row: any) => [row.kind === "refund" ? "استرداد" : "بيع", row.id, row.date,
        new Date(row.timestamp).toLocaleString("ar", { timeZone: reportResult.timeZone }), row.methods, row.amount]),
      ["إجمالي الصافي", "", "", "", "", reportResult.totalSales],
    ];
    const cell = (value: unknown) => {
      let text = String(value ?? "");
      if (typeof value === "string" && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
      return '"' + text.replaceAll('"', '""') + '"';
    };
    const url = URL.createObjectURL(new Blob(["\uFEFF" + rows.map(row => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "تقرير_المبيعات_" + dateFilter + "_" + reportResult.to + ".csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  };

  const renderReportScope = () => <div className="space-y-2">
    <div className="flex flex-wrap items-end gap-3">
      <label className="text-xs font-bold">الفترة الزمنية
        <select className="block p-2 border rounded-xl bg-stone-50" value={dateFilter} onChange={event => setDateFilter(event.target.value as ReportScope)}>
          {Object.entries(scopeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="text-xs font-bold">الفواتير التي تحتوي طريقة الدفع
        <select className="block p-2 border rounded-xl bg-stone-50" value={transactionType} onChange={event => setTransactionType(event.target.value as ReportPayment)}>
          {Object.entries(paymentLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {dateFilter === "custom" && <>
        <label className="text-xs font-bold">من تاريخ <input className="block p-2 border rounded-xl" type="date" value={customFromDate} onChange={event => setCustomFromDate(event.target.value)} /></label>
        <label className="text-xs font-bold">إلى تاريخ <input className="block p-2 border rounded-xl" type="date" value={customToDate} onChange={event => setCustomToDate(event.target.value)} /></label>
      </>}
      <button type="button" disabled={!reportResult} onClick={handleExportCSV} className="px-3 py-2 bg-green-800 text-white rounded-xl text-xs font-bold disabled:opacity-50">تصدير CSV</button>
    </div>
    {reportResult && <p className="text-xs text-stone-600">{scopeLabels[dateFilter]} · {reportResult.from} — {reportResult.to} · <bdi>{reportResult.timeZone}</bdi></p>}
    {reportResult?.drawer && <p className="text-xs font-bold">افتتاحية الوردية {reportResult.drawer.openingCash.toFixed(2)} · الدرج المتوقع {reportResult.drawer.expectedCash.toFixed(2)} {settingsForm.currency}</p>}
    {reportResult && dateFilter === "shift" && !reportResult.drawer && <p className="text-xs text-stone-600">لا توجد وردية مفتوحة.</p>}
    {reportLoading && <p role="status" className="text-xs text-stone-600">جارٍ تحميل التقرير…</p>}
    {reportError && <p role="alert" className="text-xs text-red-700">{reportError}</p>}
  </div>;

  const filteredProducts = products.filter(p =>
    p.nameAr.toLowerCase().includes(searchQuery.toLowerCase()) ||
    (p.nameEn && p.nameEn.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  const filteredInvoices = latestOrders.filter(order => {
    if (invoiceSearchQuery.trim()) {
      const q = invoiceSearchQuery.toLowerCase();
      const orderNumString = String(order.orderNumber || "");
      const orderIdString = String(order.id || "").toLowerCase();
      const customerIdString = String(order.customerId || "").toLowerCase();
      const cashierNameString = String(order.cashierName || "").toLowerCase();
      const matchesSearch = 
        orderNumString.includes(q) || 
        orderIdString.includes(q) || 
        customerIdString.includes(q) ||
        cashierNameString.includes(q);
      if (!matchesSearch) return false;
    }

    if (invoiceFilterType !== "all") {
      if (order.orderType !== invoiceFilterType) return false;
    }

    return true;
  });

  return (
    <div className="flex-1 min-h-0 overflow-hidden bg-brand-bg flex flex-col font-sans">
      
      {/* Upper Navigation Panel */}
      <header className="bg-brand-primary text-white px-6 py-4 shadow-md shrink-0 flex items-center justify-between">
        <button
          onClick={onBack}
          className="flex items-center gap-1 text-sm bg-white/10 hover:bg-white/20 px-3.5 py-2 rounded-xl border border-white/10 transition-all font-bold"
        >
          <ArrowRight className="w-4 h-4" />
          <span>{recoveryOnly ? "رجوع إلى الاسترداد" : hasOpenShift ? "رجوع لكاشير البيع" : "فتح وردية للبيع"}</span>
        </button>

        <div className="text-center">
          <h2 className="text-xl font-bold">لوحة التحكم الإدارية الكبرى</h2>
          <p className="text-xs text-white/70">مرحباً، {currentUser.fullName} ({currentUser.role === 'admin' ? 'المدير العام' : 'مدير صالة'})</p>
        </div>

        <button
          onClick={fetchAllData}
          disabled={loading}
          className="p-2 hover:bg-white/10 rounded-xl text-white transition-all border border-white/10"
          title="تحديث البيانات"
        >
          <RefreshCw className={`w-5 h-5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </header>

      {/* Grid wrapper for panel tabs & workspace */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
        
        {/* Sidebar tabs */}
        <nav className="w-full md:w-64 max-h-44 md:max-h-none bg-brand-dark text-white border-l border-brand-primary p-4 space-y-1 overflow-y-auto shrink-0">
          <button
            onClick={() => setActiveTab("overview")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "overview" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <TrendingUp className="w-4 h-4" />
            <span>نظرة عامة والتحليلات</span>
          </button>
          {!recoveryOnly && <button
            onClick={() => setActiveTab("live")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "live" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <Radio className="w-4 h-4 text-emerald-600" />
            <span>المراقبة اللحظية (مباشر)</span>
          </button>}
          <button
            onClick={() => setActiveTab("eod")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "eod" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <FileText className="w-4 h-4 text-current" />
            <span>تقرير نهاية اليوم الشامل</span>
          </button>
          {!recoveryOnly && <>
          <button
            onClick={() => setActiveTab("menu")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "menu" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <List className="w-4 h-4" />
            <span>إدارة المنيو والأصناف</span>
          </button>
          <button
            onClick={() => setActiveTab("tables")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "tables" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <Map className="w-4 h-4" />
            <span>خارطة الصالة والطاولات</span>
          </button>
          <button
            onClick={() => setActiveTab("inventory")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "inventory" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <Package className="w-4 h-4" />
            <span>إدارة المخازن والمستودع</span>
          </button>
          <button
            onClick={() => setActiveTab("purchasing")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "purchasing" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <ShoppingBag className="w-4 h-4" />
            <span>المشتريات والموردين</span>
          </button>
          <button
            onClick={() => setActiveTab("customers")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "customers" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <UserCheck className="w-4 h-4" />
            <span>إدارة العملاء CRM</span>
          </button>
          <button
            onClick={() => setActiveTab("finances")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "finances" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <DollarSign className="w-4 h-4" />
            <span>الحسابات والمالية</span>
          </button>
          <button
            onClick={() => setActiveTab("staff")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "staff" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <Users className="w-4 h-4" />
            <span>الموظفون والصلاحيات</span>
          </button>
          </>}
          <button
            onClick={() => setActiveTab("shifts")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "shifts" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <Calendar className="w-4 h-4" />
            <span>سجل الورديات المقفلة</span>
          </button>
          
          <button
            onClick={() => setActiveTab("reports")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "reports" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <BarChart2 className="w-4 h-4" />
            <span>التقارير المتقدمة والفواتير</span>
          </button>

          {!recoveryOnly && <button
            onClick={() => setActiveTab("audit")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "audit" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <Clock className="w-4 h-4 text-amber-600" />
            <span>سجل تدقيق العمليات (Audit)</span>
          </button>}

          {(!recoveryOnly || currentUser.role === "admin") && <button
            onClick={() => setActiveTab("settings")}
            className={`w-full py-3 px-4 rounded-xl font-bold text-sm text-right flex items-center justify-between transition-all ${
              activeTab === "settings" ? "bg-brand-surface text-brand-ink" : "text-white hover:bg-white/15"
            }`}
          >
            <Settings className="w-4 h-4" />
            <span>{recoveryOnly ? "النسخ الاحتياطي والاستعادة" : "إعدادات النظام والطباعة"}</span>
          </button>}
        </nav>

        {/* Dynamic Workspace Container */}
        <main className="flex-1 min-h-0 overflow-y-auto p-6 text-right">
          
          {activeTab === "overview" && (
            <div className="space-y-6">
              
              {/* Filter controls panel */}
              <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm space-y-4 text-right">
                {renderReportScope()}
              </div>

              {/* Stat Cards */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm">
                  <div className="flex justify-between items-start">
                    <span className="p-3 bg-green-50 rounded-xl text-brand-ink">
                      <DollarSign className="w-6 h-6" />
                    </span>
                    <p className="text-xs text-stone-500 font-bold">إجمالي المبيعات المحصلة</p>
                  </div>
                  <p className="text-3xl font-extrabold text-brand-ink font-mono mt-3">{(analytics?.totalSales || 0).toFixed(2)} <span className="text-sm font-sans">ر.س</span></p>
                </div>

                <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm">
                  <div className="flex justify-between items-start">
                    <span className="p-3 bg-blue-50 rounded-xl text-blue-600">
                      <ShoppingCart className="w-6 h-6" />
                    </span>
                    <p className="text-xs text-stone-500 font-bold">إجمالي فواتير الصالة سفري / محلي</p>
                  </div>
                  <p className="text-3xl font-extrabold text-brand-text font-mono mt-3">{analytics?.orderCount} <span className="text-sm font-sans">فواتير</span></p>
                </div>

                <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm">
                  <div className="flex justify-between items-start">
                    <span className="p-3 bg-amber-50 rounded-xl text-amber-600">
                      <TrendingUp className="w-6 h-6" />
                    </span>
                    <p className="text-xs text-stone-500 font-bold">متوسط قيمة الفاتورة</p>
                  </div>
                  <p className="text-3xl font-extrabold text-brand-text font-mono mt-3">{(analytics?.avgOrderValue || 0).toFixed(2)} <span className="text-sm font-sans">ر.س</span></p>
                </div>

                <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm">
                  <div className="flex justify-between items-start">
                    <span className="p-3 bg-emerald-50 rounded-xl text-emerald-700">
                      <TrendingUp className="w-6 h-6" />
                    </span>
                    <p className="text-xs text-stone-500 font-bold">صافي الأرباح المقدرة</p>
                  </div>
                  <p className="text-3xl font-extrabold text-emerald-800 font-mono mt-3">{(analytics?.profit || 0).toFixed(2)} <span className="text-sm font-sans">ر.س</span></p>
                </div>
              </div>

              {/* Charts Zone */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Bar Chart Daily */}
                <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm lg:col-span-2 space-y-4">
                  <h3 className="font-bold text-brand-text flex items-center justify-between text-right">
                    <span className="text-xs text-stone-400 font-normal">تحديث لحظي كل 30 ثانية</span>
                    <span>المبيعات حسب تاريخ العمل</span>
                  </h3>
                  
                  <div className="h-64 w-full text-xs font-bold" dir="ltr">
                    {analytics?.chartData && analytics.chartData.length > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={analytics.chartData}>
                          <CartesianGrid strokeDasharray="3 3" />
                          <XAxis dataKey="date" />
                          <YAxis />
                          <Tooltip formatter={(value) => `${value} ر.س`} />
                          <Bar dataKey="sales" fill="var(--color-brand-chart-primary)" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    ) : (
                      <div className="h-full flex items-center justify-center text-stone-400">
                        لا توجد بيانات كافية لعرض الرسم البياني
                      </div>
                    )}
                  </div>
                </div>

                {/* Pie Chart Categories */}
                <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm space-y-4">
                  <h3 className="font-bold text-brand-text text-right">توزيع المبيعات بحسب الفئات</h3>
                  
                  <div className="h-44 w-full" dir="ltr">
                    {analytics?.categorySales && analytics.categorySales.length > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={analytics.categorySales}
                            cx="50%"
                            cy="50%"
                            innerRadius={40}
                            outerRadius={65}
                            fill="var(--color-brand-chart-primary)"
                            paddingAngle={5}
                            dataKey="value"
                          >
                            {analytics.categorySales.map((entry: any, index: number) => (
                              <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                            ))}
                          </Pie>
                          <Tooltip formatter={(value) => `${value} ر.س`} />
                        </PieChart>
                      </ResponsiveContainer>
                    ) : (
                      <div className="h-full flex items-center justify-center text-stone-400">
                        لا توجد مبيعات مسجلة
                      </div>
                    )}
                  </div>

                  {/* Pie Legend list */}
                  <div className="space-y-1.5 max-h-24 overflow-y-auto">
                    {(analytics?.categorySales || []).map((entry: any, index: number) => (
                      <div key={entry.name} className="flex items-center justify-between text-xs">
                        <span className="font-bold font-mono text-brand-text">{entry.value.toFixed(2)} ر.س</span>
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-brand-ink">{entry.name}</span>
                          <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ backgroundColor: COLORS[index % COLORS.length] }}></span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Lists section (Top selling & staff performance) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                
                {/* Top selling */}
                <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm space-y-3 text-right">
                  <h3 className="font-bold text-brand-text">الأصناف الأكثر مبيعاً ورواجاً</h3>
                  <div className="divide-y divide-stone-100">
                    {(analytics?.topSelling || []).map((item: any, i: number) => (
                      <div key={item.name} className="flex justify-between items-center py-2.5">
                        <span className="px-2.5 py-1 bg-brand-surface text-brand-ink rounded-lg text-xs font-bold font-mono">
                          {item.qty} مبيعات
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="w-5 h-5 rounded-full bg-brand-bg text-stone-500 flex items-center justify-center font-bold text-xs">{i + 1}</span>
                          <span className="text-xs font-bold text-brand-ink">{item.name}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Staff performance */}
                <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm space-y-3 text-right">
                  <h3 className="font-bold text-brand-text">أداء الكواشير والمبيعات المحققة</h3>
                  <div className="divide-y divide-stone-100">
                    {(analytics?.staffPerformance || []).map((staff: any) => (
                      <div key={staff.name} className="flex justify-between items-center py-2.5">
                        <span className="font-extrabold text-brand-ink font-mono text-xs">
                          {staff.sales.toFixed(2)} ر.س
                        </span>
                        <span className="text-xs font-bold text-brand-ink">{staff.name}</span>
                      </div>
                    ))}
                  </div>
                </div>

              </div>

            </div>
          )}

          {activeTab === "menu" && (
            <div className="space-y-6 text-right">
              
              {/* Menu Sub-tabs (الأصناف والمنتجات vs الأقسام والتصنيفات) */}
              <div className="flex flex-col sm:flex-row gap-4 items-center justify-between bg-brand-card border border-stone-200 p-4 rounded-2xl shadow-sm">
                <div className="flex gap-2 bg-brand-bg p-1 rounded-xl">
                  <button
                    onClick={() => setMenuSubTab("products")}
                    className={`px-5 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                      menuSubTab === "products"
                        ? "bg-brand-primary text-white shadow"
                        : "text-stone-600 hover:bg-stone-200/60"
                    }`}
                  >
                    <ShoppingBag className="w-4 h-4" />
                    <span>قائمة الأصناف والمنتجات ({products.length})</span>
                  </button>

                  <button
                    onClick={() => setMenuSubTab("categories")}
                    className={`px-5 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                      menuSubTab === "categories"
                        ? "bg-brand-primary text-white shadow"
                        : "text-stone-600 hover:bg-stone-200/60"
                    }`}
                  >
                    <List className="w-4 h-4" />
                    <span>إدارة الأقسام والتصنيفات ({categories.length})</span>
                  </button>
                </div>

                <div className="flex gap-2 w-full sm:w-auto justify-end">
                  {menuSubTab === "products" ? (
                    <button
                      onClick={() => {
                        setEditingProduct(null);
                        setProductForm({
                          nameAr: "",
                          nameEn: "",
                          categoryId: selectedMenuCategory !== "all" ? selectedMenuCategory : (categories[0]?.id || ""),
                          price: "",
                          deliveryPrice: "",
                          cost: "",
                          trackInventory: false,
                          quantity: "",
                          image: "",
                          imageBase64: ""
                        });
                        setShowProductModal(true);
                      }}
                      className="px-5 py-2.5 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-extrabold shadow flex items-center gap-2 transition-all"
                    >
                      <Plus className="w-4 h-4" />
                      <span>إضافة صنف جديد</span>
                    </button>
                  ) : (
                    <button
                      onClick={handleOpenAddCategory}
                      className="px-5 py-2.5 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-extrabold shadow flex items-center gap-2 transition-all"
                    >
                      <Plus className="w-4 h-4" />
                      <span>إضافة قسم جديد</span>
                    </button>
                  )}
                </div>
              </div>

              {/* VIEW 1: CATEGORIES MANAGEMENT */}
              {menuSubTab === "categories" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="font-extrabold text-brand-text text-sm">أقسام المنيو وتصنيفاته</h3>
                      <p className="text-xs text-stone-400 mt-0.5">يمكنك هنا تعديل أسماء الأقسام، ترتيبها، أو إضافة وحذف أي قسم بسهولة.</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                    {categories.map((cat, idx) => {
                      const count = products.filter(p => p.categoryId === cat.id).length;
                      return (
                        <div
                          key={cat.id}
                          className="bg-brand-card border border-stone-200 hover:border-green-400 rounded-2xl p-5 shadow-sm transition-all flex flex-col justify-between"
                        >
                          <div className="flex items-center justify-between">
                            <span className="w-8 h-8 rounded-xl bg-green-50 text-brand-ink font-mono font-extrabold text-xs flex items-center justify-center border border-green-200">
                              #{idx + 1}
                            </span>
                            <span className="bg-brand-bg text-stone-600 px-2 py-0.5 rounded-full text-[10px] font-bold">
                              {count} صنف
                            </span>
                          </div>

                          <div className="my-4">
                            <h4 className="font-extrabold text-brand-text text-base">{cat.nameAr}</h4>
                            <p className="text-xs text-stone-400 font-mono mt-1">{cat.nameEn || "-"}</p>
                          </div>

                          <div className="flex items-center justify-between border-t border-stone-100 pt-3">
                            <button
                              onClick={() => {
                                setSelectedMenuCategory(cat.id);
                                setMenuSubTab("products");
                              }}
                              className="text-[11px] font-bold text-brand-ink hover:underline"
                            >
                              عرض الأصناف 👈
                            </button>

                            <div className="flex gap-1.5">
                              <button
                                onClick={() => handleOpenEditCategory(cat)}
                                className="p-2 text-stone-500 hover:text-brand-ink hover:bg-green-50 rounded-xl transition-all"
                                title="تعديل اسم القسم"
                              >
                                <Edit2 className="w-4 h-4" />
                              </button>
                              <button
                                onClick={() => handleDeleteCategory(cat.id, cat.nameAr)}
                                className="p-2 text-stone-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-all"
                                title="حذف القسم"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* VIEW 2: PRODUCTS MANAGEMENT WITH CATEGORY TABS & SEARCH */}
              {menuSubTab === "products" && (
                <div className="space-y-4">
                  {/* Category Filter Chips Bar */}
                  <div className="bg-brand-card border border-stone-200 rounded-2xl p-3 flex gap-2 overflow-x-auto scrollbar-none items-center">
                    <span className="text-xs font-extrabold text-stone-500 shrink-0 ml-2">تصفية حسب القسم:</span>
                    <button
                      onClick={() => setSelectedMenuCategory("all")}
                      className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 border ${
                        selectedMenuCategory === "all"
                          ? "bg-brand-primary border-brand-primary text-white shadow-sm"
                          : "border-stone-200 hover:bg-stone-50 text-stone-600"
                      }`}
                    >
                      الكل ({products.length})
                    </button>
                    {categories.map((c) => {
                      const cCount = products.filter(p => p.categoryId === c.id).length;
                      return (
                        <button
                          key={c.id}
                          onClick={() => setSelectedMenuCategory(c.id)}
                          className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 border ${
                            selectedMenuCategory === c.id
                              ? "bg-brand-primary border-brand-primary text-white shadow-sm"
                              : "border-stone-200 hover:bg-stone-50 text-stone-600"
                          }`}
                        >
                          {c.nameAr} ({cCount})
                        </button>
                      );
                    })}
                  </div>

                  {/* Search Bar */}
                  <div className="relative w-full">
                    <Search className="absolute right-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="ابحث بالاسم العربي، الإنجليزي، أو الباركود..."
                      className="w-full pr-10 pl-4 py-2.5 border border-stone-200 rounded-xl bg-brand-card text-xs text-right focus:outline-none focus:border-brand-primary shadow-sm"
                    />
                  </div>

                  {/* Table list products */}
                  <div className="bg-brand-card border border-stone-200 rounded-2xl overflow-hidden shadow-sm">
                    <table className="w-full text-right text-xs">
                      <thead className="bg-stone-50 border-b border-stone-100 text-stone-500 font-bold">
                        <tr>
                          <th className="p-4">الصورة</th>
                          <th className="p-4">اسم المنتج (عربي)</th>
                          <th className="p-4">الاسم بالإنجليزية</th>
                          <th className="p-4">القسم التابع له</th>
                          <th className="p-4 text-left">سعر البيع</th>
                          <th className="p-4 text-left text-amber-700">سعر التطبيقات</th>
                          <th className="p-4 text-left">التكلفة</th>
                          <th className="p-4 text-center">المستودع</th>
                          <th className="p-4 text-center">الكمية</th>
                          <th className="p-4 text-center">خيارات</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100 font-medium">
                        {products
                          .filter((prod) => {
                            const matchCat = selectedMenuCategory === "all" || prod.categoryId === selectedMenuCategory;
                            const matchSearch =
                              !searchQuery ||
                              prod.nameAr.toLowerCase().includes(searchQuery.toLowerCase()) ||
                              (prod.nameEn && prod.nameEn.toLowerCase().includes(searchQuery.toLowerCase())) ||
                              (prod.barcode && prod.barcode.includes(searchQuery));
                            return matchCat && matchSearch;
                          })
                          .map((prod) => {
                            const cat = categories.find(c => c.id === prod.categoryId);
                            return (
                              <tr key={prod.id} className="hover:bg-stone-50/50">
                                <td className="p-3">
                                  {prod.image ? (
                                    <img
                                      src={prod.image.startsWith("data:") ? prod.image : `/uploads/${prod.image}`}
                                      alt={prod.nameAr}
                                      className="w-10 h-10 rounded-lg object-cover border border-stone-200 shadow-sm"
                                    />
                                  ) : (
                                    <div className="w-10 h-10 rounded-lg bg-green-50 text-brand-ink flex items-center justify-center font-bold text-xs border border-green-100">
                                      {prod.nameAr.slice(0, 2)}
                                    </div>
                                  )}
                                </td>
                                <td className="p-4 font-bold text-brand-text">{prod.nameAr}</td>
                                <td className="p-4 text-stone-500 font-mono">{prod.nameEn || "-"}</td>
                                <td className="p-4 text-brand-ink font-bold">
                                  <span className="bg-brand-bg px-2.5 py-1 rounded-lg text-[11px]">
                                    {cat ? cat.nameAr : "غير محدد"}
                                  </span>
                                </td>
                                <td className="p-4 text-left font-bold font-mono text-brand-ink">{prod.price.toFixed(2)} ر.س</td>
                                <td className="p-4 text-left font-bold font-mono text-amber-700">
                                  {prod.deliveryPrice ? `${Number(prod.deliveryPrice).toFixed(2)} ر.س` : <span className="text-stone-300 font-normal">نفس البيع</span>}
                                </td>
                                <td className="p-4 text-left font-mono text-stone-500">{prod.cost.toFixed(2)} ر.س</td>
                                <td className="p-4 text-center font-bold">
                                  {prod.trackInventory ? (
                                    <span className="bg-green-50 text-green-700 px-2 py-0.5 rounded text-[10px]">مفعل</span>
                                  ) : (
                                    <span className="bg-brand-bg text-stone-500 px-2 py-0.5 rounded text-[10px]">غير مفعل</span>
                                  )}
                                </td>
                                <td className="p-4 text-center font-mono font-bold text-brand-ink">
                                  {prod.trackInventory ? prod.quantity : "—"}
                                </td>
                                <td className="p-4 flex gap-1.5 justify-center">
                                  <button
                                    onClick={() => {
                                      setEditingProduct(prod);
                                      setProductForm({
                                        nameAr: prod.nameAr,
                                        nameEn: prod.nameEn || "",
                                        categoryId: prod.categoryId,
                                        price: String(prod.price),
                                        deliveryPrice: prod.deliveryPrice ? String(prod.deliveryPrice) : "",
                                        cost: String(prod.cost),
                                        trackInventory: prod.trackInventory,
                                        quantity: String(prod.quantity || 0),
                                        image: prod.image || "",
                                        imageBase64: ""
                                      });
                                      setShowProductModal(true);
                                    }}
                                    className="p-1.5 text-stone-500 hover:text-brand-ink hover:bg-green-50 rounded-lg transition-all"
                                    title="تعديل المنتج"
                                  >
                                    <Edit2 className="w-4 h-4" />
                                  </button>
                                  <button
                                    onClick={() => handleDeleteProduct(prod.id)}
                                    className="p-1.5 text-stone-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-all"
                                    title="حذف المنتج"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

            </div>
          )}

          {activeTab === "tables" && (
            <div className="space-y-6">
              
              <div className="bg-brand-card border border-stone-200 rounded-xl p-5 space-y-4">
                <h3 className="font-bold text-brand-text text-right">مخطط وجدول الطاولات في الصالة</h3>
                <p className="text-xs text-stone-400">
                  معاينة وترتيب طاولات الصالون لتسهيل حجز العملاء وإسناد الندل لكل طلب داين إن.
                </p>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-4">
                  {tables.map((tbl) => (
                    <div
                      key={tbl.id}
                      className={`border rounded-xl p-5 shadow-sm text-center space-y-2 ${
                        tbl.status === "free"
                          ? "bg-green-50/50 border-green-200 text-green-900"
                          : tbl.status === "occupied"
                          ? "bg-orange-50/50 border-orange-200 text-orange-900"
                          : "bg-red-50/50 border-red-200 text-red-900"
                      }`}
                    >
                      <div className="w-10 h-10 rounded-full bg-brand-card flex items-center justify-center mx-auto shadow font-extrabold text-brand-ink">
                        {tbl.seats}
                      </div>
                      <p className="font-extrabold text-sm text-brand-text">{tbl.label}</p>
                      <p className="text-[10px] font-bold">
                        {tbl.status === "free" ? "متاحة ✅" : tbl.status === "occupied" ? "مشغولة عملاء 🍽️" : "محجوزة 🔒"}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

            </div>
          )}

          {activeTab === "inventory" && (
            <div className="space-y-6">
              
              {/* Sub-tabs selector */}
              <div className="flex bg-brand-bg p-1.5 rounded-2xl gap-2 w-fit select-none font-bold text-xs">
                <button
                  onClick={() => setInventorySubTab("items")}
                  className={`px-4 py-2 rounded-xl transition-all ${
                    inventorySubTab === "items" ? "bg-brand-card text-brand-ink shadow-sm" : "text-stone-500 hover:bg-stone-50"
                  }`}
                >
                  المستودع والمواد الخام
                </button>
                <button
                  onClick={() => setInventorySubTab("recipes")}
                  className={`px-4 py-2 rounded-xl transition-all ${
                    inventorySubTab === "recipes" ? "bg-brand-card text-brand-ink shadow-sm" : "text-stone-500 hover:bg-stone-50"
                  }`}
                >
                  وصفات استهلاك المنتجات (المكونات)
                </button>
              </div>

              {inventorySubTab === "items" && (
                <div className="space-y-6 duration-150">
                  {/* Low inventory alert zones */}
                  {inventory.some(item => item.quantity <= item.lowStockThreshold) && (
                    <div className="bg-amber-50 border-r-4 border-amber-500 rounded-xl p-4 text-amber-900 text-xs text-right space-y-2">
                      <p className="font-bold flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                        <span>تنبيه: أصناف شارفت على النفاد في المستودعات (نقص عن الحد الأدنى)</span>
                      </p>
                      <p className="text-amber-700">
                        يوجد بعض مستلزمات المطبخ والمخزن التي انخفضت كميتها الفعالة عن حد الأمان الموصى به. يرجى مراجعة توريد بضائع جديدة.
                      </p>
                    </div>
                  )}

                  <div className="bg-brand-card border border-stone-200 rounded-2xl overflow-hidden shadow-sm">
                    <div className="p-5 border-b border-stone-100 flex items-center justify-between flex-row-reverse">
                      <button
                        onClick={() => {
                          setEditingInventory(null);
                          setInventoryForm({
                            nameAr: "",
                            unit: "كجم",
                            quantity: "",
                            lowStockThreshold: "",
                            reason: "تهيئة الرصيد الافتتاحي"
                          });
                          setShowInventoryModal(true);
                        }}
                        className="px-4 py-2 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-bold shadow flex items-center gap-1.5"
                      >
                        <Plus className="w-4 h-4" />
                        <span>إضافة مادة خام جديدة</span>
                      </button>
                      <h3 className="font-bold text-brand-text text-right">المواد الخام ومستلزمات المستودع</h3>
                    </div>

                    <table className="w-full text-right text-xs">
                      <thead className="bg-stone-50 border-b border-stone-100 text-stone-500 font-bold">
                        <tr>
                          <th className="p-4">اسم المادة الخام</th>
                          <th className="p-4 text-center">الوحدة الاساسية</th>
                          <th className="p-4 text-center">الكمية المتوفرة حالياً</th>
                          <th className="p-4 text-center">حد النقص والأمان</th>
                          <th className="p-4 text-center">الحالة</th>
                          <th className="p-4 text-center">الإجراءات</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100 font-medium">
                        {inventory.map((item) => {
                          const isLow = item.quantity <= item.lowStockThreshold;
                          return (
                            <tr key={item.id} className="hover:bg-stone-50/50">
                              <td className="p-4 font-bold text-brand-text">{item.nameAr}</td>
                              <td className="p-4 text-center text-stone-500">{item.unit}</td>
                              <td className={`p-4 text-center font-mono font-bold ${isLow ? "text-red-600" : "text-brand-ink"}`}>
                                {item.quantity} {item.unit}
                              </td>
                              <td className="p-4 text-center font-mono text-stone-500">{item.lowStockThreshold} {item.unit}</td>
                              <td className="p-4 text-center">
                                {isLow ? (
                                  <span className="bg-red-50 text-red-600 border border-red-100 px-2.5 py-1 rounded-full text-[10px] font-bold">
                                    عجز / تزويد مطلوب ⚠️
                                  </span>
                                ) : (
                                  <span className="bg-green-50 text-green-700 border border-green-100 px-2.5 py-1 rounded-full text-[10px] font-bold">
                                    سليم / آمن ✅
                                  </span>
                                )}
                              </td>
                              <td className="p-4 text-center flex items-center justify-center gap-2">
                                <button
                                  onClick={() => {
                                    setEditingInventory(item);
                                    setInventoryForm({
                                      nameAr: item.nameAr,
                                      unit: item.unit,
                                      quantity: String(item.quantity),
                                      lowStockThreshold: String(item.lowStockThreshold),
                                      reason: "تعديل يدوي للمخزون"
                                    });
                                    setShowInventoryModal(true);
                                  }}
                                  className="p-1 text-blue-600 hover:bg-blue-50 rounded"
                                  title="تعديل"
                                >
                                  <Edit2 className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={() => handleDeleteInventoryItem(item.id)}
                                  className="p-1 text-red-500 hover:bg-red-50 rounded"
                                  title="حذف"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                                {isLow && (
                                  <button
                                    onClick={() => {
                                      setPurchaseRequestItemId(item.id);
                                      setActiveTab("purchasing");
                                    }}
                                    className="px-2 py-1 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 rounded text-[10px] font-bold transition-all"
                                    title="طلب شراء"
                                  >
                                    طلب شراء 🛒
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {inventorySubTab === "recipes" && (
                <div className="bg-brand-card border border-stone-200 rounded-2xl overflow-hidden shadow-sm duration-150">
                  <div className="p-5 border-b border-stone-100">
                    <h3 className="font-bold text-brand-text text-right">وصفات ومعدلات استهلاك المنتجات من المستودع</h3>
                  </div>

                  <table className="w-full text-right text-xs">
                    <thead className="bg-stone-50 border-b border-stone-100 text-stone-500 font-bold">
                      <tr>
                        <th className="p-4">اسم المنتج بالمنيو</th>
                        <th className="p-4">التصنيف</th>
                        <th className="p-4 text-center">سعر البيع</th>
                        <th className="p-4 text-center">حالة الوصفة ومكونات الاستهلاك</th>
                        <th className="p-4 text-center">الإجراءات</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 font-medium">
                      {products.map((product) => {
                        const recipe = recipes.find(r => r.productId === product.id);
                        const hasRecipe = recipe && recipe.ingredients && recipe.ingredients.length > 0;
                        const category = categories.find(c => c.id === product.categoryId);
                        return (
                          <tr key={product.id} className="hover:bg-stone-50/50">
                            <td className="p-4 font-bold text-brand-text">{product.nameAr}</td>
                            <td className="p-4 text-stone-500">{category?.nameAr || "غير مصنف"}</td>
                            <td className="p-4 text-center font-mono text-brand-ink">{product.price.toFixed(2)} ر.س</td>
                            <td className="p-4 text-center">
                              {hasRecipe ? (
                                <span className="bg-green-50 text-green-700 border border-green-100 px-3 py-1 rounded-full text-[10px] font-bold">
                                  وصفة مفعّلة ({recipe.ingredients.length} مكونات) 🥗
                                </span>
                              ) : (
                                <span className="bg-stone-50 text-stone-400 border border-stone-200 px-3 py-1 rounded-full text-[10px] font-bold">
                                  تتبع مباشر (لا توجد وصفة) ⚙️
                                </span>
                              )}
                            </td>
                            <td className="p-4 text-center">
                              <button
                                onClick={() => {
                                  setSelectedProductForRecipe(product);
                                  if (hasRecipe) {
                                    setRecipeIngredients(
                                      recipe.ingredients.map((ing: any) => ({
                                        inventoryItemId: ing.inventoryItemId,
                                        amount: String(ing.amount)
                                      }))
                                    );
                                  } else {
                                    setRecipeIngredients([{ inventoryItemId: "", amount: "" }]);
                                  }
                                }}
                                className="px-3 py-1 bg-brand-bg hover:bg-stone-200 text-brand-ink rounded-lg text-[10px] font-bold transition-all"
                              >
                                تعديل الوصفة والمكونات 🛠️
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

            </div>
          )}

          {activeTab === "purchasing" && (
            <PurchasingTab
              inventoryItems={inventory}
              fetchInventory={fetchAllData}
              initialInventoryItemId={purchaseRequestItemId || undefined}
              onNavigateToNewOrder={(itemId) => setPurchaseRequestItemId(itemId)}
            />
          )}

          {activeTab === "customers" && (
            <CustomersTab
              currentUser={currentUser}
              currency={settingsForm.currency}
            />
          )}

          {activeTab === "finances" && (
            <FinancesTab
              currentUser={currentUser}
              currency={settingsForm.currency}
            />
          )}

          {activeTab === "staff" && (
            <div className="space-y-6">
              
              <div className="bg-brand-card border border-stone-200 rounded-2xl overflow-hidden shadow-sm">
                <div className="p-5 border-b border-stone-100 flex items-center justify-between">
                  <button
                    onClick={handleOpenAddUser}
                    className="px-4 py-2 bg-brand-primary hover:bg-brand-dark text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow transition-all"
                  >
                    <Plus className="w-4 h-4" />
                    <span>إضافة موظف جديد</span>
                  </button>
                  <div>
                    <h3 className="font-bold text-brand-text text-right text-base">إدارة الموظفين وكوادر العمل</h3>
                    <p className="text-xs text-stone-500 text-right mt-0.5">إضافة كاشيرات، مدراء، ندل، وضبط رمز الدخول السريع (PIN)</p>
                  </div>
                </div>
                
                <table className="w-full text-right text-xs">
                  <thead className="bg-stone-50 border-b border-stone-100 text-stone-500 font-bold">
                    <tr>
                      <th className="p-4">الاسم الكامل</th>
                      <th className="p-4">اسم المستخدم</th>
                      <th className="p-4">الدور الوظيفي والصلاحيات</th>
                      <th className="p-4 text-center">رمز الدخول السريع PIN</th>
                      <th className="p-4 text-center">الحالة</th>
                      <th className="p-4 text-center">الإجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 font-medium">
                    {users.map((u) => (
                      <tr key={u.id} className="hover:bg-stone-50/50">
                        <td className="p-4 font-bold text-brand-text flex items-center gap-2">
                          <div className="w-8 h-8 rounded-full bg-brand-bg border border-stone-200 flex items-center justify-center text-stone-600 font-bold text-xs">
                            {u.fullName.slice(0, 2)}
                          </div>
                          <span>{u.fullName}</span>
                        </td>
                        <td className="p-4 font-mono text-stone-400">{u.username || "—"}</td>
                        <td className="p-4">
                          <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold ${
                            u.role === "admin"
                              ? "bg-red-50 text-red-700 border border-red-200"
                              : u.role === "manager"
                              ? "bg-purple-50 text-purple-700 border border-purple-200"
                              : u.role === "cashier"
                              ? "bg-green-50 text-green-700 border border-green-200"
                              : "bg-blue-50 text-blue-700 border border-blue-200"
                          }`}>
                            {u.role === "admin" ? "مدير عام (أدمن)" : u.role === "manager" ? "مدير صالة" : u.role === "cashier" ? "كاشير الصندوق" : "نادل خدمة"}
                          </span>
                        </td>
                        <td className="p-4 text-center font-mono font-bold text-brand-ink">
                          <span className="bg-brand-bg px-2 py-1 rounded-lg border border-stone-200">
                            {u.pinCode || "••••"}
                          </span>
                        </td>
                        <td className="p-4 text-center">
                          <span className="bg-green-50 text-green-700 border border-green-200 px-2 py-0.5 rounded text-[10px] font-bold">نشط</span>
                        </td>
                        <td className="p-4 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <button
                              onClick={() => handleOpenEditUser(u)}
                              className="p-1.5 hover:bg-brand-bg text-stone-600 rounded-lg transition-all"
                              title="تعديل الموظف"
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleDeleteUser(u)}
                              disabled={u.id === currentUser.id}
                              className="p-1.5 hover:bg-red-50 text-red-500 disabled:opacity-30 rounded-lg transition-all"
                              title="حذف / تعطيل الموظف"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {users.length === 0 && (
                      <tr>
                        <td colSpan={6} className="p-8 text-center text-stone-400">
                          لا يوجد موظفون مسجلون حالياً. اضغط على "إضافة موظف جديد" للبدء.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

            </div>
          )}

          {activeTab === "shifts" && (
            <div className="space-y-6">
              
              <div className="bg-brand-card border border-stone-200 rounded-2xl overflow-hidden shadow-sm">
                <div className="p-5 border-b border-stone-100">
                  <h3 className="font-bold text-brand-text text-right">سجل الورديات Ledger Book</h3>
                </div>
                
                <table className="w-full text-right text-xs">
                  <thead className="bg-stone-50 border-b border-stone-100 text-stone-500 font-bold">
                    <tr>
                      <th className="p-4">رقم الوردية</th>
                      <th className="p-4">اسم الكاشير المستلم</th>
                      <th className="p-4">تاريخ ووقت الفتح</th>
                      <th className="p-4">تاريخ ووقت الإغلاق</th>
                      <th className="p-4 text-left">العهدة الابتدائية</th>
                      <th className="p-4 text-left">الرصيد الفعلي</th>
                      <th className="p-4 text-left">العجز / الزيادة</th>
                      <th className="p-4 text-center">حالة الصندوق</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 font-medium">
                    {shifts.map((sh) => (
                      <tr key={sh.id} className="hover:bg-stone-50/50">
                        <td className="p-4 font-bold text-brand-text">وردية #{sh.shiftNumber}</td>
                        <td className="p-4 font-bold text-brand-ink">{sh.cashierName}</td>
                        <td className="p-4 text-stone-500 font-mono text-[10px]">{new Date(sh.openedAt).toLocaleString("ar-EG")}</td>
                        <td className="p-4 text-stone-500 font-mono text-[10px]">
                          {sh.closedAt ? new Date(sh.closedAt).toLocaleString("ar-EG") : "شغالة حالياً"}
                        </td>
                        <td className="p-4 text-left font-mono">{sh.openingCash.toFixed(2)} ر.س</td>
                        <td className="p-4 text-left font-mono">{sh.closingCash ? sh.closingCash.toFixed(2) : "-"}</td>
                        <td className={`p-4 text-left font-mono font-bold ${
                          (sh.cashDifference || 0) < 0
                            ? "text-red-600"
                            : (sh.cashDifference || 0) > 0
                            ? "text-blue-600"
                            : "text-green-600"
                        }`}>
                          {sh.cashDifference ? `${sh.cashDifference.toFixed(2)} ر.س` : "0.00 ر.س"}
                        </td>
                        <td className="p-4 text-center">
                          {sh.status === "open" ? (
                            <span className="bg-green-50 text-green-700 border border-green-100 px-2 py-0.5 rounded text-[10px] font-bold">مفتوحة للبيع</span>
                          ) : (
                            <div className="flex flex-col items-center gap-1">
                              <span className="bg-brand-bg text-stone-500 border border-stone-200 px-2 py-0.5 rounded text-[10px] font-bold">مغلقة ومقفلة</span>
                              {sh.zReport && <button type="button" className="text-green-800 underline text-[10px]" onClick={async () => {
                                try {
                                  const result = await printShiftHtml(finalizedZReportHtml(sh));
                                  if (!result.printed) alert(result.message);
                                } catch (error) { alert((error as Error).message); }
                              }}>إعادة طباعة تقرير Z</button>}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

            </div>
          )}

          {/* ===================== تبويب التقارير والفواتير 🆕 ===================== */}
          {activeTab === "reports" && (
            <div className="space-y-6">
              <div className="flex flex-col lg:flex-row gap-4 items-stretch justify-between">
                {/* فلاتر التقارير */}
                <div className="flex-1 bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm space-y-4">
                  <h3 className="font-bold text-brand-text text-sm">استعلام تقارير المبيعات</h3>
                  
                  {renderReportScope()}

                  {reportResult && (
                    <div className="pt-2">
                      <button
                        onClick={handlePrintReport}
                        className="px-4 py-2 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-bold shadow flex items-center gap-1.5 justify-center"
                      >
                        <Printer className="w-4 h-4" />
                        <span>طباعة هذا التقرير حرارياً</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* نتائج التقرير المستعلم عنه */}
              {reportLoading ? (
                <div className="bg-brand-card border border-stone-200 rounded-2xl p-10 text-center text-stone-400">
                  <RefreshCw className="w-8 h-8 animate-spin mx-auto mb-3" />
                  <span>جاري تحميل تقارير المبيعات...</span>
                </div>
              ) : reportResult ? (
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                  <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm">
                    <p className="text-xs text-stone-500 font-bold">إجمالي مبيعات التقرير</p>
                    <p className="text-2xl font-extrabold text-brand-ink font-mono mt-2">
                      {reportResult.totalSales.toFixed(2)} <span className="text-xs font-sans">{settingsForm.currency}</span>
                    </p>
                  </div>
                  <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm">
                    <p className="text-xs text-stone-500 font-bold">صافي الأرباح المقدرة</p>
                    <p className="text-2xl font-extrabold text-emerald-800 font-mono mt-2">
                      {reportResult.profit.toFixed(2)} <span className="text-xs font-sans">{settingsForm.currency}</span>
                    </p>
                  </div>
                  <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm">
                    <p className="text-xs text-stone-500 font-bold">عدد الفواتير الكلي</p>
                    <p className="text-2xl font-extrabold text-brand-text font-mono mt-2">
                      {reportResult.orderCount} <span className="text-xs font-sans">فاتورة</span>
                    </p>
                  </div>
                  <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm">
                    <p className="text-xs text-stone-500 font-bold">الضريبة المحصلة</p>
                    <p className="text-2xl font-extrabold text-brand-text font-mono mt-2">
                      {reportResult.totalTax.toFixed(2)} <span className="text-xs font-sans">{settingsForm.currency}</span>
                    </p>
                  </div>
                </div>
              ) : null}

              {/* قائمة آخر الفواتير وإعادة الطباعة */}
              <div className="bg-brand-card border border-stone-200 rounded-2xl p-5 shadow-sm space-y-4">
                <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3 border-b border-stone-100 pb-3">
                  <h3 className="font-bold text-brand-text text-sm">فواتير الفترة المختارة (حتى 50 فاتورة)</h3>
                  
                  {/* Filters and search block */}
                  <div className="flex flex-wrap gap-2 justify-end">
                    <input
                      type="text"
                      placeholder="بحث برقم الفاتورة/الكاشير..."
                      value={invoiceSearchQuery}
                      onChange={(e) => setInvoiceSearchQuery(e.target.value)}
                      className="border border-stone-200 rounded-xl px-3 py-1.5 text-xs text-right focus:outline-none focus:ring-1 focus:ring-brand-primary bg-stone-50"
                    />
                    <select
                      value={invoiceFilterType}
                      onChange={(e: any) => setInvoiceFilterType(e.target.value)}
                      className="border border-stone-200 rounded-xl px-3 py-1.5 text-xs text-right focus:outline-none focus:ring-1 focus:ring-brand-primary bg-stone-50"
                    >
                      <option value="all">كل أنواع الطلبات</option>
                      <option value="dine_in">داخلي</option>
                      <option value="takeaway">سفري</option>
                      <option value="delivery">توصيل</option>
                    </select>
                  </div>
                </div>
                
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="bg-stone-50 text-stone-500 border-b border-stone-200">
                        <th className="p-3">رقم الفاتورة</th>
                        <th className="p-3">تاريخ الطلب</th>
                        <th className="p-3">نوع الطلب</th>
                        <th className="p-3">طريقة الدفع</th>
                        <th className="p-3 text-left">المبلغ الإجمالي</th>
                        <th className="p-3 text-center">إجراءات</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 font-medium">
                      {filteredInvoices.map((order) => (
                        <tr key={order.id} className="hover:bg-stone-50/50">
                          <td className="p-3 font-bold text-brand-text">#FT-{order.orderNumber}</td>
                          <td className="p-3 text-stone-500 font-mono text-[10px]">
                            {new Date(order.createdAt).toLocaleString("ar-EG")}
                          </td>
                          <td className="p-3">
                            {order.orderType === "dine_in" ? (
                              <span className="bg-green-50 text-green-700 px-2 py-0.5 rounded text-[10px] font-bold">داخلي (طاولة {order.tableId})</span>
                            ) : order.orderType === "takeaway" ? (
                              <span className="bg-amber-50 text-amber-700 px-2 py-0.5 rounded text-[10px] font-bold">سفري</span>
                            ) : (
                              <span className="bg-blue-50 text-blue-700 px-2 py-0.5 rounded text-[10px] font-bold">توصيل</span>
                            )}
                          </td>
                          <td className="p-3 text-stone-600">
                            {order.payments.map((p: any) => p.method === "cash" ? "كاش" : p.method === "credit" ? "آجل" : "شبكة").join(" + ")}
                          </td>
                          <td className="p-3 text-left font-mono font-bold text-brand-text">
                            {order.total.toFixed(2)} {settingsForm.currency}
                          </td>
                          <td className="p-3 text-center">
                            <button
                              onClick={() => handleReprintOrder(order)}
                              className="px-3 py-1.5 bg-brand-bg hover:bg-stone-200 border border-stone-200 rounded-lg text-brand-ink font-bold flex items-center gap-1 mx-auto transition-all"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              <span>إعادة طباعة الفاتورة</span>
                            </button>
                            {['admin', 'manager'].includes(currentUser.role) && ['completed', 'partially_refunded'].includes(order.status) &&
                              <button type="button" className="text-red-700 underline mt-2" onClick={() => setRefundOrder(order)}>استرداد</button>}
                          </td>
                        </tr>
                      ))}
                      {filteredInvoices.length === 0 && (
                        <tr>
                          <td colSpan={6} className="p-8 text-center text-stone-400">
                            لا توجد فواتير مطابقة للبحث أو التصفية الحالية.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ===================== تبويب إعدادات النظام والطباعة 🆕 ===================== */}
          {activeTab === "settings" && (
            <div className="space-y-6">
              {!recoveryOnly && <>
              <CommercialSettings user={currentUser} />
              {edition.id === "zatca" && currentUser.role === "admin" && !recoveryOnly && <ZatcaSettings />}
              
              {/* إعدادات المنشأة */}
              <form onSubmit={handleSaveSettings} className="bg-brand-card border border-stone-200 rounded-2xl p-6 shadow-sm space-y-4">
                <h3 className="font-bold text-brand-ink border-b border-stone-100 pb-2 flex items-center gap-2">
                  <Store className="w-5 h-5 text-brand-ink" />
                  <span>بيانات وإعدادات المطعم / المنشأة</span>
                </h3>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-brand-ink mb-1">اسم المنشأة بالعربية *</label>
                    <input
                      type="text"
                      required
                      value={settingsForm.businessNameAr}
                      onChange={(e) => setSettingsForm({ ...settingsForm, businessNameAr: e.target.value })}
                      placeholder="مثال: مطعم كاشي المتميز"
                      className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-brand-ink mb-1">الاسم بالإنجليزية</label>
                    <input
                      type="text"
                      value={settingsForm.businessNameEn}
                      onChange={(e) => setSettingsForm({ ...settingsForm, businessNameEn: e.target.value })}
                      placeholder="Cashi Restaurant"
                      dir="ltr"
                      className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-brand-ink mb-1">اسم الفرع</label>
                    <input
                      type="text"
                      value={settingsForm.branchName}
                      onChange={(e) => setSettingsForm({ ...settingsForm, branchName: e.target.value })}
                      placeholder="مثال: الفرع الرئيسي - الخرج"
                      className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-brand-ink mb-1">رقم الهاتف</label>
                    <input
                      type="text"
                      value={settingsForm.phone}
                      onChange={(e) => setSettingsForm({ ...settingsForm, phone: e.target.value })}
                      placeholder="هاتف التواصل..."
                      dir="ltr"
                      className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-brand-ink mb-1">الرقم الضريبي VAT</label>
                    <input
                      type="text"
                      value={settingsForm.taxNumber}
                      onChange={(e) => setSettingsForm({ ...settingsForm, taxNumber: e.target.value })}
                      placeholder="الرقم الضريبي للمنشأة..."
                      dir="ltr"
                      className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-brand-ink mb-1">رقم السجل التجاري CR</label>
                    <input
                      type="text"
                      value={(settingsForm as any).commercialReg || ""}
                      onChange={(e) => setSettingsForm({ ...settingsForm, commercialReg: e.target.value })}
                      placeholder="مثال: 1011153965"
                      dir="ltr"
                      className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-brand-ink mb-1">العنوان بالتفصيل</label>
                  <input
                    type="text"
                    value={settingsForm.address}
                    onChange={(e) => setSettingsForm({ ...settingsForm, address: e.target.value })}
                    placeholder="العنوان للطباعة على رأس الإيصال..."
                    className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-brand-ink mb-1">العملة الافتراضية</label>
                    <input
                      type="text"
                      value={settingsForm.currency}
                      onChange={(e) => setSettingsForm({ ...settingsForm, currency: e.target.value })}
                      placeholder="مثال: ر.س أو د.إ"
                      className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-brand-ink mb-1">نسبة ضريبة القيمة المضافة %</label>
                    <input
                      type="number"
                      value={settingsForm.vatRate}
                      onChange={(e) => setSettingsForm({ ...settingsForm, vatRate: Number(e.target.value) })}
                      className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-brand-ink mb-1">شعار المنشأة (شعار الفواتير)</label>
                  <div className="flex items-center gap-4 mt-2">
                    {settingsForm.logoBase64 && (
                      <img
                        src={settingsForm.logoBase64}
                        alt="logo preview"
                        className="w-16 h-16 object-contain rounded-xl bg-stone-50 border border-stone-200 p-2 shrink-0"
                      />
                    )}
                    <label className="px-4 py-2 border border-stone-200 rounded-xl hover:bg-stone-50 text-xs font-bold cursor-pointer transition-all flex items-center gap-1">
                      <span>اختيار صورة الشعار...</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg"
                        disabled={logoLoading || settingsSaving}
                        onChange={handleLogoUploadSettings}
                        className="hidden"
                      />
                    </label>
                  </div>
                  <label className="flex gap-2 items-center mt-2 text-xs">
                    <input type="checkbox" checked={settingsForm.printLogo} onChange={event =>
                      setSettingsForm(previous => ({ ...previous, printLogo: event.target.checked }))} />
                    طباعة الشعار على إيصال العميل
                  </label>
                  {settingsFeedback && <p role="status" className="text-xs mt-2">{settingsFeedback}</p>}
                </div>

                <div>
                  <label className="block text-xs font-bold text-brand-ink mb-1">تذييل الفاتورة (الرسالة أسفل الإيصال)</label>
                  <textarea
                    rows={2}
                    value={settingsForm.receiptFooter}
                    onChange={(e) => setSettingsForm({ ...settingsForm, receiptFooter: e.target.value })}
                    placeholder="شكراً لزيارتكم! نرجو رؤيتكم قريباً..."
                    className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none resize-none"
                  />
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="submit"
                    disabled={logoLoading || settingsSaving}
                    className="px-6 py-2.5 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-bold shadow transition-all"
                  >
                    حفظ بيانات وإعدادات المطعم
                  </button>
                </div>
              </form>


              <div className="bg-brand-card border border-stone-200 rounded-2xl p-6 shadow-sm space-y-4">
                <h3 className="font-bold text-brand-text border-b border-stone-100 pb-2 flex items-center gap-2">
                  <Printer className="w-5 h-5 text-stone-600" aria-hidden="true" />
                  إعدادات الطباعة ودرج النقد
                </h3>
                <label className="block text-xs font-bold text-brand-ink">
                  وضع الطباعة
                  <select className={printerField} value={selectedPrinterMode}
                    onChange={event => setPrinterSettings(previous => ({ ...previous, mode: event.target.value as PrinterMode }))}>
                    <option value="receipt-only">طابعة واحدة — فاتورة العميل فقط</option>
                    <option value="shared">طابعة واحدة — فاتورة العميل وتذكرة المطبخ</option>
                    <option value="separate">طابعتان — طابعة الفواتير وطابعة المطبخ</option>
                  </select>
                </label>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {selectedPrinterMode !== "shared" && (
                    <label className="block text-xs font-bold text-brand-ink">
                      اتصال طابعة الفواتير
                      <select className={printerField} value={printerSettings.interface}
                        onChange={event => setPrinterSettings(previous => ({ ...previous, interface: event.target.value }))}>
                        <option value="usb">طابعة ويندوز (USB أو شبكة)</option>
                        <option value="network">طابعة شبكة بعنوان IP مباشر</option>
                      </select>
                    </label>
                  )}

                  {directReceiptPrinter ? (
                    <label className="block text-xs font-bold text-brand-ink">عنوان طابعة الفواتير
                      <input type="text" dir="ltr" className={printerField} placeholder="192.168.1.200:9100"
                        value={printerSettings.networkAddress}
                        onChange={event => setPrinterSettings(previous => ({ ...previous, networkAddress: event.target.value }))} />
                    </label>
                  ) : (
                    renderPrinterQueue("printerName", selectedPrinterMode === "shared" ? "الطابعة المشتركة في ويندوز" : "طابعة فواتير العملاء")
                  )}

                  <label className="block text-xs font-bold text-brand-ink">
                    {selectedPrinterMode === "shared" ? "عرض ورق الطابعة المشتركة" : "عرض ورق فاتورة العميل"}
                    <select className={printerField} value={printerSettings.paperWidth}
                      onChange={event => setPrinterSettings(previous => ({ ...previous, paperWidth: Number(event.target.value) }))}>
                      <option value={80}>80 مم</option><option value={58}>58 مم</option>
                    </select>
                  </label>
                  {!directReceiptPrinter && renderPrintFormat("receiptPrintMode", "طريقة طباعة فاتورة العميل")}

                  {selectedPrinterMode === "separate" && <>
                    {renderPrinterQueue("kitchenPrinterName", "طابعة المطبخ")}
                    <label className="block text-xs font-bold text-brand-ink">عرض ورق تذكرة المطبخ
                      <select className={printerField} value={printerSettings.kitchenPaperWidth ?? ""}
                        onChange={event => setPrinterSettings(previous => ({ ...previous, kitchenPaperWidth: Number(event.target.value) || undefined }))}>
                        <option value="">استخدم عرض فاتورة العميل</option><option value={80}>80 مم</option><option value={58}>58 مم</option>
                      </select>
                    </label>
                  </>}
                  {selectedPrinterMode !== "receipt-only" && renderPrintFormat("kitchenPrintMode", "طريقة طباعة تذكرة المطبخ")}

                  <label className="block text-xs font-bold text-brand-ink">نوع طابعة الفواتير ودرج النقد
                    <select className={printerField} value={printerSettings.type}
                      onChange={event => setPrinterSettings(previous => ({ ...previous, type: event.target.value }))}>
                      <option value="generic">طابعة حرارية عامة (ESC/POS)</option>
                      <option value="epson">إبسون (EPSON)</option>
                      <option value="star">ستار (STAR)</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-2 text-xs font-bold text-brand-ink">
                    <input type="checkbox" checked={printerSettings.openDrawerOnCash}
                      onChange={event => setPrinterSettings(previous => ({ ...previous, openDrawerOnCash: event.target.checked }))} />
                    فتح درج الكاشير مع الكاش
                  </label>
                  {directReceiptPrinter && <label className="flex items-center gap-2 text-xs font-bold text-brand-ink">
                    <input type="checkbox" checked={printerSettings.autoCut}
                      onChange={event => setPrinterSettings(previous => ({ ...previous, autoCut: event.target.checked }))} />
                    قطع الورق التلقائي
                  </label>}
                </div>
                <div className="flex flex-wrap gap-2 justify-end pt-2">
                  <button type="button" className="border rounded-xl px-3 py-2 text-xs" onClick={async () => {
                    try {
                      const result = await window.electronAPI.getPrinterList();
                      if (!result.success) throw new Error();
                      setPrintersList(result.printers);
                      setPrinterFeedback(result.printers.length ? "تم تحديث قائمة طابعات ويندوز." : "لا توجد طابعات مسجلة في ويندوز.");
                    } catch { setPrinterFeedback("تعذّر قراءة طابعات ويندوز. تحقق من خدمة الطباعة."); }
                  }}>تحديث قائمة الطابعات</button>
                  {(["receipt", ...(selectedPrinterMode === "receipt-only" ? [] : ["kitchen"])] as const).map(kind => {
                    const testKind = kind === "receipt" ? "receipt" : "kitchen";
                    const name = testKind === "receipt" ? "فاتورة العميل" : "تذكرة المطبخ";
                    return <button type="button" key={kind} disabled={!printerSettingsSaved || printerTestRunning}
                      className="border rounded-xl px-3 py-2 text-xs disabled:opacity-50" onClick={async () => {
                        setPrinterTestRunning(true);
                        setPrinterFeedback("جارٍ إرسال اختبار " + name + "…");
                        try {
                          const result = await window.electronAPI.testPrinter(testKind);
                          const detail = result.diagnostics;
                          setPrinterFeedback(result.success ? (detail ? "قبل ويندوز اختبار " + name + " في قائمة " + detail.queue + "، بعرض " + detail.paper + " مم (" +
                            (detail.mode === "raster" ? "صورة" : "مستند") + "). تحقق من الورق." : "تم إرسال الاختبار عبر اتصال طابعة الفواتير. تحقق من الورق.") :
                            result.error || "تعذّر اختبار " + name + ".");
                        } catch { setPrinterFeedback("تعذّر اختبار " + name + "."); }
                        finally { setPrinterTestRunning(false); }
                      }}>اختبار {name}</button>;
                  })}
                  <button type="button" onClick={handleSavePrinterSettings} disabled={printerTestRunning} className="px-6 py-2.5 bg-brand-primary text-white rounded-xl text-xs font-bold disabled:opacity-50">
                    حفظ إعدادات الطباعة
                  </button>
                </div>
                <p className="text-xs text-stone-600">احفظ الإعدادات قبل الاختبار واضبط عرض الورق نفسه في تفضيلات تعريف ويندوز.</p>
                {selectedPrinterMode !== "receipt-only" && <p className="text-xs text-stone-600">
                  أوقف فتح درج النقد مع كل مستند من تفضيلات تعريف الطابعة التي تستقبل تذاكر المطبخ.
                </p>}
                {printerFeedback && <p role="status" className="text-xs">{printerFeedback}</p>}
              </div>

              {/* لوحة تحكم المدير عن بُعد والشبكة */}
              <div className="bg-brand-card border border-stone-200 rounded-2xl p-6 shadow-sm space-y-4">
                <h3 className="font-bold text-brand-text border-b border-stone-100 pb-2 flex items-center gap-2">
                  <Globe className="w-5 h-5 text-blue-600" />
                  <span>لوحة تحكم المدير عن بعد (Remote Manager Dashboard)</span>
                </h3>

                {appInfo ? (
                  <div className="space-y-3">
                    <p className="text-xs text-stone-600 leading-relaxed">
                      يسمح لك كاشي بمتابعة المبيعات والورديات لحظياً من أي جوال أو جهاز كمبيوتر متصل بنفس شبكة الـ WiFi في المحل.
                    </p>
                    
                    <div className="p-4 bg-blue-50 border border-blue-100 rounded-2xl flex flex-col md:flex-row gap-4 items-center justify-between">
                      <div className="space-y-1 text-right w-full">
                        <p className="text-xs font-bold text-blue-900">رابط الوصول للوحة تحكم المدير:</p>
                        <p className="text-sm font-mono font-bold text-blue-700 selection:bg-blue-200 p-1 bg-brand-card rounded border border-blue-100 mt-1 select-text text-left" dir="ltr">
                          {appInfo.managerUrl}
                        </p>
                        <p className="text-[10px] text-blue-600 mt-1">رمز PIN للمدير للمصادقة: <span className="font-bold font-mono">2222</span> أو <span className="font-bold font-mono">0000</span></p>
                      </div>

                      <div className="shrink-0 flex flex-col items-center gap-1.5">
                        <img
                          src={`https://api.qrserver.com/v1/create-qr-code/?size=100x100&data=${encodeURIComponent(appInfo.managerUrl)}`}
                          alt="QR Code Link"
                          className="w-24 h-24 bg-brand-card p-1 rounded-xl shadow-sm border border-stone-200"
                        />
                        <span className="text-[9px] font-bold text-stone-500">امسح الكود لفتح لوحة المدير</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-stone-400">
                    رابط لوحة المدير والـ QR Code يتوفران تلقائياً عند تشغيل كاشي كبرنامج ويندوز.
                  </p>
                )}
              </div>

              {/* قسم النسخ الاحتياطي الخاص واستعادة البيانات بصيغة .cashi */}
              </>}
              <div className="bg-brand-card border border-stone-200 rounded-2xl p-6 shadow-sm space-y-4">
                <div className="border-b border-stone-100 pb-3 flex items-center justify-between">
                  <span className="text-[11px] bg-green-50 text-brand-ink border border-green-200 px-3 py-1 rounded-full font-bold">
                    حماية البيانات وتحديث البرنامج
                  </span>
                  <h3 className="font-extrabold text-brand-text flex items-center gap-2 text-base">
                    <Database className="w-5 h-5 text-brand-ink" />
                    <span>النسخ الاحتياطي واستعادة البيانات (.cashi)</span>
                  </h3>
                </div>

                <p className="text-xs text-stone-600 leading-relaxed">
                  احفظ نسخة كاملة من بيانات المحل (الإعدادات، المنتجات، الأقسام، الطاولات، والمبيعات) بصيغة ملف كاشي المعتمد <code className="bg-brand-bg text-brand-ink px-1.5 py-0.5 rounded font-bold font-mono">.cashi</code>. يمكنك استعادة هذا الملف في أي وقت، خاصة عند تحديث نسخة البرنامج أو نقل النظام لجهاز آخر لضمان عدم ضياع أي بيانات سابقة.
                </p>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                  
                  {/* Export Box */}
                  <div className="p-5 border-2 border-stone-100 hover:border-green-300 rounded-2xl bg-stone-50/50 space-y-3 flex flex-col justify-between transition-all">
                    <div>
                      <div className="flex items-center gap-2 text-brand-text font-extrabold text-sm mb-1">
                        <Download className="w-4 h-4 text-brand-ink" />
                        <span>تصدير نسخة احتياطية فورية</span>
                      </div>
                      <p className="text-[11px] text-stone-500 leading-relaxed">
                        يقوم بتجهيز وتحميل ملف <span className="font-mono font-bold text-brand-ink">.cashi</span> يحتوي على جميع بيانات المنشأة والمبيعات حتى اللحظة الحالية.
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={backupLoading}
                      onClick={handleExportBackup}
                      className="w-full py-3 bg-brand-primary hover:bg-brand-dark disabled:opacity-50 text-white rounded-xl text-xs font-extrabold shadow flex items-center justify-center gap-2 transition-all active:scale-[0.98]"
                    >
                      <Download className="w-4 h-4" />
                      <span>{backupLoading ? "جاري إنشاء النسخة..." : "تنزيل النسخة الاحتياطية (.cashi) 📥"}</span>
                    </button>
                  </div>

                  {/* Restore Box */}
                  <div className="p-5 border-2 border-amber-100 hover:border-amber-300 rounded-2xl bg-amber-50/40 space-y-3 flex flex-col justify-between transition-all">
                    <div>
                      <div className="flex items-center gap-2 text-amber-900 font-extrabold text-sm mb-1">
                        <RefreshCw className="w-4 h-4 text-amber-600" />
                        <span>استعادة نسخة احتياطية سابقة</span>
                      </div>
                      <p className="text-[11px] text-amber-800/80 leading-relaxed">
                        اختر ملف <span className="font-mono font-bold text-amber-900">.cashi</span> من جهازك لاسترجاع البيانات بالكامل مع أخذ نسخة أمان تلقائية للبيانات الحالية.
                      </p>
                    </div>

                    <label className={`w-full py-3 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-extrabold shadow flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-[0.98] ${restoreLoading ? "opacity-50 pointer-events-none" : ""}`}>
                      <RefreshCw className={`w-4 h-4 ${restoreLoading ? "animate-spin" : ""}`} />
                      <span>{restoreLoading ? (restoreStatus || "جاري الاستعادة...") : "اختيار ملف الاستعادة (.cashi) 📤"}</span>
                      <input
                        type="file"
                        accept=".cashi,.json"
                        disabled={restoreLoading}
                        onChange={handleRestoreBackupFile}
                        className="hidden"
                      />
                    </label>
                  </div>

                </div>

                <div className="p-3 bg-brand-bg rounded-xl text-[11px] text-stone-500 flex items-center justify-between">
                  <span>💡 <strong>نصيحة:</strong> يُفضل دائماً تنزيل نسخة احتياطية أسبوعياً وحفظها على فلاش ميموري خارجي.</span>
                  <span className="font-mono font-bold text-stone-600">Cashi Safe Backup Engine</span>
                </div>
              </div>

            </div>
          )}

          {activeTab === "audit" && (
            <div className="space-y-6">
              {["admin", "manager"].includes(currentUser.role) && <DelayedTransactions />}
              
              <div className="bg-brand-card border border-stone-200 rounded-2xl p-6 shadow-sm space-y-4">
                <div className="flex justify-between items-center border-b border-stone-100 pb-3 flex-row-reverse">
                  <div>
                    <h3 className="font-bold text-brand-text text-right">سجل تدقيق العمليات (Audit Logs)</h3>
                    <p className="text-xs text-stone-400 mt-1">سجل المراقبة الأمني لكافة الحركات والعمليات الحساسة في النظام.</p>
                  </div>
                  <button
                    onClick={fetchAllData}
                    className="p-2 border border-stone-200 hover:bg-stone-50 text-stone-500 rounded-xl"
                    title="تحديث السجلات"
                  >
                    <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-stone-50 border-b border-stone-100 text-stone-500 font-bold">
                      <tr>
                        <th className="p-4">العملية / الحركة</th>
                        <th className="p-4">اسم الموظف</th>
                        <th className="p-4">المسؤول عن الحركة</th>
                        <th className="p-4">تفاصيل الحركة</th>
                        <th className="p-4 text-center">الوقت والتاريخ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 font-medium">
                      {auditLogs.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="p-8 text-center text-stone-400 font-bold">لا توجد سجلات تدقيق متوفرة حالياً في النظام.</td>
                        </tr>
                      ) : (
                        [...auditLogs].reverse().map((log) => (
                          <tr key={log.id} className="hover:bg-stone-50/50">
                            <td className="p-4">
                              <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                log.action.includes("حذف") || log.action.includes("إغلاق")
                                  ? "bg-red-50 text-red-700"
                                  : log.action.includes("تعديل")
                                  ? "bg-amber-50 text-amber-700"
                                  : log.action.includes("دخول")
                                  ? "bg-blue-50 text-blue-700"
                                  : "bg-green-50 text-green-700"
                              }`}>
                                {log.action}
                              </span>
                            </td>
                            <td className="p-4 font-bold text-brand-text">{log.userName}</td>
                            <td className="p-4 text-stone-400 font-mono">{log.userId}</td>
                            <td className="p-4 text-stone-600 font-medium leading-relaxed">{log.details}</td>
                            <td className="p-4 text-center font-mono text-stone-500">
                              {new Date(log.createdAt).toLocaleString("ar-SA")}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* سجل تدقيق تعديلات الأسعار وقت البيع */}
              <div className="bg-brand-card border-2 border-amber-200 rounded-2xl p-6 shadow-sm space-y-4">
                <div className="flex justify-between items-center border-b border-amber-100 pb-3 flex-row-reverse">
                  <div>
                    <h3 className="font-bold text-amber-900 text-right flex items-center gap-2 justify-end">
                      <span>سجل تعديلات الأسعار وقت البيع (Price Overrides)</span>
                      <Tag className="w-4 h-4 text-amber-600" />
                    </h3>
                    <p className="text-xs text-stone-500 mt-1">
                      يوثق أي تعديل يدوي استثنائي على أسعار الأصناف أثناء إتمام الفاتورة مع هوية الموظف والمدير المعتمد ونسبة التغيير والسبب.
                    </p>
                  </div>
                  <span className="px-3 py-1 bg-amber-100 text-amber-800 text-[11px] font-bold rounded-full">
                    مراقبة مالية ⚖️
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-amber-50/50 border-b border-amber-100 text-amber-900 font-bold">
                      <tr>
                        <th className="p-3">اسم الصنف</th>
                        <th className="p-3 text-center">السعر الأصلي</th>
                        <th className="p-3 text-center">السعر المعدل</th>
                        <th className="p-3 text-center">نسبة التغيير</th>
                        <th className="p-3">سبب التعديل</th>
                        <th className="p-3">الكاشير</th>
                        <th className="p-3">المعتمد</th>
                        <th className="p-3 text-center">الوقت والتاريخ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 font-medium">
                      {priceAuditLogs.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="p-6 text-center text-stone-400 font-bold">
                            لا توجد تعديلات أسعار استثنائية مسجلة حتى الآن.
                          </td>
                        </tr>
                      ) : (
                        priceAuditLogs.map((pLog) => (
                          <tr key={pLog.id} className="hover:bg-amber-50/30">
                            <td className="p-3 font-bold text-brand-text">{pLog.itemName}</td>
                            <td className="p-3 text-center font-mono text-stone-500">{pLog.originalPrice?.toFixed(2)} ر.س</td>
                            <td className="p-3 text-center font-mono font-bold text-amber-900">{pLog.newPrice?.toFixed(2)} ر.س</td>
                            <td className="p-3 text-center font-mono font-bold">
                              <span className={`px-2 py-0.5 rounded text-[10px] ${
                                pLog.deltaPercent < 0 ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700"
                              }`}>
                                {pLog.deltaPercent > 0 ? `+${pLog.deltaPercent}%` : `${pLog.deltaPercent}%`}
                              </span>
                            </td>
                            <td className="p-3 text-stone-600 max-w-xs">{pLog.reason || "تعديل يدوي"}</td>
                            <td className="p-3 font-bold text-brand-ink">{pLog.performedByUsername}</td>
                            <td className="p-3 text-stone-500 font-mono">{pLog.approvedByUserId}</td>
                            <td className="p-3 text-center font-mono text-stone-500">
                              {new Date(pLog.timestamp).toLocaleString("ar-SA")}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

            </div>
          )}

          {activeTab === "live" && (
            <LiveStatus />
          )}

          {activeTab === "eod" && (
            <EndOfDayReport />
          )}

        </main>
      </div>

      {/* Product Add/Edit Modal */}
      {showProductModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex pos-scroll-dialog justify-center p-4">
          <div className="w-full max-w-lg bg-brand-card rounded-2xl shadow-md border border-stone-200 overflow-hidden text-right">
            <div className="bg-brand-primary text-white p-5 flex items-center justify-between">
              <span className="text-xs bg-white/20 px-2.5 py-1 rounded-full font-bold">
                {editingProduct ? "تعديل بيانات" : "إضافة صنف منتج"}
              </span>
              <h3 className="text-lg font-bold">أدخل تفاصيل صنف المنيو</h3>
              <button onClick={() => setShowProductModal(false)} className="p-1 hover:bg-white/15 rounded text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveProduct} className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-brand-ink mb-1">الاسم بالعربي *</label>
                  <input
                    type="text"
                    required
                    value={productForm.nameAr}
                    onChange={(e) => setProductForm(p => ({ ...p, nameAr: e.target.value }))}
                    placeholder="مثال: شاورما سوبر"
                    className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-brand-ink mb-1">الاسم بالإنجليزي</label>
                  <input
                    type="text"
                    value={productForm.nameEn}
                    onChange={(e) => setProductForm(p => ({ ...p, nameEn: e.target.value }))}
                    placeholder="Chicken Shawarma"
                    className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">الفئة الغذائية *</label>
                <select
                  value={productForm.categoryId}
                  onChange={(e) => setProductForm(p => ({ ...p, categoryId: e.target.value }))}
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                >
                  <option value="">اختر الفئة الرئيسية...</option>
                  {categories.map(c => (
                    <option key={c.id} value={c.id}>{c.nameAr}</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-brand-ink mb-1">سعر بيع الزبون (ر.س) *</label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={productForm.price}
                    onChange={(e) => setProductForm(p => ({ ...p, price: e.target.value }))}
                    placeholder="مثال: 15.00"
                    className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-left focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-brand-ink mb-1">تكلفة المنتج الإجمالية (ر.س) *</label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={productForm.cost}
                    onChange={(e) => setProductForm(p => ({ ...p, cost: e.target.value }))}
                    placeholder="مثال: 6.00"
                    className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-left focus:outline-none"
                  />
                </div>
              </div>

              {/* سعر خاص بتطبيقات التوصيل (جاهز، هنقرستيشن، تويو، نينجا...) */}
              <div className="bg-amber-50/60 border border-amber-200 rounded-xl p-3">
                <label className="block text-xs font-bold text-amber-900 mb-1 flex items-center justify-between">
                  <span>سعر تطبيقات التوصيل (ر.س) 🛵</span>
                  <span className="text-[10px] text-amber-600 font-normal">هنقرستيشن، جاهز، تويو، نينجا...</span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={productForm.deliveryPrice || ""}
                  onChange={(e) => setProductForm(p => ({ ...p, deliveryPrice: e.target.value }))}
                  placeholder="سعر التطبيقات (اختياري، اتركه فارغاً إذا كان مطابقاً لسعر الصالة)"
                  className="w-full border border-amber-300 rounded-xl bg-brand-card p-2.5 text-xs text-left font-bold text-amber-900 focus:outline-none focus:ring-1 focus:ring-amber-500 shadow-sm"
                />
                <p className="text-[10px] text-amber-700 mt-1 font-medium">
                  * عند اختيار الكاشير لـ "تطبيقات" في شاشة البيع، سيتم تطبيق هذا السعر تلقائياً لهذا الصنف.
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">صورة الصنف للمنيو</label>
                <div className="flex items-center gap-3 mt-1.5 justify-end">
                  {(productForm.imageBase64 || productForm.image) && (
                    <img
                      src={productForm.imageBase64 || (productForm.image.startsWith('data:') ? productForm.image : `/uploads/${productForm.image}`)}
                      alt="preview"
                      className="w-12 h-12 object-cover rounded-xl border border-stone-200"
                    />
                  )}
                  <label className="px-4 py-2 border border-stone-200 rounded-xl hover:bg-stone-50 text-xs font-bold cursor-pointer transition-all flex items-center gap-1.5">
                    <span>اختر صورة...</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleProductImageUpload}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              <div className="border-t border-stone-100 pt-4 space-y-3">
                <label className="flex items-center gap-2 cursor-pointer font-bold text-xs text-brand-ink justify-end">
                  <span>تفعيل تتبع ومراقبة المستودع لهذا المنتج</span>
                  <input
                    type="checkbox"
                    checked={productForm.trackInventory}
                    onChange={(e) => setProductForm(p => ({ ...p, trackInventory: e.target.checked }))}
                    className="w-4 h-4 text-brand-ink"
                  />
                </label>

                {productForm.trackInventory && (
                  <div>
                    <label className="block text-xs font-bold text-brand-ink mb-1">الكمية الافتتاحية للمستودع حالياً</label>
                    <input
                      type="number"
                      value={productForm.quantity}
                      onChange={(e) => setProductForm(p => ({ ...p, quantity: e.target.value }))}
                      placeholder="أدخل عدد الوحدات المتوفرة..."
                      className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                    />
                  </div>
                )}
              </div>

              <div className="flex gap-2 justify-end border-t border-stone-100 pt-4">
                <button
                  type="button"
                  onClick={() => setShowProductModal(false)}
                  className="px-4 py-2 border border-stone-200 rounded-xl text-stone-600 hover:bg-stone-50 text-xs font-bold"
                >
                  إلغاء التراجع
                </button>
                <button
                  type="submit"
                  className="px-6 py-2 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-bold shadow"
                >
                  حفظ المنتج في المنيو
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Category Modal */}
      {showCategoryModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex pos-scroll-dialog justify-center p-4">
          <div className="w-full max-w-md bg-brand-card rounded-2xl shadow-md border border-stone-200 overflow-hidden text-right">
            <div className="bg-brand-primary text-white p-5 flex items-center justify-between">
              <span className="text-xs bg-white/20 px-2.5 py-1 rounded-full font-bold">
                {editingCategory ? "تعديل قسم" : "إنشاء قسم جديد"}
              </span>
              <h3 className="text-lg font-bold">{editingCategory ? `تعديل قسم: ${editingCategory.nameAr}` : "أدخل بيانات القسم الجديد"}</h3>
              <button onClick={() => setShowCategoryModal(false)} className="p-1 hover:bg-white/15 rounded text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveCategory} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">الاسم بالعربي *</label>
                <input
                  type="text"
                  required
                  value={categoryForm.nameAr}
                  onChange={(e) => setCategoryForm(c => ({ ...c, nameAr: e.target.value }))}
                  placeholder="مثال: الشوربات والمشروبات الساخنة"
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">الاسم بالإنجليزي (اختياري)</label>
                <input
                  type="text"
                  value={categoryForm.nameEn}
                  onChange={(e) => setCategoryForm(c => ({ ...c, nameEn: e.target.value }))}
                  placeholder="e.g. Hot Drinks & Soups"
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">ترتيب العرض (رقم أولوية الظهور)</label>
                <input
                  type="number"
                  value={categoryForm.sortOrder}
                  onChange={(e) => setCategoryForm(c => ({ ...c, sortOrder: Number(e.target.value) }))}
                  placeholder="1, 2, 3..."
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none font-mono"
                />
              </div>

              <div className="flex gap-2 justify-end border-t border-stone-100 pt-4">
                <button
                  type="button"
                  onClick={() => setShowCategoryModal(false)}
                  className="px-4 py-2 border border-stone-200 rounded-xl text-stone-600 hover:bg-stone-50 text-xs font-bold"
                >
                  تراجع
                </button>
                <button
                  type="submit"
                  className="px-6 py-2 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-bold shadow"
                >
                  {editingCategory ? "حفظ التعديلات" : "إضافة القسم للمنيو"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Inventory Item Modal */}
      {showInventoryModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex pos-scroll-dialog justify-center p-4">
          <div className="w-full max-w-md bg-brand-card rounded-2xl shadow-md border border-stone-200 overflow-hidden text-right">
            <div className="bg-brand-primary text-white p-5 flex items-center justify-between">
              <span className="text-xs bg-white/20 px-2.5 py-1 rounded-full font-bold">
                {editingInventory ? "تعديل المادة الخام" : "إضافة مادة خام للمستودع"}
              </span>
              <h3 className="text-lg font-bold">{editingInventory ? "تعديل المادة الخام" : "مادة خام جديدة"}</h3>
              <button onClick={() => setShowInventoryModal(false)} className="p-1 hover:bg-white/15 rounded text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveInventoryItem} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">اسم المادة الخام *</label>
                <input
                  type="text"
                  required
                  value={inventoryForm.nameAr}
                  onChange={(e) => setInventoryForm({ ...inventoryForm, nameAr: e.target.value })}
                  placeholder="مثال: دجاج شاورما متبل، طحين فاخر..."
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-brand-ink mb-1">الوحدة الأساسية *</label>
                  <select
                    value={inventoryForm.unit}
                    onChange={(e) => setInventoryForm({ ...inventoryForm, unit: e.target.value })}
                    className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                  >
                    <option value="كجم">كيلوجرام (كجم)</option>
                    <option value="لتر">لتر (لتر)</option>
                    <option value="حبة">حبة (حبة)</option>
                    <option value="كرتون">كرتون (كرتون)</option>
                    <option value="كيس">كيس (كيس)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-brand-ink mb-1">الكمية الحالية *</label>
                  <input
                    type="number"
                    step="0.001"
                    required
                    value={inventoryForm.quantity}
                    onChange={(e) => setInventoryForm({ ...inventoryForm, quantity: e.target.value })}
                    placeholder="مثال: 50.5"
                    className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-left focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">حد النقص والأمان (التنبيه) *</label>
                <input
                  type="number"
                  step="0.001"
                  required
                  value={inventoryForm.lowStockThreshold}
                  onChange={(e) => setInventoryForm({ ...inventoryForm, lowStockThreshold: e.target.value })}
                  placeholder="مثال: 10"
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-left focus:outline-none"
                />
              </div>

              {editingInventory && (
                <div>
                  <label className="block text-xs font-bold text-brand-ink mb-1">سبب تعديل الكمية / الرصيد</label>
                  <input
                    type="text"
                    value={inventoryForm.reason}
                    onChange={(e) => setInventoryForm({ ...inventoryForm, reason: e.target.value })}
                    placeholder="مثال: جرد أسبوعي، إتلاف، بضاعة جديدة..."
                    className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none"
                  />
                </div>
              )}

              <div className="flex gap-2 justify-end border-t border-stone-100 pt-4">
                <button
                  type="button"
                  onClick={() => setShowInventoryModal(false)}
                  className="px-4 py-2 border border-stone-200 rounded-xl text-stone-600 hover:bg-stone-50 text-xs font-bold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-6 py-2 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-bold shadow"
                >
                  حفظ المادة
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Recipe Modal (Edit Ingredients) */}
      {selectedProductForRecipe && (
        <div className="fixed inset-0 bg-black/60 z-50 flex pos-scroll-dialog justify-center p-4">
          <div className="w-full max-w-2xl bg-brand-card rounded-2xl shadow-md border border-stone-200 overflow-hidden text-right">
            <div className="bg-brand-primary text-white p-5 flex items-center justify-between">
              <span className="text-xs bg-white/20 px-2.5 py-1 rounded-full font-bold">
                تعديل وصفة استهلاك المستودع
              </span>
              <h3 className="text-lg font-bold">مكونات منتج: {selectedProductForRecipe.nameAr}</h3>
              <button onClick={() => setSelectedProductForRecipe(null)} className="p-1 hover:bg-white/15 rounded text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="bg-stone-50 rounded-xl p-3 border border-stone-100 text-stone-600 text-xs leading-relaxed">
                <p className="font-bold text-brand-ink mb-1">💡 فكرة عمل الوصفة والمكونات:</p>
                قم بإضافة المواد الخام التي يستهلكها هذا الصنف عند بيعه وتحديد الكمية المستهلكة من كل مادة (بالكيلو، اللتر، إلخ).
                عند اكتمال أي عملية بيع لهذا المنتج من الكاشير، سيقوم النظام تلقائياً بخصم هذه المقادير من المستودع.
              </div>

              <div className="max-h-[300px] overflow-y-auto space-y-3">
                {recipeIngredients.map((item, index) => (
                  <div key={index} className="flex gap-3 items-center justify-between flex-row-reverse">
                    <div className="flex-1">
                      <label className="block text-[10px] font-bold text-stone-500 mb-0.5">المادة الخام من المستودع</label>
                      <select
                        value={item.inventoryItemId}
                        onChange={(e) => {
                          const updated = [...recipeIngredients];
                          updated[index].inventoryItemId = e.target.value;
                          setRecipeIngredients(updated);
                        }}
                        className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2 text-xs text-right focus:outline-none"
                      >
                        <option value="">-- اختر مادة خام من المستودع --</option>
                        {inventory.map(inv => (
                          <option key={inv.id} value={inv.id}>{inv.nameAr} ({inv.unit})</option>
                        ))}
                      </select>
                    </div>

                    <div className="w-1/3">
                      <label className="block text-[10px] font-bold text-stone-500 mb-0.5">الكمية المستهلكة لكل حبة مباعة</label>
                      <input
                        type="number"
                        step="0.0001"
                        placeholder="مثال: 0.150"
                        value={item.amount}
                        onChange={(e) => {
                          const updated = [...recipeIngredients];
                          updated[index].amount = e.target.value;
                          setRecipeIngredients(updated);
                        }}
                        className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2 text-xs text-left focus:outline-none"
                      />
                    </div>

                    <div className="pt-4">
                      <button
                        onClick={() => {
                          const updated = recipeIngredients.filter((_, i) => i !== index);
                          setRecipeIngredients(updated.length > 0 ? updated : [{ inventoryItemId: "", amount: "" }]);
                        }}
                        className="p-2 text-red-500 hover:bg-red-50 rounded-xl transition-all"
                        title="حذف المكون"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex justify-between items-center pt-2">
                <button
                  onClick={() => setRecipeIngredients([...recipeIngredients, { inventoryItemId: "", amount: "" }])}
                  className="px-3 py-1.5 border border-dashed border-stone-300 hover:border-brand-primary hover:text-brand-ink text-stone-500 rounded-xl text-xs font-bold transition-all flex items-center gap-1"
                >
                  <Plus className="w-4 h-4" />
                  <span>إضافة مكون استهلاك</span>
                </button>
              </div>

              <div className="flex gap-2 justify-end border-t border-stone-100 pt-4">
                <button
                  type="button"
                  onClick={() => setSelectedProductForRecipe(null)}
                  className="px-4 py-2 border border-stone-200 rounded-xl text-stone-600 hover:bg-stone-50 text-xs font-bold"
                >
                  إلغاء
                </button>
                <button
                  onClick={handleSaveRecipe}
                  className="px-6 py-2 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-bold shadow"
                >
                  حفظ وصفة الاستهلاك
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Staff Add/Edit Modal */}
      {showUserModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex pos-scroll-dialog justify-center p-4">
          <div className="w-full max-w-md bg-brand-card rounded-2xl shadow-md border border-stone-200 overflow-hidden text-right">
            <div className="bg-brand-primary text-white p-5 flex items-center justify-between">
              <span className="text-xs bg-white/20 px-2.5 py-1 rounded-full font-bold">
                {editingUser ? "تعديل موظف" : "تسجيل موظف جديد"}
              </span>
              <h3 className="text-lg font-bold">{editingUser ? "تعديل بيانات الموظف" : "إضافة موظف جديد"}</h3>
              <button onClick={() => setShowUserModal(false)} className="p-1 hover:bg-white/15 rounded text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveUser} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">الاسم الكامل للموظف *</label>
                <input
                  type="text"
                  required
                  value={userForm.fullName}
                  onChange={(e) => setUserForm({ ...userForm, fullName: e.target.value })}
                  placeholder="مثال: محمد علي"
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none focus:ring-2 focus:ring-brand-primary"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">الدور الوظيفي والصلاحيات *</label>
                <select
                  value={userForm.role}
                  onChange={(e: any) => setUserForm({ ...userForm, role: e.target.value })}
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none focus:ring-2 focus:ring-brand-primary"
                >
                  <option value="cashier">كاشير الصندوق (نقطة البيع وإصدار الفواتير)</option>
                  <option value="waiter">نادل خدمة (طلبات الطاولات والصالة)</option>
                  <option value="manager">مدير صالة (المراقبة والتقارير)</option>
                  <option value="admin">مدير عام / أدمن (كامل الصلاحيات والإعدادات)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">
                  رمز الدخول السريع (PIN) * <span className="text-stone-400 font-normal">(4 إلى 6 أرقام)</span>
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={userForm.pinCode}
                  onChange={(e) => setUserForm({ ...userForm, pinCode: e.target.value.replace(/\D/g, "") })}
                  placeholder="مثال: 5555"
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-left font-mono font-bold tracking-widest focus:outline-none focus:ring-2 focus:ring-brand-primary"
                />
                <p className="text-[10px] text-stone-400 mt-1">
                  هذا الرمز يُستخدم للدخول السريع لشاشة البيع وفتح الوردية
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-brand-ink mb-1">
                  اسم المستخدم <span className="text-stone-400 font-normal">(اختياري للوحات التحكم)</span>
                </label>
                <input
                  type="text"
                  value={userForm.username}
                  onChange={(e) => setUserForm({ ...userForm, username: e.target.value })}
                  placeholder="مثال: mohamed"
                  dir="ltr"
                  className="w-full border border-stone-200 rounded-xl bg-stone-50 p-2.5 text-xs text-right focus:outline-none focus:ring-2 focus:ring-brand-primary"
                />
              </div>

              <div className="flex gap-2 justify-end border-t border-stone-100 pt-4">
                <button
                  type="button"
                  onClick={() => setShowUserModal(false)}
                  className="px-4 py-2 border border-stone-200 rounded-xl text-stone-600 hover:bg-stone-50 text-xs font-bold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-6 py-2 bg-brand-primary hover:bg-brand-dark text-white rounded-xl text-xs font-bold shadow"
                >
                  {editingUser ? "حفظ التعديلات" : "إضافة الموظف"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {refundOrder && <RefundDialog order={refundOrder} onClose={() => setRefundOrder(null)} onComplete={() => {
        setRefundOrder(null);
        setReportRevision(value => value + 1);
        fetchAllData();
      }} />}
    </div>
  );
}
