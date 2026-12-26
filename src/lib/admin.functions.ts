import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { reserveResetDeviceDailyUse } from "@/lib/reset-device-limits.server";

async function assertAdmin(ctx: { supabase: any; userId: string }) {
  const { data } = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
  if (!data) throw new Error("Forbidden");
}

export const adminResetPassword = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ userId: z.string().uuid(), password: z.string().min(6).max(72) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.auth.admin.updateUserById(data.userId, {
      password: data.password,
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const adminSetCustomerAgentRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ userId: z.string().uuid(), enabled: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: existing, error: readError } = await supabaseAdmin
      .from("user_roles")
      .select("id")
      .eq("user_id", data.userId)
      .eq("role", "customer_agent");
    if (readError) throw new Error(readError.message);
    if (data.enabled) {
      if (!existing?.length) {
        const { error } = await supabaseAdmin.from("user_roles").insert({ user_id: data.userId, role: "customer_agent" });
        if (error) throw new Error(error.message);
      }
    } else if (existing?.length) {
      const { error } = await supabaseAdmin.from("user_roles").delete().eq("user_id", data.userId).eq("role", "customer_agent");
      if (error) throw new Error(error.message);
    }
    return { ok: true, enabled: data.enabled };
  });

export const adminSetUserRoles = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    userId: z.string().uuid(),
    roles: z.array(z.enum(["user", "customer_agent", "admin"])).max(3),
  }).parse(d))
  .handler(async ({ data, context }) => {
    if (String(context.claims?.email ?? "").toLowerCase() !== "ishak777998@gmail.com") {
      throw new Error("Only the main admin can assign roles");
    }
    if (data.userId !== context.userId && data.roles.includes("admin")) throw new Error("Only the protected main admin account may hold the full admin role");
    if (data.userId === context.userId && !data.roles.includes("admin")) throw new Error("You cannot remove your own admin role");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: target, error: targetError } = await supabaseAdmin.from("profiles").select("email").eq("id", data.userId).maybeSingle();
    if (targetError) throw new Error(targetError.message);
    if (String(target?.email ?? "").toLowerCase() === "ishak777998@gmail.com" && data.userId !== context.userId) throw new Error("Main admin account is protected");
    const { error: deleteError } = await supabaseAdmin.from("user_roles").delete().eq("user_id", data.userId);
    if (deleteError) throw new Error(deleteError.message);
    if (data.roles.length) {
      const { error: insertError } = await supabaseAdmin.from("user_roles").insert([...new Set(data.roles)].map((role) => ({ user_id: data.userId, role })));
      if (insertError) throw new Error(insertError.message);
    }
    return { ok: true, roles: [...new Set(data.roles)] };
  });

export const adminSaveUserPermissions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    userId: z.string().uuid(),
    permissions: z.array(z.enum(["products","categories","keys","orders","users","payments","wallet","support","customer_agents","announcements","homepage","settings","telegram_broadcast"])).max(13),
  }).parse(d))
  .handler(async ({ data, context }) => {
    if (String(context.claims?.email ?? "").toLowerCase() !== "ishak777998@gmail.com") throw new Error("Only the main admin can manage permissions");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: target, error: targetError } = await supabaseAdmin.from("profiles").select("email").eq("id", data.userId).maybeSingle();
    if (targetError) throw new Error(targetError.message);
    if (!target) throw new Error("User not found");
    if (String(target.email ?? "").toLowerCase() === "ishak777998@gmail.com") throw new Error("Main admin permissions cannot be restricted here");
    if (data.permissions.length === 0) {
      const { error } = await supabaseAdmin.from("admin_subadmins").delete().eq("user_id", data.userId);
      if (error) throw new Error(error.message);
      return { ok: true, permissions: [] };
    }
    const { error } = await supabaseAdmin.from("admin_subadmins").upsert({
      user_id: data.userId, email: String(target.email ?? "").toLowerCase(),
      permissions: [...new Set(data.permissions)], created_by: context.userId, updated_at: new Date().toISOString()
    }, { onConflict: "user_id" });
    if (error) throw new Error(error.message);
    return { ok: true, permissions: [...new Set(data.permissions)] };
  });

