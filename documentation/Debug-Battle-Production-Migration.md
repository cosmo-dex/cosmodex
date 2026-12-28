# Debug Battle Production Migration Guide

Step-by-step runbook for deploying the **1v1 File Debugging Battle** (`battle-arena` + `sandbox-runner` + Next.js BFF/UI + Prisma migrations & 8 debug problems / 20 language variants) from local Docker into production.

---

## 1. Architecture & Hosting Constraints

Before provisioning infrastructure, account for how the services communicate:

```text
Browser ──HTTPS / WSS──▶ Next.js Web App (cosmodex.in)
   │                        │
   │                        ├── HTTP BFF (/api/battle/*) ──▶ battle-arena (:3001)
   │                        └── Auth / User / Problems ────▶ Neon PostgreSQL
   │
   └────── WSS (/ws?token=JWT) ────────────────────────────▶ battle-arena (:3001)
                                                               ├── Neon PostgreSQL
                                                               ├── Redis (queue, run cache, XP caps)
                                                               └── Unix Socket (/var/run/cdx/runner.sock)
                                                                     └── sandbox-runner (network_mode: none)
```

> **Critical constraint:** `battle-arena` and `sandbox-runner` communicate over a local Unix socket (`/var/run/cdx/runner.sock`) and `sandbox-runner` enforces `network_mode: none`, `read_only: true`, `cap_drop: [ALL]`, `pids_limit: 128`, `mem_limit: 1024m`, and an `exec` `tmpfs` at `/tmp/runs`.
> Both containers **must run on the same Linux Docker host (or Kubernetes pod with a shared volume)**. Next.js can remain hosted separately (e.g., Vercel or another host).

---

## 2. Pre-Deployment Checklist

1. **Provision a Linux container host** (VPS / EC2 / VM with Docker Engine + Compose v2) for `battle-arena`, `sandbox-runner`, and `redis` (unless using managed TLS Redis).
2. **Create DNS & TLS termination** (Nginx / Caddy / Cloudflare) pointing e.g. `https://battle-arena.cosmodex.in` (`wss://battle-arena.cosmodex.in`) to `127.0.0.1:3001` with **WebSocket upgrade headers** enabled.
3. **Generate a shared production `JWT_SECRET`** (minimum 32 characters; must NOT be any placeholder from `.env.example`):
   ```bash
   openssl rand -hex 32
   ```
   Both the Next.js app (mints tokens in `GET /api/battle/token`) and `battle-arena` (verifies `/ws`) **must receive the exact same `JWT_SECRET`**. In `production` mode, both refuse placeholder or `< 32`-char secrets on startup.
4. **Confirm Next.js build-time `NEXT_PUBLIC_*` fallback behavior:**
   If `NEXT_PUBLIC_BATTLE_ARENA_URL` is omitted or still contains `localhost`, `src/app/battle/page.tsx` and `src/hooks/useEventBattleManager.ts` fall back to `https://battle-arena-golang.onrender.com`. Set the real production URLs at **Next.js build time**.

---

## 3. Step 1 — Back Up & Migrate Production PostgreSQL (Neon)

All Debug Battle schema changes are additive (`battle_problems` extension, `battle_problem_variants`, `battle_debug_cases`, nullable `battle_matches.variant_id`, and `battle_user_stats.debug_elo_rating`). Existing Code Battle (`problem_type = 'code'`), MCQ, Event, and User rows are untouched.

1. **Create a Neon branch or `pg_dump` backup** of production Postgres before applying migrations.
2. Inspect which migrations are being applied:
   - `prisma/migrations/20261217163000_add_debug_battle_support/migration.sql`
   - `prisma/migrations/20261228162000_normalize_debug_problem_variants/migration.sql`
   - `prisma/migrations/20261228174500_add_variant_description/migration.sql`
