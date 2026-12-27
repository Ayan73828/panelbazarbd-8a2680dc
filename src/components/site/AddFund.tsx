import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, Clock3, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

type DepositRequest = { id: string; status: string; created_at: string };

export function AddFund({ initialAmount, indianPaymentLink }: { initialAmount?: number; autoStart?: boolean; indianPaymentLink?: string }) {
  const { profile, profileLoading } = useAuth();
  const [method, setMethod] = useState<"bkash" | "nagad">("bkash");
  const [amount, setAmount] = useState(initialAmount ? String(Math.max(50, Math.ceil(initialAmount))) : "");
  const [trx, setTrx] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<DepositRequest | null>(null);
  const [pendingLoading, setPendingLoading] = useState(true);
  const [now, setNow] = useState(Date.now());

  const loadRequest = async () => {
    if (!profile?.id) { setPendingLoading(false); return; }
    const query = (supabase as any).from("payments").select("id,status,created_at").eq("user_id", profile.id);
    const result = pending
      ? await query.eq("id", pending.id).maybeSingle()
      : await query.eq("status", "pending").in("method", ["bkash", "nagad"]).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (result.error) return;
    const row = result.data as DepositRequest | null;
    if (row && row.status === "pending" && Date.now() - new Date(row.created_at).getTime() < 30 * 60 * 1000) {
      setPending(row);
    } else if (pending && row && row.status !== "pending") {
      setPending(row);
      window.setTimeout(() => setPending(null), 5000);
    } else {
      setPending(null);
    }
    setPendingLoading(false);
  };

  useEffect(() => {
    void loadRequest();
    const poll = window.setInterval(() => void loadRequest(), 7000);
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { window.clearInterval(poll); window.clearInterval(clock); };
  }, [pending?.id, profile?.id]);

  const submit = async () => {
    if (profileLoading || busy || pendingLoading || pending?.status === "pending") return;
    if (!Number.isFinite(Number(amount)) || Number(amount) < 50 || !/^[A-Z0-9]{6,32}$/.test(trx.trim().toUpperCase())) { toast.error("সঠিক পরিমাণ ও TRX ID দিন"); return; }
    setBusy(true);
    try {
      const { data: id, error } = await (supabase as any).rpc("submit_manual_deposit", { p_method: method, p_amount: Number(amount), p_trx: trx.trim() });
      if (error) throw error;
      setTrx(""); setAmount("");
      setPending({ id: String(id), status: "pending", created_at: new Date().toISOString() });
      toast.success("Deposit request submitted. Admin approval-এর জন্য অপেক্ষা করুন।");
      const { data: session } = await supabase.auth.getSession();
      if (session.session?.access_token) {
        const res = await fetch("/api/manual-deposit-notify", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.session.access_token }, body: JSON.stringify({ id }) });
        if (!res.ok) toast.error("Request জমা হয়েছে; Telegram notification ব্যর্থ। Admin Payments দেখুন।");
      }
    } catch (e) {
      const message = String((e as {message?: string}).message || "Deposit request failed");
      toast.error(message.includes("DEPOSIT_PENDING_WAIT") ? "আপনার আগের Deposit এখনো Pending আছে। Approval না হওয়া পর্যন্ত অপেক্ষা করুন।" : message);
      await loadRequest();
    } finally { setBusy(false); }
  };

  const secondsLeft = pending?.status === "pending" ? Math.max(0, Math.ceil((new Date(pending.created_at).getTime() + 30 * 60 * 1000 - now) / 1000)) : 0;
  const locked = pending?.status === "pending" && secondsLeft > 0;

  return <>
    <div className="panel w-full space-y-3 p-4">
      <h2 className="font-semibold">Manual Add Fund</h2>
      <div className="flex gap-2">{(["bkash","nagad"] as const).map(m => <Button key={m} variant={method === m ? "default" : "secondary"} disabled={locked} onClick={() => setMethod(m)}>{m === "bkash" ? "bKash" : "Nagad"}</Button>)}</div>
      <p className="text-sm">Send Money to {method === "bkash" ? "bKash" : "Nagad"}:</p>
      <p className="text-xl font-bold">01956264913</p>
      <p className="text-sm text-muted-foreground">পেমেন্টের পর amount ও TRX ID দিয়ে submit করুন। Admin যাচাই করে balance যোগ করবেন।</p>
      <div className="flex flex-wrap gap-2">{[50,100,500,1000].map(v => <Button key={v} variant="secondary" disabled={locked} onClick={() => setAmount(String(v))}>৳{v}</Button>)}</div>
      <Input type="number" min={50} placeholder="Amount (BDT)" value={amount} disabled={locked} onChange={e => setAmount(e.target.value)} />
      <Input placeholder="Transaction ID" value={trx} disabled={locked} onChange={e => setTrx(e.target.value.toUpperCase())} />
      <Button className="w-full" disabled={busy || pendingLoading || locked} onClick={() => void submit()}>{pendingLoading ? "Checking payment status…" : busy ? "Submitting…" : locked ? "Payment approval pending" : "Submit payment"}</Button>
      {locked && <p className="text-center text-xs text-amber-600">একটি Payment Request Pending আছে। Approval হলে আবার Deposit করতে পারবেন।</p>}
      {indianPaymentLink && <Button asChild variant="outline"><a href={indianPaymentLink} target="_blank" rel="noreferrer">Indian Payment / UPI</a></Button>}
    </div>

    {locked && <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Payment approval pending">
      <div className="relative w-full max-w-sm overflow-hidden rounded-3xl border border-white/15 bg-background p-6 text-center shadow-2xl">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-400 via-orange-500 to-amber-400" />
        <div className="relative mx-auto mb-5 flex h-24 w-24 items-center justify-center rounded-full bg-amber-500/10">
          <span className="absolute inset-0 animate-ping rounded-full border-2 border-amber-500/30" />
          <Clock3 className="h-12 w-12 animate-pulse text-amber-500" />
        </div>
        {pending.status === "pending" ? <>
          <p className="text-xs font-bold uppercase tracking-[0.22em] text-amber-600">Payment Pending</p>
          <h3 className="mt-2 text-2xl font-bold">Waiting for Approval</h3>
          <p className="mt-3 text-sm leading-6 text-muted-foreground">আপনার পেমেন্ট রিকোয়েস্ট Admin-এর কাছে পাঠানো হয়েছে। যাচাই শেষ না হওয়া পর্যন্ত নতুন Payment Request করা যাবে না।</p>
          <div className="mt-5 rounded-2xl bg-muted/70 p-4">
            <p className="text-xs text-muted-foreground">Maximum waiting window</p>
            <p className="mt-1 font-mono text-2xl font-bold tabular-nums">{String(Math.floor(secondsLeft / 60)).padStart(2,"0")}:{String(secondsLeft % 60).padStart(2,"0")}</p>
            <p className="mt-1 text-xs text-muted-foreground">Approved হলেই সঙ্গে সঙ্গে লক উঠে যাবে।</p>
          </div>
          <div className="mt-4 flex items-center justify-center gap-2 text-xs text-muted-foreground"><span className="h-2 w-2 animate-pulse rounded-full bg-amber-500" /> Live status checking</div>
          <Button asChild className="mt-5 w-full"><a href="/products">← Back to Shop</a></Button>
        </> : <>
          <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-500" />
          <h3 className="mt-3 text-xl font-bold">{pending.status === "completed" || pending.status === "approved" ? "Payment Approved!" : "Payment Request Updated"}</h3>
          <p className="mt-2 text-sm text-muted-foreground">আপনার Payment status update হয়েছে।</p>
        </>}
        <div className="mt-5 flex items-center justify-center gap-2 text-xs text-muted-foreground"><ShieldCheck className="h-4 w-4" /> Secure payment verification</div>
      </div>
    </div>}
  </>;
}
