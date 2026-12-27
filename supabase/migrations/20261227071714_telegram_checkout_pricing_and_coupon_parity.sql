CREATE OR REPLACE FUNCTION public.purchase_manual_keys_first_for_user(
  p_package_id uuid,
  p_user_id uuid,
  p_idempotency_key text,
  p_quantity integer,
  p_coupon_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     AND current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', p_user_id::text, true);
  RETURN public.purchase_manual_keys_first(
    p_package_id, p_idempotency_key, p_quantity, p_coupon_code
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.purchase_manual_keys_first_for_user(
  p_package_id uuid,
  p_user_id uuid,
  p_idempotency_key text,
  p_quantity integer DEFAULT 1
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  RETURN public.purchase_manual_keys_first_for_user(
    p_package_id, p_user_id, p_idempotency_key, p_quantity, NULL
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_provider_order_for_user(
  p_package_id uuid,
  p_user_id uuid,
  p_idempotency_key text,
  p_coupon_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  pkg public.product_packages%rowtype;
  prod public.products%rowtype;
  prof public.profiles%rowtype;
  c public.discount_coupons%rowtype;
  oid uuid;
  reserved_amount numeric(12,2);
  available_balance numeric(12,2);
  order_total numeric(12,2);
  discount_percent text;
  discount_enabled text;
  discount_until text;
  coupon_disc numeric(12,2) := 0;
BEGIN
  IF current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  IF p_user_id IS NULL OR p_idempotency_key IS NULL
     OR length(p_idempotency_key) < 12 OR length(p_idempotency_key) > 128 THEN
    RAISE EXCEPTION 'Invalid request';
  END IF;

  SELECT * INTO prof FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND OR NOT prof.is_active THEN RAISE EXCEPTION 'Account unavailable'; END IF;

  SELECT id INTO oid FROM public.orders
  WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key LIMIT 1;
  IF oid IS NOT NULL THEN RETURN jsonb_build_object('order_id', oid, 'duplicate', true); END IF;

  SELECT * INTO pkg FROM public.product_packages
  WHERE id = p_package_id AND is_active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Package unavailable'; END IF;

  SELECT * INTO prod FROM public.products
  WHERE id = pkg.product_id AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product unavailable'; END IF;

  IF COALESCE(prof.is_pro_reseller, false) THEN
    IF pkg.pro_reseller_price IS NULL OR pkg.pro_reseller_price <= 0 THEN
      RAISE EXCEPTION 'PRO_PRICE_UNAVAILABLE';
    END IF;
    pkg.price := pkg.pro_reseller_price;
  END IF;

  IF pkg.price IS NULL OR pkg.price <= 0
     OR pkg.provider_product_id IS NULL OR btrim(pkg.provider_product_id) = ''
     OR pkg.provider_duration IS NULL OR btrim(pkg.provider_duration) = ''
     OR NOT pkg.provider_auto_api THEN
    RAISE EXCEPTION 'Provider mapping or price missing';
  END IF;
  IF pkg.provider_stock IS NOT NULL AND pkg.provider_stock < 1 THEN
    RAISE EXCEPTION 'INSUFFICIENT_PROVIDER_STOCK';
  END IF;

  order_total := pkg.price;

  IF COALESCE(prof.is_reseller, false) AND NOT COALESCE(prof.is_pro_reseller, false) THEN
    order_total := ROUND(
      order_total * (100 - LEAST(GREATEST(COALESCE(prof.reseller_discount_percent, 10), 0), 50)) / 100,
      2
    );
  END IF;

  SELECT
    max(value) FILTER (WHERE key = 'global_discount_percent'),
    max(value) FILTER (WHERE key = 'global_discount_enabled'),
    max(value) FILTER (WHERE key = 'global_discount_until')
  INTO discount_percent, discount_enabled, discount_until
  FROM public.site_settings
  WHERE key IN ('global_discount_percent', 'global_discount_enabled', 'global_discount_until');

  IF discount_enabled = 'true'
     AND discount_percent IS NOT NULL
     AND discount_percent::numeric BETWEEN 1 AND 90
     AND discount_until IS NOT NULL
     AND discount_until::timestamptz > now() THEN
    order_total := ROUND(order_total * (100 - discount_percent::numeric) / 100, 2);
  END IF;

  IF NULLIF(trim(p_coupon_code), '') IS NOT NULL THEN
    SELECT * INTO c FROM public.discount_coupons
    WHERE code = upper(trim(p_coupon_code)) FOR UPDATE;
    IF c.id IS NULL OR NOT c.is_active THEN RAISE EXCEPTION 'COUPON_INVALID'; END IF;
    IF c.product_ids IS NOT NULL AND NOT (prod.id = ANY(c.product_ids)) THEN
      RAISE EXCEPTION 'COUPON_PRODUCT_NOT_ELIGIBLE';
    END IF;
    IF c.expires_at IS NOT NULL AND c.expires_at <= now() THEN RAISE EXCEPTION 'COUPON_EXPIRED'; END IF;
    IF c.max_uses IS NOT NULL AND c.used_count >= c.max_uses THEN RAISE EXCEPTION 'COUPON_LIMIT_REACHED'; END IF;
    IF order_total < c.min_order THEN RAISE EXCEPTION 'COUPON_MIN_ORDER:%', c.min_order; END IF;
    coupon_disc := CASE
      WHEN c.discount_type = 'percent' THEN round(order_total * c.discount_value / 100, 2)
      ELSE least(order_total, c.discount_value)
    END;
    order_total := greatest(0, order_total - coupon_disc);
  END IF;

  SELECT COALESCE(SUM(total), 0) INTO reserved_amount
  FROM public.orders
  WHERE user_id = p_user_id AND payment_status = 'reserved'
    AND status IN ('pending', 'processing');
  available_balance := prof.balance - reserved_amount;
  IF available_balance < order_total THEN RAISE EXCEPTION 'INSUFFICIENT_BALANCE'; END IF;

  INSERT INTO public.orders(
    user_id, product_id, product_name, quantity, unit_price, total, status, payment_status,
    package_id, package_name, provider_name, provider_status, idempotency_key, note,
    coupon_code, coupon_discount
  )
  VALUES (
    p_user_id, prod.id, prod.name || ' — ' || pkg.name, 1, pkg.price, order_total,
    'pending', 'reserved', pkg.id, pkg.name, 'bantibhaiya', 'queued', p_idempotency_key,
    'Automatic Telegram reseller API order; wallet debit only after confirmed delivery',
    CASE WHEN c.id IS NULL THEN NULL ELSE c.code END, coupon_disc
  )
  RETURNING id INTO oid;

  RETURN jsonb_build_object(
    'order_id', oid,
    'product_id', pkg.provider_product_id,
    'duration', pkg.provider_duration,
    'price', pkg.price,
    'quantity', 1,
    'total', order_total,
    'auto_api', pkg.provider_auto_api,
    'payment_status', 'reserved'
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_provider_order_for_user(
  p_package_id uuid,
  p_user_id uuid,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  RETURN public.create_provider_order_for_user(
    p_package_id, p_user_id, p_idempotency_key, NULL
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.purchase_manual_keys_first_for_user(uuid, uuid, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_manual_keys_first_for_user(uuid, uuid, text, integer, text) TO service_role;
REVOKE ALL ON FUNCTION public.create_provider_order_for_user(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_provider_order_for_user(uuid, uuid, text, text) TO service_role;
