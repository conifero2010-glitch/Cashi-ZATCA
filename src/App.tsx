import { acknowledgeOrder, pendingOrders } from "./pendingOrders";
import { canManageShifts, screenAfterShiftClosed, screenAfterShiftLookup } from "./shiftNavigation";
import React, { useState, useEffect, useRef, useCallback, Component, ErrorInfo, ReactNode } from "react";
import SplashScreen from "./components/SplashScreen";
import PinLogin from "./components/PinLogin";
import OpenShift from "./components/OpenShift";
import CloseShift from "./components/CloseShift";
import PaymentModal from "./components/PaymentModal";
import HeldOrders from "./components/HeldOrders";
import AdminDashboard from "./components/AdminDashboard";
import SaleInvoice from "./components/SaleInvoice";
import SetupWizard from "./components/SetupWizard";
import KitchenDashboard from "./components/pos/KitchenDashboard";

import { User, Shift, HeldOrder, Order } from "./types";
import { Wifi, WifiOff, AlertTriangle, RefreshCw, Layers, Database } from "lucide-react";

function OperationsTestingBanner() {
  const [testing, setTesting] = useState(false);
  useEffect(() => {
    let mounted = true;
    const refresh = () => { void fetch("/api/operations-mode")
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (mounted && data) setTesting(data.testing === true); }).catch(() => {}); };
    refresh();
    window.addEventListener("cashi-operations-changed", refresh);
    return () => { mounted = false; window.removeEventListener("cashi-operations-changed", refresh); };
  }, []);
  return testing ? <p dir="rtl" role="status" className="shrink-0 text-center bg-amber-200 p-2 text-sm font-bold">
    تسجيل بيانات الاختبار نشط. استخدم بيانات وهمية فقط.
  </p> : null;
}

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  declare readonly props: Readonly<ErrorBoundaryProps>;
  public state: ErrorBoundaryState = {
    hasError: false,
    error: null
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("ErrorBoundary caught an uncaught error:", error, errorInfo);
    fetch("/api/logs/error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: error.message,
        stack: error.stack,
        componentStack: errorInfo.componentStack
      })
    }).catch(err => console.error("Failed to send error to logger:", err));
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div className="h-screen w-screen flex flex-col overflow-hidden">
          <div className="pos-scroll-screen bg-brand-bg p-6 text-center select-none" style={{ fontFamily: "Cairo, sans-serif" }}>
            <div className="bg-brand-card p-8 rounded-3xl shadow-md max-w-md w-full border border-stone-200">
              <div className="w-16 h-16 bg-red-100 text-red-600 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-8 h-8">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" />
                </svg>
              </div>
              <h1 className="text-xl font-bold text-brand-text mb-2">حدث خطأ غير متوقع في الواجهة</h1>
              <p className="text-sm text-stone-500 mb-6 leading-relaxed font-semibold">
                لقد واجه البرنامج مشكلة تقنية مفاجئة. يرجى محاولة إعادة تحميل البرنامج أو التواصل مع الدعم الفني.
              </p>
              <div className="bg-stone-50 p-3 rounded-lg text-left text-xs font-mono text-stone-600 overflow-auto max-h-32 mb-6 border border-stone-200">
                {this.state.error?.message || "Unknown error"}
              </div>
              <button
                onClick={() => window.location.reload()}
                className="w-full bg-brand-primary hover:bg-brand-dark text-white py-3 rounded-xl font-bold transition-all shadow-md shadow-green-700/20"
              >
                إعادة تحميل البرنامج 🔄
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

import ActivationPanel, { TrialBanner, trialRemaining, type ActivationStatus } from "./components/ActivationPanel";

