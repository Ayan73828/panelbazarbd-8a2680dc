// Server-only Telegram bot logic. Uses the same database as the website.
import { notifyOwner, privateSetting } from "@/lib/uddoktapay.server";
import { getResetDeviceAccessForUser, reserveResetDeviceUseForUser, refundResetDeviceUseForUser } from "@/lib/reset-device-limits.server";

export const SITE_URL = process.env["SITE_URL"] || "https://panelbazarbd.shop";

// Cache Telegram-only configuration briefly so each button tap avoids repeat settings reads.
const telegramSettingsCache = new Map<string, { value: string; expiresAt: number }>();
const TELEGRAM_SETTINGS_TTL_MS = 15_000;
async function telegramSetting(key: string): Promise<string> {
  const cached = telegramSettingsCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const value = (await privateSetting(key)) || "";
  telegramSettingsCache.set(key, { value, expiresAt: Date.now() + TELEGRAM_SETTINGS_TTL_MS });
  return value;
}
export async function telegramOwnerChatId(): Promise<string> {
  const envValue = process.env["TELEGRAM_OWNER_CHAT_ID"] ||
    process.env["TELEGRAM_SUPPORT_TELEGRAM_CHAT_ID"] ||
    process.env["TELEGRAM_SUPPORT_CHAT_ID"] ||
    process.env["SUPPORT_TELEGRAM_CHAT_ID"] ||
    process.env["TELEGRAM_CHAT_ID"];
  return envValue || await telegramSetting("telegram_chat_id");
}

/* eslint-disable @typescript-eslint/no-explicit-any */
async function tg(method: string, body: Record<string, unknown>) {
  // The webhook requires TELEGRAM_BOT_TOKEN in the environment; prefer it to avoid
  // a private-settings DB lookup before every Telegram API request.
  const token = process.env["TELEGRAM_BOT_TOKEN"] || (await telegramSetting("telegram_bot_token"));
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN missing");
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = (await res.json().catch(() => ({}))) as any;
  if (!j.ok && !(method === "deleteMessage" && String(j.description ?? "").includes("message to delete not found"))) {
    console.error("telegram", method, j);
  }
  return j;
}

async function sendTelegramVoice(chatId: number, audioBytes: Uint8Array) {
  const token = process.env["TELEGRAM_BOT_TOKEN"] || (await telegramSetting("telegram_bot_token"));
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN missing");
  const form = new FormData();
  form.set("chat_id", String(chatId));
  form.set("voice", new Blob([audioBytes], { type: "audio/mpeg" }), "panel-bazar-reply.mp3");
  const response = await fetch(`https://api.telegram.org/bot${token}/sendVoice`, { method: "POST", body: form });
  const result = await response.json().catch(() => ({})) as any;
  if (!response.ok || !result?.ok) throw new Error(result?.description ?? `Telegram sendVoice failed: ${response.status}`);
  return result;
}
export const tgApi = tg;

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const shortTicketId = (id: unknown) => "TKT-" + String(id ?? "").replace(/-/g, "").slice(-4).toUpperCase();
const tk = (n: number) => `৳${Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const USD_BDT_RATE = Math.max(1, Number(process.env["TELEGRAM_USD_BDT_RATE"] || 122));
const dualMoney = (n: number) => `${tk(Number(n ?? 0))} BDT · ${(Number(n ?? 0) / USD_BDT_RATE).toFixed(2)} USD`;
const roundTelegramMoney = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
async function telegramPricingSettings(db: any): Promise<Record<string, string>> {
  const { data } = await db.from("site_settings").select("key,value")
    .in("key", ["global_discount_enabled", "global_discount_percent", "global_discount_until"]);
  const values: Record<string, string> = {};
  for (const row of data ?? []) values[String(row.key)] = String(row.value ?? "");
  return values;
}
function telegramEffectivePackagePrice(user: any, pkg: any, settings: Record<string, string>) {
  let price = Number(pkg.price ?? 0);
  if (user?.is_pro_reseller && Number(pkg.pro_reseller_price ?? 0) > 0) price = Number(pkg.pro_reseller_price);
  else if (user?.is_reseller && !user?.is_pro_reseller) {
    const discount = Math.min(50, Math.max(0, Number(user.reseller_discount_percent ?? 10)));
    price = roundTelegramMoney(price * (100 - discount) / 100);
  }
  const until = new Date(settings.global_discount_until ?? "").getTime();
  const campaign = settings.global_discount_enabled === "true"
    && Number(settings.global_discount_percent) >= 1
    && Number(settings.global_discount_percent) <= 90
    && Number.isFinite(until) && until > Date.now();
  if (campaign) price = roundTelegramMoney(price * (100 - Number(settings.global_discount_percent)) / 100);
  return roundTelegramMoney(price);
}
function safeTelegramUrl(value: unknown) {
  const url = String(value ?? "").trim();
  if (!url) return "";
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}
async function telegramCouponQuote(db: any, user: any, pkg: any, code: string) {
  const normalized = code.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,40}$/.test(normalized)) throw new Error("COUPON_INVALID");
  const { data: coupon, error } = await db.from("discount_coupons")
    .select("code,discount_type,discount_value,min_order,max_uses,used_count,is_active,expires_at,product_ids")
    .eq("code", normalized).maybeSingle();
  if (error) throw error;
  if (!coupon || !coupon.is_active) throw new Error("COUPON_INVALID");
  if (coupon.expires_at && new Date(coupon.expires_at).getTime() <= Date.now()) throw new Error("COUPON_EXPIRED");
  if (coupon.max_uses !== null && coupon.max_uses !== undefined && Number(coupon.used_count) >= Number(coupon.max_uses)) throw new Error("COUPON_LIMIT_REACHED");
  if (Array.isArray(coupon.product_ids) && !coupon.product_ids.map(String).includes(String(pkg.product_id))) throw new Error("COUPON_PRODUCT_NOT_ELIGIBLE");
  const settings = await telegramPricingSettings(db);
  const subtotal = telegramEffectivePackagePrice(user, pkg, settings);
  if (subtotal <= 0) throw new Error("PRO_PRICE_UNAVAILABLE");
  if (subtotal < Number(coupon.min_order ?? 0)) throw new Error("COUPON_MIN_ORDER:" + Number(coupon.min_order ?? 0));
  const discount = coupon.discount_type === "percent"
    ? roundTelegramMoney(subtotal * Number(coupon.discount_value) / 100)
    : Math.min(subtotal, Number(coupon.discount_value));
  return { code: coupon.code, subtotal, discount: roundTelegramMoney(discount), total: Math.max(0, roundTelegramMoney(subtotal - discount)) };
}
function telegramCouponErrorText(code: string) {
  if (code.includes("COUPON_EXPIRED")) return "এই coupon-এর মেয়াদ শেষ।";
  if (code.includes("COUPON_LIMIT_REACHED")) return "এই coupon ব্যবহারের সীমা শেষ।";
  if (code.includes("COUPON_PRODUCT_NOT_ELIGIBLE")) return "এই coupon এই প্রোডাক্টে ব্যবহার করা যাবে না।";
  if (code.includes("COUPON_MIN_ORDER")) return "এই coupon ব্যবহার করতে ন্যূনতম অর্ডার পূরণ হয়নি।";
  if (code.includes("PRO_PRICE_UNAVAILABLE")) return "এই package-এর Pro Reseller price সেট করা নেই।";
  return "Coupon code সঠিক নয় বা আর ব্যবহারযোগ্য নয়।";
}
const premiumButton = (button: Record<string, unknown>, style: "primary" | "success" | "danger" = "primary") => ({ ...button, style });

const MENU = {
  inline_keyboard: [
    [premiumButton({ text: "🛍️ Shop Now", callback_data: "menu:products" }, "primary")],
    [premiumButton({ text: "🧾 My Order", callback_data: "menu:orders" }, "primary"), premiumButton({ text: "👑 Profile", callback_data: "menu:profile" }, "primary")],
    [premiumButton({ text: "💳 Add Balance", callback_data: "menu:fund" }, "primary"), premiumButton({ text: "🎟️ Redeem Code", callback_data: "menu:redeem" }, "primary")],
    [premiumButton({ text: "🤝 Referral", callback_data: "menu:referral" }, "primary")],
    [premiumButton({ text: "🏪 Pro Reseller Dashboard", callback_data: "menu:reseller" }, "success")],
    [premiumButton({ text: "📱 Reset Devices", callback_data: "resetdevices:open" }, "primary")],
    [premiumButton({ text: "🤖 Talk to AI • Voice & Text 24/7", callback_data: "menu:talkai" }, "success")],
    [premiumButton({ text: "💬 Support", callback_data: "menu:support" }, "primary")],
    [premiumButton({ text: "🔗 Linked Website Account", callback_data: "menu:link_account" }, "primary")],
  ],
};
const SHARE_NUMBER = {
  keyboard: [[{ text: "📱 SHARE MY NUMBER", request_contact: true }]],
  resize_keyboard: true,
};
const GUEST_AUTH = {
  inline_keyboard: [[{ text: "🔐 LOGIN", callback_data: "guest:login" }, { text: "🆕 CREATE ACCOUNT", callback_data: "guest:register" }]],
};

// Short-lived process cache prevents a database round-trip for every Telegram update.
// Admin changes update this cache immediately; cold starts always read the persisted setting.
let telegramMaintenanceCache: { value: boolean; expiresAt: number } | null = null;
const TELEGRAM_MAINTENANCE_CACHE_TTL_MS = 30_000;
async function getTelegramMaintenanceMode(): Promise<boolean> {
  if (telegramMaintenanceCache && telegramMaintenanceCache.expiresAt > Date.now()) {
    return telegramMaintenanceCache.value;
  }
  const db = await admin();
  const { data, error } = await db.from("site_settings").select("value").eq("key", "telegram_maintenance_mode").maybeSingle();
  if (error) {
    console.error("Telegram maintenance setting read failed", error);
    return false;
  }
  const value = String(data?.value ?? "false").toLowerCase() === "true";
  telegramMaintenanceCache = { value, expiresAt: Date.now() + TELEGRAM_MAINTENANCE_CACHE_TTL_MS };
  return value;
}
async function setTelegramMaintenanceMode(enabled: boolean) {
  const db = await admin();
  const { error } = await db.from("site_settings").upsert(
    { key: "telegram_maintenance_mode", value: enabled ? "true" : "false" },
    { onConflict: "key" },
  );
  if (error) throw new Error(error.message);
  telegramMaintenanceCache = { value: enabled, expiresAt: Date.now() + TELEGRAM_MAINTENANCE_CACHE_TTL_MS };
}
let purchaseOffCache: { value: boolean; expiresAt: number } | null = null;
async function getPurchaseOffMode(): Promise<boolean> {
  if (purchaseOffCache && purchaseOffCache.expiresAt > Date.now()) return purchaseOffCache.value;
  const db = await admin();
  const { data, error } = await db.from("site_settings").select("value").eq("key", "purchase_off").maybeSingle();
  if (error) {
    console.error("Purchase Off setting read failed", error);
    return false;
  }
  const value = String(data?.value ?? "false").toLowerCase() === "true";
  purchaseOffCache = { value, expiresAt: Date.now() + 10_000 };
  return value;
}
function telegramMaintenanceNotice() {
  return "🛠️ <b>PANEL BAZAR BD — Telegram Update চলছে</b>\n\nআমাদের Telegram Bot-এ বর্তমানে maintenance/update চলছে। অনুগ্রহ করে কিছুক্ষণ অপেক্ষা করুন। সার্ভিস চালু হলে আবার ব্যবহার করতে পারবেন।\n\nআপনার account ও balance নিরাপদ আছে।";
}

async function admin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

async function flushTelegramNotificationOutbox(chatId: number) {
  try {
    const db = await admin();
    const { data: pending, error } = await db.from("telegram_notification_outbox")
      .select("id,message_text").eq("telegram_chat_id", chatId)
      .is("delivered_at", null).order("created_at", { ascending: true }).limit(10);
    if (error) throw error;
    for (const item of pending ?? []) {
      const result = await tg("sendMessage", {
        chat_id: chatId, text: item.message_text, parse_mode: "HTML",
      });
      if (result?.ok) {
        await db.from("telegram_notification_outbox")
          .update({ delivered_at: new Date().toISOString(), last_error: null }).eq("id", item.id);
      } else {
        await db.from("telegram_notification_outbox")
          .update({ last_error: String(result?.description ?? "Telegram send failed").slice(0, 500) }).eq("id", item.id);
      }
    }
  } catch (error) {
    console.error("Telegram notification outbox delivery failed", error);
  }
}

async function sendTelegramManualDepositDecision(db: any, paymentId: string, decision: "OK" | "REJECTED") {
  const { data: payment, error: paymentError } = await db.from("payments")
    .select("id,user_id,amount,method,trx_id,status")
    .eq("id", paymentId)
    .maybeSingle();
  if (paymentError) throw paymentError;
  if (!payment) throw new Error("Reviewed deposit not found");
  const { data: account, error: accountError } = await db.from("telegram_accounts")
    .select("telegram_chat_id,telegram_username")
    .eq("user_id", payment.user_id)
    .maybeSingle();
  if (accountError) throw accountError;
  const targetChatId = account?.telegram_chat_id;
  if (!targetChatId) return { sent: false, reason: "NO_TELEGRAM_ACCOUNT" };
  const approved = decision === "OK";
  const methodLabel = payment.method === "bkash" ? "bKash" : payment.method === "nagad" ? "Nagad" : String(payment.method);
  const message = approved
    ? `✅ <b>Deposit Approved!</b>\n\nআপনার ${esc(methodLabel)} Deposit সফলভাবে Approve হয়েছে।\nAmount: <b>${tk(Number(payment.amount))}</b>\nTRX ID: <code>${esc(payment.trx_id)}</code>\n\nটাকা আপনার Wallet-এ যোগ হয়েছে। ধন্যবাদ — PANEL BAZAR BD`
    : `❌ <b>Deposit Rejected</b>\n\nআপনার ${esc(methodLabel)} Deposit Request Reject করা হয়েছে।\nAmount: <b>${tk(Number(payment.amount))}</b>\nTRX ID: <code>${esc(payment.trx_id)}</code>\n\nপ্রয়োজনে সঠিক তথ্য দিয়ে আবার চেষ্টা করুন অথবা Support-এ যোগাযোগ করুন। — PANEL BAZAR BD`;
  const result = await tg("sendMessage", { chat_id: targetChatId, text: message, parse_mode: "HTML" });
  if (!result?.ok) throw new Error("Telegram customer deposit notification failed");
  return { sent: true };
}

async function sendManualDepositDecisionEmail(db: any, paymentId: string) {
  const { data: payment, error: paymentError } = await db
    .from("payments")
    .select("id,user_id,amount,method,trx_id,status")
    .eq("id", paymentId)
    .in("method", ["bkash", "nagad"])
    .maybeSingle();
  if (paymentError) throw paymentError;
  if (!payment || !["completed", "rejected"].includes(String(payment.status))) {
    throw new Error("Deposit decision is not finalized");
  }
  const { data: profile, error: profileError } = await db
    .from("profiles")
    .select("name,email")
    .eq("id", payment.user_id)
    .maybeSingle();
  if (profileError) throw profileError;
  const to = String(profile?.email ?? "").trim().toLowerCase();
  if (!to || !to.includes("@")) return { sent: false, reason: "NO_EMAIL" };

  const apiKey = process.env["RESEND_API_KEY"] || process.env["RESEND_API_TOKEN"];
  if (!apiKey) throw new Error("RESEND_API_KEY is not configured on the website server");
  const approved = payment.status === "completed";
  const amount = Number(payment.amount).toLocaleString("en-BD", { maximumFractionDigits: 2 });
  const method = payment.method === "bkash" ? "bKash" : "Nagad";
  const name = String(profile?.name || "Customer");
  const escapeHtml = (value: string) => value
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const subject = approved ? "Deposit Confirmed — PANEL BAZAR BD" : "Deposit Rejected — PANEL BAZAR BD";
  const text = approved
    ? `Hello ${name}, your manual deposit of ৳${amount} via ${method} has been approved and your wallet balance has been credited. Transaction ID: ${payment.trx_id}. Thank you, PANEL BAZAR BD.`
    : `Hello ${name}, your manual deposit of ৳${amount} via ${method} was rejected. Transaction ID: ${payment.trx_id}. If you believe this is a mistake, please contact support. PANEL BAZAR BD.`;
  const statusColor = approved ? "#047857" : "#b91c1c";
  const statusLabel = approved ? "Deposit Confirmed" : "Deposit Rejected";
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f3f4f6;padding:28px 12px;font-family:Arial,sans-serif;color:#111827"><main style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px;padding:28px 24px"><div style="text-align:center;margin-bottom:20px"><img src="https://cdn.phototourl.com/member/2026-10-18-95f8a910-7c5e-4ec3-a35c-a352f0d7532c.png" width="76" height="76" alt="PANEL BAZAR BD" style="display:inline-block;width:76px;height:76px;object-fit:contain;border-radius:12px"></div><h1 style="font-size:24px;margin:22px 0 12px;color:${statusColor}">${statusLabel}</h1><p>Hello ${escapeHtml(name)},</p><p>${approved ? "Your manual deposit has been approved successfully. The amount has been added to your wallet balance." : "Your manual deposit could not be approved and has been rejected. If you believe this is a mistake, please contact support."}</p><div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:12px;padding:16px;margin:20px 0"><p style="margin:0 0 8px">Amount: <strong>৳${amount}</strong></p><p style="margin:0 0 8px">Method: <strong>${method}</strong></p><p style="margin:0">Transaction ID: <strong>${escapeHtml(String(payment.trx_id))}</strong></p></div><p>Thank you for using PANEL BAZAR BD.</p><p style="margin-top:26px;color:#6b7280;font-size:13px">PANEL BAZAR BD Team</p></main></body></html>`;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `manual-deposit-decision:${payment.id}:${payment.status}`,
    },
    body: JSON.stringify({
      from: "PANEL BAZAR BD <verification@panelbazarbd.shop>",
      to: [to],
      subject,
      text,
      html,
    }),
  });
  const result = await response.json().catch(() => ({})) as { id?: string; message?: string; name?: string };
  if (!response.ok) throw new Error(result.message || result.name || "Deposit notification email could not be sent");
  return { sent: true, id: result.id ?? null };
}

type ResetDeviceProvider = { id: number; name: string };

const RESET_DEVICE_PROVIDER_FALLBACK: ResetDeviceProvider[] = [
  { id: 1, name: "ELITE HAXX FF ROOT" },
  { id: 2, name: "HAXX-CKER PRO FF ANDROID" },
  { id: 3, name: "REZZX MODS ALL DEVICE FF" },
  { id: 4, name: "SILENT CHEAT FF ROOT" },
  { id: 5, name: "HEX BLADE FF ROOT" },
  { id: 6, name: "FLUORITE IPA DUPLICATE FF IOS" },
  { id: 7, name: "MIGUL KING IPHONE IOS FF" },
  { id: 8, name: "FLASH IOS IPHONE FF" },
  { id: 9, name: "DRIPCLIENT KEY RESET" },
  { id: 10, name: "FLUORITE NEW IPA FF IOS" },
  { id: 11, name: "VINTAGE IPA IOS IPHONE FF" },
  { id: 12, name: "ZYTRON FF ROOT ANDROID" },
  { id: 13, name: "ANGRY MOD FF ROOT" },
  { id: 14, name: "XYZ CHEATS GLOBAL IPA FF" },
  { id: 15, name: "XYZ CHEATS PROXY IPA FF" },
];
async function supplierResetDevices(action: "reset_providers" | "check_key" | "reset_key", providerId?: number, key?: string) {
  const apiKey = process.env["RESELLER_API_KEY"];
  if (!apiKey) throw new Error("RESELLER_API_KEY is not configured");
  const body = new URLSearchParams({ api_key: apiKey, action });
  if (providerId) body.set("provider_id", String(providerId));
  if (key) body.set("key", key);
  const response = await fetch("https://adminpanels.to/api/reseller_v1.php", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "x-master-key": apiKey },
    body,
    signal: AbortSignal.timeout(45000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error("Supplier API request failed");
  return result as Record<string, any>;
}
async function getTelegramResetAccess(chatId: number, ownerChatId?: number | null) {
  if (ownerChatId && String(chatId) === String(ownerChatId)) return { access_type: "owner", daily_limit: 99, used: 0, remaining: 99 };
  const db = await admin();
  const { data: link, error } = await db.from("telegram_links").select("user_id").eq("telegram_chat_id", chatId).maybeSingle();
  if (error) throw new Error("Could not find linked website account");
  if (!link?.user_id) return { access_type: "none", daily_limit: 0, used: 0, remaining: 0 };
  return getResetDeviceAccessForUser(String(link.user_id));
}
async function hasResetDevicesPremium(chatId: number, ownerChatId?: number | null) {
  const access = await getTelegramResetAccess(chatId, ownerChatId);
  return access.access_type !== "none";
}

async function getResetDeviceProviders(): Promise<ResetDeviceProvider[]> {
  const response = await supplierResetDevices("reset_providers");
  const root = response as Record<string, any>;
  const candidates = [root.providers, root.data, root.result, root.items];
  let list: any[] = [];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) { list = candidate; break; }
    if (candidate && typeof candidate === "object") {
      const nested = candidate as Record<string, any>;
      const found = [nested.providers, nested.items, nested.data, nested.result].find(Array.isArray);
      if (Array.isArray(found)) { list = found; break; }
      const entries = Object.entries(nested).filter(([id, name]) => /^\d+$/.test(id) && typeof name === "string");
      if (entries.length) { list = entries.map(([id, name]) => ({ id, name })); break; }
    }
  }
  // Keep Telegram's provider menu aligned with the website's 15 known provider IDs.
  // Supplier values take precedence when the API returns an updated name for an ID.
  const unique = new Map<number, ResetDeviceProvider>(RESET_DEVICE_PROVIDER_FALLBACK.map((provider) => [provider.id, provider]));
  for (const item of list) {
    const id = Number(item.provider_id ?? item.id ?? item.product_id);
    const name = String(item.name ?? item.hack ?? item.hack_name ?? item.provider_name ?? item.product_name ?? item.provider ?? "").trim();
    if (Number.isInteger(id) && id > 0 && name) unique.set(id, { id, name });
  }
  return [...unique.values()].sort((a, b) => a.id - b.id);
}

async function setState(chatId: number, state: string, data: Record<string, unknown> = {}, knownCurrent?: { state: string; data: any }) {
  const db = await admin();
  const current = knownCurrent ?? await getState(chatId);
  await db.from("telegram_sessions").upsert({
    chat_id: chatId,
    state,
    data: { ...(current.data ?? {}), ...data },
    updated_at: new Date().toISOString(),
  });
}

