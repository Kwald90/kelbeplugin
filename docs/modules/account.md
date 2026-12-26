# Account (`account`)

Sign-in, two-step sign-in, password reset, the company switcher, shared-iPad crew PIN mode, personal preferences and sync status.

## Purpose
Every person uses this module. Before sign-in it draws the full-screen gate (no rail): email and
password, Google or Microsoft, two-step sign-in, forgotten password, the sign-up welcome link,
and crew PIN sign-in on a shared iPad. Signed in, the Account page (opened from the rail's avatar)
shows the person, their companies with a switcher, sync status, preferences, password and
two-step settings, and, for managers, the shared-iPad set-up. Nothing here stores a token:
sessions live in httpOnly cookies, and one-time secrets stay in memory only.

**Registration:** `account` is not in `electrical-app/js/modules/index.js`. The shell adds it
itself (`const ALL = [...MODULES, account]`, `electrical-app/js/app.js:34`) because it is part of
the shell, not a plan module. It has no `perm` and is `hidden: true`.

## Screens
- `#/account` : the signed-in Account page (demo mode shows a demo page with sign-in instead)
- Gate views drawn by `renderGate()` (not hash routes): `sign-in`, `forgot`, `reset`, `welcome`, `mfa` (verify or enrol), `crew` (PIN pad), `no-company`
- Sign-in and security has a "Connected apps" row to `#/mcp` ([connectors](connectors.md))
- `renderGate()` also draws the sign-in on the page that connects an outside app (`ctx.connect`): no demo, no crew PIN, and Google or Microsoft come back to that page
- Sync sheet : `openSyncSheet()`, also opened from the Today screen and the More menu
- Exported to the shell: `upgradeCard()` (a locked module's upgrade prompt) and `readOnlyBanner()` (viewing a locked module's records after a downgrade)

## Server routes/API
- `POST /api/v1/auth/login`, `POST /api/v1/auth/logout` (`server/src/routes/v1/auth.js:107`, `:147`)
- `GET /api/v1/auth/providers`, `GET /api/v1/auth/oidc/:provider/start` and `/callback` (`auth.js:75`, `:316`, `:335`)
- `POST /api/v1/auth/mfa/totp/enrol`, `/mfa/totp/confirm`, `/mfa/verify`, `/mfa/recovery-codes` (`auth.js:187`, `:194`, `:211`, `:239`)
- `POST /api/v1/auth/password/change`, `/password/forgot`, `/password/reset` (`auth.js:249`, `:269`, `:285`)
- `POST /api/v1/auth/switch-tenant` (`auth.js:157`, called from `electrical-app/js/app.js:722`)
- `POST /api/v1/public/signup/welcome` : the sign-up welcome link (`server/src/routes/public-signup.js:68`)
- *Help from Fishtape* (On / Off) saves the `usage` pref; off deletes what was kept ([activity](activity.md))
- `GET /api/v1/me`, `PATCH /api/v1/me/prefs` (`server/src/routes/v1/me.js:77`, `:86`)
- Shared iPad: `GET /api/v1/devices/crew`, `POST /api/v1/devices/crew/sign-in`, `POST` and `DELETE /api/v1/devices`, `PUT /api/v1/members/:id/pin`, `GET /api/v1/members` (`server/src/routes/v1/admin.js:201`, `:212`, `:173`, `:194`, `:136`, `:57`)

## Code
- `electrical-app/js/modules/account.js` : gate views, Account page, sync sheet, upgrade card
- `electrical-app/js/session.js` : login, logout, `/me`, prefs, providers
- `server/src/auth/*` : `sessions.js`, `mfa.js`, `passwords.js`, `oidc.js`, `devices.js`, `guard.js`
- Key functions:
  - `renderGate()` at `electrical-app/js/modules/account.js:86` picks the gate view
  - `signInView()` at `electrical-app/js/modules/account.js:104` password and OIDC sign-in
  - `verifyView()` at `electrical-app/js/modules/account.js:236` TOTP or recovery code
  - `enrolFlow()` at `electrical-app/js/modules/account.js:276` QR code, confirm, recovery codes
  - `crewView()` at `electrical-app/js/modules/account.js:342` and `pinPad()` at `:367` crew PIN sign-in
  - `upgradeCard()` at `electrical-app/js/modules/account.js:477` locked-module prompt
  - `sharedDeviceSection()` at `electrical-app/js/modules/account.js:540` register a shared iPad and set PINs
  - `requireMfa()` at `server/src/auth/guard.js:84` refuses with `mfa_required` or `mfa_enrolment_required` (state from `mfaState()`, `server/src/auth/sessions.js:84`)

## Data
- No synced collection. Personal prefs (units, theme and others) save through `savePref()` to `PATCH /api/v1/me/prefs`.
- Server tables (`server/migrations/0001_platform.sql`): `users`, `memberships`, `sessions`,
  `devices`, `mfa_factors`, `recovery_codes`, `oauth_identities`, `password_resets`; prefs in `0010_user_prefs.sql`.

## Permissions
- No `perm`; every signed-in person can open it. In `ALWAYS_ON` (`electrical-app/js/lib/modules.js:81`); not in `plans.js`.
- The shared-iPad section shows for managers who are not in a crew session.
- Server: two-step sign-in is required for owners and admins (shown on the page; enforced through `mfaState()`). Switching company, changing a password and creating a company need a session that has passed MFA (`guard.js:6`). Registering or revoking a shared device needs a manager; setting a PIN is for managers (anyone) or the member (themselves); the crew list and PIN sign-in need a registered device token (`auth: 'device'`).

## Tests
- Unit: `electrical-app/tests/account.test.mjs` (password sheet for Google or Microsoft-only accounts).
- E2E: `electrical-app/tests/e2e/accounts.e2e.mjs`.
- Server: `server/test/auth.test.js`, `server/test/signup.test.js`.

## Related docs
- [ADR 003: auth sessions](../architecture/adr-003-auth-sessions.md), [security](../security/README.md), [mobile app](../mobile/README.md)
- Sibling modules: [settings](settings.md), [billing](billing.md), [onboarding](onboarding.md)

## Known gaps / next upgrades
- The sign-up welcome link is web-only; `session.js` does not ask for a bearer token on it in the iOS app (docs/BACKLOG.md:139).
- Google and Microsoft sign-in are hidden in the iOS app; needs native OIDC with PKCE and a bearer-session endpoint (docs/BACKLOG.md:140).
- SSO is listed as a platform gap (docs/BACKLOG.md:70).
