-- Store manually uploaded product videos in a public bucket.
-- Upload, replace, and delete are restricted to admins; public users can only read.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-videos', 'product-videos', true, 104857600, array['video/mp4','video/webm','video/ogg'])
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists product_videos_public_read on storage.objects;
create policy product_videos_public_read
on storage.objects for select
using (bucket_id = 'product-videos');

drop policy if exists product_videos_admin_upload on storage.objects;
create policy product_videos_admin_upload
on storage.objects for insert
with check (bucket_id = 'product-videos' and is_admin());

drop policy if exists product_videos_admin_update on storage.objects;
create policy product_videos_admin_update
on storage.objects for update
using (bucket_id = 'product-videos' and is_admin())
with check (bucket_id = 'product-videos' and is_admin());

drop policy if exists product_videos_admin_delete on storage.objects;
create policy product_videos_admin_delete
on storage.objects for delete
using (bucket_id = 'product-videos' and is_admin());