export const adminDeleteUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ userId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    if (data.userId === context.userId) throw new Error("You cannot delete your own account");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.auth.admin.deleteUser(data.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const adminConnectTelegram = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { tgApi, SITE_URL } = await import("@/lib/telegram-bot.server");
    const { telegramWebhookSecret } = await import("@/routes/api/public/telegram/webhook");
    const r = await tgApi("setWebhook", {
      url: `${SITE_URL}/api/public/telegram/webhook`,
      secret_token: telegramWebhookSecret(process.env["TELEGRAM_BOT_TOKEN"]!),
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: true,
    });
    if (!r.ok) throw new Error(r.description ?? "Telegram error");
    await tgApi("setMyCommands", { commands: [{ command: "start", description: "Menu" }, { command: "login", description: "Login" }, { command: "logout", description: "Logout" }] });
    const me = await tgApi("getMe", {});
    return { ok: true, bot: me.result?.username as string | undefined };
  });

export const adminTelegramBroadcast = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({
      title: z.string().trim().min(1).max(200),
      message: z.string().trim().min(1).max(3500),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { tgApi } = await import("@/lib/telegram-bot.server");
    if (!process.env["TELEGRAM_BOT_TOKEN"]) throw new Error("Telegram bot is not configured");

    const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const text = `<b>📢 ${escapeHtml(data.title.trim())} ${escapeHtml(data.message.trim())}</b>`;
    if (text.length > 4096) throw new Error("Announcement is too long for Telegram");

    let offset = 0;
    let sent = 0;
    let failed = 0;
    const pageSize = 500;
    while (true) {
      const { data: rows, error } = await supabaseAdmin
        .from("telegram_sessions")
        .select("chat_id")
        .order("chat_id", { ascending: true })
        .range(offset, offset + pageSize - 1);
      if (error) throw new Error("Could not load Telegram bot users: " + error.message);
      const chatIds = (rows ?? [])
        .map((row: { chat_id: number | string | null }) => Number(row.chat_id))
        .filter((id: number) => Number.isFinite(id) && id !== 0);

      for (const chatId of chatIds) {
        try {
          const result = await tgApi("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true });
          if (result?.ok) sent++;
          else failed++;
        } catch {
          failed++;
        }
        await new Promise((resolve) => setTimeout(resolve, 45));
      }
      if (!rows || rows.length < pageSize) break;
      offset += pageSize;
    }
    return { ok: true, sent, failed, total: sent + failed };
  });


export const adminSendSupportEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    to: z.string().trim().email().max(254),
    subject: z.string().trim().min(2).max(200),
    message: z.string().trim().min(2).max(10000),
    attachments: z.array(z.object({
      filename: z.string().trim().min(1).max(255),
      content: z.string().min(1).max(14_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
    })).max(5).optional().default([]),
  }).parse(d))
  .handler(async ({ data, context }) => {
    if (String(context.claims?.email ?? "").toLowerCase() !== "ishak777998@gmail.com") {
      throw new Error("Only the main admin can send Support Mail");
    }
    const apiKey = process.env["RESEND_API_KEY"] || process.env["RESEND_API_TOKEN"];
    if (!apiKey) throw new Error("RESEND_API_KEY is not configured on the website server");
    const escapeHtml = (value: string) => value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
    const html = `<!doctype html><html><body style="margin:0;background:#f3f4f6;padding:28px 12px;font-family:Arial,sans-serif;color:#111827;line-height:1.6"><main style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px;padding:28px 24px"><div style="text-align:center;margin-bottom:24px"><img src="https://cdn.phototourl.com/member/2026-10-18-95f8a910-7c5e-4ec3-a35c-a352f0d7532c.png" width="76" height="76" alt="PANEL BAZAR BD" style="display:inline-block;width:76px;height:76px;object-fit:contain;border-radius:12px"></div><div style="white-space:pre-wrap">${escapeHtml(data.message.trim())}</div><hr style="border:0;border-top:1px solid #e5e7eb;margin:24px 0"><p style="font-size:12px;color:#6b7280">PANEL BAZAR BD Support</p></main></body></html>`;
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "PANEL BAZAR BD <verification@panelbazarbd.shop>",
        to: [data.to.trim().toLowerCase()],
        subject: data.subject.trim(),
        text: data.message.trim(),
        html,
        attachments: data.attachments.map((file) => ({ filename: file.filename, content: file.content })),
      }),
    });
    const result = await response.json().catch(() => ({})) as { id?: string; message?: string; name?: string };
    if (!response.ok) throw new Error(result.message || result.name || "Email provider rejected the message");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: recipient } = await supabaseAdmin.from("profiles").select("id").ilike("email", data.to.trim()).maybeSingle();
    if (recipient?.id) {
      const { error: noticeError } = await supabaseAdmin.from("support_mail_notifications").insert({ user_id: recipient.id, subject: data.subject.trim(), message: data.message.trim() });
      if (noticeError) throw new Error("Email sent, but website notification could not be saved: " + noticeError.message);
    }
    return { ok: true, id: result.id ?? null, to: data.to.trim().toLowerCase() };
  });


