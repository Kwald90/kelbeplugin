-- 0196 How people use the app (docs/modules/activity.md): which screens they open, which buttons they
-- press, and where they get stuck, so Fishtape can help. The audit log keeps what was changed; this keeps
-- what was looked at. Never what somebody typed, a record's name or an amount: the app sends screen names and
-- cleaned labels, and the API cleans them again. The app role can only add through usage_add() and remove
-- one person's through usage_forget(); it has no way to read any of it. Kept 90 days.
CREATE TABLE usage_visits (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_at    timestamptz NOT NULL DEFAULT now(),
  device     text NOT NULL DEFAULT 'computer' CHECK (device IN ('computer', 'tablet', 'phone')),
  native     boolean NOT NULL DEFAULT false,
  -- the screens this person's role, plan and company switches let them open
  can        text[] NOT NULL DEFAULT '{}' CHECK (cardinality(can) <= 100)
);
CREATE INDEX usage_visits_person_idx ON usage_visits (tenant_id, user_id, started_at DESC);
CREATE INDEX usage_visits_last_idx ON usage_visits (last_at);

CREATE TABLE usage_events (
  visit_id  uuid NOT NULL REFERENCES usage_visits (id) ON DELETE CASCADE,
  n         integer NOT NULL CHECK (n BETWEEN 0 AND 2999),   -- counted by the app: a batch sent twice counts once
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  at        timestamptz NOT NULL,
  kind      text NOT NULL CHECK (kind IN ('open', 'away', 'back', 'press', 'error', 'crash', 'blocked', 'rage', 'nothing')),
  screen    text CHECK (screen IS NULL OR screen ~ '^[a-z][a-z0-9/:-]{0,79}$'),
  detail    text CHECK (detail IS NULL OR length(detail) <= 160),
  PRIMARY KEY (visit_id, n)
);

-- Row security on and no policy: closed to the app role. Not forced, so the functions below (they run as the
-- owner) can write. HQ reads both; every look at one person is written to that company's audit log.
ALTER TABLE usage_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_events ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON usage_visits, usage_events TO fishtape_hq;

-- One batch from the app. A visit belongs to the person and company that started it; anybody else's is left alone.
CREATE FUNCTION usage_add(p_tenant uuid, p_user uuid, p jsonb) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE v uuid := (p->>'visit')::uuid; added integer;
  BEGIN
    INSERT INTO usage_visits AS u (id, tenant_id, user_id, started_at, device, native, can)
    VALUES (v, p_tenant, p_user,
            now() - make_interval(secs => COALESCE((SELECT max((e->>'ago')::numeric) FROM jsonb_array_elements(p->'events') e), 0)::double precision / 1000),
            p->>'device', (p->>'native')::boolean, ARRAY(SELECT jsonb_array_elements_text(p->'can')))
    ON CONFLICT (id) DO UPDATE SET last_at = now(), can = EXCLUDED.can
      WHERE u.tenant_id = p_tenant AND u.user_id = p_user;
    IF NOT FOUND THEN RETURN 0; END IF;
    INSERT INTO usage_events (visit_id, n, tenant_id, at, kind, screen, detail)
    SELECT v, (e->>'n')::integer, p_tenant, now() - make_interval(secs => (e->>'ago')::double precision / 1000), e->>'k', e->>'s', e->>'d'
      FROM jsonb_array_elements(p->'events') e
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS added = ROW_COUNT;
    RETURN added;
  END $$;
REVOKE ALL ON FUNCTION usage_add(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION usage_add(uuid, uuid, jsonb) TO fishtape_app;

-- Turned off in Account: what was kept about this person goes, in every company.
CREATE FUNCTION usage_forget(p_user uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE n integer;
  BEGIN
    DELETE FROM usage_visits WHERE user_id = p_user;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
  END $$;
REVOKE ALL ON FUNCTION usage_forget(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION usage_forget(uuid) TO fishtape_app;

-- Daily clean-up (services/queue.js purge_expired): 90 days.
CREATE FUNCTION usage_cleanup() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE n integer;
  BEGIN
    DELETE FROM usage_visits WHERE last_at < now() - interval '90 days';
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
  END $$;
REVOKE ALL ON FUNCTION usage_cleanup() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION usage_cleanup() TO fishtape_app;
