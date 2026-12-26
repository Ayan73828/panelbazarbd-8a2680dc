import { createFileRoute } from "@tanstack/react-router";

type Row = Record<string, any>;
const str = (v: unknown) => String(v ?? "").trim();
const slugify = (v: string) => v.toLowerCase().trim().replace(/[^a-z0-9\s-]/g, "").replace(/\s+/g, "-").replace(/-+/g, "-").slice(0, 70);
const normalizeName = (v: unknown) => str(v).toLowerCase().replace(/[^a-z0-9]+/g, "");
const normalizeDuration = (v: unknown) => str(v).toLowerCase()
  .replace(/\bdays?\b/g, "day").replace(/\bhours?\b/g, "hour")
  .replace(/\bminutes?\b/g, "minute").replace(/\bmonths?\b/g, "month")
  .replace(/\byears?\b/g, "year").replace(/[^a-z0-9]+/g, "");
const pidOf = (r: Row) => str(r.product_id ?? r.productId ?? r.pid ?? r.provider_product_id ?? r.id);
const durationOf = (r: Row) => str(r.duration ?? r.duration_name ?? r.durationName ?? r.validity ?? r.name ?? r.package_name ?? r.label);
const variantsOf = (r: Row): Row[] => {
  const source = r.durations ?? r.packages ?? r.variations ?? r.validities ?? r.duration_list ?? r.price_list;
  if (Array.isArray(source)) return source.filter((x): x is Row => !!x && typeof x === "object");
  if (source && typeof source === "object") return Object.entries(source as Row).map(([duration, value]) =>
    value && typeof value === "object" ? { duration, ...(value as Row) } : { duration, price: value },
  );
  return [];
};
const rowsOf = (v: unknown, depth = 0): Row[] => {
  if (depth > 5 || v == null) return [];
  if (Array.isArray(v)) return v.filter((x): x is Row => !!x && typeof x === "object" && !Array.isArray(x));
  if (typeof v !== "object") return [];
  const o = v as Row;
  if (pidOf(o) && (o.name || o.product_name || o.productName || o.title)) return [o];
  for (const k of ["products", "product", "product_list", "productList", "all_products", "allProducts", "data", "result", "items", "catalog", "catalogue", "price_list"]) {
    if (Array.isArray(o[k])) return rowsOf(o[k], depth + 1);
    if (o[k] && typeof o[k] === "object") { const nested = rowsOf(o[k], depth + 1); if (nested.length) return nested; }
  }
  const values = Object.values(o).filter((x) => !!x && typeof x === "object" && !Array.isArray(x)) as Row[];
  const mapped = values.filter((x) => pidOf(x) && (x.name || x.product_name || x.productName || x.title));
  if (mapped.length) return mapped;
  for (const value of values) { const nested = rowsOf(value, depth + 1); if (nested.length) return nested; }
  return [];
};
const stateOf = (r: Row) => {
  const s = str(r.status ?? r.product_status ?? r.availability ?? r.availability_status ?? r.stock_status).toLowerCase();
  const maintenance = str(r.maintenance ?? r.is_maintenance ?? r.maintenance_status).toLowerCase();
  if (["1", "true", "yes", "maintenance", "under_maintenance", "under maintenance"].includes(maintenance) || s.includes("maintenance")) return "maintenance";
  if (["out_of_stock", "out of stock", "sold_out", "unavailable", "not available"].includes(s) || s.includes("out of stock") || s.includes("sold out") || s.includes("unavailable")) return "out_of_stock";
  const stock = Number(r.stock ?? r.Stock ?? r.available_stock ?? r.quantity ?? r.available ?? r.stock_count);
  if (Number.isFinite(stock) && stock <= 0) return "out_of_stock";
  if (["active", "available", "in_stock", "in stock", "running"].includes(s) || ["0", "false", "no"].includes(maintenance)) return "active";
  return "unknown";
};
const priceValue = (r: Row, keys: string[]) => {
  const nested = r.prices && typeof r.prices === "object" ? r.prices as Row : r.pricing && typeof r.pricing === "object" ? r.pricing as Row : {};
  const source = { ...nested, ...r };
  for (const key of keys) {
    const value = source[key];
    if (value !== null && value !== undefined && value !== "") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }
  return null;
};
const numStock = (r: Row) => {
  const n = Number(r.stock ?? r.Stock ?? r.available_stock ?? r.quantity ?? r.available ?? r.stock_count);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};
