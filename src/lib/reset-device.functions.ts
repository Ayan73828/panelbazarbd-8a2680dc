import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function assertAdmin(ctx: { supabase: any; userId: string }) {
  const { data, error } = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
  if (error || !data) throw new Error("Admin access required");
}

async function supplierRequest(action: "reset_providers" | "reset_key", providerId?: number, key?: string) {
  const apiKey = process.env["RESELLER_API_KEY"];
  if (!apiKey) throw new Error("Reset supplier is not configured");
  const body = new URLSearchParams({ api_key: apiKey, action });
  if (providerId) body.set("provider_id", String(providerId));
  if (key) body.set("key", key);
  const response = await fetch("https://adminpanels.to/api/reseller_v1.php", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "x-master-key": apiKey },
    body,
    signal: AbortSignal.timeout(45000),
  });
  const result = await response.json().catch(() => null) as Record<string, any> | null;
  if (!response.ok || !result) throw new Error("Supplier API request failed");
  return result;
}

export const getWebsiteResetAccess = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.rpc("get_reset_device_web_access");
    if (error) throw new Error(error.message);
    return data;
  });

export const redeemWebsiteResetLicense = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ code: z.string().trim().min(8).max(80) }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: result, error } = await context.supabase.rpc("redeem_reset_device_license", { p_code: data.code.toUpperCase() });
    if (error) throw new Error(error.message);
    return result;
  });

export const getWebsiteResetProviders = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    const result = await supplierRequest("reset_providers");
    const candidates = [result.providers, result.data, result.result, result.items];
    let list: any[] = [];
    for (const candidate of candidates) {
      if (Array.isArray(candidate)) { list = candidate; break; }
      if (candidate && typeof candidate === "object") {
        const nested = candidate as Record<string, any>;
        const found = [nested.providers, nested.items, nested.data, nested.result].find(Array.isArray);
        if (Array.isArray(found)) { list = found; break; }
      }
    }
    if (!list.length) {
      for (const candidate of candidates) {
        if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
          const entries = Object.entries(candidate as Record<string, unknown>).filter(([id, name]) => /^\\d+$/.test(id) && typeof name === "string");
          if (entries.length) { list = entries.map(([id, name]) => ({ id, name })); break; }
        }
      }
    }
    const fallback = [
      { id: 1, name: "ELITE HAXX FF ROOT" }, { id: 2, name: "HAXX-CKER PRO FF ANDROID" },
      { id: 3, name: "REZZX MODS ALL DEVICE FF" }, { id: 4, name: "SILENT CHEAT FF ROOT" },
      { id: 5, name: "HEX BLADE FF ROOT" }, { id: 6, name: "FLUORITE IPA DUPLICATE FF IOS" },
      { id: 7, name: "MIGUL KING IPHONE IOS FF" }, { id: 8, name: "FLASH IOS IPHONE FF" },
      { id: 9, name: "DRIPCLIENT KEY RESET" }, { id: 10, name: "FLUORITE NEW IPA FF IOS" },
      { id: 11, name: "VINTAGE IPA IOS IPHONE FF" }, { id: 12, name: "ZYTRON FF ROOT ANDROID" },
      { id: 13, name: "ANGRY MOD FF ROOT" }, { id: 14, name: "XYZ CHEATS GLOBAL IPA FF" },
      { id: 15, name: "XYZ CHEATS PROXY IPA FF" },
    ];
    const byId = new Map<number, { id: number; name: string }>(fallback.map((p) => [p.id, p]));
    for (const item of list) {
      const id = Number(item.provider_id ?? item.id ?? item.product_id);
      const name = String(item.name ?? item.hack ?? item.hack_name ?? item.provider_name ?? item.product_name ?? item.provider ?? "").trim();
      if (Number.isInteger(id) && id > 0 && name) byId.set(id, { id, name });
    }
    return [...byId.values()].sort((a, b) => a.id - b.id);
  });

export const executeWebsiteDeviceReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ providerId: z.number().int().positive(), key: z.string().trim().min(1).max(500) }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: reservation, error } = await context.supabase.rpc("reserve_reset_device_web_use");
    if (error) throw new Error(error.message);
    if (!reservation?.success) {
      if (reservation?.reason === "no_access") throw new Error("Reset access নেই। License redeem করুন অথবা Reseller activate করুন।");
      throw new Error("আজকের Reset limit শেষ। বাংলাদেশ সময় রাত ১২টায় আবার চেষ্টা করুন।");
    }
    try {
      const result = await supplierRequest("reset_key", data.providerId, data.key);
      const status = String(result.status ?? (result.success === true ? "success" : "response")).toLowerCase();
      if (result.success === false || ["error", "failed", "fail"].includes(status)) {
        throw new Error(String(result.msg ?? result.message ?? result.error ?? "Supplier rejected the reset"));
      }
      return { result, usage: reservation };
    } catch (error) {
      await context.supabase.rpc("refund_reset_device_web_use");
      throw error;
    }
  });

export const adminCreateResetLicenses = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ quantity: z.number().int().min(1).max(100), durationDays: z.number().int().min(1).max(3650) }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const rows = Array.from({ length: data.quantity }, () => ({
      code: "PBR-" + crypto.randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase(),
      expires_at: new Date(Date.now() + data.durationDays * 86400000).toISOString(),
      created_by: context.userId,
    }));
    const { data: created, error } = await supabaseAdmin.from("reset_device_licenses").insert(rows).select("id,code,expires_at,is_active,used_by,created_at");
    if (error) throw new Error(error.message);
    return created ?? [];
  });

export const adminListResetLicenses = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.from("reset_device_licenses")
      .select("id,code,expires_at,is_active,used_by,redeemed_at,created_at")
      .order("created_at", { ascending: false }).limit(200);
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const adminRevokeResetLicense = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("reset_device_licenses").update({ is_active: false }).eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
