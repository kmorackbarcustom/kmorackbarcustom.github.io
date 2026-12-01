-- The admin page reaches this function through internal-proxy, which forwards
-- the request with service_role after checking the staff passcode.
REVOKE EXECUTE ON FUNCTION public.update_shop_config_setting(text, text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.update_shop_config_setting(text, text)
  TO service_role, postgres;
