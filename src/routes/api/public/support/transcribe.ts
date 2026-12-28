import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/support/transcribe")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const apiKey = process.env["GROQ_API_KEY"];
        if (!apiKey) return Response.json({ error: "Voice transcription is not configured." }, { status: 503 });
        try {
          const form = await request.formData();
          const file = form.get("file");
          if (!(file instanceof File)) return Response.json({ error: "একটি voice recording পাঠান।" }, { status: 400 });
          const allowed = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-wav", "audio/mpga"];
          if (!allowed.includes(file.type.split(";")[0] || "") || file.size < 1 || file.size > 20 * 1024 * 1024) {
            return Response.json({ error: "Voice file format বা size সমর্থিত নয়। আবার রেকর্ড করুন (সর্বোচ্চ ২০ MB)।" }, { status: 400 });
          }
          const payload = new FormData();
          payload.append("file", file, file.name || "voice-message.webm");
          payload.append("model", "whisper-large-v3-turbo");
          payload.append("response_format", "json");
          payload.append("prompt", "Transcribe exactly what the speaker says. Detect the spoken language automatically. Do not translate. If the speaker speaks Bengali, write the transcription in Bengali script. If the speaker speaks English, write it in English. Preserve the original language.");
          const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
            method: "POST",
            headers: { Authorization: "Bearer " + apiKey },
            body: payload,
            signal: AbortSignal.timeout(60000),
          });
          const data = await response.json().catch(() => ({})) as { text?: string; error?: { message?: string } };
          if (!response.ok || !data.text?.trim()) {
            console.error("Website AI voice transcription failed", data.error?.message || response.status);
            return Response.json({ error: "ভয়েসটি বুঝতে পারিনি। আরেকবার পরিষ্কারভাবে রেকর্ড করুন।" }, { status: 502 });
          }
          return Response.json({ ok: true, text: data.text.trim() });
        } catch (error) {
          console.error("Website AI voice transcription error", error instanceof Error ? error.message : error);
          return Response.json({ error: "ভয়েস মেসেজ প্রসেস করা যায়নি। আবার চেষ্টা করুন।" }, { status: 500 });
        }
      },
    },
  },
});
