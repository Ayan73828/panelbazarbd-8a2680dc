import { createHash } from "node:crypto";

export async function reserveResetDeviceDailyUse(key: string): Promise<boolean> {
  const normalizedKey = String(key ?? "").trim();
  if (!normalizedKey) throw new Error("Customer key is required");
  const keyHash = createHash("sha256").update(normalizedKey, "utf8").digest("hex");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("reserve_reset_device_daily_use", {
    p_key_hash: keyHash,
  });
  if (error) throw new Error("Could not verify this key's daily reset limit: " + error.message);
  return data === true;
}
