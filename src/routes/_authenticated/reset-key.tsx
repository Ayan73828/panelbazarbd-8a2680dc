import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { LockKeyhole, RotateCcw, ArrowLeft, Home, CheckCircle2, Crown, ShieldCheck, Sparkles, Zap } from "lucide-react";
import { supplierResetKeyAction, canCurrentUserUseResetKey, requestResetDevicePremiumAccess } from "@/lib/admin.functions";
import { PageHeader } from "@/components/site/SiteLayout";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

type Provider = { id: number; name: string };
const knownProviders: Record<number, string> = {
  1: "ELITE HAXX FF ROOT",
  2: "HAXX-CKER PRO FF ANDROID",
  3: "REZZX MODS ALL DEVICE FF",
  4: "SILENT CHEAT FF ROOT",
  5: "HEX BLADE FF ROOT",
  6: "FLUORITE IPA DUPLICATE FF IOS",
  7: "MIGUL KING IPHONE IOS FF",
  8: "FLASH IOS IPHONE FF",
  9: "DRIPCLIENT KEY RESET",
  10: "FLUORITE NEW IPA FF IOS",
  11: "VINTAGE IPA IOS IPHONE FF",
  12: "ZYTRON FF ROOT ANDROID",
  13: "ANGRY MOD FF ROOT",
  14: "XYZ CHEATS GLOBAL IPA FF",
  15: "XYZ CHEATS PROXY IPA FF",
};
const fallbackProviders: Provider[] = Object.entries(knownProviders)
  .map(([id, name]) => ({ id: Number(id), name }))
  .sort((a, b) => a.id - b.id);
function extractProviders(response: unknown): Provider[] {
  const root = response as Record<string, unknown> | null;
  const candidates = [root?.providers, root?.data, root?.result, root?.items];
  let list: unknown[] = [];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) { list = candidate; break; }
    if (candidate && typeof candidate === "object") {
      const nested = candidate as Record<string, unknown>;
      const found = [nested.providers, nested.items, nested.data, nested.result].find(Array.isArray);
      if (Array.isArray(found)) { list = found; break; }
      const entries = Object.entries(nested).filter(([id, name]) => /^\d+$/.test(id) && typeof name === "string");
      if (entries.length) { list = entries.map(([id, name]) => ({ id, name })); break; }
    }
  }
  const parsed = list.map((item) => {
    const row = item as Record<string, unknown>;
    const id = Number(row.provider_id ?? row.id ?? row.product_id);
    const name = String(row.name ?? row.hack ?? row.hack_name ?? row.provider_name ?? row.product_name ?? row.provider ?? knownProviders[id] ?? "").trim();
    return { id, name };
  }).filter((item) => Number.isInteger(item.id) && item.id > 0 && item.name);
  const unique = new Map<number, Provider>(parsed.map((item) => [item.id, item]));
  return [...unique.values()].sort((a, b) => a.id - b.id);
}

export const Route = createFileRoute("/_authenticated/reset-key")({ component: ResetKeyPage });

