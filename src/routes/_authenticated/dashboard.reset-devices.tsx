import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Activity, BadgeCheck, KeyRound, Loader2, LockKeyhole, RefreshCw, ShieldCheck, Sparkles, Zap } from "lucide-react";
import { PageHeader } from "@/components/site/SiteLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getWebsiteResetAccess, getWebsiteResetProviders, redeemWebsiteResetLicense, executeWebsiteDeviceReset } from "@/lib/reset-device.functions";

export const Route = createFileRoute("/_authenticated/dashboard/reset-devices")({ component: WebsiteResetDevices });

type Provider = { id: number; name: string };
function WebsiteResetDevices() {
  const getAccess = useServerFn(getWebsiteResetAccess);
  const getProviders = useServerFn(getWebsiteResetProviders);
  const redeem = useServerFn(redeemWebsiteResetLicense);
  const reset = useServerFn(executeWebsiteDeviceReset);
  const [access, setAccess] = useState<any>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [license, setLicense] = useState("");
  const [providerId, setProviderId] = useState("");
  const [customerKey, setCustomerKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const refresh = async () => {
    try { setAccess(await getAccess()); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Access status load failed"); }
    finally { setLoading(false); }
  };
  useEffect(() => { void refresh(); void getProviders().then((p) => setProviders(p as Provider[])).catch(() => undefined); }, []);
  const hasAccess = Number(access?.daily_limit ?? 0) > 0;
  const redeemKey = async () => {
    if (!license.trim() || busy) return;
    setBusy(true);
    try { await redeem({ data: { code: license.trim() } }); setLicense(""); toast.success("Reset License activated successfully"); await refresh(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "License activation failed"); }
    finally { setBusy(false); }
  };
  const runReset = async () => {
    if (!providerId || !customerKey.trim() || busy) { toast.error("Provider এবং Customer Key নির্বাচন/লিখুন"); return; }
    setBusy(true);
    try {
      const result = await reset({ data: { providerId: Number(providerId), key: customerKey.trim() } });
      const message = String(result?.result?.msg ?? result?.result?.message ?? "Supplier response received");
      toast.success("Reset request completed: " + message);
      setCustomerKey("");
      await refresh();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Device reset failed"); await refresh(); }
    finally { setBusy(false); }
  };
  return <div className="space-y-5">
    <PageHeader title="Reset Devices" description="Secure device reset access for active resellers and Reset License holders." />
    <section className="relative overflow-hidden rounded-2xl border border-primary/25 bg-gradient-to-br from-primary/10 via-card to-violet-500/10 p-5 shadow-lg">
      <div className="pointer-events-none absolute -right-12 -top-14 h-40 w-40 animate-pulse rounded-full bg-primary/15 blur-3xl" />
      <div className="relative flex items-center gap-3">
        <div className="rounded-2xl bg-primary/15 p-3 text-primary shadow-inner"><RefreshCw className="h-7 w-7 animate-[spin_9s_linear_infinite]" /></div>
        <div className="min-w-0 flex-1"><div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[.18em] text-primary"><Sparkles className="h-3.5 w-3.5" /> Premium Utility</div><h2 className="mt-1 text-xl font-bold">Device Reset Center</h2><p className="text-xs text-muted-foreground">Access is verified securely on the server.</p></div>
        <span className="rounded-full border border-primary/25 bg-background/70 px-2.5 py-1 text-[10px] font-bold text-primary">SECURE</span>
      </div>
      <div className="relative mt-5 grid grid-cols-3 gap-2">
        <div className="rounded-xl border border-border/60 bg-background/65 p-3 text-center backdrop-blur"><p className="text-[10px] text-muted-foreground">Daily Limit</p><p className="mt-1 text-xl font-black">{loading ? "—" : access?.daily_limit ?? 0}</p></div>
        <div className="rounded-xl border border-border/60 bg-background/65 p-3 text-center backdrop-blur"><p className="text-[10px] text-muted-foreground">Used Today</p><p className="mt-1 text-xl font-black">{loading ? "—" : access?.used ?? 0}</p></div>
        <div className="rounded-xl border border-border/60 bg-background/65 p-3 text-center backdrop-blur"><p className="text-[10px] text-muted-foreground">Remaining</p><p className="mt-1 text-xl font-black text-primary">{loading ? "—" : access?.remaining ?? 0}</p></div>
      </div>
      {hasAccess && <div className="relative mt-3 flex items-center gap-2 text-xs font-semibold text-emerald-600"><BadgeCheck className="h-4 w-4" /> {access.access_type === "reseller" ? "Active Reseller Access · 5 resets/day" : "License Access · 2 resets/day"}</div>}
    </section>
    {!hasAccess && !loading && <section className="panel space-y-3 p-4">
      <div className="flex items-center gap-2 font-bold"><LockKeyhole className="h-5 w-5 text-primary" /> Unlock Reset Access</div>
      <p className="text-sm text-muted-foreground">দুইভাবে Access পাবেন: Active Reseller হলে দৈনিক ৫টি Reset, অথবা Reset License redeem করলে দৈনিক ২টি Reset।</p>
      <label className="text-sm font-medium">Redeem License Key</label>
      <div className="flex gap-2"><Input placeholder="PBR-XXXX-XXXX-XXXX" value={license} onChange={(e) => setLicense(e.target.value.toUpperCase())} /><Button disabled={busy || !license.trim()} onClick={() => void redeemKey()}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Activate"}</Button></div>
      <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 text-sm"><div className="flex items-center gap-2 font-semibold"><ShieldCheck className="h-4 w-4 text-primary" /> Activate Reseller</div><p className="mt-1 text-xs text-muted-foreground">আপনার Account-এ Active Reseller status থাকলে এখানে স্বয়ংক্রিয়ভাবে ৫টি daily reset access চালু হবে।</p><Button className="mt-3 w-full" variant="outline" onClick={() => { window.location.href = "/dashboard/reseller"; }}>Open Reseller Dashboard</Button></div>
    </section>}
    {hasAccess && <section className="panel space-y-4 p-4">
      <div className="flex items-center gap-2 font-bold"><Zap className="h-5 w-5 text-primary" /> Reset a Device</div>
      <div className="space-y-1"><label className="text-sm font-medium">Select Provider</label><select className="h-11 w-full rounded-lg border border-input bg-background px-3 text-sm" value={providerId} onChange={(e) => setProviderId(e.target.value)}><option value="">Choose provider</option>{providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
      <div className="space-y-1"><label className="text-sm font-medium">Customer Key</label><Input autoComplete="off" placeholder="Enter customer key" value={customerKey} onChange={(e) => setCustomerKey(e.target.value)} /></div>
      <Button className="w-full" disabled={busy || !providerId || !customerKey.trim() || Number(access?.remaining ?? 0) <= 0} onClick={() => void runReset()}>{busy ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Processing…</> : <><RefreshCw className="mr-2 h-4 w-4" /> Reset Device</>}</Button>
      <p className="text-xs text-muted-foreground">প্রতিটি সফল Reset আপনার daily limit থেকে ১টি ব্যবহার করবে। Limit বাংলাদেশ সময় রাত ১২টায় পুনরায় শুরু হবে।</p>
    </section>}
    <div className="flex items-start gap-2 text-xs text-muted-foreground"><Activity className="mt-0.5 h-4 w-4 shrink-0" /> Daily limit server-side enforce করা হয়; page refresh বা একাধিক tab ব্যবহার করে limit বাড়ানো যাবে না।</div>
  </div>;
}
