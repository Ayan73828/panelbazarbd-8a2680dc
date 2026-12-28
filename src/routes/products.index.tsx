import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useMemo } from "react";
import { Search, SearchX } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { SiteLayout, PageHeader } from "@/components/site/SiteLayout";
import { ProductCard, ProductCardSkeleton, type ProductRow } from "@/components/site/ProductCard";
import { EmptyState, ErrorState } from "@/components/site/States";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useSettings } from "@/hooks/useSite";

type ProductSearch = { q?: string | undefined };

export const Route = createFileRoute("/products/")({
  validateSearch: (s: Record<string, unknown>): ProductSearch => ({
    q: typeof s["q"] === "string" && s["q"] ? s["q"] : undefined,
  }),
  head: () => ({
    meta: [
      { title: "All Panels — PANEL BAZAR BD" },
      { name: "robots", content: "index,follow" },
      { name: "description", content: "Browse all available panels in alphabetical order." },
      { property: "og:title", content: "All Panels — PANEL BAZAR BD" },
      { property: "og:description", content: "Browse all available panels." },
      { property: "og:url", content: "https://panelbazarbd.shop/products/" },
    ],
    links: [{ rel: "canonical", href: "https://panelbazarbd.shop/products/" }],
  }),
  component: ProductsPage,
});

export function useAllProducts() {
  return useQuery({
    queryKey: ["products", "public"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("products")
        .select("*")
        .eq("is_active", true);
      if (error) throw error;
      const rows = data ?? [];
      if (rows.length === 0) return rows;

      // The catalog price comes from the cheapest active package that is purchasable.
      const { data: packageRows, error: packageError } = await supabase
        .from("product_packages")
        .select("product_id,price,provider_auto_api,provider_stock,provider_status")
        .in("product_id", rows.map((p) => p.id))
        .eq("is_active", true);
      if (packageError) throw packageError;

      const lowestByProduct = new Map<string, number>();
      for (const pkg of packageRows ?? []) {
        const price = Number(pkg.price);
        const status = String(pkg.provider_status ?? "").trim().toLowerCase();
        const unavailableStatus = ["maintenance", "under_maintenance", "under maintenance", "out_of_stock"].includes(status);
        const outOfStock = !!pkg.provider_auto_api && pkg.provider_stock != null && Number(pkg.provider_stock) <= 0;
        if (!Number.isFinite(price) || price <= 0 || unavailableStatus || outOfStock) continue;
        const current = lowestByProduct.get(pkg.product_id);
        if (current == null || price < current) lowestByProduct.set(pkg.product_id, price);
      }
      return rows.map((p) => ({
        ...p,
        lowest_package_price: lowestByProduct.get(p.id) ?? null,
      }));
    },
    staleTime: 30_000,
  });
}

function ProductsPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/products/" });
  const { settings } = useSettings();
  const products = useAllProducts();
  const filtered = useMemo(() => {
    const q = (search.q ?? "").toLowerCase().trim();
    return (products.data ?? [])
      .filter((p) => !q || [p.name, p.short_description, p.full_description]
        .filter(Boolean)
        .some((t) => String(t).toLowerCase().includes(q)))
      .sort((a, b) => {
        // Pin Best products first regardless of their names, then Featured, then A–Z.
        const priority = (p: typeof a) => p.is_best_seller ? 2 : p.is_featured ? 1 : 0;
        return priority(b) - priority(a)
          || a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      });
  }, [products.data, search.q]);

  useLayoutEffect(() => {
    if (!products.isSuccess) return;
    let savedPosition: string | null = null;
    try {
      savedPosition = sessionStorage.getItem("panelbazarbd_products_scroll_y");
    } catch {
      return;
    }
    if (savedPosition === null) return;
    const y = Number(savedPosition);
    if (!Number.isFinite(y) || y < 0) {
      sessionStorage.removeItem("panelbazarbd_products_scroll_y");
      return;
    }
    // Wait until the product grid has rendered before restoring the previous position.
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        window.scrollTo({ top: y, left: 0, behavior: "instant" });
        // Keep the value until the browser has applied the restored position.
        window.setTimeout(() => sessionStorage.removeItem("panelbazarbd_products_scroll_y"), 150);
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
    };
  }, [products.isSuccess, filtered.length]);

  return (
    <SiteLayout>
      <div className="mx-auto w-full max-w-6xl px-4 py-5 sm:py-8">
        <PageHeader title="All Panels" description="All available panels, arranged from A to Z." />
        <div className="panel mb-5 border-white/[0.07] bg-gradient-to-br from-white/[0.035] to-transparent p-3 sm:mb-6 sm:p-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search panels by name…"
              className="pl-9"
              value={search.q ?? ""}
              onChange={(e) => navigate({ search: { q: e.target.value || undefined }, replace: true })}
              aria-label="Search panels"
            />
          </div>
        </div>
        {products.isError ? (
          <ErrorState message="Could not load panels." onRetry={() => products.refetch()} />
        ) : products.isLoading ? (
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => <ProductCardSkeleton key={i} />)}
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<SearchX className="h-6 w-6" />}
            title="No panels found"
            description="Try another panel name."
            action={<Button variant="secondary" onClick={() => navigate({ search: {}, replace: true })}>Clear search</Button>}
          />
        ) : (
          <>
            <div className="mb-3 flex items-center justify-between gap-3">
              <p className="text-sm font-medium">{filtered.length} panel{filtered.length === 1 ? "" : "s"}</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {filtered.map((p) => (
                <ProductCard key={p.id} product={p as ProductRow} currency={settings.currency_symbol} />
              ))}
            </div>
          </>
        )}
      </div>
    </SiteLayout>
  );
}