3. **Apply migrations against production (`DIRECT_URL`):**
   - If your production database is managed with Prisma Migrate history (`_prisma_migrations` table is present and up to date through prior releases):
     ```bash
     DATABASE_URL="<PROD_DIRECT_URL>" DIRECT_URL="<PROD_DIRECT_URL>" npx prisma migrate deploy
     ```
   - If `_prisma_migrations` is **not** baselined in production (returns `P3005`), verify which objects exist first and apply any unapplied SQL file directly in order:
     ```bash
     psql "<PROD_DIRECT_URL>" -v ON_ERROR_STOP=1 -f prisma/migrations/20261217163000_add_debug_battle_support/migration.sql
     psql "<PROD_DIRECT_URL>" -v ON_ERROR_STOP=1 -f prisma/migrations/20261228162000_normalize_debug_problem_variants/migration.sql
     psql "<PROD_DIRECT_URL>" -v ON_ERROR_STOP=1 -f prisma/migrations/20261228174500_add_variant_description/migration.sql
     ```
4. Regenerate Prisma Client during the app build (`pnpm run db:generate`).

---

## 4. Step 2 — Seed the 8 Debug Problems & 20 Language Variants

Run the idempotent Debug Battle seed against production Postgres with `NODE_ENV=production`:

```bash
NODE_ENV=production DATABASE_URL="<PROD_DIRECT_URL>" DIRECT_URL="<PROD_DIRECT_URL>" pnpm run seed:debug
```

- **Important:** Do **not** pass `--with-local-users`. Even if passed, `NODE_ENV=production` skips creating `cadet_alpha@local.test` / `cadet_beta@local.test`.
- Non-debug Code Battle problems (`problem_type = 'code'`) and their `battle_test_cases` rows are **not** modified.

Verify the seeded row counts in Postgres:

```sql
SELECT
  (SELECT count(*) FROM battle_problems WHERE problem_type = 'debug' AND is_active = true) AS debug_problems,
  (SELECT count(*) FROM battle_problem_variants WHERE is_active = true) AS debug_variants,
  (SELECT count(*) FROM battle_debug_cases) AS debug_cases,
  (SELECT count(*) FROM battle_test_cases tc JOIN battle_problems bp ON bp.id = tc.problem_id WHERE bp.problem_type = 'debug') AS legacy_debug_cases;
```

Expected counts: `debug_problems = 8`, `debug_variants = 20` (4 multi-language × 4 + 4 specialized single-language), `debug_cases = 64`, `legacy_debug_cases = 0`.

---

## 5. Step 3 — Deploy `sandbox-runner`, `battle-arena`, and `redis`

> **Do not deploy the root `docker-compose.yml` unchanged.** It includes local Postgres (`YourStrongLocalPassword2024`), publishes Postgres/Redis ports on `0.0.0.0`, and does not set `APP_ENV=production`.

On your container host, create a production `.env.arena` file (chmod `600`, never committed to git):

```env
APP_ENV=production
NODE_ENV=production
PORT=3001
DATABASE_URL=postgresql://<USER>:<PASSWORD>@<NEON_HOST>/<DB>?sslmode=require
REDIS_URL=redis://redis:6379
RUNNER_SOCKET_PATH=/var/run/cdx/runner.sock
RUNNER_MAX_CONCURRENT=4

# Must be >= 32 chars and IDENTICAL to Next.js JWT_SECRET
JWT_SECRET=<REPLACE_WITH_64_CHAR_HEX_FROM_OPENSSL>

# Keep direct HTTP execution disabled in production
ENABLE_DEBUG_EXECUTE_HTTP=false
DEBUG_EXECUTE_SECRET=

# Optional room tuning (seconds)
DEBUG_READY_TIMEOUT_SEC=25
DEBUG_MATCH_DURATION_SEC=600
DEBUG_DISCONNECT_GRACE_SEC=20
DEBUG_STATE_SYNC_SEC=10
```

