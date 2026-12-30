# Debug Battle Production Deployment Guide

Complete runbook for integrating and deploying the **1v1 File Debugging Battle** (`battle-arena`, `sandbox-runner`, `redis`, PostgreSQL schema/seed, and Next.js web app) into production alongside existing Code and MCQ battles.

---

## 1. Architecture & Hosting Constraints

```text
Browser ──HTTPS / WSS──▶ Next.js Web App (cosmodex.in)
   │                        │
   │                        ├── HTTP BFF (/api/battle/*) ──▶ Unified battle-arena (:3001)
   │                        └── Auth / User / Problems ────▶ Neon PostgreSQL
   │
   └────── WSS (/ws?token=JWT) ────────────────────────────▶ Unified battle-arena (:3001)
                                                               ├── Code + MCQ + Debug Rooms
                                                               ├── Neon PostgreSQL (pgxpool)
                                                               ├── Redis (queue, cache, drafts, XP caps)
                                                               └── /var/run/cdx/runner.sock (Unix Socket)
                                                                     └── sandbox-runner (network_mode: none)
```

> **Critical hosting constraint:** `sandbox-runner` executes untrusted code with `network_mode: none`, `read_only: true`, `cap_drop: [ALL]` (`SETUID`/`SETGID`/`CHOWN` only), `no-new-privileges:true`, dedicated unprivileged per-slot UIDs (`sandbox0`–`sandbox7`, `65001`–`65008`), per-job CPU/wall/memory enforcement (`prlimit`, runtime heap limits, `/proc` UID RSS watchdog), and an `exec` `tmpfs` at `/tmp/runs` (`mode=0711`).
> Standard serverless platforms (such as standalone Google Cloud Run) cannot run `sandbox-runner` natively with `network_mode: none` + `SETUID` capabilities. Run `sandbox-runner` on a **Linux container VM / VPS** (e.g., GCE, EC2, DigitalOcean).

---

## 2. Backend Team Integration (Maintainers With Access to `battle-arena-golang`)

This repository (`cosmodex`) contains the Next.js frontend/BFF, PostgreSQL migrations/seeds, `sandbox-runner`, and the self-contained Go packages for Debug Battle (`services/battle-arena`). The existing production **Code Battle** and **MCQ Battle** Go server (`battle-arena-golang`) runs separately.

For a unified single-WebSocket architecture (no split URLs in Next.js and no cross-mode double-queueing), the team maintaining `battle-arena-golang` should complete the integration below:

### A. Packages to Integrate From `services/battle-arena`
Copy the Debug Battle modules into the unified Go Arena repository:
- **Sandbox Runner Service:** `services/battle-arena/cmd/runner/` (`main.go`, `main_test.go`) and `services/battle-arena/Dockerfile.runner`
- **Debug Execution & Security:**
  - `services/battle-arena/internal/guard/static_check.go`
  - `services/battle-arena/internal/judge/judge.go`
  - `services/battle-arena/internal/runnerparse/verdict.go`
  - `services/battle-arena/internal/exec/debug_service.go`
- **Types, DB Queries, ELO & Room Engine:**
  - `services/battle-arena/internal/elo/rating.go` (Debug ELO & XP anti-farm logic)
  - `services/battle-arena/internal/types/debug.go` & `ws.go` (Debug payloads/events)
  - `services/battle-arena/internal/db/problems.go` (`GetDebugVariant`, `PickDebugProblem`)
  - `services/battle-arena/internal/db/matches.go` (`CreateMatch`, `RecordSubmission`, `SettleMatch`, `GetUserDebugProfile`, `IsUserRegisteredForEvent`)
  - `services/battle-arena/internal/arena/room.go` (`DebugRoom`)

### B. Required Wiring in the Existing Go Arena (`cmd/arena` & Hub)
1. **Shared Matchmaker & `userRooms` lock:** Route `join_queue` payloads where `mode == "debug"` (supporting `language`: `python | javascript | java | cpp | any` and optional `eventId`) to `DebugRoom` while enforcing one shared `userRooms` map so a user cannot simultaneously queue or play across Code/MCQ/Debug.
2. **WebSocket event routing:** Forward Debug room events (`join_room`, `match_ready`, `leave_match`, `auto_save_draft`, `run_code`, `submit_code`) to `DebugRoom` when the active room is a `DebugRoom`.
3. **HTTP routes:**
   - Update `GET /api/problems/{id}` to accept optional `?lang=python|javascript|java|cpp` via `ProblemRepo.GetDebugVariant`.
   - Include `debugService.CheckRunnerHealth(ctx)` in `GET /health`.
   - Keep `/api/debug/execute` disabled in production (`ENABLE_DEBUG_EXECUTE_HTTP=false` and empty `DEBUG_EXECUTE_SECRET`).

