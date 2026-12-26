import { createFileRoute } from "@tanstack/react-router";

const ALLOWED_VIDEO_HOSTS = new Set(["adminpanels.to", "www.adminpanels.to"]);

export const Route = createFileRoute("/api/media/video")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const requestUrl = new URL(request.url);
        const rawUrl = requestUrl.searchParams.get("url");
        if (!rawUrl) return new Response("Missing video URL", { status: 400 });
        let source: URL;
        try { source = new URL(rawUrl); } catch { return new Response("Invalid video URL", { status: 400 }); }
        if (source.protocol !== "https:" || !ALLOWED_VIDEO_HOSTS.has(source.hostname.toLowerCase()) ||
            !/\.(mp4|webm|ogg)$/i.test(source.pathname)) {
          return new Response("Video source is not allowed", { status: 403 });
        }
        try {
          const headers = new Headers({ "User-Agent": "Mozilla/5.0 PanelBazarMediaProxy" });
          const range = request.headers.get("range");
          if (range) headers.set("Range", range);
          const upstream = await fetch(source.toString(), {
            method: "GET",
            headers,
            signal: AbortSignal.timeout(25_000),
            redirect: "follow",
          });
          if (!upstream.ok && upstream.status !== 206) {
            return new Response("Video source unavailable (" + upstream.status + ")", {
              status: upstream.status === 404 ? 404 : 502,
              headers: { "Cache-Control": "no-store" },
            });
          }
          const responseHeaders = new Headers();
          for (const key of ["content-type", "content-length", "content-range", "accept-ranges", "last-modified", "etag"]) {
            const value = upstream.headers.get(key);
            if (value) responseHeaders.set(key, value);
          }
          if (!responseHeaders.has("content-type")) responseHeaders.set("Content-Type", "video/mp4");
          responseHeaders.set("Cache-Control", "public, max-age=300");
          responseHeaders.set("Access-Control-Allow-Origin", "*");
          responseHeaders.set("X-Content-Type-Options", "nosniff");
          return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
        } catch (error) {
          console.error("Product video proxy failed", error);
          return new Response("Could not retrieve video from supplier", { status: 502, headers: { "Cache-Control": "no-store" } });
        }
      },
    },
  },
});
