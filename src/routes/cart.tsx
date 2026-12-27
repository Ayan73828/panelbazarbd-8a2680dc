import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { ShoppingCart, Trash2, Minus, Plus, PartyPopper, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { SiteLayout, PageHeader } from "@/components/site/SiteLayout";
import { Button } from "@/components/ui/button";
import { money } from "@/lib/site";
import { useSettings } from "@/hooks/useSite";
import { useAuth } from "@/hooks/useAuth";
import { readCart, removeCartItem, saveCart, clearCart, type CartItem } from "@/lib/cart";
import { supabase } from "@/integrations/supabase/client";
import { telegramNotifyEvent } from "@/lib/telegram-notifications.functions";
import { playMoneyDeduct } from "@/lib/sounds";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export const Route = createFileRoute("/cart")({
  head: () => ({ meta: [{ title: "Cart — PANEL BAZAR BD" }, { name: "robots", content: "noindex,follow" }] }),
  component: CartPage,
});
function CartPage() {
  const [items, setItems] = useState<CartItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [checkoutSuccess, setCheckoutSuccess] = useState<{ items: number; total: number } | null>(null);
  const [err, setErr] = useState("");
  const [packagePrices, setPackagePrices] = useState<Map<string, { price: number; proPrice: number | null }>>(new Map());
  const [packagePricesLoaded, setPackagePricesLoaded] = useState(false);
  const { settings } = useSettings();
  const { user, profile, refresh } = useAuth();
  const navigate = useNavigate();
  useEffect(() => {
    const refreshCart = () => setItems(readCart());
    refreshCart();
    window.addEventListener("cart-updated", refreshCart);
    window.addEventListener("storage", refreshCart);
    return () => { window.removeEventListener("cart-updated", refreshCart); window.removeEventListener("storage", refreshCart); };
  }, []);
  const discountPercent = profile?.is_reseller && !profile?.is_pro_reseller ? Math.min(50, Math.max(0, Number(profile.reseller_discount_percent ?? 10))) : 0;
  useEffect(() => {
    const ids = [...new Set(items.map((item) => item.packageId).filter((id): id is string => !!id))];
    if (!ids.length) { setPackagePrices(new Map()); setPackagePricesLoaded(true); return; }
    setPackagePricesLoaded(false);
    let cancelled = false;
    void supabase.from("product_packages")
      .select("id,price,pro_reseller_price,provider_auto_api,provider_product_id,provider_duration")
      .in("id", ids)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error || !data) { setPackagePrices(new Map()); setPackagePricesLoaded(true); return; }
        setPackagePrices(new Map(data.map((pkg) => [pkg.id, { price: Number(pkg.price), proPrice: pkg.pro_reseller_price == null ? null : Number(pkg.pro_reseller_price) }])));
        setPackagePricesLoaded(true);
      });
    return () => { cancelled = true; };
  }, [items]);
  const isDiscounted = (_item: CartItem) => discountPercent > 0;
  const priceFor = (item: CartItem) => {
    const packagePrice = item.packageId ? packagePrices.get(item.packageId) : undefined;
    const base = profile?.is_pro_reseller && packagePrice?.proPrice != null ? packagePrice.proPrice : item.packageId && packagePrice ? packagePrice.price : item.price;
    return isDiscounted(item) ? Math.round(base * (100 - discountPercent)) / 100 : base;
  };
  const total = useMemo(() => items.reduce((sum, item) => sum + priceFor(item) * item.quantity, 0), [items, discountPercent, packagePrices, profile?.is_pro_reseller]);
  const balance = Number(profile?.balance ?? 0);
  const insufficient = balance < total;
  const proPriceMissing = !!profile?.is_pro_reseller && items.some((item) => !!item.packageId && packagePricesLoaded && (!packagePrices.has(item.packageId) || packagePrices.get(item.packageId)?.proPrice == null));
  const packagePriceLoading = items.some((item) => !!item.packageId) && !packagePricesLoaded;
  function updateQty(id: string, quantity: number) {
    const next = readCart().map((item) => item.id === id ? { ...item, quantity: Math.max(1, Math.min(item.stock, quantity)) } : item);
    saveCart(next); setItems(next);
  }
  async function checkout() {
    if (!user) { toast.error("Checkout করতে লগইন করুন"); navigate({ to: "/auth", search: { mode: "login" } }); return; }
    if (!items.length || busy) return;
    if (packagePriceLoading) { toast.error("দাম যাচাই হচ্ছে, একটু অপেক্ষা করুন।"); return; }
    if (proPriceMissing) { toast.error("এই cart-এর কিছু package-এর Pro Reseller price সেট করা নেই। Admin-এর সঙ্গে যোগাযোগ করুন।"); return; }
    if (insufficient) { toast.error("ব্যালেন্স কম। আগে Add Balance করুন।"); navigate({ to: "/dashboard/wallet", search: { amount: Math.ceil(total - balance), auto: true } }); return; }
    setBusy(true); setErr("");
    const completed = new Set<string>();
    let failed = "";
    for (const item of items) {
      let autoPackage = false;
      if (item.packageId) {
        const { data: pkg } = await supabase.from("product_packages").select("provider_auto_api,provider_product_id,provider_duration").eq("id", item.packageId).maybeSingle();
        autoPackage = !!pkg?.provider_auto_api && !!pkg?.provider_product_id && !!pkg?.provider_duration;
      }
      for (let i = 0; i < item.quantity; i++) {
        let orderId: string | null = null;
        if (autoPackage && item.packageId) {
          const { data, error } = await supabase.functions.invoke("banti-checkout", { body: { package_id: item.packageId, idempotency_key: crypto.randomUUID() } });
          if (error || data?.status !== "completed" || !Array.isArray(data?.keys) || data.keys.length < 1) {
            failed = error?.message || data?.message || data?.error || "অটো ডেলিভারি নিশ্চিত হয়নি। Support-এর সঙ্গে যোগাযোগ করুন; একই অর্ডার আবার দেবেন না।";
            break;
          }
          orderId = typeof data.order_id === "string" ? data.order_id : null;
        } else {
          const result = item.packageId
            ? await supabase.rpc("purchase_package", { p_package_id: item.packageId })
            : await supabase.rpc("purchase_product", { p_product_id: item.productId, p_quantity: 1 });
          if (result.error) { failed = result.error.message; break; }
          if (typeof result.data === "string") orderId = result.data;
        }
        if (orderId) {
          void telegramNotifyEvent({ data: { event: "order", recordId: orderId } }).catch((e) => console.error("Telegram order notification failed", e));
        }
      }
      if (failed) break;
      completed.add(item.id);
    }
    const remaining = readCart().filter((item) => !completed.has(item.id));
    saveCart(remaining); setItems(remaining);
    await refresh();
    if (completed.size > 0) playMoneyDeduct();
    setBusy(false);
    if (failed) { setErr("কিছু অর্ডার সম্পন্ন হয়েছে, কিন্তু একটি অর্ডার ব্যর্থ হয়েছে: " + failed + "। সফল অর্ডারগুলো My Orders-এ দেখুন।"); return; }
    clearCart(); setItems([]);
    try { sessionStorage.setItem("panelbazarbd_skip_order_celebration", "true"); } catch {}
    setCheckoutSuccess({ items: completed.size, total });
  }
  return <SiteLayout><><div className="mx-auto w-full max-w-6xl px-4 py-8">
    <PageHeader title="Shopping Cart" description="Validation বেছে নিন, সব পণ্য একসঙ্গে checkout করুন." />
    {!items.length ? <div className="panel p-8 text-center"><ShoppingCart className="mx-auto mb-3 h-8 w-8 text-muted-foreground" /><p className="font-semibold">Your cart is empty</p><p className="mt-1 text-sm text-muted-foreground">প্রোডাক্টে Buy Now চাপুন, Validation/Duration বেছে Add to Cart করুন।</p><Button asChild className="mt-4 rounded-full"><Link to="/products">Browse products</Link></Button></div> :
      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <div className="space-y-3">{items.map((item) => <article key={item.id} className="panel flex gap-3 p-3">
          {item.image_url ? <img src={item.image_url} alt="" className="h-16 w-16 rounded-lg object-cover" /> : <div className="h-16 w-16 rounded-lg bg-surface-2" />}
          <div className="min-w-0 flex-1"><p className="text-sm font-semibold">{item.name}</p>{item.variantName && <p className="text-xs text-muted-foreground">{item.variantName}{item.duration ? " · " + item.duration : ""}</p>}<p className="mt-1 text-sm font-bold text-primary">{profile?.is_pro_reseller && item.packageId && packagePrices.has(item.packageId) && packagePrices.get(item.packageId)?.proPrice == null ? "Pro price unavailable" : money(priceFor(item), settings.currency_symbol) + " × " + item.quantity}</p>
            {(isDiscounted(item) || (profile?.is_pro_reseller && item.packageId && packagePrices.get(item.packageId)?.proPrice != null)) && <p className="text-xs text-muted-foreground">{profile?.is_pro_reseller ? "Pro Reseller price" : <><span className="line-through">{money(packagePrices.get(item.packageId!)?.price ?? item.price, settings.currency_symbol)}</span> · Reseller {discountPercent}% discount</>}</p>}
            <div className="mt-2 flex items-center gap-2"><Button size="icon" variant="secondary" className="h-8 w-8" onClick={() => updateQty(item.id, item.quantity - 1)}><Minus className="h-3 w-3" /></Button><span className="w-5 text-center">{item.quantity}</span><Button size="icon" variant="secondary" className="h-8 w-8" disabled={item.quantity >= item.stock} onClick={() => updateQty(item.id, item.quantity + 1)}><Plus className="h-3 w-3" /></Button></div>
          </div>
          <Button variant="ghost" size="icon" aria-label="Remove item" onClick={() => { removeCartItem(item.id); setItems(readCart()); }}><Trash2 className="h-4 w-4" /></Button>
        </article>)}</div>
        <aside className="panel h-fit space-y-3 p-4"><h2 className="font-semibold">Order summary</h2><div className="flex justify-between text-sm"><span className="text-muted-foreground">Items</span><span>{items.reduce((n, item) => n + item.quantity, 0)}</span></div>{discountPercent > 0 && <div className="flex justify-between text-sm"><span className="text-muted-foreground">Reseller discount</span><span className="text-primary">{discountPercent}% on eligible items</span></div>}<div className="flex justify-between text-sm"><span className="text-muted-foreground">Wallet balance</span><span>{money(balance, settings.currency_symbol)}</span></div><div className="flex justify-between border-t pt-3 font-bold"><span>Total</span><span className="text-primary">{money(total, settings.currency_symbol)}</span></div>
          {insufficient && <p className="rounded-lg bg-primary/10 p-3 text-xs text-primary">ব্যালেন্স কম। Checkout চাপলে ঘাটতি Add Balance করতে পারবেন।</p>}{err && <p className="rounded-lg bg-destructive/10 p-3 text-xs text-destructive">{err}</p>}
          <Button className="w-full rounded-full" disabled={busy || packagePriceLoading || proPriceMissing} onClick={checkout}>{busy ? "Processing…" : insufficient ? "Add Balance & Checkout" : "Checkout · " + money(total, settings.currency_symbol)}</Button><p className="text-xs text-muted-foreground">Reseller discount সহ মোট মূল্য দেখানো হচ্ছে।</p>
        </aside>
      </div>}
  </div>
    <Dialog open={!!checkoutSuccess} onOpenChange={(v) => { if (!v) setCheckoutSuccess(null); }}>
      <DialogContent className="max-w-sm overflow-hidden text-center">
        <div className="relative mx-auto mt-2 flex h-28 w-28 items-center justify-center rounded-full bg-emerald-500/10">
          <span className="absolute inset-0 animate-ping rounded-full border-2 border-emerald-500/25" />
          <PartyPopper className="h-14 w-14 animate-[bounce_1.2s_ease-in-out_infinite] text-emerald-500" />
          <Sparkles className="absolute -right-2 top-1 h-7 w-7 animate-pulse text-amber-500" />
        </div>
        <DialogHeader><DialogTitle className="text-center text-2xl">Thank You for Your Purchase!</DialogTitle></DialogHeader>
        <p className="text-sm leading-6 text-muted-foreground">আপনার অর্ডার সফলভাবে সম্পন্ন হয়েছে। PANEL BAZAR BD থেকে কেনাকাটা করার জন্য ধন্যবাদ!</p>
        {checkoutSuccess && <div className="rounded-xl bg-muted/70 p-3 text-sm"><div className="flex justify-between"><span className="text-muted-foreground">Items</span><b>{checkoutSuccess.items}</b></div><div className="mt-1 flex justify-between"><span className="text-muted-foreground">Total paid</span><b>{money(checkoutSuccess.total, settings.currency_symbol)}</b></div></div>}
        <Button className="w-full" onClick={() => { setCheckoutSuccess(null); navigate({ to: "/dashboard/orders" }); }}>View My Orders</Button>
        <Button variant="ghost" className="w-full" onClick={() => setCheckoutSuccess(null)}>Continue Shopping</Button>
      </DialogContent>
    </Dialog>
  </></SiteLayout>;
}