function CashiApp({ activation, onActivated, exitRecovery }: {
  activation: ActivationStatus;
  onActivated: (status: ActivationStatus, observedAt: number) => void;
  exitRecovery?: () => void;
}) {
  const [isolated, setIsolated] = useState(false);
  const [demo, setDemo] = useState(false);
  const [showActivation, setShowActivation] = useState(false);
  const recovering = !!exitRecovery;
  const activationRef = useRef(activation);
  activationRef.current = activation;
  const isOperationalNow = () => activationRef.current.active &&
    (activationRef.current.mode !== "trial" || trialRemaining(activationRef.current) > 0);
  useEffect(() => {
    fetch("/api/verification")
      .then(response => response.ok ? response.json() : null)
      .then(mode => { setIsolated(mode?.isolated === true); setDemo(mode?.demo === true); })
      .catch(() => {});
  }, []);
  // Navigation states
  const [activeScreen, setActiveScreen] = useState<"splash" | "setup" | "login" | "open_shift" | "sales" | "admin" | "kitchen">("splash");
  
  // إعدادات المنشأة
  const [settings, setSettings] = useState<any>(null);
  const [settingsChecked, setSettingsChecked] = useState<boolean>(false);

  // Auth & Shift states
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [activeShift, setActiveShift] = useState<Shift | null>(null);

  // Layout modals
  const [showHeldList, setShowHeldList] = useState<boolean>(false);
  const [showCloseShiftModal, setShowCloseShiftModal] = useState<boolean>(false);
  const [paymentParams, setPaymentParams] = useState<any | null>(null);
  
  // Connection states (Offline-First criteria)
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [offlineOrders, setOfflineOrders] = useState<any[]>([]);
  const syncLock = useRef(false);
  const shiftRequest = useRef<AbortController | undefined>(undefined);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [heldCount, setHeldCount] = useState<number>(0);

  // فحص إعدادات المنشأة عند بدء التشغيل
  useEffect(() => {
    const checkSettings = async () => {
      try {
        const res = await fetch("/api/settings");
        if (res.ok) {
          const data = await res.json();
          if (data && data.businessNameAr) {
            setSettings(data);
            setSettingsChecked(true);
          } else {
            setSettingsChecked(true);
          }
        } else {
          setSettingsChecked(true);
        }
      } catch (e) {
        // Offline — تحقق من الإعدادات المحلية
        const localSettings = localStorage.getItem("pos_settings");
        if (localSettings) {
          setSettings(JSON.parse(localSettings));
        }
        setSettingsChecked(true);
      }
    };
    checkSettings();
  }, []);

  // Detect internet connection changes
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    const handleLogoutEvent = () => {
      handleLogout();
    };

    const refreshQueue = () => {
      try { setOfflineOrders(pendingOrders()); }
      catch (error) { console.error("Pending orders could not be read", error); }
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("pos-logout", handleLogoutEvent);
    window.addEventListener("pos-pending-orders-changed", refreshQueue);

    setIsOnline(navigator.onLine);

    refreshQueue();

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("pos-logout", handleLogoutEvent);
      window.removeEventListener("pos-pending-orders-changed", refreshQueue);
    };
  }, []);

  // Poll server and count held bills
  const fetchHeldCount = async () => {
    try {
      const res = await fetch("/api/orders/held");
      if (res.ok) {
        const data = await res.json();
        setHeldCount(data.length);
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    if (currentUser) {
      fetchHeldCount();
    }
  }, [currentUser, showHeldList, activeShift?.id]);

  // Safety net background polling sync queue (every 30 seconds)
  useEffect(() => {
    const pollInterval = setInterval(() => {
      if (navigator.onLine) {
        setIsOnline(true);
        triggerSyncRoutine();
      } else {
        setIsOnline(false);
      }
    }, 30000);

    return () => clearInterval(pollInterval);
  }, [offlineOrders, currentUser, paymentParams, recovering, activation.mode]);

  const checkActiveShiftAndRoute = async (user: User, preferManagement: boolean) => {
    shiftRequest.current?.abort();
    const request = new AbortController();
    shiftRequest.current = request;
    let shift: Shift | null = null;
    try {
      const response = await fetch("/api/shifts/active", { signal: request.signal, cache: "no-store" });
      if (response.ok) {
        const active: Shift | null = await response.json();
        if (active?.status === "open") shift = active;
      }
    } catch { /* A failed lookup cannot open a sales screen. */ }
    if (request.signal.aborted) return;
    setActiveShift(shift);
    setActiveScreen(screenAfterShiftLookup(user.role, shift !== null, preferManagement));
  };

  const handleLoginSuccess = (user: User, token: string) => {
    setCurrentUser(user);
    localStorage.setItem("pos_token", token);
    localStorage.setItem("pos_user", JSON.stringify(user));
    
    if (user.role === "waiter") {
      setActiveScreen("kitchen");
      return;
    }
    void checkActiveShiftAndRoute(user, !recovering);
  };

  const handleShiftOpened = (shift: Shift) => {
    shiftRequest.current?.abort();
    setHeldCount(0);
    setPaymentParams(null);
    setActiveShift(shift);
    setActiveScreen("sales");
  };

  const handleShiftClosed = () => {
    setHeldCount(0);
    if (!currentUser || screenAfterShiftClosed(currentUser.role) === "login") {
      handleLogout();
      return;
    }
    shiftRequest.current?.abort();
    setShowHeldList(false);
    setShowCloseShiftModal(false);
    setPaymentParams(null);
    setActiveShift(null);
    setActiveScreen("admin");
  };

  const handleLogout = () => {
    if (localStorage.getItem("pos_token")) void fetch("/api/auth/logout", { method: "POST" }).catch(console.error);
    shiftRequest.current?.abort();
    setHeldCount(0);
    setShowHeldList(false);
    setShowCloseShiftModal(false);
    setPaymentParams(null);
    localStorage.removeItem("pos_user");
    localStorage.removeItem("pos_token");
    setCurrentUser(null);
    setActiveShift(null);
    setActiveScreen("login");
  };

  // معالج إكمال الإعداد الأول
  const handleSetupComplete = (newSettings: any) => {
    setSettings(newSettings);
    localStorage.setItem("pos_settings", JSON.stringify(newSettings));
    setActiveScreen("login");
  };

  // معالج انتهاء شاشة البداية
  const handleSplashComplete = useCallback(() => {
    if (settingsChecked) setActiveScreen(settings || recovering ? "login" : "setup");
  }, [settingsChecked, settings, recovering]);

  // Sync Offline Queue Routine
  const triggerSyncRoutine = async () => {
    if (recovering || !isOperationalNow() ||
        !currentUser || syncLock.current || !navigator.onLine || paymentParams) return;
    syncLock.current = true;
    setSyncing(true);
    try {
      for (const order of pendingOrders()) {
        if (!order?.id || !order.shiftId || order.cashierId !== currentUser.id) continue;
        const res = await fetch("/api/orders/sync", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(order),
        });
        if (res.ok || res.status === 409) {
          const reply = await res.json().catch(() => ({}));
          if (res.ok && reply.order?.id === order.id) {
            acknowledgeOrder(order.id);
          } else if (res.status === 409 && reply.reconciliationId === order.id) acknowledgeOrder(order.id);
        }
      }
    } catch (error) {
      console.error("Pending sales retry failed", error);
    } finally {
      syncLock.current = false;
      setSyncing(false);
    }
  };

  // Restore Held order callback
  const handleRestoreHeldOrder = async (held: HeldOrder) => {
    const injectEvent = new CustomEvent("pos-restore-held", { detail: held });
    window.dispatchEvent(injectEvent);
    
    alert("تم استدعاء السلة المحفوظة وتجهيزها في طاولة الصندوق.");
    setShowHeldList(false);
    
  };

  const shiftHasPendingInvoices = recovering && offlineOrders.some(order => order.shiftId === activeShift?.id);
  return (
    <div className="h-screen w-screen flex flex-col bg-brand-bg selection:bg-green-100 select-none overflow-hidden">
      {isolated && (
        <div role="status" className="shrink-0 bg-amber-200 px-3 py-1 text-center text-xs font-bold text-brand-text">
          {demo ? "عرض تجريبي · DEMO · رمز الدخول 6482 · بيانات وهمية فقط" : "اختبار معزول · ISOLATED TEST · استخدم بيانات وأرقام دخول تجريبية فقط"}
        </div>
      )}
      <OperationsTestingBanner />
      {activation.mode === "trial" && <TrialBanner status={activation} onUpgrade={() => setShowActivation(true)} />}
      {recovering && <div dir="rtl" className="shrink-0 bg-amber-100 text-center p-2 text-sm">
        وضع الاسترداد · إغلاق الوردية والتقارير والنسخ الاحتياطي
        {" · "}<button className="underline font-bold" onClick={exitRecovery}>العودة إلى التفعيل</button>
      </div>}
      {showActivation && activation.mode === "trial" && <div role="dialog" aria-modal="true" aria-label="تفعيل كاشي مدى الحياة"
        className="fixed inset-0 z-[100] bg-black/60 flex pos-scroll-dialog p-4">
        <div className="w-full max-w-md"><ActivationPanel status={activation} upgrade onActivated={(status, observedAt) => {
          onActivated(status, observedAt);
          setShowActivation(false);
        }} />
          <button className="bg-brand-card rounded p-2 mt-1" onClick={() => setShowActivation(false)}>إغلاق</button>
        </div>
      </div>}
      
      {/* Top Banner indicating unsynced offline queue */}
      {offlineOrders.length > 0 && (
        <div className="bg-orange-500 text-white px-4 py-2 text-center text-xs font-bold flex items-center justify-center gap-3 shrink-0">
          <AlertTriangle className="w-4 h-4 shrink-0 " />
          <span>
            تنبيه: يوجد عدد ({offlineOrders.length}) فواتير تم بيعها أوفلاين معلقة بانتظار المزامنة.
          </span>
          <button
            onClick={triggerSyncRoutine}
            disabled={syncing || !isOnline}
            className="bg-brand-card text-orange-700 px-3 py-1 rounded-md hover:bg-stone-50 transition-all font-extrabold flex items-center gap-1 disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${syncing ? "animate-spin" : ""}`} />
            <span>مزامنة الآن</span>
          </button>
        </div>
      )}

      {/* Screen Routing */}
      {activeScreen === "splash" && (
        <SplashScreen onComplete={handleSplashComplete} contained={activation.mode === "trial" || recovering} />
      )}

      {!recovering && activeScreen === "setup" && (
        <SetupWizard onSetupComplete={handleSetupComplete} />
      )}

      {activeScreen === "login" && (
        <PinLogin onLoginSuccess={handleLoginSuccess} onOpenKitchen={recovering ? undefined : () => setActiveScreen("kitchen")} />
      )}

      {!recovering && activeScreen === "kitchen" && (
        <KitchenDashboard onBack={() => setActiveScreen("login")} />
      )}

      {!recovering && activeScreen === "open_shift" && currentUser && (
        <OpenShift
          user={currentUser}
          onShiftOpened={handleShiftOpened}
          onBackToLogin={handleLogout}
          onOpenAdmin={canManageShifts(currentUser.role) ? () => setActiveScreen("admin") : undefined}
        />
      )}

      {recovering && currentUser && ["open_shift", "sales", "kitchen"].includes(activeScreen) && (
        <section dir="rtl" className="p-5 space-y-3 overflow-auto">
          <h1 className="font-bold text-xl">استرداد بيانات كاشي</h1>
          <div className="flex gap-2 flex-wrap">
            {activeShift && <button disabled={shiftHasPendingInvoices} className="border rounded bg-brand-card px-3 py-2 disabled:opacity-50"
              onClick={() => setShowCloseShiftModal(true)}>إغلاق الوردية الحالية</button>}
            {canManageShifts(currentUser.role) &&
              <button className="border rounded bg-brand-card px-3 py-2" onClick={() => setActiveScreen("admin")}>التقارير والنسخ الاحتياطي</button>}
            <button className="border rounded bg-brand-card px-3 py-2" onClick={handleLogout}>تسجيل الخروج</button>
          </div>
          {shiftHasPendingInvoices && <p role="status">توجد فواتير معلّقة. فعّل كاشي مدى الحياة لمزامنتها قبل إغلاق الوردية.</p>}
          {activeShift && showCloseShiftModal && !shiftHasPendingInvoices &&
            <CloseShift shift={activeShift} onShiftClosed={handleShiftClosed} onCancel={() => setShowCloseShiftModal(false)} />}
        </section>
      )}

      {!recovering && activeScreen === "sales" && currentUser && activeShift && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <SaleInvoice
            key={activeShift.id}
            shift={activeShift}
            onCloseShift={() => setShowCloseShiftModal(true)}
            onOpenAdmin={() => { if (canManageShifts(currentUser.role)) setActiveScreen("admin"); }}
            isOnline={isOnline}
            onOpenHeldList={() => setShowHeldList(true)}
            heldCount={heldCount}
            onTriggerPayment={(params) => setPaymentParams(params)}
          />

          {/* Suspended bills side panel */}
          {showHeldList && (
            <HeldOrders
              activeShiftId={activeShift.id}
              canRecover={["admin", "manager"].includes(currentUser.role)}
              onRestore={handleRestoreHeldOrder}
              onClose={() => setShowHeldList(false)}
            />
          )}

          {/* Close Shift Modal layout */}
          {showCloseShiftModal && (
            <CloseShift
              shift={activeShift}
              onShiftClosed={handleShiftClosed}
              onCancel={() => setShowCloseShiftModal(false)}
            />
          )}

          {/* Checkout Payment processing Modal */}
          {paymentParams && (
            <PaymentModal
              {...paymentParams}
              shiftId={activeShift.id}
              cashierId={currentUser.id}
              cashierName={currentUser.fullName}
              isOnline={isOnline}
              canCommit={isOperationalNow}
              onCancel={() => setPaymentParams(null)}
              onPaymentSuccess={() => {
                window.dispatchEvent(new Event("pos-clear-cart"));
                setPaymentParams(null);
                fetchHeldCount();
              }}
            />
          )}
        </div>
      )}

      {activeScreen === "admin" && currentUser && canManageShifts(currentUser.role) && (
        <AdminDashboard
          currentUser={currentUser}
          recoveryOnly={recovering}
          hasOpenShift={activeShift !== null}
          onBack={() => {
            if (recovering) setActiveScreen(activeShift ? "sales" : "open_shift");
            else void checkActiveShiftAndRoute(currentUser, false);
          }}
        />
      )}

    </div>
  );
}

