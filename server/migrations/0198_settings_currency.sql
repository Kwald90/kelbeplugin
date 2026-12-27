-- 0198_settings_currency.sql: a company's settings always say which currency it works in.
-- A settings row could be created with only what changed (the first job number, a closed month), and
-- the app showed a company with no currency saved in US dollars ("US$"). Installed iPhone builds
-- still do, so the row itself gets the default: Canadian dollars. A saved currency is never changed.

CREATE FUNCTION settings_currency_default() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF COALESCE(NEW.data->>'currency', '') = '' THEN
      NEW.data := NEW.data || '{"currency": "CAD"}'::jsonb;
    END IF;
    RETURN NEW;
  END
  $$;

CREATE TRIGGER settings_currency BEFORE INSERT OR UPDATE ON settings
  FOR EACH ROW EXECUTE FUNCTION settings_currency_default();

-- Rows from before. The owner role is under row security too, so one company at a time.
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    UPDATE settings SET updated_by = 'system:currency' WHERE tenant_id = t AND deleted_at IS NULL AND COALESCE(data->>'currency', '') = '';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;