### C. Production Infrastructure Choice for the Unified Backend
Choose **one** of these two topologies:
- **Option 1 (Recommended — Lowest Latency): Unified Linux VM (`GCE / VPS`)**
  Move the unified `battle-arena` binary + `sandbox-runner` + `redis` onto a single Linux Docker host behind Nginx/Cloudflare (`wss://` + `https://`), connected locally via `/var/run/cdx/runner.sock`. Update `NEXT_PUBLIC_BATTLE_ARENA_URL`, `NEXT_PUBLIC_BATTLE_ARENA_WS_URL`, and `BATTLE_ARENA_URL` to this host.
- **Option 2 (If Keeping the Go Gateway on Cloud Run): Cloud Run + Private VPC `sandbox-runner` VM**
  Keep the merged `battle-arena` gateway on Cloud Run and run `sandbox-runner` on a private GCE VM in the same VPC (`us-central1`). Replace the Unix-socket dialer in `internal/exec/debug_service.go` and listener in `cmd/runner/main.go` with an authenticated internal VPC HTTP/mTLS endpoint (`RUNNER_URL` + shared auth header), blocking outbound internet from the runner VM via VPC firewall egress rules.

### D. Pre-Launch Code & Config Checklist (Both Services)
1. **Restrict WebSocket `CheckOrigin`:** Replace permissive `CheckOrigin: func(_ *http.Request) bool { return true }` (`internal/arena/manager.go`) with an `ALLOWED_ORIGINS` allowlist (`https://cosmodex.in`, `https://www.cosmodex.in`).
2. **Explicit Postgres connection bounds:** Configure `pgxpool.ParseConfig` (`MaxConns`, `MinConns`, `MaxConnLifetime`, `HealthCheckPeriod`) in `cmd/arena/main.go` to match Neon's connection pool limits.
3. **Graceful `SIGTERM` drain:** On `SIGTERM`, stop accepting new `join_queue` matches while allowing active rooms (`DEBUG_MATCH_DURATION_SEC`, default `600s`) to finish/settle cleanly before closing sockets.
4. **Shared `JWT_SECRET`:** Generate a random `>= 32`-char secret (`openssl rand -hex 32`) shared identically between Next.js (`/api/battle/token`) and `battle-arena` (`/ws`). Both services reject placeholder or short secrets when `NODE_ENV=production` / `APP_ENV=production`.
5. **Next.js build-time configuration:** Remove or override localhost/legacy URLs — `Dockerfile` runs `pnpm run build` (align `package.json`'s `"build"` script with `prisma generate && next build --webpack`) and reads `.env.production` at build time. Ensure `NEXT_PUBLIC_BATTLE_ARENA_URL`, `NEXT_PUBLIC_BATTLE_ARENA_WS_URL`, and `NEXT_PUBLIC_DEBUG_BATTLE_ENABLED=true` are set before building (remove legacy `onrender.com` fallbacks in `src/app/battle/page.tsx` and `src/hooks/useEventBattleManager.ts` if pointing strictly to your unified host).

---

## 3. Step 1 — Migrate Production PostgreSQL (Single Pass)

All Debug Battle schema changes are additive (`battle_problems` extensions, `battle_problem_variants`, `battle_debug_cases`, nullable `battle_matches.variant_id`, and `battle_user_stats.debug_elo_rating`). Existing Code Battle, MCQ, Event, and User data remain untouched.

1. **Take a Neon branch or `pg_dump` backup** before modifying production Postgres.
2. **Apply schema migrations in one pass:**
   - If your production database uses Prisma Migrate (`_prisma_migrations` is active and current):
     ```bash
     DATABASE_URL="<PROD_DIRECT_URL>" DIRECT_URL="<PROD_DIRECT_URL>" npx prisma migrate deploy
     ```
   - If `_prisma_migrations` is **not** baselined in production (`P3005`), run the Debug Battle migrations together in a single transaction pass:
     ```bash
     cat \
       prisma/migrations/20261217163000_add_debug_battle_support/migration.sql \
       prisma/migrations/20261228162000_normalize_debug_problem_variants/migration.sql \
       prisma/migrations/20261228174500_add_variant_description/migration.sql \
       | psql "<PROD_DIRECT_URL>" --single-transaction -v ON_ERROR_STOP=1
     ```

---

## 4. Step 2 — Seed Debug Problems & Language Variants (Single Pass)

Populate the `8` Debug Battle problems, `20` language variants, and `64` judge cases from `prisma/debug-problems/` in one idempotent command:

```bash
NODE_ENV=production DATABASE_URL="<PROD_DIRECT_URL>" DIRECT_URL="<PROD_DIRECT_URL>" pnpm run seed:debug
```

- Do **not** pass `--with-local-users` in production (even if passed, `NODE_ENV=production` skips creating local test accounts).
- Existing `problem_type = 'code'` problems and `battle_test_cases` rows are left untouched.

Verify row counts in PostgreSQL:

```sql
SELECT
  (SELECT count(*) FROM battle_problems WHERE problem_type = 'debug' AND is_active = true) AS debug_problems,
  (SELECT count(*) FROM battle_problem_variants WHERE is_active = true) AS debug_variants,
  (SELECT count(*) FROM battle_debug_cases) AS debug_cases;
```

Expected output: `debug_problems = 8`, `debug_variants = 20`, `debug_cases = 64`.

---

## 5. Step 3 — Deploy `redis`, `sandbox-runner`, and `battle-arena`

> **Do not deploy the root `docker-compose.yml` to production.** It provisions a local Postgres database with development credentials and binds database ports publicly.

On the Arena Linux VM, create `.env.arena` (`chmod 600`, untracked):

```env
APP_ENV=production
NODE_ENV=production
PORT=3001
DATABASE_URL=postgresql://<USER>:<PASSWORD>@<NEON_HOST>/<DB>?sslmode=require
REDIS_URL=redis://redis:6379
RUNNER_SOCKET_PATH=/var/run/cdx/runner.sock

# Concurrent sandbox execution slots (supported range: 1..8)
RUNNER_MAX_CONCURRENT=4

# Must be >= 32 chars and IDENTICAL to Next.js JWT_SECRET
JWT_SECRET=<REPLACE_WITH_64_CHAR_HEX_FROM_OPENSSL>

# Direct HTTP execution disabled in production
ENABLE_DEBUG_EXECUTE_HTTP=false
DEBUG_EXECUTE_SECRET=

# Match timing configuration (seconds)
DEBUG_READY_TIMEOUT_SEC=25
DEBUG_MATCH_DURATION_SEC=600
DEBUG_DISCONNECT_GRACE_SEC=20
DEBUG_STATE_SYNC_SEC=10
```

Create `docker-compose.prod.yml` on the Arena host (binds `battle-arena` only to `127.0.0.1:3001` behind TLS and keeps Redis internal):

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
    pids_limit: 256
    mem_limit: 1024m
    environment:
      RUNNER_SOCKET_PATH: /var/run/cdx/runner.sock
      RUNNER_MAX_CONCURRENT: ${RUNNER_MAX_CONCURRENT:-4}
    tmpfs:
      - /tmp/runs:rw,nosuid,nodev,exec,size=128m,mode=0711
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

Start all three services in one command:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.arena up -d --build
```

### Production Capacity & Sizing Guidelines
- **Concurrency limit (`1..8`):** `sandbox-runner` provisions 8 unprivileged users (`sandbox0`–`sandbox7`, UID `65001`–`65008`), so `RUNNER_MAX_CONCURRENT` is capped at `8`.
- **Default (`RUNNER_MAX_CONCURRENT=4`, `pids_limit: 256`, `mem_limit: 1024m`, `/tmp/runs size=128m`):** Supports ~30–45 concurrent matches (~60–90 players) in Java/C++ rooms or 100–200+ concurrent matches in Python/JS before `s.slots` queuing approaches the 10s runner wait limit.
- **High concurrency (`RUNNER_MAX_CONCURRENT=8`):** Set `pids_limit: 512`, `mem_limit: 2048m`–`4096m`, `/tmp/runs size=256m` (keep `mode=0711`), and run on a host with 4+ vCPUs so concurrent `javac`/`g++` compiles finish comfortably inside the 6s compile limit.
- **Single-node gateway:** The Arena holds active WebSocket rooms and matchmaking queues in process memory; scale vertically on one host until migrating room/queue state to distributed Redis pub/sub.

---

## 6. Step 4 — Configure Reverse Proxy (WebSocket + HTTPS)

Proxy `https://battle-arena.cosmodex.in` to `http://127.0.0.1:3001` with `Upgrade`/`Connection` headers and a `900s` read/send timeout covering full 10-minute matches and reconnect windows:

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

---

## 7. Step 5 — Configure, Build & Deploy Next.js

Configure the production Next.js environment (ensure all `NEXT_PUBLIC_*` variables are present **at build time**, matching `.env.production`):

```env
NODE_ENV=production
NEXT_PUBLIC_APP_URL=https://cosmodex.in
NEXTAUTH_URL=https://cosmodex.in
NEXTAUTH_SECRET=<YOUR_EXISTING_32+_CHAR_SECRET>

DATABASE_URL=<PROD_POOLED_OR_DIRECT_URL>
DIRECT_URL=<PROD_DIRECT_URL>

# Must match .env.arena JWT_SECRET exactly
JWT_SECRET=<SAME_64_CHAR_HEX_AS_ARENA>

# Server-side BFF -> unified battle-arena
BATTLE_ARENA_URL=https://battle-arena.cosmodex.in

# Browser client -> unified battle-arena HTTP & WSS (required at build time)
NEXT_PUBLIC_BATTLE_ARENA_URL=https://battle-arena.cosmodex.in
NEXT_PUBLIC_BATTLE_ARENA_WS_URL=wss://battle-arena.cosmodex.in

# Enable Debug Battle mode
NEXT_PUBLIC_DEBUG_BATTLE_ENABLED=true

# Direct runner HTTP endpoint disabled
ENABLE_DEBUG_EXECUTE_HTTP=false
DEBUG_EXECUTE_SECRET=
```

Build and verify the web application:

```bash
pnpm install --frozen-lockfile
pnpm run test:ci
./node_modules/.bin/next build --webpack
```

---

## 8. Step 6 — Post-Deploy Verification

Run these checks once all services are live:

1. **Backend health (`db`, `redis`, `sandbox-runner`):**
   ```bash
   curl -sf https://battle-arena.cosmodex.in/health
   # Expected: {"services":{"cache":"OK","database":"OK","runner":"OK"},"status":"OK"}
   ```
2. **Sandbox permissions & UID pool (on the `sandbox-runner` VM):**
   ```bash
   docker exec cosmodex-sandbox-runner sh -c 'stat -c "%a %u:%g" /tmp/runs && id sandbox0 && id sandbox7'
   # Expected: 711 0:0, uid=65001(sandbox0), uid=65008(sandbox7)
   ```
3. **BFF health & server-only secret stripping:**
   ```bash
   curl -sf https://cosmodex.in/api/battle/health
   curl -sf "https://cosmodex.in/api/battle/problems/<PROBLEM_ID>?lang=python" | grep -E "worker_code|workerTemplate" && echo "LEAK!" || echo "CLEAN"
   ```
4. **Confirm `/api/debug/execute` is disabled:**
   ```bash
   curl -i -X POST https://battle-arena.cosmodex.in/api/debug/execute
   # Expected: HTTP 404
   ```
5. **Confirm no local seed users exist in production Postgres:**
   ```sql
   SELECT email FROM users WHERE email LIKE '%@local.test';
   -- Expected: 0 rows
   ```
6. **End-to-end smoke tests (Code, MCQ & Debug):**
   - Verify existing **Code Battle** and **MCQ Battle** queueing and room flow still operate normally.
   - Open `/battle`, select **Debug Battle**, match two accounts across Python/JavaScript/Java/C++, confirm the problem header shows its execution limits (`4s · 128MB`), verify **Run** public test results and clean runtime tracebacks, submit a valid fix for **Accepted**, and confirm `Victory`, `battle_user_stats.debug_elo_rating`, and `users.xp_total` update cleanly.

---

## 9. Maintenance & Rollback

- **Adding or editing problem content post-launch:** Run `NODE_ENV=production pnpm run seed:debug`, clear verdict caches via `docker exec cosmodex-redis sh -c 'redis-cli --scan --pattern "debug:cache:*" | xargs -r redis-cli del'`, and restart `battle-arena` (`docker compose -f docker-compose.prod.yml restart battle-arena`) so `ProblemRepo`'s in-memory cache refreshes.
- **Instant UI rollback:** Set `NEXT_PUBLIC_DEBUG_BATTLE_ENABLED="false"` and redeploy Next.js to hide the Debug Battle mode toggle without touching Code Battle, MCQ, or database data.
