-- 0194 Connected apps: Claude, ChatGPT and other MCP clients signing in as a person (docs/ai/connectors.md).
-- Fishtape is the OAuth 2.1 authorization server and /api/mcp the protected resource. A person signs in
-- with their normal Fishtape login, picks what the app may do, and gets a connection they can end.
--
-- connector_clients: apps that registered themselves (RFC 7591, for clients without a client metadata
--   document). Public data about the app only; no company, no secret (public clients with PKCE).
-- connector_grants:  one row per connection: which app, which person, which company, what it may do.
-- connector_codes:   one-time authorization codes, 60 seconds.
-- connector_tokens:  access tokens (an hour) and refresh tokens (rotated on every use).
-- Codes and tokens are kept as SHA-256 only. The last three are tenant tables under RLS.
--
-- A request arrives with a token or code and no company yet: connector_tenant(hash) turns the hash of a
-- live secret into its company id and returns nothing else (the pattern of 0186 supplier_mail_tenant).

CREATE TABLE connector_clients (
  id            text PRIMARY KEY CHECK (id ~ '^ftc_[A-Za-z0-9_-]{22,64}$'),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  redirect_uris text[] NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz                -- set when a connection is made or refreshed
);
CREATE INDEX connector_clients_unused_idx ON connector_clients (created_at) WHERE last_used_at IS NULL;

CREATE TABLE connector_grants (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id      text NOT NULL CHECK (length(client_id) <= 2000),
  client_name    text NOT NULL CHECK (length(client_name) BETWEEN 1 AND 100),
  redirect_host  text NOT NULL CHECK (length(redirect_host) <= 255),
  scopes         text[] NOT NULL CHECK (scopes <@ ARRAY['fishtape.read', 'fishtape.write'] AND 'fishtape.read' = ANY (scopes)),
  resource       text NOT NULL CHECK (length(resource) <= 500),
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz,
  expires_at     timestamptz NOT NULL,       -- moves forward with every refresh
  revoked_at     timestamptz,
  revoked_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  revoked_reason text CHECK (revoked_reason IN ('disconnected', 'app', 'code_replay', 'token_reuse', 'member_removed')),
  UNIQUE (tenant_id, id)
);
CREATE INDEX connector_grants_list_idx ON connector_grants (tenant_id, user_id, created_at DESC);

CREATE TABLE connector_codes (
  code_hash      bytea PRIMARY KEY CHECK (octet_length(code_hash) = 32),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id      text NOT NULL CHECK (length(client_id) <= 2000),
  client_name    text NOT NULL CHECK (length(client_name) BETWEEN 1 AND 100),
  redirect_uri   text NOT NULL CHECK (length(redirect_uri) <= 2000),
  code_challenge text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  scopes         text[] NOT NULL,
  resource       text NOT NULL CHECK (length(resource) <= 500),
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz,
  grant_id       uuid,                       -- the connection it became, so a replayed code can end it
  FOREIGN KEY (tenant_id, grant_id) REFERENCES connector_grants (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX connector_codes_expires_idx ON connector_codes (expires_at);

CREATE TABLE connector_tokens (
  token_hash  bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  grant_id    uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('access', 'refresh')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,                   -- a refresh token already exchanged for a new one
  replaced_by bytea,                         -- the refresh token it was exchanged for
  FOREIGN KEY (tenant_id, grant_id) REFERENCES connector_grants (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX connector_tokens_grant_idx ON connector_tokens (tenant_id, grant_id);
CREATE INDEX connector_tokens_expires_idx ON connector_tokens (expires_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['connector_grants', 'connector_codes', 'connector_tokens'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    -- Forced for the connections. Not for codes and tokens: the functions below run as the table owner
    -- and must see every row; fishtape_app is not the owner, so the policy binds it either way.
    IF t = 'connector_grants' THEN EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t); END IF;
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id() AND app_portal_client_id() IS NULL) WITH CHECK (tenant_id = app_tenant_id() AND app_portal_client_id() IS NULL)', t || '_tenant', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO fishtape_app', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON connector_clients TO fishtape_app;
-- HQ sees which apps are connected, never codes or tokens (not even their hashes).
GRANT SELECT ON connector_clients, connector_grants TO fishtape_hq;

-- The only way from a code or token to a company: the company id for a stored hash, or NULL.
CREATE FUNCTION connector_tenant(p_hash bytea) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT x.tenant_id
      FROM (SELECT k.tenant_id FROM connector_tokens k WHERE k.token_hash = p_hash
            UNION ALL
            SELECT c.tenant_id FROM connector_codes c WHERE c.code_hash = p_hash) x
      JOIN tenants t ON t.id = x.tenant_id AND t.status = 'active'
     LIMIT 1
  $$;
REVOKE ALL ON FUNCTION connector_tenant(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION connector_tenant(bytea) TO fishtape_app;

-- Daily clean-up (services/queue.js purge_expired). A used refresh token stays until it would have
-- expired, so using it again is still noticed. Registered apps nobody connected go after a day, idle
-- ones after longer than a connection can stay idle.
CREATE FUNCTION connector_cleanup() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE n integer; total integer := 0;
  BEGIN
    DELETE FROM connector_codes WHERE expires_at < now() - interval '1 day';
    GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM connector_tokens WHERE expires_at < now() - interval '1 day';
    GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM connector_clients
     WHERE (last_used_at IS NULL AND created_at < now() - interval '1 day') OR last_used_at < now() - interval '120 days';
    GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    RETURN total;
  END $$;
REVOKE ALL ON FUNCTION connector_cleanup() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION connector_cleanup() TO fishtape_app;
