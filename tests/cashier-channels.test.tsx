import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { cashierChannelGroups, cashierChannelOrderType, cashierMode, cashierOrderLabel, preferredCashierChannel } from "../src/cashierChannels";
import CheckoutColumn from "../src/components/pos/CheckoutColumn";
import type { Shift } from "../src/types";
import { catalogQuote } from "../utils/catalogPricing";
import { parseMenu } from "../utils/menu";
import { resolveChannel } from "../utils/salesChannel";

const sample = parseMenu(JSON.parse(fs.readFileSync("public/cashi-menu-sample.json", "utf8")));

test("the off-premises mode selects typed takeaway when direct delivery is missing or disabled", () => {
  const full = cashierChannelGroups(sample.salesChannels);
  assert.equal(preferredCashierChannel("dine-in", full["dine-in"])?.id, "in-store");
  assert.equal(preferredCashierChannel("off-premises", full["off-premises"])?.id, "direct-delivery");
  for (const channels of [
    sample.salesChannels.filter(channel => channel.id !== "direct-delivery"),
    sample.salesChannels.map(channel => channel.id === "direct-delivery" ? { ...channel, isActive: false } : channel),
  ]) {
    const group = cashierChannelGroups(channels)["off-premises"];
    assert.deepEqual(group.map(channel => channel.id), ["takeaway"]);
    const selected = preferredCashierChannel("off-premises", group)!;
    assert.equal(cashierChannelOrderType(selected), "takeaway");
    assert.equal(resolveChannel(channels, cashierChannelOrderType(selected), selected.id)?.id, "takeaway");
    assert.equal(resolveChannel(channels, "delivery", selected.id), undefined);
  }
  assert.equal(preferredCashierChannel("off-premises", []), undefined);
});

test("legacy apps and explicit imported apps share a stable mode while prices use their actual channel", () => {
  const legacy = sample.salesChannels.map(({ orderType, ...channel }) => channel);
  for (const channels of [sample.salesChannels, legacy]) {
    const groups = cashierChannelGroups(channels);
    assert.ok(groups.apps.some(channel => channel.id === "jahez"));
    assert.ok(groups.apps.some(channel => channel.id === "mrsool"));
    assert.ok(!groups.apps.some(channel => channel.id === "direct-delivery"));
    for (const channel of groups.apps) {
      const type = cashierChannelOrderType(channel);
      assert.equal(type, "delivery");
      assert.equal(cashierMode(type, channel.id), "apps");
      assert.ok(resolveChannel(channels, type, channel.id));
    }
  }
  const product = sample.products[0];
  const options = { variantId: "large", modifierIds: ["standard-bun", "cheese"] };
  for (const [id, amount] of Object.entries({ "in-store": 2700, takeaway: 2800, "direct-delivery": 3050, jahez: 3175, mrsool: 3650 })) {
    const channel = sample.salesChannels.find(channel => channel.id === id)!;
    assert.equal(catalogQuote(product, resolveChannel(sample.salesChannels, cashierChannelOrderType(channel), id), [], options)?.minor, amount);
  }
  const hiddenProduct = { ...product, availability: { ...product.availability, jahez: false } };
  assert.equal(catalogQuote(hiddenProduct, resolveChannel(sample.salesChannels, "delivery", "jahez"), [], options), null);
});

test("checkout shows channel and customer for each mode and delivery notes only for direct delivery", () => {
  const noop = () => {};
  const shift = { id: "test-shift" } as Shift;
  const customer = { id: "test-recipient", fullName: "عميل اختبار", phone: "0500000000", createdAt: "2026-01-01" };
  for (const id of ["in-store", "takeaway", "direct-delivery", "jahez", "mrsool"]) {
    const channel = sample.salesChannels.find(channel => channel.id === id)!;
    const type = cashierChannelOrderType(channel);
    const html = renderToStaticMarkup(<CheckoutColumn isOnline shift={shift} onCloseShift={noop} onOpenHeldList={noop}
      heldCount={0} searchQuery="" setSearchQuery={noop} customers={[customer]} selectedCustomer={customer}
      setSelectedCustomer={noop} setShowAddCustomerModal={noop} cart={[]} setCart={noop}
      totals={{ subtotal: 0, discountAmount: 0, taxableAmount: 0, taxAmount: 0, grandTotal: 0 }}
      appliedDiscount={{ value: 0, type: "fixed", reason: "" }} orderType={type}
      channels={sample.salesChannels} selectedChannelId={channel.id} setSelectedChannelId={noop}
      deliveryNotes="ملاحظات تجريبية" setDeliveryNotes={noop} updateQuantity={noop} removeFromCart={noop}
      handleOpenDiscountModal={noop} handleHoldOrder={noop} handleProceedToPayment={noop} />);
    assert.ok(html.includes(channel.name));
    assert.match(html, /0500000000/);
    assert.equal(html.includes("عميل التوصيل"), id === "direct-delivery");
    assert.equal(html.includes("عنوان أو ملاحظات التوصيل"), id === "direct-delivery");
    assert.equal(html.includes("ملاحظات تجريبية"), id === "direct-delivery");
    if (id === "jahez" || id === "mrsool") assert.ok(cashierOrderLabel(type, id, channel.name).includes(channel.name));
  }
});
