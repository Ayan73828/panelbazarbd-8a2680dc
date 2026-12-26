import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { SiteLayout } from "@/components/site/SiteLayout";
import { ProductCard, ProductCardSkeleton, type ProductRow } from "@/components/site/ProductCard";
import { EmptyState, ErrorState } from "@/components/site/States";
import { useSettings } from "@/hooks/useSite";

export const Route = createFileRoute("/")({
  component: HomePage,
  head: () => ({
    meta: [
      { title: "PANEL BAZAR BD — Premium Digital Products & Reseller Panel" },
      {
        name: "description",
        content:
          "Buy premium digital products instantly with your wallet balance. Featured products, categories and 24/7 support from PANEL BAZAR BD.",
      },
      { property: "og:title", content: "PANEL BAZAR BD — Premium Digital Products" },
      {
        property: "og:description",
        content: "Buy premium digital products instantly with your wallet balance.",
      },
      { property: "og:type", content: "website" },
      { property: "og:url", content: "/" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [{ rel: "canonical", href: "/" }],
  }),
});

function useHomeProducts() {
  return useQuery({
    queryKey: ["products", "public"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("products")
        .select("*")
        .eq("is_active", true)
        .order("sort_order")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as ProductRow[];
    },
    staleTime: 30_000,
  });
}

function HomePage() {
  const { settings } = useSettings();
  const products = useHomeProducts();
  const categories = useQuery({
    queryKey: ["categories", "home"],
    queryFn: async () => {
      const { data, error } = await supabase.from("categories").select("id,name").order("name");
      if (error) throw error;
      return data ?? [];
    },
    staleTime: 60_000,
  });
  const [selectedCategory, setSelectedCategory] = useState<string>("all_devices");
  const categoryNames = useMemo(() => new Map((categories.data ?? []).map((category) => [category.id, category.name])), [categories.data]);
  const visibleProducts = (products.data ?? []).filter((product) => {
    if (selectedCategory === "all") return true;
    const categoryName = (categoryNames.get(product.category_id ?? "") ?? "").toLowerCase();
    if (selectedCategory === "android") return categoryName.includes("android");
    if (selectedCategory === "ios") return categoryName === "ios" || categoryName.includes("ios iphone");
    if (selectedCategory === "windows") return categoryName.includes("windows");
    return product.category_id === selectedCategory;
  });

  return (
    <SiteLayout>
      <section className="mx-auto flex w-full max-w-7xl justify-end px-4 pt-1 pb-0">
        <a href="https://github.com/Ayan73828/panelbazarbd-8a2680dc/releases/download/apk-latest/Panel-Bazar-BD.apk" className="inline-flex h-7 items-center gap-1 rounded-full border border-primary/25 bg-primary/5 px-2.5 text-[11px] font-medium text-primary transition hover:bg-primary/10 active:scale-[0.98]" aria-label="Download Panel Bazar BD APK">
          <Download className="h-3 w-3" /> Download APK
        </a>
      </section>
      <section className="mx-auto w-full max-w-7xl px-4 pb-10 pt-3">
        <div className="-mx-1 mb-4 flex gap-2 overflow-x-auto px-1 pb-2">
          {[
            { id: "all", label: "All" },
            { id: "android", label: "Android" },
            { id: "ios", label: "iOS" },
            { id: "windows", label: "Windows" },
          ].map((category) => (
            <button key={category.id} type="button" onClick={() => setSelectedCategory(category.id)} className={`shrink-0 rounded-full border px-4 py-2 text-xs font-semibold transition ${selectedCategory === category.id ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-muted-foreground hover:border-primary/50"}`}>{category.label}</button>
          ))}
          {(categories.data ?? []).filter((category) => !["ios", "android", "windows"].includes(category.name.toLowerCase())).map((category) => (
            <button key={category.id} type="button" onClick={() => setSelectedCategory(category.id)} className={`shrink-0 rounded-full border px-4 py-2 text-xs font-semibold transition ${selectedCategory === category.id ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-muted-foreground hover:border-primary/50"}`}>{category.name}</button>
          ))}
        </div>
        {products.isLoading ? (
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => <ProductCardSkeleton key={i} />)}
          </div>
        ) : products.isError ? (
          <ErrorState onRetry={() => products.refetch()} />
        ) : visibleProducts.length === 0 ? (
          <EmptyState title={selectedCategory === "all_devices" ? "No panels available" : "No panels in this category"} description="Panels will appear here when available." />
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
            {visibleProducts.map((product) => (
              <ProductCard key={product.id} product={product} categoryName={product.category_id ? categoryNames.get(product.category_id) : "Other"} currency={settings.currency_symbol} />
            ))}
          </div>
        )}
      </section>
    </SiteLayout>
  );
}
