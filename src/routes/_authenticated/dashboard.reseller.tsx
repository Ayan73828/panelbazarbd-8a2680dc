import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { BadgeCheck, Wallet, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/site/SiteLayout";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { useSettings } from "@/hooks/useSite";
import { money } from "@/lib/site";
import { supabase } from "@/integrations/supabase/client";
import { sendProResellerWelcomeEmail } from "@/lib/pro-reseller-email.functions";

export const Route = createFileRoute("/_authenticated/dashboard/reseller")({ component: ResellerDashboard });

function ResellerDashboard() {
  const { profile, refresh } = useAuth();
  const { settings } = useSettings();
  const [status, setStatus] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const proActive = !!profile?.is_pro_reseller;
  const balance = Number(profile?.balance ?? 0);
  const displayedBalance = Number(status?.balance ?? balance);
  const currency = settings.currency_symbol || "৳";
  const short = Math.max(0, 500 - displayedBalance);

  async function loadStatus() {
    const { data, error } = await (supabase as any).rpc("get_pro_reseller_activation_status");
    if (!error) setStatus(data);
    setLoading(false);
  }

  useEffect(() => {
    void loadStatus();
    const id = window.setInterval(() => { void loadStatus(); void refresh(); }, 30000);
    return () => window.clearInterval(id);
  }, [refresh]);

  async function verify() {
    if (verifyBusy || proActive) return;
    setVerifyBusy(true);
    try {
      const { data, error } = await (supabase as any).rpc("verify_pro_reseller_deposit");
      if (error) throw error;
      if (data?.status === "ACTIVATED") {
        await refresh();
        await loadStatus();
        try {
          const emailResult = await sendProResellerWelcomeEmail();
          toast.success(emailResult?.sent ? "Pro Reseller চালু হয়েছে! Welcome Email পাঠানো হয়েছে।" : "Pro Reseller Access চালু হয়েছে!");
        } catch {
          toast.success("Pro Reseller Access চালু হয়েছে!");
        }
      } else if (data?.status === "SHORT") {
        toast.error(`Pro চালু করতে আরও ${money(Number(data.short), currency)} Wallet-এ যোগ করুন।`);
      } else if (data?.status === "ALREADY_ACTIVE") {
        await refresh();
        toast.info("আপনার Pro Reseller আগে থেকেই Active।");
      } else {
        toast.error("Verification সম্পন্ন হয়নি। আবার চেষ্টা করুন।");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Verification failed");
    } finally {
      setVerifyBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader title="Pro Reseller Dashboard" description="শুধু Pro Reseller membership — একবার Activate করলেই স্থায়ীভাবে চালু থাকবে।" />
      <section className="panel space-y-4 p-5">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-primary/10 p-3 text-primary"><Wallet className="h-6 w-6" /></div>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted-foreground">Current Wallet</p>
            <p className="text-xl font-bold">{money(displayedBalance, currency)}</p>
          </div>
        </div>
        {proActive ? (
          <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
            <div className="flex items-center gap-2 font-bold text-emerald-600"><BadgeCheck className="h-5 w-5" /> Pro Reseller Activated</div>
            <p className="text-sm text-muted-foreground">আপনার Pro Reseller Access স্থায়ীভাবে Active আছে। পুনরায় ১৫ দিনের Cycle বা ৳৫০০ Verify লাগবে না।</p>
            {profile?.pro_reseller_verified && <span className="inline-flex rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-600">Pro Reseller Verified</span>}
          </div>
        ) : (
          <div className="space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold">Pro Reseller Activation</h3>
              <span className="rounded-full bg-amber-500/10 px-2 py-1 text-xs font-semibold text-amber-600">Activation Pending</span>
            </div>
            <p className="text-sm text-muted-foreground">Wallet-এ কমপক্ষে ৳৫০০ Balance রাখুন। Verify করলে একবারই ৳১০০ Activation Fee কাটা হবে এবং ঠিক ৳৪০০ অবশিষ্ট থাকবে (যদি Wallet-এ ৳৫০০ থাকে)।</p>
            <div className="grid grid-cols-3 gap-2 text-center text-xs">
              <div className="rounded-lg bg-background p-2"><p className="text-muted-foreground">Required</p><p className="mt-1 font-bold">৳৫০০</p></div>
              <div className="rounded-lg bg-background p-2"><p className="text-muted-foreground">Wallet Balance</p><p className="mt-1 font-bold">{money(displayedBalance, currency)}</p></div>
              <div className="rounded-lg bg-background p-2"><p className="text-muted-foreground">Still Needed</p><p className="mt-1 font-bold text-destructive">{money(short, currency)}</p></div>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-all" style={{ width: `${Math.min(100, displayedBalance / 5)}%` }} /></div>
            <div className="rounded-lg bg-background p-3 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">One-time activation fee</span><strong>৳১০০</strong></div>
              <div className="mt-1 flex justify-between"><span className="text-muted-foreground">Balance after verify (at ৳৫০০)</span><strong>৳৪০০</strong></div>
            </div>
            {short > 0 && <p className="text-sm font-medium text-destructive">আরও {money(short, currency)} Wallet-এ যোগ করুন।</p>}
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button asChild variant="outline" className="flex-1"><Link to="/dashboard/wallet">Add Balance</Link></Button>
              <Button className="flex-1" disabled={verifyBusy || loading || displayedBalance < 500} onClick={() => void verify()}>
                {verifyBusy ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Verifying…</> : "Verify & Activate Pro"}
              </Button>
            </div>
          </div>
        )}
      </section>
      <section className="panel space-y-3 p-4">
        <h3 className="font-bold">Pro Reseller Benefits</h3>
        <ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground">
          <li>Pro Reseller-এর বিশেষ মূল্য ও Discount সুবিধা।</li>
          <li>Pro Reseller Verified Badge।</li>
          <li>Panel-এর Device / Key Reset সুবিধা।</li>
          <li>প্রতি মাসের ১ তারিখে নির্ধারিত Panel ৭ দিনের জন্য ফ্রি Access (শর্তসাপেক্ষ)।</li>
        </ul>
        <p className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">Normal Reseller, Bundle, Upgrade/Downgrade এবং ১৫ দিনের ৳৫০০ Credit Cycle আর প্রযোজ্য নয়। Pro Activation একবারের জন্য: Wallet-এ ৳৫০০ থাকতে হবে, Verify করলে ৳১০০ Fee কেটে Pro চালু হবে।</p>
      </section>
    </div>
  );
}