Create a production compose file `docker-compose.prod.yml` on the Arena host (bind port `127.0.0.1:3001:3001` behind your TLS reverse proxy, and do not expose Redis externally):

```yaml
name: cosmodex-arena-prod

services:
  redis:
    image: redis:7-alpine
    container_name: cosmodex-redis
    restart: unless-stopped
    command: ["redis-server", "--appendonly", "yes"]
    volumes:
      - redisdata:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 10

  sandbox-runner:
    build:
      context: ./services/battle-arena
      dockerfile: Dockerfile.runner
    container_name: cosmodex-sandbox-runner
    restart: unless-stopped
    network_mode: none
    read_only: true
    cap_drop:
      - ALL
    cap_add:
      - SETUID
      - SETGID
      - CHOWN
    security_opt:
      - no-new-privileges:true
    pids_limit: 128
    mem_limit: 1024m
    environment:
      RUNNER_SOCKET_PATH: /var/run/cdx/runner.sock
      RUNNER_MAX_CONCURRENT: ${RUNNER_MAX_CONCURRENT:-4}
    tmpfs:
      - /tmp/runs:rw,nosuid,nodev,exec,size=128m,mode=1777
    volumes:
      - runner_sock:/var/run/cdx
    healthcheck:
      test: ["CMD-SHELL", "test -S /var/run/cdx/runner.sock"]
      interval: 3s
      timeout: 2s
      retries: 10

  battle-arena:
    build:
      context: ./services/battle-arena
      dockerfile: Dockerfile.arena
    container_name: cosmodex-battle-arena
    restart: unless-stopped
    ports:
      - "127.0.0.1:3001:3001"
    depends_on:
      redis:
        condition: service_healthy
      sandbox-runner:
        condition: service_healthy
    env_file:
      - .env.arena
    volumes:
      - runner_sock:/var/run/cdx
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:3001/health >/dev/null 2>&1"]
      interval: 5s
      timeout: 3s
      retries: 10

volumes:
  redisdata:
  runner_sock:
```

Start the stack and verify health:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.arena up -d --build
curl -sf http://127.0.0.1:3001/health
```

Expected response (`HTTP 200`):
```json
{"services":{"cache":"OK","database":"OK","runner":"OK"},"status":"OK"}
```

---

## 6. Step 4 — Configure Reverse Proxy & WebSocket Upgrades

Route `https://battle-arena.cosmodex.in` to `http://127.0.0.1:3001` with long read timeouts and `Upgrade` / `Connection` headers so WebSocket matches stay connected for the full 10-minute match + reconnect window.

Example Nginx server block:

```nginx
server {
    listen 443 ssl http2;
    server_name battle-arena.cosmodex.in;

    # ssl_certificate / ssl_certificate_key ...

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 900s;
        proxy_send_timeout 900s;
    }
}
```

> **Pre-launch security recommendation:** `services/battle-arena/internal/arena/manager.go` currently sets `CheckOrigin: func(_ *http.Request) bool { return true }` on the Gorilla WebSocket upgrader. Before public launch, consider restricting `CheckOrigin` to an `ALLOWED_ORIGINS` env var containing `https://cosmodex.in` / `https://www.cosmodex.in`.

---

## 7. Step 5 — Configure & Deploy the Next.js Application

Set these environment variables in your Next.js production environment (and ensure `NEXT_PUBLIC_*` vars are present **at build time**):

