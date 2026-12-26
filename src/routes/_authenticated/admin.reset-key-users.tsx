import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { UserPlus, Trash2, ShieldCheck, Clock3, Check, X } from "lucide-react";
import { AdminHeader } from "@/components/admin/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  adminAddResetKeyUser, adminListResetKeyUsers, adminRemoveResetKeyUser,
  adminListResetDeviceRequests, adminReviewResetDeviceRequest,
} from "@/lib/admin.functions";

type AllowedUser = { telegram_chat_id: number; created_at: string; expires_at: string | null };
type AccessRequest = { id: string; telegram_chat_id: number; telegram_username: string | null; first_name: string | null; status: string; requested_at: string };

export const Route = createFileRoute("/_authenticated/admin/reset-key-users")({ component: ResetKeyUsersPage });

function ResetKeyUsersPage() {
  const listUsers = useServerFn(adminListResetKeyUsers);
  const addUser = useServerFn(adminAddResetKeyUser);
  const removeUser = useServerFn(adminRemoveResetKeyUser);
  const listRequests = useServerFn(adminListResetDeviceRequests);
  const reviewRequest = useServerFn(adminReviewResetDeviceRequest);
  const [chatId, setChatId] = useState("");
  const [durationHours, setDurationHours] = useState("24");
  const [users, setUsers] = useState<AllowedUser[]>([]);
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [requestDurations, setRequestDurations] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try {
      const [userRows, requestRows] = await Promise.all([listUsers(), listRequests()]);
      setUsers(userRows as AllowedUser[]);
      setRequests(requestRows as AccessRequest[]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load Reset Devices access");
    }
  };
  useEffect(() => { void refresh(); }, []);

  const add = async () => {
    const hours = Number(durationHours);
    if (!/^-?\\d{5,20}$/.test(chatId.trim())) { toast.error("Enter a valid Telegram Chat ID"); return; }
    if (!Number.isInteger(hours) || hours < 1 || hours > 87600) { toast.error("Duration must be 1–87,600 hours"); return; }
    setBusy(true);
    try {
      await addUser({ data: { telegramChatId: chatId.trim(), durationHours: hours } });
      setChatId("");
      toast.success("Reset Devices Premium access granted");
      await refresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not add Telegram Chat ID"); }
    finally { setBusy(false); }
  };

  const remove = async (value: number) => {
    setBusy(true);
    try {
      await removeUser({ data: { telegramChatId: String(value) } });
      toast.success("Premium access removed");
      await refresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not remove access"); }
    finally { setBusy(false); }
  };

  const review = async (requestId: string, approve: boolean) => {
    const hours = Number(requestDurations[requestId] ?? "24");
    if (approve && (!Number.isInteger(hours) || hours < 1 || hours > 87600)) {
      toast.error("Enter a valid duration in hours"); return;
    }
    setBusy(true);
    try {
      await reviewRequest({ data: { requestId, approve, ...(approve ? { durationHours: hours } : {}) } });
      toast.success(approve ? "Premium access approved" : "Request rejected");
      await refresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not review request"); }
    finally { setBusy(false); }
  };

  const formatDate = (value: string | null) => value
    ? new Date(value).toLocaleString("en-BD", { dateStyle: "medium", timeStyle: "short" })
    : "No expiry";

  return (
    <div className="space-y-4">
      <AdminHeader title="Reset Devices Premium Access" description="Grant temporary Reset Devices access by Telegram Chat ID and review reseller access requests." />
      <section className="panel space-y-3 p-4">
        <div className="flex items-center gap-2 font-semibold"><UserPlus className="h-5 w-5 text-primary" /> Add Premium User</div>
        <Input inputMode="numeric" autoComplete="off" placeholder="Telegram Chat ID (e.g. 123456789)" value={chatId} onChange={(e) => setChatId(e.target.value)} />
        <label className="block text-sm text-muted-foreground">Access duration (hours)</label>
        <Input type="number" min="1" max="87600" value={durationHours} onChange={(e) => setDurationHours(e.target.value)} />
        <Button className="w-full" disabled={busy} onClick={() => void add()}><UserPlus className="mr-2 h-4 w-4" /> Add User</Button>
        <p className="text-xs text-muted-foreground">Example: 24 = 1 day, 168 = 7 days, 720 = 30 days. Access expires automatically.</p>
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between"><h2 className="font-semibold">Pending Premium Requests</h2><span className="text-xs text-muted-foreground">{requests.filter((r) => r.status === "pending").length} pending</span></div>
        {requests.filter((r) => r.status === "pending").length === 0
          ? <div className="panel p-4 text-sm text-muted-foreground">No pending Reset Devices requests.</div>
          : requests.filter((r) => r.status === "pending").map((request) => (
            <div key={request.id} className="panel space-y-3 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0"><p className="font-medium">{request.telegram_username ? "@" + request.telegram_username : request.first_name || "Telegram user"}</p><p className="text-xs text-muted-foreground">Chat ID: {request.telegram_chat_id}</p><p className="text-xs text-muted-foreground">Requested: {formatDate(request.requested_at)}</p></div>
                <span className="rounded-full bg-amber-500/10 px-2 py-1 text-xs text-amber-600">Pending</span>
              </div>
              <label className="block text-xs text-muted-foreground">Approve duration (hours)</label>
              <Input type="number" min="1" max="87600" value={requestDurations[request.id] ?? "24"} onChange={(e) => setRequestDurations((old) => ({ ...old, [request.id]: e.target.value }))} />
              <div className="grid grid-cols-2 gap-2">
                <Button disabled={busy} onClick={() => void review(request.id, true)}><Check className="mr-2 h-4 w-4" /> Approve</Button>
                <Button disabled={busy} variant="outline" onClick={() => void review(request.id, false)}><X className="mr-2 h-4 w-4" /> Reject</Button>
              </div>
            </div>
          ))}
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">Authorized Telegram Users ({users.length})</h2>
        {users.length === 0 ? <div className="panel p-4 text-sm text-muted-foreground">No Premium users have been added.</div> : users.map((u) => (
          <div key={u.telegram_chat_id} className="panel flex items-center justify-between gap-3 p-3">
            <div className="min-w-0"><p className="text-sm font-medium">Chat ID: {u.telegram_chat_id}</p><p className="flex items-center gap-1 text-xs text-muted-foreground"><Clock3 className="h-3 w-3" /> Expires: {formatDate(u.expires_at)}</p></div>
            <Button size="icon" variant="ghost" disabled={busy} aria-label={"Remove " + u.telegram_chat_id} onClick={() => void remove(u.telegram_chat_id)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
          </div>
        ))}
      </section>
      <div className="flex items-center gap-2 text-xs text-muted-foreground"><ShieldCheck className="h-4 w-4" /> Every Check and Reset action is verified server-side against the Telegram Chat ID and expiry.</div>
    </div>
  );
}
