import { createFileRoute } from "@tanstack/react-router";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { tgApi } from "@/lib/telegram-bot.server";
import { privateSetting } from "@/lib/uddoktapay.server";
export const Route = createFileRoute("/api/manual-deposit-notify")({
  server: { handlers: { POST: async ({ request }) => {
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
    if (!token) return new Response("Unauthorized", { status: 401 });
    const { data: auth } = await supabaseAdmin.auth.getUser(token);
    if (!auth.user) return new Response("Unauthorized", { status: 401 });
    let id: string;
    try { id = String((await request.json()).id); } catch { return new Response("Invalid", { status: 400 }); }
    if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Invalid", { status: 400 });
    const { data: p } = await supabaseAdmin.from("payments").select("*").eq("id",id).eq("user_id",auth.user.id).eq("status","pending").in("method",["bkash","nagad"]).maybeSingle();
    if (!p) return new Response("Not found", { status: 404 });
    const chat = process.env["TELEGRAM_OWNER_CHAT_ID"] || await privateSetting("telegram_chat_id");
    if (!chat) return new Response("Admin chat missing", { status: 503 });
    const result = await tgApi("sendMessage", { chat_id: chat, text: "💳 Manual deposit request\nUser: " + (auth.user.email || auth.user.id) + "\nMethod: " + p.method + "\nAmount: ৳" + p.amount + "\nTRX: " + p.trx_id, reply_markup: { inline_keyboard: [[{text:"✅ Approve",callback_data:"manualapprove:"+id},{text:"❌ Reject",callback_data:"manualreject:"+id}]] } });
    return new Response(result.ok ? "ok" : "Telegram failed", { status: result.ok ? 200 : 502 });
  } } },
});
