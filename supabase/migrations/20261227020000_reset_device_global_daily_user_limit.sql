create table if not exists public.reset_device_actor_daily_usage (
  actor_hash text not null check (length(actor_hash) = 64),
  usage_date date not null,
  reset_count integer not null default 0 check (reset_count between 0 and 2),
  created_at timestamptz not null default now(),
  primary key (actor_hash, usage_date)
);

alter table public.reset_device_actor_daily_usage enable row level security;
revoke all on public.reset_device_actor_daily_usage from anon, authenticated;

create or replace function public.reserve_reset_device_actor_daily_use(p_actor_hash text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_date date := (now() at time zone 'Asia/Dhaka')::date;
  v_count integer;
begin
  if p_actor_hash is null or length(p_actor_hash) <> 64 then
    raise exception 'Invalid actor fingerprint';
  end if;

  insert into public.reset_device_actor_daily_usage (actor_hash, usage_date, reset_count)
  values (p_actor_hash, v_date, 1)
  on conflict (actor_hash, usage_date)
  do update set reset_count = public.reset_device_actor_daily_usage.reset_count + 1
    where public.reset_device_actor_daily_usage.reset_count < 2
  returning reset_count into v_count;

  return found;
end;
$function$;

revoke all on function public.reserve_reset_device_actor_daily_use(text) from public, anon, authenticated;
grant execute on function public.reserve_reset_device_actor_daily_use(text) to service_role;
