# Sign-in, MFA, sessions and roles (`auth`)

How people sign in, prove a second factor, hold a session and get a role in a company.

## Purpose
Every API call is checked by one guard that reads a session cookie, a bearer token, a shared-device token or an API key. Users sign in with email and password (or Google/Microsoft when configured), then TOTP if they have it or must have it. A user can belong to several companies through memberships; each membership has one role, and the role gives a fixed set of permission keys. The PWA uses the same role map only to show and hide screens; the server is the authority (`server/src/auth/permissions.js:1-3`). The design is in ADR-003.

## Screens
The pre-sign-in screens render full-screen through `renderGate()` in `electrical-app/js/modules/account.js:86` (no rail).
- `sign-in` : email and password, provider buttons, demo start
- `forgot`, `reset` : request and use a password reset link
- `welcome` : invited-user welcome link
- `mfa` : TOTP enrolment (`o.mfa === 'enrol'`) or verify with a code or recovery code
- `crew` : shared-iPad crew list and PIN sign-in
- `no-company` : signed in but no active membership
- `#/account` : hidden module (`id: 'account'`, `account.js:596`) opened from the rail avatar: company switcher, two-step settings, preferences, sync status
- `#/security` : access review and activity log (`electrical-app/js/modules/security.js`)

## Server routes/API
- `GET /api/v1/auth/providers` : which OIDC providers are on (auth.js:75)
- `POST /api/v1/auth/signup`, `POST /api/v1/auth/login` : create account; password sign-in with lockout (auth.js:82, 107)
- `POST /api/v1/auth/logout`, `POST /api/v1/auth/switch-tenant`, `POST /api/v1/tenants` (auth.js:147, 157, 170)
- `POST /api/v1/auth/mfa/totp/enrol`, `/totp/confirm`, `/mfa/verify`, `/mfa/recovery-codes` (auth.js:187, 194, 211, 239)
- `POST /api/v1/auth/password/change`, `/password/forgot`, `/password/reset` (auth.js:249, 269, 285)
- `GET /api/v1/auth/oidc/:provider/start`, `/callback` (auth.js:316, 335)
- `GET /api/v1/me`, `PATCH /api/v1/me/prefs` : who am I, synced preferences (me.js:77, 86)
- Members, devices and API keys (admin routes): `/api/v1/members*` (admin.js:57-155, includes `PUT /members/:id/pin`), `/api/v1/devices*` and `POST /api/v1/devices/crew/sign-in` (admin.js:173-212), `/api/v1/api-keys*` (admin.js:263-289)
- `GET /api/v1/auth/oidc/:provider/start?connect=1` : returns to `/api/oauth/resume` (the page that connects an outside app) instead of the app
- Auth routes are rate-limited with `authLimit()` (`server/src/routes/util.js:24`, `RATE_LIMIT_AUTH`, default 10 per minute).

## Code
- `server/src/auth/guard.js` : one onRequest hook; auth modes `public`, `session`, `user`, `tenant`, `manager`, `admin`, `device`, `hq` (guard.js:3-12); CSRF check `csrfGuard()` at guard.js:28 (writes need `X-Fishtape: 1` and an allowed Origin)
- `server/src/auth/sessions.js` : opaque `fts_` tokens, only the sha-256 stored; `createSession()` at sessions.js:23, `lookupSession()` at sessions.js:56, `mfaState()` at sessions.js:84
- `server/src/auth/mfa.js` : TOTP and 10 recovery codes; `verifyTotp()` at mfa.js:49, `useRecoveryCode()` at mfa.js:66
- `server/src/auth/passwords.js` (argon2id), `oidc.js` (code + PKCE), `devices.js` (shared iPad), `apikeys.js` (`ft_live_`/`ft_test_`, sha-256 stored, `lookupApiKey()` at apikeys.js:31)
- `server/src/auth/access.js` : per-collection read/write rules for REST and sync (`canRead()` :46, `canWrite()` :56, `rowFilter()` :69)
- `startSession()` at `server/src/routes/v1/auth.js:27` : cookie for web, token in the body for `mode: 'bearer'`
- `electrical-app/js/auth.js` : role map copy; `auth.setAccount()` at auth.js:42 takes `/api/v1/me`; `auth.can()` at auth.js:89
- `electrical-app/js/session.js` : API client; `authInit()` at session.js:68 sends the cookie on the web or Keychain bearer and device tokens in the iOS app; `session.load()` at session.js:167

## Data
- Platform tables from `server/migrations/0001_platform.sql`: `users` (password hash, `failed_logins`, `locked_until`, `platform_role`), `sessions` (token hash, kind `web`/`bearer`/`crew`, `mfa_verified_at`, `mfa_failed`, idle and absolute expiry), `memberships` (user, tenant, role, status, employee link), `mfa_factors`, recovery codes, `devices`, `api_keys`.
- The web session token lives only in the httpOnly `ft_session` cookie (`sessions.js:5`, `cookieOptions()` SameSite=Lax, Secure on https). localStorage keeps only the user and tenant ids, demo flag and shared-device marker (`session.js` header).
- Session lifetimes (`server/src/config.js:93-98`): web 30 days absolute, 7 days idle; crew 12 hours, 2 hours idle.
- Lockout (`server/src/config.js:99-106`): 5 failed passwords locks for 15 minutes; 5 wrong MFA codes revokes the session; crew PIN limits per user and per device.

## Permissions
- Roles (`server/src/auth/permissions.js:14-21`): owner and admin get all perms; office gets all except `security` and `settings`; foreman, electrician and apprentice get field subsets.
- Managers are owner, admin, office, foreman. Owner and admin must enrol TOTP (`MFA_ROLES`), as must HQ staff (`sessions.js:87`).
- Crew PIN sessions are capped at foreman (`capCrewRole()`), because a PIN is not MFA.
- `test/unit.test.js` fails if the PWA and server role maps drift apart (`permissions.js:2`).
- The account module is always on (`ALWAYS_ON` in `electrical-app/js/lib/modules.js:81`); no plan tier.

- Connected apps (`fto_at_…` tokens, only on `/api/mcp`) are principal kind `connector`: the person's role as it is now, narrowed to the access they picked. A password change, removal or deactivation ends them ([connectors](connectors.md)).

## Tests
- Unit: `electrical-app/tests/account.test.mjs`, `session-native.test.mjs`.
- E2E: `electrical-app/tests/e2e/accounts.e2e.mjs`.
- Server: `server/test/auth.test.js`, `me.test.js`, `isolation.test.js`, `api-mode.test.js`, `unit.test.js` (role map drift).

## Related docs
- [ADR-003: auth and sessions](../architecture/adr-003-auth-sessions.md), [threat model](../security/threat-model.md), [headers and CSP](../security/headers-csp.md)
- Sibling areas: [account](account.md), [security](security.md), [hq](hq.md) (HQ staff sign-in), [sync](sync.md), [mobile](mobile.md) (Keychain tokens)

## Known gaps / next upgrades
- Google/Microsoft sign-in is hidden in the iOS app; needs native OIDC with PKCE and a bearer-session endpoint (docs/BACKLOG.md:140).
- The welcome link is web-only; `session.js` does not ask for a bearer token on it in the iOS app (docs/BACKLOG.md:139).
- Platform review hardening: `__Host-` session cookie, decrypt-only previous master key for rotation (docs/BACKLOG.md:127).
- No TODO/FIXME/VERIFY comments found in the auth code.