export const adminSendSupportEmailAll = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    subject: z.string().trim().min(2).max(200),
    message: z.string().trim().min(2).max(10000),
    attachments: z.array(z.object({
      filename: z.string().trim().min(1).max(255),
      content: z.string().min(1).max(14_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
    })).max(5).optional().default([]),
  }).parse(d))
  .handler(async ({ data, context }) => {
    if (String(context.claims?.email ?? "").toLowerCase() !== "ishak777998@gmail.com") {
      throw new Error("Only the main admin can send Support Mail");
    }
    const decodedSizes = data.attachments.map((file) => Math.floor(file.content.length * 3 / 4) - (file.content.endsWith("==") ? 2 : file.content.endsWith("=") ? 1 : 0));
    if (decodedSizes.some((size) => size > 10 * 1024 * 1024) || decodedSizes.reduce((sum, size) => sum + size, 0) > 20 * 1024 * 1024) {
      throw new Error("Attachments must be at most 5 files, 10 MB each, and 20 MB total");
    }
    const apiKey = process.env["RESEND_API_KEY"] || process.env["RESEND_API_TOKEN"];
    if (!apiKey) throw new Error("RESEND_API_KEY is not configured on the website server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    const html = `<!doctype html><html><body style="margin:0;background:#f3f4f6;padding:28px 12px;font-family:Arial,sans-serif;color:#111827;line-height:1.6"><main style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px;padding:28px 24px"><div style="text-align:center;margin-bottom:24px"><img src="https://cdn.phototourl.com/member/2026-10-18-95f8a910-7c5e-4ec3-a35c-a352f0d7532c.png" width="76" height="76" alt="PANEL BAZAR BD" style="display:inline-block;width:76px;height:76px;object-fit:contain;border-radius:12px"></div><div style="white-space:pre-wrap">${escapeHtml(data.message.trim())}</div><hr style="border:0;border-top:1px solid #e5e7eb;margin:24px 0"><p style="font-size:12px;color:#6b7280">PANEL BAZAR BD Support</p></main></body></html>`;
    let offset = 0, sent = 0, failed = 0, skipped = 0;
    const pageSize = 500;
    while (true) {
      const { data: rows, error } = await supabaseAdmin.from("profiles").select("id,email").not("email", "is", null).order("id", { ascending: true }).range(offset, offset + pageSize - 1);
      if (error) throw new Error("Could not load website users: " + error.message);
      for (const row of rows ?? []) {
        const to = String(row.email ?? "").trim().toLowerCase();
        if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { skipped++; continue; }
        try {
          const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({ from: "PANEL BAZAR BD <verification@panelbazarbd.shop>", to: [to], subject: data.subject.trim(), text: data.message.trim(), html, attachments: data.attachments.map((file) => ({ filename: file.filename, content: file.content })) }),
          });
          if (response.ok) {
            sent++;
            const { error: noticeError } = await supabaseAdmin.from("support_mail_notifications").insert({ user_id: row.id, subject: data.subject.trim(), message: data.message.trim() });
            if (noticeError) failed++;
          } else failed++;
        } catch { failed++; }
        await new Promise((resolve) => setTimeout(resolve, 550));
      }
      if (!rows || rows.length < pageSize) break;
      offset += pageSize;
    }
    return { ok: true, sent, failed, skipped, total: sent + failed + skipped };
  });


