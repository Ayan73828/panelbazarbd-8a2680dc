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
