import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { ArrowUpRight, AtSign, CheckCircle2, Mail, Phone, Save, ShieldCheck, Sparkles, UserRound } from "lucide-react";
import { PageHeader } from "@/components/site/SiteLayout";
import { errMsg } from "@/components/site/Confirm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

export const Route = createFileRoute("/_authenticated/dashboard/profile")({
  component: ProfilePage,
});

const schema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  username: z.string().trim().regex(/^[a-zA-Z0-9_]{3,30}$/, "Username: 3-30 letters, numbers or _"),
  phone: z.string().trim().max(20),
});

function ProfilePage() {
  const { profile, refresh } = useAuth();
  const [form, setForm] = useState({ name: "", username: "", phone: "" });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (profile) setForm({ name: profile.name ?? "", username: profile.username ?? "", phone: profile.phone ?? "" });
  }, [profile]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const parsed = schema.safeParse(form);
    if (!parsed.success) { toast.error(parsed.error.issues[0]?.message ?? "Invalid input"); return; }
    setSaving(true);
    const { error } = await supabase.from("profiles").update(parsed.data).eq("id", profile!.id);
    setSaving(false);
    if (error) { toast.error(error.code === "23505" ? "Username is already taken" : errMsg(error)); return; }
    toast.success("Profile updated");
    refresh();
  }

  const initials = (form.name || profile?.email || "U").trim().slice(0, 1).toUpperCase();

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <PageHeader title="My Profile" description="Manage your personal information and account details." />

      <section className="relative isolate overflow-hidden rounded-2xl border border-primary/20 bg-gradient-to-br from-primary/15 via-card to-card p-5 shadow-lg shadow-primary/5 sm:p-7">
        <div className="pointer-events-none absolute -right-12 -top-16 h-48 w-48 rounded-full bg-primary/15 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-20 left-1/3 h-40 w-40 rounded-full bg-primary/10 blur-3xl" />
        <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center">
          <div className="relative mx-auto sm:mx-0">
            <div className="absolute -inset-1.5 animate-pulse rounded-full bg-gradient-to-br from-primary/60 to-primary/10 blur-sm" />
            <div className="relative flex h-20 w-20 items-center justify-center rounded-full border-4 border-background bg-gradient-to-br from-primary to-primary/60 text-3xl font-black text-primary-foreground shadow-xl">
              {initials}
            </div>
            <span className="absolute bottom-0 right-0 flex h-6 w-6 items-center justify-center rounded-full border-2 border-background bg-emerald-500 text-white"><CheckCircle2 className="h-3.5 w-3.5" /></span>
          </div>
          <div className="min-w-0 flex-1 text-center sm:text-left">
            <div className="mb-1 inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-primary">
              <Sparkles className="h-3 w-3" /> Account overview
            </div>
            <h2 className="truncate text-2xl font-extrabold tracking-tight">{form.name || "Your Profile"}</h2>
            <p className="mt-1 truncate text-sm text-muted-foreground">{profile?.email || "No email available"}</p>
            <div className="mt-3 flex flex-wrap justify-center gap-2 sm:justify-start">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-background/80 px-3 py-1.5 text-xs font-semibold text-foreground shadow-sm"><ShieldCheck className="h-3.5 w-3.5 text-emerald-500" /> Account protected</span>
              {form.username && <span className="inline-flex items-center gap-1.5 rounded-full bg-background/80 px-3 py-1.5 text-xs font-semibold text-muted-foreground shadow-sm"><AtSign className="h-3.5 w-3.5" /> {form.username}</span>}
            </div>
          </div>
          <div className="hidden shrink-0 rounded-2xl border border-primary/15 bg-background/70 p-3 text-primary sm:block"><UserRound className="h-7 w-7" /></div>
        </div>
      </section>

      <form onSubmit={save} className="overflow-hidden rounded-2xl border border-border/80 bg-card shadow-xl shadow-black/5">
        <div className="flex items-center justify-between border-b border-border/70 px-5 py-4 sm:px-6">
          <div>
            <h3 className="text-base font-bold tracking-tight">Personal information</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">Keep your account details up to date.</p>
          </div>
          <span className="rounded-xl bg-primary/10 p-2.5 text-primary"><UserRound className="h-5 w-5" /></span>
        </div>

        <div className="grid gap-5 p-5 sm:grid-cols-2 sm:gap-6 sm:p-6">
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="profile-email" className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted-foreground"><Mail className="h-3.5 w-3.5" /> Email address</Label>
            <div className="relative">
              <Input id="profile-email" value={profile?.email ?? ""} disabled className="h-12 rounded-xl border-dashed bg-muted/60 pl-4 pr-28 text-sm opacity-100" />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[10px] font-bold text-emerald-600"><CheckCircle2 className="h-3 w-3" /> Registered</span>
            </div>
            <p className="text-[11px] text-muted-foreground">Your registered email is shown here and cannot be edited.</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="n" className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted-foreground"><UserRound className="h-3.5 w-3.5" /> Full name</Label>
            <Input id="n" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Enter your full name" className="h-12 rounded-xl px-4 text-sm transition-all focus-visible:ring-2 focus-visible:ring-primary/30" />
          </div>

          <div className="space-y-2">
            <Label htmlFor="u" className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted-foreground"><AtSign className="h-3.5 w-3.5" /> Username</Label>
            <Input id="u" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} placeholder="Choose a username" className="h-12 rounded-xl px-4 text-sm transition-all focus-visible:ring-2 focus-visible:ring-primary/30" />
            <p className="text-[11px] text-muted-foreground">3–30 characters · letters, numbers and underscore.</p>
          </div>

          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="p" className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted-foreground"><Phone className="h-3.5 w-3.5" /> Phone number</Label>
            <Input id="p" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="Enter your phone number" className="h-12 rounded-xl px-4 text-sm transition-all focus-visible:ring-2 focus-visible:ring-primary/30" />
          </div>
        </div>

        <div className="flex flex-col-reverse gap-3 border-t border-border/70 bg-muted/20 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p className="text-[11px] text-muted-foreground">Changes are saved securely to your account.</p>
          <Button type="submit" disabled={saving || !profile} className="h-11 rounded-xl px-6 font-bold shadow-md shadow-primary/20 transition-all hover:-translate-y-0.5 hover:shadow-lg">
            {saving ? <><span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent" /> Saving…</> : <><Save className="mr-2 h-4 w-4" /> Save changes <ArrowUpRight className="ml-2 h-4 w-4" /></>}
          </Button>
        </div>
      </form>
    </div>
  );
}
