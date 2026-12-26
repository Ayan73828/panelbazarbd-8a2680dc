import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { Copy, KeyRound, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { AdminHeader, db, Field, Loadable, SwitchField, useInvalidateAll, useTable } from "@/components/admin/kit";
import { Confirm, errMsg } from "@/components/site/Confirm";
import { EmptyState } from "@/components/site/States";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useSettings } from "@/hooks/useSite";
import { money, PRODUCT_STATUSES, slugify, statusLabel } from "@/lib/site";
import { adminRunSupplierSync, adminSyncTelegramCatalog } from "@/lib/admin.functions";

export const Route = createFileRoute("/_authenticated/admin/products")({ component: AdminProducts });

type P = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const blank: P = {
  name: "", slug: "", category_id: "", short_description: "", full_description: "", features: "",
  image_url: "", images: "", price: 0, discount_price: "", stock: 0, status: "in_stock",
  demo_url: "", purchase_url: "", setup_tutorial_url: "", is_featured: false, is_best_seller: false, is_active: true, sort_order: 0,
};

function AdminProducts() {
  const q = useTable("products", "sort_order", true);
  const cats = useTable("categories", "sort_order", true);
  const { settings } = useSettings();
  const invalidate = useInvalidateAll();
  const [edit, setEdit] = useState<P | null>(null);
  const [bulkImagesOpen, setBulkImagesOpen] = useState(false);
  const [search, setSearch] = useState("");
  const runSupplierSync = useServerFn(adminRunSupplierSync);
  const syncTelegramCatalog = useServerFn(adminSyncTelegramCatalog);
  const [syncingSupplier, setSyncingSupplier] = useState(false);
  const [syncingTelegram, setSyncingTelegram] = useState(false);
  const catName = (id: string) => cats.data?.find((c) => c.id === id)?.name ?? "—";
  const list = (q.data ?? []).filter((p) => p.name.toLowerCase().includes(search.toLowerCase()));

  const run = async (fn: () => Promise<{ error: unknown }>, ok: string) => {
    const { error } = await fn();
    if (error) { toast.error(errMsg(error)); return; }
    toast.success(ok);
    invalidate();
  };

  const syncSupplier = async () => {
    if (syncingSupplier) return;
    setSyncingSupplier(true);
    try {
      const result = await runSupplierSync() as Record<string, unknown>;
      toast.success(`Supplier sync complete: ${Number(result.supplierProducts ?? 0)} products, ${Number(result.addedPackages ?? 0)} new durations.`);
      invalidate();
    } catch (error) {
      toast.error(errMsg(error));
    } finally {
      setSyncingSupplier(false);
    }
  };

  const syncTelegram = async () => {
    if (syncingTelegram) return;
    setSyncingTelegram(true);
    try {
      const result = await syncTelegramCatalog();
      toast.success(`Telegram catalog refreshed: ${result.categories} categories, ${result.products} products, ${result.packages} packages. Next Shop Now will show the latest data.`);
    } catch (error) {
      toast.error(errMsg(error));
    } finally {
      setSyncingTelegram(false);
    }
  };

  const duplicate = (p: P) => {
    const { id: _id, created_at: _c, updated_at: _u, ...rest } = p;
    const suffix = Math.random().toString(36).slice(2, 6);
    run(() => db.from("products").insert({ ...rest, name: `${p.name} (copy)`, slug: `${p.slug}-${suffix}`, is_active: false }), "Product duplicated (hidden until you enable it)");
  };

  return (
    <div>
      <AdminHeader title="Products" description="Add, edit and organise everything you sell." action={<div className="flex flex-wrap gap-2"><Button variant="outline" disabled={syncingTelegram} onClick={() => void syncTelegram()}><RefreshCw className={`mr-1 h-4 w-4 ${syncingTelegram ? "animate-spin" : ""}`} /> {syncingTelegram ? "Syncing Telegram…" : "Sync to Telegram"}</Button><Button variant="outline" disabled={syncingSupplier} onClick={() => void syncSupplier()}><RefreshCw className={`mr-1 h-4 w-4 ${syncingSupplier ? "animate-spin" : ""}`} /> {syncingSupplier ? "Syncing…" : "Sync Supplier"}</Button><Button variant="outline" onClick={() => setBulkImagesOpen(true)}>Bulk Image Upload</Button><Button onClick={() => setEdit({ ...blank })}><Plus className="mr-1 h-4 w-4" /> Add product</Button></div>} />
      <Input placeholder="Search products…" className="mb-4 max-w-sm" value={search} onChange={(e) => setSearch(e.target.value)} />
      <Loadable q={q}>
        {list.length === 0 ? <EmptyState title="No products" description="Add your first product to start selling." /> : (
          <div className="grid gap-2">
            {list.map((p) => (
              <div key={p.id} className="panel flex flex-wrap items-center gap-3 p-3">
                <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-surface-2">
                  {p.image_url && <img src={p.image_url} alt="" className="h-full w-full object-cover" />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{p.name} {!p.is_active && <span className="text-xs text-muted-foreground">(hidden)</span>}</p>
                  <p className="text-xs text-muted-foreground">
                    {catName(p.category_id)} · {money(p.discount_price || p.price, settings.currency_symbol)} · Stock {p.stock} · {statusLabel(p.status)}
                    {p.is_featured && " · Featured"}{p.is_best_seller && " · Best seller"}
                  </p>
                </div>
                <div className="flex w-full flex-wrap gap-1 sm:w-auto">
                  <Button asChild size="sm"><Link to="/admin/keys" search={{ product: p.id }}><KeyRound className="mr-1 h-4 w-4" /> Packages & Keys</Link></Button>
                  <Button size="sm" variant="secondary" onClick={() => run(() => db.from("products").update({ is_active: !p.is_active }).eq("id", p.id), p.is_active ? "Product hidden" : "Product enabled")}>{p.is_active ? "Disable" : "Enable"}</Button>
                  <Button size="icon" variant="ghost" aria-label="Edit" onClick={() => setEdit({ ...p, features: (p.features ?? []).join("\n"), images: (p.images ?? []).join("\n"), discount_price: p.discount_price ?? "", category_id: p.category_id ?? "" })}><Pencil className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" aria-label="Duplicate" onClick={() => duplicate(p)}><Copy className="h-4 w-4" /></Button>
                  <Confirm title="Delete this product?" description="This cannot be undone. Past orders are kept." confirmText="Delete" onConfirm={() => void run(() => db.from("products").delete().eq("id", p.id), "Product deleted")} trigger={<Button size="icon" variant="ghost" aria-label="Delete" className="text-destructive"><Trash2 className="h-4 w-4" /></Button>} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Loadable>
      {edit && <ProductDialog value={edit} cats={cats.data ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); invalidate(); }} />}
      {bulkImagesOpen && <BulkImageDialog products={q.data ?? []} onClose={() => setBulkImagesOpen(false)} onSaved={() => { setBulkImagesOpen(false); invalidate(); }} />}
    </div>
  );
}

function ProductDialog({ value, cats, onClose, onSaved }: { value: P; cats: P[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<P>(value);
  const [saving, setSaving] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const set = (k: string, v: unknown) => setF((s: P) => ({ ...s, [k]: v }));
  const uploadMedia = async (file: File, kind: "photo" | "video") => {
    const isPhoto = kind === "photo";
    const allowed = isPhoto
      ? ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]
      : ["video/mp4", "video/webm", "video/ogg"];
    if (!allowed.includes(file.type)) {
      toast.error(isPhoto ? "Choose a JPG, PNG, WEBP, GIF or AVIF image" : "Choose an MP4, WEBM or OGG video");
      return;
    }
    const maxBytes = isPhoto ? 8 * 1024 * 1024 : 100 * 1024 * 1024;
    if (file.size > maxBytes) {
      toast.error(isPhoto ? "Photo must be 8 MB or smaller" : "Video must be 100 MB or smaller");
      return;
    }
    const setter = isPhoto ? setUploadingPhoto : setUploadingVideo;
    setter(true);
    try {
      const bucket = isPhoto ? "product-images" : "product-videos";
      const extension = file.name.split(".").pop()?.toLowerCase() || (isPhoto ? "jpg" : "mp4");
      const path = `products/${f.id || "new"}/${Date.now()}-${crypto.randomUUID()}.${extension}`;
      const { data, error } = await db.storage.from(bucket).upload(path, file, {
        cacheControl: "31536000",
        contentType: file.type,
        upsert: false,
      });
      if (error) throw error;
      const { data: publicData } = db.storage.from(bucket).getPublicUrl(data.path);
      set(isPhoto ? "image_url" : "demo_url", publicData.publicUrl);
      toast.success(isPhoto ? "Main photo uploaded" : "Main video uploaded");
    } catch (error) {
      toast.error(errMsg(error));
    } finally {
      setter(false);
    }
  };
  const save = async () => {
    if (!f.name.trim()) { toast.error("Name is required"); return; }
    const price = Number(f.price);
    if (!(price >= 0)) { toast.error("Enter a valid price"); return; }
    const row = {
      name: f.name.trim().slice(0, 200),
      slug: slugify(f.slug || f.name) || `product-${Date.now()}`,
      category_id: f.category_id || null,
      short_description: f.short_description || null,
      full_description: f.full_description || null,
      features: String(f.features || "").split("\n").map((s) => s.trim()).filter(Boolean),
      image_url: f.image_url || null,
      images: String(f.images || "").split("\n").map((s) => s.trim()).filter(Boolean),
      price,
      discount_price: f.discount_price === "" || f.discount_price == null ? null : Number(f.discount_price),
      stock: Math.max(0, Math.floor(Number(f.stock) || 0)),
      status: f.status,
      demo_url: f.demo_url || null,
      purchase_url: f.purchase_url || null,
      setup_tutorial_url: String(f.setup_tutorial_url || "").trim() || null,
      is_featured: !!f.is_featured,
      is_best_seller: !!f.is_best_seller,
      is_active: !!f.is_active,
      sort_order: Math.floor(Number(f.sort_order) || 0),
    };
    setSaving(true);
    const { error } = f.id ? await db.from("products").update(row).eq("id", f.id) : await db.from("products").insert(row);
    setSaving(false);
    if (error) { toast.error(error.code === "23505" ? "That URL slug is already used" : errMsg(error)); return; }
    toast.success(f.id ? "Product updated" : "Product created");
    onSaved();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{f.id ? "Edit product" : "Add product"}</DialogTitle></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><Input value={f.name} onChange={(e) => set("name", e.target.value)} /></Field>
          <Field label="URL slug" hint="Leave empty to generate from name"><Input value={f.slug} onChange={(e) => set("slug", e.target.value)} /></Field>
          <Field label="Category">
            <select className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={f.category_id} onChange={(e) => set("category_id", e.target.value)}>
              <option value="">No category</option>
              {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Status">
            <select className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={f.status} onChange={(e) => set("status", e.target.value)}>
              {PRODUCT_STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
            </select>
          </Field>
          <Field label="Regular price"><Input type="number" min={0} step="0.01" value={f.price} onChange={(e) => set("price", e.target.value)} /></Field>
          <Field label="Discount price" hint="Optional"><Input type="number" min={0} step="0.01" value={f.discount_price} onChange={(e) => set("discount_price", e.target.value)} /></Field>
          <Field label="Stock"><Input type="number" min={0} value={f.stock} onChange={(e) => set("stock", e.target.value)} /></Field>
          <Field label="Sort position" hint="Lower shows first"><Input type="number" value={f.sort_order} onChange={(e) => set("sort_order", e.target.value)} /></Field>
          <div className="sm:col-span-2 space-y-3">
            <Field label="Main Photo" hint="Choose a photo from your phone gallery. JPG, PNG, WEBP, GIF or AVIF · max 8 MB.">
              <Input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" disabled={uploadingPhoto || saving} onChange={(e) => { const file = e.target.files?.[0]; if (file) void uploadMedia(file, "photo"); e.currentTarget.value = ""; }} />
            </Field>
            {f.image_url && <div className="flex items-center gap-3 rounded-lg border p-2"><img src={f.image_url} alt="Main photo preview" className="h-20 w-20 rounded-md object-cover" /><div className="min-w-0 flex-1"><p className="text-sm font-medium">Main photo selected</p><Button type="button" variant="ghost" size="sm" onClick={() => set("image_url", "")}>Remove photo</Button></div></div>}
            <Field label="Main Video" hint="Choose a video from your phone gallery. MP4, WEBM or OGG · max 100 MB. Video appears first.">
              <Input type="file" accept="video/mp4,video/webm,video/ogg" disabled={uploadingVideo || saving} onChange={(e) => { const file = e.target.files?.[0]; if (file) void uploadMedia(file, "video"); e.currentTarget.value = ""; }} />
            </Field>
            {f.demo_url && <div className="flex items-center justify-between gap-3 rounded-lg border p-2"><video src={f.demo_url} controls playsInline preload="metadata" className="max-h-28 max-w-[180px] rounded-md" /><div className="min-w-0 flex-1"><p className="text-sm font-medium">Main video selected</p><Button type="button" variant="ghost" size="sm" onClick={() => set("demo_url", "")}>Remove video</Button></div></div>}
            {(uploadingPhoto || uploadingVideo) && <p className="text-xs text-muted-foreground">Uploading media… please wait.</p>}
          </div>
          <div className="sm:col-span-2"><Field label="Short description"><Input maxLength={300} value={f.short_description ?? ""} onChange={(e) => set("short_description", e.target.value)} /></Field></div>
          <div className="sm:col-span-2"><Field label="Full description"><Textarea rows={4} value={f.full_description ?? ""} onChange={(e) => set("full_description", e.target.value)} /></Field></div>
          <div className="sm:col-span-2"><Field label="Features" hint="One per line"><Textarea rows={3} value={f.features} onChange={(e) => set("features", e.target.value)} /></Field></div>
          <Field label="Purchase / access URL" hint="Shown to buyers after order completes"><Input value={f.purchase_url ?? ""} onChange={(e) => set("purchase_url", e.target.value)} /></Field>
          <div className="sm:col-span-2"><Field label="Setup Tutorial URL" hint="YouTube, Telegram, or any https link. Shown after successful purchase on website and Telegram."><Input type="url" placeholder="https://…" value={f.setup_tutorial_url ?? ""} onChange={(e) => set("setup_tutorial_url", e.target.value)} /></Field></div>
          <SwitchField label="Visible on site" checked={!!f.is_active} onChange={(v) => set("is_active", v)} />
          <SwitchField label="Featured" checked={!!f.is_featured} onChange={(v) => set("is_featured", v)} />
          <SwitchField label="Best seller" checked={!!f.is_best_seller} onChange={(v) => set("is_best_seller", v)} />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={saving || uploadingPhoto || uploadingVideo}>{saving ? "Saving…" : "Save product"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}


function BulkImageDialog({ products, onClose, onSaved }: { products: P[]; onClose: () => void; onSaved: () => void }) {
  const [items, setItems] = useState<{ file: File; productId: string; ocrText: string; status: "reading" | "matched" | "unmatched" | "error" }[]>([]);
  const [uploading, setUploading] = useState(false); const [reading, setReading] = useState(false); const [progress, setProgress] = useState("");
  const loadOcr = async () => {
    const w = window as Window & { Tesseract?: any }; if (w.Tesseract) return w.Tesseract;
    await new Promise<void>((resolve, reject) => {
      const existing = document.querySelector("script[data-panel-ocr]") as HTMLScriptElement | null;
      if (existing) { existing.addEventListener("load", () => resolve(), { once: true }); existing.addEventListener("error", () => reject(new Error("OCR engine could not load")), { once: true }); if (w.Tesseract) resolve(); return; }
      const script = document.createElement("script"); script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js"; script.async = true; script.dataset.panelOcr = "1";
      script.onload = () => resolve(); script.onerror = () => reject(new Error("OCR engine could not load. Check your internet connection.")); document.head.appendChild(script);
    });
    if (!w.Tesseract) throw new Error("OCR engine is unavailable"); return w.Tesseract;
  };
  const normalize = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
  const editSimilarity = (a: string, b: string) => {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length > 40 || b.length > 40) return 0;
    let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const current = [i];
      for (let j = 1; j <= b.length; j++) current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
    return 1 - previous[b.length] / Math.max(a.length, b.length);
  };
  const matchProduct = (text: string, filename = "") => {
    const ocr = normalize(text);
    const fileText = normalize(filename.replace(/\.[^.]+$/, ""));
    const combined = [ocr, fileText].filter(Boolean).join(" ");
    if (!combined) return "";
    const candidates = products.map((p) => {
      const name = normalize(String(p.name ?? ""));
      const slug = normalize(String(p.slug ?? "").replace(/-/g, " "));
      if (!name || name.length < 3) return { id: p.id, score: 0 };
      const compactName = name.replace(/ /g, "");
      const compactText = combined.replace(/ /g, "");
      // Prefer a unique slug match when multiple products share the same display name.
      if (slug && slug.length >= 3 && (combined.includes(slug) || compactText.includes(slug.replace(/ /g, "")))) return { id: p.id, score: 1.15 };
      if (combined.includes(name) || compactText.includes(compactName)) return { id: p.id, score: 1 };
      const words = name.split(" ").filter((word: string) => word.length > 2);
      const hits = words.map((word: string) => {
        if (combined.includes(word)) return 1;
        const best = combined.split(" ").filter((part) => part.length >= 3).reduce((score, part) => Math.max(score, editSimilarity(word, part)), 0);
        return best >= 0.78 ? best : 0;
      });
      const tokenScore = hits.length ? hits.reduce((sum: number, hit: number) => sum + hit, 0) / hits.length : 0;
      const phraseScore = editSimilarity(name, combined.slice(0, Math.max(name.length + 8, name.length * 2)));
      return { id: p.id, score: Math.max(tokenScore, phraseScore * 0.85) };
    }).sort((a, b) => b.score - a.score);
    if (!candidates[0] || candidates[0].score < 0.68 || (candidates[1] && candidates[0].score - candidates[1].score < 0.12)) return "";
    return candidates[0].id;
  };
  const addFiles = async (files: FileList | null) => {
    if (!files) return;
    const valid = Array.from(files).filter((file) => { if (!["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"].includes(file.type)) { toast.error(file.name + ": unsupported image format"); return false; } if (file.size > 8 * 1024 * 1024) { toast.error(file.name + ": image must be 8 MB or smaller"); return false; } return true; });
    if (!valid.length) return;
    setReading(true); setItems((current) => [...current, ...valid.map((file) => ({ file, productId: "", ocrText: "", status: "reading" as const }))]);
    try { const Tesseract = await loadOcr(); for (const file of valid) { setProgress("Reading logo text: " + file.name); const result = await Tesseract.recognize(file, "eng", { workerPath: "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/worker.min.js", corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@5", langPath: "https://tessdata.projectnaptha.com/4.0.0" }); const text = String(result.data?.text ?? "").trim(); const productId = matchProduct(text, file.name); setItems((current) => current.map((item) => item.file === file ? { ...item, productId, ocrText: text, status: productId ? "matched" : "unmatched" } : item)); } }
    catch (error) { toast.error("Logo text reading failed: " + errMsg(error)); setItems((current) => current.map((item) => valid.includes(item.file) && item.status === "reading" ? { ...item, status: "error" } : item)); }
    finally { setReading(false); setProgress(""); }
  };
  const uploadAll = async () => {
    if (!items.length) { toast.error("Choose logos first"); return; } if (reading || items.some((item) => item.status === "reading")) { toast.error("Wait until logo reading finishes"); return; } const matchedItems = items.filter((item) => item.productId && item.status === "matched"); if (!matchedItems.length) { toast.error("No logo could be matched automatically. Make sure the product name is clear in the logo."); return; } if (new Set(matchedItems.map((item) => item.productId)).size !== matchedItems.length) { toast.error("Multiple logos matched the same product. Rename the logo files with the product slug to identify them correctly."); return; }
    setUploading(true); let completed = 0; const failures: string[] = [];
    for (const item of matchedItems) { const product = products.find((p) => p.id === item.productId); if (!product) { failures.push(item.file.name); continue; } setProgress("Uploading " + (completed + 1) + " of " + items.length + ": " + product.name); try { const extension = item.file.name.split(".").pop()?.toLowerCase() || "jpg"; const path = "products/" + product.id + "/" + Date.now() + "-" + crypto.randomUUID() + "." + extension; const { data, error } = await db.storage.from("product-images").upload(path, item.file, { cacheControl: "31536000", contentType: item.file.type, upsert: false }); if (error) throw error; const { data: publicData } = db.storage.from("product-images").getPublicUrl(data.path); const { error: updateError } = await db.from("products").update({ image_url: publicData.publicUrl }).eq("id", product.id); if (updateError) throw updateError; completed += 1; } catch (error) { failures.push(item.file.name + " (" + errMsg(error) + ")"); } }
    setUploading(false); setProgress(""); const skipped = items.length - matchedItems.length; if (failures.length) toast.error("Uploaded " + completed + "; failed " + failures.length + "; skipped " + skipped); else toast.success("Uploaded " + completed + " product logos" + (skipped ? "; skipped " + skipped + " unclear logo(s)" : "")); if (completed > 0) onSaved();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !uploading && !reading && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>Bulk Logo Upload — Auto Match</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">Upload all logos together. The system reads the product name printed inside each logo and automatically matches it to the product. Unclear matches are left for review so the wrong product photo is never replaced. JPG, PNG, WEBP, GIF or AVIF · max 8 MB each.</p>
        <Input type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif,image/avif" disabled={uploading || reading} onChange={(e) => { void addFiles(e.target.files); e.currentTarget.value = ""; }} />
        {items.length > 0 && <div className="grid gap-2">{items.map((item, index) => { const matched = products.find((product) => product.id === item.productId); return <div key={item.file.name + "-" + index} className="flex items-center gap-3 rounded-lg border p-2">
          <img src={URL.createObjectURL(item.file)} alt="" className="h-14 w-14 shrink-0 rounded-md object-contain bg-muted" />
          <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{item.file.name}</p><p className="text-xs text-muted-foreground">{item.status === "reading" ? "Reading text from logo…" : matched ? "Matched: " + matched.name + " · " + (matched.slug || String(matched.id).slice(0, 8)) : item.status === "error" ? "Text reading failed" : item.ocrText ? "Could not match automatically — will be skipped" : "No clear product name — will be skipped"}</p></div>
          <Button type="button" size="sm" variant="ghost" disabled={uploading || reading} onClick={() => setItems((current) => current.filter((_, i) => i !== index))}>Remove</Button></div>; })}</div>}
        {progress && <p className="text-xs text-muted-foreground">{progress}</p>}
        <div className="flex justify-end gap-2 pt-2"><Button variant="secondary" disabled={uploading || reading} onClick={onClose}>Cancel</Button><Button disabled={uploading || reading || items.length === 0 || !items.some((item) => item.productId && item.status === "matched")} onClick={() => void uploadAll()}>{uploading ? "Uploading…" : reading ? "Reading logo names…" : "Upload " + items.length + " matched logo(s)"}</Button></div>
      </DialogContent></Dialog>
  );
}