export const adminSyncTelegramCatalog = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const version = String(Date.now());
    const [{ count: products, error: productsError }, { count: categories, error: categoriesError }, { count: packages, error: packagesError }] = await Promise.all([
      supabaseAdmin.from("products").select("id", { count: "exact", head: true }).eq("is_active", true),
      supabaseAdmin.from("categories").select("id", { count: "exact", head: true }).eq("is_active", true),
      supabaseAdmin.from("product_packages").select("id", { count: "exact", head: true }).eq("is_active", true),
    ]);
    if (productsError) throw new Error("Could not count active products: " + productsError.message);
    if (categoriesError) throw new Error("Could not count active categories: " + categoriesError.message);
    if (packagesError) throw new Error("Could not count active packages: " + packagesError.message);
    const { error } = await supabaseAdmin.from("site_settings").upsert(
      { key: "telegram_catalog_sync_version", value: version },
      { onConflict: "key" },
    );
    if (error) throw new Error("Could not publish Telegram catalog update: " + error.message);
    return { ok: true, products: products ?? 0, categories: categories ?? 0, packages: packages ?? 0, syncedAt: new Date(Number(version)).toISOString() };
  });

export const adminRunSupplierSync = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const apiKey = process.env["RESELLER_API_KEY"];
    if (!apiKey) throw new Error("RESELLER_API_KEY is not configured on the website server");
    const baseUrl = process.env["RENDER_EXTERNAL_URL"] || "https://panelbazarbd.shop";
    const response = await fetch(new URL("/api/internal/supplier-sync", baseUrl), {
      method: "POST",
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(180_000),
    });
    const result = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok || result.ok !== true) {
      throw new Error(String(result.error ?? "Supplier sync failed"));
    }
    return result;
  });


export const supplierResetKeyAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    action: z.enum(["reset_providers", "reset_status", "reset_key", "check_key"]),
    providerId: z.number().int().positive().optional(),
    key: z.string().trim().max(500).optional(),
  }).parse(d))
  .handler(async ({ data, context }) => {
    const email = String(context.claims?.email ?? "").trim().toLowerCase();
    const isMainOwner = email === MAIN_ADMIN_EMAIL;
    if (!isMainOwner) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const [{ data: link }, { data: account }] = await Promise.all([
        supabaseAdmin.from("telegram_links").select("telegram_chat_id").eq("user_id", context.userId).maybeSingle(),
        supabaseAdmin.from("telegram_accounts").select("telegram_chat_id").eq("user_id", context.userId).maybeSingle(),
      ]);
      const chatId = link?.telegram_chat_id ?? account?.telegram_chat_id;
      if (!chatId) throw new Error("Link your Telegram account to use Reset Devices");
      const { data: allowed, error } = await supabaseAdmin.from("reset_device_premium_users").select("expires_at").eq("telegram_chat_id", chatId).maybeSingle();
      if (error) throw new Error("Could not verify Reset Devices Premium access");
      if (!allowed || (allowed.expires_at && new Date(allowed.expires_at).getTime() <= Date.now())) {
        throw new Error("Reset Devices Premium access is not active. Request premium access first.");
      }
    }
    if ((data.action === "reset_key" || data.action === "check_key") && (!data.providerId || !data.key)) {
      throw new Error("Select a provider and enter the customer key");
    }
    if (data.action === "reset_key" && !isMainOwner) {
      const allowedToday = await reserveResetDeviceDailyUse(context.userId);
      if (!allowedToday) throw new Error("আপনার দৈনিক Reset Devices limit শেষ। সব Product ও Key মিলিয়ে দিনে সর্বোচ্চ ২ বার Reset করা যাবে। বাংলাদেশ সময় রাত ১২টায় limit আবার শুরু হবে।");
    }
    const apiKey = process.env["RESELLER_API_KEY"];
    if (!apiKey) throw new Error("RESELLER_API_KEY is not configured on the website server");
    const body = new URLSearchParams({ api_key: apiKey, action: data.action });
    if (data.providerId) body.set("provider_id", String(data.providerId));
    if (data.key) body.set("key", data.key);
    const response = await fetch("https://adminpanels.to/api/reseller_v1.php", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "x-master-key": apiKey },
      body,
      signal: AbortSignal.timeout(45000),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw new Error("Supplier API request failed");
    return result;
  });


export const adminSendManualDepositDecisionEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ paymentId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: payment, error: paymentError } = await supabaseAdmin
      .from("payments")
      .select("id,user_id,amount,method,trx_id,status")
      .eq("id", data.paymentId)
      .in("method", ["bkash", "nagad"])
      .maybeSingle();
    if (paymentError) throw new Error(paymentError.message);
    if (!payment || !["completed", "rejected"].includes(String(payment.status))) {
      throw new Error("Deposit decision is not finalized");
    }

    const { data: profile, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("name,email")
      .eq("id", payment.user_id)
      .maybeSingle();
    if (profileError) throw new Error(profileError.message);
    const to = String(profile?.email ?? "").trim().toLowerCase();
    if (!to || !to.includes("@")) {
      return { ok: true, sent: false, reason: "NO_EMAIL" };
    }

    const apiKey = process.env["RESEND_API_KEY"] || process.env["RESEND_API_TOKEN"];
    if (!apiKey) throw new Error("RESEND_API_KEY is not configured on the website server");
    const approved = payment.status === "completed";
    const amount = Number(payment.amount).toLocaleString("en-BD", { maximumFractionDigits: 2 });
    const method = payment.method === "bkash" ? "bKash" : "Nagad";
    const name = String(profile?.name || "Customer");
    const escapeHtml = (value: string) => value
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    const subject = approved ? "Deposit Confirmed — PANEL BAZAR BD" : "Deposit Rejected — PANEL BAZAR BD";
    const text = approved
      ? `Hello ${name}, your manual deposit of ৳${amount} via ${method} has been approved and your wallet balance has been credited. Transaction ID: ${payment.trx_id}. Thank you, PANEL BAZAR BD.`
      : `Hello ${name}, your manual deposit of ৳${amount} via ${method} was rejected. Transaction ID: ${payment.trx_id}. If you believe this is a mistake, please contact support. PANEL BAZAR BD.`;
    const statusColor = approved ? "#047857" : "#b91c1c";
    const statusLabel = approved ? "Deposit Confirmed" : "Deposit Rejected";
    const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f3f4f6;padding:28px 12px;font-family:Arial,sans-serif;color:#111827"><main style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px;padding:28px 24px"><div style="text-align:center;margin-bottom:20px"><img src="https://cdn.phototourl.com/member/2026-10-18-95f8a910-7c5e-4ec3-a35c-a352f0d7532c.png" width="76" height="76" alt="PANEL BAZAR BD" style="display:inline-block;width:76px;height:76px;object-fit:contain;border-radius:12px"></div><h1 style="font-size:24px;margin:22px 0 12px;color:${statusColor}">${statusLabel}</h1><p>Hello ${escapeHtml(name)},</p><p>${approved ? "Your manual deposit has been approved successfully. The amount has been added to your wallet balance." : "Your manual deposit could not be approved and has been rejected. If you believe this is a mistake, please contact support."}</p><div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:12px;padding:16px;margin:20px 0"><p style="margin:0 0 8px">Amount: <strong>৳${amount}</strong></p><p style="margin:0 0 8px">Method: <strong>${method}</strong></p><p style="margin:0">Transaction ID: <strong>${escapeHtml(String(payment.trx_id))}</strong></p></div><p>Thank you for using PANEL BAZAR BD.</p><p style="margin-top:26px;color:#6b7280;font-size:13px">PANEL BAZAR BD Team</p></main></body></html>`;
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `manual-deposit-decision:${payment.id}:${payment.status}`,
      },
      body: JSON.stringify({
        from: "PANEL BAZAR BD <verification@panelbazarbd.shop>",
        to: [to],
        subject,
        text,
        html,
      }),
    });
    const result = await response.json().catch(() => ({})) as { id?: string; message?: string; name?: string };
    if (!response.ok) throw new Error(result.message || result.name || "Deposit notification email could not be sent");
    return { ok: true, sent: true, id: result.id ?? null };
  });


