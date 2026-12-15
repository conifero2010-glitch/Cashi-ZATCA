import { useEffect, useState } from "react";
import { LiveOperationsPanel } from "./LiveOperationsPanel";
import { pendingOrders } from "../../pendingOrders";
import type { User, Product, SalesChannel } from "../../types";

const button = "rounded-lg border border-stone-300 px-3 py-2 font-bold hover:bg-stone-50 disabled:opacity-40";
const field = "rounded-lg border border-stone-300 p-2";
const card = "bg-brand-card rounded-2xl border border-stone-200 p-5 space-y-3";
async function request(url: string, method = "GET", body?: unknown) {
  const response = await fetch(url, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.errors?.join("\n") ?? data?.error ?? "تعذر إتمام العملية (" + response.status + ")");
  }
  return response;
}
async function json(url: string, method = "GET", body?: unknown) {
  return (await request(url, method, body)).json();
}
function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function base64(file: File) {
  return new Promise<string>((resolve, reject) => {
    if (file.size > 8 * 1024 * 1024) return reject(new Error("الحد الأقصى للملف 8 ميجابايت"));
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
}
type Action = { table: string; id: string; action: string };
type Channel = SalesChannel & { itemPrices?: { itemId: string; price: number }[] };
const initialChannel = { id: "", name: "", orderType: "delivery", fallback: "none", defaultMarkupPercent: 0, isActive: true };

function MenuManagement() {
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState("merge");
  const [preview, setPreview] = useState<{ digest: string; actions: Action[]; errors: string[]; warnings?: string[] } | null>(null);
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  async function handle(action: "preview" | "apply") {
    if (!file) return;
    setBusy(action === "preview" ? "جارٍ قراءة الملف والتحقق…" : "جارٍ إنشاء النسخة الاحتياطية وتطبيق التغييرات…");
    setMessage("");
    if (action === "preview") setPreview(null);
    try {
      const format = /\.xlsx$/i.test(file.name) ? "xlsx" : /\.json$/i.test(file.name) ? "json" : null;
      if (!format) throw new Error("اختر ملف JSON أو Excel");
      const result = await json("/api/menu-management/" + action, "POST", { file: await base64(file), mode, format, confirm, digest: preview?.digest });
      if (action === "preview") setPreview(result);
      else { setPreview(null); setMessage("تم تطبيق " + result.applied + " تغيير."); }
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(""); }
  }
  return <section className={card}>
    <h3 className="font-bold text-brand-ink">إدارة المنيو · Menu management</h3>
    <div className="flex flex-wrap gap-2">{["template", "export"].flatMap(action => ["json", "xlsx"].map(format =>
      <button className={button} key={action + format} onClick={async () => {
        try {
          const response = await request("/api/menu-management/" + action + "/" + format);
          const blob = await response.blob();
          if (format === "json" && action === "export") {
            const data = JSON.parse(await blob.text());
            setMessage(data.warnings?.join("\n") || "");
          }
          saveFile(blob, "cashi-menu-" + action + "." + format);
        } catch (error) { setMessage((error as Error).message); }
      }}>{action === "template" ? "قالب / Template" : "تصدير / Export"} {format.toUpperCase()}</button>))}</div>
    <div className="flex flex-wrap gap-2">
      <label>ملف المنيو <input type="file" accept=".json,.xlsx" onChange={event => { setFile(event.target.files?.[0] ?? null); setPreview(null); }} /></label>
      <label>طريقة الاستيراد <select className={field} value={mode} onChange={event => { setMode(event.target.value); setPreview(null); setConfirm(""); }}>
        <option value="add">إضافة فقط / Add</option><option value="update">تحديث فقط / Update</option>
        <option value="merge">دمج / Merge</option><option value="replace">استبدال / Replace</option>
      </select></label>
      <button className={button} disabled={!file || !!busy} onClick={() => handle("preview")}>معاينة / Preview</button>
    </div>
    {preview && <div className="space-y-2">
      <p className="text-sm">{(["add", "update", "archive", "skip"]).map(action => action + " " + preview.actions.filter(row => row.action === action).length).join(" · ")}</p>
      <ul className="max-h-44 overflow-auto border rounded p-2 text-sm">{preview.actions.map(row => <li key={row.table + row.id}>{row.action} · {row.table} · {row.id}</li>)}</ul>
      {preview.errors.map(error => <p key={error} className="text-red-700">{error}</p>)}
      {!!preview.warnings?.length && <ul className="max-h-28 overflow-y-auto text-sm text-amber-800">
        {preview.warnings.map(warning => <li key={warning}>{warning}</li>)}
      </ul>}
      {mode === "replace" && <label>لتأكيد أرشفة الأصناف المتوقفة اكتب REPLACE <input className={field} value={confirm} onChange={event => setConfirm(event.target.value)}/></label>}
      <button className={button} disabled={!!busy || !!preview.errors.length || (mode === "replace" && confirm !== "REPLACE")} onClick={() => handle("apply")}>تطبيق / Apply</button>
    </div>}
    {(busy || message) && <p role="status" className="whitespace-pre-wrap text-sm">{busy || message}</p>}
  </section>;
}

function ChannelManagement() {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [draft, setDraft] = useState(initialChannel);
  const [editing, setEditing] = useState(false);
  const [product, setProduct] = useState("");
  const [price, setPrice] = useState("");
  const [dates, setDates] = useState({ from: "", to: "" });
  const [message, setMessage] = useState("");
  const [report, setReport] = useState<any>(null);
  const refresh = () => Promise.all([json("/api/channels?all=1"), json("/api/menu")])
    .then(([list, menu]) => { setChannels(list); setProducts(menu.products); });
  const selectedPrice = channels.find(channel => channel.id === draft.id)?.itemPrices?.find(row => row.itemId === product)?.price;
  async function run(action: () => Promise<unknown>, notice: string) {
    try { await action(); setMessage(notice); } catch (error) { setMessage((error as Error).message); }
  }
  useEffect(() => { refresh().catch(error => setMessage(error.message)); }, []);
  return <section className={card}>
    <h3 className="font-bold text-brand-ink">قنوات البيع والأسعار · Sales channels and pricing</h3>
    <div className="flex gap-2 flex-wrap">
      <select className={field} value={editing ? draft.id : ""} aria-label="قناة البيع" onChange={event => {
        const channel = channels.find(item => item.id === event.target.value);
        setEditing(!!channel); setDraft(channel ? { ...initialChannel, ...channel, orderType: channel.orderType ?? (channel.id === "in-store" ? "dine_in" : "takeaway"),
          fallback: channel.fallback ?? "legacy" } : initialChannel);
      }}><option value="">قناة جديدة</option>{channels.map(channel => <option key={channel.id} value={channel.id}>{channel.name}{channel.isActive ? "" : " (متوقفة)"}</option>)}</select>
      <input className={field} placeholder="Stable ID" aria-label="معرف القناة" value={draft.id} disabled={editing} onChange={e => setDraft({ ...draft, id: e.target.value })} />
      <input className={field} placeholder="اسم القناة" aria-label="اسم القناة" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
      <select className={field} aria-label="نوع القناة" value={draft.orderType} onChange={e => setDraft({ ...draft, orderType: e.target.value })}>
        <option value="dine_in">صالة</option><option value="takeaway">استلام</option><option value="delivery">توصيل</option>
      </select>
      <select className={field} aria-label="قاعدة السعر المفقود" value={draft.fallback} onChange={e => setDraft({ ...draft, fallback: e.target.value })}>
        <option value="none">منع البيع دون سعر</option><option value="base">السعر الأساسي</option>
        <option value="markup">السعر الأساسي مع زيادة</option><option value="legacy">قاعدة الأسعار السابقة</option>
      </select>
      {draft.fallback === "markup" && <input className={field} type="number" min="0" step=".01" aria-label="نسبة الزيادة" value={draft.defaultMarkupPercent}
        onChange={e => setDraft({ ...draft, defaultMarkupPercent: Number(e.target.value) })} />}
      <label><input type="checkbox" checked={draft.isActive} onChange={e => setDraft({ ...draft, isActive: e.target.checked })} /> مفعّلة</label>
      <button className={button} onClick={() => run(async () => { await json("/api/channels", "POST", draft); setEditing(true); await refresh(); }, "تم حفظ القناة")}>حفظ القناة</button>
    </div>
    {editing && <>
      <div className="flex flex-wrap gap-2">
        <select className={field} aria-label="الصنف" value={product} onChange={event => { setProduct(event.target.value); setPrice(""); }}>
          <option value="">اختر الصنف</option>{products.map(item => <option key={item.id} value={item.id}>{item.nameAr}</option>)}
        </select>
        <input className={field} type="number" min="0" step=".01" placeholder={selectedPrice?.toString() ?? "سعر القناة"} value={price} onChange={e => setPrice(e.target.value)} />
        <button className={button} disabled={!product || !price} onClick={() => run(async () => {
          await json("/api/channels/" + draft.id + "/items/" + product + "/price", "PUT", { price: Number(price) });
          await refresh();
        }, "تم حفظ سعر القناة")}>حفظ السعر</button>
      </div>
      <p className="text-sm text-stone-600">لتعديل أسعار الخيارات أو تعديل عدة أصناف، صدّر المنيو ثم استورد الأسعار بعد المعاينة.</p>
      <div className="flex flex-wrap gap-2">
        <label>من <input className={field} type="date" value={dates.from} onChange={e => setDates({ ...dates, from: e.target.value })}/></label>
        <label>إلى <input className={field} type="date" value={dates.to} onChange={e => setDates({ ...dates, to: e.target.value })}/></label>
        <button className={button} disabled={!dates.from || !dates.to} onClick={() => run(async () => {
          setReport(await json("/api/reports/channel?" + new URLSearchParams({ ...dates, channelId: draft.id })));
        }, "تم عرض تقرير القناة")}>تقرير القناة</button>
      </div>
      {report && <p>المبيعات {report.totalSales} · الفواتير {report.orderCount} · ضريبة {report.totalTax}</p>}
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}

function SystemMaintenance({ admin }: { admin: boolean }) {
  const [diagnostics, setDiagnostics] = useState<any>(null);
  const [license, setLicense] = useState<any>(null);
  const [backups, setBackups] = useState<any>(null);
  const [updates, setUpdates] = useState<any>(null);
  const [updateAction, setUpdateAction] = useState("");
  const [updateNotice, setUpdateNotice] = useState<{ text: string; error?: boolean }>();
  const [confirmInstall, setConfirmInstall] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = () => Promise.allSettled([
    json("/api/diagnostics").then(setDiagnostics), json("/api/activation").then(setLicense),
    json("/api/software-updates").then(setUpdates),
    ...(admin ? [json("/api/maintenance/backups").then(setBackups)] : []),
  ]);
  async function run(call: () => Promise<unknown>, success: string) {
    setBusy(true);
    try { await call(); setMessage(success); await refresh(); }
    catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  async function runUpdate(action: string) {
    setConfirmInstall(false);
    setUpdateAction(action);
    setBusy(true);
    setUpdateNotice({ text: action === "install" ? "جارٍ التحقق من جاهزية كاشي وإنشاء نسخة احتياطية…" :
      action === "download" ? "جارٍ تنزيل التحديث الموقّع والتحقق منه…" : "جارٍ البحث عن تحديث موقّع…" });
    try {
      const result = await json("/api/software-updates/" + action, "POST");
      if (action !== "install") setUpdates(previous => ({ ...previous, ...result }));
      setUpdateNotice({ text: action === "install" ? "طلب كاشي من ويندوز فتح المثبّت. أكمل خطوات التثبيت في نافذة ويندوز." :
        action === "download" ? "تم تنزيل التحديث والتحقق منه. يمكنك تثبيته الآن." :
        result?.hasUpdate ? "يتوفر تحديث كاشي الموقّع." : "إصدار كاشي محدّث." });
    } catch (error) {
      const detail = (error as Error).message;
      setUpdateNotice({ text: /[\u0600-\u06ff]/.test(detail) ? detail :
        "تعذّر إكمال التحديث. تحقق من الاتصال ومصدر التحديث أو حاول مرة أخرى.", error: true });
    } finally { setBusy(false); setUpdateAction(""); }
  }
  useEffect(() => { void refresh(); }, [admin]);
  useEffect(() => {
    if (!admin || !busy || !updates?.configured) return;
    const timer = window.setInterval(() => { json("/api/software-updates").then(setUpdates).catch(() => {}); }, 800);
    return () => window.clearInterval(timer);
  }, [admin, busy, updates?.configured]);
  return <>
    <section className={card} id="software-updates" aria-labelledby="software-updates-title">
      <h3 id="software-updates-title" className="font-bold text-brand-ink">تحديثات البرنامج</h3>
      <p>الإصدار الحالي {updates?.current ?? "…"} · أحدث إصدار {updates?.latest ?? "—"}</p>
      <p>آخر تحقق {updates?.lastCheck ? new Date(updates.lastCheck).toLocaleString("ar") : "لم يتم التحقق بعد"}</p>
      <p role="status">{!updates ? "جارٍ قراءة حالة خدمة التحديث…" : updates.isolated ?
        "خدمة التحديث غير مفعّلة في العرض التجريبي أو الاختبار المعزول." : !updates.configured ?
        "لم يُهيّأ مصدر التحديث الموقّع لهذا الإصدار." : !updates.canManage ?
        "عرض فقط. إدارة التحديث متاحة لمسؤول كاشي من هذا الجهاز." : updates.failure ?
        "تعذّر إكمال آخر عملية تحديث." : updates.busy ? "جارٍ تنفيذ طلب التحديث…" : "خدمة التحديث جاهزة."}</p>
      {updates?.notes && <p className="whitespace-pre-wrap">{updates.notes}</p>}
      <div className="flex flex-wrap gap-2">{[["check","التحقق من التحديث"],["download","تنزيل التحديث"],["install","تثبيت وإعادة تشغيل"]].map(([action, label]) =>
        <button key={action} className={button} disabled={busy || confirmInstall || updates?.installStage === "closing" ||
          !updates?.canManage || !updates.configured || (action === "download" && !updates.hasUpdate) ||
          (action === "install" && !updates.staged)} onClick={() => {
            if (action === "install") { setConfirmInstall(true); setUpdateNotice(undefined); }
            else void runUpdate(action);
          }}>{label}</button>)}</div>
      {confirmInstall && <div className="border rounded-lg p-3">
        <p>سيأخذ كاشي نسخة احتياطية ويغلق البرنامج بعد فتح المثبّت. هل تريد المتابعة؟</p>
        <button type="button" className={button} onClick={() => void runUpdate("install")}>متابعة التثبيت</button>
        <button type="button" className={button} onClick={() => setConfirmInstall(false)}>إلغاء</button>
      </div>}
      {updateNotice && <p role={updateNotice.error ? "alert" : "status"}>{updateAction === "install" && updates?.installStage === "launch"
        ? "جارٍ فتح مثبّت ويندوز…" : updateNotice.text}</p>}
      {updates?.busy && <progress max={100} value={updates.progress} aria-label="تقدم تنزيل التحديث" />}
      <ul className="text-sm">{updates?.history?.map((entry: any) => <li key={entry.time}>{entry.version} · {entry.state} · {entry.time}</li>)}</ul>
    </section>
    {admin && backups && <section className={card}>
      <h3 className="font-bold text-brand-ink">البيانات والنسخ الاحتياطي · Backups</h3>
      <div className="flex gap-2 flex-wrap">
        <label>المجلد <input dir="ltr" className={field} value={backups.location} onChange={e => setBackups({ ...backups, location: e.target.value })}/></label>
        <label>عدد النسخ اليومية <input className={field} type="number" min="7" max="365" value={backups.retention}
          onChange={e => setBackups({ ...backups, retention: Number(e.target.value) })}/></label>
        <button className={button} disabled={busy || diagnostics?.isolated} onClick={() => run(() => json("/api/maintenance/backups", "PUT",
          { location: backups.location, retention: backups.retention }), "تم حفظ الإعدادات")}>حفظ الإعدادات</button>
        <button className={button} disabled={busy} onClick={() => run(() => json("/api/maintenance/backups", "POST"), "تم إنشاء النسخة والتحقق منها")}>نسخة يدوية</button>
      </div>
      <ul className="max-h-44 overflow-auto">{backups.backups?.map((row: any) => <li className="flex flex-wrap items-center gap-2" key={row.id}>
        <span dir="ltr" className="text-xs">{row.id}</span>
        <button className={button} onClick={() => run(() => json("/api/maintenance/backups/" + row.id + "/verify"), "النسخة سليمة")}>تحقق</button>
        <button className={button} onClick={() => run(async () => saveFile(await (await request("/api/maintenance/backups/" + row.id + "/download")).blob(), row.id + ".cashi"), "تم تجهيز النسخة")}>تنزيل</button>
      </li>)}</ul>
      <LiveOperationsPanel json={json} button={button} field={field} />
      {!diagnostics?.isolated && <label className="block">استعادة نسخة احتياطية <input type="file" accept=".cashi,.json" disabled={busy}
        onChange={event => {
          const file = event.target.files?.[0]; event.target.value = "";
          if (!file || !window.confirm("ستحل النسخة المحددة محل البيانات الحالية. تأكد من إغلاق الورديات وأخذ نسخة آمنة. متابعة؟")) return;
          void run(async () => {
            if (file.size > 24 * 1024 * 1024 || pendingOrders().length) throw new Error("الملف كبير أو توجد فواتير معلقة");
            await json("/api/backup/restore", "POST", { confirm: "RESTORE_DATABASE", backupContent: await file.text() });
            window.location.reload();
          }, "تمت الاستعادة");
        }}/></label>}
    </section>}
    {license?.required && <section className={card}>
      <h3 className="font-bold text-brand-ink">التفعيل · License</h3>
      <p>{license.active ? "تفعيل دائم لهذا الجهاز" : "التفعيل مطلوب"}</p><code dir="ltr">{license.deviceId}</code>
    </section>}
    {diagnostics && <section className={card}>
      <h3 className="font-bold text-brand-ink">التشخيص والدعم · Diagnostics</h3>
      <p>الإصدار {diagnostics.version} · قاعدة البيانات {diagnostics.database} · المزامنة {diagnostics.synchronization}</p>
      <p>عمليات بانتظار المراجعة {diagnostics.pendingReconciliation} · التخزين {diagnostics.storage}</p>
      <div className="flex flex-wrap gap-2">
        <input className={field} maxLength={160} placeholder="بيانات الدعم الفني العامة" value={diagnostics.supportContact}
          onChange={event => setDiagnostics({ ...diagnostics, supportContact: event.target.value })}/>
        <button className={button} onClick={() => run(() => json("/api/settings", "PUT", { supportContact: diagnostics.supportContact }), "تم حفظ بيانات الدعم")}>حفظ الدعم</button>
        {!diagnostics.isolated && license?.active && <>
          <button className={button} disabled={busy} onClick={() => run(() => json("/api/diagnostics/hardware", "POST", { action: "printer" }), "تم إرسال صفحة اختبار")}>اختبار الطابعة</button>
          <button className={button} disabled={busy} onClick={() => {
            if (window.confirm("فتح درج النقد للاختبار؟")) void run(() => json("/api/diagnostics/hardware", "POST", { action: "drawer" }), "تم إرسال أمر فتح الدرج");
          }}>اختبار الدرج</button>
        </>}
        <button className={button} onClick={() => {
          const { supportContact, ...report } = diagnostics;
          let pendingOnTerminal: number | "unreadable" = "unreadable";
          try { pendingOnTerminal = pendingOrders().length; } catch { /* Corrupt queue reported without contents. */ }
          saveFile(new Blob([JSON.stringify({ ...report, pendingOnTerminal }, null, 2)], { type: "application/json" }), "cashi-diagnostics.json");
        }}>تصدير تقرير تشخيص منقح</button>
        {admin && diagnostics.demo && <button className={button} disabled={busy} onClick={() => {
          if (window.confirm("مسح بيانات النسخة التجريبية وإعادة الأمثلة؟")) void run(async () => {
            await json("/api/demo/reset", "POST", { confirm: "RESET_DEMO" });
            localStorage.removeItem("pos_offline_orders"); window.location.reload();
          }, "تمت إعادة العرض التجريبي");
        }}>إعادة بيانات العرض التجريبي</button>}
      </div>
    </section>}
    {message && <p role="status" className="bg-brand-bg rounded p-3 whitespace-pre-wrap">{message}</p>}
  </>;
}

export default function CommercialSettings({ user }: { user: User }) {
  if (!["admin", "manager"].includes(user.role)) return null;
  return <div className="space-y-4"><SystemMaintenance admin={user.role === "admin"}/><MenuManagement /><ChannelManagement /></div>;
}
