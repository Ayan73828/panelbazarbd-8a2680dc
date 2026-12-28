import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/support/transcribe")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const apiKey = process.env["GEMINI_API_KEY"];
        if (!apiKey) return Response.json({ error: "Voice transcription is not configured." }, { status: 503 });
        try {
          const form = await request.formData();
          const file = form.get("file");
          if (!(file instanceof File)) return Response.json({ error: "একটি voice recording পাঠান।" }, { status: 400 });
          const allowed = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-wav", "audio/mpga"];
          const mimeType = file.type.split(";")[0] || "";
          if (!allowed.includes(mimeType) || file.size < 1 || file.size > 20 * 1024 * 1024) {
            return Response.json({ error: "Voice file format বা size সমর্থিত নয়। আবার রেকর্ড করুন (সর্বোচ্চ ২০ MB)।" }, { status: 400 });
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = "";
          for (let offset = 0; offset < bytes.length; offset += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
          }
          const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=" + encodeURIComponent(apiKey), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [
                { text: "Transcribe this audio exactly in the language actually spoken. IMPORTANT: If the speaker speaks Bengali (including Bangladeshi Bengali), write the transcript in Bengali script (বাংলা অক্ষর), never romanized Banglish and never translate it into English. If the speaker speaks English, write in English. Preserve the speaker's original language, meaning, names, product names, numbers and IDs. Return only the transcript, no explanation." },
                { inlineData: { mimeType, data: btoa(binary) } },
              ] }],
              generationConfig: { temperature: 0, maxOutputTokens: 1200 },
            }),
            signal: AbortSignal.timeout(60000),
          });
          const data = await response.json().catch(() => ({})) as any;
          const transcript = String(data?.candidates?.[0]?.content?.parts?.map((part: any) => part.text ?? "").join("") ?? "").trim();
          if (!response.ok || !transcript) {
            console.error("Website AI voice transcription failed", data?.error?.message || response.status);
            return Response.json({ error: "ভয়েসটি বুঝতে পারিনি। আরেকবার পরিষ্কারভাবে রেকর্ড করুন।" }, { status: 502 });
          }
          return Response.json({ ok: true, text: transcript });
        } catch (error) {
          console.error("Website AI voice transcription error", error instanceof Error ? error.message : error);
          return Response.json({ error: "ভয়েস মেসেজ প্রসেস করা যায়নি। আবার চেষ্টা করুন।" }, { status: 500 });
        }
      },
    },
  },
});
