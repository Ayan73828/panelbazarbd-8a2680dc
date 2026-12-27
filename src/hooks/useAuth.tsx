import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import type { Session, User } from "@supabase/supabase-js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type Profile = {
  id: string;
  name: string;
  username: string | null;
  email: string | null;
  phone: string | null;
  referral_code?: string | null;
  balance: number;
  is_active: boolean;
  is_reseller: boolean;
  is_pro_reseller: boolean;
  pro_reseller_cycle_started_at?: string | null;
  pro_reseller_cycle_deadline?: string | null;
  pro_reseller_verified?: boolean;
  pro_reseller_verified_at?: string | null;
  pro_reseller_package_purchased?: boolean;
  pro_reseller_package_purchased_at?: string | null;
  reseller_discount_percent: number;
  created_at: string;
};

type AuthContextValue = {
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  isAdmin: boolean;
  isOwner: boolean;
  loading: boolean;
  profileLoading: boolean;
  signOut: () => Promise<void>;
  refresh: () => void;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();
  const router = useRouter();

  useEffect(() => {
    const { data: sub } = supabase.auth.onAuthStateChange((event, nextSession) => {
      setSession(nextSession);
      setLoading(false);
      if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED") {
        void router.invalidate();
        if(event !== "SIGNED_OUT") void queryClient.invalidateQueries();
      }
      if (!nextSession) queryClient.removeQueries({ queryKey: ["me"] });
    });
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session ?? null);
      setLoading(false);
    });
    return () => sub.subscription.unsubscribe();
  }, [queryClient, router]);

  const userId = session?.user?.id ?? null;

  const meQuery = useQuery({
    queryKey: ["me", userId],
    enabled: !!userId,
    queryFn: async () => {
      if (!userId) return { profile: null, isAdmin: false, isOwner: false };
      const {error: bootstrapError} = await supabase.rpc("ensure_profile");
      if (bootstrapError) throw bootstrapError;
      const [{ data: profile }, { data: roles }] = await Promise.all([
        supabase.from("profiles").select("*").eq("id", userId).maybeSingle(),
        supabase.from("user_roles").select("user_id, role, created_at"),
      ]);
      const adminRows = (roles ?? []).filter((r) => r.role === "admin").sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
      return {
        profile: (profile as Profile | null) ?? null,
        isAdmin: adminRows.some((r) => r.user_id === userId),
        // The first-created admin is treated as the site owner; the current schema only has user/admin roles.
        isOwner: adminRows[0]?.user_id === userId,
      };
    },
  });

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user: session?.user ?? null,
      profile: meQuery.data?.profile ?? null,
      isAdmin: !!meQuery.data?.isAdmin,
      isOwner: !!meQuery.data?.isOwner,
      loading,
      profileLoading: !!userId && meQuery.isLoading,
      signOut: async () => {
        await queryClient.cancelQueries();
        queryClient.clear();
        await supabase.auth.signOut();
        await router.navigate({to:"/auth",replace:true});
      },
      refresh: () => {
        queryClient.invalidateQueries({ queryKey: ["me"] });
      },
    }),
    [session, meQuery.data, meQuery.isLoading, loading, userId, queryClient, router],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