```env
NODE_ENV=production
NEXT_PUBLIC_APP_URL=https://cosmodex.in
NEXTAUTH_URL=https://cosmodex.in
NEXTAUTH_SECRET=<YOUR_EXISTING_32+_CHAR_SECRET>

DATABASE_URL=<PROD_POOLED_OR_DIRECT_URL>
DIRECT_URL=<PROD_DIRECT_URL>

# Must match .env.arena JWT_SECRET exactly
JWT_SECRET=<SAME_64_CHAR_HEX_AS_ARENA>

# Server-side BFF -> battle-arena
BATTLE_ARENA_URL=https://battle-arena.cosmodex.in

# Browser client -> battle-arena HTTP & WSS (required at Next.js build time)
NEXT_PUBLIC_BATTLE_ARENA_URL=https://battle-arena.cosmodex.in
NEXT_PUBLIC_BATTLE_ARENA_WS_URL=wss://battle-arena.cosmodex.in

# Feature flag
NEXT_PUBLIC_DEBUG_BATTLE_ENABLED=true

# Keep disabled in production Next.js env as well
ENABLE_DEBUG_EXECUTE_HTTP=false
DEBUG_EXECUTE_SECRET=
```

Build and verify the Next.js app:

```bash
pnpm install --frozen-lockfile
pnpm run test:ci
./node_modules/.bin/next build --webpack
```

> Note: Next.js 16 in this repo builds with `--webpack` (matching `next build --webpack`).

---

## 8. Step 6 — Post-Deploy Smoke Verification

Run these checks right after deployment:

1. **Arena gateway + runner + DB + Redis health:**
   ```bash
   curl -sf https://battle-arena.cosmodex.in/health
   # Expected: {"services":{"cache":"OK","database":"OK","runner":"OK"},"status":"OK"}
   ```
2. **Next.js BFF health & sanitization check:**
   ```bash
   curl -sf https://cosmodex.in/api/battle/health
   curl -sf "https://cosmodex.in/api/battle/problems/<PROBLEM_ID>?lang=python" | grep -E "worker_code|workerTemplate" && echo "LEAK!" || echo "CLEAN"
   ```
3. **Confirm `/api/debug/execute` is disabled:**
   ```bash
   curl -i -X POST https://battle-arena.cosmodex.in/api/debug/execute
   # Expected: 404 (because ENABLE_DEBUG_EXECUTE_HTTP=false)
   ```
4. **Confirm no debug test accounts exist in production:**
   ```sql
   SELECT email FROM users WHERE email LIKE '%@local.test';
   -- Expected: 0 rows
   ```
5. **Live 2-account match smoke test:** Open `/battle`, select **Debug Battle**, match two real accounts across at least Python/JavaScript/Java/C++, click **Run**, verify public cases + clean multi-line traceback, fix one file, click **Submit**, and verify **Victory**, `battle_user_stats.debug_elo_rating`, and `users.xp_total` update cleanly.

---

## 9. Updating Debug Problems or Re-Seeding Later

All Debug Battle problem definitions and language variants are stored in `prisma/debug-problems/` and loaded into PostgreSQL by `prisma/seed-debug-battles.ts`. If you update problem wording, starter code, or judge cases later:

1. Re-run `NODE_ENV=production pnpm run seed:debug`.
2. **Flush Redis run/submit verdict caches** (`debug:cache:*` only — do **not** delete `debug:*`, which would also clear `debug:xp:*` anti-farm caps, `debug:cooldown:run:*`, and `debug:draft:*` keys):
   ```bash
   docker exec cosmodex-redis sh -c 'redis-cli --scan --pattern "debug:cache:*" | xargs -r redis-cli del'
   ```
3. **Restart `battle-arena`** to clear `ProblemRepo`'s in-memory problem/variant cache:
   ```bash
   docker compose -f docker-compose.prod.yml restart battle-arena
   ```

---

## 10. Rollback Plan

1. **Instant feature hide:** Set `NEXT_PUBLIC_DEBUG_BATTLE_ENABLED="false"` and redeploy Next.js (hides the Debug Battle mode toggle while leaving Code Battle & MCQ unaffected).
2. **Zero destructive DB rollback required:** The new tables (`battle_problem_variants`, `battle_debug_cases`) and nullable columns (`battle_matches.variant_id`, `battle_problems.debug_config_json`, `battle_user_stats.debug_elo_rating`) are backward-compatible with older application builds.
