create or replace function public.get_reset_device_access_for_user(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_reseller boolean := false; v_license boolean := false; v_limit integer := 0; v_used integer := 0; v_date date := (now() at time zone 'Asia/Dhaka')::date;
begin
 select (coalesce(is_reseller,false) or coalesce(is_pro_reseller,false)) into v_reseller from public.profiles where id=p_user_id;
 select exists(select 1 from public.reset_device_licenses where used_by=p_user_id and is_active and (expires_at is null or expires_at>now())) into v_license;
 if v_reseller then v_limit:=5; elsif v_license then v_limit:=2; end if;
 select reset_count into v_used from public.reset_device_web_daily_usage where user_id=p_user_id and usage_date=v_date;
 return jsonb_build_object('access_type',case when v_reseller then 'reseller' when v_license then 'license' else 'none' end,'daily_limit',v_limit,'used',coalesce(v_used,0),'remaining',greatest(0,v_limit-coalesce(v_used,0)));
end $$;

create or replace function public.redeem_reset_device_license_for_user(p_user_id uuid, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_license public.reset_device_licenses%rowtype;
begin
 if p_user_id is null then raise exception 'Telegram account is not linked'; end if;
 select * into v_license from public.reset_device_licenses where code=upper(trim(p_code)) for update;
 if not found or not v_license.is_active then raise exception 'Invalid or inactive license key'; end if;
 if v_license.expires_at is not null and v_license.expires_at<=now() then raise exception 'License has expired'; end if;
 if v_license.used_by is not null and v_license.used_by<>p_user_id then raise exception 'License key has already been redeemed'; end if;
 update public.reset_device_licenses set used_by=p_user_id, redeemed_at=coalesce(redeemed_at,now()) where id=v_license.id;
 return jsonb_build_object('success',true,'expires_at',v_license.expires_at);
end $$;

create or replace function public.reserve_reset_device_use_for_user(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_reseller boolean:=false; v_license boolean:=false; v_limit integer:=0; v_count integer; v_date date:=(now() at time zone 'Asia/Dhaka')::date;
begin
 select (coalesce(is_reseller,false) or coalesce(is_pro_reseller,false)) into v_reseller from public.profiles where id=p_user_id;
 select exists(select 1 from public.reset_device_licenses where used_by=p_user_id and is_active and (expires_at is null or expires_at>now())) into v_license;
 if v_reseller then v_limit:=5; elsif v_license then v_limit:=2; else return jsonb_build_object('success',false,'reason','no_access','remaining',0,'daily_limit',0); end if;
 insert into public.reset_device_web_daily_usage(user_id,usage_date,reset_count) values(p_user_id,v_date,1)
 on conflict(user_id,usage_date) do update set reset_count=public.reset_device_web_daily_usage.reset_count+1
 where public.reset_device_web_daily_usage.reset_count<v_limit
 returning reset_count into v_count;
 if not found then return jsonb_build_object('success',false,'reason','limit_reached','remaining',0,'daily_limit',v_limit); end if;
 return jsonb_build_object('success',true,'access_type',case when v_reseller then 'reseller' else 'license' end,'daily_limit',v_limit,'used',v_count,'remaining',v_limit-v_count);
end $$;

create or replace function public.refund_reset_device_use_for_user(p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_date date:=(now() at time zone 'Asia/Dhaka')::date;
begin
 update public.reset_device_web_daily_usage set reset_count=greatest(0,reset_count-1) where user_id=p_user_id and usage_date=v_date;
end $$;

revoke all on function public.get_reset_device_access_for_user(uuid) from public, anon, authenticated;
revoke all on function public.redeem_reset_device_license_for_user(uuid,text) from public, anon, authenticated;
revoke all on function public.reserve_reset_device_use_for_user(uuid) from public, anon, authenticated;
revoke all on function public.refund_reset_device_use_for_user(uuid) from public, anon, authenticated;
grant execute on function public.get_reset_device_access_for_user(uuid) to service_role;
grant execute on function public.redeem_reset_device_license_for_user(uuid,text) to service_role;
grant execute on function public.reserve_reset_device_use_for_user(uuid) to service_role;
grant execute on function public.refund_reset_device_use_for_user(uuid) to service_role;