function ResetKeyPage() {
  const runAction = useServerFn(supplierResetKeyAction);
  const checkAccess = useServerFn(canCurrentUserUseResetKey);
  const requestAccess = useServerFn(requestResetDevicePremiumAccess);
  const [accessAllowed, setAccessAllowed] = useState(false);
  const [accessChecked, setAccessChecked] = useState(false);
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestMessage, setRequestMessage] = useState("");
  const [providerId, setProviderId] = useState(String(fallbackProviders[0].id));
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadingProviders, setLoadingProviders] = useState(true);
  const [providerOptions, setProviderOptions] = useState<Provider[]>(fallbackProviders);
  const [result, setResult] = useState<{ status?: string; msg?: string } | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [resetSuccessOpen, setResetSuccessOpen] = useState(false);

  const loadProviders = async () => {
    setLoadingProviders(true);
    try {
      const response = await runAction({ data: { action: "reset_providers" } });
      const options = extractProviders(response);
      if (options.length) {
        setProviderOptions(options);
        setProviderId((current) => options.some((item) => String(item.id) === current) ? current : String(options[0].id));
      } else {
        setProviderOptions(fallbackProviders);
        setProviderId((current) => current || String(fallbackProviders[0].id));
        // Keep the saved list silently; provider lookup details are internal.
      }
    } catch (error) {
      // Keep the saved provider list usable if the supplier's provider-list endpoint is slow or unavailable.
      setProviderOptions((current) => current.length ? current : fallbackProviders);
      setProviderId((current) => current || String(fallbackProviders[0].id));
      // Keep the saved list silently; provider lookup details are internal.
    } finally {
      setLoadingProviders(false);
    }
  };

  useEffect(() => {
    let active = true;
    void checkAccess().then((result) => {
      if (!active) return;
      setAccessAllowed(!!result.allowed);
      setAccessChecked(true);
      if (result.allowed) void loadProviders();
    }).catch((error) => {
      if (!active) return;
      setAccessChecked(true);
      toast.error(error instanceof Error ? error.message : "Could not verify Premium access");
    });
    return () => { active = false; };
  }, []);

  const submitAccessRequest = async () => {
    setRequestBusy(true);
    try {
      const response = await requestAccess();
      setRequestMessage(response.alreadyAllowed ? "আপনার Premium Access ইতিমধ্যে চালু আছে। পেজটি Refresh করুন।" : response.pending ? "আপনার request আগেই জমা আছে। Admin approval-এর জন্য অপেক্ষা করুন।" : "Request সফলভাবে Admin-এর কাছে পাঠানো হয়েছে। Approval হলে Telegram-এ জানানো হবে।");
      if (response.alreadyAllowed) setAccessAllowed(true);
      toast.success(response.alreadyAllowed ? "Premium access active" : "Request submitted");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Request could not be submitted";
      setRequestMessage(message);
      toast.error(message);
    } finally { setRequestBusy(false); }
  };

  const run = async (action: "reset_key" | "check_key") => {
    if (!providerId) {
      toast.error("Please select a hack");
      return;
    }
    if (!key.trim()) {
      toast.error("Please enter the customer key");
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const response = await runAction({ data: {
        action,
        providerId: Number(providerId),
        key: key.trim(),
      } });
      const payload = response as { status?: string; msg?: string };
      setResult(payload);
      if (payload.status === "success") {
        toast.success(action === "check_key" ? "Key check completed." : "Reset completed successfully.");
        if (action === "reset_key") setResetSuccessOpen(true);
      } else toast.error(action === "check_key" ? "Key check failed. Please verify the key and try again." : "Reset could not be completed. Please check the key and try again.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Request failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-5 p-4 pb-28">
      <div className="flex items-center justify-between gap-2"><Button type="button" variant="outline" size="sm" onClick={() => window.history.back()}><ArrowLeft className="mr-2 h-4 w-4" /> Back</Button><Button asChild variant="ghost" size="sm"><Link to="/"><Home className="mr-2 h-4 w-4" /> Home</Link></Button></div>
      <PageHeader title="Reset Devices" description="সহজেই আপনার Key Check ও Reset করুন।" />
      {!accessChecked ? <div className="panel p-5 text-center text-sm text-muted-foreground">Checking Premium access...</div> : !accessAllowed ? <div className="panel space-y-4 p-5 text-center">
        <Crown className="mx-auto h-10 w-10 text-primary" />
        <h2 className="text-lg font-semibold">Only for Reseller</h2>
        <p className="text-sm text-muted-foreground">Reset Devices ব্যবহার করতে Premium access লাগবে। Request পাঠালে Admin approve করলে নির্দিষ্ট সময়ের জন্য access চালু হবে।</p>
        <Button className="w-full" disabled={requestBusy} onClick={() => void submitAccessRequest()}><ShieldCheck className="mr-2 h-4 w-4" /> {requestBusy ? "Sending request..." : "Request for Reset Premium Access"}</Button>
        {requestMessage && <p className="text-sm text-muted-foreground">{requestMessage}</p>}
      </div> : <><div className="group relative isolate overflow-hidden rounded-3xl border border-primary/20 bg-gradient-to-br from-card via-card to-primary/10 p-5 shadow-xl shadow-primary/5">
        <div className="pointer-events-none absolute -right-12 -top-16 h-40 w-40 rounded-full bg-primary/15 blur-3xl transition-all duration-700 group-hover:bg-primary/25" />
        <div className="pointer-events-none absolute -bottom-16 -left-12 h-36 w-36 rounded-full bg-violet-500/10 blur-3xl" />
        <div className="relative space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary shadow-inner"><LockKeyhole className="h-5 w-5" /></div>
            <div><div className="flex items-center gap-1.5 font-bold tracking-tight">Reset Control <Sparkles className="h-4 w-4 animate-pulse text-amber-500" /></div><p className="mt-0.5 text-[11px] text-muted-foreground">Choose a product and manage your key</p></div>
          </div>
          <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-600">SECURE</span>
        </div>
        <div className="space-y-2">
          <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Select product</label>
          <select aria-label="Select hack" className="h-12 w-full rounded-xl border border-primary/20 bg-background/80 px-3 text-sm font-medium shadow-sm outline-none transition-all duration-300 focus:border-primary focus:ring-4 focus:ring-primary/10" value={providerId} disabled={providerOptions.length === 0} onChange={(e) => setProviderId(e.target.value)}>
          <option value="">{loadingProviders ? "Saved list ready — refreshing supplier list..." : "Select hack name"}</option>
          {providerOptions.map((provider) => <option key={provider.id} value={String(provider.id)}>{provider.name}</option>)}
        </select>
        <div className="space-y-2">
          <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Customer key</label>
          <Input className="h-12 rounded-xl border-primary/20 bg-background/80 shadow-sm transition-all focus-visible:ring-4 focus-visible:ring-primary/10" placeholder="Enter your customer key" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
        </div>
        <div className="grid grid-cols-2 gap-3 pt-1">
          <Button variant="outline" className="h-12 rounded-xl border-primary/25 bg-background/70 font-semibold shadow-sm transition-all duration-300 hover:-translate-y-0.5 hover:border-primary hover:bg-primary/5 hover:shadow-lg hover:shadow-primary/10" disabled={busy || !providerId || !key.trim()} onClick={() => void run("check_key")}><CheckCircle2 className="mr-2 h-4 w-4" /> Check Key</Button>
          <Button className="h-12 rounded-xl bg-gradient-to-r from-primary to-violet-600 font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-primary/30 active:translate-y-0" disabled={busy || loadingProviders || !providerId || !key.trim()} onClick={() => setConfirmResetOpen(true)}><Zap className="mr-2 h-4 w-4" /> Reset Key</Button>
        </div>
        <p className="flex items-center justify-center gap-1.5 pt-1 text-[10px] text-muted-foreground"><ShieldCheck className="h-3 w-3 text-emerald-500" /> Secure key processing</p>
        </div>
      </div>
      </div>
      {result && <section className={`panel p-4 ${result.status === "success" ? "border-emerald-500/30" : "border-destructive/30"}`}><h2 className="font-semibold">Result</h2><p className="mt-2 text-sm">{result.msg || result.status || "Request processed"}</p></section>}
      <Dialog open={confirmResetOpen} onOpenChange={setConfirmResetOpen}>
        <DialogContent className="max-w-sm overflow-hidden text-center">
          <div className="relative mx-auto mt-2 flex h-24 w-24 items-center justify-center rounded-full bg-primary/10">
            <span className="absolute inset-0 animate-ping rounded-full border border-primary/25" />
            <RotateCcw className="h-11 w-11 animate-[spin_3s_linear_infinite] text-primary" />
          </div>
          <DialogHeader><DialogTitle className="text-center text-xl">Ready to Reset?</DialogTitle></DialogHeader>
          <p className="text-sm leading-6 text-muted-foreground">আপনি কি এই Key-টি Reset করতে চান?</p>
          <div className="rounded-xl bg-muted/70 p-3 text-left text-xs"><b>Key:</b> {key.trim()}</div>
          <DialogFooter className="gap-2 sm:justify-center">
            <Button type="button" variant="outline" onClick={() => setConfirmResetOpen(false)}>Cancel</Button>
            <Button type="button" disabled={busy} onClick={() => { setConfirmResetOpen(false); void run("reset_key"); }}><RotateCcw className="mr-2 h-4 w-4" /> Confirm Reset</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={resetSuccessOpen} onOpenChange={setResetSuccessOpen}>
        <DialogContent className="max-w-sm overflow-hidden text-center">
          <div className="relative mx-auto mt-2 flex h-28 w-28 items-center justify-center rounded-full bg-emerald-500/10">
            <span className="absolute inset-0 animate-ping rounded-full border-2 border-emerald-500/25" />
            <CheckCircle2 className="h-14 w-14 animate-[pulse_1.5s_ease-in-out_infinite] text-emerald-500" />
            <span className="absolute -right-1 top-1 text-amber-500"><Crown className="h-6 w-6 animate-bounce" /></span>
          </div>
          <DialogHeader><DialogTitle className="text-center text-2xl">Reset Successful!</DialogTitle></DialogHeader>
          <p className="text-sm leading-6 text-muted-foreground">{"আপনার Key সফলভাবে Reset হয়েছে।"}</p>
          <Button className="w-full" onClick={() => setResetSuccessOpen(false)}>Done</Button>
        </DialogContent>
      </Dialog>
      </>}
    </div>
  );
}
