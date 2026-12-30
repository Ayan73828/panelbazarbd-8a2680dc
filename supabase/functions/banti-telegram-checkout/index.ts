import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const headers = { "Content-Type": "application/json" };
function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers });
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return reply({ error: "POST required" }, 405);
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const apiKey = Deno.env.get("RESELLER_API_KEY") ?? Deno.env.get("BANTI_API_KEY") ?? "";
  if (!serviceKey || !supabaseUrl || !apiKey) return reply({ error: "Checkout not configured." }, 503);
  // Supabase gateway verifies the JWT because verify_jwt=true. Check its role rather
  // than comparing raw token strings, which can differ when Supabase mints compatibility JWTs.
  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\\s+/i, "");
  let callerRole = "";
  try {
    const encodedPayload = token.split(".")[1] ?? "";
    const normalizedPayload = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
    const paddedPayload = normalizedPayload + "=".repeat((4 - normalizedPayload.length % 4) % 4);
    callerRole = String(JSON.parse(atob(paddedPayload)).role ?? "");
  } catch {
    callerRole = "";
  }
  if (callerRole !== "service_role") return reply({ error: "Not authorized." }, 401);

  let body: { package_id?: unknown; user_id?: unknown; idempotency_key?: unknown; android_id?: unknown; coupon_code?: unknown };
  try { body = await req.json(); } catch { return reply({ error: "Invalid request." }, 400); }
  const packageId = typeof body.package_id === "string" ? body.package_id : "";
  const userId = typeof body.user_id === "string" ? body.user_id : "";
  const idempotencyKey = typeof body.idempotency_key === "string" ? body.idempotency_key : "";
  const androidId = typeof body.android_id === "string" ? body.android_id.trim() : "";
  const couponCode = typeof body.coupon_code === "string" ? body.coupon_code.trim().toUpperCase() : "";
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuid.test(packageId) || !uuid.test(userId) || idempotencyKey.length < 12 || idempotencyKey.length > 128)
    return reply({ error: "Invalid checkout details." }, 400);
  if (couponCode && !/^[A-Z0-9_-]{3,40}$/.test(couponCode))
    return reply({ status: "coupon_error", error: "COUPON_INVALID", message: "Coupon code সঠিক নয়।" }, 400);

  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: purchaseOff } = await db.from("site_settings").select("value").eq("key", "purchase_off").maybeSingle();
  if (String(purchaseOff?.value ?? "false").toLowerCase() === "true") {
    return reply({ status: "purchase_off", message: "Purchase সাময়িকভাবে বন্ধ আছে। Add Money/Deposit চালু আছে।" }, 409);
  }
  const { data: pkg, error: pkgError } = await db.from("product_packages")
    .select("id,name,price,pro_reseller_price,is_active,provider_product_id,provider_duration,provider_stock,provider_auto_api,provider_status,product_id,products!inner(name,is_active,provider_status)")
    .eq("id", packageId).eq("is_active", true).single();
  if (pkgError || !pkg || !pkg.products?.is_active || (Number(pkg.price) <= 0 && Number(pkg.pro_reseller_price ?? 0) <= 0))
    return reply({ status: "unavailable", message: "এই প্যাকেজটি পাওয়া যাচ্ছে না। টাকা কাটা হয়নি।" });


  // Prefer available manual keys. Use the supplier only if no manual key is available.
  const { data: manualResult, error: manualError } = await db.rpc("purchase_manual_keys_first_for_user", {
    p_package_id: packageId, p_user_id: userId, p_idempotency_key: idempotencyKey, p_quantity: 1, p_coupon_code: couponCode || null,
  });
  if (manualError) {
    const msg = String(manualError.message ?? "");
    if (msg.includes("INSUFFICIENT_BALANCE")) return reply({ status: "insufficient_balance", error: "INSUFFICIENT_BALANCE" });
    if (msg.includes("COUPON")) return reply({ status: "coupon_error", error: msg, message: "Coupon code আর প্রযোজ্য নয়। নতুন করে যাচাই করুন।" }, 400);
    console.error("Telegram manual key checkout failed", manualError);
    return reply({ status: "unavailable", message: "ম্যানুয়াল Key যাচাই করা যায়নি। টাকা কাটা হয়নি।" });
  }
  if (manualResult?.source === "manual") {
    const { data: order } = await db.from("orders").select("product_name,total,delivered_key").eq("id", manualResult.order_id).maybeSingle();
    return reply({ order_id: manualResult.order_id, status: "completed", delivery_source: "manual",
      product_name: order?.product_name ?? pkg.name, total: order?.total ?? pkg.price,
      keys: Array.isArray(manualResult.keys) ? manualResult.keys : order?.delivered_key ? order.delivered_key.split("\\n") : [] });
  }

  const packageState = String(pkg.provider_status ?? "").trim().toLowerCase();
  const productState = String(pkg.products?.provider_status ?? "").trim().toLowerCase();
  const blockedStates = new Set(["maintenance", "under_maintenance", "under maintenance", "out_of_stock", "sold_out", "unavailable"]);
  if (blockedStates.has(packageState) || blockedStates.has(productState))
    return reply({ status: "unavailable", message: "এই পণ্যটি আপাতত Maintenance/Out of Stock। টাকা কাটা হয়নি।" });
  // A valid supplier product ID + duration mapping enables API fallback.
  // provider_auto_api is a legacy flag and must not block correctly mapped packages.
  if (!pkg.provider_product_id || !pkg.provider_duration)
    return reply({ status: "unavailable", message: "ম্যানুয়াল Key নেই এবং এই প্যাকেজে Supplier API mapping নেই। টাকা কাটা হয়নি।" });
  if (pkg.provider_stock !== null && Number(pkg.provider_stock) < 1)
    return reply({ status: "unavailable", message: "এই প্যাকেজটি আপাতত পাওয়া যাচ্ছে না। টাকা কাটা হয়নি।" });

  const { data: productMeta } = await db.from("products").select("name,short_description,full_description,features").eq("id", pkg.product_id).maybeSingle();
  const meta = [pkg.name, pkg.provider_duration, productMeta?.name ?? "", productMeta?.short_description ?? "", productMeta?.full_description ?? "", ...(Array.isArray(productMeta?.features) ? productMeta.features : [])].join(" ").toLowerCase();
  const deviceBound = /device[ -]?lock|\bv1\b/.test(meta);
  if (deviceBound && !androidId) return reply({ error: "এই পণ্যের জন্য Android ID দরকার।" }, 400);

  const { data: orderData, error: orderError } = await db.rpc("create_provider_order_for_user", {
    p_package_id: packageId, p_user_id: userId, p_idempotency_key: idempotencyKey, p_coupon_code: couponCode || null,
  });
  if (orderError || !orderData?.order_id) {
    const msg = String(orderError?.message ?? "");
    if (msg.includes("INSUFFICIENT_BALANCE")) return reply({ status: "insufficient_balance", error: "INSUFFICIENT_BALANCE" });
    if (msg.includes("COUPON")) return reply({ status: "coupon_error", error: msg, message: "Coupon code আর প্রযোজ্য নয়। নতুন করে যাচাই করুন।" }, 400);
    if (/insufficient[_ ]balance|not enough balance|balance too low/i.test(msg)) return reply({ status: "insufficient_balance", error: "INSUFFICIENT_BALANCE" });
    if (/mapping|price/i.test(msg)) return reply({ status: "unavailable", message: "এই প্যাকেজটি আপাতত পাওয়া যাচ্ছে না। টাকা কাটা হয়নি।" });
    return reply({ status: "unavailable", message: "অর্ডার শুরু করা যায়নি। টাকা কাটা হয়নি।" });
  }
  const orderId = String(orderData.order_id);
  if (orderData.duplicate) {
    const { data: old } = await db.from("orders").select("id,status,provider_status,delivered_key").eq("id", orderId).maybeSingle();
    return reply({ order_id: orderId, status: old?.status ?? "pending", provider_status: old?.provider_status ?? "queued", ...(old?.delivered_key ? { keys: old.delivered_key.split("\n") } : {}) });
  }

  const form = new URLSearchParams({ api_key: apiKey, action: "buy", product_id: String(orderData.product_id), duration: String(orderData.duration), quantity: "1" });
  if (deviceBound && androidId) form.set("android_id", androidId);
  let upstream: Response;
  let payload: Record<string, unknown>;
  try {
    upstream = await fetch("https://adminpanels.to/api/reseller_v1.php", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "x-master-key": apiKey }, body: form.toString(), signal: AbortSignal.timeout(25000) });
    const raw = await upstream.text();
    try { payload = JSON.parse(raw) as Record<string, unknown>; }
    catch {
      await db.from("orders").update({ provider_status: "unknown", provider_response: { http_status: upstream.status, body_excerpt: raw.slice(0, 1000) } }).eq("id", orderId);
      return reply({ order_id: orderId, status: "pending", message: "অর্ডারের অবস্থা যাচাই করা হচ্ছে। আবার অর্ডার করবেন না; সাপোর্টে যোগাযোগ করুন।" }, 202);
    }
  } catch {
    await db.from("orders").update({ provider_status: "unknown", provider_response: { error: "Provider timeout/network error; outcome unknown." } }).eq("id", orderId);
    return reply({ order_id: orderId, status: "pending", message: "অর্ডারের অবস্থা এখনো নিশ্চিত নয়। আবার পেমেন্ট করবেন না; সাপোর্টে যোগাযোগ করুন।" }, 202);
  }

  const keys = Array.isArray(payload.keys) ? payload.keys.filter((v): v is string => typeof v === "string" && v.length > 0) : typeof payload.key === "string" && payload.key ? [payload.key] : [];
  const providerOrderId = typeof payload.order_id === "string" || typeof payload.order_id === "number" ? String(payload.order_id) : null;
  const providerText = [payload.error, payload.message, payload.status, payload.reason, payload.description].filter((v) => typeof v === "string").join(" ").toLowerCase();
  const providerOutOfStock = /out[ -]?of[ -]?stock|stock (is )?empty|no stock|sold out|not available|insufficient balance|low balance|balance (is )?not enough|wallet balance|funds? insufficient|product unavailable/.test(providerText);
  const failed = !upstream.ok || payload.success === false || payload.status === "error" || payload.status === "failed" || (typeof payload.error === "string" && payload.error.length > 0);
  if (keys.length && !failed) {
    const { data: finalized, error } = await db.rpc("finalize_provider_order", { p_order_id: orderId, p_success: true, p_provider_response: payload, p_keys: keys, p_provider_order_id: providerOrderId });
    if (error) {
      await db.from("orders").update({ provider_status: "needs_reconciliation", provider_order_id: providerOrderId, provider_response: payload }).eq("id", orderId);
      return reply({ order_id: orderId, status: "pending", message: "ডেলিভারি যাচাই করা হচ্ছে। সাপোর্টে যোগাযোগ করুন।" }, 202);
    }
    if (finalized?.status !== "delivered" || finalized?.payment_status !== "charged") {
      return reply({ order_id: orderId, status: "failed", payment_status: finalized?.payment_status ?? "not_charged",
        message: "অর্ডারটি সময়সীমার পরে বন্ধ হয়েছে। Supplier পরে delivery দিলে নতুন অর্ডার না করে support-এ যোগাযোগ করুন।" }, 409);
    }
    const { data: order } = await db.from("orders").select("product_name,total,delivered_key").eq("id", orderId).maybeSingle();
    return reply({ order_id: orderId, status: "completed", product_name: order?.product_name, total: order?.total, keys: order?.delivered_key ? order.delivered_key.split("\n") : keys });
  }
  if (failed) {
    const { error } = await db.rpc("finalize_provider_order", { p_order_id: orderId, p_success: false, p_provider_response: payload, p_keys: [], p_provider_order_id: providerOrderId });
    if (error) {
      await db.from("orders").update({ provider_status: "needs_reconciliation", provider_order_id: providerOrderId, provider_response: payload }).eq("id", orderId);
      return reply({ order_id: orderId, status: "pending", message: "অর্ডারের অবস্থা যাচাই করা হচ্ছে। সাপোর্টে যোগাযোগ করুন।" }, 202);
    }
    return reply({ order_id: orderId, status: providerOutOfStock ? "unavailable" : "failed", refunded: false, payment_status: "not_charged", message: providerOutOfStock ? "সাপ্লাইতে এই প্যাকেজটি এখন স্টক নেই। এই অর্ডারের জন্য ব্যালেন্স থেকে টাকা কাটা হয়নি।" : "অর্ডার সম্পন্ন হয়নি। এই অর্ডারের জন্য ব্যালেন্স থেকে টাকা কাটা হয়নি।" });
  }
  await db.from("orders").update({ provider_status: "unknown", provider_order_id: providerOrderId, provider_response: payload }).eq("id", orderId);
  return reply({ order_id: orderId, status: "pending", message: "অর্ডারের অবস্থা এখনো নিশ্চিত নয়। সাপোর্টে যোগাযোগ করুন।" }, 202);
});
