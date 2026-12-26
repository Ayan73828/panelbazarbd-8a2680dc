alter table public.reset_device_premium_users
  add column if not exists telegram_chat_id bigint,
  add column if not exists expires_at timestamptz,
  add column if not exists approved_by uuid;

create unique index if not exists reset_device_premium_users_telegram_chat_id_uidx
  on public.reset_device_premium_users (telegram_chat_id)
  where telegram_chat_id is not null;

create table if not exists public.reset_device_requests (
  id uuid primary key default gen_random_uuid(),
  telegram_chat_id bigint not null,
  telegram_user_id bigint,
  telegram_username text,
  first_name text,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'expired')),
  requested_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists reset_device_requests_status_idx
  on public.reset_device_requests (status, requested_at desc);

alter table public.reset_device_requests enable row level security;
revoke all on public.reset_device_requests from anon, authenticated;
