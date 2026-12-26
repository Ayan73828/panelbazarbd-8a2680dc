import { createFileRoute } from "@tanstack/react-router";

const ALLOWED_IMAGE_HOSTS = new Set(["adminpanels.to", "www.adminpanels.to"]);

export const Route = createFileRoute("/api/media/image")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const rawUrl = new URL(request.url).searchParams.get("url");
        if (!rawUrl) return new Response("Missing image URL", { status: 400 });
        let source: URL;
        try { source = new URL(rawUrl); } catch { return new Response("Invalid image URL", { status: 400 }); }
        if (source.protocol !== "https:" || !ALLOWED_IMAGE_HOSTS.has(source.hostname.toLowerCase()) ||
            !/^\/uploads\/products\/[a-zA-Z0-9._-]+\.(?:jpe?g|png|webp|gif)$/i.test(source.pathname)) {
          return new Response("Image source is not allowed", { status: 403 });
        }
        try {
          const upstream = await fetch(source.toString(), {
            headers: { "User-Agent": "Mozilla/5.0 PanelBazarMediaProxy", "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8" },
            signal: AbortSignal.timeout(20_000),
            redirect: "error",
          });
          if (!upstream.ok) return new Response("Image source unavailable (" + upstream.status + ")", {
            status: upstream.status === 404 ? 404 : 502,
            headers: { "Cache-Control": "no-store" },
          });
          const contentType = upstream.headers.get("content-type") || "";
          if (!/^image\/(?:jpeg|png|webp|gif|avif)$/i.test(contentType)) {
            return new Response("Source did not return an image", { status: 502 });
          }
          return new Response(upstream.body, {
            status: 200,
            headers: { "Content-Type": contentType, "Cache-Control": "public, max-age=1800, s-maxage=1800", "X-Content-Type-Options": "nosniff" },
          });
        } catch (error) {
          console.error("Product image proxy failed", error);
          return new Response("Could not retrieve product image", { status: 502, headers: { "Cache-Control": "no-store" } });
        }
      },
    },
  },
});