const MAIN_ADMIN_EMAIL = "ishak777998@gmail.com";

async function assertMainResetAdmin(context: any) {
  if (String(context.claims?.email ?? "").trim().toLowerCase() !== MAIN_ADMIN_EMAIL) {
    throw new Error("Only the main admin can manage Reset Devices Premium access");
  }
}

export const adminListResetKeyUsers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertMainResetAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.from("reset_device_premium_users")
      .select("telegram_chat_id,created_at,expires_at,approved_by")
      .not("telegram_chat_id", "is", null).order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const adminListResetDeviceRequests = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertMainResetAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.from("reset_device_requests")
      .select("id,telegram_chat_id,telegram_user_id,telegram_username,first_name,status,requested_at,expires_at")
      .order("requested_at", { ascending: false }).limit(100);
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const adminAddResetKeyUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    telegramChatId: z.string().trim().regex(/^-?\d{5,20}$/, "Enter a valid Telegram Chat ID"),
    durationHours: z.number().int().min(1).max(87600),
  }).parse(d))
  .handler(async ({ data, context }) => {
    await assertMainResetAdmin(context);
    const chatId = Number(data.telegramChatId);
    const expiresAt = new Date(Date.now() + data.durationHours * 60 * 60 * 1000).toISOString();
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("reset_device_premium_users").upsert({
      telegram_chat_id: chatId, expires_at: expiresAt, approved_by: context.userId, created_by: context.userId,
    }, { onConflict: "telegram_chat_id" });
    if (error) throw new Error(error.message);
    return { ok: true, telegramChatId: chatId, expiresAt };
  });

