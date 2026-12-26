create table if not exists public.reset_device_premium_users (
  telegram_chat_id bigint primary key,
  expires_at timestamptz not null,
  approved_by uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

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
  reviewed_by uuid references auth.users(id) on delete set null,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists reset_device_requests_status_idx
  on public.reset_device_requests (status, requested_at desc);

alter table public.reset_device_premium_users enable row level security;
alter table public.reset_device_requests enable row level security;
revoke all on public.reset_device_premium_users from anon, authenticated;
revoke all on public.reset_device_requests from anon, authenticated;
