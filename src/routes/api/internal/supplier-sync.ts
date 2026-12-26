import { createFileRoute } from "@tanstack/react-router";

type AnyRow = Record<string, any>;
const text = (value: unknown) => String(value ?? "").trim();
const truthy = (value: unknown) => value === true || value === 1 || ["1", "true", "yes", "maintenance", "under maintenance", "under_maintenance"].includes(text(value).toLowerCase());
const pidOf = (row: AnyRow) => text(row.product_id ?? row.pid ?? row.provider_product_id ?? row.id);
const durationOf = (row: AnyRow) => text(row.duration ?? row.validity ?? row.name ?? row.package_name);
const maintenanceOf = (row: AnyRow) => {
  const status = text(row.status ?? row.product_status ?? row.availability).toLowerCase();
  if (truthy(row.maintenance) || status.includes("maintenance")) return "maintenance";
  if (["out_of_stock", "out of stock", "sold_out", "unavailable"].includes(status)) return "out_of_stock";
  if (["active", "available", "in_stock", "in stock", "running"].includes(status) || row.maintenance === 0 || row.maintenance === false || row.maintenance === "0") return "active";
  return "";
};
const stockOf = (row: AnyRow) => {
  const value = Number(row.stock ?? row.available_stock ?? row.quantity ?? row.available);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
};
function collectRows(value: unknown, depth = 0): AnyRow[] {
  if (depth > 4 || value == null) return [];
  if (Array.isArray(value)) return value.filter((x): x is AnyRow => !!x && typeof x === "object" && !Array.isArray(x));
  if (typeof value !== "object") return [];
  const obj = value as AnyRow;
  const direct = ["products", "data", "result", "items", "catalog", "catalogue", "price_list"];
  for (const key of direct) {
    if (Array.isArray(obj[key])) return collectRows(obj[key], depth + 1);
    if (obj[key] && typeof obj[key] === "object") {
      const nested = collectRows(obj[key], depth + 1);
      if (nested.length) return nested;
    }
  }
  return [];
}
async function supplierRequest(action: string, apiKey: string) {
  const body = new URLSearchParams({ api_key: apiKey, action });
  const response = await fetch("https://adminpanels.to/api/reseller_v1.php", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(40_000),
  });
  const raw = await response.text();
  let parsed: AnyRow;
  try { parsed = JSON.parse(raw) as AnyRow; } catch { throw new Error("Supplier returned invalid JSON for " + action); }
  if (!response.ok || text(parsed.status).toLowerCase() === "error") {
    throw new Error(text(parsed.msg ?? parsed.message) || "Supplier " + action + " request failed");
  }
  return parsed;
}
async function rest(url: string, service: string, path: string, init?: RequestInit) {
  const response = await fetch(url + "/rest/v1/" + path, {
    ...init,
    headers: {
      apikey: service,
      Authorization: "Bearer " + service,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) throw new Error("Database sync failed (" + response.status + ")");
  return response.status === 204 ? null : response.json();
}
export const Route = createFileRoute("/api/internal/supplier-sync")({
  server: { handlers: { POST: async ({ request }) => {
    const expected = process.env["SUPPLIER_SYNC_CRON_SECRET"];
    if (!expected || request.headers.get("authorization") !== "Bearer " + expected) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const apiKey = process.env["RESELLER_API_KEY"];
    const supabaseUrl = process.env["SUPABASE_URL"]?.replace(/\/+$/, "");
    const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"] || process.env["SUPABASE_SECRET_KEY"];
    if (!apiKey) return Response.json({ error: "RESELLER_API_KEY is not configured" }, { status: 503 });
    if (!supabaseUrl || !serviceKey) return Response.json({ error: "Database service credentials are not configured" }, { status: 503 });
    try {
      const [catalogResponse, priceResponse] = await Promise.all([
        supplierRequest("products", apiKey),
        supplierRequest("price_list", apiKey),
      ]);
      const rows = new Map<string, AnyRow>();
      for (const item of [...collectRows(catalogResponse), ...collectRows(priceResponse)]) {
        const pid = pidOf(item);
        if (!pid) continue;
        rows.set(pid, { ...(rows.get(pid) ?? {}), ...item });
      }
      if (!rows.size) throw new Error("Supplier catalogue response contained no identifiable products");

      const products = await rest(supabaseUrl, serviceKey, "products?select=id,provider_product_id,provider_status");
      const packages = await rest(supabaseUrl, serviceKey, "product_packages?select=id,product_id,duration,name,provider_product_id,provider_duration,provider_status,provider_stock");
      let productUpdates = 0;
      let packageUpdates = 0;
      let maintenanceCount = 0;
      let activeCount = 0;
      for (const product of (products ?? []) as AnyRow[]) {
        const supplier = rows.get(text(product.provider_product_id));
        if (!supplier) continue;
        const variants = Array.isArray(supplier.durations) ? supplier.durations : Array.isArray(supplier.packages) ? supplier.packages : Array.isArray(supplier.validities) ? supplier.validities : [];
        const supplierState = maintenanceOf(supplier);
        const variantStates = variants.map((v: AnyRow) => maintenanceOf(v)).filter(Boolean);
        const allVariantMaintenance = variants.length > 0 && variantStates.length === variants.length && variantStates.every((v: string) => v === "maintenance");
        const state = allVariantMaintenance ? "maintenance" : supplierState || text(product.provider_status) || "unknown";
        await rest(supabaseUrl, serviceKey, "products?id=eq." + encodeURIComponent(product.id), {
          method: "PATCH",
          body: JSON.stringify({ provider_status: state }),
        });
        productUpdates++;
        if (state === "maintenance") maintenanceCount++;
        if (state === "active") activeCount++;

        for (const variant of variants as AnyRow[]) {
          const duration = durationOf(variant).toLowerCase();
          if (!duration) continue;
          const match = (packages as AnyRow[]).find((pkg) =>
            pkg.product_id === product.id &&
            [pkg.provider_duration, pkg.duration, pkg.name].some((value) => text(value).toLowerCase() === duration)
          );
          if (!match) continue;
          const variantState = maintenanceOf(variant) || supplierState || state;
          const stock = stockOf(variant);
          const patch: AnyRow = { provider_status: variantState };
          if (stock !== null) patch.provider_stock = stock;
          await rest(supabaseUrl, serviceKey, "product_packages?id=eq." + encodeURIComponent(match.id), {
            method: "PATCH",
            body: JSON.stringify(patch),
          });
          packageUpdates++;
        }
      }
      return Response.json({
        ok: true,
        supplierProducts: rows.size,
        websiteProductsUpdated: productUpdates,
        packageVariantsUpdated: packageUpdates,
        maintenance: maintenanceCount,
        active: activeCount,
        pricesChanged: false,
        visibilityFlagsChanged: false,
      });
    } catch (error) {
      console.error("Supplier catalogue status sync failed", error);
      return Response.json({ error: error instanceof Error ? error.message : "Supplier sync failed" }, { status: 502 });
    }
  } } }
});
