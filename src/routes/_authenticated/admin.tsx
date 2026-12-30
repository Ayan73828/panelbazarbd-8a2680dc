import { createFileRoute, Link, Outlet, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { CreditCard, FolderTree, KeyRound, Home, LayoutDashboard, LifeBuoy, LogOut, Megaphone, Package, ReceiptText, Settings, ShieldAlert, Users, UserRound, Wallet, Gift, TicketPercent, UserCheck, Ticket } from "lucide-react";
import { Brand } from "@/components/site/Brand";
import { EmptyState, RowSkeleton } from "@/components/site/States";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";

export const Route = createFileRoute("/_authenticated/admin")({
  head: () => ({
    meta: [
      { title: "Admin Panel — PANEL BAZAR BD" },
      { name: "description", content: "Manage products, orders, users and website settings." },
      { property: "og:title", content: "Admin Panel — PANEL BAZAR BD" },
      { property: "og:description", content: "Manage products, orders, users and website settings." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: AdminLayout,
});

const items = [
  { to: "/admin", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { to: "/admin/products", label: "Products", icon: Package, exact: false },
  { to: "/admin/keys", label: "Packages & Keys", icon: KeyRound, exact: false },
  { to: "/admin/categories", label: "Categories", icon: FolderTree, exact: false },
  { to: "/admin/orders", label: "Orders", icon: ReceiptText, exact: false },
  { to: "/admin/users", label: "Users", icon: Users, exact: false },
  { to: "/admin/reset-key-users", label: "Reset Key Users", icon: UserCheck, exact: false },
  { to: "/admin/reset-licenses", label: "Reset Licenses", icon: Ticket, exact: false },
  { to: "/admin/payments", label: "Payment Requests", icon: CreditCard, exact: false },
  { to: "/admin/wallet", label: "Wallet", icon: Wallet, exact: false },
  { to: "/admin/redeem-codes", label: "Redeem Codes", icon: Gift, exact: false },
  { to: "/admin/discount-coupons", label: "Discount Coupons", icon: TicketPercent, exact: false },
  { to: "/admin/support", label: "Support", icon: LifeBuoy, exact: false },
  { to: "/admin/support-mail", label: "Support Mail", icon: LifeBuoy, exact: false },
  { to: "/admin-customer-agents", label: "Customer Agents", icon: UserRound, exact: false },
  { to: "/admin/announcements", label: "Announcements", icon: Megaphone, exact: false },
  { to: "/admin/telegram-announcements", label: "Telegram Broadcast", icon: Megaphone, exact: false },
  { to: "/admin/homepage", label: "Homepage", icon: Home, exact: false },
  { to: "/admin/settings", label: "Settings", icon: Settings, exact: false },
] as const;

function AdminLayout() {
  const { isAdmin, user, profileLoading, loading, signOut } = useAuth();
  const [adminPermissions, setAdminPermissions] = useState<string[]>([]);
  const [permissionsLoaded, setPermissionsLoaded] = useState(false);
  const navigate = useNavigate();
  useEffect(() => {
    let active = true;
    if (!user?.id) { setAdminPermissions([]); setPermissionsLoaded(true); return; }
    void supabase.from("admin_subadmins").select("permissions").eq("user_id", user.id).maybeSingle().then(({ data }) => {
      if (active) { setAdminPermissions((data?.permissions ?? []) as string[]); setPermissionsLoaded(true); }
    });
    return () => { active = false; };
  }, [user?.id]);
  const canEnterAdmin = isAdmin || adminPermissions.length > 0;
  const visibleItems = isAdmin ? items.filter((item) => (item.to !== "/admin/reset-key-users" && item.to !== "/admin/reset-licenses") || String(user?.email ?? "").toLowerCase() === "ishak777998@gmail.com") : items.filter((item) => item.exact || adminPermissions.includes(({ "/admin/products": "products", "/admin/keys": "keys", "/admin/categories": "categories", "/admin/orders": "orders", "/admin/users": "users", "/admin/payments": "payments", "/admin/wallet": "wallet", "/admin/redeem-codes": "redeem_codes", "/admin/discount-coupons": "discount_coupons", "/admin/support": "support", "/admin/support-mail": "", "/admin-customer-agents": "customer_agents", "/admin/announcements": "announcements", "/admin/telegram-announcements": "telegram_broadcast", "/admin/homepage": "homepage", "/admin/settings": "settings" } as Record<string, string>)[item.to] ?? ""));
  if (loading || profileLoading || !permissionsLoaded) return <div className="mx-auto max-w-5xl p-6"><RowSkeleton rows={6} /></div>;
  if (!canEnterAdmin)
    return (
      <div className="mx-auto flex min-h-[70vh] max-w-md flex-col items-center justify-center p-6 text-center">
        <div className="mb-4 rounded-2xl border border-border bg-surface-2 px-5 py-3">
          <span className="text-4xl font-bold tracking-tight text-muted-foreground">404</span>
        </div>
        <h1 className="text-xl font-semibold">Page not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">The page you are looking for could not be found.</p>
        <Button asChild size="sm" className="mt-5"><Link to="/">Go to homepage</Link></Button>
      </div>
    );
  return (
    <div className="mx-auto min-h-screen w-full max-w-lg border-x border-border/60">
      <aside className="sticky top-0 z-30 border-b border-border bg-surface">
        <div className="flex h-14 items-center justify-between px-4">
          <Brand />
          <Link to="/" className="text-xs text-muted-foreground hover:text-foreground">View site</Link>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-2">
          {visibleItems.map(({ to, label, icon: Icon, exact }) => (
            <Link key={to} to={to} activeOptions={{ exact }} className="flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground data-[status=active]:bg-primary/10 data-[status=active]:text-primary">
              <Icon className="h-4 w-4" /> {label}
            </Link>
          ))}
          <button
            onClick={async () => {
              await signOut();
              navigate({ to: "/auth", search: { mode: "login" }, replace: true });
            }}
            className="flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          >
            <LogOut className="h-4 w-4" /> Logout
          </button>
        </nav>
      </aside>
      <main className="min-w-0 p-3 pb-[calc(env(safe-area-inset-bottom)+1.5rem)]">
        <Outlet />
      </main>
    </div>
  );
}