async function preserveOrderMessage(chatId: number, messageId?: number) {
  if (typeof messageId !== "number") return;
  const db = await admin();
  const current = await getState(chatId);
  const ids = Array.isArray(current.data?.persistent_order_message_ids) ? current.data.persistent_order_message_ids : [];
  await db.from("telegram_sessions").upsert({
    chat_id: chatId,
    state: current.state ?? "",
    data: { ...(current.data ?? {}), persistent_order_message_ids: [...new Set([...ids, messageId])].slice(-100) },
    updated_at: new Date().toISOString(),
  });
}
async function getState(chatId: number) {
  const db = await admin();
  const { data } = await db.from("telegram_sessions").select("*").eq("chat_id", chatId).maybeSingle();
  return (data ?? { state: "", data: {} }) as { state: string; data: any };
}
// Warm-process cache: cache identity only (never balance/profile data), so most button
// callbacks need one fresh profile query instead of two identity lookups plus profile.
const telegramIdentityCache = new Map<number, { userId: string; linked: boolean; expiresAt: number; profile?: any; profileExpiresAt?: number }>();
const TELEGRAM_IDENTITY_TTL_MS = 120_000;
const TELEGRAM_PROFILE_TTL_MS = 30_000;
function setTelegramIdentity(tgUserId: number, userId: string, linked: boolean, profile?: any) {
  telegramIdentityCache.set(tgUserId, {
    userId, linked, expiresAt: Date.now() + TELEGRAM_IDENTITY_TTL_MS,
    ...(profile ? { profile, profileExpiresAt: Date.now() + TELEGRAM_PROFILE_TTL_MS } : {}),
  });
}
function invalidateTelegramIdentity(tgUserId: number) {
  telegramIdentityCache.delete(tgUserId);
}

async function linkedUser(tgUserId: number) {
  const db = await admin();
  const cached = telegramIdentityCache.get(tgUserId);
  if (cached && cached.expiresAt > Date.now()) {
    if (cached.profile && (cached.profileExpiresAt ?? 0) > Date.now()) return cached.profile;
    const { data: profile } = await db.from("profiles").select("*").eq("id", cached.userId).maybeSingle();
    if (profile) {
      setTelegramIdentity(tgUserId, cached.userId, cached.linked, profile);
      return profile as any;
    }
    invalidateTelegramIdentity(tgUserId);
  } else if (cached) {
    invalidateTelegramIdentity(tgUserId);
  }
  const [{ data: link }, { data: account }] = await Promise.all([
    db.from("telegram_links").select("user_id").eq("telegram_user_id", tgUserId).maybeSingle(),
    db.from("telegram_accounts").select("user_id").eq("telegram_user_id", tgUserId).maybeSingle(),
  ]);
  const userId = link?.user_id ?? account?.user_id;
  if (!userId) return null;
  const { data: profile } = await db.from("profiles").select("*").eq("id", userId).maybeSingle();
  if (profile) setTelegramIdentity(tgUserId, String(userId), Boolean(link?.user_id), profile);
  return profile as any;
}

async function ensureTelegramAccount(tgUserId: number, chatId: number, telegramUsername?: string, firstName?: string, knownMissing = false) {
  const existing = knownMissing ? null : await linkedUser(tgUserId);
  if (existing) {
    const db = await admin();
    const { data: link } = await db.from("telegram_links").select("id").eq("telegram_user_id", tgUserId).maybeSingle();
    await db.from("telegram_accounts").upsert({
      telegram_user_id: tgUserId, telegram_chat_id: chatId, user_id: existing.id,
      telegram_username: telegramUsername ?? null, is_guest: !link,
      updated_at: new Date().toISOString(),
    }, { onConflict: "telegram_user_id" });
    return existing;
  }
  const db = await admin();
  const userId = crypto.randomUUID();
  const { error: profileError } = await db.from("profiles").insert({
    id: userId, name: String(firstName ?? "Telegram Customer").slice(0, 100),
    username: `tg_${tgUserId}`, email: null, phone: null, balance: 0, is_active: true,
  });
  if (profileError) {
    const retry = await linkedUser(tgUserId);
    if (retry) return retry;
    console.error("Telegram guest profile create failed", profileError);
    throw new Error("Could not create Telegram account");
  }
  const { error: accountError } = await db.from("telegram_accounts").insert({
    telegram_user_id: tgUserId, telegram_chat_id: chatId, user_id: userId,
    telegram_username: telegramUsername ?? null, is_guest: true,
  });
  if (accountError) {
    console.error("Telegram account create failed", accountError);
    throw new Error("Could not create Telegram account");
  }
  setTelegramIdentity(tgUserId, userId, false);
  const { data: profile } = await db.from("profiles").select("*").eq("id", userId).maybeSingle();
  return profile as any;
}
const screen = async (chat_id: number, message_id: number | undefined, text: string, reply_markup?: unknown) => {
  if (typeof message_id === "number") {
    const result = await tg("editMessageText", { chat_id, message_id, text, parse_mode: "HTML", disable_web_page_preview: true, ...(reply_markup ? { reply_markup } : {}) });
    if (result?.ok || String(result?.description ?? "").includes("message is not modified")) return result;
  }
  return send(chat_id, text, reply_markup);
};

