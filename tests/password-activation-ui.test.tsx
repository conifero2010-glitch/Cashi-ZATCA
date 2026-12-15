import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import ActivationPanel, { TrialBanner } from "../src/components/ActivationPanel";

const status = { required: true, active: false, configured: true, protectedStorage: true } as const;

test("activation markup is RTL, starts with a hidden password field, and explains expiry", () => {
  const first = renderToStaticMarkup(<ActivationPanel status={{ ...status, mode: "unactivated" }} onActivated={() => {}} />);
  assert.match(first, /dir="rtl"/);
  assert.match(first, /alt="كاشي"/);
  assert.match(first, /type="password"/);
  assert.match(first, /إظهار/);
  assert.doesNotMatch(first, /معرّف|<textarea/);
  const expired = renderToStaticMarkup(<ActivationPanel status={{ ...status, mode: "expired" }} onActivated={() => {}} />);
  assert.match(expired, /انتهت الفترة التجريبية لكاشي/);
  assert.match(expired, /كلمة مرور التفعيل مدى الحياة/);
});

test("trial banner contains a countdown, a progress indicator and immediate lifetime activation", () => {
  const markup = renderToStaticMarkup(<TrialBanner status={{ ...status, active: true, mode: "trial",
    deadline: performance.now() + ((24 + 3) * 60 + 12) * 60_000 }} onUpgrade={() => {}} />);
  assert.match(markup, /أنت تستخدم النسخة التجريبية من كاشي/);
  assert.match(markup, /المتبقي.*يوم.*ساعة.*دقيقة/);
  assert.match(markup, /<progress/);
  assert.match(markup, /أدخل مفتاح التفعيل للاستمتاع بالبرنامج مدى الحياة/);
  assert.match(markup, /تفعيل مدى الحياة/);
});
