import { createHash } from "node:crypto";

export async function reserveResetDeviceDailyUse(actorId: string): Promise<boolean> {
  const normalizedActorId = String(actorId ?? "").trim();
  if (!normalizedActorId) throw new Error("Reset Devices user identity is required");
  const actorHash = createHash("sha256").update(normalizedActorId, "utf8").digest("hex");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("reserve_reset_device_actor_daily_use", {
    p_actor_hash: actorHash,
  });
  if (error) throw new Error("Could not verify your daily Reset Devices limit: " + error.message);
  return data === true;
}

export async function getResetDeviceAccessForUser(userId: string): Promise<{ access_type: string; daily_limit: number; used: number; remaining: number }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("get_reset_device_access_for_user", { p_user_id: userId });
  if (error) throw new Error("Could not verify Reset Devices access: " + error.message);
  return (data ?? { access_type: "none", daily_limit: 0, used: 0, remaining: 0 }) as { access_type: string; daily_limit: number; used: number; remaining: number };
}

export async function reserveResetDeviceUseForUser(userId: string): Promise<{ success: boolean; reason?: string; access_type?: string; daily_limit?: number; used?: number; remaining?: number }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("reserve_reset_device_use_for_user", { p_user_id: userId });
  if (error) throw new Error("Could not verify your daily Reset Devices limit: " + error.message);
  return (data ?? { success: false, reason: "no_access" }) as { success: boolean; reason?: string; access_type?: string; daily_limit?: number; used?: number; remaining?: number };
}

export async function refundResetDeviceUseForUser(userId: string): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin.rpc("refund_reset_device_use_for_user", { p_user_id: userId });
  if (error) throw new Error("Could not refund Reset Devices quota: " + error.message);
}
