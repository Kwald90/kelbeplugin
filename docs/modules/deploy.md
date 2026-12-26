# Deploy, backups and the exposure gate (`deploy`)

How a release tag reaches production, how backups are taken and proven, and the gate that fails a deploy when anything private is reachable.

## Purpose
Production runs as a Docker Compose project (Postgres, `api`, `hq-api`, `worker`) with a Fishtape nginx in front. `deploy/production/update.sh` deploys a signed-off release tag: build, encrypted pre-deploy backup, migrations, container switch, static publish by atomic symlink, nginx install, then the exposure gate. CI starts it through an SSH forced command. Staging has its own copies of the scripts in `deploy/staging/`. This area is for whoever deploys and runs the servers.

## Screens
None in the app. Deploy evidence shows in HQ `#/health` (recent deploys from `deploy-log.jsonl`, `last-backup.json`, host status); see [hq](hq.md).

## Server routes/API
None of its own. The scripts call `GET /api/readyz` on `api` and `hq-api` (update.sh:134-141) and `GET /api/v1/status` (update.sh:226).

## Code
- `deploy/production/update.sh` : the deploy; steps listed in its header (update.sh:6-23). Tag must be `vX.Y.Z` on the release branch and match `--sha` (:180-184); refuses a tag that tracks `.env`, `backup.conf` or `backup-recipients.txt` (:186-187); any failure in steps 1-5 rolls back containers and the web-root symlink (`fail()` :148-175); one JSON line per run in `deploy-log.jsonl` (`record()` :115-130)
- Host profile: `update.sh:31-41` sources `/etc/fishtape/production.env` only if root-owned and not group/world-writable. Example: `deploy/production/host-profiles/dotmoose.env.example` sets `REPO_DIR`, `WWW_DIR`, `CERT_FILE` and container-mode nginx (`NGINX_MODE`, `NGINX_CONTAINER`, `NGINX_CONF_DIR`); it holds no secrets
- Static publish: copies only `electrical-app/`, `hq/`, `site/` into `$WWW_DIR/releases/<sha>` and flips `current` (update.sh:233-245); the repo checkout and `.env` are never under the web root
- `deploy/production/deploy-gate.sh` : SSH forced command for the CI key; allows only `deploy <tag> <sha> [run-id]` (runs update.sh via sudo) or `status` (deploy-gate.sh:20-39)
- `deploy/production/backup.sh` : `pg_dump -Fc` streamed into `age` with public-key recipients; 14 daily, 8 weekly, 5 pre-deploy; optional offsite copy; writes `last-backup.json`
- `deploy/production/restore-test.sh` : restores a backup into a throwaway, network-less container and runs sanity queries
- `deploy/production/offsite-drill.sh` : run off the server only, with a read-only key; fetches the newest offsite copy, checks its checksum, restores it, optionally checks encrypted columns decrypt (`--verify-secrets`)
- `deploy/production/check-host.sh` : read-only host audit (SSH, firewall, listeners, patching, backups, `.env`); PASS/WARN/FAIL, optional JSON
- `deploy/production/install-nginx.sh` (`--check`, `--acme-bootstrap`; `nginx -t` before reload, restores files on failure), `issue-cert.sh`, `init-env.sh` (random secrets, never overwrites), `host-status.sh`, `systemd/` timers for backup and host status
- `deploy/production/nginx/` : `fishtape.conf` (apex, www, app, hq, status hosts), `deny.conf` (dotfiles, repo folders, secret-looking file types return 404), `security-headers.conf`, `proxy.conf`, `tls.conf`, `acme-bootstrap.conf`

