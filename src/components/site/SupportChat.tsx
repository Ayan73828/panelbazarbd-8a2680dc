import { useEffect, useRef, useState, type FormEvent } from "react";
import { Bot, CheckCircle2, MessageCircle, Mic, Paperclip, Send, Square, UserRound, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useSettings } from "@/hooks/useSite";
import { tgLink, waLink } from "@/lib/site";

type ChatMessage = { from: "bot" | "user" | "agent"; text: string; id?: string; audioUrl?: string; audioOnly?: boolean };
type ChatMode = "chooser" | "ai" | "agent";
type Flow = "issue" | "payment_details" | "expired_details" | "general_details" | "pending" | "done";
const agents = ["রাকিব", "মিরাজ", "মীরা", "মাহি"];
const greeting = (name: string) => `আসসালামু ওয়ালাইকুম! আমি ${name}, Panel Bazar BD-এর AI Support Assistant। আপনার কী সমস্যা হয়েছে, একটু দয়া করে বিস্তারিত খুলে বলুন।`;

function normalizeSupportText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[০-৯]/g, (digit) => String("০১২৩৪৫৬৭৮৯".indexOf(digit)))
    .replace(/[.,!?;:()[\]{}"'“”‘’]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isGreetingOrTooVague(text: string): boolean {
  const value = normalizeSupportText(text);
  if (!value) return true;
  if (/^(hi|hello|hey|hii+|helo+|assalamu alaikum|salam|salaam|আসসালামু আলাইকুম|সালাম|হাই|হ্যালো|হ্যালো ভাই|ভাই|ভাইয়া|ভাইয়া|ok|okay|আচ্ছা|জি|হুম|hmm|hmm+|test|পরীক্ষা)$/.test(value)) return true;
  return value.length < 8;
}

function classifyIssue(text: string): "payment" | "expired" | "general" {
  const value = normalizeSupportText(text);

  // Check expiry first so phrases such as "panel er meyad sesh, payment diyechi"
  // are not incorrectly routed to the payment-not-received flow.
  const expiredPatterns = [
    /expire|expaird|expired|meyad|mead|miyad|ses ?hoye|date ses|panel bondho|panel kaj korche na|panel kaj kortese na|panel cholche na/,
    /এক্সপায়ার|এক্সপায়ার|মেয়াদ|মেয়াদ|মেয়াদোত্তীর্ণ|মেয়াদ শেষ|মেয়াদ শেষ|মেয়াদ শেষ হয়ে|মেয়াদ sesh|বন্ধ হয়ে গেছে|বন্ধ হয়ে গেছে/
  ];
  if (expiredPatterns.some((pattern) => pattern.test(value))) return "expired";

  const paymentPatterns = [
    /payment|pay ?ment|deposit|add balance|balance add|recharge|top ?up|trx ?id|transaction|trans ?id|bkash|bikash|nagad|rocket|upay|send money|cash ?in/,
    /tk kete|taka kete|taka path|tk path|taka dei|tk disi|tk diyechi|payment kori|pay kor|balance ashe nai|balance ase nai|balance add hoy nai|tk add hoy nai|taka pai nai|tk pai nai|payment hoy nai|payment ashe nai|payment ase nai|money pai nai|taka dhuke nai/,
    /পেমেন্ট|টাকা|টাকা কেটে|টাকা পাঠ|টাকা দিয়েছি|টাকা দিয়েছি|পাইনি|পাই নি|পায়নি|পায়নি|হয়নি|হয়নি|ট্রানজ্যাকশন|বিকাশ|নগদ|রকেট|ব্যালেন্স|ডিপোজিট|রিচার্জ|ক্যাশ ইন/
  ];
  if (paymentPatterns.some((pattern) => pattern.test(value))) return "payment";
  return "general";
}

export function SupportChat() {
  const { settings } = useSettings();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<ChatMode>("chooser");
  const [agentTicketId, setAgentTicketId] = useState<string | null>(null);
  const [agentStarting, setAgentStarting] = useState(false);
  const [agentChatClosed, setAgentChatClosed] = useState(false);
  const [agentStartedAt, setAgentStartedAt] = useState<number | null>(null);
  const [activeSupportSource, setActiveSupportSource] = useState<string | null>(null);
  const [restoringActiveTicket, setRestoringActiveTicket] = useState(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const [flow, setFlow] = useState<Flow>("issue");
  const [text, setText] = useState("");
  const [attachment, setAttachment] = useState<File | null>(null);
  const [submittedAttachment, setSubmittedAttachment] = useState<File | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const [agent] = useState(() => agents[Math.floor(Math.random() * agents.length)] || "রাকিব");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [aiLastUserTextAt, setAiLastUserTextAt] = useState<number | null>(null);
  const aiSessionLoadedRef = useRef(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pendingTicket, setPendingTicket] = useState<{ subject: string; message: string } | null>(null);
  const [pendingDueAt, setPendingDueAt] = useState<number | null>(null);
  const AI_SESSION_KEY = "panelbazarbd_ai_support_session_v1";
  const AI_SESSION_TIMEOUT_MS = 60 * 60 * 1000;

  useEffect(() => {
    try {
      const raw = localStorage.getItem(AI_SESSION_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as { messages?: ChatMessage[]; lastUserTextAt?: number; flow?: Flow; pendingTicket?: { subject: string; message: string } | null; pendingDueAt?: number | null };
        const lastUserTextAt = Number(saved.lastUserTextAt ?? 0);
        const savedMessages = Array.isArray(saved.messages) ? saved.messages : [];
        const hasPendingTicket = saved.flow === "pending" && !!saved.pendingTicket && !!saved.pendingDueAt;
        if ((hasPendingTicket || (lastUserTextAt > 0 && Date.now() - lastUserTextAt < AI_SESSION_TIMEOUT_MS)) && savedMessages.length > 0) {
          setMessages(savedMessages);
          setAiLastUserTextAt(lastUserTextAt);
          setMode("ai");
          setFlow(saved.flow && saved.flow !== "done" ? saved.flow : "issue");
          if (saved.flow === "pending" && saved.pendingTicket && saved.pendingDueAt) {
            setPendingTicket(saved.pendingTicket);
            setPendingDueAt(saved.pendingDueAt);
          }
        } else {
          localStorage.removeItem(AI_SESSION_KEY);
        }
      }
    } catch {
      localStorage.removeItem(AI_SESSION_KEY);
    } finally {
      aiSessionLoadedRef.current = true;
    }
  }, []);

  useEffect(() => {
    if (!aiSessionLoadedRef.current || mode !== "ai" || messages.length === 0 || !aiLastUserTextAt) return;
    try {
      localStorage.setItem(AI_SESSION_KEY, JSON.stringify({ messages: messages.map(({ audioUrl: _audioUrl, ...message }) => message), lastUserTextAt: aiLastUserTextAt, flow, pendingTicket, pendingDueAt }));
    } catch {
      // Keep the chat usable when browser storage is unavailable.
    }
  }, [mode, messages, aiLastUserTextAt, flow, pendingTicket, pendingDueAt]);

  useEffect(() => {
    if (mode !== "ai" || !aiLastUserTextAt) return;
    const remaining = Math.max(0, aiLastUserTextAt + AI_SESSION_TIMEOUT_MS - Date.now());
    const timer = setTimeout(() => {
      try { localStorage.removeItem(AI_SESSION_KEY); } catch { /* storage is optional */ }
      setMessages([]);
      setAiLastUserTextAt(null);
      setFlow("issue");
      setText("");
      setMode("chooser");
      setOpen(false);
    }, remaining);
    return () => clearTimeout(timer);
  }, [mode, aiLastUserTextAt]);

  const primeReplySound = () => {
    try {
      const AudioContextClass = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) return;
      const context = audioContextRef.current || new AudioContextClass();
      audioContextRef.current = context;
      if (context.state === "suspended") void context.resume();
    } catch {
      // Audio is optional; some browsers may block it.
    }
  };

  const playPremiumReplySound = () => {
    try {
      const AudioContextClass = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) return;
      const context = audioContextRef.current || new AudioContextClass();
      audioContextRef.current = context;
      if (context.state === "suspended") void context.resume();
      const now = context.currentTime;
      // A soft, premium two-note chime; no external audio file or download required.
      [659.25, 987.77].forEach((frequency, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(frequency, now + index * 0.11);
        gain.gain.setValueAtTime(0.0001, now + index * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.12, now + index * 0.11 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.11 + 0.32);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(now + index * 0.11);
        oscillator.stop(now + index * 0.11 + 0.34);
      });
    } catch {
      // Browsers may block audio until the visitor interacts with the page.
    }
  };

  const startHumanAgent = async () => {
    primeReplySound();
    if (!user?.id) {
      setMessages([{ from: "bot", text: "সরাসরি Customer Agent-এর সঙ্গে কথা বলতে আগে Login করুন। এরপর আবার Customer Agent নির্বাচন করুন।" }]);
      setMode("agent");
      return;
    }
    setAgentStarting(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) throw new Error("Login session expired.");
      const response = await fetch("/api/public/support/create-ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({
          subject: "Live Customer Agent Chat",
          message: "Customer requested a live human support chat.",
          source: "customer_agent",
        }),
      });
      const result = await response.json() as { ok?: boolean; ticketId?: string; emailSent?: boolean; error?: string; reused?: boolean; ticketSource?: string; createdAt?: string; activeSource?: string };
      if (!response.ok || !result.ok || !result.ticketId) {
        if (response.status === 409 && result.activeSource) {
          setActiveSupportSource(result.activeSource);
          setMessages([{ from: "agent", text: result.error || "আপনার একটি Support request খোলা আছে। সেটি বন্ধ হওয়া পর্যন্ত নতুন Customer Agent chat খোলা যাবে না।" }]);
          setMode(result.activeSource === "customer_agent" ? "agent" : "chooser");
          if (result.activeSource === "customer_agent") setAgentTicketId(result.ticketId || null);
          return;
        }
        throw new Error(result.error || "Could not create support ticket");
      }
      setAgentTicketId(result.ticketId);
      setAgentChatClosed(false);
      setAgentStartedAt(result.createdAt ? Date.parse(result.createdAt) : Date.now());
      setActiveSupportSource("customer_agent");
      setMode("agent");
      setMessages([{ from: "agent", text: result.reused ? "আপনার আগের Customer Agent chat এখনও খোলা আছে। আগের request-এই কথোপকথন চলবে।" : `আমাদের Customer Representative এই মুহূর্তে ব্যস্ত আছেন। অনুগ্রহ করে অপেক্ষা করুন, প্রতিনিধি শিগগিরই আপনার সঙ্গে কথা বলবেন।${result.emailSent ? " আপনার ইমেইলেও confirmation পাঠানো হয়েছে।" : ""}` }]);
    } catch (error) {
      const message = error instanceof Error && error.message && error.message !== "Could not create support ticket"
        ? error.message
        : "Customer Agent request তৈরি করা যায়নি। অনুগ্রহ করে Login আছে কি না দেখুন, তারপর আবার চেষ্টা করুন।";
      setMessages([{ from: "agent", text: message }]);
      setMode("agent");
    } finally {
      setAgentStarting(false);
    }
  };

  useEffect(() => {
    if (!user?.id) {
      setActiveSupportSource(null);
      return;
    }
    let active = true;
    setRestoringActiveTicket(true);
    void (async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        if (!token) return;
        const response = await fetch("/api/public/support/active-ticket", { headers: { Authorization: `Bearer ${token}` } });
        const result = await response.json() as { ok?: boolean; ticket?: { id: string; subject: string; message: string; source: string; created_at: string } | null };
        if (!active || !response.ok || !result.ok || !result.ticket) return;
        const ticket = result.ticket;
        setActiveSupportSource(ticket.source);
        if (ticket.source === "customer_agent") {
          setAgentTicketId(ticket.id);
          setAgentChatClosed(false);
          setAgentStartedAt(Date.parse(ticket.created_at));
          setMode("agent");
          setMessages([{ from: "agent", text: "আপনার আগের Customer Agent chat এখনও খোলা আছে। আগের request-এই কথোপকথন চলবে।" }]);
        }
      } catch (error) {
        console.error("Could not restore active support chat", error);
      } finally {
        if (active) setRestoringActiveTicket(false);
      }
    })();
    return () => { active = false; };
  }, [user?.id]);

  useEffect(() => {
    if (mode !== "agent" || !agentTicketId || !user?.id) return;
    let active = true;
    void supabase.from("support_replies")
      .select("id,user_id,message")
      .eq("ticket_id", agentTicketId)
      .order("created_at", { ascending: true })
      .then(({ data }) => {
        if (!active || !data) return;
        setMessages((current) => {
          const known = new Set(current.map((message) => message.id).filter(Boolean));
          const incoming = data
            .filter((row) => row.user_id !== user.id && !known.has(row.id))
            .map((row) => ({ from: "agent" as const, text: row.message, id: row.id }));
          if (incoming.length) playPremiumReplySound();
          return [...current, ...incoming];
        });
      });
    const channel = supabase
      .channel(`support-agent-${agentTicketId}`)
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "support_replies",
        filter: `ticket_id=eq.${agentTicketId}`,
      }, (payload) => {
        const row = payload.new as { id: string; user_id: string; message: string };
        if (row.user_id !== user.id) {
          setMessages((current) => current.some((message) => message.id === row.id) ? current : [...current, { from: "agent", text: row.message, id: row.id }]);
          playPremiumReplySound();
        }
      })
      .on("postgres_changes", {
        event: "UPDATE",
        schema: "public",
        table: "support_tickets",
        filter: `id=eq.${agentTicketId}`,
      }, (payload) => {
        const ticket = payload.new as { status?: string };
        if (ticket.status === "closed" || ticket.status === "resolved") {
          setAgentChatClosed(true);
          setMessages((current) => current.some((message) => message.id === "agent-chat-closed") ? current : [...current, { from: "agent", id: "agent-chat-closed", text: "Customer Representative এই chat বন্ধ করেছেন। প্রয়োজনে নতুন Customer Agent request খুলতে পারবেন।" }]);
        }
      })
      .subscribe();
    return () => { active = false; void supabase.removeChannel(channel); };
  }, [mode, agentTicketId, user?.id]);

  useEffect(() => {
    if (!agentTicketId || !agentStartedAt || !user?.id || agentChatClosed) return;
    const remaining = Math.max(0, agentStartedAt + 10 * 60 * 1000 - Date.now());
    const timer = setTimeout(async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const accessToken = sessionData.session?.access_token;
        if (!accessToken) return;
        const response = await fetch("/api/public/support/expire-agent-chat", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({ ticketId: agentTicketId }),
        });
        const result = await response.json() as { ok?: boolean; closed?: boolean; agentReplied?: boolean; emailSent?: boolean };
        if (result.closed) {
          setAgentChatClosed(true);
          setMessages((current) => [...current, { from: "agent", text: `১০ মিনিটের মধ্যে Customer Representative উত্তর দিতে পারেননি, তাই এই chat স্বয়ংক্রিয়ভাবে বন্ধ করা হয়েছে।${result.emailSent ? " এ বিষয়ে আপনার ইমেইলেও জানানো হয়েছে।" : ""} প্রয়োজনে নতুন Customer Agent request খুলুন।` }]);
        } else if (result.agentReplied) {
          // A representative has replied, so keep this conversation open.
        }
      } catch (error) {
        console.error("Customer Agent auto-close check failed", error);
      }
    }, remaining);
    return () => clearTimeout(timer);
  }, [agentTicketId, agentStartedAt, user?.id, agentChatClosed]);
  
  const sendAgentMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = text.trim();
    if (!value || !agentTicketId || !user?.id || busy || agentChatClosed) return;
    primeReplySound();
    setText("");
    setBusy(true);
    const { error } = await supabase.from("support_replies").insert({
      ticket_id: agentTicketId,
      user_id: user.id,
      message: value,
    });
    if (error) {
      setMessages((current) => [...current, { from: "agent", text: "মেসেজ পাঠানো যায়নি। আবার চেষ্টা করুন।" }]);
      setText(value);
    } else {
      setMessages((current) => [...current, { from: "user", text: value }]);

    }
    setBusy(false);
  };

  const wa = waLink(settings.whatsapp_number, `Hello ${settings.site_name}, I need support.`);
  const tg = tgLink(settings.telegram_username);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, open, mode]);

  useEffect(() => {
    if (flow !== "pending" || !pendingTicket || !pendingDueAt) return;
    timeoutRef.current = setTimeout(async () => {
      if (!user?.id) return;
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const accessToken = sessionData.session?.access_token;
        if (!accessToken) return;
        const response = await fetch("/api/public/support/schedule-ai-ticket", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({ action: "status" }),
        });
        const result = await response.json() as { ok?: boolean; status?: string; ticketId?: string; error?: string };
        if (result.status === "processed" && result.ticketId) {
          setMessages((current) => [...current, { from: "bot", text: "ধন্যবাদ আপনার মূল্যবান সময় দিয়ে অপেক্ষা করার জন্য। আপনার রিকোয়েস্টটি সাপোর্ট টিকেট বা অ্যাডমিন সাপোর্টের কাছে স্থানান্তরিত করা হলো। এই চ্যাটটি এখন বন্ধ করা হচ্ছে।" }]);
          setFlow("done");
          setPendingTicket(null);
          setPendingDueAt(null);
          setAiLastUserTextAt(Date.now());
        } else if (result.status === "pending" || result.status === "processed") {
          // Ticket creation may be in progress; poll again rather than ending the chat early.
          setPendingDueAt(Date.now() + 10_000);
        } else if (result.status === "cancelled") {
          setFlow("issue");
          setPendingTicket(null);
          setPendingDueAt(null);
        } else {
          setMessages((current) => [...current, { from: "bot", text: result.error || "Support Ticket-এর status যাচাই করা যায়নি। Support request server-এ schedule করা ছিল; Normal Support-এ যোগাযোগ করতে পারেন।" }]);
          setFlow("done");
          setPendingTicket(null);
          setPendingDueAt(null);
        }
      } catch {
        setMessages((current) => [...current, { from: "bot", text: "Support Ticket server-এ schedule করা হয়েছে। Status এখন যাচাই করা যাচ্ছে না, তবে ticket timer browser-এর উপর নির্ভর করে না।" }]);
        setFlow("done");
        setPendingTicket(null);
        setPendingDueAt(null);
      }
    }, Math.max(0, pendingDueAt - Date.now()));
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, [flow, user?.id, pendingTicket, pendingDueAt]);

  useEffect(() => {
    const ticketTransferMessage = messages.some((message) =>
      message.from === "bot" && message.text.includes("আপনার রিকোয়েস্টটি সাপোর্ট টিকেট বা অ্যাডমিন সাপোর্টের কাছে স্থানান্তরিত করা হলো")
    );
    if (flow !== "done" || !ticketTransferMessage) return;
    const timer = setTimeout(() => {
      try { localStorage.removeItem(AI_SESSION_KEY); } catch { /* storage is optional */ }
      setMessages([]);
      setAiLastUserTextAt(null);
      setFlow("issue");
      setPendingTicket(null);
      setPendingDueAt(null);
      setText("");
      setMode("chooser");
    }, 2 * 60 * 1000);
    return () => clearTimeout(timer);
  }, [flow, messages]);

  const startAI = () => {
    setMode("ai");
    if (messages.length > 0 && aiLastUserTextAt && Date.now() - aiLastUserTextAt < AI_SESSION_TIMEOUT_MS) return;
    const now = Date.now();
    setFlow("issue");
    setAiLastUserTextAt(now);
    setMessages([{ from: "bot", text: greeting(agent) }]);
  };

  const generateVoiceReply = async (replyText: string): Promise<string | null> => {
    try {
      const response = await fetch("/api/public/support/voice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: replyText }),
      });
      const result = await response.json() as { ok?: boolean; audio?: string; mimeType?: string };
      if (!response.ok || !result.audio) return null;
      const binary = atob(result.audio);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
      const audioUrl = URL.createObjectURL(new Blob([bytes], { type: result.mimeType || "audio/wav" }));
      return audioUrl;
    } catch (error) {
      console.error("Website AI voice reply unavailable", error);
      return null;
    }
  };

  const sendVoiceRecording = async (blob: Blob) => {
    setTranscribing(true);
    try {
      const extension = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
      const form = new FormData();
      form.append("file", blob, "voice-message." + extension);
      const response = await fetch("/api/public/support/transcribe", { method: "POST", body: form });
      const result = await response.json() as { ok?: boolean; text?: string; error?: string };
      if (!response.ok || !result.text?.trim()) {
        setMessages((current) => [...current, { from: "bot", text: result.error || "ভয়েস মেসেজ বুঝতে পারিনি। আবার চেষ্টা করুন।" }]);
        return;
      }
      await submitMessage(undefined, result.text.trim(), true);
    } catch {
      setMessages((current) => [...current, { from: "bot", text: "ভয়েস মেসেজ পাঠানো যায়নি। Microphone permission ও internet connection পরীক্ষা করে আবার চেষ্টা করুন।" }]);
    } finally {
      setTranscribing(false);
    }
  };

  const toggleVoiceRecording = async () => {
    if (recording) {
      recorderRef.current?.stop();
      setRecording(false);
      return;
    }
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        throw new Error("এই browser-এ voice recording সমর্থিত নয়।");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"]
        .find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      voiceChunksRef.current = [];
      recorder.ondataavailable = (event) => { if (event.data.size) voiceChunksRef.current.push(event.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        const blob = new Blob(voiceChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        if (blob.size) void sendVoiceRecording(blob);
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (error) {
      setMessages((current) => [...current, { from: "bot", text: error instanceof Error ? error.message : "Microphone চালু করা যায়নি। Browser permission দিন।" }]);
    }
  };

  const resetChat = () => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    setMode("chooser");
    setAgentTicketId(null);
    setAgentChatClosed(false);
    setAgentStartedAt(null);
    setActiveSupportSource(null);
    setFlow("issue");
    setMessages([]);
    setText("");
    setAttachment(null);
    setSubmittedAttachment(null);
    setBusy(false);
  };

  const submitMessage = async (event?: FormEvent<HTMLFormElement>, forcedText?: string, voiceInput = false) => {
    event?.preventDefault();
    const value = forcedText?.trim() || text.trim() || (attachment ? "আমি সমস্যার একটি ছবি/স্ক্রিনশট সংযুক্ত করেছি। ছবিটি দেখে সাহায্য করুন।" : "");
    if (!value || busy || flow === "done") return;
    // Prime audio during the user's tap so iOS Safari can play the later reply chime.
    primeReplySound();
    setText("");
    setBusy(true);
    const currentAttachment = attachment;
    const nextMessages: ChatMessage[] = [...messages, { from: "user", text: value }];
    setAiLastUserTextAt(Date.now());
    if (flow === "pending") {
      void (async () => {
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          const accessToken = sessionData.session?.access_token;
          if (accessToken) {
            await fetch("/api/public/support/schedule-ai-ticket", {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
              body: JSON.stringify({ action: "cancel" }),
            });
          }
        } catch (error) {
          console.error("Could not cancel pending AI support ticket", error);
        }
      })();
      setPendingTicket(null);
      setPendingDueAt(null);
      setFlow("issue");
    }
    setMessages(nextMessages);

    try {
      let image: { mimeType: string; data: string } | undefined;
      if (currentAttachment) {
        if (!/^image\/(jpeg|png|webp)$/.test(currentAttachment.type) || currentAttachment.size > 5 * 1024 * 1024) {
          setMessages((current) => [...current, { from: "bot", text: "ছবিটি JPG, PNG বা WebP হতে হবে এবং ৫ MB-এর কম হতে হবে। অন্য ছবি বেছে আবার Send করুন।" }]);
          return;
        }
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("ছবি পড়া যায়নি"));
          reader.onerror = () => reject(new Error("ছবি পড়া যায়নি"));
          reader.readAsDataURL(currentAttachment);
        });
        image = { mimeType: currentAttachment.type, data: dataUrl.slice(dataUrl.indexOf(",") + 1) };
      }
      const response = await fetch("/api/public/support/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agentName: agent,
          image,
          messages: nextMessages.map((message) => ({
            role: message.from === "bot" ? "assistant" : "user",
            content: message.text,
          })),
        }),
      });
      const result = await response.json() as {
        reply?: string;
        error?: string;
        category?: "payment" | "expired" | "general";
        readyForTicket?: boolean;
        subject?: string;
        ticketMessage?: string;
      };
      if (!response.ok || !result.reply) {
        setMessages((current) => [...current, { from: "bot", text: result.error || "দুঃখিত, AI Support এখন উত্তর দিতে পারছে না। একটু পরে আবার চেষ্টা করুন অথবা Normal Support ব্যবহার করুন।" }]);
        return;
      }

      if (currentAttachment) { setSubmittedAttachment(currentAttachment); setAttachment(null); }

      // A ticket is opened only when the AI confirms that the required details have been collected.
      // Never create a ticket merely because a reply mentions a waiting period.
      const ticketFlowRequested = Boolean(result.readyForTicket);
      if (!ticketFlowRequested) {
        const replyId = "ai-reply-" + Date.now();
        if (voiceInput) {
          const audioUrl = await generateVoiceReply(result.reply!);
          setMessages((current) => [...current, audioUrl
            ? { from: "bot", id: replyId, text: result.reply!, audioUrl, audioOnly: true }
            : { from: "bot", id: replyId, text: result.reply! }]);
        } else {
          setMessages((current) => [...current, { from: "bot", id: replyId, text: result.reply! }]);
        }
        playPremiumReplySound();
      }
      if (ticketFlowRequested) {
        if (!user?.id) {
          setMessages((current) => [...current, { from: "bot", text: "Support Ticket খোলার জন্য আগে Login করুন। আপনার তথ্য কপি করে Normal Support-এ পাঠাতে পারেন।" }]);
          setFlow("done");
          return;
        }
        const transcript = [...nextMessages, { from: "bot" as const, text: result.reply! }]
          .map((message) => `${message.from === "user" ? "Customer" : "Assistant"}: ${message.text}`)
          .join("\n");
        let ticketMessage = (result.ticketMessage?.trim() || transcript).slice(0, 5000);
        const { data: sessionData } = await supabase.auth.getSession();
        const accessToken = sessionData.session?.access_token;
        if (!accessToken) {
          setMessages((current) => [...current, { from: "bot", text: "আপনার Login session শেষ হয়েছে। আবার Login করে Support Chat-এ চেষ্টা করুন।" }]);
          setFlow("done");
          return;
        }
        if (attachment) {
          const uploadForm = new FormData();
          uploadForm.append("file", attachment);
          const uploadResponse = await fetch("/api/public/support/upload-attachment", {
            method: "POST",
            headers: { Authorization: `Bearer ${accessToken}` },
            body: uploadForm,
          });
          const uploadResult = await uploadResponse.json() as { ok?: boolean; url?: string; error?: string };
          if (!uploadResponse.ok || !uploadResult.ok || !uploadResult.url) {
            setMessages((current) => [...current, { from: "bot", text: uploadResult.error || "ছবিটি আপলোড করা যায়নি। আবার চেষ্টা করুন অথবা ছবি ছাড়া টিকিট খুলুন।" }]);
            return;
          }
          ticketMessage = `${ticketMessage}\\n\\nCustomer photo attachment (private link): ${uploadResult.url}`.slice(0, 5000);
        }
        const ticketResponse = await fetch("/api/public/support/create-ticket", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({
            subject: result.subject || "AI Support Request",
            message: ticketMessage,
            source: "customer",
          }),
        });
        const ticketResult = await ticketResponse.json() as { ok?: boolean; ticketId?: string; error?: string; reused?: boolean };
        if (!ticketResponse.ok || !ticketResult.ok || !ticketResult.ticketId) {
          setMessages((current) => [...current, { from: "bot", text: ticketResult.error || "Support Ticket এখন খোলা যায়নি। আপনার তথ্য রয়ে গেছে—অনুগ্রহ করে আবার চেষ্টা করুন অথবা Normal Support ব্যবহার করুন।" }]);
          return;
        }
        const ticketReply = `ধন্যবাদ! আপনার Support Ticket এখনই খোলা হয়েছে। Ticket ID: ${ticketResult.ticketId}। আপনার তথ্য Support Team-এর কাছে পাঠানো হয়েছে। এই AI chat বন্ধ করা হচ্ছে।`;
        const ticketReplyId = "ai-ticket-" + Date.now();
        if (voiceInput) {
          const audioUrl = await generateVoiceReply(ticketReply);
          setMessages([...nextMessages, audioUrl
            ? { from: "bot", id: ticketReplyId, text: ticketReply, audioUrl, audioOnly: true }
            : { from: "bot", id: ticketReplyId, text: ticketReply }]);
        } else {
          setMessages([...nextMessages, { from: "bot", id: ticketReplyId, text: ticketReply }]);
        }
        setFlow("done");
        setPendingTicket(null);
        setPendingDueAt(null);
        setAiLastUserTextAt(Date.now());
      }
    } catch {
      setMessages((current) => [...current, { from: "bot", text: "ইন্টারনেট বা সার্ভারের সমস্যার কারণে উত্তর আনা যায়নি। আবার চেষ্টা করুন অথবা Normal Support ব্যবহার করুন।" }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="fixed bottom-24 right-4 left-auto z-50 flex flex-col items-end gap-2">
        <button type="button" onClick={() => setOpen((value) => !value)} aria-label="Open support chat" className="flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-xl ring-4 ring-background/80 transition-transform hover:scale-105">
          {open ? <X className="h-5 w-5" /> : <MessageCircle className="h-5 w-5" />}
        </button>
        {!open && <span className="rounded-full border border-border bg-background px-3 py-1 text-xs font-semibold shadow-lg">Support</span>}
      </div>

      {open && <section className="fixed bottom-24 right-4 left-auto z-50 flex max-h-[min(65vh,560px)] w-[min(360px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl" aria-label="Support chat">
        <header className="flex items-center justify-between gap-3 bg-primary px-3 py-2.5 text-primary-foreground">
          <div className="flex items-center gap-2"><span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15"><Bot className="h-5 w-5" /></span><div><p className="font-semibold">Support Center</p><p className="text-xs opacity-85">AI assistant & human support</p></div></div>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close support chat" className="rounded-full p-2 hover:bg-white/15"><X className="h-5 w-5" /></button>
        </header>

        {mode === "chooser" ? <div className="space-y-3 p-4">
          <p className="text-sm text-muted-foreground">আপনি কীভাবে সাপোর্ট নিতে চান?</p>
           {activeSupportSource && activeSupportSource !== "customer_agent" && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">আপনার একটি Support request ইতিমধ্যে খোলা আছে। সেটি বন্ধ হওয়া পর্যন্ত Customer Agent খোলা যাবে না।</p>}
           {restoringActiveTicket && <p className="text-xs text-muted-foreground">আপনার আগের Support request খোঁজা হচ্ছে…</p>}
          <button type="button" onClick={startAI} className="flex w-full items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4 text-left transition-colors hover:bg-primary/10">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-primary/10 text-primary"><Bot className="h-6 w-6" /></span><span><span className="block font-semibold">AI Support</span><span className="block text-xs text-muted-foreground">চ্যাটে সমস্যার তথ্য দিন</span></span>
          </button>
          <button type="button" onClick={() => void startHumanAgent()} disabled={agentStarting || restoringActiveTicket || (!!activeSupportSource && activeSupportSource !== "customer_agent")} className="flex w-full items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-left transition-colors hover:bg-emerald-500/10 disabled:opacity-60"><span className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600"><UserRound className="h-6 w-6" /></span><span><span className="block font-semibold">{agentStarting ? "Connecting…" : "Customer Agent"}</span><span className="block text-xs text-muted-foreground">মানুষের সঙ্গে সরাসরি চ্যাট করুন (Login required)</span></span></button>
          <div className="rounded-xl border border-border p-4"><div className="mb-3 flex items-center gap-2"><UserRound className="h-5 w-5" /><span className="font-semibold">Normal Support</span></div><div className="grid grid-cols-2 gap-2">
            {wa && <a href={wa} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-2 rounded-lg bg-success px-3 py-3 text-sm font-semibold text-background"><MessageCircle className="h-4 w-4" /> WhatsApp</a>}
            {tg && <a href={tg} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-2 rounded-lg bg-accent px-3 py-3 text-sm font-semibold text-accent-foreground"><Send className="h-4 w-4" /> Telegram</a>}
            {!wa && !tg && <p className="col-span-2 text-xs text-muted-foreground">Admin Panel থেকে WhatsApp/Telegram contact সেট করতে হবে।</p>}
          </div></div>
        </div> : mode === "agent" ? <>
          <div className="flex-1 space-y-3 overflow-y-auto p-3" aria-live="polite">
            <div className="rounded-lg bg-emerald-500/10 px-3 py-2 text-[11px] text-muted-foreground">Customer Agent Chat {agentTicketId ? "• Request: " + agentTicketId.slice(0, 8) : ""}{agentChatClosed ? " • Closed" : " • First reply deadline: 10 minutes"}</div>
            {messages.map((message, index) => <div key={message.id || index} className={`flex ${message.from === "user" ? "justify-end" : "justify-start"}`}><p className={`max-w-[88%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm ${message.from === "user" ? "rounded-br-sm bg-primary text-primary-foreground" : "rounded-bl-sm bg-muted text-foreground"}`}>{message.text}</p></div>)}
            <div ref={bottomRef} />
          </div>
          {agentTicketId && !agentChatClosed ? <form onSubmit={sendAgentMessage} className="flex items-center gap-2 border-t border-border p-3"><input value={text} onChange={(event) => setText(event.target.value)} placeholder="এজেন্টকে মেসেজ লিখুন…" maxLength={2000} className="min-w-0 flex-1 rounded-full border border-input bg-background px-4 py-2.5 text-base outline-none focus:ring-2 focus:ring-primary" aria-label="Message customer agent" /><button type="submit" disabled={!text.trim() || busy} aria-label="Send message to agent" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-50"><Send className="h-4 w-4" /></button></form> : <div className="border-t border-border p-3"><button type="button" onClick={resetChat} className="w-full rounded-lg border border-border px-3 py-2 text-sm font-semibold">Back to Support options</button></div>}
          {agentChatClosed && <div className="border-t border-border p-3 text-sm text-muted-foreground">এই chat বন্ধ হয়েছে। নতুন request করতে Back to Support options চাপুন।</div>}
          <button type="button" onClick={resetChat} className="border-t border-border px-3 py-2 text-xs text-muted-foreground hover:text-foreground">← Support options</button>
        </> : <>
          <div className="flex-1 space-y-3 overflow-y-auto p-3" aria-live="polite">
            <div className="rounded-lg bg-muted/70 px-3 py-2 text-[11px] text-muted-foreground">আপনি AI Support Assistant-এর সঙ্গে কথা বলছেন।</div>
            {messages.map((message, index) => <div key={message.id || index} className={`flex ${message.from === "user" ? "justify-end" : "justify-start"}`}><div className={`max-w-[88%] space-y-2 rounded-2xl px-3 py-2 text-sm ${message.from === "user" ? "rounded-br-sm bg-primary text-primary-foreground" : "rounded-bl-sm bg-muted text-foreground"}`}>{(!message.audioOnly || !message.audioUrl) && <p className="whitespace-pre-wrap break-words">{message.text}</p>}{message.audioUrl && <audio controls preload="none" src={message.audioUrl} className="h-9 w-full max-w-[240px]" aria-label="AI voice reply" />}</div></div>)}
            {(busy || transcribing) && <div className="flex justify-start" role="status" aria-label={transcribing ? "Transcribing voice" : "AI is typing"}><div className="flex items-center gap-1.5 rounded-2xl rounded-bl-sm bg-muted px-4 py-3 text-muted-foreground"><span className="sr-only">{transcribing ? "ভয়েস বোঝা হচ্ছে" : "উত্তর তৈরি হচ্ছে"}</span><span className="h-2 w-2 animate-bounce rounded-full bg-current [animation-delay:-0.3s]" /><span className="h-2 w-2 animate-bounce rounded-full bg-current [animation-delay:-0.15s]" /><span className="h-2 w-2 animate-bounce rounded-full bg-current" /></div></div>}<div ref={bottomRef} />
          </div>
          {recording && <div className="border-t border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-600 animate-pulse">● ভয়েস রেকর্ড হচ্ছে — বন্ধ করতে মাইক্রোফোন বাটনে চাপ দিন</div>}
          {transcribing && <div className="border-t border-border px-3 py-2 text-xs text-muted-foreground animate-pulse">আপনার ভয়েস বুঝে নেওয়া হচ্ছে…</div>}
          {flow === "done" ? <div className="space-y-2 border-t border-border p-3">
             <div className="flex items-center gap-2 text-sm"><CheckCircle2 className="h-4 w-4" /> কথোপকথন সম্পন্ন</div>
             <button type="button" onClick={resetChat} className="w-full rounded-lg border border-border px-3 py-2 text-sm font-semibold">Back to Support options</button>
             <div className="grid grid-cols-2 gap-2">{wa && <a href={wa} target="_blank" rel="noreferrer" className="rounded-lg bg-success px-3 py-2 text-center text-sm font-semibold text-background">WhatsApp</a>}{tg && <a href={tg} target="_blank" rel="noreferrer" className="rounded-lg bg-accent px-3 py-2 text-center text-sm font-semibold text-accent-foreground">Telegram</a>}</div>
           </div> : <form onSubmit={submitMessage} className="border-t border-border p-3">
             {attachment && <div className="mb-2 flex items-center justify-between gap-2 text-xs text-muted-foreground"><span className="truncate">Photo: {attachment.name}</span><button type="button" onClick={() => setAttachment(null)} className="px-2 py-1 underline">Remove</button></div>}
             <div className="flex items-center gap-2">
               <input ref={attachmentInputRef} type="file" accept="image/*,.jpg,.jpeg,.png,.webp" className="sr-only" onChange={(event) => {
                 const file = event.target.files?.[0] ?? null;
                 if (file && (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 5 * 1024 * 1024)) {
                   setMessages((current) => [...current, { from: "bot", text: "JPG, PNG বা WebP ছবি দিন; ফাইল ৫ MB-এর কম হতে হবে।" }]);
                   event.target.value = "";
                   return;
                 }
                 setAttachment(file);
                 event.target.value = "";
               }} />
               <button type="button" onClick={() => attachmentInputRef.current?.click()} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-input hover:bg-muted" aria-label="Choose a screenshot"><Paperclip className="h-4 w-4" /></button>
               <button type="button" onClick={() => void toggleVoiceRecording()} disabled={busy || transcribing} className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border transition ${recording ? "border-red-500 bg-red-500 text-white animate-pulse" : "border-input hover:bg-muted"}`} aria-label={recording ? "Stop voice recording" : "Record a voice message"}>{recording ? <Square className="h-4 w-4 fill-current" /> : <Mic className="h-4 w-4" />}</button>
               <input value={text} onChange={(event) => setText(event.target.value)} placeholder={flow === "pending" ? "সমস্যার সমাধান হয়েছে বা আরও তথ্য লিখুন…" : "আপনার মেসেজ লিখুন…"} maxLength={2000} className="min-w-0 flex-1 rounded-full border border-input bg-background px-4 py-2.5 text-base outline-none focus:ring-2 focus:ring-primary" aria-label="Your message" />
               <button type="submit" disabled={(!text.trim() && !attachment) || busy || transcribing || recording} aria-label="Send message" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-50"><Send className="h-4 w-4" /></button>
             </div>
           </form>}
          {flow !== "pending" && <button type="button" onClick={resetChat} className="border-t border-border px-3 py-2 text-xs text-muted-foreground hover:text-foreground">← Support options</button>}
        </>}
      </section>}
    </>
  );
}