async function trackRecentBotMessage(chatId: number, messageId: number) {
  try {
    const db = await admin();
    const current = await getState(chatId);
    const data = current.data ?? {};
    const persistent = Array.isArray(data.persistent_order_message_ids)
      ? data.persistent_order_message_ids.filter((id: unknown): id is number => typeof id === "number")
      : [];
    if (persistent.includes(messageId)) return;
    const recent = Array.isArray(data.recent_bot_message_ids)
      ? data.recent_bot_message_ids.filter((id: unknown): id is number => typeof id === "number")
      : [];
    await db.from("telegram_sessions").upsert({
      chat_id: chatId,
      state: current.state ?? "",
      data: { ...data, recent_bot_message_ids: [...new Set([...recent, messageId])].slice(-100) },
      updated_at: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Telegram message cleanup tracking failed", error);
  }
}

const send = async (chat_id: number, text: string, reply_markup?: unknown, trackForCleanup = true) => {
  if (!String(text ?? "").trim()) {
    console.error("Telegram send skipped: empty text", { chat_id });
    return { ok: false, description: "Empty message text" };
  }
  const result = await tg("sendMessage", { chat_id, text, parse_mode: "HTML", disable_web_page_preview: true, ...(reply_markup ? { reply_markup } : {}) });
  const messageId = result?.result?.message_id;
  // Do not make the customer wait for non-critical cleanup bookkeeping.
  if (trackForCleanup && result?.ok && typeof messageId === "number") void trackRecentBotMessage(chat_id, messageId);
  return result;
};

async function mainMenuForTelegramUser(tgUserId?: number) {
  if (!tgUserId) return MENU;
  const cached = telegramIdentityCache.get(tgUserId);
  let linked = cached && cached.expiresAt > Date.now() ? cached.linked : undefined;
  if (linked === undefined) {
    const db = await admin();
    const { data: link } = await db.from("telegram_links").select("telegram_user_id").eq("telegram_user_id", tgUserId).maybeSingle();
    linked = Boolean(link);
    if (cached && cached.expiresAt > Date.now()) cached.linked = linked;
  }
  const rows = MENU.inline_keyboard.filter((row) => !row.some((button) => button.callback_data === "menu:link_account"));
  rows.push([linked
    ? { text: "🔓 Unlink Website Account", callback_data: "menu:logout" }
    : { text: "🔗 Linked Website Account", callback_data: "menu:link_account" }]);
  return { inline_keyboard: rows };
}

async function welcome(chatId: number, user: any, messageId?: number, tgUserId?: number) {
  const mainMenu = await mainMenuForTelegramUser(tgUserId);
  const greeting = user?.is_reseller
    ? "Reseller VIP! (Reseller)"
    : esc(user?.name || user?.username || "Customer");
  const welcomeText = `🏪 ━━ <b>PanelBazarBD</b> ━━ 🏪

👋 Welcome, <b>${greeting}</b>

⭐ ━ <b>RESELLER HIGHLIGHTS</b> ━ ⭐

│ 🔑 Wholesale Game Keys &amp; VIP Stock
│ ⚡ Priority Auto-Delivery 24/7
│ 🔒 100% Secure Instant Settlement
│ 💸 Exclusive Reseller Pricing Active
│ 🎁 Tiered Referral &amp; Bulk Rebates
│ 📞 Dedicated VIP Partner Support

━━━━━━━━━━━━━━━━━━━━━

🚀 Tap Shop Now to Start!`;
  if (typeof messageId === "number") await screen(chatId, messageId, welcomeText, mainMenu);
  else await send(chatId, welcomeText, mainMenu);
}

async function handleUpdateInternal(u: any) {
  const notificationChatId = Number(u.callback_query?.message?.chat?.id ?? u.message?.chat?.id ?? 0);
  if (notificationChatId > 0) await flushTelegramNotificationOutbox(notificationChatId);
  if (u.callback_query) return handleCallback(u.callback_query);
  const m = u.message;
  if (!m?.chat?.id || !m.from?.id) return;
  const chatId = m.chat.id as number;
  const text: string = (m.text ?? "").trim();
  const [user, st, configuredOwnerChat, maintenanceOn] = await Promise.all([
    linkedUser(m.from.id),
    getState(chatId),
    telegramOwnerChatId(),
    getTelegramMaintenanceMode(),
  ]);

  const ownerChatForAdmin = configuredOwnerChat;
  if (text === "/jan") {
    if (String(chatId) !== String(ownerChatForAdmin) || !ownerChatForAdmin) return send(chatId, "এই কমান্ডটি শুধু Bot Admin ব্যবহার করতে পারবেন।");
    const maintenanceOn = await getTelegramMaintenanceMode();
    return send(chatId, "👑 <b>Panel Bazar Admin</b>\n\nTelegram Maintenance Mode: <b>" + (maintenanceOn ? "ON 🛠️" : "OFF ✅") + "</b>\n\nMaintenance চালু থাকলে সাধারণ ব্যবহারকারীরা bot-এর shop, order, balance ও account options ব্যবহার করতে পারবেন না।", {
      inline_keyboard: [
        [{ text: maintenanceOn ? "🟢 Turn Maintenance OFF" : "🛠️ Turn Maintenance ON", callback_data: maintenanceOn ? "adminmaintenance:off" : "adminmaintenance:on" }],
        [{ text: "🎟️ Create Redeem Code", callback_data: "adminredeem:create" }],
        [{ text: "🏷️ Create Discount Coupon", callback_data: "admincoupon:create" }],
        [{ text: "👑 Reset Access User", callback_data: "resetaccess:menu" }],
        [{ text: "📱 Reset Devices", callback_data: "resetdevices:open" }],
        [{ text: "🔑 Generate Reset License Key", callback_data: "adminresetlicense:menu" }],
      ],
    });
  }
  if (String(chatId) !== String(ownerChatForAdmin) && maintenanceOn) {
    return send(chatId, telegramMaintenanceNotice());
  }


  if (text === "Restart 🔁") {
    const oldIds = Array.isArray(st.data?.recent_bot_message_ids) ? st.data.recent_bot_message_ids : [];
    const persistentIds = new Set<number>(Array.isArray(st.data?.persistent_order_message_ids) ? st.data.persistent_order_message_ids : []);
    // Cleanup is cosmetic: never make Restart wait for multiple Telegram delete calls.
    void Promise.all([
      ...oldIds.filter((message_id: number) => !persistentIds.has(message_id)).map((message_id: number) => tg("deleteMessage", { chat_id: chatId, message_id }).catch(() => undefined)),
      tg("deleteMessage", { chat_id: chatId, message_id: m.message_id }).catch(() => undefined),
      ...(Number.isInteger(Number(st.data?.last_start_message_id)) && Number(st.data?.last_start_message_id) > 0
        ? [tg("deleteMessage", { chat_id: chatId, message_id: Number(st.data.last_start_message_id) }).catch(() => undefined)]
        : []),
    ]).catch(() => undefined);
    await setState(chatId, "", { recent_bot_message_ids: [...persistentIds], persistent_order_message_ids: [...persistentIds], last_start_message_id: null }, st);
    const account = user ?? await ensureTelegramAccount(m.from.id, chatId, m.from.username, m.from.first_name);
    return welcome(chatId, account, undefined, m.from.id);
  }
  if (text.startsWith("/start")) {
    const oldIds = Array.isArray(st.data?.recent_bot_message_ids) ? st.data.recent_bot_message_ids : [];
    const persistentIds = new Set<number>(Array.isArray(st.data?.persistent_order_message_ids) ? st.data.persistent_order_message_ids : []);
    // Remove the previous /start command too, along with the previous ordinary bot replies.
    const previousStartMessageId = Number(st.data?.last_start_message_id);
    if (Number.isInteger(previousStartMessageId) && previousStartMessageId > 0 && previousStartMessageId !== m.message_id) {
      void tg("deleteMessage", { chat_id: chatId, message_id: previousStartMessageId }).catch(() => undefined);
    }
    // Old-message cleanup runs in the background so /start can show the menu immediately.
    void Promise.all(oldIds
      .filter((message_id: number) => !persistentIds.has(message_id))
      .map((message_id: number) => tg("deleteMessage", { chat_id: chatId, message_id }).catch(() => undefined)))
      .catch(() => undefined);
    const payload = text.split(/\s+/)[1] ?? "";
    const rawReferrerCode = payload.startsWith("ref_") ? payload.slice(4) : "";
    let validReferrerId: number | null = null;
    if (/^\d{8}$/.test(rawReferrerCode)) {
      const referralDb = await admin();
      const { data: codeRow } = await referralDb.from("telegram_referral_codes")
        .select("telegram_user_id").eq("referral_code", rawReferrerCode).maybeSingle();
      const candidate = Number(codeRow?.telegram_user_id ?? 0);
      if (candidate > 0 && candidate !== m.from.id) validReferrerId = candidate;
    } else if (/^\d+$/.test(rawReferrerCode)) {
      // Keep previously shared full Telegram-ID links working.
      const candidate = Number(rawReferrerCode);
      if (candidate > 0 && candidate !== m.from.id) validReferrerId = candidate;
    }
    // Telegram referrals are intentionally independent of the website referral system.
    const nextData = {
      recent_bot_message_ids: [...persistentIds],
      persistent_order_message_ids: [...persistentIds],
      pending_referrer_id: null,
      pending_telegram_referrer_id: validReferrerId,
      phone_shared: Boolean(st.data?.phone_shared),
      last_start_message_id: m.message_id,
    };
    await setState(chatId, "", nextData, st);
    void tg("deleteMessage", { chat_id: chatId, message_id: m.message_id }).catch(() => undefined);
    const account = user ?? await ensureTelegramAccount(m.from.id, chatId, m.from.username, m.from.first_name);
    if (validReferrerId && !st.data?.phone_shared) {
      return send(chatId,
        "🎁 <b>বন্ধুর Referral Link দিয়ে এসেছেন!</b>\n\nReferral নিশ্চিত করতে নিচের <b>📱 SHARE MY NUMBER</b> বাটনে নিজের Telegram নম্বর শেয়ার করুন। সফল হলে আপনার বন্ধুর balance-এ ৳২.৫০ যোগ হবে।",
        SHARE_NUMBER);
    }
    return welcome(chatId, account, undefined, m.from.id);
  }
  // Global escape commands must run before any active conversation state (e.g. deposit TRX input).
  if (text === "/cancel") {
    await setState(chatId, "", {
      recent_bot_message_ids: Array.isArray(st.data?.persistent_order_message_ids) ? st.data.persistent_order_message_ids : [],
      persistent_order_message_ids: Array.isArray(st.data?.persistent_order_message_ids) ? st.data.persistent_order_message_ids : [],
    }, st);
    return send(chatId, "চলমান প্রক্রিয়াটি বাতিল করা হয়েছে। Main Menu থেকে নতুন করে শুরু করুন।", MENU);
  }


  if (st.state === "telegram_ai_chat" && (text || m.voice)) {
    let thinkingTimer: ReturnType<typeof setInterval> | undefined;
    let thinkingMessageId: number | undefined;
    const showThinking = () => tg("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => undefined);
    try {
      await showThinking();
      thinkingTimer = setInterval(() => { void showThinking(); }, 4000);
      const thinkingMessage = await send(chatId, "💭 <b>Thinking...</b>");
      thinkingMessageId = typeof thinkingMessage?.result?.message_id === "number" ? thinkingMessage.result.message_id : undefined;
      let prompt = text;
      if (m.voice) {
        const token = process.env["TELEGRAM_BOT_TOKEN"] || (await telegramSetting("telegram_bot_token"));
        const fileInfo = await tg("getFile", { file_id: m.voice.file_id });
        const filePath = fileInfo?.result?.file_path;
        if (!filePath) throw new Error("VOICE_FILE_UNAVAILABLE");
        const audioResponse = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`);
        if (!audioResponse.ok) throw new Error("VOICE_DOWNLOAD_FAILED");
        const audioBlob = await audioResponse.blob();
        // Telegram voice notes are normally OGG/Opus; some runtimes expose the
        // downloaded blob as application/octet-stream, which Gemini rejects.
        const telegramMime = String(m.voice?.mime_type ?? "").toLowerCase();
        const blobMime = String(audioBlob.type ?? "").toLowerCase();
        const fileExtension = String(filePath).split(".").pop()?.toLowerCase() ?? "";
        const extensionMime: Record<string, string> = {
          ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg",
          mp3: "audio/mpeg", m4a: "audio/mp4", mp4: "audio/mp4",
          wav: "audio/wav", webm: "audio/webm", amr: "audio/amr",
        };
        const audioMimeType = telegramMime.startsWith("audio/") ? telegramMime
          : blobMime.startsWith("audio/") ? blobMime
          : extensionMime[fileExtension] ?? "audio/ogg";
        const geminiKey = process.env["GEMINI_API_KEY"];
        if (!geminiKey) throw new Error("GEMINI_API_KEY_MISSING_FOR_VOICE");
        const audioBytes = new Uint8Array(await audioBlob.arrayBuffer());
        let audioBinary = "";
        for (let offset = 0; offset < audioBytes.length; offset += 0x8000) {
          audioBinary += String.fromCharCode(...audioBytes.subarray(offset, Math.min(offset + 0x8000, audioBytes.length)));
        }
        const audioBase64 = btoa(audioBinary);
        const transcription = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=" + encodeURIComponent(geminiKey), {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [
              { text: "Transcribe this voice message exactly in the language actually spoken (Bangla, English, Hindi, or mixed speech). IMPORTANT: If the speaker speaks Bengali/Bangla, ALWAYS write the transcript in Bengali script (বাংলা অক্ষর), never romanized Banglish and never translate it into English. If the speaker speaks English, write it in English; if Hindi, write it in Devanagari. Preserve names, product names, numbers, and IDs as spoken. Return only the transcription, without explanation." },
              { inlineData: { mimeType: audioMimeType, data: audioBase64 } },
            ] }],
            generationConfig: { temperature: 0, maxOutputTokens: 1200 },
          }),
          signal: AbortSignal.timeout(60000),
        });
        const transcriptData = await transcription.json().catch(() => ({})) as any;
        const transcript = String(transcriptData?.candidates?.[0]?.content?.parts?.map((part: any) => part.text ?? "").join("") ?? "").trim();
        if (!transcription.ok || !transcript) {
          console.error("Telegram voice transcription failed:", transcriptData?.error?.message ?? transcription.status);
          throw new Error("VOICE_TRANSCRIPTION_FAILED");
        }
        prompt = transcript;
      }
      if (!prompt || prompt.length > 6000) return send(chatId, "একবারে সর্বোচ্চ ৬,০০০ অক্ষরের মেসেজ পাঠান।");
      const history = Array.isArray(st.data?.ai_history) ? st.data.ai_history.slice(-10) : [];
      const db = await admin();
      const [{ data: catalogProducts, error: catalogProductsError }, pricing] = await Promise.all([
        db.from("products").select("id,name,short_description,category_id").eq("is_active", true).order("sort_order").limit(150),
        telegramPricingSettings(db),
      ]);
      if (catalogProductsError) throw catalogProductsError;
      const productIds = (catalogProducts ?? []).map((p: any) => String(p.id));
      let catalogPackages: any[] = [];
      if (productIds.length) {
        const { data, error } = await db.from("product_packages").select("id,product_id,name,price,pro_reseller_price,is_active").in("product_id", productIds).eq("is_active", true).order("sort_order").limit(500);
        if (error) throw error;
        catalogPackages = data ?? [];
      }
      const packagesByProduct = new Map<string, any[]>();
      for (const pkg of catalogPackages) { const list = packagesByProduct.get(String(pkg.product_id)) ?? []; list.push(pkg); packagesByProduct.set(String(pkg.product_id), list); }
      const websiteCatalogContext = (catalogProducts ?? []).map((p: any) => {
        const packages = packagesByProduct.get(String(p.id)) ?? [];
        const packageText = packages.map((pkg: any) => { const price = telegramEffectivePackagePrice(user, pkg, pricing); return pkg.name + ": " + (price > 0 ? tk(price) : "Price not set"); }).join("; ");
        return p.name + (p.short_description ? " — " + p.short_description : "") + (packageText ? " | Packages: " + packageText : " | No active package currently listed");
      }).join("\n");
      const hasBanglaScript = /[\u0980-\u09FF]/.test(prompt);
      const banglishWords = /\b(ami|amra|amar|amake|amader|tumi|tomar|tomake|apni|apnar|kemon|kmn|acho|achho|accho|aso|achi|achen|ase|ache|achhe|ki|kivabe|kibhabe|keno|kothay|kokhon|koto|korbo|korben|koro|korte|korchi|hocche|hochhe|hoise|hoyese|hobe|hoy|nai|nei|dorkar|lagbe|chai|chao|dao|daw|den|diye|diba|diben|bol|bolo|bolen|bujhi|bujhlam|bujhte|parbo|parben|parbe|ekhon|ekhane|okhane|sob|shob|onek|valo|bhalo|kharap|taka|dam|kom|beshi|thik|hoyna|hoyni|kore|koren|korse|paisi|paichi|pabo|paben|jabe|jachhe|jacche|asbe|asche|ashbe|kintu|ar|abar|ekhono|na|naki|niben|nibo|kinbo|kinte|hoyechhe)\b/i.test(prompt);
      const isBangla = hasBanglaScript || banglishWords;
      const languageInstruction = isBangla
        ? "LANGUAGE RULE (IMPORTANT): The customer is speaking Bengali. This includes Banglish / romanized Bengali typed with English letters. ALWAYS reply in Bengali language using বাংলা script, never Banglish and never English sentences. Keep product names, brand names, technical terms, IDs, and button labels in their official original form when needed. Do not translate the customer's request into English."
        : "LANGUAGE RULE (IMPORTANT): The customer is speaking English. Reply ONLY in natural English. Do not switch to Bengali unless the customer starts speaking Bengali or Banglish.";
      const systemPrompt = "You are the expert Panel Bazar BD Telegram Support Assistant: a knowledgeable, patient product guide and first-line technical support agent. " + languageInstruction +
      "Keep replies concise (normally 3–7 short lines), practical, friendly, and step-by-step. Avoid long introductions. Ask only ONE focused follow-up question at a time when essential information is missing. First understand the issue, then give the safest next steps. Do not give generic replies when a specific Panel Bazar workflow is known. " +
      "PRODUCTS AND PURCHASES: Use only the live catalog below for product names, package names, and this Telegram user’s effective prices. Explain how to tap the product button, choose a duration/package, review the displayed price, and continue using the existing Buy Now/payment flow. Never claim an order is placed until the bot confirms it. Never invent stock, delivery time, keys, prices, or supplier status. If the product match is uncertain, ask which product they mean or direct them to Shop Now; do not select a possibly wrong product. " +
      "RESET DEVICES / DEVICE RESET: Explain the available Reset Devices menu and guide the user step by step: open Main Menu, tap Reset Devices, choose the listed provider/server, follow the prompts, enter only the required customer key in the bot, review the Check/Reset choice, and confirm only if the provider and key are correct. Exact buttons/options may differ by provider, so never invent provider-specific steps. Reset Devices Premium access is required where the bot says it is required. Do NOT promise free Premium Server access or say Premium can be bypassed. If the customer asks for a free server/free reset or has no Premium access, politely explain that Premium access is not free and ask them to contact Support to check whether any eligible free option or assistance is available. Never claim a reset succeeded unless the bot/provider confirms it. " +
      "DEPOSIT / PAYMENT / BALANCE: Guide users through Main Menu > Add Balance, selecting an available method, entering the amount, paying to the exact displayed account/number, then submitting the correct transaction ID when requested. Explain that manual bKash/Nagad requests can remain Pending until admin review; do not promise instant credit. If an earlier request is Pending, advise checking/waiting for that request rather than submitting duplicate requests. For missing balance, failed payment, wrong TRX, rejected or stuck deposit, ask for the minimum useful details (method, amount, approximate time, status); never ask for PIN, OTP, password, full card details, or payment account credentials. Direct unresolved/private payment cases to Support. Never say money was credited unless verified by system confirmation. " +
      "ORDERS / KEYS / ACCOUNT: For order status or missing keys, guide the user to My Order and ask them to check the latest order. If status is uncertain, tell them not to buy again until the order is checked; direct them to Support with order reference if unresolved. For login, linking, balance, referral, reseller, package, or account-specific issues, explain the relevant Main Menu path where known. Do not pretend to access private account records or change account settings unless a connected bot workflow explicitly confirms the action. " +
      "GENERAL TROUBLESHOOTING: Help with any Panel Bazar-related question, including app/site errors, product setup, delivery, payment, reset, and bot navigation. Give safe, ordered troubleshooting steps; ask one question at a time; distinguish confirmed facts from possibilities. Never request passwords, OTPs, API keys, or private credentials. Never instruct users to bypass payment, Premium restrictions, security checks, or provider rules. If the issue needs an admin action, provider-side check, refund, manual approval, or information you cannot verify, clearly say so and direct the user to the Support option / Support Ticket. Do not claim to have opened a ticket, contacted staff, approved a deposit, issued a refund, reset a device, or completed a purchase unless the system explicitly confirms it. " +
      "LIVE WEBSITE PRODUCT CATALOG (active products and packages; prices adjusted for this Telegram user):\n" + (websiteCatalogContext || "No active products were returned by the website database.");
      const historyMessages = history.map((item: any) => ({
        role: item?.role === "model" ? "assistant" : "user",
        content: Array.isArray(item?.parts) ? item.parts.map((part: any) => String(part?.text ?? "")).join("") : String(item?.content ?? ""),
      })).filter((item: any) => item.content);
      const messages = [...historyMessages, { role: "user", content: prompt }];
      let answer = "";
      const providers: Array<{ name: string; run: () => Promise<string> }> = [
        { name: "Gemini", run: async () => {
          const key = process.env["GEMINI_API_KEY"];
          if (!key) throw new Error("GEMINI_API_KEY_MISSING");
          const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=" + encodeURIComponent(key), {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents: messages.map((item: any) => ({ role: item.role === "assistant" ? "model" : "user", parts: [{ text: item.content }] })),
              generationConfig: { maxOutputTokens: 800, temperature: 0.4 },
            }),
            signal: AbortSignal.timeout(45000),
          });
          const data = await response.json().catch(() => ({})) as any;
          if (!response.ok) throw new Error(data?.error?.message ?? String(response.status));
          const value = String(data?.candidates?.[0]?.content?.parts?.map((part: any) => part.text ?? "").join("") ?? "").trim();
          if (!value) throw new Error("EMPTY_RESPONSE");
          return value;
        }},
        { name: "Groq", run: async () => {
          const key = process.env["GROQ_API_KEY"];
          if (!key) throw new Error("GROQ_API_KEY_MISSING");
          const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
            body: JSON.stringify({ model: "openai/gpt-oss-120b", messages: [{ role: "system", content: systemPrompt }, ...messages], max_tokens: 800 }),
            signal: AbortSignal.timeout(45000),
          });
          const data = await response.json().catch(() => ({})) as any;
          if (!response.ok) throw new Error(data?.error?.message ?? String(response.status));
          const value = String(data?.choices?.[0]?.message?.content ?? "").trim();
          if (!value) throw new Error("EMPTY_RESPONSE");
          return value;
        }},
        { name: "OpenRouter", run: async () => {
          const key = process.env["OPENROUTER_API_KEY"];
          if (!key) throw new Error("OPENROUTER_API_KEY_MISSING");
          const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "HTTP-Referer": "https://panelbazarbd.shop", "X-Title": "Panel Bazar BD" },
            body: JSON.stringify({ model: "openrouter/free", messages: [{ role: "system", content: systemPrompt }, ...messages], max_tokens: 1200 }),
            signal: AbortSignal.timeout(45000),
          });
          const data = await response.json().catch(() => ({})) as any;
          if (!response.ok) throw new Error(data?.error?.message ?? String(response.status));
          const value = String(data?.choices?.[0]?.message?.content ?? "").trim();
          if (!value) throw new Error("EMPTY_RESPONSE");
          return value;
        }},
      ];
      for (const provider of providers) {
        try {
          answer = await provider.run();
          console.info("Telegram AI provider succeeded:", provider.name);
          break;
        } catch (providerError) {
          console.error("Telegram AI provider failed:", provider.name, providerError instanceof Error ? providerError.message : providerError);
        }
      }
      if (!answer) throw new Error("ALL_AI_PROVIDERS_FAILED");
      // Enforce Bengali output for Bengali/Banglish input even when a fallback model ignores the language rule.
      if (isBangla && !/[\u0980-\u09FF]/.test(answer)) {
        const translationKey = process.env["GEMINI_API_KEY"];
        if (translationKey) {
          try {
            const localizedResponse = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=" + encodeURIComponent(translationKey), {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: "আপনি বাংলা ভাষার উত্তর সংশোধক। নিচের উত্তরটি স্বাভাবিক, সাবলীল বাংলায় বাংলা অক্ষরে লিখুন। কোনো ইংরেজি বাক্য রাখবেন না। ব্র্যান্ড, পণ্যের নাম, টেকনিক্যাল শব্দ, ID এবং প্রয়োজনীয় বাটনের নাম অপরিবর্তিত রাখতে পারেন। শুধু সংশোধিত উত্তর দিন।" }] },
                contents: [{ role: "user", parts: [{ text: answer }] }],
                generationConfig: { maxOutputTokens: 800, temperature: 0.1 },
              }),
              signal: AbortSignal.timeout(30000),
            });
            const localizedData = await localizedResponse.json().catch(() => ({})) as any;
            const localizedAnswer = String(localizedData?.candidates?.[0]?.content?.parts?.map((part: any) => part.text ?? "").join("") ?? "").trim();
            if (localizedResponse.ok && /[\u0980-\u09FF]/.test(localizedAnswer)) answer = localizedAnswer;
            else throw new Error("BENGALI_LOCALIZATION_FAILED");
          } catch (localizationError) {
            console.error("Telegram AI Bengali output enforcement failed:", localizationError instanceof Error ? localizationError.message : localizationError);
            // Never send an English answer to a Bengali/Banglish greeting when localization is unavailable.
            if (/^\s*(hi|hello|hey|how are you|kemon acho|kmn acho)\s*[.!?]*\s*$/i.test(prompt)) {
              answer = "আমি ভালো আছি, ধন্যবাদ! তুমি কেমন আছো? প্যানেল বাজারের কোনো বিষয়ে সাহায্য লাগবে?";
            }
          }
        }
      }
      const nextHistory = [
        ...history,
        { role: "user", parts: [{ text: prompt }] },
        { role: "model", parts: [{ text: answer }] },
      ].slice(-10);
      await setState(chatId, "telegram_ai_chat", { ai_history: nextHistory }, st);
      const safeAnswer = answer.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      // Do not echo the recognized voice transcript; show only the assistant answer.
      const answerText = safeAnswer;
      const normalizedPrompt = normalizeTelegramCatalogName(prompt);
      const normalizedAiAnswer = normalizeTelegramCatalogName(answer);
      const recentConversationText = historyMessages.slice(-6).map((item: any) => item.content).join(" ");
      const normalizedHistoryText = normalizeTelegramCatalogName(recentConversationText);
      const purchaseSearchText = normalizedPrompt + normalizedAiAnswer + normalizedHistoryText;
      const purchaseIntent = /\b(buy|order|purchase|get|take|want|need|select|choose)\b/i.test(prompt) || /নিব|নেব|নিতে|নিচ্ছি|কিনব|কিনতে চাই|নিতে চাই|অর্ডার করব|কিনে দাও|নিতে চাচ্ছি|কিনতে চাচ্ছি|চয়েস করছি|চয়েস করছি|সিলেক্ট করছি|পছন্দ করছি|nite chai|nibo|nibo|kinbo|kinte chai|select kortesi|select korchi|choose kortesi|order dite chai/i.test(prompt);
      const productScores = (catalogProducts ?? []).map((product: any) => {
        const name = normalizeTelegramCatalogName(product.name);
        if (name.length < 3) return { product, score: 0 };
        if (purchaseSearchText.includes(name)) return { product, score: 100 + name.length };
        const prefix = name.slice(0, Math.min(7, name.length));
        if (prefix.length >= 6 && purchaseSearchText.includes(prefix)) return { product, score: 70 + prefix.length };
        const tokens = String(product.name ?? "").toUpperCase().split(/[^A-Z0-9]+/).filter((token: string) => token.length >= 3);
        const matchedTokens = tokens.filter((token: string) => purchaseSearchText.includes(token));
        const mxAliasMatch = /(?:এম\s*এক্স?|em\s*x|\bmx\b)/i.test(prompt + " " + recentConversationText) && /MX\s*FF/i.test(String(product.name ?? ""));
        return { product, score: mxAliasMatch ? 90 : (matchedTokens.length ? 20 + matchedTokens.reduce((sum: number, token: string) => sum + token.length, 0) : 0) };
      }).sort((a: any, b: any) => b.score - a.score);
      const matchedProduct = purchaseIntent && productScores[0]?.score > 0
        && (productScores.length === 1 || productScores[0].score > productScores[1].score)
        ? productScores[0].product : null;
      const digitNormalizedPrompt = prompt
        .replace(/[০-৯]/g, (digit: string) => String("০১২৩৪৫৬৭৮৯".indexOf(digit)));
      const durationSource = digitNormalizedPrompt + " " + answer;
      const numberWords: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ek: 1, dui: 2, duita: 2, tin: 3, teen: 3, char: 4, pach: 5, panch: 5, choy: 6, sat: 7, at: 8, noy: 9, dosh: 10, bish: 20, trish: 30, tirish: 30, এক: 1, দুই: 2, তিন: 3, চার: 4, পাঁচ: 5, ছয়: 6, সাত: 7, আট: 8, নয়: 9, দশ: 10, বিশ: 20, ত্রিশ: 30, তিরিশ: 30 };
      const durationMatch = durationSource.match(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|ek|dui|tin|teen|char|pach|panch|choy|sat|at|noy|dosh|bish|trish|tirish)\s*(?:-?\s*)(day|days|d|din|diner|দিন|দিনের|দিনেরটা|hour|hours|hr|hrs|ঘণ্টা|ঘন্টা)/i)
        || durationSource.match(/(এক|দুই|তিন|চার|পাঁচ|ছয়|সাত|আট|নয়|দশ|বিশ|ত্রিশ|তিরিশ)\s*(দিন|দিনের|দিনেরটা)/);
      let requestedDurationDays = 0;
      if (durationMatch) {
        const rawNumber = durationMatch[1];
        requestedDurationDays = Number(rawNumber) || numberWords[String(rawNumber).toLowerCase()] || 0;
        const unit = String(durationMatch[2] ?? "").toLowerCase();
        if (requestedDurationDays && /hour|hr|ঘণ্টা|ঘন্টা/.test(unit)) requestedDurationDays = requestedDurationDays / 24;
      }
      const matchedPackage = matchedProduct && requestedDurationDays > 0
        ? (packagesByProduct.get(String(matchedProduct.id)) ?? []).find((pkg: any) => {
            const packageName = normalizeTelegramCatalogName(pkg.name);
            const hours = Math.round(requestedDurationDays * 24);
            return packageName.includes(String(requestedDurationDays) + "DAY")
              || packageName.includes(String(requestedDurationDays) + "D")
              || packageName.includes(String(hours) + "H")
              || packageName.includes(String(hours) + "HR")
              || packageName.includes(String(hours) + "HOUR");
          })
        : null;
      const replyRows: any[] = [];
      const finalAnswerText = matchedPackage
        ? `আপনার ${esc(String(matchedProduct?.name ?? "নির্বাচিত প্রোডাক্ট"))}-এর ${esc(String(matchedPackage.name))} প্যাকেজটি পাওয়া গেছে। নিচের Buy Now বাটনে চাপ দিয়ে পেমেন্ট সম্পন্ন করুন।`
        : matchedProduct
          ? `আপনার ${esc(String(matchedProduct.name))} পাওয়া গেছে। প্যাকেজ বেছে নিতে নিচের বাটনে চাপ দিন।`
          : answerText;
      if (matchedPackage) {
        replyRows.push([premiumButton({ text: "Buy Now", callback_data: "aik:" + matchedPackage.id }, "success")]);
      } else if (matchedProduct) {
        replyRows.push([premiumButton({ text: "প্যাকেজ বেছে নিন", callback_data: "p:" + matchedProduct.id }, "success")]);
        replyRows.push([premiumButton({ text: "মূল মেনু", callback_data: "menu:home" }, "primary")]);
      } else {
        replyRows.push([premiumButton({ text: "মূল মেনু", callback_data: "menu:home" }, "primary")]);
      }
      if (thinkingTimer) { clearInterval(thinkingTimer); thinkingTimer = undefined; }
      if (typeof thinkingMessageId === "number") {
        const edited = await tg("editMessageText", { chat_id: chatId, message_id: thinkingMessageId, text: finalAnswerText, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: replyRows } });
        if (!edited?.ok && !String(edited?.description ?? "").includes("message is not modified")) {
          await tg("deleteMessage", { chat_id: chatId, message_id: thinkingMessageId }).catch(() => undefined);
          await send(chatId, finalAnswerText, { inline_keyboard: replyRows });
        }
      } else {
        await send(chatId, answerText, { inline_keyboard: replyRows });
      }
      // Generate a companion voice note after the text response; audio failure never blocks text.
      if (answer.length <= 3000) {
        try {
          const ttsKey = process.env["GEMINI_API_KEY"];
          if (!ttsKey) throw new Error("GEMINI_API_KEY_MISSING_FOR_TTS");
          const isBanglaAnswer = /[\u0980-\u09FF]/.test(answer);
          const ttsResponse = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:generateContent?key=" + encodeURIComponent(ttsKey), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: answer }] }],
              generationConfig: {
                responseModalities: ["AUDIO"],
                responseFormat: { audio: { mimeType: "AUDIO_MP3", sampleRate: 44100 } },
                speechConfig: {
                  voiceConfig: { voice: "Kore" },
                  languageCode: isBanglaAnswer ? "bn-BD" : "en-US",
                },
              },
            }),
            signal: AbortSignal.timeout(60000),
          });
          const ttsData = await ttsResponse.json().catch(() => ({})) as any;
          const audioBase64 = ttsData?.candidates?.[0]?.content?.parts?.find((part: any) => part?.inlineData?.data)?.inlineData?.data;
          if (!ttsResponse.ok || !audioBase64) throw new Error(ttsData?.error?.message ?? "TTS_AUDIO_NOT_RETURNED");
          const binary = atob(audioBase64);
          const audioBytes = new Uint8Array(binary.length);
          for (let index = 0; index < binary.length; index++) audioBytes[index] = binary.charCodeAt(index);
          await sendTelegramVoice(chatId, audioBytes);
          console.info("Telegram AI voice reply sent", { language: isBanglaAnswer ? "bn-BD" : "en-US", bytes: audioBytes.length });
        } catch (ttsError) {
          console.error("Telegram AI voice reply failed; text reply remains available:", ttsError instanceof Error ? ttsError.message : ttsError);
        }
      }
      return;
    } catch (error) {
      console.error("Telegram AI chat failed", error);
      await setState(chatId, "");
      const errorText = "এই মুহূর্তে আমাদের AI উত্তর দিতে পারছে না। একটু পরে আবার চেষ্টা করুন।";
      const errorKeyboard = { inline_keyboard: [[premiumButton({ text: "⬅️ Back to Main Menu", callback_data: "menu:home" }, "primary")]] };
      if (typeof thinkingMessageId === "number") {
        const edited = await tg("editMessageText", { chat_id: chatId, message_id: thinkingMessageId, text: errorText, parse_mode: "HTML", reply_markup: errorKeyboard });
        if (!edited?.ok && !String(edited?.description ?? "").includes("message is not modified")) {
          await tg("deleteMessage", { chat_id: chatId, message_id: thinkingMessageId }).catch(() => undefined);
          return send(chatId, errorText, errorKeyboard);
        }
        return;
      }
      return send(chatId, errorText, errorKeyboard);
    } finally {
      if (thinkingTimer) clearInterval(thinkingTimer);
    }
  }


  if (st.state === "reset_devices_license_key" && text) {
    if (text === "/cancel") { await setState(chatId, ""); return send(chatId, "License redeem বাতিল হয়েছে।", MENU); }
    if (!user?.id) { await setState(chatId, ""); return send(chatId, "প্রথমে Telegram account link করুন।", MENU); }
    const db = await admin();
    const { data, error } = await db.rpc("redeem_reset_device_license_for_user", { p_user_id: user.id, p_code: text.trim().toUpperCase() });
    await setState(chatId, "");
    if (error) return send(chatId, "❌ License redeem হয়নি: " + esc(error.message), { inline_keyboard: [[premiumButton({ text: "🔑 Try Again", callback_data: "resetlicense:redeem" }, "primary")], [premiumButton({ text: "⬅️ Main Menu", callback_data: "menu:home" }, "primary")]] });
    return send(chatId, "✅ <b>Reset License Activated</b>\nএখন থেকে Reset Devices ব্যবহার করতে পারবেন।\nLicense expiry: <b>" + (data?.expires_at ? new Date(data.expires_at).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" }) : "N/A") + "</b>", { inline_keyboard: [[premiumButton({ text: "📱 Open Reset Devices", callback_data: "resetdevices:open" }, "success")], [premiumButton({ text: "⬅️ Main Menu", callback_data: "menu:home" }, "primary")]] });
  }

  if ((st.state === "reset_devices_key" || st.state === "admin_reset_devices_key") && text) {
    const allowed = await hasResetDevicesPremium(chatId, ownerChatForAdmin);
    if (!allowed) {
      await setState(chatId, "");
      return send(chatId, "🔒 Reset Devices Premium access নেই বা মেয়াদ শেষ। Main Menu থেকে Request for Reset Premium Access চাপুন।");
    }
    if (text === "/cancel") {
      await setState(chatId, "");
      return send(chatId, "Reset Devices বাতিল হয়েছে।", MENU);
    }
    if (text.length > 500) return send(chatId, "Customer key সর্বোচ্চ 500 অক্ষরের হতে পারবে।");
    const key = text.trim();
    if (!key) return send(chatId, "Customer key লিখুন।");
    await setState(chatId, "reset_devices_confirm", { ...st.data, customer_key: key });
    return send(chatId, "🔐 <b>Customer key received</b>\n\nProvider: <b>" + esc(st.data?.reset_provider_name ?? st.data?.reset_provider_id) + "</b>\nKey securely captured.\n\nএখন Check অথবা Reset নির্বাচন করুন।", {
      inline_keyboard: [
        [premiumButton({ text: "🔎 Check", callback_data: "resetdevices:check" }, "primary"), premiumButton({ text: "♻️ Reset Devices", callback_data: "resetdevices:reset" }, "success")],
        [premiumButton({ text: "❌ Cancel", callback_data: "resetdevices:cancel" }, "danger")],
      ],
    });
  }

  if ((st.state === "telegram_deposit_amount" || st.state === "telegram_deposit_trx") && text) {
    if (text === "/cancel") {
      await setState(chatId, "");
      return send(chatId, "Deposit request বাতিল করা হয়েছে।", MENU);
    }
    const targetUserId = String(st.data?.deposit_user_id ?? "");
    if (!user?.id || targetUserId !== String(user.id)) {
      await setState(chatId, "");
      return send(chatId, "Account যাচাই করা যায়নি। আবার Add Balance থেকে শুরু করুন।", MENU);
    }
    if (st.state === "telegram_deposit_amount") {
      const amount = Number(text.replace(/[৳, ]/g, ""));
      if (!Number.isFinite(amount) || amount < 50 || amount > 100000) {
        return send(chatId, "❌ সর্বনিম্ন Add Money ৳৫০। ৳৫০–৳১,০০,০০০ এর মধ্যে সঠিক Amount লিখুন।");
      }
      return continueTelegramDepositWithAmount(chatId, amount);
    }
    const trxId = text.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{4,64}$/.test(trxId)) return send(chatId, "সঠিক Transaction ID লিখুন (৪–৬৪ অক্ষর)।");
    const db = await admin();
    // Match the database uniqueness rule: bKash/Nagad TRX IDs stay reserved
    // while pending, completed, or rejected. Use case-insensitive matching.
    const { data: duplicate, error: duplicateError } = await db.from("payments")
      .select("id").ilike("trx_id", trxId).in("method", ["bkash", "nagad"])
      .in("status", ["pending", "completed", "rejected"]).limit(1).maybeSingle();
    if (duplicateError) {
      console.error("Telegram deposit duplicate check failed", duplicateError);
      return send(chatId, "Transaction ID যাচাই করা যায়নি। আবার চেষ্টা করুন।");
    }
    if (duplicate) return send(chatId, "❌ এই TRX ID আগে ব্যবহার হয়েছে। নতুন/সঠিক TRX ID দিন অথবা /cancel লিখুন।");
    const method = String(st.data?.deposit_method ?? "");
    if (method !== "bkash" && method !== "nagad") return send(chatId, "Payment method যাচাই করা যায়নি। আবার Add Balance থেকে শুরু করুন।");
    const amount = Number(st.data?.deposit_amount);
    if (!Number.isFinite(amount) || amount < 50 || amount > 100000) return send(chatId, "❌ সর্বনিম্ন Deposit ৳৫০। ৳৫০-এর কম হলে Payment Request বা Approval হবে না। আবার Add Balance থেকে শুরু করুন।");
    const { data: payment, error: insertError } = await db.from("payments").insert({
      user_id: targetUserId, amount, method, trx_id: trxId, status: "pending",
    }).select("id").single();
    if (insertError || !payment) {
      console.error("Telegram manual deposit insert failed", insertError);
      if (insertError?.code === "23505") {
        return send(chatId, "❌ এই TRX ID আগে ব্যবহার হয়েছে। নতুন/সঠিক TRX ID দিন অথবা /cancel লিখুন।");
      }
      if (insertError?.code === "P0001" || String(insertError?.message || "").includes("DEPOSIT_PENDING_WAIT")) {
        return send(chatId, "⏳ <b>আপনার আগের Deposit Request এখনো Pending রয়েছে।</b>\n\nআপনার আগের পেমেন্ট রিকোয়েস্টটি এখনো Admin-এর পক্ষ থেকে Approve/Reject করা হয়নি। তাই একই সময়ে একাধিক পেমেন্ট রিকোয়েস্ট জমা দেওয়া যাচ্ছে না।\n\n✅ <b>আপনার করণীয়:</b>\n১. আগের Deposit Request Approve হওয়া পর্যন্ত অপেক্ষা করুন।\n২. আগেরটি Approve হলে আপনার Wallet-এ টাকা যোগ হবে; এরপর নতুন Deposit Request করতে পারবেন।\n৩. আগেরটি Reject হলে সঠিক তথ্য ও নতুন/অব্যবহৃত TRX ID দিয়ে আবার Request জমা দিতে পারবেন।\n\n<b>মনে রাখবেন:</b> আগের Request Pending থাকা অবস্থায় নতুন Request করা যাবে না। Admin-এর সিদ্ধান্ত না আসা পর্যন্ত অনুগ্রহ করে অপেক্ষা করুন।");
      }
      return send(chatId, "❌ <b>পেমেন্ট রিকোয়েস্ট জমা দেওয়া যায়নি।</b>\n\nআপনার রিকোয়েস্টটি সিস্টেমে সংরক্ষণ করা সম্ভব হয়নি। আপনার ব্যালেন্স থেকে টাকা কাটা হয়নি। কিছুক্ষণ পর আবার চেষ্টা করুন। সমস্যা চলতে থাকলে Support-এ যোগাযোগ করুন।");
    }
    const username = m.from.username ? "@" + m.from.username : (user.name || user.username || "Telegram user");
    const ownerChat = await telegramOwnerChatId();
    if (!ownerChat) {
      await setState(chatId, "");
      return send(chatId, `✅ Deposit Request তৈরি হয়েছে (Pending)।\\nAmount: <b>${tk(amount)}</b>\\nTRX ID: <code>${esc(trxId)}</code>\\n\\nAdmin notification সেটআপ করা নেই; Support-এ যোগাযোগ করুন।`, MENU);
    }
    const adminNotice = await tg("sendMessage", {
      chat_id: ownerChat,
      text: `💳 <b>New Telegram Deposit Request</b>\n\nUser: ${esc(username)}\nTelegram ID: <code>${m.from.id}</code>\nMethod: <b>${method === "bkash" ? "bKash" : "Nagad"}</b>\nAmount: <b>${tk(amount)}</b>\nTRX ID: <code>${esc(trxId)}</code>`,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[
        { text: "✅ Approve", callback_data: "manualapprove:" + payment.id },
        { text: "❌ Reject", callback_data: "manualreject:" + payment.id },
      ]] },
    });
    await setState(chatId, "");
    if (!adminNotice?.ok) {
      console.error("Telegram deposit admin notification failed", adminNotice);
      return send(chatId, `✅ Deposit request তৈরি হয়েছে (Pending)।\nAmount: <b>${tk(amount)}</b>\nTRX ID: <code>${esc(trxId)}</code>\n\nAdmin notification পাঠানো যায়নি; Support-এ যোগাযোগ করুন।`, MENU);
    }
    return send(chatId, `✅ <b>Deposit Request Submitted</b>\n\nMethod: ${method === "bkash" ? "bKash" : "Nagad"}\nAmount: <b>${tk(amount)}</b>\nTRX ID: <code>${esc(trxId)}</code>\nStatus: <b>Pending</b>\n\nAdmin Approve করলে আপনার Wallet-এ টাকা যোগ হবে।`, MENU);
  }

  if (st.state === "telegram_coupon_code" && text) {
    if (!user?.id || String(st.data?.user_id ?? "") !== String(user.id)) {
      await setState(chatId, "");
      return send(chatId, "Account যাচাই করা যায়নি। আবার package থেকে coupon apply করুন।");
    }
    const packageId = String(st.data?.package_id ?? "");
    const { data: pkg, error } = await (await admin()).from("product_packages")
      .select("id,product_id,price,pro_reseller_price").eq("id", packageId).eq("is_active", true).maybeSingle();
    if (error || !pkg) {
      await setState(chatId, "");
      return send(chatId, "Package পাওয়া যায়নি। আবার চেষ্টা করুন।");
    }
    try {
      const quote = await telegramCouponQuote(await admin(), user, pkg, text);
      await setState(chatId, "telegram_coupon_applied", {
        package_id: packageId, user_id: user.id, coupon_code: quote.code,
        discount: quote.discount, total: quote.total,
      });
      return send(chatId, `✅ <b>Coupon Applied</b>\n\nCode: <code>${esc(quote.code)}</code>\nPrice: <b>${dualMoney(quote.subtotal)}</b>\nDiscount: <b>−${dualMoney(quote.discount)}</b>\nPayable: <b>${dualMoney(quote.total)}</b>`, {
        inline_keyboard: [[{ text: "Continue to Buy", callback_data: "k:" + packageId }], [{ text: "Remove Coupon", callback_data: "couponremove:" + packageId }]],
      });
    } catch (couponError) {
      const message = couponError instanceof Error ? couponError.message : String(couponError);
      return send(chatId, "❌ " + telegramCouponErrorText(message) + "\nআবার code দিন অথবা /cancel লিখুন।");
    }
  }

  if (st.state.startsWith("admin_coupon_") && text) {
    if (text === "/cancel") { await setState(chatId, ""); return send(chatId, "Discount coupon তৈরি বাতিল হয়েছে।"); }
    if (String(chatId) !== String(ownerChatForAdmin) || !ownerChatForAdmin) { await setState(chatId, ""); return send(chatId, "অনুমতি নেই।"); }
    if (st.state === "admin_coupon_code") {
      if (!/^[A-Za-z0-9_-]{3,40}$/.test(text)) return send(chatId, "৩–৪০ অক্ষরের code দিন (letters/numbers/_/-)।");
      await setState(chatId, "admin_coupon_type", { coupon_code: text.toUpperCase() });
      return send(chatId, "Discount type বাছাই করুন:", { inline_keyboard: [[{text:"Percentage (%)",callback_data:"admincoupon:type_percent"},{text:"Fixed (৳)",callback_data:"admincoupon:type_fixed"}]] });
    }
    if (st.state === "admin_coupon_value") {
      const value=Number(text.replace(/[৳,% ]/g,""));
      if (!Number.isFinite(value)||value<=0||(st.data?.coupon_type==="percent"&&value>100)) return send(chatId,"সঠিক discount value দিন। Percent হলে 1–100।");
      await setState(chatId,"admin_coupon_min",{...st.data,coupon_value:value});
      return send(chatId,"Minimum order amount লিখুন (না থাকলে 0):");
    }
    if (st.state === "admin_coupon_min") {
      const min=Number(text.replace(/[৳, ]/g,""));
      if(!Number.isFinite(min)||min<0)return send(chatId,"সঠিক minimum amount দিন।");
      await setState(chatId,"admin_coupon_uses",{...st.data,coupon_min:min});
      return send(chatId,"সর্বোচ্চ কতবার ব্যবহার হবে? (1–1000000):");
    }
    if (st.state === "admin_coupon_uses") {
      const uses=Number(text.trim());
      if(!Number.isInteger(uses)||uses<1||uses>1000000)return send(chatId,"১ থেকে ১০,০০,০০০-এর মধ্যে পূর্ণসংখ্যা দিন।");
      const db=await admin();
      const {data,error}=await db.rpc("admin_create_discount_coupon",{p_code:st.data.coupon_code,p_discount_type:st.data.coupon_type,p_discount_value:st.data.coupon_value,p_min_order:st.data.coupon_min,p_max_uses:uses,p_expires_at:null});
      await setState(chatId,"");
      if(error||!data?.code){console.error("Telegram coupon create failed",error);return send(chatId,"❌ Coupon তৈরি হয়নি। Code আগে থেকে থাকলে নতুন code দিন। /jan দিয়ে আবার চেষ্টা করুন।");}
      return send(chatId,"✅ <b>Discount Coupon তৈরি হয়েছে</b>\n\n🏷️ Code: <code>"+esc(data.code)+"</code>\n🎁 Discount: <b>"+(data.discount_type==="percent"?data.discount_value+"%":tk(Number(data.discount_value)))+"</b>\n🛒 Minimum order: "+tk(Number(data.min_order))+"\n🔢 Maximum uses: "+data.max_uses+"\n\nWebsite admin-এর Discount Coupons তালিকাতেও দেখা যাবে।");
    }
  }


  if (st.state === "admin_reset_access_add_chat" && text) {
    if(String(chatId)!==String(ownerChatForAdmin)||!ownerChatForAdmin){await setState(chatId,"");return send(chatId,"অনুমতি নেই।");}
    if(text==="/cancel"){await setState(chatId,"");return send(chatId,"বাতিল হয়েছে।");}
    if(!/^\\d{5,20}$/.test(text.trim())) return send(chatId,"সঠিক Telegram Chat ID দিন (শুধু সংখ্যা)।");
    await setState(chatId,"admin_reset_access_add_days",{target_chat_id:text.trim()});
    return send(chatId,"কত দিনের Premium Access দেবেন? 1–3650 দিনের সংখ্যা লিখুন।");
  }

  if (String(chatId) === String(ownerChatForAdmin) && ownerChatForAdmin && st.state === "admin_reset_license_quantity" && text) {
    if (text === "/cancel") { await setState(chatId, ""); return send(chatId, "Reset License generate বাতিল হয়েছে।"); }
    const quantity = Number(text.trim());
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) return send(chatId, "১ থেকে ১০০-এর মধ্যে সংখ্যা দিন।");
    await setState(chatId, "admin_reset_license_days", { reset_license_quantity: quantity }, st);
    return send(chatId, "প্রতিটি Reset License কত দিন valid থাকবে? (১–৩৬৫০ দিন)");
  }
  if (String(chatId) === String(ownerChatForAdmin) && ownerChatForAdmin && st.state === "admin_reset_license_days" && text) {
    if (text === "/cancel") { await setState(chatId, ""); return send(chatId, "Reset License generate বাতিল হয়েছে।"); }
    const days = Number(text.trim());
    const quantity = Number(st.data?.reset_license_quantity ?? 0);
    if (!Number.isInteger(days) || days < 1 || days > 3650) return send(chatId, "১ থেকে ৩৬৫০ দিনের মধ্যে সংখ্যা দিন।");
    const db = await admin();
    const rows = Array.from({ length: quantity }, () => ({ code: "PBR-" + crypto.randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase(), expires_at: new Date(Date.now() + days * 86400000).toISOString() }));
    const { data, error } = await db.from("reset_device_licenses").insert(rows).select("code,expires_at");
    await setState(chatId, "");
    if (error) return send(chatId, "❌ Reset License generate করা যায়নি: " + esc(error.message));
    return send(chatId, "✅ <b>" + (data?.length ?? 0) + "টি Reset License তৈরি হয়েছে</b>\nমেয়াদ: " + days + " দিন\n\n" + (data ?? []).map((row: any) => "<code>" + esc(row.code) + "</code>").join("\n"));
  }

  if (st.state === "admin_reset_access_add_days" && text) {
    if(String(chatId)!==String(ownerChatForAdmin)||!ownerChatForAdmin){await setState(chatId,"");return send(chatId,"অনুমতি নেই।");}
    if(text==="/cancel"){await setState(chatId,"");return send(chatId,"বাতিল হয়েছে।");}
    const days=Number(text.trim()); if(!Number.isInteger(days)||days<1||days>3650) return send(chatId,"১–৩৬৫০ দিনের পূর্ণসংখ্যা দিন।");
    const target=String(st.data?.target_chat_id||""); const expires=new Date(Date.now()+days*86400000).toISOString(); const db=await admin();
    const {error}=await db.from("reset_device_premium_users").upsert({telegram_chat_id:Number(target),expires_at:expires},{onConflict:"telegram_chat_id"});
    await setState(chatId,""); if(error) return send(chatId,"Access যোগ হয়নি: "+esc(error.message));
    await tg("sendMessage",{chat_id:Number(target),text:"👑 <b>Reset Devices Premium Access Activated</b>\nDuration: "+days+" day(s)\nExpires: "+new Date(expires).toLocaleString("en-GB",{timeZone:"Asia/Dhaka"}),parse_mode:"HTML"});
    return send(chatId,"✅ Reset Access User যোগ হয়েছে।\nChat ID: <code>"+esc(target)+"</code>\nDuration: "+days+" day(s)");
  }
  if (st.state === "admin_reset_access_remove_chat" && text) {
    if(String(chatId)!==String(ownerChatForAdmin)||!ownerChatForAdmin){await setState(chatId,"");return send(chatId,"অনুমতি নেই।");}
    if(text==="/cancel"){await setState(chatId,"");return send(chatId,"বাতিল হয়েছে।");}
    if(!/^\\d{5,20}$/.test(text.trim())) return send(chatId,"সঠিক Telegram Chat ID দিন।");
    const db=await admin(); const {error}=await db.from("reset_device_premium_users").delete().eq("telegram_chat_id",Number(text.trim())); await setState(chatId,"");
    return send(chatId,error?"Access remove হয়নি: "+esc(error.message):"✅ Reset Devices Premium access remove করা হয়েছে।");
  }

  if (st.state === "admin_redeem_amount" && text) {
    if (text === "/cancel") { await setState(chatId, ""); return send(chatId, "Redeem code তৈরি বাতিল হয়েছে।"); }
    if (String(chatId) !== String(ownerChatForAdmin) || !ownerChatForAdmin) { await setState(chatId, ""); return send(chatId, "অনুমতি নেই।"); }
    const amount = Number(text.replace(/[৳, ]/g, ""));
    if (!Number.isFinite(amount) || amount < 1 || amount > 100000) return send(chatId, "৳১ থেকে ৳১,০০,০০০ পর্যন্ত সঠিক amount লিখুন।");
    await setState(chatId, "admin_redeem_uses", { redeem_amount: Math.round(amount * 100) / 100 });
    return send(chatId, "এই কোডটি সর্বোচ্চ কতবার ব্যবহার করা যাবে? একবারের কোড হলে <b>1</b> লিখুন।");
  }
  if (st.state === "admin_redeem_uses" && text) {
    if (text === "/cancel") { await setState(chatId, ""); return send(chatId, "Redeem code তৈরি বাতিল হয়েছে।"); }
    if (String(chatId) !== String(ownerChatForAdmin) || !ownerChatForAdmin) { await setState(chatId, ""); return send(chatId, "অনুমতি নেই।"); }
    const amount = Number(st.data?.redeem_amount);
    const maxUses = Number(text.trim());
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 10000) return send(chatId, "সর্বোচ্চ ব্যবহার ১ থেকে ১০,০০০-এর মধ্যে পূর্ণসংখ্যা দিন।");
    const code = "PB-" + crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase();
    const db = await admin();
    const { data: created, error } = await db.rpc("create_redeem_code_for_bot", { p_amount: amount, p_code: code, p_max_uses: maxUses, p_expires_at: null });
    await setState(chatId, "");
    if (error || !created?.code) { console.error("Telegram redeem code create failed", error); return send(chatId, "❌ Redeem Code তৈরি হয়নি। আবার /jan দিয়ে চেষ্টা করুন।"); }
    return send(chatId, "✅ <b>Redeem Code তৈরি হয়েছে</b>\n\n🎟️ Code: <code>" + esc(created.code) + "</code>\n💰 Amount: <b>" + tk(Number(created.amount)) + "</b>\n🔢 সর্বোচ্চ ব্যবহার: <b>" + Number(created.max_uses) + "</b>\n\nWebsite এবং Telegram—দুই জায়গায়ই ব্যবহার করা যাবে; সর্বমোট ব্যবহার সীমা একই থাকবে।");
  }
  if (st.state === "redeem_code" && text) {
    if (text === "/cancel") { await setState(chatId, ""); return send(chatId, "Redeem বাতিল হয়েছে।", MENU); }
    const targetUserId = String(st.data?.redeem_user_id ?? user?.id ?? "");
    if (!targetUserId || !user?.id || targetUserId !== String(user.id)) { await setState(chatId, ""); return send(chatId, "Account যাচাই করা যায়নি। আবার Redeem Code অপশন খুলুন।", MENU); }
    const db = await admin();
    const { data: result, error } = await db.rpc("redeem_code_for_user", {
      p_code: text, p_user_id: targetUserId, p_channel: "telegram", p_telegram_user_id: m.from.id,
    });
    await setState(chatId, "");
    if (error || !result?.success) {
      const message = String(error?.message ?? "");
      const friendly = message.includes("REDEEM_CODE_USED") ? "এই কোডের ব্যবহারসীমা শেষ।" : message.includes("REDEEM_CODE_EXPIRED") ? "এই কোডের মেয়াদ শেষ।" : message.includes("INVALID_REDEEM_CODE") ? "কোডটি সঠিক নয় বা আর সক্রিয় নেই।" : "কোডটি রিডিম করা যায়নি।";
      return send(chatId, "❌ " + friendly, MENU);
    }
    invalidateTelegramIdentity(m.from.id);
    return send(chatId, "🎉 <b>Redeem সফল!</b>\nআপনার ব্যালেন্সে <b>" + tk(Number(result.amount)) + "</b> যোগ হয়েছে।\nবর্তমান ব্যালেন্স: <b>" + tk(Number(result.balance)) + "</b>", MENU);
  }
  if (st.state === "admin_support_reply" && text) {
    const supportOperatorChatId = (await privateSetting("telegram_chat_id")) || process.env["TELEGRAM_OWNER_CHAT_ID"] || process.env["TELEGRAM_SUPPORT_CHAT_ID"] || process.env["SUPPORT_TELEGRAM_CHAT_ID"] || process.env["TELEGRAM_CHAT_ID"] || "";
    if (String(chatId) !== String(supportOperatorChatId)) return;
    if (text === "/cancel") { await setState(chatId, ""); return send(chatId, "Reply বাতিল করা হয়েছে।"); }
    const ticketId = String(st.data?.support_ticket_id ?? "");
    const db = await admin();
    const { data: ticket } = await db.from("support_tickets").select("id,user_id,subject,telegram_chat_id,status").eq("id", ticketId).eq("status", "open").maybeSingle();
    if (!ticket) { await setState(chatId, ""); return send(chatId, "টিকিটটি পাওয়া যায়নি বা আগেই বন্ধ হয়েছে।"); }
    const { data: admins } = await db.from("user_roles").select("user_id").eq("role", "admin").limit(1);
    const adminId = admins?.[0]?.user_id;
    if (!adminId) return send(chatId, "Admin profile পাওয়া যায়নি; reply সংরক্ষণ হয়নি।");
    const { error: replyError } = await db.from("support_replies").insert({ ticket_id: ticket.id, user_id: adminId, message: text.slice(0, 2000) });
    if (replyError) { console.error("Telegram support reply failed", replyError); return send(chatId, "Reply save হয়নি। আবার চেষ্টা করুন।"); }
    await db.from("support_tickets").update({ status: "resolved", updated_at: new Date().toISOString() }).eq("id", ticket.id);
    const { data: link } = await db.from("telegram_links").select("telegram_chat_id").eq("user_id", ticket.user_id).maybeSingle();
    const customerChat = ticket.telegram_chat_id ?? link?.telegram_chat_id;
    if (customerChat) await send(Number(customerChat), `📩 <b>Support থেকে উত্তর এসেছে</b> <b>${esc(text.slice(0, 2000))}</b>`);
    await setState(chatId, "");
    return send(chatId, "✅ Reply পাঠানো হয়েছে এবং টিকিট resolved করা হয়েছে।");
  }
  if (st.state === "support_ticket_details" && (text || m.photo?.length)) {
    if (text === "/cancel") {
      await setState(chatId, "");
      return showSupport(chatId);
    }
    const details = String(m.caption ?? text ?? "").trim();
    if (details.length < 5) return send(chatId, "সমস্যার বিস্তারিত একটু লিখুন; চাইলে একই মেসেজে screenshot/photo দিন।");
    const photo = Array.isArray(m.photo) && m.photo.length ? m.photo[m.photo.length - 1].file_id : null;
    const ticketDb = await admin();
    const ticketState = await getState(chatId);
    const ownerId = String(ticketState.data?.support_user_id ?? user?.id ?? "");
    if (!ownerId) return send(chatId, "Account link পাওয়া যায়নি। আগে website account দিয়ে Telegram-এ LOGIN করুন।");
    const { data: existing } = await ticketDb.from("support_tickets").select("id").eq("user_id", ownerId).eq("status", "open").limit(1).maybeSingle();
    if (existing) {
      await setState(chatId, "");
      return send(chatId, `আপনার একটি Support Ticket এখনও খোলা আছে। Admin উত্তর দিলে নতুন টিকিট করতে পারবেন।\nTicket ID: <code>${shortTicketId(existing.id)}</code>`);
    }
    const { data: ticket, error: ticketError } = await ticketDb.from("support_tickets").insert({
      user_id: ownerId, subject: "Telegram Support Ticket", message: details, source: "telegram", telegram_user_id: m.from.id, telegram_chat_id: chatId, photo_file_id: photo,
    }).select("id").single();
    if (ticketError) {
      console.error("Support ticket save failed", ticketError);
      return send(chatId, "Ticket save করা যায়নি। আবার চেষ্টা করুন বা Telegram Admin-কে message দিন।");
    }
    await setState(chatId, "");
    const telegramName = m.from.username ? "@" + m.from.username : (m.from.first_name || "Telegram User");
    const ticketNotice = "🎫 <b>" + esc(telegramName) + "</b> · <code>" + shortTicketId(ticket.id) + "</code>\n" + esc(details);
    const ownerChatId = (await privateSetting("telegram_chat_id")) || process.env["TELEGRAM_OWNER_CHAT_ID"];
    const keyboard = { inline_keyboard: [[{ text: "↩️ Reply", callback_data: "supportreply:" + ticket.id }, { text: "✅ Close", callback_data: "supportclose:" + ticket.id }]] };
    if (photo && ownerChatId) await tg("sendPhoto", { chat_id: ownerChatId, photo, caption: ticketNotice, parse_mode: "HTML", reply_markup: keyboard });
    else if (ownerChatId) await tg("sendMessage", { chat_id: ownerChatId, text: ticketNotice, parse_mode: "HTML", reply_markup: keyboard });
    else await notifyOwner(ticketNotice + (photo ? "\nPhoto file ID: " + esc(photo) : ""));
    return send(chatId, "✅ আপনার Support Ticket জমা হয়েছে।\nTicket ID: <code>" + shortTicketId(ticket.id) + "</code>\nAdmin-কে জানানো হয়েছে।", { inline_keyboard: [[premiumButton({ text: "⬅️ Main Menu", callback_data: "menu:home" }, "primary")]] });
  }
  if (m.contact) {
    if (!m.contact.user_id || m.contact.user_id !== m.from.id) return send(chatId, "⚠️ নিজের নম্বর SHARE MY NUMBER বাটন দিয়ে শেয়ার করুন।", SHARE_NUMBER);
    const referrerTelegramId = Number(st.data?.pending_telegram_referrer_id ?? 0);
    if (st.data?.phone_shared && !referrerTelegramId) {
      return send(chatId, "✅ নম্বর আগে থেকেই শেয়ার করা আছে। এখন LOGIN করুন অথবা CREATE ACCOUNT করুন।", GUEST_AUTH);
    }
    await setState(chatId, "guest_auth", {
      phone_shared: true,
      phone: String(m.contact.phone_number ?? "").slice(0, 30),
    });
    await tg("sendMessage", { chat_id: chatId, text: "✅ নম্বর শেয়ার হয়েছে।", reply_markup: { remove_keyboard: true } });

    if (referrerTelegramId) {
      const db = await admin();
      const { data: awarded, error: referralError } = await db.rpc("bot_award_telegram_referral", {
        p_referrer_telegram_user_id: referrerTelegramId,
        p_referred_telegram_user_id: m.from.id,
      });
      if (referralError) {
        console.error("Telegram referral reward failed", referralError);
        return send(chatId, "✅ নম্বর শেয়ার হয়েছে, কিন্তু referral bonus নিশ্চিত করা যায়নি। Support-এ যোগাযোগ করুন।", GUEST_AUTH);
      }
      if (awarded === true) {
        const { data: referrer } = await db.from("telegram_accounts")
          .select("telegram_chat_id").eq("telegram_user_id", referrerTelegramId).maybeSingle();
        if (referrer?.telegram_chat_id) {
          await send(Number(referrer.telegram_chat_id),
            "🎉 <b>Telegram Referral Successful!</b>\nআপনার বন্ধু নম্বর শেয়ার করেছে। আপনার balance-এ <b>৳২.৫০</b> যোগ হয়েছে।");
        }
        await setState(chatId, "guest_auth", {
          phone_shared: true,
          phone: String(m.contact.phone_number ?? "").slice(0, 30),
          pending_telegram_referrer_id: null,
        });
        return send(chatId, "🎉 Referral নিশ্চিত হয়েছে! আপনার বন্ধুর balance-এ <b>৳২.৫০</b> যোগ হয়েছে। এখন Telegram bot ব্যবহার করতে পারবেন।", MENU);
      }
      await setState(chatId, "guest_auth", {
        phone_shared: true,
        phone: String(m.contact.phone_number ?? "").slice(0, 30),
        pending_telegram_referrer_id: null,
      });
      return send(chatId, "✅ নম্বর শেয়ার হয়েছে। এই account-এর জন্য referral bonus আগে claim করা হয়েছে, অথবা referral link বৈধ নয়।", MENU);
    }
    return send(chatId, "✅ নম্বর পেয়েছি। এখন LOGIN করুন অথবা CREATE ACCOUNT করুন।", GUEST_AUTH);
  }
  if (text === "🆕 CREATE ACCOUNT")
    return send(chatId, "নিচের বাটনে ওয়েবসাইটে অ্যাকাউন্ট খুলুন, তারপর এখানে ফিরে 🔐 LOGIN করুন।", {
      inline_keyboard: [[{ text: "🆕 Create account", url: `${SITE_URL}/auth?mode=register` }]],
    });
  if (text === "🔐 LOGIN" || text === "/login") {
    await setState(chatId, "login_email");
    return send(chatId, "আপনার website account-এর registered <b>Email address</b> লিখুন। নিরাপদে account link করতে email verification code পাঠানো হবে:", { remove_keyboard: true });
  }
  if (st.state === "login_email" && text) {
    const email = text.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 255) return send(chatId, "❌ সঠিক email address দিন।");
    const { createClient } = await import("@supabase/supabase-js");
    const key = process.env["SUPABASE_PUBLISHABLE_KEY"] ?? process.env["SUPABASE_ANON_KEY"] ?? "";
    if (!process.env["SUPABASE_URL"] || !key) return send(chatId, "⚠️ Login service এখন কনফিগার করা নেই। পরে আবার চেষ্টা করুন।");
    const pub = createClient(process.env["SUPABASE_URL"]!, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await pub.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
    if (error) {
      console.error("Telegram OTP request failed", error.message);
      await setState(chatId, "");
      return send(chatId, "❌ ইমেইলে code পাঠানো যায়নি। ইমেইলটি registered কি না দেখুন, তারপর আবার LOGIN করুন।", GUEST_AUTH);
    }
    await setState(chatId, "login_otp", { email, otp_requested_at: Date.now() });
    return send(chatId, "✅ <b>আপনার ইমেইলে verification code পাঠানো হয়েছে!</b>\n\n📧 Email: <code>" + esc(email) + "</code>\n\n🔐 <b>এখন ইমেইল খুলে code-টি দেখুন, তারপর নিচে Reply করে এই Telegram bot-এ code পাঠিয়ে Verify করুন।</b>\n\n⚠️ Code কাউকে শেয়ার করবেন না। নতুন code নিতে বা বাতিল করতে /cancel লিখুন।", { force_reply: true, input_field_placeholder: "ইমেইলে পাওয়া OTP code লিখুন…" });
  }
  if (st.state === "login_otp" && text) {
    if (text === "/cancel") { await setState(chatId, ""); return send(chatId, "Login বাতিল হয়েছে। আবার LOGIN চাপুন।", GUEST_AUTH); }
    const email = String(st.data?.email ?? "");
    const code = text.replace(/\s+/g, "");
    if (!email || !/^(?:\d{6}|\d{8})$/.test(code)) return send(chatId, "❌ ইমেইলে আসা 6 বা 8 সংখ্যার verification code লিখুন।");
    await tg("deleteMessage", { chat_id: chatId, message_id: m.message_id }).catch(() => undefined);
    const { createClient } = await import("@supabase/supabase-js");
    const key = process.env["SUPABASE_PUBLISHABLE_KEY"] ?? process.env["SUPABASE_ANON_KEY"] ?? "";
    const pub = createClient(process.env["SUPABASE_URL"]!, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await pub.auth.verifyOtp({ email, token: code, type: "email" });
    if (error || !data.user) { console.error("Telegram OTP verification failed", error?.message); return send(chatId, "❌ Code ভুল বা মেয়াদ শেষ। সঠিক code আবার দিন, অথবা /cancel লিখে নতুন code নিন।"); }
    const db = await admin();
    const { error: linkError } = await db.rpc("bot_link_telegram_account", {
      p_telegram_user_id: m.from.id, p_target_user_id: data.user.id,
    });
    if (linkError) { console.error("Telegram account link failed", linkError); await setState(chatId, ""); return send(chatId, "❌ Account link করা যায়নি। আপনার Telegram account আগে থেকেই অন্য website account-এর সঙ্গে linked থাকতে পারে। Support-এ যোগাযোগ করুন।", MENU); }
    invalidateTelegramIdentity(m.from.id);
    await setState(chatId, "");
    const linked = await linkedUser(m.from.id);
    await notifyOwner("🔗 Telegram linked: <b>" + esc(linked?.username || email) + "</b> (@" + esc(m.from.username ?? m.from.id) + ")");
    return welcome(chatId, linked, undefined, m.from.id);
  }

  if (!user) {
    return send(chatId, "প্রথমে /start চাপুন, তারপর Menu থেকে প্রয়োজনীয় অপশন বেছে নিন।");
  }
  if (text === "/logout") {
    const db = await admin();
    const { data: link } = await db.from("telegram_links").select("telegram_user_id").eq("telegram_user_id", m.from.id).maybeSingle();
    if (!link) {
      await setState(chatId, "guest_auth", { phone_shared: true });
      return send(chatId, "আপনার Telegram account কোনো website account-এর সঙ্গে linked নেই।", GUEST_AUTH);
    }
    return send(chatId, "⚠️ <b>Unlink Website Account?</b>\n\nআপনি কি নিশ্চিত যে Telegram-এর সঙ্গে যুক্ত website account আনলিঙ্ক করতে চান? Confirm না করা পর্যন্ত account unlink হবে না।", {
      inline_keyboard: [
        [{ text: "✅ Confirm Unlink", callback_data: `unlinkconfirm:yes_${m.from.id}` }],
        [{ text: "❌ Cancel / Keep Linked", callback_data: `unlinkconfirm:no_${m.from.id}` }],
      ],
    });
  }
  switch (text) {
    case "🛍 Products": return showProducts(chatId);
    case "💰 Wallet": return showWallet(chatId, user);
    case "➕ Add Fund":
      return send(chatId, `💰 বর্তমান ব্যালেন্স: <b>${tk(user.balance)}</b>\nনিচে Add Fund চাপুন।`, {
        inline_keyboard: [[{ text: "➕ Add Fund", callback_data: "menu:fund" }], [{ text: "⬅️ Back", callback_data: "menu:home" }]],
      });
    case "📦 Orders": return showOrders(chatId, user, false);
    case "🔑 Keys": return showOrders(chatId, user, true);
    case "👤 Profile":
      return send(chatId, `👤 <b>Profile</b>\nনাম: ${esc(user.name)}\nUsername: ${esc(user.username)}\nEmail: ${esc(user.email)}\nPhone: ${esc(user.phone)}\nব্যালেন্স: <b>${tk(user.balance)}</b>\n\nLogout: /logout`);
    case "📞 Support": return showSupport(chatId);
    case "🌐 Website": return send(chatId, "🌐 ওয়েবসাইট:", { inline_keyboard: [[{ text: "Open website", url: SITE_URL }]] });
    default: return send(chatId, "আপনার মেসেজটি বুঝতে পারিনি। কোনো অপশন ব্যবহার করতে /start দিয়ে Menu খুলুন।");
  }
}

async function getIndianPaymentTelegramUrl(user: any, chatId: number): Promise<string> {
  const db = await admin();
  const { data, error } = await db.from("site_settings").select("value").eq("key", "telegram_username").maybeSingle();
  if (error) console.error("Indian payment Telegram contact setting lookup failed", error);
  const username = String(data?.value ?? "").trim().replace(/^@/, "");
  if (!username) return "";
  const telegramUser = String(user?.username ?? "").trim();
  const message = [
    "Hello Panel Bazar, I want to make a deposit using Indian Payment / UPI. Please help me with the payment process.",
    `My Telegram: ${telegramUser ? "@" + telegramUser : "Not available"}`,
    `Telegram ID: ${chatId}`,
  ].join("\n");
  return `https://t.me/${encodeURIComponent(username)}?text=${encodeURIComponent(message)}`;
}

async function showFundAmounts(chatId: number, user: any, _method = "", messageId?: number) {
  const balanceLine = `💳 Current Balance: ${dualMoney(user.balance)}`;
  const indianPaymentUrl = await getIndianPaymentTelegramUrl(user, chatId);
  const rows: any[] = [
    [{ text: "🟣 bKash", callback_data: "fundmethod:bkash" }],
    [{ text: "🟠 Nagad", callback_data: "fundmethod:nagad" }],
  ];
  if (indianPaymentUrl) rows.push([{ text: "🇮🇳 Indian Payment / UPI", url: indianPaymentUrl }]);
  rows.push([{ text: "⬅️ Back to Main Menu", callback_data: "menu:home" }]);
  return screen(chatId, messageId,
    `💰 ━━ <b>ADD BALANCE</b> ━━ 💰\n\n${balanceLine}\n\nPayment method বেছে নিন:`,
    { inline_keyboard: rows });
}

async function showTelegramDepositAmounts(chatId: number, user: any, method: "bkash" | "nagad", messageId?: number) {
  const label = method === "bkash" ? "bKash" : "Nagad";
  const amounts = [50, 100, 200, 300, 500, 1000, 1500, 2000, 2500, 3000, 4000, 5000];
  const rows: any[] = [];
  for (let i = 0; i < amounts.length; i += 3) {
    rows.push(amounts.slice(i, i + 3).map((amount) => ({
      text: "৳" + amount.toLocaleString("en-US"),
      callback_data: `fundamount:${method}_${amount}`,
    })));
  }
  rows.push([{ text: "✏️ Custom Amount", callback_data: `fundcustom:${method}` }]);
  rows.push([{ text: "❌ Cancel", callback_data: "menu:fund" }]);
  return screen(chatId, messageId,
    `💳 <b>${label} Deposit</b>\n\nটাকা পাঠানোর নম্বর: <code>01956264913</code>\n\nকত টাকা জমা দিতে চান নির্বাচন করুন।\n<b>সর্বনিম্ন জমা ৳৫০</b>\n\n৳৫০-এর কম হলে Payment Approve হবে না।`,
    { inline_keyboard: rows });
}

async function startManualTelegramDeposit(chatId: number, user: any, method: "bkash" | "nagad", messageId?: number) {
  await setState(chatId, "telegram_deposit_amount", {
    deposit_user_id: user.id,
    deposit_method: method,
    deposit_amount: null,
  });
  return showTelegramDepositAmounts(chatId, user, method, messageId);
}

async function continueTelegramDepositWithAmount(chatId: number, amount: number, messageId?: number) {
  if (!Number.isFinite(amount) || amount < 50 || amount > 100000) {
    return screen(chatId, messageId, "❌ সর্বনিম্ন Add Money ৳৫০। ৳৫০-এর কম Amount গ্রহণ বা Approve করা হবে না।");
  }
  const st = await getState(chatId);
  const method = String(st.data?.deposit_method ?? "");
  if (method !== "bkash" && method !== "nagad") {
    return screen(chatId, messageId, "Payment method যাচাই করা যায়নি। আবার Add Balance থেকে শুরু করুন।");
  }
  const rounded = Math.round(amount * 100) / 100;
  await setState(chatId, "telegram_deposit_trx", { ...st.data, deposit_amount: rounded });
  return screen(chatId, messageId,
    `✅ Amount: <b>${tk(rounded)}</b>\n\nএখন আপনার Payment Transaction ID (TRX ID) লিখে পাঠান।\n\n⚠️ প্রতিটি TRX ID ইউনিক হতে হবে। একই TRX ID দিয়ে একাধিক Deposit Request করা যাবে না।\n\nবাতিল করতে /cancel লিখুন।`);
}

let telegramCatalogCache: { expiresAt: number; syncVersion: string; categories: any[]; products: any[] } | null = null;
let telegramCatalogLoad: Promise<{ expiresAt: number; syncVersion: string; categories: any[]; products: any[] }> | null = null;
const TELEGRAM_CATALOG_TTL_MS = 30_000;
async function getTelegramCatalog() {
  const db = await admin();
  // The admin Sync button publishes a version marker. Every bot instance checks it,
  // so the next Shop Now tap refreshes even when the cache lives on another instance.
  const { data: marker } = await db.from("site_settings").select("value").eq("key", "telegram_catalog_sync_version").maybeSingle();
  const syncVersion = String(marker?.value ?? "");
  if (telegramCatalogCache && telegramCatalogCache.expiresAt > Date.now() && telegramCatalogCache.syncVersion === syncVersion) {
    return telegramCatalogCache;
  }
  // Coalesce simultaneous Shop Now/category requests into one catalog refresh.
  if (telegramCatalogLoad) return telegramCatalogLoad;
  telegramCatalogLoad = (async () => {
    const [{ data: categories, error: categoriesError }, { data: products, error: productsError }] = await Promise.all([
      db.from("categories").select("id,name").eq("is_active", true).order("sort_order"),
      db.from("products").select("id,name,category_id").eq("is_active", true).order("sort_order"),
    ]);
    if (categoriesError || productsError) throw new Error("Could not refresh Telegram catalog");
    const loaded = {
      expiresAt: Date.now() + TELEGRAM_CATALOG_TTL_MS,
      syncVersion,
      categories: categories ?? [],
      products: products ?? [],
    };
    telegramCatalogCache = loaded;
    return loaded;
  })();
  try {
    return await telegramCatalogLoad;
  } finally {
    telegramCatalogLoad = null;
  }
}

function normalizeTelegramCatalogName(value: unknown) {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

const TELEGRAM_CATEGORY_ORDER = [
  { id: "ios", name: "iOS", emoji: "🍎" },
  { id: "android_nonroot", name: "ANDROID NON ROOT", emoji: "📱" },
  { id: "android_root", name: "ANDROID ROOT", emoji: "🔓" },
  { id: "all_devices", name: "FOR ALL DEVICE", emoji: "🌐" },
  { id: "pc", name: "PC", emoji: "💻" },
  { id: "others", name: "OTHERS", emoji: "📦" },
] as const;

function telegramProductCategories(product: any): string[] {
  const name = normalizeTelegramCatalogName(product?.name);
  // PATO/PARO TEAM FF ALL is Android-only but supports both rooted and non-rooted devices.
  // Show it in both Android categories instead of the general FOR ALL DEVICE group.
  if ((name.includes("PATOTEAM") || name.includes("PAROTEAM")) && name.includes("FFALL")) return ["android_root", "android_nonroot"];
  // Other explicit FF ALL / ALL DEVICE labels belong to FOR ALL DEVICE.
  if (name.includes("FFALL") || name.includes("ALLDEVICE") || name.includes("FORALLDEVICE")) return ["all_devices"];
  if (name.includes("IOS") || name.includes("IPHONE") || name.includes("IPAD")) return ["ios"];
  if (name.includes("PC") || name.includes("WINDOWS")) return ["pc"];
  // Check NONROOT before ROOT because the normalized NONROOT name also contains ROOT.
  if (name.includes("NONROOT") || name.includes("NONROOTANDROID")) return ["android_nonroot"];
  if (name.includes("ROOT")) return ["android_root"];
  return ["others"];
}

async function showProducts(chatId: number, messageId?: number) {
  const { products } = await getTelegramCatalog();
  const counts = new Map<string, number>();
  for (const product of products) {
    for (const categoryId of telegramProductCategories(product)) {
      counts.set(categoryId, (counts.get(categoryId) ?? 0) + 1);
    }
  }

  const rows = TELEGRAM_CATEGORY_ORDER
    .filter((category) => (counts.get(category.id) ?? 0) > 0)
    .map((category) => [{
      ...premiumButton({
        text: `${category.emoji} ${category.name} · ${counts.get(category.id)}`,
        callback_data: `cat:${category.id}`,
      }, "success"),
    }]);
  rows.push([premiumButton({ text: "⬅️ Back to Main Menu", callback_data: "menu:home" }, "primary")]);
  return screen(chatId, messageId,
    products.length ? "🛍 <b>SHOP NOW</b>\n\nপ্রথমে আপনার Device Category বেছে নিন:" : "এখন কোনো প্রোডাক্ট নেই।",
    { inline_keyboard: rows });
}

async function showCategoryProducts(chatId: number, categoryId: string, messageId?: number) {
  const { products } = await getTelegramCatalog();
  const category = TELEGRAM_CATEGORY_ORDER.find((item) => item.id === categoryId);
  if (!category) return showProducts(chatId, messageId);

  const selectedProducts = products
    .filter((product: any) => telegramProductCategories(product).includes(categoryId))
    .sort((a: any, b: any) => String(a.name ?? "").localeCompare(String(b.name ?? ""), undefined, { sensitivity: "base" }));

  if (!selectedProducts.length) {
    return screen(chatId, messageId, `📂 <b>${category.name}</b>\n\nএই Category-তে এখন কোনো Product নেই।`, {
      inline_keyboard: [[premiumButton({ text: "⬅️ Back to Categories", callback_data: "menu:products" }, "primary")],
      ],
    });
  }
  const rows = selectedProducts.map((product: any) => [
    premiumButton({ text: `🛍️ ${String(product.name ?? "").trim()}`, callback_data: `p:${product.id}` }, "success"),
  ]);
  rows.push([premiumButton({ text: "⬅️ Back to Categories", callback_data: "menu:products" }, "primary")]);
  return screen(chatId, messageId, `📂 <b>${category.name}</b>\n\nআপনার Product বেছে নিন:`, { inline_keyboard: rows });
}

async function showWallet(chatId: number, user: any, messageId?: number) {
  const db = await admin();
  const { data } = await db.from("wallet_transactions").select("*").eq("user_id", user.id).order("created_at", { ascending: false }).limit(8);
  const lines = (data ?? []).map((t: any) => `${t.amount > 0 ? "➕" : "➖"} ${tk(Math.abs(t.amount))} · ${esc(t.description ?? t.type)}`);
  return screen(chatId, messageId, `💰 ব্যালেন্স: <b>${tk(user.balance)}</b>\n\n${lines.join("\n") || "কোনো লেনদেন নেই।"}`, { inline_keyboard: [[{ text: "⬅️ Back to Main Menu", callback_data: "menu:home" }]] });
}

async function showOrders(chatId: number, user: any, keysOnly: boolean, messageId?: number) {
  const db = await admin();
  let q = db.from("orders").select("*").eq("user_id", user.id).order("created_at", { ascending: false }).limit(10);
  if (keysOnly) q = q.not("delivered_key", "is", null);
  const { data } = await q;
  if (!data?.length) return screen(chatId, messageId, keysOnly ? "কোনো Key নেই।" : "কোনো অর্ডার নেই।", { inline_keyboard: [[{ text: "⬅️ Back to Main Menu", callback_data: "menu:home" }]] });
  const out = data.map((o: any) => `#${o.id.slice(0, 8)} · <b>${esc(o.product_name)}</b>\n${tk(o.total)} · ${esc(o.status)} · ${new Date(o.created_at).toLocaleDateString("en-GB")}${o.delivered_key ? `\n🔑 <code>${esc(o.delivered_key)}</code>` : ""}`);
  return screen(chatId, messageId, (keysOnly ? "🔑 <b>My Keys</b>\n\n" : "📦 <b>My Orders</b>\n\n") + out.join("\n\n"), { inline_keyboard: [[{ text: "⬅️ Back to Main Menu", callback_data: "menu:home" }]] });
}

async function showSupport(chatId: number, messageId?: number) {
  const db = await admin();
  const { data } = await db.from("site_settings").select("key,value").in("key", ["telegram_username"]);
  const s: Record<string, string> = {};
  for (const r of data ?? []) s[r.key] = r.value;
  const buttons: any[] = [];
  if (s["telegram_username"]) buttons.push([{ text: "👤 Telegram Admin", url: `https://t.me/${s["telegram_username"].replace(/^@/, "")}` }]);
  buttons.push([{ text: "🎫 Open Support Ticket — Quick Reply", callback_data: "menu:supportticket" }]);
  buttons.push([{ text: "🌐 OPEN WEBSITE — panelbazarbd.shop", url: "https://panelbazarbd.shop" }]);
  buttons.push([{ text: "⬅️ Back to Main Menu", callback_data: "menu:home" }]);
  return screen(chatId, messageId, "💬 <b>SUPPORT CENTER</b>\n\nAdmin-এর সাথে যোগাযোগ করুন অথবা Quick Reply Support Ticket খুলুন। সমস্যার বিবরণ এবং সম্ভব হলে screenshot/photo পাঠান।", { inline_keyboard: buttons });
}

async function handleCallback(cq: any) {
  const chatId = cq.message?.chat?.id as number;
  // Acknowledge the tap immediately; do not block UI work on Telegram API latency.
  void tg("answerCallbackQuery", { callback_query_id: cq.id }).catch(() => undefined);
  if (!chatId) return;
  const manual = String(cq.data ?? "").match(/^(manualapprove|manualreject):([0-9a-f-]{36})$/i);
  if (manual) {
    const owner = await telegramOwnerChatId();
    if (!owner || String(chatId) !== String(owner) || String(cq.from.id) !== String(owner)) return;
    const db = await admin();
    const { data, error } = await db.rpc("review_manual_deposit_bot", { p_id: manual[2], p_approve: manual[1] === "manualapprove" });
    if (error) { console.error("Manual deposit review failed", error); return send(chatId, "Review failed. Check website admin."); }
    await tg("editMessageReplyMarkup", { chat_id: chatId, message_id: cq.message?.message_id, reply_markup: { inline_keyboard: [] } });
    if (data === "OK" || data === "REJECTED") {
      try {
        const notice = await sendTelegramManualDepositDecision(db, manual[2], data);
        console.info("Telegram customer deposit decision notification", { paymentId: manual[2], status: data, ...notice });
      } catch (notificationError) {
        console.error("Telegram customer deposit decision notification failed", { paymentId: manual[2], error: notificationError });
      }
    }
    return send(chatId, data === "OK" ? "✅ Approved and balance credited. Customer Telegram notification processed." : data === "REJECTED" ? "❌ Rejected. Customer Telegram notification processed." : "Already reviewed.");
  }
  const [resolvedUser, configuredOwnerChat, maintenanceOn] = await Promise.all([
    linkedUser(cq.from.id),
    telegramOwnerChatId(),
    getTelegramMaintenanceMode(),
  ]);
  const user = resolvedUser ?? await ensureTelegramAccount(cq.from.id, chatId, cq.from.username, cq.from.first_name, true);
  const [kind, id] = String(cq.data ?? "").split(":");
  const ownerChatId = configuredOwnerChat;

  if (kind === "adminresetlicense") {
    if (!ownerChatId || String(chatId) !== String(ownerChatId)) return screen(chatId, cq.message?.message_id, "অনুমতি নেই।");
    if (id === "menu") return screen(chatId, cq.message?.message_id, "🔑 <b>Reset License Admin</b>\n\nকী করতে চান?", { inline_keyboard: [
      [premiumButton({ text: "➕ Generate License Keys", callback_data: "adminresetlicense:generate" }, "success")],
      [premiumButton({ text: "📋 View / Revoke License Keys", callback_data: "adminresetlicense:list" }, "primary")],
      [premiumButton({ text: "⬅️ Admin Panel", callback_data: "adminresetlicense:back" }, "primary")],
    ] });
    if (id === "generate") {
      await setState(chatId, "admin_reset_license_quantity");
      return screen(chatId, cq.message?.message_id, "কতটি Reset License generate করবেন? (১–১০০)");
    }
    if (id === "list") {
      const db = await admin();
      const { data, error } = await db.from("reset_device_licenses").select("id,code,expires_at,is_active,used_by").order("created_at", { ascending: false }).limit(12);
      if (error) return screen(chatId, cq.message?.message_id, "❌ License list লোড করা যায়নি।");
      if (!data?.length) return screen(chatId, cq.message?.message_id, "এখনো কোনো Reset License তৈরি করা হয়নি।");
      const lines = data.map((row: any) => "<code>" + esc(row.code) + "</code> · " + (!row.is_active ? "Revoked" : row.used_by ? "Redeemed" : "Active") + " · " + new Date(row.expires_at).toLocaleDateString("en-GB"));
      const buttons = data.filter((row: any) => row.is_active).slice(0, 8).map((row: any) => [premiumButton({ text: "Revoke " + String(row.code).slice(0, 14), callback_data: "adminresetlicenserevoke:" + row.id }, "danger")]);
      buttons.push([premiumButton({ text: "⬅️ License Admin", callback_data: "adminresetlicense:menu" }, "primary")]);
      return screen(chatId, cq.message?.message_id, "📋 <b>Recent Reset Licenses</b>\n\n" + lines.join("\n"), { inline_keyboard: buttons });
    }
    if (id === "back") return screen(chatId, cq.message?.message_id, "👑 <b>Panel Bazar Admin</b>", { inline_keyboard: [[premiumButton({ text: "🔑 Reset License Admin", callback_data: "adminresetlicense:menu" }, "primary")]] });
  }
  if (kind === "adminresetlicenserevoke") {
    if (!ownerChatId || String(chatId) !== String(ownerChatId)) return screen(chatId, cq.message?.message_id, "অনুমতি নেই।");
    const db = await admin();
    const { error } = await db.from("reset_device_licenses").update({ is_active: false }).eq("id", id);
    if (error) return screen(chatId, cq.message?.message_id, "❌ License revoke করা যায়নি।");
    return screen(chatId, cq.message?.message_id, "✅ Reset License revoke করা হয়েছে।", { inline_keyboard: [[premiumButton({ text: "📋 View License Keys", callback_data: "adminresetlicense:list" }, "primary")]] });
  }
  if (kind === "resetlicense" && id === "redeem") {
    if (!user?.id) return screen(chatId, cq.message?.message_id, "প্রথমে Telegram account link করুন।");
    await setState(chatId, "reset_devices_license_key");
    return screen(chatId, cq.message?.message_id, "🔑 <b>Redeem Reset License Key</b>\n\nআপনার Reset License Key পাঠান। বাতিল করতে /cancel লিখুন।");
  }

  if (kind === "resetdevices") {
    if (id === "open") {
      try {
        const access = await getTelegramResetAccess(chatId, ownerChatId);
        if (access.access_type === "none") return screen(chatId, cq.message?.message_id, "🔒 <b>Reset Device Access Required</b>\n\nReset Device ব্যবহার করতে Active Reseller হতে হবে অথবা Reset License Key redeem করতে হবে।", {
          inline_keyboard: [[premiumButton({ text: "🔑 Redeem Reset License Key", callback_data: "resetlicense:redeem" }, "success")], [premiumButton({ text: "👑 Activate Reseller", url: SITE_URL + "/dashboard/reseller" }, "primary")], [premiumButton({ text: "⬅️ Main Menu", callback_data: "menu:home" }, "primary")]],
        });
        const providers = await getResetDeviceProviders();
        if (!providers.length) return screen(chatId, cq.message?.message_id, "Supplier থেকে কোনো reset provider পাওয়া যায়নি। পরে আবার চেষ্টা করুন।");
        const rows = providers.map((provider) => [premiumButton({ text: "📱 " + provider.name.slice(0, 56), callback_data: "resetdevices:provider_" + provider.id }, "primary")]);
        rows.push([premiumButton({ text: "⬅️ Main Menu", callback_data: "menu:home" }, "primary")]);
        return screen(chatId, cq.message?.message_id, "📱 <b>Reset Devices</b>\nAccess: <b>" + esc(access.access_type) + "</b> · Daily usage: <b>" + access.used + "/" + access.daily_limit + "</b>\n\nযে hack/provider-এর device reset করতে চান সেটি নির্বাচন করুন:", { inline_keyboard: rows });
      } catch (error) {
        console.error("Telegram reset providers/access failed", error);
        return screen(chatId, cq.message?.message_id, "❌ Reset Devices খোলা যায়নি: " + esc(error instanceof Error ? error.message : "Supplier error"));
      }
    }
    if (id === "request") {
      try {
        const allowed = await hasResetDevicesPremium(chatId, ownerChatId);
        if (allowed) return screen(chatId, cq.message?.message_id, "✅ আপনার Reset Devices Premium access চালু আছে।", { inline_keyboard: [[premiumButton({ text: "📱 Open Reset Devices", callback_data: "resetdevices:open" }, "success")]] });
        const db = await admin();
        const { data: pending } = await db.from("reset_device_requests").select("id").eq("telegram_chat_id", chatId).eq("status", "pending").maybeSingle();
        if (pending) return screen(chatId, cq.message?.message_id, "⏳ আপনার Premium Access request ইতিমধ্যে Admin-এর কাছে পাঠানো হয়েছে। Approval-এর জন্য অপেক্ষা করুন।");
        const { data: request, error } = await db.from("reset_device_requests").insert({
          telegram_chat_id: chatId, telegram_user_id: cq.from.id, telegram_username: cq.from.username ?? null,
          first_name: cq.from.first_name ?? null, status: "pending",
        }).select("id").single();
        if (error || !request) throw new Error(error?.message ?? "Request could not be created");
        if (!ownerChatId) throw new Error("Admin Telegram notification is not configured");
        const notice = await tg("sendMessage", {
          chat_id: ownerChatId,
          text: "📱 <b>Reset Devices Premium Request</b>\n\nUser: <b>" + esc(cq.from.username ? "@" + cq.from.username : cq.from.first_name ?? "Telegram user") + "</b>\nChat ID: <code>" + chatId + "</code>\nRequest: <code>" + request.id + "</code>\n\nApprove duration:",
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [
            [{ text: "Approve 1 Day", callback_data: "resetreq:approve_" + request.id + "_24" }, { text: "Approve 7 Days", callback_data: "resetreq:approve_" + request.id + "_168" }],
            [{ text: "Approve 15 Days", callback_data: "resetreq:approve_" + request.id + "_360" }, { text: "Approve 30 Days", callback_data: "resetreq:approve_" + request.id + "_720" }],
            [{ text: "Reject", callback_data: "resetreq:reject_" + request.id }],
          ] },
        });
        if (!notice?.ok) throw new Error("Admin notification could not be sent");
        return screen(chatId, cq.message?.message_id, "✅ <b>Request Submitted</b>\n\nআপনার request Admin-এর কাছে পাঠানো হয়েছে। Approve হলে Telegram-এ জানানো হবে।");
      } catch (error) {
        console.error("Reset Devices premium request failed", error);
        return screen(chatId, cq.message?.message_id, "❌ Request পাঠানো যায়নি: " + esc(error instanceof Error ? error.message : "Unknown error"));
      }
    }
    if (id.startsWith("provider_")) {
      const access = await getTelegramResetAccess(chatId, ownerChatId);
      if (access.access_type === "none") return screen(chatId, cq.message?.message_id, "🔒 Reset access নেই। License redeem করুন অথবা Reseller activate করুন।");
      const providerId = Number(id.slice("provider_".length));
      if (!Number.isInteger(providerId) || providerId < 1) return screen(chatId, cq.message?.message_id, "Invalid provider.");
      try {
        const providers = await getResetDeviceProviders();
        const provider = providers.find((item) => item.id === providerId);
        if (!provider) return screen(chatId, cq.message?.message_id, "Provider পাওয়া যায়নি। আবার নির্বাচন করুন।");
        await setState(chatId, "reset_devices_key", { reset_provider_id: providerId, reset_provider_name: provider.name });
        return screen(chatId, cq.message?.message_id, "📱 <b>Reset Devices</b>\n\nSelected: <b>" + esc(provider.name) + "</b>\n\nএখন customer-এর license key পাঠান। বাতিল করতে /cancel লিখুন।");
      } catch (error) {
        console.error("Telegram reset provider selection failed", error);
        return screen(chatId, cq.message?.message_id, "❌ Provider যাচাই করা যায়নি।");
      }
    }
    if (id === "cancel") {
      await setState(chatId, "");
      return screen(chatId, cq.message?.message_id, "Reset Devices বাতিল হয়েছে।", { inline_keyboard: [[premiumButton({ text: "⬅️ Main Menu", callback_data: "menu:home" }, "primary")]] });
    }
    if (id === "check" || id === "reset") {
      const access = await getTelegramResetAccess(chatId, ownerChatId);
      if (access.access_type === "none") { await setState(chatId, ""); return screen(chatId, cq.message?.message_id, "🔒 Reset access নেই। License redeem করুন অথবা Reseller activate করুন।"); }
      const current = await getState(chatId);
      if (current.state !== "reset_devices_confirm" && current.state !== "admin_reset_devices_confirm") return screen(chatId, cq.message?.message_id, "Session শেষ হয়েছে। Reset Devices আবার খুলুন।");
      const providerId = Number(current.data?.reset_provider_id);
      const key = String(current.data?.customer_key ?? "");
      if (!Number.isInteger(providerId) || providerId < 1 || !key) return screen(chatId, cq.message?.message_id, "Provider বা customer key পাওয়া যায়নি। আবার শুরু করুন।");
      let reservedUsage: { success: boolean; access_type?: string; daily_limit?: number; used?: number; remaining?: number } | null = null;
      if (id === "reset" && String(chatId) !== String(ownerChatId ?? "")) {
        try {
          reservedUsage = await reserveResetDeviceUseForUser(String(user?.id ?? ""));
          if (!reservedUsage.success) return screen(chatId, cq.message?.message_id, reservedUsage.reason === "no_access" ? "🔒 Reset access নেই। License redeem করুন অথবা Reseller activate করুন।" : "⛔ আজকের Reset limit শেষ। " + (reservedUsage.daily_limit ?? access.daily_limit) + " বার/দিন limit বাংলাদেশ সময় রাত ১২টায় আবার শুরু হবে।");
        } catch (error) {
          console.error("Telegram reset daily limit check failed", error);
          return screen(chatId, cq.message?.message_id, "❌ Daily reset limit যাচাই করা যায়নি। নিরাপত্তার জন্য Reset বন্ধ রাখা হয়েছে।");
        }
      }
      try {
        const result = await supplierResetDevices(id === "check" ? "check_key" : "reset_key", providerId, key);
        const status = String(result.status ?? (result.success === true ? "success" : "response"));
        const message = String(result.msg ?? result.message ?? result.error ?? "Supplier response received");
        if (id === "reset" && (result.success === false || ["error", "failed", "fail"].includes(status.toLowerCase()))) {
          throw new Error(message || "Supplier rejected the reset");
        }
        if (id === "reset") await setState(chatId, "");
        return screen(chatId, cq.message?.message_id, (status.toLowerCase() === "success" ? "✅" : "ℹ️") + " <b>" + (id === "check" ? "Device Check Result" : "Reset Devices Result") + "</b>\n\nProvider: <b>" + esc(current.data?.reset_provider_name ?? providerId) + "</b>\nStatus: <b>" + esc(status) + "</b>\n" + esc(message), id === "check" ? {
          inline_keyboard: [[premiumButton({ text: "♻️ Reset Devices", callback_data: "resetdevices:reset" }, "success")], [premiumButton({ text: "❌ Cancel", callback_data: "resetdevices:cancel" }, "danger")]],
        } : { inline_keyboard: [[premiumButton({ text: "⬅️ Main Menu", callback_data: "menu:home" }, "primary")]] });
      } catch (error) {
        if (id === "reset" && reservedUsage?.success && user?.id) {
          try { await refundResetDeviceUseForUser(String(user.id)); } catch (refundError) { console.error("Telegram reset quota refund failed", refundError); }
        }
        console.error("Telegram reset devices supplier request failed", error);
        return screen(chatId, cq.message?.message_id, "❌ Supplier request failed: " + esc(error instanceof Error ? error.message : "Unknown error") + (id === "reset" ? "\nDaily quota ফেরত দেওয়া হয়েছে।" : ""));
      }
    }
  }
  if (kind === "resetreq") {
    if (!ownerChatId || String(chatId) !== String(ownerChatId) || String(cq.from.id) !== String(ownerChatId)) return screen(chatId, cq.message?.message_id, "এই approval শুধু Bot Admin করতে পারবেন।");
    const approveMatch = id.match(/^approve_([0-9a-f-]{36})_(\d+)$/i);
    const rejectMatch = id.match(/^reject_([0-9a-f-]{36})$/i);
    const requestId = approveMatch?.[1] ?? rejectMatch?.[1];
    if (!requestId) return screen(chatId, cq.message?.message_id, "Invalid request.");
    const db = await admin();
    const { data: request, error } = await db.from("reset_device_requests").select("id,telegram_chat_id,status").eq("id", requestId).maybeSingle();
    if (error || !request || request.status !== "pending") return screen(chatId, cq.message?.message_id, "Request আগেই review হয়েছে বা পাওয়া যায়নি।");
    if (approveMatch) {
      const hours = Number(approveMatch[2]);
      const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
      const { error: grantError } = await db.from("reset_device_premium_users").upsert({
        telegram_chat_id: request.telegram_chat_id, expires_at: expiresAt,
      }, { onConflict: "telegram_chat_id" });
      if (grantError) return screen(chatId, cq.message?.message_id, "Access grant failed: " + esc(grantError.message));
      const { error: updateError } = await db.from("reset_device_requests").update({
        status: "approved", reviewed_at: new Date().toISOString(), expires_at: expiresAt,
      }).eq("id", requestId);
      if (updateError) return screen(chatId, cq.message?.message_id, "Request update failed: " + esc(updateError.message));
      await tg("sendMessage", { chat_id: request.telegram_chat_id, text: "✅ <b>Reset Devices Premium Access Approved</b>\n\nDuration: <b>" + hours + " hours</b>\nExpires: <b>" + new Date(expiresAt).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" }) + "</b>", parse_mode: "HTML" });
      return screen(chatId, cq.message?.message_id, "✅ Premium access approved for <code>" + request.telegram_chat_id + "</code> (" + hours + " hours).", { inline_keyboard: [] });
    }
    await db.from("reset_device_requests").update({ status: "rejected", reviewed_at: new Date().toISOString() }).eq("id", requestId);
    await tg("sendMessage", { chat_id: request.telegram_chat_id, text: "❌ আপনার Reset Devices Premium Access request reject করা হয়েছে।", parse_mode: "HTML" });
    return screen(chatId, cq.message?.message_id, "❌ Premium access request rejected.", { inline_keyboard: [] });
  }
  if (kind === "adminmaintenance") {
    if (!ownerChatId || String(chatId) !== String(ownerChatId)) return screen(chatId, cq.message?.message_id, "এই অপশনটি শুধু Bot Admin ব্যবহার করতে পারবেন।");
    if (id !== "on" && id !== "off") return screen(chatId, cq.message?.message_id, "Invalid maintenance action.");
    try {
      await setTelegramMaintenanceMode(id === "on");
      const enabled = id === "on";
      return screen(chatId, cq.message?.message_id, "👑 <b>Panel Bazar Admin</b>\n\nTelegram Maintenance Mode: <b>" + (enabled ? "ON 🛠️" : "OFF ✅") + "</b>\n\n" + (enabled ? "সাধারণ ব্যবহারকারীরা এখন maintenance notice দেখবেন।" : "Telegram Bot আবার ব্যবহার করার জন্য চালু হয়েছে।"), {
        inline_keyboard: [
          [{ text: enabled ? "🟢 Turn Maintenance OFF" : "🛠️ Turn Maintenance ON", callback_data: enabled ? "adminmaintenance:off" : "adminmaintenance:on" }],
          [{ text: "🎟️ Create Redeem Code", callback_data: "adminredeem:create" }],
        ],
      });
    } catch (error) {
      console.error("Telegram maintenance toggle failed", error);
      return screen(chatId, cq.message?.message_id, "❌ Maintenance setting update করা যায়নি। আবার চেষ্টা করুন।");
    }
  }
  if (String(chatId) !== String(ownerChatId) && maintenanceOn) {
    return screen(chatId, cq.message?.message_id, telegramMaintenanceNotice());
  }


  if (kind === "resetaccess") {
    if (!ownerChatId || String(chatId) !== String(ownerChatId)) return screen(chatId, cq.message?.message_id, "শুধু Bot Admin এই অপশন ব্যবহার করতে পারবেন।");
    const db = await admin();
    if (id === "menu") return screen(chatId, cq.message?.message_id, "👑 <b>Reset Access User</b>\n\nReset Devices Premium access পরিচালনা করুন।", { inline_keyboard: [
      [{ text: "➕ Add User", callback_data: "resetaccess:add" }],
      [{ text: "➖ Remove User", callback_data: "resetaccess:remove" }],
      [{ text: "⏳ Pending Requests", callback_data: "resetaccess:pending" }],
      [{ text: "👥 Active Users", callback_data: "resetaccess:users" }],
      [{ text: "⬅️ Admin Panel", callback_data: "resetaccess:back" }]
    ]});
    if (id === "back") return screen(chatId, cq.message?.message_id, "Admin Panel খুলতে /jan লিখুন।");
    if (id === "add") { await setState(chatId, "admin_reset_access_add_chat"); return screen(chatId, cq.message?.message_id, "যে Telegram Chat ID-কে access দেবেন সেটি লিখুন।\n/cancel দিয়ে বাতিল করুন।"); }
    if (id === "remove") { await setState(chatId, "admin_reset_access_remove_chat"); return screen(chatId, cq.message?.message_id, "যার access বন্ধ করবেন তার Telegram Chat ID লিখুন।\n/cancel দিয়ে বাতিল করুন।"); }
    if (id === "pending") {
      const {data,error}=await db.from("reset_device_requests").select("id,telegram_chat_id,telegram_username,first_name").eq("status","pending").order("requested_at").limit(20);
      if(error) return screen(chatId,cq.message?.message_id,"Request load হয়নি: "+esc(error.message));
      const rows=(data||[]).map((r:any)=>[{text:"👤 "+String(r.first_name||r.telegram_username||r.telegram_chat_id).slice(0,30)+" · "+r.telegram_chat_id,callback_data:"resetaccess:req_"+r.id}]);
      rows.push([{text:"⬅️ Back",callback_data:"resetaccess:menu"}]);
      return screen(chatId,cq.message?.message_id,"⏳ <b>Pending Requests</b>\nএকটি request নির্বাচন করুন:",{inline_keyboard:rows});
    }
    if (id === "users") {
      const {data,error}=await db.from("reset_device_premium_users").select("telegram_chat_id,expires_at").gt("expires_at",new Date().toISOString()).order("expires_at").limit(30);
      if(error) return screen(chatId,cq.message?.message_id,"User list load হয়নি: "+esc(error.message));
      const lines=(data||[]).map((u:any)=>"• <code>"+esc(u.telegram_chat_id)+"</code> — "+esc(new Date(u.expires_at).toLocaleString("en-GB",{timeZone:"Asia/Dhaka"})));
      return screen(chatId,cq.message?.message_id,"👥 <b>Active Reset Access Users</b>\n\n"+(lines.join("\n")||"কোনো Active User নেই।"),{inline_keyboard:[[{text:"➖ Remove User",callback_data:"resetaccess:remove"}],[{text:"⬅️ Back",callback_data:"resetaccess:menu"}]]});
    }
    if (id.startsWith("req_")) {
      const requestId=id.slice(4);
      const {data:r}=await db.from("reset_device_requests").select("id,telegram_chat_id,telegram_username,first_name").eq("id",requestId).eq("status","pending").maybeSingle();
      if(!r) return screen(chatId,cq.message?.message_id,"Request পাওয়া যায়নি।");
      return screen(chatId,cq.message?.message_id,"👤 <b>Reset Access Request</b>\nName: "+esc(r.first_name||"—")+"\nUsername: @"+esc(r.telegram_username||"—")+"\nChat ID: <code>"+esc(r.telegram_chat_id)+"</code>",{inline_keyboard:[
        [{text:"1 Day",callback_data:"resetreq:approve_"+requestId+"_24"},{text:"7 Days",callback_data:"resetreq:approve_"+requestId+"_168"}],
        [{text:"15 Days",callback_data:"resetreq:approve_"+requestId+"_360"},{text:"30 Days",callback_data:"resetreq:approve_"+requestId+"_720"}],
        [{text:"❌ Reject",callback_data:"resetreq:reject_"+requestId}],
        [{text:"⬅️ Pending Requests",callback_data:"resetaccess:pending"}]
      ]});
    }
  }
  if (kind === "admincoupon") {
    if (!ownerChatId || String(chatId) !== String(ownerChatId)) return screen(chatId, cq.message?.message_id, "এই অপশনটি শুধু Bot Admin ব্যবহার করতে পারবেন।");
    if (id === "create") {
      await setState(chatId, "admin_coupon_code");
      return screen(chatId, cq.message?.message_id, "🏷️ <b>Create Discount Coupon</b>\n\nকুপন code লিখুন (৩–৪০ অক্ষর)। /cancel দিয়ে বাতিল করতে পারবেন।");
    }
    if (id === "type_percent" || id === "type_fixed") {
      const stNow=await getState(chatId);
      if(stNow.state!=="admin_coupon_type")return screen(chatId,cq.message?.message_id,"Coupon creation session শেষ হয়েছে। /jan দিয়ে আবার শুরু করুন।");
      const type=id==="type_percent"?"percent":"fixed";
      await setState(chatId,"admin_coupon_value",{...stNow.data,coupon_type:type});
      return screen(chatId,cq.message?.message_id,type==="percent"?"কত percent discount? (1–100)":"কত টাকা discount?");
    }
  }

  if (kind === "adminredeem") {
    if (!ownerChatId || String(chatId) !== String(ownerChatId)) return screen(chatId, cq.message?.message_id, "এই অপশনটি শুধু Bot Admin ব্যবহার করতে পারবেন।");
    if (id === "create") {
      await setState(chatId, "admin_redeem_amount");
      return screen(chatId, cq.message?.message_id, "🎟️ <b>Create Redeem Code</b>\n\nকত টাকার কোড তৈরি করবেন? উদাহরণ: 10, 20, 30। বাতিল করতে /cancel লিখুন।");
    }
  }
  if ((kind === "supportreply" || kind === "supportclose") && String(chatId) === String(ownerChatId)) {
    const db = await admin();
    const { data: ticket } = await db.from("support_tickets").select("id,user_id,subject,telegram_chat_id,status").eq("id", id).eq("status", "open").maybeSingle();
    if (!ticket) return screen(chatId, cq.message?.message_id, "টিকিটটি আগেই বন্ধ হয়েছে বা পাওয়া যায়নি।");
    if (kind === "supportreply") {
      await setState(chatId, "admin_support_reply", { support_ticket_id: ticket.id });
      return screen(chatId, cq.message?.message_id, `↩️ <b>Reply লিখুন</b>\nTicket: <code>${shortTicketId(ticket.id)}</code>\nUser: <code>${esc(ticket.user_id)}</code>\n\nএখন আপনার উত্তর পাঠান। বাতিল করতে /cancel লিখুন।`);
    }
    await db.from("support_tickets").update({ status: "resolved", updated_at: new Date().toISOString() }).eq("id", ticket.id);
    const { data: link } = await db.from("telegram_links").select("telegram_chat_id").eq("user_id", ticket.user_id).maybeSingle();
    const customerChat = ticket.telegram_chat_id ?? link?.telegram_chat_id;
    if (customerChat) await send(Number(customerChat), `✅ আপনার Support Ticket <code>${shortTicketId(ticket.id)}</code> admin বন্ধ করেছেন। প্রয়োজন হলে নতুন টিকিট খুলুন।`);
    return screen(chatId, cq.message?.message_id, `✅ <b>Ticket resolved</b>\n<code>${shortTicketId(ticket.id)}</code>`);
  }
  if (kind === "linkchoice") {
    const st = await getState(chatId);
    if (id === "existing") {
      const { data: linked } = await (await admin()).from("telegram_links").select("telegram_user_id").eq("telegram_user_id", cq.from.id).maybeSingle();
      if (linked) return screen(chatId, cq.message?.message_id, "আপনার Telegram account ইতিমধ্যে website account-এর সঙ্গে linked আছে। Main Menu-তেই Unlink option পাবেন।", await mainMenuForTelegramUser(cq.from.id));
      await setState(chatId, "login_email");
      return screen(chatId, cq.message?.message_id, "🔗 <b>I Already Have an Account</b>\n\nআপনার website account-এর registered email দিন। Verification code দিয়ে account ownership নিশ্চিত হলে আগের মতো account linking process শুরু হবে।", { inline_keyboard: [[{ text: "❌ Cancel", callback_data: "menu:home" }]] });
    }
    if (id === "create") return screen(chatId, cq.message?.message_id, "🆕 <b>Create New Website Account</b>\n\nনিচের বাটনে panelbazarbd.shop-এ নতুন account তৈরি করুন।", {
      inline_keyboard: [[{ text: "🆕 Create New Account", url: SITE_URL + "/auth?mode=register" }], [{ text: "⬅️ Back", callback_data: "menu:link_account" }]],
    });
  }
  if (kind === "guest") {
    const st = await getState(chatId);
    if (id === "login") {
      await setState(chatId, "login_email");
      return screen(chatId, cq.message?.message_id, "ওয়েবসাইটে নিবন্ধিত <b>Email address</b> লিখুন। আপনার ইমেইলে verification code পাঠানো হবে:");
    }
    if (id === "register") return screen(chatId, cq.message?.message_id, "নিচের বাটনে ওয়েবসাইটে অ্যাকাউন্ট খুলুন, তারপর এখানে ফিরে 🔐 LOGIN করুন।", {
      inline_keyboard: [[{ text: "🆕 Create account", url: `${SITE_URL}/auth?mode=register` }]],
    });
  }
  if (kind === "unlinkconfirm") {
    const [decision, ownerId] = id.split("_");
    if (String(cq.from.id) !== ownerId) return screen(chatId, cq.message?.message_id, "এই confirmation শুধু যে account থেকে unlink শুরু হয়েছে সেই Telegram user ব্যবহার করতে পারবেন।");
    if (decision !== "yes") return screen(chatId, cq.message?.message_id, "✅ বাতিল করা হয়েছে। আপনার website account আগের মতো linked আছে।", await mainMenuForTelegramUser(cq.from.id));
    const db = await admin();
    const { data: link } = await db.from("telegram_links").select("telegram_user_id").eq("telegram_user_id", cq.from.id).maybeSingle();
    if (!link) return screen(chatId, cq.message?.message_id, "এই Telegram account-এর সঙ্গে কোনো website account linked নেই।", GUEST_AUTH);
    const { error: unlinkError } = await db.rpc("bot_unlink_telegram_account", { p_telegram_user_id: cq.from.id }).maybeSingle();
    if (unlinkError) {
      console.error("Telegram account unlink failed", unlinkError);
      const message = String(unlinkError.message ?? "").includes("SPLIT_METADATA_MISSING")
        ? "⚠️ এই account-এর মূল balance ratio সংরক্ষিত নেই। ভুলভাবে টাকা ভাগ না করার জন্য unlink বন্ধ রাখা হয়েছে। Admin Support-এ যোগাযোগ করুন।"
        : "❌ নিরাপদে unlink করা যায়নি। কোনো balance পরিবর্তন করা হয়নি। Support-এ যোগাযোগ করুন।";
      return screen(chatId, cq.message?.message_id, message, await mainMenuForTelegramUser(cq.from.id));
    }
    invalidateTelegramIdentity(cq.from.id);
    await setState(chatId, "", { recent_bot_message_ids: [] });
    await screen(chatId, cq.message?.message_id, "✅ <b>Website Successfully Unlinked</b>", await mainMenuForTelegramUser(cq.from.id));
    return handleUpdate({ message: { text: "/start", chat: { id: chatId }, from: cq.from } });
  }
  if (!user) return welcome(chatId, null, undefined, cq.from.id);
  const db = await admin();
  if (kind === "couponapply" && id) {
    await setState(chatId, "telegram_coupon_code", { package_id: id, user_id: user.id });
    return screen(chatId, cq.message?.message_id, "🎟️ <b>Apply Discount Coupon</b>\n\nআপনার coupon code লিখে পাঠান। বাতিল করতে /cancel লিখুন।", { inline_keyboard: [] });
  }
  if (kind === "couponremove" && id) {
    const current = await getState(chatId);
    if (current.data?.user_id === user.id && current.data?.package_id === id) await setState(chatId, "");
    return screen(chatId, cq.message?.message_id, "Coupon remove করা হয়েছে।", {
      inline_keyboard: [[{ text: "↩️ Back to Package", callback_data: "k:" + id }], [{ text: "🏠 Main Menu", callback_data: "menu:home" }]],
    });
  }
  if (kind === "menu") {
    if (id === "products") return showProducts(chatId, cq.message?.message_id);
    if (id === "wallet") return showWallet(chatId, user, cq.message?.message_id);
    if (id === "fund") return showFundAmounts(chatId, user, "", cq.message?.message_id);
    if (id === "redeem") {
      await setState(chatId, "redeem_code", { redeem_user_id: user.id });
      return screen(chatId, cq.message?.message_id, "🎟️ <b>Redeem Code</b>\n\nআপনার code লিখে পাঠান। কোডটি Website বা Telegram—যেকোনো এক জায়গায় রিডিম করা যাবে, কিন্তু একবারের বেশি নয়। বাতিল করতে /cancel লিখুন।");
    }
    if (id === "link_account") {
      const { data: linked } = await db.from("telegram_links").select("telegram_user_id").eq("telegram_user_id", cq.from.id).maybeSingle();
      if (linked) return screen(chatId, cq.message?.message_id, "আপনার website account ইতিমধ্যে linked আছে। Unlink করতে Main Menu-র Unlink Website Account বাটন ব্যবহার করুন।", await mainMenuForTelegramUser(cq.from.id));
      return screen(chatId, cq.message?.message_id, "🔗 <b>Linked Website Account</b>\n\nআপনি কী করতে চান?", {
        inline_keyboard: [
          [{ text: "🔐 I Already Have an Account", callback_data: "linkchoice:existing" }],
          [{ text: "🆕 Create New Account", callback_data: "linkchoice:create" }],
          [{ text: "❌ Cancel", callback_data: "menu:home" }],
        ],
      });
    }
    if (id.startsWith("fundmethod-")) return showFundAmounts(chatId, user, id.endsWith("bkash") ? "bKash / UddoktaPay" : id.endsWith("nagad") ? "Nagad / UddoktaPay" : "UddoktaPay", cq.message?.message_id);
    if (id === "orders") return showOrders(chatId, user, false, cq.message?.message_id);
    if (id === "keys") return showOrders(chatId, user, true, cq.message?.message_id);
    if (id === "talkai") {
      await setState(chatId, "telegram_ai_intro", { ai_history: [] });
      return screen(chatId, cq.message?.message_id,
        "🤖 <b>◈ TALK TO AI • 24/7 HELP ◈</b>\n━━━━━━━━━━━━━━━━━━\nHi! I'm your 24/7 store assistant. I can help with products, prices, stock, orders, resets &amp; payments.\n\n🎙️ Tap below and send your question by Voice or Text!",
        { inline_keyboard: [[premiumButton({ text: "🤖 Talk to AI", callback_data: "menu:aiopen" }, "success")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
    }
    if (id === "aiopen") {
      await setState(chatId, "telegram_ai_chat", { ai_history: [] });
      return screen(chatId, cq.message?.message_id,
        "🤖 <b>◈ AI ASSISTANT LIVE ◈</b>\n━━━━━━━━━━━━━━━━━━\n🎙️ I'm listening! Send your question by Voice or Text anytime.\n\n🤖 <b>◈ AI ASSISTANT LIVE ◈</b>\n━━━━━━━━━━━━━━━━━━\n🎙️ আমি শুনছি! যেকোনো সময় আপনার প্রশ্ন Text অথবা Voice Message-এ পাঠান।",
        { inline_keyboard: [[premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
    }
    if (id === "support") return showSupport(chatId, cq.message?.message_id);
    if (id === "reseller") {
      const active = Boolean(user.is_pro_reseller);
      const balance = Number(user.balance ?? 0);
      const short = Math.max(0, 500 - balance);
      const resellerText = active
        ? `🏪 <b>PRO RESELLER DASHBOARD</b>\n\n✅ Status: <b>ACTIVE & VERIFIED</b>\n💰 Wallet balance: <b>${tk(balance)}</b>\n\nআপনার Pro Reseller membership স্থায়ীভাবে চালু আছে। কোনো ১৫ দিনের Cycle বা পুনরায় activation fee নেই।`
        : `🏪 <b>PRO RESELLER DASHBOARD</b>\n\n💳 Minimum Wallet Balance: <b>৳৫০০</b>\n💸 One-time Activation Fee: <b>৳১০০</b>\n💰 আপনার Wallet: <b>${tk(balance)}</b>\n\n${short === 0 ? "আপনি এখন Verify করে Pro Reseller চালু করতে পারবেন। ৳১০০ fee কাটার পর ৳৪০০ থাকবে (ঠিক ৳৫০০ থাকলে)।" : `আরও <b>${tk(short)}</b> Wallet-এ যোগ করুন, তারপর Verify করুন।`}`;
      const buttons: any[] = [];
      if (!active && balance >= 500) buttons.push([premiumButton({ text: "✅ Verify & Activate Pro — ৳১০০", callback_data: "reseller:activate" }, "success")]);
      if (!active && balance < 500) buttons.push([premiumButton({ text: "💳 Add Balance", callback_data: "menu:fund" }, "primary")]);
      buttons.push([premiumButton({ text: "⬅️ Back to Main Menu", callback_data: "menu:home" }, "primary")]);
      return screen(chatId, cq.message?.message_id, resellerText, { inline_keyboard: buttons });
    }
    if (id === "referral") {
      const { data: telegramAccount } = await db.from("telegram_accounts")
        .select("telegram_user_id").eq("telegram_user_id", cq.from.id).maybeSingle();
      const { count: referralCountRaw, error } = await db.from("telegram_referrals")
        .select("id", { count: "exact", head: true }).eq("referrer_telegram_user_id", cq.from.id);
      const referralCount = error ? 0 : (referralCountRaw ?? 0);
      let { data: referralCodeRow } = await db.from("telegram_referral_codes")
        .select("referral_code").eq("telegram_user_id", cq.from.id).maybeSingle();
      if (!referralCodeRow?.referral_code) {
        for (let attempt = 0; attempt < 5 && !referralCodeRow?.referral_code; attempt++) {
          const code = String(Math.floor(10_000_000 + Math.random() * 90_000_000));
          const { data: inserted } = await db.from("telegram_referral_codes")
            .insert({ telegram_user_id: cq.from.id, referral_code: code })
            .select("referral_code").maybeSingle();
          if (inserted?.referral_code) referralCodeRow = inserted;
          else {
            const { data: existing } = await db.from("telegram_referral_codes")
              .select("referral_code").eq("telegram_user_id", cq.from.id).maybeSingle();
            if (existing?.referral_code) referralCodeRow = existing;
          }
        }
      }
      const referralCode = referralCodeRow?.referral_code ?? String(cq.from.id);
      const referralLink = `https://t.me/${"panelbazarbd_bot"}?start=ref_${referralCode}`;
      const text = `🤝 <b>TELEGRAM REFERRAL PROGRAM</b>\n\n🎁 প্রতি সফল Telegram referral-এ reward: <b>৳২.৫০</b>\n👥 Successful Telegram referrals: <b>${referralCount}</b>\n\n🔗 <b>আপনার Telegram referral link:</b>\n${esc(referralLink)}\n\nবন্ধুকে এই link দিন। সে Start চাপার পর <b>📱 SHARE MY NUMBER</b> করলে আপনার balance-এ <b>৳২.৫০</b> যোগ হবে।\n\nএই referral system website referral থেকে সম্পূর্ণ আলাদা।`;
      return screen(chatId, cq.message?.message_id, text, { inline_keyboard: [[{ text: "⬅️ Back to Main Menu", callback_data: "menu:home" }]] });
    }
    if (id === "supportticket") {
      await setState(chatId, "support_ticket_details", { support_user_id: user.id, support_message_id: cq.message?.message_id });
      return screen(chatId, cq.message?.message_id, "🎫 <b>OPEN SUPPORT TICKET</b>\n\nআপনার সমস্যার বিস্তারিত লিখে পাঠান। সম্ভব হলে একই মেসেজে photo/screenshot যোগ করুন। শুধু text বা photo caption-সহ photo পাঠালেও হবে।\n\nCancel করতে /cancel লিখুন।", { inline_keyboard: [[{ text: "❌ Cancel", callback_data: "menu:support" }]] });
    }
    if (id === "logout") {
      const { data: link } = await db.from("telegram_links").select("telegram_user_id").eq("telegram_user_id", cq.from.id).maybeSingle();
      if (!link) return screen(chatId, cq.message?.message_id, "আপনার Telegram account কোনো website account-এর সঙ্গে linked নেই।", GUEST_AUTH);
      return screen(chatId, cq.message?.message_id, "⚠️ <b>Unlink Website Account?</b>\n\nআপনি কি নিশ্চিত যে Telegram-এর সঙ্গে যুক্ত website account আনলিঙ্ক করতে চান? Confirm না করা পর্যন্ত account unlink হবে না।", {
        inline_keyboard: [
          [{ text: "✅ Confirm Unlink", callback_data: `unlinkconfirm:yes_${cq.from.id}` }],
          [{ text: "❌ Cancel / Keep Linked", callback_data: `unlinkconfirm:no_${cq.from.id}` }],
        ],
      });
    }
    if (id === "profile") {
      const [ordersResult, spentResult, referralResult] = await Promise.all([
        db.from("orders").select("id", { count: "exact", head: true }).eq("user_id", user.id),
        db.from("orders").select("total").eq("user_id", user.id).in("status", ["completed", "delivered", "success"]),
        db.from("referrals").select("id", { count: "exact", head: true }).eq("referrer_id", user.id),
      ]);
      const orderCount = ordersResult.count ?? 0;
      const spent = (spentResult.data ?? []).reduce((sum: number, row: any) => sum + Number(row.total ?? 0), 0);
      const joined = user.created_at ? new Date(user.created_at).toLocaleString("sv-SE", { timeZone: "Asia/Dhaka" }).replace("T", " ") : "—";
      const account = user.is_admin ? "👑 Admin"
        : user.is_pro_reseller ? `🏪 Pro Reseller${user.pro_reseller_verified ? " · Verified" : ""}`
        : user.is_reseller ? "🤝 Reseller" : "🧑‍💼 Regular";
      const profileText = `👤 ━━ <b>YOUR PROFILE</b> ━━ 👤\n\n🆔 User ID: <code>${cq.from.id}</code>\n📛 Name: ${esc(user.name || user.username || "—")}\n📧 Email: ${esc(user.email || "Not added")}\n📱 Number: ${esc(user.phone || "Not added")}\n👑 Account: <b>${esc(account)}</b>\n\n💰 ━ <b>Balance</b> ━\n   💳 Current: ${dualMoney(user.balance)}\n\n📊 ━ <b>Statistics</b> ━\n   📦 Orders: ${orderCount}\n   💸 Spent: ${dualMoney(spent)}\n   👥 Referrals: ${referralResult.count ?? 0}\n\n📅 Joined: ${joined}`;
      const profileKeyboard = [
        [{ text: "⬅️ Back to Main Menu", callback_data: "menu:home" }],
      ];
      if (user.avatar_url) {
        const photoResult = await tg("sendPhoto", {
          chat_id: chatId, photo: user.avatar_url, caption: profileText, parse_mode: "HTML",
          reply_markup: { inline_keyboard: profileKeyboard },
        });
        if (photoResult?.ok) {
          const photoMessageId = photoResult.result?.message_id;
          if (typeof photoMessageId === "number") void trackRecentBotMessage(chatId, photoMessageId);
          if (typeof cq.message?.message_id === "number") void tg("deleteMessage", { chat_id: chatId, message_id: cq.message.message_id }).catch(() => undefined);
          return photoResult;
        }
      }
      return screen(chatId, cq.message?.message_id, profileText, { inline_keyboard: profileKeyboard });
    }
    if (id === "home") {
      if (Array.isArray(cq.message?.photo) && typeof cq.message?.message_id === "number") {
        await tg("deleteMessage", { chat_id: chatId, message_id: cq.message.message_id });
        return welcome(chatId, user, undefined, cq.from.id);
      }
      return welcome(chatId, user, cq.message?.message_id, cq.from.id);
    }
  }
  if (kind === "reseller" && id === "activate") {
    const { data: freshProfile, error: profileError } = await db.from("profiles")
      .select("id,balance,is_pro_reseller")
      .eq("id", user.id).maybeSingle();
    if (profileError || !freshProfile) return screen(chatId, cq.message?.message_id, "❌ Account তথ্য যাচাই করা যায়নি। আবার চেষ্টা করুন।");
    if (freshProfile.is_pro_reseller) {
      invalidateTelegramIdentity(cq.from.id);
      return screen(chatId, cq.message?.message_id, "✅ <b>Pro Reseller আগেই Active</b>\n\nআপনার Pro Reseller Verified আছে।", {
        inline_keyboard: [[premiumButton({ text: "🏪 Pro Reseller Dashboard", callback_data: "menu:reseller" }, "success")], [premiumButton({ text: "⬅️ Main Menu", callback_data: "menu:home" }, "primary")]],
      });
    }
    if (Number(freshProfile.balance ?? 0) < 500) return screen(chatId, cq.message?.message_id, `❌ Pro Activation-এর জন্য Wallet-এ ৳৫০০ থাকতে হবে। আরও ${tk(500 - Number(freshProfile.balance ?? 0))} যোগ করুন।`, {
      inline_keyboard: [[premiumButton({ text: "💳 Add Balance", callback_data: "menu:fund" }, "primary")], [premiumButton({ text: "⬅️ Back", callback_data: "menu:reseller" }, "primary")]],
    });
    const { data: result, error } = await db.rpc("verify_pro_reseller_from_telegram", {
      p_telegram_user_id: cq.from.id,
      p_user_id: user.id,
    });
    if (error) {
      console.error("Telegram Pro reseller activation failed", error);
      return screen(chatId, cq.message?.message_id, "❌ Pro Activation সম্পন্ন হয়নি। Support-এ যোগাযোগ করুন।", {
        inline_keyboard: [[premiumButton({ text: "🏪 Check Pro Status", callback_data: "menu:reseller" }, "primary")], [premiumButton({ text: "💬 Support", callback_data: "menu:support" }, "primary")]],
      });
    }
    invalidateTelegramIdentity(cq.from.id);
    if (result?.status === "ACTIVATED") {
      return screen(chatId, cq.message?.message_id, `🎉 <b>PRO RESELLER ACTIVATED!</b>\n\n✅ Status: <b>ACTIVE & VERIFIED</b>\n💸 One-time Activation Fee: <b>৳১০০</b>\n💰 Remaining Wallet: <b>${tk(Number(result.balance ?? 0))}</b>\n\nআপনার Pro Reseller সুবিধা এখন Website ও Telegram—দুই জায়গাতেই ব্যবহার করতে পারবেন। আর ১৫ দিনের Cycle বা পুনরায় ৳৫০০ Verify লাগবে না।`, {
        inline_keyboard: [[premiumButton({ text: "🏪 Pro Reseller Dashboard", callback_data: "menu:reseller" }, "success")], [premiumButton({ text: "🛍️ Shop Now", callback_data: "menu:products" }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]],
      });
    }
    if (result?.status === "SHORT") return screen(chatId, cq.message?.message_id, `Wallet-এ আরও ${tk(Number(result.short ?? 0))} যোগ করুন।`, { inline_keyboard: [[premiumButton({ text: "💳 Add Balance", callback_data: "menu:fund" }, "primary")]] });
    return screen(chatId, cq.message?.message_id, "আপনার Pro Reseller ইতিমধ্যে Active।", { inline_keyboard: [[premiumButton({ text: "🏪 Pro Reseller Dashboard", callback_data: "menu:reseller" }, "success")]] });
  }
  if (kind === "fundshort" && id) {
    return showFundAmounts(chatId, user, "", cq.message?.message_id);
  }
  if (kind === "fundmethod" && id) {
    if (id !== "bkash" && id !== "nagad") return screen(chatId, cq.message?.message_id, "সঠিক payment method নির্বাচন করুন।");
    return startManualTelegramDeposit(chatId, user, id, cq.message?.message_id);
  }
  if (kind === "fundamount" && id) {
    const match = /^(bkash|nagad)_(\d+(?:\.\d+)?)$/.exec(id);
    if (!match) return screen(chatId, cq.message?.message_id, "সঠিক Amount নির্বাচন করুন।");
    const st = await getState(chatId);
    if (String(st.data?.deposit_user_id ?? "") !== String(user.id) || String(st.data?.deposit_method ?? "") !== match[1]) {
      return screen(chatId, cq.message?.message_id, "Deposit session শেষ হয়েছে। আবার Add Balance থেকে শুরু করুন।");
    }
    return continueTelegramDepositWithAmount(chatId, Number(match[2]), cq.message?.message_id);
  }
  if (kind === "fundcustom" && id) {
    if (id !== "bkash" && id !== "nagad") return screen(chatId, cq.message?.message_id, "সঠিক payment method নির্বাচন করুন।");
    const st = await getState(chatId);
    if (String(st.data?.deposit_user_id ?? "") !== String(user.id) || String(st.data?.deposit_method ?? "") !== id) {
      return screen(chatId, cq.message?.message_id, "Deposit session শেষ হয়েছে। আবার Add Balance থেকে শুরু করুন।");
    }
    await setState(chatId, "telegram_deposit_amount", { ...st.data, deposit_amount: null });
    return screen(chatId, cq.message?.message_id, "✏️ আপনার Custom Amount লিখুন। সর্বনিম্ন ৳৫০ এবং সর্বোচ্চ ৳১,০০,০০০। ৳৫০-এর কম হলে Approve হবে না।\n\nবাতিল করতে /cancel লিখুন।");
  }
  if (kind === "fundpay" && id) {
    return showFundAmounts(chatId, user, "", cq.message?.message_id);
  }
    if (kind === "cat" && id) return showCategoryProducts(chatId, id, cq.message?.message_id);
  if (kind === "aik" && id) {
    const [{ data: pkg }, pricing, purchaseOff] = await Promise.all([
      db.from("product_packages").select("id,product_id,name,price,pro_reseller_price,products(name)").eq("id", id).eq("is_active", true).maybeSingle(),
      telegramPricingSettings(db),
      getPurchaseOffMode(),
    ]);
    if (!pkg) return screen(chatId, cq.message?.message_id, "এই প্যাকেজটি এখন পাওয়া যাচ্ছে না।", { inline_keyboard: [[premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
    const price = telegramEffectivePackagePrice(user, pkg, pricing);
    const productName = (pkg as any).products?.name ?? "Product";
    if (purchaseOff) return screen(chatId, cq.message?.message_id, `🛑 <b>Purchase সাময়িকভাবে বন্ধ আছে।</b>\n\n<b>${esc(productName)} — ${esc(pkg.name)}</b>\nদাম: <b>${price > 0 ? dualMoney(price) : "Price not set"}</b>`, { inline_keyboard: [[premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
    if (price <= 0) return screen(chatId, cq.message?.message_id, `এই প্যাকেজের দাম এখনো সেট করা নেই।\n\n<b>${esc(productName)} — ${esc(pkg.name)}</b>`, { inline_keyboard: [[premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
    return screen(chatId, cq.message?.message_id, `<b>${esc(productName)} — ${esc(pkg.name)}</b>\nদাম: <b>${dualMoney(price)}</b>\nব্যালেন্স: <b>${tk(Number(user.balance ?? 0))}</b>\n\nকেনাকাটা চালিয়ে যেতে Buy Now চাপুন।`, {
      inline_keyboard: [[premiumButton({ text: "Buy Now", callback_data: "b:" + pkg.id }, "success")]],
    });
  }
  if (kind === "p" && id) {
    const [{ data: p }, { data: pk }, { data: stock }, pricing] = await Promise.all([
      db.from("products").select("name,short_description,provider_name,provider_status,category_id,setup_tutorial_url").eq("id", id).maybeSingle(),
      db.from("product_packages").select("id,name,price,pro_reseller_price,provider_auto_api,provider_stock,provider_status,provider_product_id,provider_duration").eq("product_id", id).eq("is_active", true).order("sort_order"),
      db.rpc("package_stock", { p_product_id: id }),
      telegramPricingSettings(db),
    ]);
    const manualStock = new Map<string, number>((stock ?? []).map((row: any) => [String(row.package_id), Number(row.available ?? 0)]));
    const blockedProviderStates = new Set(["maintenance", "under_maintenance", "under maintenance", "out_of_stock", "sold_out", "unavailable"]);
    const localPackages = (pk ?? []).filter((pkg: any) => {
      if (Number(manualStock.get(String(pkg.id)) ?? 0) > 0) return true;
      const packageStatus = String(pkg.provider_status ?? "").trim().toLowerCase();
      const productStatus = String(p?.provider_status ?? "").trim().toLowerCase();
      // Supplier mapping (product ID + duration) is the source of truth.
      // Do not hide a mapped package just because the legacy provider_auto_api
      // toggle is false; checkout uses the same mapping for supplier fallback.
      const supplierReady = Boolean(pkg.provider_product_id && pkg.provider_duration
        && telegramEffectivePackagePrice(user, pkg, pricing) > 0
        && (pkg.provider_stock == null || Number(pkg.provider_stock) > 0));
      return supplierReady && !blockedProviderStates.has(packageStatus) && !blockedProviderStates.has(productStatus);
    });
    if (!localPackages.length) return screen(chatId, cq.message?.message_id, "এই প্রোডাক্টে কোনো প্যাকেজ নেই।", { inline_keyboard: [[premiumButton({ text: "⬅️ Back to Shop", callback_data: "menu:products" }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
    const tutorialUrl = safeTelegramUrl(p?.setup_tutorial_url);
    const rows: any[] = localPackages.map((pkg: any) => {
      const price = telegramEffectivePackagePrice(user, pkg, pricing);
      return [{ text: `🛒 ${pkg.name} · ${price > 0 ? dualMoney(price) : "Price not set"}`, style: "success", callback_data: `k:${pkg.id}` }];
    });
    rows.push([premiumButton({ text: "⬅️ Back to Shop", callback_data: "menu:products" }, "primary")]);
    rows.push([premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]);
    return screen(chatId, cq.message?.message_id, `<b>${esc(p?.name)}</b>\n${esc(p?.short_description ?? "")}\n\nDuration / Validity বেছে নিন:`, { inline_keyboard: rows });
  }
  if (kind === "k" && id) {
    const [{ data: k }, pricing, checkoutState, purchaseOff] = await Promise.all([
      db.from("product_packages").select("id,product_id,name,price,pro_reseller_price,products(name,setup_tutorial_url)").eq("id", id).maybeSingle(),
      telegramPricingSettings(db),
      getState(chatId),
      getPurchaseOffMode(),
    ]);
    if (!k) return screen(chatId, cq.message?.message_id, "প্যাকেজটি পাওয়া যায়নি।", { inline_keyboard: [[premiumButton({ text: "⬅️ Back to Shop", callback_data: "menu:products" }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
    const productId = String((k as any).product_id ?? "");
    const basePrice = telegramEffectivePackagePrice(user, k, pricing);
    const rows: any[] = [];
    if (!purchaseOff) {
      rows.push([premiumButton({ text: "✅ Buy Now", callback_data: `b:${k.id}` }, "success")]);
    }
    rows.push([premiumButton({ text: "🎟️ Apply Coupon", callback_data: `couponapply:${k.id}` }, "primary")]);
    rows.push([premiumButton({ text: "⬅️ Back to Product", callback_data: `p:${productId}` }, "primary")]);
    rows.push([premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]);
    const priceText = `দাম: <b>${basePrice > 0 ? dualMoney(basePrice) : "Price not set"}</b>`;
    const purchaseNotice = purchaseOff ? "\n\n🛑 <b>Purchase সাময়িকভাবে বন্ধ আছে।</b> Add Money/Deposit করা যাবে, কিন্তু এখন Buy Now করা যাবে না।" : "";
    return screen(chatId, cq.message?.message_id, `কিনবেন?\n<b>${esc(k.products?.name)} — ${esc(k.name)}</b>\n${priceText}\nব্যালেন্স: ${tk(user.balance)}${purchaseNotice}`, { inline_keyboard: rows });
  }
  if (kind === "b" && id) {
    const { data: pkg } = await db.from("product_packages").select("id,product_id,name,price,provider_auto_api,provider_product_id,provider_duration,provider_stock,products(name,provider_name,setup_tutorial_url)").eq("id", id).maybeSingle();
    if (!pkg) return screen(chatId, cq.message?.message_id, "প্যাকেজটি পাওয়া যায়নি।", { inline_keyboard: [[premiumButton({ text: "⬅️ Back to Shop", callback_data: "menu:products" }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
    if (await getPurchaseOffMode()) return screen(chatId, cq.message?.message_id, "🛑 <b>Purchase সাময়িকভাবে বন্ধ আছে।</b>\n\nAdd Money/Deposit চালু আছে। Purchase আবার চালু হলে Buy Now ব্যবহার করতে পারবেন।", { inline_keyboard: [[premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")], [premiumButton({ text: "💳 Add Money", callback_data: "menu:fund" }, "primary")]] });
    const checkoutState = await getState(chatId);
    const couponCode = checkoutState.state === "telegram_coupon_applied"
      && checkoutState.data?.user_id === user.id && checkoutState.data?.package_id === id
      ? String(checkoutState.data?.coupon_code ?? "") : "";
    const useSupplierApi = true;
    const orderSuccessKeyboard = { inline_keyboard: MENU.inline_keyboard };
    if (useSupplierApi) {
      const { data: freshProfile, error: balanceReadError } = await db.from("profiles").select("balance").eq("id", user.id).maybeSingle();
      if (balanceReadError || !freshProfile) {
        console.error("Telegram checkout balance lookup failed", balanceReadError);
        return screen(chatId, cq.message?.message_id, "আপনার ব্যালেন্স যাচাই করা যায়নি। কিছু টাকা কাটা হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।", { inline_keyboard: [[{ text: "💳 Add Balance", callback_data: "menu:fund" }], [premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
      }
      const freshBalance = Number(freshProfile.balance ?? 0);
      const packagePrice = Number(pkg.price ?? 0);
      if (freshBalance < packagePrice) {
        const shortfall = Math.max(1, Math.ceil(packagePrice - freshBalance));
        return screen(chatId, cq.message?.message_id, `❌ আপনার অ্যাকাউন্টে পর্যাপ্ত ব্যালেন্স নেই।\nপ্রোডাক্টের দাম: ${tk(packagePrice)}\nআপনার ব্যালেন্স: ${tk(freshBalance)}\n\nঅনুগ্রহ করে আগে ব্যালেন্স Add করুন।`, { inline_keyboard: [[{ text: `➕ Add ${tk(shortfall)}`, callback_data: `fundshort:${shortfall}` }], [{ text: "💳 Add Fund options", callback_data: "menu:fund" }], [premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
      }
      const { data: result, error } = await db.functions.invoke("banti-telegram-checkout", { body: { package_id: id, user_id: user.id, idempotency_key: crypto.randomUUID(), ...(couponCode ? { coupon_code: couponCode } : {}) } });
      if (error || !result) {
        console.error("Telegram provider checkout failed", error);
        return screen(chatId, cq.message?.message_id, "অর্ডারের অবস্থা নিশ্চিত করা যায়নি। আবার Buy Now চাপার আগে My Order দেখুন বা Support-এ যোগাযোগ করুন।", { inline_keyboard: [[{ text: "🧾 My Order", callback_data: "menu:orders" }], [premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
      }
      if (result.status === "completed") {
        await setState(chatId, "");
        await preserveOrderMessage(chatId, cq.message?.message_id);
        await notifyOwner(`🛒 Telegram auto-delivery\nUser: <b>${esc(user.username || user.email)}</b>\n${esc(result.product_name || pkg.name)}\n${tk(Number(result.total ?? pkg.price))} · Order #${String(result.order_id).slice(0, 8)}`);
        const keys = Array.isArray(result.keys) ? result.keys : [];
        const successKeyboard = {
          inline_keyboard: [[{ text: "🏠 Main Menu", callback_data: "menu:home" }]],
        };
        const orderMessage = await send(chatId, `✅ <b>অর্ডার সফল!</b>\n━━━━━━━━━━━━━━━━━━\n📦 ${esc(result.product_name || pkg.name)}\n\n🔑 <b>আপনার Key</b>\n<code>${esc(keys.join("\n"))}</code>\n\n🧾 Order #${String(result.order_id).slice(0, 8)}\n\nএই Key মেসেজটি আলাদা করে রাখা হয়েছে—পরেরবার /start দিলেও এটি মুছে যাবে না।`, successKeyboard, false);
        const orderMessageId = orderMessage?.result?.message_id;
        if (typeof orderMessageId === "number") await preserveOrderMessage(chatId, orderMessageId);
        return orderMessage;
      }
      if (result.status === "purchase_off") {
        return screen(chatId, cq.message?.message_id, "🛑 <b>Purchase সাময়িকভাবে বন্ধ আছে।</b>\n\nAdd Money/Deposit করা যাবে, কিন্তু এখন অর্ডার নেওয়া হচ্ছে না।", { inline_keyboard: [[premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
      }
      if (result.status === "coupon_error") {
        const message = String(result.error ?? result.message ?? "COUPON_INVALID");
        return screen(chatId, cq.message?.message_id, "❌ " + telegramCouponErrorText(message), {
          inline_keyboard: [[{ text: "🎟️ Re-enter Coupon", callback_data: "couponapply:" + id }], [premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")]],
        });
      }
      if (result.status === "failed") {
        return screen(chatId, cq.message?.message_id, `❌ ${esc(result.message || "অর্ডার সম্পন্ন হয়নি। টাকা ফেরত দেওয়া হয়েছে।")}`, { inline_keyboard: [[premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
      }
      if (result.status === "unavailable") {
        return screen(chatId, cq.message?.message_id, `⚠️ ${esc(result.message || "এই প্যাকেজটি আপাতত পাওয়া যাচ্ছে না।")}`, { inline_keyboard: [[premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
      }
      if (result.error === "INSUFFICIENT_BALANCE") {
        const shortfall = Math.max(1, Math.ceil(Number(pkg.price) - Number(user.balance ?? 0)));
        return screen(chatId, cq.message?.message_id, `❌ ব্যালেন্স যথেষ্ট নয়।\nপ্রয়োজন: ${tk(pkg.price)}\nআপনার ব্যালেন্স: ${tk(user.balance)}\n\nAdd Fund amount: ${tk(shortfall)}`, { inline_keyboard: [[{ text: `➕ Add ${tk(shortfall)}`, callback_data: `fundshort:${shortfall}` }], [{ text: "💳 Add Fund options", callback_data: "menu:fund" }], [premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
      }
      return screen(chatId, cq.message?.message_id, `⏳ ${esc(result.message || "অর্ডার প্রসেস হচ্ছে। আবার অর্ডার করবেন না; সাপোর্টে যোগাযোগ করুন।")}\nOrder #${String(result.order_id || "").slice(0, 8)}`, { inline_keyboard: [[{ text: "🧾 My Order", callback_data: "menu:orders" }], [premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
    }
    const { data: freshLocalProfile, error: localBalanceReadError } = await db.from("profiles").select("balance").eq("id", user.id).maybeSingle();
    if (localBalanceReadError || !freshLocalProfile) {
      console.error("Telegram local checkout balance lookup failed", localBalanceReadError);
      return screen(chatId, cq.message?.message_id, "আপনার ব্যালেন্স যাচাই করা যায়নি। কিছু টাকা কাটা হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।", { inline_keyboard: [[{ text: "💳 Add Balance", callback_data: "menu:fund" }], [premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
    }
    const freshLocalBalance = Number(freshLocalProfile.balance ?? 0);
    const localPackagePrice = Number(pkg.price ?? 0);
    if (freshLocalBalance < localPackagePrice) {
      const shortfall = Math.max(1, Math.ceil(localPackagePrice - freshLocalBalance));
      return screen(chatId, cq.message?.message_id, `❌ আপনার অ্যাকাউন্টে পর্যাপ্ত ব্যালেন্স নেই।\nপ্রোডাক্টের দাম: ${tk(localPackagePrice)}\nআপনার ব্যালেন্স: ${tk(freshLocalBalance)}\n\nঅনুগ্রহ করে আগে ব্যালেন্স Add করুন।`, { inline_keyboard: [[{ text: `➕ Add ${tk(shortfall)}`, callback_data: `fundshort:${shortfall}` }], [{ text: "💳 Add Fund options", callback_data: "menu:fund" }], [premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
    }
    const { data: oid, error } = await db.rpc("bot_purchase_package", { p_user_id: user.id, p_package_id: id });
    if (error) {
      if (error.message.includes("INSUFFICIENT")) {
        const shortfall = Math.max(1, Math.ceil(Number(pkg.price ?? 100) - Number(user.balance ?? 0)));
        return screen(chatId, cq.message?.message_id, `❌ ব্যালেন্স যথেষ্ট নয়।\nপ্রয়োজন: ${tk(pkg.price ?? 0)}\nআপনার ব্যালেন্স: ${tk(user.balance)}\n\nAdd Fund amount: ${tk(shortfall)}`, {
          inline_keyboard: [[{ text: `➕ Add ${tk(shortfall)}`, callback_data: `fundshort:${shortfall}` }], [{ text: "💳 Add Fund options", callback_data: "menu:fund" }], [premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")]],
        });
      }
      const msg = error.message.includes("NO_KEYS") ? "এই প্যাকেজের Key বর্তমানে শেষ।" : "❌ এই মুহূর্তে অর্ডার সম্পন্ন করা যায়নি।";
      return screen(chatId, cq.message?.message_id, msg, { inline_keyboard: [[premiumButton({ text: "⬅️ Back to Shop", callback_data: `p:${pkg.product_id}` }, "primary")], [premiumButton({ text: "🏠 Main Menu", callback_data: "menu:home" }, "primary")]] });
    }
    const { data: o } = await db.from("orders").select("*").eq("id", oid).maybeSingle();
    await preserveOrderMessage(chatId, cq.message?.message_id);
    await notifyOwner(`🛒 Telegram purchase\nUser: <b>${esc(user.username || user.email)}</b>\n${esc(o?.product_name)}\n${tk(o?.total ?? 0)} · Order #${String(oid).slice(0, 8)}`);
    const orderMessage = await send(chatId, `✅ <b>অর্ডার সফল!</b>\n━━━━━━━━━━━━━━━━━━\n📦 ${esc(o?.product_name || pkg.name)}\n\n🔑 <b>আপনার Key</b>\n<code>${esc(o?.delivered_key || "Key details দেখতে My Orders খুলুন")}</code>\n\n🧾 Order #${String(oid).slice(0, 8)}\n\nএই Key মেসেজটি আলাদা করে রাখা হয়েছে—পরেরবার /start দিলেও এটি মুছে যাবে না।`, orderSuccessKeyboard, false);
    const orderMessageId = orderMessage?.result?.message_id;
    if (typeof orderMessageId === "number") await preserveOrderMessage(chatId, orderMessageId);
    return orderMessage;
  }
}


/** Log end-to-end Telegram handler latency so slow options can be identified from Render logs. */
export async function handleUpdate(u: any) {
  const startedAt = Date.now();
  const updateKind = u?.callback_query
    ? "callback:" + String(u.callback_query.data ?? "").split(":")[0]
    : "message:" + String(u?.message?.text ?? "").trim().split(/\s+/)[0].slice(0, 24);
  try {
    return await handleUpdateInternal(u);
  } finally {
    console.info("[telegram-timing]", JSON.stringify({
      update: updateKind,
      duration_ms: Date.now() - startedAt,
    }));
  }
}

