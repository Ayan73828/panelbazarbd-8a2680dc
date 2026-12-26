const MEDIA_HOST = "adminpanels.to";

export function productImageSrc(raw: string | null | undefined): string {
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" && (url.hostname === MEDIA_HOST || url.hostname === "www." + MEDIA_HOST) &&
        /^\/uploads\/products\/[a-zA-Z0-9._-]+\.(?:jpe?g|png|webp|gif)$/i.test(url.pathname)) {
      return "/api/media/image?url=" + encodeURIComponent(url.toString());
    }
  } catch {}
  return raw;
}

export function productVideoSrc(raw: string | null | undefined): string {
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" && (url.hostname === MEDIA_HOST || url.hostname === "www." + MEDIA_HOST) &&
        /^\/uploads\/videos\/[a-zA-Z0-9._-]+\.(?:mp4|webm|ogg)$/i.test(url.pathname)) {
      return "/api/media/video?url=" + encodeURIComponent(url.toString());
    }
  } catch {}
  return raw;
}

export function productVideoEmbedSrc(raw: string | null | undefined): string {
  if (!raw) return "";
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    let id = "";
    if (host === "youtu.be") id = url.pathname.split("/").filter(Boolean)[0] ?? "";
    else if (host === "youtube.com" || host === "m.youtube.com") {
      if (url.pathname === "/watch") id = url.searchParams.get("v") ?? "";
      else if (/^\/(?:embed|shorts)\//.test(url.pathname)) id = url.pathname.split("/").filter(Boolean)[1] ?? "";
    }
    return /^[a-zA-Z0-9_-]{6,}$/.test(id) ? "https://www.youtube-nocookie.com/embed/" + id : "";
  } catch { return ""; }
}