export default function App() {
  const [activation, setActivation] = useState<ActivationStatus>();
  const [recovery, setRecovery] = useState(false);
  const [connectionError, setConnectionError] = useState(false);
  const statusRevision = useRef(0);

  function acceptStatus(status: ActivationStatus, observedAt: number) {
    const deadline = status.mode === "trial" ? observedAt + (status.remainingMs ?? 0) : undefined;
    setActivation(current => {
      if (current && current.mode === status.mode && current.active === status.active && current.required === status.required &&
          current.configured === status.configured && current.legacyAccess === status.legacyAccess &&
          current.protectedStorage === status.protectedStorage &&
          (current.deadline === deadline || (current.deadline !== undefined && deadline !== undefined &&
            Math.abs(current.deadline - deadline) < 200))) return current;
      return { ...status, deadline };
    });
    setConnectionError(false);
  }

  function onActivated(status: ActivationStatus, observedAt: number) {
    statusRevision.current++;
    setRecovery(false);
    acceptStatus(status, observedAt);
  }

  useEffect(() => {
    let stopped = false;
    let requesting = false;
    async function refresh() {
      if (requesting) return;
      requesting = true;
      const revision = statusRevision.current;
      const requestedAt = performance.now();
      try {
        const response = await fetch("/api/activation", { cache: "no-store" });
        if (!response.ok) throw new Error("Activation status unavailable");
        const status = await response.json();
        if (!stopped && revision === statusRevision.current) acceptStatus(status, requestedAt);
      } catch {
        if (!stopped && revision === statusRevision.current) setConnectionError(true);
      } finally { requesting = false; }
    }
    void refresh();
    const poll = window.setInterval(refresh, 3000);
    return () => { stopped = true; window.clearInterval(poll); };
  }, []);

  useEffect(() => {
    if (activation?.mode !== "trial") return;
    const timer = window.setTimeout(() => {
      setActivation(current => current === activation ? { ...activation, mode: "expired", active: false } : current);
    }, trialRemaining(activation));
    return () => window.clearTimeout(timer);
  }, [activation]);

  const locked = activation?.required && !activation.active;
  return (
    <ErrorBoundary>
      {!activation ? <p role="status" className="p-6">{connectionError ? "تعذّر الاتصال بكاشي. جارٍ إعادة المحاولة…" : "جارٍ تشغيل كاشي…"}</p> :
        locked && (!recovery || !activation.legacyAccess) ?
          <main dir="rtl" className="h-screen overflow-auto bg-brand-bg p-4 flex flex-col items-center justify-center gap-3">
            <ActivationPanel status={activation} onActivated={onActivated} />
            {activation.legacyAccess && <button className="text-sm underline" onClick={() => setRecovery(true)}>إغلاق الوردية أو الوصول إلى التقارير والنسخ الاحتياطي</button>}
          </main> :
          <CashiApp activation={activation} onActivated={onActivated} exitRecovery={locked ? () => setRecovery(false) : undefined} />}
    </ErrorBoundary>
  );
}
