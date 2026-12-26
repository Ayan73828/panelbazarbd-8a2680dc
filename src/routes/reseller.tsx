import { createFileRoute, Link } from "@tanstack/react-router";
import { BadgeCheck, Check, KeyRound, ShieldCheck, Sparkles } from "lucide-react";
import { SiteLayout, PageHeader } from "@/components/site/SiteLayout";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";

export const Route = createFileRoute("/reseller")({
  head: () => ({
    meta: [
      { title: "Pro Reseller Dashboard — PANEL BAZAR BD" },
      { name: "description", content: "Pro Reseller benefits and activation requirements." },
      { name: "robots", content: "index,follow" },
      { property: "og:title", content: "Pro Reseller Dashboard — PANEL BAZAR BD" },
      { property: "og:description", content: "Explore Pro Reseller membership benefits and activation." },
      { property: "og:url", content: "https://panelbazarbd.shop/reseller" },
    ],
    links: [{ rel: "canonical", href: "https://panelbazarbd.shop/reseller" }],
  }),
  component: PublicResellerPage,
});

function PublicResellerPage() {
  const { user, loading } = useAuth();
  return (
    <SiteLayout>
      <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 sm:py-9">
        <PageHeader title="Pro Reseller Dashboard" description="একটি মাত্র Reseller Membership — Pro Reseller।" />
        <section className="rounded-3xl border border-primary/20 bg-gradient-to-br from-primary/10 via-background to-background p-5 sm:p-8">
          <div className="flex items-center gap-2 text-sm font-semibold text-primary"><Sparkles className="h-4 w-4" /> PANEL BAZAR BD PRO RESELLER</div>
          <h1 className="mt-3 max-w-2xl text-2xl font-black tracking-tight sm:text-4xl">Pro Reseller সুবিধা এক জায়গায়</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-muted-foreground">Pro Reseller চালু করতে Wallet-এ কমপক্ষে ৳৫০০ Balance রাখুন। Verify & Activate করলে একবারের জন্য ৳১০০ Fee কাটা হবে; ৳৫০০ থাকলে ৳৪০০ Wallet-এ থাকবে। কোনো আলাদা Package Price বা Normal Reseller প্রয়োজন নেই।</p>
          {!loading && <div className="mt-5 flex flex-wrap gap-2">
            {user ? <Button asChild><Link to="/dashboard/reseller">Go to Pro Reseller Dashboard</Link></Button> : <><Button asChild><Link to="/auth" search={{ mode: "register" }}>Create Account</Link></Button><Button asChild variant="outline"><Link to="/auth" search={{ mode: "login" }}>Login</Link></Button></>}
          </div>}
        </section>
        <section className="panel space-y-4 p-5">
          <div className="flex items-center gap-2"><BadgeCheck className="h-5 w-5 text-primary" /><h2 className="text-lg font-bold">Pro Reseller Activation</h2></div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl bg-muted p-4"><p className="text-xs text-muted-foreground">Minimum Wallet Balance</p><p className="mt-1 text-2xl font-black">৳৫০০</p></div>
            <div className="rounded-xl bg-muted p-4"><p className="text-xs text-muted-foreground">One-time Activation Fee</p><p className="mt-1 text-2xl font-black">৳১০০</p></div>
            <div className="rounded-xl bg-muted p-4"><p className="text-xs text-muted-foreground">Balance after Verify</p><p className="mt-1 text-2xl font-black">৳৪০০</p></div>
          </div>
          <p className="text-sm text-muted-foreground">Wallet-এ আগে থেকে থাকা Balance-সহ মোট Balance ৳৫০০ বা তার বেশি হলে Verify করা যাবে। Verify সফল হলে ৳১০০ একবার কেটে Pro Reseller স্থায়ীভাবে Active হবে। এরপর আর ১৫ দিনের Cycle বা পুনরায় ৳৫০০ Deposit লাগবে না।</p>
        </section>
        <section className="panel space-y-3 p-5">
          <h2 className="text-lg font-bold">Pro Reseller Benefits</h2>
          <ul className="space-y-2 text-sm text-muted-foreground">
            <li className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-primary" /> Pro Reseller-এর বিশেষ মূল্য ও Discount সুবিধা</li>
            <li className="flex gap-2"><BadgeCheck className="h-4 w-4 shrink-0 text-primary" /> Pro Reseller Verified Badge</li>
            <li className="flex gap-2"><KeyRound className="h-4 w-4 shrink-0 text-primary" /> Panel-এর Device অথবা Key Reset সুবিধা</li>
            <li className="flex gap-2"><ShieldCheck className="h-4 w-4 shrink-0 text-primary" /> প্রতি মাসের ১ তারিখে নির্ধারিত Panel-এর ৭ দিনের Free Access (শর্তসাপেক্ষ)</li>
          </ul>
        </section>
        <section className="rounded-2xl border border-border p-5">
          <h2 className="font-bold">গুরুত্বপূর্ণ</h2>
          <p className="mt-2 text-sm text-muted-foreground">Normal Reseller, তার Activation ও Percentage Discount, Bundle, ৳২৫০ Upgrade/Downgrade এবং পুরোনো ১৫ দিনের ৳৫০০ Credit Cycle আর নেই। শুধু Pro Reseller থাকবে।</p>
        </section>
      </div>
    </SiteLayout>
  );
}