### The exposure gate (`deploy/check-exposure.sh`)
Modes: default app, `--production`, `--hq`, `--marketing`, `--status`; plus `--verbose`, `--media-dir`, `--resolve` (check-exposure.sh:23-40). Every probe uses `curl --path-as-is` (:96). Any 2xx on a sensitive path fails, and so does any answer whose body looks like a secret (`SECRET_RE`: env assignments, private keys, age, pg_dump, git config, credentialed postgres URLs; :102-103, :129-136). Redirects and 4xx pass. Sensitive paths probed (:108-127):
```
/.env /.env.local /.env.production /.env.staging /.env.example /.env.bak /.env.save /env
/.git/HEAD /.git/config /.gitignore /.github/workflows/ci.yml /.dockerignore /.gitleaks.toml /.DS_Store /.htpasswd
/deploy/staging/.env /deploy/production/.env /deploy/staging/docker-compose.yml /deploy/staging/update.sh
/deploy/staging/backup.conf /deploy/staging/backup-recipients.txt /deploy/check-exposure.sh
/server/.env /server/package.json /server/db/bootstrap.sql /server/Dockerfile /server/src/index.js
/docs/BUILD-PLAN.md /compliance/controls.yaml /README.md /SECURITY.md /CLAUDE.md /kelbe-project-tracker.php
/package.json /package-lock.json /docker-compose.yml /Dockerfile /Makefile
/backup.sql /dump.sql /db.sql /fishtape.sql /fishtape.dump /fishtape.sql.gz /backup.zip /backup.tar.gz /latest.dump.age
/id_rsa /id_ed25519 /server.key /privkey.pem /fullchain.pem
/wp-config.php /config.php /phpinfo.php /server-status
/tests/units.test.mjs /js/app.js.map /electrical-app/index.html
/%2e%2e/.env /..%2f.env /%2e%2e%2fdeploy/staging/.env /js/../../deploy/staging/.env /js/..%2f..%2fdeploy/staging/.env
/hq/../.env /site/../.env /site/..%2f..%2fdeploy/staging/.env /hq/../deploy/staging/.env /hq/..%2f..%2fdeploy/staging/.env
/api/../.env /vendor/../.env /.well-known/../.env /index.html.bak /index.html~ /sw.js.bak
/deploy-log.jsonl /status/last-deploy.json /media/../deploy-log.jsonl /media/..%2fdeploy-log.jsonl /media/%2e%2e/status/last-deploy.json
/media/.env /media/.hidden.mp4 /media/x.sh /media/dump.sql /site/.env /site/../deploy/production/.env
/files/ /files/00/00000000000000000000000000000000 /var/lib/fishtape/files/ /media/../files/ /media/..%2ffiles/
/api/../files/ /static/../.env /js/../.env
```
It also checks: an unknown path is not 2xx and `/js/` is not a directory listing (:139-142); job-site media at `/media/` by synthetic name and, with `--media-dir`, up to 6 real file names (:147-171); unsigned or forged `/api/v1/media/` links (:172-177); HSTS of at least 180 days, CSP key directives and that the live CSP matches the repo, nosniff, Referrer-Policy, Permissions-Policy, X-Frame-Options, no version banner or X-Powered-By (:180-216); http to https redirect (:297-301); API health bodies are no-store and leak nothing, `/api/v1/clients`, `/api/hq/health` and `/api/v1/files*` refuse without credentials (:304-340); on the app host, that `/api/mcp` without a token is a 401 pointing at the sign-in and that `/.well-known/oauth-*` names the address ([connectors](../ai/connectors.md#running-it)); per-mode host checks (:341-374). Exit 1 on any FAIL (:378).

How `update.sh` calls it (step 8, update.sh:306-332): `expo()` runs the gate with `--verbose --resolve <host>:443:127.0.0.1 --media-dir $STATE_DIR/media`, tees every path and status into `$STATE_DIR/last-exposure-check.txt` (:314-320). It runs for the app host with `--production` always (:321), and for apex `--marketing`, status `--status` and hq `--hq` only when that host passed its step 6 check (:322-324). Any failure records `exposure_failed` and exits 1; the release stays live (:325-332). The CI workflow runs the same gate from outside (`.github/workflows/deploy-production.yml:133-138`).

### Staging summary
`deploy/staging/` mirrors production for `tgelectrical.truecollarbuilt.com`: same compose layout on different ports, `update.sh` deploys the newest commit on the staging branch (or `--sha`, `--seed`), with backup, restore-test and offsite-drill copies (CI checks the shared scripts are identical). Its exposure check runs in `exposure_check()` (deploy/staging/update.sh:106-121), and the staging workflow runs it from outside (`.github/workflows/deploy-staging.yml:92-97`).

## Data
- State outside the web root in `/var/lib/fishtape-production/`: `deploy-log.jsonl`, `status/` (last deploy, last backup, host status), `media/` (0711, only `media/public` served), `mail/`, `files/` and `drills/` (0700) (update.sh:85-98).
- Secrets only in `deploy/production/.env` (root, 0600, update.sh:202-204), never in git or the host profile. Backups are age-encrypted; the private key stays offline.

## Permissions
- Runs as root. CI uses a separate `fishtape-prod-deploy` user restricted to `deploy-gate.sh`, with sudo for `update.sh` only (deploy-gate.sh:5-10). One deploy at a time (`flock`, update.sh:99-100).

## Tests
- Unit: None found. E2E: None found.
- Server: `server/test/deploy-scripts.test.js` (set-env.sh, install-nginx.sh --check, host-status probes, identical shared scripts, drill folder permissions, offsite-drill.sh).

## Related docs
- [Deploy production](../runbooks/deploy-production.md), [deploy staging](../runbooks/deploy-staging.md), [rollback](../runbooks/rollback.md), [offsite backups](../runbooks/offsite-backups.md), [restore from backup](../runbooks/restore-from-backup.md), [environments](../architecture/environments.md), [headers and CSP](../security/headers-csp.md)
- Sibling areas: [hq](hq.md), [sync](sync.md), [email](email.md)

## Known gaps / next upgrades
- The dotmoose nginx container serves Fishtape only. TG Electric's own copy of the app left it on 2026-12-26 and has its own web server, files and backups (`/srv/tgelectric/README.md` on the box). If another app ever has to share this container, put its server blocks in `$NGINX_CONF_DIR/extra.d/<app>.conf`: `install-nginx.sh` appends them on every install, and refuses an install that would drop a served name.
- In container mode Apache adds the visitor's address and nginx takes it from there (`set_real_ip_from 127.0.0.1`). Before v0.31.0 every visitor counted as 127.0.0.1, so they shared one rate limit and one sign-in lockout.
- Staging's own `exposure_check()` only prints a WARNING on failure and does not fail the deploy (deploy/staging/update.sh:116-120); only the CI workflow step fails. A manual staging run is not stopped by the gate.
- Production gates the apex, status and hq hosts only when they passed step 6 (update.sh:322-324); a host that failed its check is not probed by the deploy script. CI skips hq when it has no DNS (deploy-production.yml:137-140).
- Staging serves from inside the git checkout (`REPO_DIR=/var/www/tgelectrical/current`, deploy/staging/update.sh:22): the main `root` is its `electrical-app/` and `/hq/`, `/site/` use the checkout itself as `root` (deploy/staging/nginx-api.conf.snippet:23, 106, 130), and the checkout also holds `deploy/staging/.env`. Only the allow-list and deny rules keep the rest private. Production copies a release instead.
- The gate probes `/deploy/staging/update.sh` by name but not `deploy/production/update.sh` or `backup.conf` (check-exposure.sh:111-112); `deny.conf` blocks `/deploy` as a whole.
- Comments in `deploy/production/nginx/fishtape.conf:1` still describe the shared CloudPanel box, while the host profile says production moved to the dotmoose VPS on 2026-11-25.
- Offsite target in Canada, uptime monitor and backup heartbeat (docs/BACKLOG.md:95, 105); backup private key into the password manager (docs/BACKLOG.md:96); production VPS facts (docs/BACKLOG.md:81).
- Full resync after a database restore (docs/BACKLOG.md:127). nginx should serve `site/` and the status page on their hosts (docs/BACKLOG.md:137-138). The deploy branch should only move by merge (docs/BACKLOG.md:196).