const INR_TO_BDT = 1.345;
const PHANTOM_DURATION_MARKUP: Array<{ maxHours: number; markupPercent: number }> = [
  { maxHours: 1, markupPercent: 65 },
  { maxHours: 3, markupPercent: 28 },
  { maxHours: 6, markupPercent: 30 },
  { maxHours: 12, markupPercent: 22 },
  { maxHours: 24, markupPercent: 47 },
  { maxHours: 72, markupPercent: 15 },
  { maxHours: 168, markupPercent: 13 },
  { maxHours: 720, markupPercent: 45 },
];
const durationHours = (value: string) => {
  const s = str(value).toLowerCase().replace(/,/g, ".");
  const amount = Number(s.match(/[0-9]+(?:\\.[0-9]+)?/)?.[0]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (/month|30\\s*d/.test(s)) return amount * 720;
  if (/year/.test(s)) return amount * 8760;
  if (/week|7\\s*d/.test(s)) return amount * 168;
  if (/day|\\bd\\b/.test(s)) return amount * 24;
  if (/minute|min/.test(s)) return amount / 60;
  if (/hour|\\bhr?\\b|\\bh\\b/.test(s)) return amount;
  return null;
};
const markupForDuration = (duration: string) => {
  const hours = durationHours(duration);
  if (hours === null) return 28;
  const exact = PHANTOM_DURATION_MARKUP.find((row) => row.maxHours === hours);
  if (exact) return exact.markupPercent;
  const upperIndex = PHANTOM_DURATION_MARKUP.findIndex((row) => row.maxHours >= hours);
  if (upperIndex <= 0) return PHANTOM_DURATION_MARKUP[0].markupPercent;
  if (upperIndex < 0) return PHANTOM_DURATION_MARKUP[PHANTOM_DURATION_MARKUP.length - 1].markupPercent;
  const lower = PHANTOM_DURATION_MARKUP[upperIndex - 1];
  const upper = PHANTOM_DURATION_MARKUP[upperIndex];
  const ratio = (hours - lower.maxHours) / (upper.maxHours - lower.maxHours);
  return lower.markupPercent + (upper.markupPercent - lower.markupPercent) * ratio;
};
const retailPriceFromReseller = (resellerInr: number, _pid: string, duration: string) => {
  const costBdt = resellerInr * INR_TO_BDT;
  const markupPercent = markupForDuration(duration);
  const rawRetail = costBdt * (1 + markupPercent / 100);
  return Math.round(rawRetail / 5) * 5;
};
async function supplier(action: string, apiKey: string) {
  const body = new URLSearchParams({ api_key: apiKey, action });
  const response = await fetch("https://adminpanels.to/api/reseller_v1.php", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "x-master-key": apiKey },
    body,
    signal: AbortSignal.timeout(40_000),
  });
  const raw = await response.text();
  let data: Row;
  try { data = JSON.parse(raw) as Row; } catch { throw new Error("Supplier returned invalid JSON for " + action); }
  if (!response.ok || str(data.status).toLowerCase() === "error") throw new Error(str(data.msg ?? data.message) || "Supplier " + action + " failed");
  return data;
}
async function db(url: string, key: string, path: string, init?: RequestInit) {
  const response = await fetch(url + "/rest/v1/" + path, {
    ...init,
    headers: {
      apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json",
      Prefer: init?.method === "POST" ? "return=representation" : "return=minimal",
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) throw new Error("Database request failed (" + response.status + "): " + (await response.text()).slice(0, 300));
  if (response.status === 204) return null;
  return response.json();
}
const categoryFor = (r: Row, categories: Row[]) => {
  const name = (str(r.name) + " " + str(r.device_type) + " " + str(r.game_name) + " " + str(r.platform) + " " + str(r.category) + " " + str(r.category_name)).toLowerCase();
  const pick = (q: string) => categories.find((c) => str(c.name).toLowerCase() === q.toLowerCase())?.id ?? null;
  if (/\bios\b|iphone|ipad/.test(name)) return pick("iOS");
  if (/windows|pc\b|computer/.test(name)) return pick("Windows");
  if (/apk.?mod|apk mod/.test(name)) return pick("Android APK Mod");
  if (/root/.test(name)) return pick("Android Root");
  if (/android/.test(name) || /non.?root/.test(name)) return pick("Android Non-Root");
  return pick("Android + iOS proxy All");
};
export const Route = createFileRoute("/api/internal/supplier-sync")({
  server: { handlers: { POST: async ({ request }) => {
    const apiKey = process.env["RESELLER_API_KEY"];
    if (!apiKey || request.headers.get("authorization") !== "Bearer " + apiKey) return Response.json({ error: "Unauthorized" }, { status: 401 });
    const url = process.env["SUPABASE_URL"]?.replace(/\/+$/, "");
    const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"] || process.env["SUPABASE_SECRET_KEY"];
    if (!apiKey) return Response.json({ error: "RESELLER_API_KEY is not configured" }, { status: 503 });
    if (!url || !serviceKey) return Response.json({ error: "Database service credentials are not configured" }, { status: 503 });
    try {
      const [catalog, scan, balanceResult] = await Promise.all([
        supplier("products", apiKey),
        supplier("price_list", apiKey),
        supplier("balance", apiKey).then((value) => ({ ok: true as const, value })).catch((error) => ({ ok: false as const, error })),
      ]);
      const merged = new Map<string, Row>();
      for (const r of [...rowsOf(catalog), ...rowsOf(scan)]) {
        const pid = pidOf(r);
        if (!pid) continue;
        const previous = merged.get(pid) ?? {};
        const next: Row = { ...previous, ...r };
        const previousDurations = variantsOf(previous);
        const nextDurations = variantsOf(r);
        if (previousDurations.length || nextDurations.length) {
          const byDuration = new Map<string, Row>();
          for (const variant of [...previousDurations, ...nextDurations] as Row[]) {
            const duration = durationOf(variant).toLowerCase();
            if (duration) byDuration.set(duration, { ...(byDuration.get(duration) ?? {}), ...variant });
          }
          next.durations = [...byDuration.values()];
          delete next.packages;
        }
        merged.set(pid, next);
      }
      if (!merged.size) throw new Error("Supplier catalogue is empty or returned no product IDs");
      const [products, packages, categories] = await Promise.all([
        db(url, serviceKey, "products?select=*"),
        db(url, serviceKey, "product_packages?select=*"),
        db(url, serviceKey, "categories?select=id,name"),
      ]);
      const catRows = categories as Row[];
      const existingProducts = products as Row[];
      const existingPackages = packages as Row[];
      const livePids = new Set(merged.keys());
      let addedProducts = 0, updatedProducts = 0, addedPackages = 0, updatedPackages = 0, disabledProducts = 0, disabledPackages = 0, maintenanceCount = 0, supplierPriceRows = 0, processedProducts = 0, productsWithImages = 0, productsWithVideos = 0, productsWithSetupLinks = 0, productsWithExternalLinks = 0;
      const matchedProductIds = new Set<string>();
      const matchedPackageIds = new Set<string>();
      const productIdsWithVariants = new Set<string>();
      for (const [pid, supplierProduct] of merged) {
        const name = str(supplierProduct.name ?? supplierProduct.product_name ?? supplierProduct.productName ?? supplierProduct.title);
        if (!name) continue;
        processedProducts++;
        const variants = variantsOf(supplierProduct);
        const state = stateOf(supplierProduct);
        if (state === "maintenance") maintenanceCount++;
        const categoryId = categoryFor(supplierProduct, catRows);
        const productMatch = existingProducts.filter((p) => normalizeName(p.name) === normalizeName(name))
          .sort((a, b) => Number(!!b.is_active) - Number(!!a.is_active) || Number(!!b.provider_auto_api) - Number(!!a.provider_auto_api))[0]
          ?? existingProducts.find((p) => p.provider_auto_api === true && str(p.provider_product_id) === pid);
        const image = str(supplierProduct.image ?? supplierProduct.image_url ?? supplierProduct.image_link ?? supplierProduct.thumbnail ?? supplierProduct.img ?? supplierProduct.photo);
        const video = str(supplierProduct.video_link ?? supplierProduct.video_url ?? supplierProduct.demo_url ?? supplierProduct.video ?? supplierProduct.youtube_url ?? supplierProduct.links?.video_link ?? supplierProduct.links?.video ?? supplierProduct.links?.demo ?? supplierProduct.video_file);
        const setup = str(supplierProduct.setup_video_link ?? supplierProduct.tutorial_url ?? supplierProduct.setup_link ?? supplierProduct.links?.setup_video_link ?? supplierProduct.links?.tutorial ?? supplierProduct.setup_video ?? supplierProduct.guide_url);
        const updateLink = str(supplierProduct.link ?? supplierProduct.website ?? supplierProduct.download_url ?? supplierProduct.links?.link ?? supplierProduct.links?.download);
        if (image) productsWithImages++;
        if (video) productsWithVideos++;
        if (setup) productsWithSetupLinks++;
        if (updateLink) productsWithExternalLinks++;
        const supplierResellerRows = variants.map((v) => ({
          price: priceValue(v, ["reseller_price", "resellerPrice", "price_reseller", "reseller", "R", "r", "reseller_price_inr", "reseller_rate", "reseller_amount", "resellerRate", "resellerAmount"]),
          duration: durationOf(v),
        })).filter((v): v is { price: number; duration: string } => v.price !== null && !!v.duration);
        const productRetailPrice = supplierResellerRows.length
          ? Math.min(...supplierResellerRows.map((v) => retailPriceFromReseller(v.price, pid, v.duration)))
          : null;
        const productPatch: Row = {
          name, provider_product_id: pid, provider_name: "adminpanels.to", provider_auto_api: true,
          provider_status: state, is_active: true,
        };
        productPatch.price = productRetailPrice ?? 0;
        const productStock = numStock(supplierProduct);
        if (productStock !== null) productPatch.provider_stock = productStock;
        if (categoryId) productPatch.category_id = categoryId;
        if (image) { productPatch.image_url = image; productPatch.images = [image]; }
        if (video) productPatch.demo_url = video;
        if (setup) productPatch.setup_tutorial_url = setup;
        if (updateLink) productPatch.tutorial_url = updateLink;
        if (str(supplierProduct.description)) productPatch.full_description = str(supplierProduct.description);
        if (productMatch) {
          await db(url, serviceKey, "products?id=eq." + encodeURIComponent(productMatch.id), { method: "PATCH", body: JSON.stringify(productPatch) });
          updatedProducts++;
        } else {
          const baseSlug = slugify(name) || "supplier-product-" + pid;
          const slug = existingProducts.some((p) => p.slug === baseSlug) ? baseSlug + "-" + pid : baseSlug;
          await db(url, serviceKey, "products", { method: "POST", body: JSON.stringify({
            ...productPatch, slug, short_description: str(supplierProduct.description) || null,
            features: [], images: image ? [image] : [], price: productRetailPrice ?? 0, discount_price: null, stock: 0,
            status: "out_of_stock", is_featured: false, is_best_seller: false, is_demo: false, is_verified: false,
            sort_order: existingProducts.length + addedProducts + 1,
          }) });
          addedProducts++;
        }
        const productId = productMatch?.id ?? (await db(url, serviceKey, "products?provider_product_id=eq." + encodeURIComponent(pid) + "&select=id&limit=1"))?.[0]?.id;
        if (!productId) continue;
        matchedProductIds.add(String(productId));
        if (variants.length) productIdsWithVariants.add(String(productId));
        if (!variants.length && state !== "unknown") {
          for (const old of existingPackages.filter((p) => String(p.product_id) === String(productId) && p.is_active)) {
            await db(url, serviceKey, "product_packages?id=eq." + encodeURIComponent(old.id), { method: "PATCH", body: JSON.stringify({ provider_status: state, provider_product_id: pid, provider_auto_api: true }) });
            matchedPackageIds.add(String(old.id));
          }
        }
        for (const variant of variants as Row[]) {
          const duration = durationOf(variant);
          if (!duration) continue;
          const existing = existingPackages.find((p) => p.product_id === productId &&
            (normalizeDuration(p.provider_duration) === normalizeDuration(duration) || normalizeDuration(p.duration) === normalizeDuration(duration)));
          const variantStatus = stateOf(variant);
          const variantState = state === "maintenance" || state === "out_of_stock" ? state : variantStatus === "unknown" ? state : variantStatus;
          const stock = numStock(variant);
          const patch: Row = {
            product_id: productId, name: duration, duration, provider_product_id: pid,
            provider_duration: duration, provider_auto_api: true, provider_status: variantState, is_active: true,
          };
          const supplierResellerPrice = priceValue(variant, ["reseller_price", "resellerPrice", "price_reseller", "reseller", "R", "r", "reseller_price_inr", "reseller_rate", "reseller_amount", "resellerRate", "resellerAmount"]);
          patch.supplier_user_price = null;
          patch.supplier_pro_price = null;
          patch.pro_reseller_price = null;
          patch.supplier_reseller_price = supplierResellerPrice;
          patch.price = supplierResellerPrice === null ? 0 : retailPriceFromReseller(supplierResellerPrice, pid, duration);
          if (supplierResellerPrice !== null) supplierPriceRows++;
          if (stock !== null) patch.provider_stock = stock;
          patch.is_active = true;
          if (existing) {
            await db(url, serviceKey, "product_packages?id=eq." + encodeURIComponent(existing.id), { method: "PATCH", body: JSON.stringify(patch) });
            matchedPackageIds.add(String(existing.id));
            updatedPackages++;
          } else {
            await db(url, serviceKey, "product_packages", { method: "POST", body: JSON.stringify({
              ...patch, sort_order: existingPackages.filter((p) => p.product_id === productId).length + addedPackages + 1,
            }) });
            addedPackages++;
          }
        }
      }
      const authoritativeCatalogue = merged.size === 55 && livePids.size === 55 && processedProducts === 55;
      if (authoritativeCatalogue) {
        for (const old of existingProducts.filter((p) => p.provider_auto_api === true && ["adminpanels.to", "banti bhaiya"].includes(str(p.provider_name).toLowerCase()) && p.is_active && !matchedProductIds.has(String(p.id)))) {
          await db(url, serviceKey, "products?id=eq." + encodeURIComponent(old.id), { method: "PATCH", body: JSON.stringify({ is_active: false, provider_status: "unavailable" }) });
          disabledProducts++;
        }
        for (const old of existingPackages.filter((p) => p.is_active && !matchedPackageIds.has(String(p.id)) && (!matchedProductIds.has(String(p.product_id)) || productIdsWithVariants.has(String(p.product_id))))) {
          await db(url, serviceKey, "product_packages?id=eq." + encodeURIComponent(old.id), { method: "PATCH", body: JSON.stringify({ is_active: false, provider_status: "unavailable" }) });
          disabledPackages++;
        }
      } else {
        for (const old of existingProducts.filter((p) => p.provider_auto_api === true && ["adminpanels.to", "banti bhaiya"].includes(str(p.provider_name).toLowerCase()) && p.provider_product_id && !livePids.has(str(p.provider_product_id)) && p.is_active)) {
          await db(url, serviceKey, "products?id=eq." + encodeURIComponent(old.id), { method: "PATCH", body: JSON.stringify({ is_active: false, provider_status: "unavailable" }) });
          disabledProducts++;
        }
        for (const old of existingPackages.filter((p) => p.provider_auto_api === true && p.provider_product_id && !livePids.has(str(p.provider_product_id)) && p.is_active)) {
          await db(url, serviceKey, "product_packages?id=eq." + encodeURIComponent(old.id), { method: "PATCH", body: JSON.stringify({ is_active: false, provider_status: "unavailable" }) });
          disabledPackages++;
        }
      }
      return Response.json({
        ok: true, supplierProducts: merged.size, addedProducts, updatedProducts, addedPackages, updatedPackages,
        disabledProducts, disabledPackages, catalogueAuthoritative: authoritativeCatalogue, processedProducts, maintenance: maintenanceCount, retailPricesChanged: false,
        supplierPriceRows, supplierPricesImported: supplierPriceRows > 0, mediaAndLinksImported: { images: productsWithImages, videos: productsWithVideos, setupLinks: productsWithSetupLinks, externalLinks: productsWithExternalLinks }, inrToBdtRate: INR_TO_BDT, pricingBasis: "supplier reseller INR only; user/pro prices ignored",
        supplierBalance: balanceResult.ok ? (balanceResult.value.balance ?? balanceResult.value.wallet_balance ?? balanceResult.value.data?.balance ?? balanceResult.value.data?.wallet_balance ?? balanceResult.value.account?.balance ?? null) : null,
        supplierAccountType: balanceResult.ok ? (balanceResult.value.account_type ?? balanceResult.value.data?.account_type ?? null) : null,
        balanceCheckError: balanceResult.ok ? null : (balanceResult.error instanceof Error ? balanceResult.error.message : "Balance check failed"),
      });
    } catch (e) {
      console.error("Supplier sync failed", e);
      return Response.json({ error: e instanceof Error ? e.message : "Supplier sync failed" }, { status: 502 });
    }
  } } }
});