export const adminRemoveResetKeyUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ telegramChatId: z.string().trim().regex(/^-?\d{5,20}$/) }).parse(d))
  .handler(async ({ data, context }) => {
    await assertMainResetAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("reset_device_premium_users").delete().eq("telegram_chat_id", Number(data.telegramChatId));
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const adminReviewResetDeviceRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    requestId: z.string().uuid(), approve: z.boolean(), durationHours: z.number().int().min(1).max(87600).optional(),
  }).parse(d))
  .handler(async ({ data, context }) => {
    await assertMainResetAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: request, error: readError } = await supabaseAdmin.from("reset_device_requests")
      .select("id,telegram_chat_id,status").eq("id", data.requestId).maybeSingle();
    if (readError) throw new Error(readError.message);
    if (!request || request.status !== "pending") throw new Error("Request is no longer pending");
    const now = new Date().toISOString();
    if (data.approve) {
      if (!data.durationHours) throw new Error("Choose a premium access duration");
      const expiresAt = new Date(Date.now() + data.durationHours * 60 * 60 * 1000).toISOString();
      const { error } = await supabaseAdmin.from("reset_device_premium_users").upsert({
        telegram_chat_id: request.telegram_chat_id, expires_at: expiresAt, approved_by: context.userId, created_by: context.userId,
      }, { onConflict: "telegram_chat_id" });
      if (error) throw new Error(error.message);
      const { error: updateError } = await supabaseAdmin.from("reset_device_requests")
        .update({ status: "approved", reviewed_at: now, reviewed_by: context.userId, expires_at: expiresAt }).eq("id", data.requestId);
      if (updateError) throw new Error(updateError.message);
      const { tgApi } = await import("@/lib/telegram-bot.server");
      await tgApi("sendMessage", { chat_id: request.telegram_chat_id, text: "✅ <b>Reset Devices Premium Access Approved</b>\n\nDuration: <b>" + data.durationHours + " hours</b>\nExpires: <b>" + new Date(expiresAt).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" }) + "</b>", parse_mode: "HTML" });
      return { ok: true, expiresAt };
    }
    const { error } = await supabaseAdmin.from("reset_device_requests")
      .update({ status: "rejected", reviewed_at: now, reviewed_by: context.userId }).eq("id", data.requestId);
    if (error) throw new Error(error.message);
    const { tgApi } = await import("@/lib/telegram-bot.server");
    await tgApi("sendMessage", { chat_id: request.telegram_chat_id, text: "❌ আপনার Reset Devices Premium Access request reject করা হয়েছে।", parse_mode: "HTML" });
    return { ok: true };
  });

export const requestResetDevicePremiumAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: link }, { data: account }] = await Promise.all([
      supabaseAdmin.from("telegram_links").select("telegram_chat_id,telegram_user_id,telegram_username").eq("user_id", context.userId).maybeSingle(),
      supabaseAdmin.from("telegram_accounts").select("telegram_chat_id,telegram_user_id,telegram_username").eq("user_id", context.userId).maybeSingle(),
    ]);
    const telegram = link ?? account;
    if (!telegram?.telegram_chat_id) throw new Error("আগে Telegram bot-এর সাথে account link করুন।");
    const { data: existing } = await supabaseAdmin.from("reset_device_premium_users").select("expires_at").eq("telegram_chat_id", telegram.telegram_chat_id).maybeSingle();
    if (existing && (!existing.expires_at || new Date(existing.expires_at).getTime() > Date.now())) return { ok: true, alreadyAllowed: true };
    const { data: pending } = await supabaseAdmin.from("reset_device_requests").select("id").eq("telegram_chat_id", telegram.telegram_chat_id).eq("status", "pending").maybeSingle();
    if (pending) return { ok: true, pending: true };
    const { data: request, error } = await supabaseAdmin.from("reset_device_requests").insert({
      telegram_chat_id: telegram.telegram_chat_id, telegram_user_id: telegram.telegram_user_id,
      telegram_username: telegram.telegram_username, status: "pending",
    }).select("id").single();
    if (error || !request) throw new Error(error?.message ?? "Could not create request");
    const { tgApi, telegramOwnerChatId } = await import("@/lib/telegram-bot.server");
    const adminChatId = Number(await telegramOwnerChatId());
    if (!adminChatId) throw new Error("Admin Telegram notification is not configured");
    const username = telegram.telegram_username ? "@" + telegram.telegram_username : "Telegram user";
    const sent = await tgApi("sendMessage", {
      chat_id: adminChatId,
      text: "📱 <b>Reset Devices Premium Access Request</b>\n\nUser: <b>" + username + "</b>\nTelegram Chat ID: <code>" + telegram.telegram_chat_id + "</code>\nRequest ID: <code>" + request.id + "</code>\n\nApprove duration:",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [
        [{ text: "Approve 1 Day", callback_data: "resetreq:approve_" + request.id + "_24" }, { text: "Approve 7 Days", callback_data: "resetreq:approve_" + request.id + "_168" }],
        [{ text: "Approve 15 Days", callback_data: "resetreq:approve_" + request.id + "_360" }, { text: "Approve 30 Days", callback_data: "resetreq:approve_" + request.id + "_720" }],
        [{ text: "Reject", callback_data: "resetreq:reject_" + request.id }],
      ] },
    });
    if (!sent?.ok) throw new Error("Request created, but admin Telegram notification could not be sent");
    return { ok: true, submitted: true };
  });

export const canCurrentUserUseResetKey = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    if (String(context.claims?.email ?? "").trim().toLowerCase() === MAIN_ADMIN_EMAIL) return { allowed: true };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: link }, { data: account }] = await Promise.all([
      supabaseAdmin.from("telegram_links").select("telegram_chat_id").eq("user_id", context.userId).maybeSingle(),
      supabaseAdmin.from("telegram_accounts").select("telegram_chat_id").eq("user_id", context.userId).maybeSingle(),
    ]);
    const chatId = link?.telegram_chat_id ?? account?.telegram_chat_id;
    if (!chatId) return { allowed: false, linkedTelegram: false };
    const { data, error } = await supabaseAdmin.from("reset_device_premium_users").select("expires_at").eq("telegram_chat_id", chatId).maybeSingle();
    if (error) throw new Error("Could not verify Reset Devices access");
    return { allowed: !!data && (!data.expires_at || new Date(data.expires_at).getTime() > Date.now()), linkedTelegram: true };
  });
