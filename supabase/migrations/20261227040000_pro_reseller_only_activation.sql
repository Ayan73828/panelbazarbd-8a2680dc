-- Pro-only reseller membership. Normal reseller, bundle, upgrade and recurring 15-day credit rules are retired.
create or replace function public.get_pro_reseller_activation_status()
returns jsonb language plpgsql security definer set search_path=public as $$
declare u uuid:=auth.uid(); p public.profiles%rowtype;
begin
 if u is null then raise exception 'Authentication required'; end if;
 select * into p from public.profiles where id=u;
 if not found then raise exception 'Profile not found'; end if;
 return jsonb_build_object('is_pro_reseller',coalesce(p.is_pro_reseller,false),'verified',coalesce(p.pro_reseller_verified,false),'balance',coalesce(p.balance,0),'required',500,'activation_fee',100,'short',greatest(0,500-coalesce(p.balance,0)));
end; $$;

create or replace function public.verify_pro_reseller_deposit()
returns jsonb language plpgsql security definer set search_path=public as $$
declare u uuid:=auth.uid(); p public.profiles%rowtype; nb numeric(12,2);
begin
 if u is null then raise exception 'Authentication required'; end if;
 select * into p from public.profiles where id=u for update;
 if not found then raise exception 'Profile not found'; end if;
 if coalesce(p.is_pro_reseller,false) then return jsonb_build_object('status','ALREADY_ACTIVE','balance',p.balance,'short',0); end if;
 if coalesce(p.balance,0)<500 then return jsonb_build_object('status','SHORT','deposited',coalesce(p.balance,0),'short',500-coalesce(p.balance,0)); end if;
 nb:=p.balance-100;
 perform set_config('app.bypass_profile_guard','on',true);
 update public.profiles set is_reseller=true,is_pro_reseller=true,pro_reseller_package_purchased=true,
  pro_reseller_package_purchased_at=coalesce(pro_reseller_package_purchased_at,now()),
  pro_reseller_verified=true,pro_reseller_verified_at=now(),reseller_discount_percent=0,
  pro_reseller_cycle_started_at=null,pro_reseller_cycle_deadline=null,balance=nb,updated_at=now()
 where id=u;
 insert into public.wallet_transactions(user_id,amount,type,description,balance_after)
 values(u,-100,'pro_reseller_activation_fee','Pro Reseller one-time activation fee',nb);
 return jsonb_build_object('status','ACTIVATED','balance',nb,'fee',100,'required',500);
end; $$;

create or replace function public.verify_pro_reseller_from_telegram(p_telegram_user_id bigint,p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare p public.profiles%rowtype; nb numeric(12,2);
begin
 if p_telegram_user_id is null or p_user_id is null then raise exception 'Telegram identity required'; end if;
 if not exists(select 1 from public.telegram_accounts where telegram_user_id=p_telegram_user_id and user_id=p_user_id) then raise exception 'Telegram account verification failed'; end if;
 select * into p from public.profiles where id=p_user_id for update;
 if not found then raise exception 'Profile not found'; end if;
 if coalesce(p.is_pro_reseller,false) then return jsonb_build_object('status','ALREADY_ACTIVE','balance',p.balance); end if;
 if coalesce(p.balance,0)<500 then return jsonb_build_object('status','SHORT','short',500-coalesce(p.balance,0),'balance',coalesce(p.balance,0)); end if;
 nb:=p.balance-100;
 perform set_config('app.bypass_profile_guard','on',true);
 update public.profiles set is_reseller=true,is_pro_reseller=true,pro_reseller_package_purchased=true,
  pro_reseller_package_purchased_at=coalesce(pro_reseller_package_purchased_at,now()),
  pro_reseller_verified=true,pro_reseller_verified_at=now(),reseller_discount_percent=0,
  pro_reseller_cycle_started_at=null,pro_reseller_cycle_deadline=null,balance=nb,updated_at=now()
 where id=p_user_id;
 insert into public.wallet_transactions(user_id,amount,type,description,balance_after)
 values(p_user_id,-100,'pro_reseller_activation_fee','Pro Reseller one-time activation fee via Telegram',nb);
 return jsonb_build_object('status','ACTIVATED','balance',nb,'fee',100);
end; $$;

create or replace function public.process_pro_reseller_cycles()
returns integer language plpgsql security definer set search_path=public as $$
begin
 update public.profiles set pro_reseller_cycle_started_at=null,pro_reseller_cycle_deadline=null
 where is_pro_reseller=true and (pro_reseller_cycle_started_at is not null or pro_reseller_cycle_deadline is not null);
 return 0;
end; $$;

create or replace function public.mark_pro_reseller_deposit_verified()
returns trigger language plpgsql set search_path=public as $$ begin return new; end; $$;

create or replace function public.activate_reseller()
returns text language plpgsql security definer set search_path=public as $$ begin return 'DISABLED'; end; $$;

create or replace function public.activate_reseller_with_coupon(p_coupon_code text default null)
returns text language plpgsql security definer set search_path=public as $$ begin return 'DISABLED'; end; $$;

create or replace function public.activate_reseller_bundle(p_coupon_code text default null)
returns text language plpgsql security definer set search_path=public as $$ begin return 'DISABLED'; end; $$;

create or replace function public.activate_pro_reseller(p_coupon_code text default null)
returns text language plpgsql security definer set search_path=public as $$ begin return 'DISABLED'; end; $$;

create or replace function public.activate_reseller_from_telegram(p_telegram_user_id bigint,p_user_id uuid)
returns text language plpgsql security definer set search_path=public as $$ begin return 'DISABLED'; end; $$;

create or replace function public.admin_set_reseller_discount(p_percent numeric)
returns integer language plpgsql security definer set search_path=public as $$
begin
 if auth.uid() is null or not public.has_role(auth.uid(),'admin') then raise exception 'Forbidden'; end if;
 update public.site_settings set value='0' where key='reseller_discount_percent';
 update public.profiles set reseller_discount_percent=0,updated_at=now() where is_reseller=true;
 return 0;
end; $$;

update public.profiles
set is_reseller=coalesce(is_pro_reseller,false),reseller_discount_percent=0,
 pro_reseller_cycle_started_at=null,pro_reseller_cycle_deadline=null,
 pro_reseller_verified=case when is_pro_reseller then true else false end,
 pro_reseller_verified_at=case when is_pro_reseller then coalesce(pro_reseller_verified_at,now()) else null end,
 updated_at=now()
where is_reseller is distinct from coalesce(is_pro_reseller,false)
 or coalesce(reseller_discount_percent,0)<>0
 or pro_reseller_cycle_started_at is not null
 or pro_reseller_cycle_deadline is not null;

insert into public.site_settings(key,value) values('reseller_discount_percent','0')
on conflict(key) do update set value='0';

revoke all on function public.get_pro_reseller_activation_status() from public,anon;
grant execute on function public.get_pro_reseller_activation_status() to authenticated;
revoke all on function public.verify_pro_reseller_deposit() from public,anon;
grant execute on function public.verify_pro_reseller_deposit() to authenticated;
revoke all on function public.verify_pro_reseller_from_telegram(bigint,uuid) from public,anon,authenticated;
grant execute on function public.verify_pro_reseller_from_telegram(bigint,uuid) to service_role;
