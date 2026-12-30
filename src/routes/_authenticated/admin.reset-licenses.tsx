import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Copy, KeyRound, Loader2, ShieldCheck, Sparkles, Ban } from "lucide-react";
import { AdminHeader } from "@/components/admin/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adminCreateResetLicenses, adminListResetLicenses, adminRevokeResetLicense } from "@/lib/reset-device.functions";

export const Route = createFileRoute("/_authenticated/admin/reset-licenses")({ component: AdminResetLicenses });
type License = { id: string; code: string; expires_at: string | null; is_active: boolean; used_by: string | null; redeemed_at: string | null; created_at: string };
function AdminResetLicenses() {
  const create = useServerFn(adminCreateResetLicenses);
  const list = useServerFn(adminListResetLicenses);
  const revoke = useServerFn(adminRevokeResetLicense);
  const [rows, setRows] = useState<License[]>([]);
  const [quantity, setQuantity] = useState("1");
  const [days, setDays] = useState("30");
  const [busy, setBusy] = useState(false);
  const refresh = async () => { try { setRows(await list() as License[]); } catch (e) { toast.error(e instanceof Error ? e.message : "License list failed"); } };
  useEffect(() => { void refresh(); }, []);
  const generate = async () => {
    const q = Number(quantity), d = Number(days);
    if (!Number.isInteger(q) || q < 1 || q > 100 || !Number.isInteger(d) || d < 1 || d > 3650) { toast.error("Quantity 1–100 and duration 1–3650 days"); return; }
    setBusy(true);
    try { const created = await create({ data: { quantity: q, durationDays: d } }) as License[]; toast.success(created.length + " Reset License generated"); await refresh(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "License generation failed"); }
    finally { setBusy(false); }
  };
  const copy = async (code: string) => { try { await navigator.clipboard.writeText(code); toast.success("License copied"); } catch { toast.error("Copy failed"); } };
  const disable = async (id: string) => { setBusy(true); try { await revoke({ data: { id } }); toast.success("License revoked"); await refresh(); } catch (e) { toast.error(e instanceof Error ? e.message : "Revoke failed"); } finally { setBusy(false); } };
  return <div className="space-y-4">
    <AdminHeader title="Reset License Manager" description="Generate, track and revoke website Reset Device licenses." />
    <section className="relative overflow-hidden rounded-2xl border border-primary/25 bg-gradient-to-br from-primary/10 via-card to-violet-500/10 p-4">
      <div className="absolute -right-10 -top-12 h-36 w-36 animate-pulse rounded-full bg-primary/15 blur-3xl" />
      <div className="relative flex items-center gap-2 font-bold"><Sparkles className="h-5 w-5 text-primary" /> Generate Reset License</div>
      <div className="relative mt-4 grid grid-cols-2 gap-3"><div><label className="mb-1 block text-xs text-muted-foreground">Quantity</label><Input type="number" min="1" max="100" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></div><div><label className="mb-1 block text-xs text-muted-foreground">Validity (days)</label><Input type="number" min="1" max="3650" value={days} onChange={(e) => setDays(e.target.value)} /></div></div>
      <Button className="relative mt-3 w-full" disabled={busy} onClick={() => void generate()}>{busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" />} Generate License Key</Button>
      <p className="relative mt-2 text-xs text-muted-foreground">প্রতিটি License একজন Website user একবার redeem করতে পারবে। Redeem করার পর দৈনিক ২টি Reset।</p>
    </section>
    <section className="space-y-2"><div className="flex items-center justify-between"><h2 className="font-semibold">Generated Licenses</h2><span className="text-xs text-muted-foreground">{rows.length} total</span></div>
      {rows.length === 0 ? <div className="panel p-4 text-sm text-muted-foreground">No licenses generated yet.</div> : rows.map((item) => <div key={item.id} className="panel space-y-2 p-3">
        <div className="flex items-center justify-between gap-2"><code className="break-all text-sm font-bold tracking-wide">{item.code}</code><Button size="icon" variant="ghost" onClick={() => void copy(item.code)} aria-label="Copy license"><Copy className="h-4 w-4" /></Button></div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><span className={item.is_active ? "rounded-full bg-emerald-500/10 px-2 py-1 text-emerald-600" : "rounded-full bg-destructive/10 px-2 py-1 text-destructive"}>{item.is_active ? item.used_by ? "Redeemed" : "Active" : "Revoked"}</span><span>Expires: {item.expires_at ? new Date(item.expires_at).toLocaleDateString("en-BD") : "Never"}</span></div>
        {item.used_by && <p className="break-all text-[11px] text-muted-foreground">Redeemed user: {item.used_by}</p>}
        {item.is_active && <Button size="sm" variant="outline" disabled={busy} onClick={() => void disable(item.id)}><Ban className="mr-1.5 h-3.5 w-3.5" /> Revoke</Button>}
      </div>)}
    </section>
    <div className="flex items-center gap-2 text-xs text-muted-foreground"><ShieldCheck className="h-4 w-4" /> Only authenticated admins can generate or revoke license keys.</div>
  </div>;
}
