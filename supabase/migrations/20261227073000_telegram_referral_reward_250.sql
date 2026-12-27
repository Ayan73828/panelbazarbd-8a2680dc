CREATE OR REPLACE FUNCTION public.bot_award_telegram_referral(
  p_referrer_telegram_user_id bigint,
  p_referred_telegram_user_id bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_referrer_user_id uuid;
  v_referred_user_id uuid;
  v_new_balance numeric(12,2);
BEGIN
  IF p_referrer_telegram_user_id IS NULL
     OR p_referred_telegram_user_id IS NULL
     OR p_referrer_telegram_user_id = p_referred_telegram_user_id THEN
    RETURN false;
  END IF;

  SELECT user_id INTO v_referrer_user_id
  FROM public.telegram_accounts
  WHERE telegram_user_id = p_referrer_telegram_user_id;

  SELECT user_id INTO v_referred_user_id
  FROM public.telegram_accounts
  WHERE telegram_user_id = p_referred_telegram_user_id;

  IF v_referrer_user_id IS NULL OR v_referred_user_id IS NULL
     OR v_referrer_user_id = v_referred_user_id THEN
    RETURN false;
  END IF;

  INSERT INTO public.telegram_referrals (
    referrer_telegram_user_id, referred_telegram_user_id,
    referrer_user_id, referred_user_id, reward_amount
  ) VALUES (
    p_referrer_telegram_user_id, p_referred_telegram_user_id,
    v_referrer_user_id, v_referred_user_id, 2.50
  )
  ON CONFLICT (referred_telegram_user_id) DO NOTHING;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  PERFORM set_config('app.bypass_profile_guard', 'on', true);
  UPDATE public.profiles
  SET balance = balance + 2.50, updated_at = now()
  WHERE id = v_referrer_user_id
  RETURNING balance INTO v_new_balance;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Telegram referrer profile missing';
  END IF;

  INSERT INTO public.wallet_transactions (user_id, amount, type, description, balance_after)
  VALUES (v_referrer_user_id, 2.50, 'referral', 'Telegram referral reward ৳2.50', v_new_balance);

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.bot_award_telegram_referral(bigint,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bot_award_telegram_referral(bigint,bigint) TO service_role;
