-- Give every website account a short numeric referral code while retaining UUID referral compatibility.
CREATE OR REPLACE FUNCTION public.generate_unique_referral_code()
RETURNS text
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  candidate text;
BEGIN
  LOOP
    candidate := (floor(random() * 90000000)::bigint + 10000000)::text;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.profiles WHERE referral_code = candidate);
  END LOOP;
  RETURN candidate;
END;
$$;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS referral_code text;
CREATE UNIQUE INDEX IF NOT EXISTS profiles_referral_code_key ON public.profiles (referral_code) WHERE referral_code IS NOT NULL;

CREATE OR REPLACE FUNCTION public.set_profile_referral_code()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.referral_code IS NULL OR NEW.referral_code !~ '^[0-9]{8}$' THEN
    NEW.referral_code := public.generate_unique_referral_code();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_profile_referral_code_before_insert ON public.profiles;
CREATE TRIGGER set_profile_referral_code_before_insert
BEFORE INSERT ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.set_profile_referral_code();

UPDATE public.profiles
SET referral_code = public.generate_unique_referral_code()
WHERE referral_code IS NULL OR referral_code !~ '^[0-9]{8}$';

CREATE OR REPLACE FUNCTION public.claim_referral_reward(p_referral_code text, p_device_id text DEFAULT NULL::text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  new_user uuid := auth.uid();
  referrer uuid;
  current_balance numeric(12,2);
  existing_account uuid;
  normalized_code text := trim(p_referral_code);
BEGIN
  IF new_user IS NULL OR normalized_code IS NULL OR length(normalized_code) = 0 THEN RETURN false; END IF;

  SELECT id INTO referrer FROM public.profiles WHERE referral_code = normalized_code LIMIT 1;
  IF referrer IS NULL THEN
    BEGIN
      referrer := normalized_code::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RETURN false;
    END;
  END IF;

  IF referrer = new_user THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = new_user) THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = referrer AND is_active = true) THEN RETURN false; END IF;

  IF p_device_id IS NOT NULL AND length(trim(p_device_id)) BETWEEN 16 AND 128 THEN
    SELECT account_id INTO existing_account FROM public.website_referral_devices WHERE device_id = trim(p_device_id);
    IF FOUND AND existing_account IS DISTINCT FROM new_user THEN RETURN false; END IF;
  END IF;

  INSERT INTO public.referrals(referrer_id, referred_user_id, reward_amount)
  VALUES (referrer, new_user, 3.20)
  ON CONFLICT (referred_user_id) DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;

  IF p_device_id IS NOT NULL AND length(trim(p_device_id)) BETWEEN 16 AND 128 THEN
    INSERT INTO public.website_referral_devices(device_id, referrer_id, referred_user_id, account_id)
    VALUES (trim(p_device_id), referrer, new_user, new_user)
    ON CONFLICT (device_id) DO NOTHING;
    SELECT account_id INTO existing_account FROM public.website_referral_devices WHERE device_id = trim(p_device_id);
    IF existing_account IS DISTINCT FROM new_user THEN
      DELETE FROM public.referrals WHERE referred_user_id = new_user;
      RETURN false;
    END IF;
  END IF;

  SELECT balance INTO current_balance FROM public.profiles WHERE id = referrer FOR UPDATE;
  PERFORM set_config('app.bypass_profile_guard','on',true);
  UPDATE public.profiles SET balance = balance + 3.20, updated_at = now() WHERE id = referrer;
  INSERT INTO public.wallet_transactions(user_id, amount, type, description, balance_after)
  VALUES (referrer, 3.20, 'referral_reward', 'Website referral reward ৳3.20', current_balance + 3.20);
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_referral_reward(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_referral_reward(text, text) TO authenticated;
