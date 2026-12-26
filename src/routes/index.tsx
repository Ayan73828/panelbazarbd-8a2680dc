import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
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

  return (
    <SiteLayout>
      <section className="mx-auto flex w-full max-w-7xl justify-end px-4 pt-1 pb-0">
        <a href="https://github.com/Ayan73828/panelbazarbd-8a2680dc/releases/download/apk-latest/Panel-Bazar-BD.apk" className="inline-flex h-7 items-center gap-1 rounded-full border border-primary/25 bg-primary/5 px-2.5 text-[11px] font-medium text-primary transition hover:bg-primary/10 active:scale-[0.98]" aria-label="Download Panel Bazar BD APK">
          <Download className="h-3 w-3" /> Download APK
        </a>
      </section>
      <section className="mx-auto w-full max-w-7xl px-4 pb-10 pt-3">
        {products.isLoading ? (
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => <ProductCardSkeleton key={i} />)}
          </div>
        ) : products.isError ? (
          <ErrorState onRetry={() => products.refetch()} />
        ) : (products.data ?? []).length === 0 ? (
          <EmptyState title="No panels available" description="Panels will appear here when available." />
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
            {(products.data ?? []).map((product) => (
              <ProductCard key={product.id} product={product} currency={settings.currency_symbol} />
            ))}
          </div>
        )}
      </section>
    </SiteLayout>
  );
}
