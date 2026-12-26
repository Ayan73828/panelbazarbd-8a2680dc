import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { UserPlus, Trash2, ShieldCheck } from "lucide-react";
import { AdminHeader } from "@/components/admin/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adminAddResetKeyUser, adminListResetKeyUsers, adminRemoveResetKeyUser } from "@/lib/admin.functions";

type AllowedUser = { email: string; created_at: string };

export const Route = createFileRoute("/_authenticated/admin/reset-key-users")({ component: ResetKeyUsersPage });

function ResetKeyUsersPage() {
  const listUsers = useServerFn(adminListResetKeyUsers);
  const addUser = useServerFn(adminAddResetKeyUser);
  const removeUser = useServerFn(adminRemoveResetKeyUser);
  const [email, setEmail] = useState("");
  const [users, setUsers] = useState<AllowedUser[]>([]);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try { setUsers(await listUsers() as AllowedUser[]); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Could not load Reset Devices users"); }
  };
  useEffect(() => { void refresh(); }, []);

  const add = async () => {
    const value = email.trim().toLowerCase();
    if (!value || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) { toast.error("Enter a valid Gmail address"); return; }
    setBusy(true);
    try {
      await addUser({ data: { email: value } });
      setEmail("");
      toast.success("Reset Devices access granted");
      await refresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not add Gmail"); }
    finally { setBusy(false); }
  };

  const remove = async (value: string) => {
    setBusy(true);
    try {
      await removeUser({ data: { email: value } });
      toast.success("Reset Devices access removed");
      await refresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not remove Gmail"); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <AdminHeader title="Reset Devices Users" description="Only Gmail addresses added here can use Reset Devices. The main admin always has access." />
      <section className="panel space-y-3 p-4">
        <div className="flex items-center gap-2 font-semibold"><UserPlus className="h-5 w-5 text-primary" /> Add Gmail access</div>
        <Input type="email" inputMode="email" autoComplete="off" placeholder="user@gmail.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Button className="w-full" disabled={busy} onClick={() => void add()}><UserPlus className="mr-2 h-4 w-4" /> Add User</Button>
        <p className="text-xs text-muted-foreground">You can add a Gmail before the user signs in. Access is granted when they use an account with the same email address.</p>
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold">Authorized Gmail accounts ({users.length})</h2>
        {users.length === 0 ? <div className="panel p-4 text-sm text-muted-foreground">No additional Reset Devices users have been added.</div> : users.map((u) => (
          <div key={u.email} className="panel flex items-center justify-between gap-3 p-3">
            <div className="min-w-0"><p className="truncate text-sm font-medium">{u.email}</p><p className="text-xs text-muted-foreground">Added {new Date(u.created_at).toLocaleDateString()}</p></div>
            <Button size="icon" variant="ghost" disabled={busy} aria-label={"Remove " + u.email} onClick={() => void remove(u.email)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
          </div>
        ))}
      </section>
      <div className="flex items-center gap-2 text-xs text-muted-foreground"><ShieldCheck className="h-4 w-4" /> Access is verified on the server for every Reset Devices request.</div>
    </div>
  );
}
