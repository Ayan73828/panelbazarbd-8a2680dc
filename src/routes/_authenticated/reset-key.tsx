import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { LockKeyhole, RotateCcw, Search, Activity, ArrowLeft, Home } from "lucide-react";
import { supplierResetKeyAction } from "@/lib/admin.functions";
import { PageHeader } from "@/components/site/SiteLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const Route = createFileRoute("/_authenticated/reset-key")({ component: ResetKeyPage });

function ResetKeyPage() {
  const runAction = useServerFn(supplierResetKeyAction);
  const [providerId, setProviderId] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<unknown>(null);
  const [providers, setProviders] = useState<unknown>(null);
  const [providerOptions, setProviderOptions] = useState<{ id: number; name: string }[]>([]);
  const [status, setStatus] = useState<unknown>(null);

  const run = async (action: "reset_providers" | "reset_status" | "reset_key" | "check_key") => {
    if ((action === "reset_key" || action === "check_key") && (!providerId || !key.trim())) {
      toast.error("Provider ID and customer key are required");
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const response = await runAction({ data: {
        action,
        ...(providerId ? { providerId: Number(providerId) } : {}),
        ...(key.trim() ? { key: key.trim() } : {}),
      } });
      setResult(response);
      if (action === "reset_providers") {
        setProviders(response);
        const payload = response as { providers?: unknown[]; data?: unknown[]; result?: unknown[] };
        const list = Array.isArray(payload.providers) ? payload.providers : Array.isArray(payload.data) ? payload.data : Array.isArray(payload.result) ? payload.result : [];
        setProviderOptions(list.map((item) => {
          const row = item as Record<string, unknown>;
          return { id: Number(row.provider_id ?? row.id ?? row.product_id), name: String(row.name ?? row.hack ?? row.product_name ?? "Provider") };
        }).filter((item) => Number.isInteger(item.id) && item.id > 0));
      }
      if (action === "reset_status") setStatus(response);
      if ((response as { status?: string })?.status === "success") toast.success((response as { msg?: string }).msg || "Request completed");
      else if ((response as { status?: string })?.status === "error") toast.error((response as { msg?: string }).msg || "Supplier rejected the request");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Request failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-5 p-4 pb-28">
      <div className="flex items-center justify-between gap-2"><Button type="button" variant="outline" size="sm" onClick={() => window.history.back()}><ArrowLeft className="mr-2 h-4 w-4" /> Back</Button><Button asChild variant="ghost" size="sm"><Link to="/"><Home className="mr-2 h-4 w-4" /> Home</Link></Button></div>
      <PageHeader title="Reset Key" description="Restricted supplier key tools. Access is managed by the main admin." />
      <div className="panel space-y-3 p-4">
        <div className="flex items-center gap-2 font-semibold"><LockKeyhole className="h-5 w-5 text-primary" /> Provider & customer key</div>
        {providerOptions.length > 0 && <select className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm" value={providerId} onChange={(e) => setProviderId(e.target.value)}>
          <option value="">Select supplier hack</option>
          {providerOptions.map((provider) => <option key={provider.id} value={String(provider.id)}>{provider.name} — ID {provider.id}</option>)}
        </select>}
        <Input inputMode="numeric" placeholder="Provider ID (Hack ID)" value={providerId} onChange={(e) => setProviderId(e.target.value.replace(/\D/g, ""))} />
        <Input placeholder="Customer key" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void run("reset_providers")}><Search className="mr-2 h-4 w-4" /> Hack list</Button>
          <Button variant="outline" disabled={busy} onClick={() => void run("reset_status")}><Activity className="mr-2 h-4 w-4" /> Reset status</Button>
          <Button variant="secondary" disabled={busy} onClick={() => void run("check_key")}>Check key</Button>
          <Button disabled={busy} onClick={() => void run("reset_key")}><RotateCcw className="mr-2 h-4 w-4" /> Reset key</Button>
        </div>
        <p className="text-xs text-muted-foreground">Check key is free and does not consume the daily reset limit. Reset Key sends a real reset request to the supplier.</p>
      </div>
      {providers !== null && <section className="panel space-y-2 p-4"><h2 className="font-semibold">Hack list response</h2><pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify(providers, null, 2)}</pre></section>}
      {status !== null && <section className="panel space-y-2 p-4"><h2 className="font-semibold">Reset usage</h2><pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify(status, null, 2)}</pre></section>}
      {result !== null && <section className="panel space-y-2 p-4"><h2 className="font-semibold">Latest response</h2><pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify(result, null, 2)}</pre></section>}
    </div>
  );
}
