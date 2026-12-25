import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

export function AddFund({ initialAmount, indianPaymentLink }: { initialAmount?: number; autoStart?: boolean; indianPaymentLink?: string }) {
  const { profileLoading } = useAuth();
  const [method, setMethod] = useState<"bkash" | "nagad">("bkash");
  const [amount, setAmount] = useState(initialAmount ? String(Math.max(50, Math.ceil(initialAmount))) : "");
  const [trx, setTrx] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (profileLoading || busy) return;
    if (!Number.isFinite(Number(amount)) || Number(amount) < 50 || !/^[A-Z0-9]{6,32}$/.test(trx.trim().toUpperCase())) { toast.error("সঠিক পরিমাণ ও TRX ID দিন"); return; }
    setBusy(true);
    try {
      const { data: id, error } = await (supabase as any).rpc("submit_manual_deposit", { p_method: method, p_amount: Number(amount), p_trx: trx.trim() });
      if (error) throw error;
      setTrx(""); setAmount("");
      toast.success("Deposit request submitted. Admin যাচাই করলে ব্যালেন্স যোগ হবে।");
      const { data: session } = await supabase.auth.getSession();
      if (session.session?.access_token) {
        const res = await fetch("/api/manual-deposit-notify", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.session.access_token }, body: JSON.stringify({ id }) });
        if (!res.ok) toast.error("Request জমা হয়েছে; Telegram notification ব্যর্থ। Admin Payments দেখুন।");
      }
    } catch (e) { toast.error(String((e as {message?: string}).message || "Deposit request failed")); }
    finally { setBusy(false); }
  };
  return <div className="panel w-full space-y-3 p-4">
    <h2 className="font-semibold">Manual Add Fund</h2>
    <div className="flex gap-2">{(["bkash","nagad"] as const).map(m => <Button key={m} variant={method === m ? "default" : "secondary"} onClick={() => setMethod(m)}>{m === "bkash" ? "bKash" : "Nagad"}</Button>)}</div>
    <p className="text-sm">Send Money to {method === "bkash" ? "bKash" : "Nagad"}:</p>
    <p className="text-xl font-bold">01956264913</p>
    <p className="text-sm text-muted-foreground">পেমেন্টের পর amount ও TRX ID দিয়ে submit করুন। Admin যাচাই করে balance যোগ করবেন।</p>
    <div className="flex flex-wrap gap-2">{[50,100,500,1000].map(v => <Button key={v} variant="secondary" onClick={() => setAmount(String(v))}>৳{v}</Button>)}</div>
    <Input type="number" min={50} placeholder="Amount (BDT)" value={amount} onChange={e => setAmount(e.target.value)} />
    <Input placeholder="Transaction ID" value={trx} onChange={e => setTrx(e.target.value.toUpperCase())} />
    <Button className="w-full" disabled={busy} onClick={() => void submit()}>{busy ? "Submitting…" : "Submit payment"}</Button>
    {indianPaymentLink && <Button asChild variant="outline"><a href={indianPaymentLink} target="_blank" rel="noreferrer">Indian Payment / UPI</a></Button>}
  </div>;
}
