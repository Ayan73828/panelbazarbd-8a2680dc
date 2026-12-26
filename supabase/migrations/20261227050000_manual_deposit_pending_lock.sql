create or replace function public.enforce_manual_deposit_pending_lock()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if lower(coalesce(new.method, '')) in ('bkash', 'nagad') then
    perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));

    if exists (
      select 1
      from public.payments p
      where p.user_id = new.user_id
        and lower(p.method) in ('bkash', 'nagad')
        and lower(p.status) = 'pending'
        and p.created_at > now() - interval '30 minutes'
    ) then
      raise exception 'DEPOSIT_PENDING_WAIT';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists enforce_manual_deposit_pending_lock on public.payments;
create trigger enforce_manual_deposit_pending_lock
before insert on public.payments
for each row
execute function public.enforce_manual_deposit_pending_lock();
