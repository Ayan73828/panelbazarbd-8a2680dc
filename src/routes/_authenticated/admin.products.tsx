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
import { adminRunSupplierSync } from "@/lib/admin.functions";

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
  const [syncingSupplier, setSyncingSupplier] = useState(false);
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

  const duplicate = (p: P) => {
    const { id: _id, created_at: _c, updated_at: _u, ...rest } = p;
    const suffix = Math.random().toString(36).slice(2, 6);
    run(() => db.from("products").insert({ ...rest, name: `${p.name} (copy)`, slug: `${p.slug}-${suffix}`, is_active: false }), "Product duplicated (hidden until you enable it)");
  };

  return (
    <div>
      <AdminHeader title="Products" description="Add, edit and organise everything you sell." action={<div className="flex flex-wrap gap-2"><Button variant="outline" disabled={syncingSupplier} onClick={() => void syncSupplier()}><RefreshCw className={`mr-1 h-4 w-4 ${syncingSupplier ? "animate-spin" : ""}`} /> {syncingSupplier ? "Syncing…" : "Sync Supplier"}</Button><Button variant="outline" onClick={() => setBulkImagesOpen(true)}>Bulk Image Upload</Button><Button onClick={() => setEdit({ ...blank })}><Plus className="mr-1 h-4 w-4" /> Add product</Button></div>} />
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
  const [items, setItems] = useState<{ file: File; productId: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState("");
  const addFiles = (files: FileList | null) => {
    if (!files) return;
    const next: { file: File; productId: string }[] = [];
    for (const file of Array.from(files)) {
      if (!["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"].includes(file.type)) {
        toast.error(`${file.name}: unsupported image format`);
        continue;
      }
      if (file.size > 8 * 1024 * 1024) {
        toast.error(`${file.name}: image must be 8 MB or smaller`);
        continue;
      }
      next.push({ file, productId: "" });
    }
    setItems((current) => [...current, ...next]);
  };
  const updateProduct = (index: number, productId: string) => {
    setItems((current) => current.map((item, i) => i === index ? { ...item, productId } : item));
  };
  const uploadAll = async () => {
    if (!items.length) { toast.error("Choose images first"); return; }
    if (items.some((item) => !item.productId)) { toast.error("Select a product for every image"); return; }
    if (new Set(items.map((item) => item.productId)).size !== items.length) { toast.error("Choose a different product for each image"); return; }
    setUploading(true);
    let completed = 0;
    const failures: string[] = [];
    for (const item of items) {
      const product = products.find((p) => p.id === item.productId);
      if (!product) { failures.push(item.file.name); continue; }
      setProgress(`Uploading ${completed + 1} of ${items.length}: ${product.name}`);
      try {
        const extension = item.file.name.split(".").pop()?.toLowerCase() || "jpg";
        const path = `products/${product.id}/${Date.now()}-${crypto.randomUUID()}.${extension}`;
        const { data, error } = await db.storage.from("product-images").upload(path, item.file, {
          cacheControl: "31536000", contentType: item.file.type, upsert: false,
        });
        if (error) throw error;
        const { data: publicData } = db.storage.from("product-images").getPublicUrl(data.path);
        const { error: updateError } = await db.from("products").update({ image_url: publicData.publicUrl }).eq("id", product.id);
        if (updateError) throw updateError;
        completed += 1;
      } catch (error) {
        failures.push(`${item.file.name} (${errMsg(error)})`);
      }
    }
    setUploading(false);
    setProgress("");
    if (failures.length) {
      toast.error(`Uploaded ${completed}; failed ${failures.length}: ${failures.slice(0, 2).join(", ")}`);
    } else {
      toast.success(`Successfully uploaded ${completed} product images`);
      onSaved();
    }
    if (completed > 0) onSaved();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !uploading && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>Bulk Image Upload</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">Select multiple photos from your phone gallery, then assign each photo to a product. JPG, PNG, WEBP, GIF or AVIF · max 8 MB per image.</p>
        <Input type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif,image/avif" disabled={uploading} onChange={(e) => { addFiles(e.target.files); e.currentTarget.value = ""; }} />
        {items.length > 0 && <div className="grid gap-2">
          {items.map((item, index) => (
            <div key={`${item.file.name}-${index}`} className="flex flex-wrap items-center gap-2 rounded-lg border p-2">
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{item.file.name}</p><p className="text-xs text-muted-foreground">{(item.file.size / 1024 / 1024).toFixed(2)} MB</p></div>
              <select className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm" value={item.productId} disabled={uploading} onChange={(e) => updateProduct(index, e.target.value)}>
                <option value="">Select product…</option>
                {products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
              </select>
              <Button type="button" size="sm" variant="ghost" disabled={uploading} onClick={() => setItems((current) => current.filter((_, i) => i !== index))}>Remove</Button>
            </div>
          ))}
        </div>}
        {progress && <p className="text-xs text-muted-foreground">{progress}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" disabled={uploading} onClick={onClose}>Cancel</Button>
          <Button disabled={uploading || items.length === 0} onClick={() => void uploadAll()}>{uploading ? "Uploading…" : `Upload ${items.length} image(s)`}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
