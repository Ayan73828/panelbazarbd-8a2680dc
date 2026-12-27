import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/support/voice")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const apiKey = process.env["GEMINI_API_KEY"];
        if (!apiKey) return Response.json({ error: "Voice replies are not configured." }, { status: 503 });
        try {
          const body = await request.json() as { text?: string };
          const text = typeof body.text === "string" ? body.text.trim().slice(0, 3000) : "";
          if (!text) return Response.json({ error: "Voice text is required." }, { status: 400 });
          const isBangla = /[\\u0980-\\u09FF]/.test(text);
          const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:generateContent?key=" + encodeURIComponent(apiKey), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text }] }],
              generationConfig: {
                responseModalities: ["AUDIO"],
                speechConfig: {
                  voiceConfig: { voice: "Kore" },
                  ...(isBangla ? { languageCode: "bn-BD" } : {}),
                },
              },
            }),
            signal: AbortSignal.timeout(60000),
          });
          const data = await response.json().catch(() => ({})) as {
            candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }> } }>;
            error?: { message?: string };
          };
          const audio = data.candidates?.[0]?.content?.parts?.find((part) => part.inlineData?.data)?.inlineData;
          if (!response.ok || !audio?.data) {
            console.error("Website AI voice reply failed", data.error?.message || response.status);
            return Response.json({ error: "Voice reply could not be generated." }, { status: 502 });
          }
          return Response.json({ ok: true, audio: audio.data, mimeType: audio.mimeType || "audio/wav" });
        } catch (error) {
          console.error("Website AI voice reply error", error instanceof Error ? error.message : error);
          return Response.json({ error: "Voice reply could not be generated." }, { status: 500 });
        }
      },
    },
  },
});
