import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AdminHeader, db, Loadable } from "@/components/admin/kit";
import { formatDate, StatusBadge } from "@/components/site/Confirm";
import { EmptyState } from "@/components/site/States";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSettings } from "@/hooks/useSite";
import { money } from "@/lib/site";
import { adminSendManualDepositDecisionEmail } from "@/lib/admin.functions";

export const Route = createFileRoute("/_authenticated/admin/payments")({ component: AdminPayments });

const STATUSES = ["all", "completed", "invalid", "used", "rejected", "pending"];

function AdminPayments() {
  const { settings } = useSettings();
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const q = useQuery({
    queryKey: ["admin", "payments"],
    queryFn: async () => {
      const [p, u] = await Promise.all([
        db.from("payments").select("*").order("created_at", { ascending: false }).limit(500),
        db.from("profiles").select("id,name,username,email"),
      ]);
      if (p.error) throw p.error;
      const users = new Map((u.data ?? []).map((x: { id: string }) => [x.id, x]));
      return (p.data ?? []).map((x: { user_id: string }) => ({ ...x, user: users.get(x.user_id) })) as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    },
  });
  const [busy, setBusy] = useState("");
  const review = async (id: string, approve: boolean) => {
    if (!window.confirm(approve ? "Payment received? Approve and credit balance?" : "Reject this payment?")) return;
    setBusy(id);
    try {
      const { data, error } = await db.rpc("review_manual_deposit", { p_id: id, p_approve: approve });
      if (error) throw error;
      toast.success(data === "OK" ? "Balance credited" : data === "REJECTED" ? "Rejected" : "Already reviewed");
      // Always check the finalized payment row after the review RPC succeeds.
      // Do not gate the email on a particular RPC return string: deployments may
      // return a different success representation while the payment is already finalized.
      try {
        const notice = await adminSendManualDepositDecisionEmail({ data: { paymentId: id } });
        if (notice.sent) toast.success("Deposit decision email sent to customer");
        else toast.message("Deposit updated; customer has no valid email address");
      } catch (emailError) {
        toast.error("Deposit updated, but notification email failed: " + String((emailError as { message?: string }).message || "Email error"));
      }
      await q.refetch();
    } catch (e) { toast.error(String((e as { message?: string }).message || "Review failed")); }
    finally { setBusy(""); }
  };
  const s = search.toLowerCase();
  const list = (q.data ?? []).filter((p) => (status === "all" || p.status === status) && (!s || p.trx_id.toLowerCase().includes(s) || (p.user?.email ?? "").toLowerCase().includes(s) || (p.user?.username ?? "").toLowerCase().includes(s)));
  return (
    <div className="space-y-4">
      <AdminHeader title="Payment Requests" description="All website and Telegram deposit requests, with pending approvals and payment history." />
      <Input placeholder="Search TRX, username or email…" className="h-12 text-base" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="flex gap-2 overflow-x-auto pb-1">
        {STATUSES.map((x) => <Button key={x} size="sm" variant={status === x ? "default" : "secondary"} className="shrink-0 rounded-full capitalize" onClick={() => setStatus(x)}>{x}</Button>)}
      </div>
      <Loadable q={q}>
        {list.length === 0 ? <EmptyState title="No payments found" /> : (
          <div className="space-y-2">
            {list.map((p) => (
              <div key={p.id} className="panel p-3 text-sm">
                <div className="flex items-center justify-between gap-2"><span className="font-bold">{money(p.amount, settings.currency_symbol)}</span><StatusBadge status={p.status} /></div>
                <p className="text-xs text-muted-foreground">{p.user?.name || p.user?.username || "Unknown"} ({p.user?.email ?? "—"})</p>
                <p className="text-xs text-muted-foreground">{p.method === "bkash" ? "bKash" : "Nagad"} · <code>{p.trx_id}</code> · {formatDate(p.created_at)}</p>
                {p.status === "pending" && ["bkash","nagad"].includes(p.method) && <div className="mt-2 flex gap-2">
                  <Button disabled={!!busy} onClick={() => void review(p.id,true)}>Approve</Button>
                  <Button variant="destructive" disabled={!!busy} onClick={() => void review(p.id,false)}>Reject</Button>
                </div>}
              </div>
            ))}
          </div>
        )}
      </Loadable>
    </div>
  );
}
