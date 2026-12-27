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
const statusText = (r: Row) => str(r.status ?? r.product_status ?? r.availability ?? r.availability_status ?? r.stock_status ?? r.mode ?? r.api_mode).toLowerCase();
const isAutoApi = (r: Row) => r.provider_auto_api === true || r.auto_api === true || r.is_auto_api === true
  || statusText(r).includes("auto api") || statusText(r).includes("automatic api");
const stateOf = (r: Row) => {
  const s = statusText(r);
  const maintenance = str(r.maintenance ?? r.is_maintenance ?? r.maintenance_status).toLowerCase();
  if (["1", "true", "yes", "maintenance", "under_maintenance", "under maintenance"].includes(maintenance) || s.includes("maintenance")) return "maintenance";
  if (["out_of_stock", "out of stock", "sold_out", "unavailable", "not available"].includes(s) || s.includes("out of stock") || s.includes("sold out") || s.includes("unavailable")) return "out_of_stock";
  const stock = Number(r.stock ?? r.Stock ?? r.available_stock ?? r.quantity ?? r.available ?? r.stock_count);
  if (Number.isFinite(stock) && stock <= 0) return "out_of_stock";
  if (["active", "available", "in_stock", "in stock", "running"].includes(s) || s.includes("auto api") || ["0", "false", "no"].includes(maintenance)) return "active";
  if (Number.isFinite(stock) && stock > 0) return "active";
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
const mediaUrls = (...values: unknown[]): string[] => {
  const found: string[] = [];
  const visit = (value: unknown, depth = 0) => {
    if (depth > 4 || value == null) return;
    if (typeof value === "string") {
      const url = value.trim();
      if (/^https?:\/\//i.test(url)) found.push(url);
      return;
    }
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
    if (typeof value === "object") {
      const row = value as Row;
      for (const key of ["url", "src", "link", "image", "image_url", "imageUrl", "image_link", "imageLink", "image_src", "thumbnail", "thumbnail_url", "photo", "photo_url", "video", "video_url", "videoUrl", "video_link", "videoLink", "video_src", "video_file", "videoFile", "preview_video", "previewVideo", "demo_video", "demoVideo", "youtube_url", "youtubeUrl"]) {
        if (row[key] != null) visit(row[key], depth + 1);
      }
    }
  };
  for (const value of values) visit(value);
  return [...new Set(found)];
};
const isLikelyVideoUrl = (value: string) => {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const path = url.pathname.toLowerCase();
    return host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com") || [".mp4", ".webm", ".ogg", ".m3u8"].some((ext) => path.endsWith(ext));
  } catch { return false; }
};
const INR_TO_BDT = 1.345;
const PRO_CREDIT_INR = 22;
const DURATION_MARKUPS: Array<[number, number]> = [[1, 0.65], [3, 0.28], [6, 0.30], [12, 0.22], [24, 0.47], [72, 0.15], [168, 0.13], [720, 0.45]];
const durationHours = (value: string) => {
  const match = value.toLowerCase().match(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|d|day|days|m|month|months)/);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return amount * (match[2].startsWith("h") ? 1 : match[2].startsWith("m") ? 720 : 24);
};
const proCreditValue = (r: Row): number | null => {
  const keys = ["pro_credit", "proCredit", "pro_credits", "proCredits", "pro_price", "proPrice", "Pro", "PRO", "pro"];
  const nested = r.prices && typeof r.prices === "object" ? r.prices as Row : r.pricing && typeof r.pricing === "object" ? r.pricing as Row : {};
  const source = { ...nested, ...r };
  for (const key of keys) {
    const value = source[key];
    if (value === null || value === undefined || value === "") continue;
    const match = String(value).replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
    if (!match) continue;
    const n = Number(match[0]);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
};
const proResellerPriceFromCredit = (credits: number) =>
  Math.round(credits * PRO_CREDIT_INR * INR_TO_BDT * 100) / 100;
const retailPriceFromResellerInr = (resellerInr: number, duration: string) => {
  const hours = durationHours(duration);
  if (hours === null) return null;
  let markup = DURATION_MARKUPS[0][1];
  if (hours >= DURATION_MARKUPS[DURATION_MARKUPS.length - 1][0]) markup = DURATION_MARKUPS[DURATION_MARKUPS.length - 1][1];
  else if (hours <= DURATION_MARKUPS[0][0]) markup = DURATION_MARKUPS[0][1];
  else for (let i = 0; i < DURATION_MARKUPS.length - 1; i++) {
    const [leftHours, leftMarkup] = DURATION_MARKUPS[i];
    const [rightHours, rightMarkup] = DURATION_MARKUPS[i + 1];
    if (hours >= leftHours && hours <= rightHours) {
      const ratio = (hours - leftHours) / (rightHours - leftHours);
      markup = leftMarkup + (rightMarkup - leftMarkup) * ratio;
      break;
    }
  }
  return Math.round((resellerInr * INR_TO_BDT * (1 + markup)) / 5) * 5;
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
      const [products, packages] = await Promise.all([
        db(url, serviceKey, "products?select=*"),
        db(url, serviceKey, "product_packages?select=*"),
      ]);
      const existingProducts = products as Row[];
      const existingPackages = packages as Row[];
      const livePids = new Set(merged.keys());
      let addedProducts = 0, updatedProducts = 0, addedPackages = 0, updatedPackages = 0, disabledProducts = 0, disabledPackages = 0, maintenanceCount = 0, supplierPriceRows = 0, proPriceRows = 0, processedProducts = 0, productsWithImages = 0, productsWithVideos = 0, productsWithSetupLinks = 0, productsWithExternalLinks = 0;
      const matchedProductIds = new Set<string>();
      const matchedPackageIds = new Set<string>();
      const productIdsWithVariants = new Set<string>();
      const syncOneProduct = async ([pid, supplierProduct]: [string, Row]) => {
        const name = str(supplierProduct.name ?? supplierProduct.product_name ?? supplierProduct.productName ?? supplierProduct.title);
        if (!name) return;
        processedProducts++;
        const variants = variantsOf(supplierProduct);
        const state = stateOf(supplierProduct);
        const effectiveProductState = state !== "unknown" ? state
          : variants.length && variants.some((v) => stateOf(v) === "active") ? "active"
          : variants.length && variants.every((v) => stateOf(v) === "maintenance") ? "maintenance"
          : variants.length && variants.every((v) => stateOf(v) === "out_of_stock") ? "out_of_stock"
          : state;
        const productUsesAutoApi = variants.length ? variants.some((v) => isAutoApi(v)) : isAutoApi(supplierProduct);
        if (effectiveProductState === "maintenance") maintenanceCount++;
        // Supplier PID is the stable identity. Match it before the display name so a renamed or
        // previously mis-mapped product cannot steal another panel's packages.
        const productMatch = existingProducts.filter((p) => str(p.provider_product_id) === pid)
          .sort((a, b) => Number(!!b.is_active) - Number(!!a.is_active) || Number(!!b.provider_auto_api) - Number(!!a.provider_auto_api))[0]
          ?? existingProducts.filter((p) => normalizeName(p.name) === normalizeName(name) && (!str(p.provider_product_id) || str(p.provider_product_id) === pid))
            .sort((a, b) => Number(!!b.is_active) - Number(!!a.is_active))[0];
        const imageUrls = mediaUrls(
          supplierProduct.image, supplierProduct.image_url, supplierProduct.imageUrl, supplierProduct.image_link, supplierProduct.imageLink,
          supplierProduct.thumbnail, supplierProduct.thumbnail_url, supplierProduct.thumbnailUrl, supplierProduct.img, supplierProduct.photo, supplierProduct.photo_url, supplierProduct.photoUrl,
          supplierProduct.images, supplierProduct.gallery, supplierProduct.photos, supplierProduct.media?.image, supplierProduct.media?.image_url, supplierProduct.media?.imageUrl,
          supplierProduct.media?.images, supplierProduct.links?.images,
        );
        const image = imageUrls[0] ?? "";
        const videoCandidates = mediaUrls(
          supplierProduct.video_link, supplierProduct.videoLink, supplierProduct.video_url, supplierProduct.videoUrl, supplierProduct.video, supplierProduct.youtube_url, supplierProduct.youtubeUrl,
          supplierProduct.video_file, supplierProduct.videoFile, supplierProduct.video_preview, supplierProduct.preview_video, supplierProduct.previewVideo, supplierProduct.demo_video, supplierProduct.demoVideo,
          supplierProduct.videos, supplierProduct.media?.video, supplierProduct.media?.video_url, supplierProduct.media?.videoUrl, supplierProduct.media?.videos,
          supplierProduct.links?.video_link, supplierProduct.links?.videoLink, supplierProduct.links?.video,
        );
        const video = videoCandidates.find(isLikelyVideoUrl)
          ?? mediaUrls(supplierProduct.demo_url).find(isLikelyVideoUrl) ?? "";
        const setup = str(supplierProduct.setup_video_link ?? supplierProduct.tutorial_url ?? supplierProduct.setup_link ?? supplierProduct.links?.setup_video_link ?? supplierProduct.links?.tutorial ?? supplierProduct.setup_video ?? supplierProduct.guide_url);
        const updateLink = str(supplierProduct.link ?? supplierProduct.website ?? supplierProduct.download_url ?? supplierProduct.links?.link ?? supplierProduct.links?.download);
        if (!video && image) productsWithImages++;
        if (video) productsWithVideos++;
        if (setup) productsWithSetupLinks++;
        if (updateLink) productsWithExternalLinks++;
        const retailPriceCandidates = variants.map((variant) => {
          const resellerInr = priceValue(variant, ["reseller_price", "resellerPrice", "price_reseller", "reseller", "R", "r", "reseller_price_inr", "reseller_rate", "reseller_amount", "resellerRate", "resellerAmount"]);
          return resellerInr === null ? null : retailPriceFromResellerInr(resellerInr, durationOf(variant));
        }).filter((value): value is number => value !== null);
        const productPatch: Row = {
          name, provider_product_id: pid, provider_name: "adminpanels.to", provider_auto_api: productUsesAutoApi,
          provider_status: effectiveProductState, is_active: true, category_id: null,
          status: effectiveProductState === "active" ? "in_stock" : "out_of_stock",
        };
        // Preserve manually configured prices; fill missing product-card price from the lowest supplier R-based package price.
        if (!productMatch || Number(productMatch.price ?? 0) <= 0) productPatch.price = retailPriceCandidates.length ? Math.min(...retailPriceCandidates) : 0;
        const productStock = numStock(supplierProduct);
        if (productStock !== null) productPatch.provider_stock = productStock;
        // Do not overwrite manually configured media when the supplier omits it.
        // A supplied video takes display priority; keep existing photos as fallback.
        if (video) productPatch.demo_url = video;
        if (image) productPatch.image_url = image;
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
            features: [], images: Array.isArray(productPatch.images) ? productPatch.images : [], price: productPatch.price ?? 0, discount_price: null, stock: 0,
            status: "out_of_stock", is_featured: false, is_best_seller: false, is_demo: false, is_verified: false,
            sort_order: existingProducts.length + addedProducts + 1,
          }) });
          addedProducts++;
        }
        const productId = productMatch?.id ?? (await db(url, serviceKey, "products?provider_product_id=eq." + encodeURIComponent(pid) + "&select=id&limit=1"))?.[0]?.id;
        if (!productId) return;
        matchedProductIds.add(String(productId));
        if (variants.length) productIdsWithVariants.add(String(productId));
        if (!variants.length && state !== "unknown") {
          for (const old of existingPackages.filter((p) => String(p.product_id) === String(productId) && p.is_active)) {
            await db(url, serviceKey, "product_packages?id=eq." + encodeURIComponent(old.id), { method: "PATCH", body: JSON.stringify({ provider_status: state, provider_product_id: pid, provider_auto_api: true }) });
            matchedPackageIds.add(String(old.id));
          }
        }
        await Promise.all((variants as Row[]).map(async (variant) => {
          const duration = durationOf(variant);
          if (!duration) return;
          const existing = existingPackages.find((p) => p.product_id === productId &&
            (normalizeDuration(p.provider_duration) === normalizeDuration(duration) || normalizeDuration(p.duration) === normalizeDuration(duration)));
          const variantStatus = stateOf(variant);
          const variantState = state === "maintenance" || state === "out_of_stock" ? state : variantStatus === "unknown" ? state : variantStatus;
          const stock = numStock(variant);
          const patch: Row = {
            product_id: productId, name: duration, duration, provider_product_id: pid,
            provider_duration: duration, provider_auto_api: isAutoApi(variant), provider_status: variantState, is_active: true,
          };
          const supplierResellerPrice = priceValue(variant, ["reseller_price", "resellerPrice", "price_reseller", "reseller", "R", "r", "reseller_price_inr", "reseller_rate", "reseller_amount", "resellerRate", "resellerAmount"]);
          patch.supplier_reseller_price = supplierResellerPrice;
          const supplierProCredit = proCreditValue(variant);
          if (supplierProCredit !== null) {
            patch.supplier_pro_price = supplierProCredit;
            patch.pro_reseller_price = proResellerPriceFromCredit(supplierProCredit);
            proPriceRows++;
          }
          const retailPrice = supplierResellerPrice === null ? null : retailPriceFromResellerInr(supplierResellerPrice, duration);
          if (retailPrice !== null) patch.price = retailPrice;
          if (supplierResellerPrice !== null) supplierPriceRows++;
          if (stock !== null) patch.provider_stock = stock;
          if (existing) {
            await db(url, serviceKey, "product_packages?id=eq." + encodeURIComponent(existing.id), { method: "PATCH", body: JSON.stringify(patch) });
            matchedPackageIds.add(String(existing.id));
            updatedPackages++;
          } else {
            await db(url, serviceKey, "product_packages", { method: "POST", body: JSON.stringify({
              ...patch, price: retailPrice ?? 0, sort_order: existingPackages.filter((p) => p.product_id === productId).length + addedPackages + 1,
            }) });
            addedPackages++;
          }
        }));
      };
      // Process supplier products in small concurrent batches instead of 63 sequential network workflows.
      const productEntries = [...merged.entries()];
      const PRODUCT_SYNC_CONCURRENCY = 8;
      for (let i = 0; i < productEntries.length; i += PRODUCT_SYNC_CONCURRENCY) {
        await Promise.all(productEntries.slice(i, i + PRODUCT_SYNC_CONCURRENCY).map(syncOneProduct));
      }
      const authoritativeCatalogue = merged.size === 63 && livePids.size === 63 && processedProducts === 63;
      if (authoritativeCatalogue) {
        const supplierManagedProductIds = new Set(existingProducts
          .filter((p) => ["adminpanels.to", "banti bhaiya"].includes(str(p.provider_name).toLowerCase()) || !!str(p.provider_product_id))
          .map((p) => String(p.id)));
        const staleProducts = existingProducts.filter((p) => supplierManagedProductIds.has(String(p.id)) && p.is_active && !matchedProductIds.has(String(p.id)));
        const stalePackages = existingPackages.filter((p) => supplierManagedProductIds.has(String(p.product_id)) && p.is_active && !matchedPackageIds.has(String(p.id)) && (!matchedProductIds.has(String(p.product_id)) || productIdsWithVariants.has(String(p.product_id))));
        await Promise.all([
          ...staleProducts.map((old) => db(url, serviceKey, "products?id=eq." + encodeURIComponent(old.id), { method: "PATCH", body: JSON.stringify({ is_active: false, provider_status: "unavailable" }) })),
          ...stalePackages.map((old) => db(url, serviceKey, "product_packages?id=eq." + encodeURIComponent(old.id), { method: "PATCH", body: JSON.stringify({ is_active: false, provider_status: "unavailable" }) })),
        ]);
        disabledProducts += staleProducts.length;
        disabledPackages += stalePackages.length;
      } else {
        const staleProducts = existingProducts.filter((p) => p.provider_auto_api === true && ["adminpanels.to", "banti bhaiya"].includes(str(p.provider_name).toLowerCase()) && p.provider_product_id && !livePids.has(str(p.provider_product_id)) && p.is_active);
        const stalePackages = existingPackages.filter((p) => p.provider_auto_api === true && p.provider_product_id && !livePids.has(str(p.provider_product_id)) && p.is_active);
        await Promise.all([
          ...staleProducts.map((old) => db(url, serviceKey, "products?id=eq." + encodeURIComponent(old.id), { method: "PATCH", body: JSON.stringify({ is_active: false, provider_status: "unavailable" }) })),
          ...stalePackages.map((old) => db(url, serviceKey, "product_packages?id=eq." + encodeURIComponent(old.id), { method: "PATCH", body: JSON.stringify({ is_active: false, provider_status: "unavailable" }) })),
        ]);
        disabledProducts += staleProducts.length;
        disabledPackages += stalePackages.length;
      }
      return Response.json({
        ok: true, supplierProducts: merged.size, addedProducts, updatedProducts, addedPackages, updatedPackages,
        disabledProducts, disabledPackages, catalogueAuthoritative: authoritativeCatalogue, processedProducts, maintenance: maintenanceCount, retailPricesChanged: supplierPriceRows > 0,
        supplierPriceRows, supplierPricesImported: supplierPriceRows > 0, proPriceRows, proCreditInr: PRO_CREDIT_INR, proCreditInrToBdtRate: INR_TO_BDT, proResellerBdtPerCredit: proResellerPriceFromCredit(1), mediaAndLinksImported: { images: productsWithImages, videos: productsWithVideos, setupLinks: productsWithSetupLinks, externalLinks: productsWithExternalLinks }, inrToBdtRate: INR_TO_BDT, pricingBasis: "regular retail price uses supplier R as before; Pro Reseller price uses Pro credits × 22 INR × INR-to-BDT; supplier U is not used for Pro pricing",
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
