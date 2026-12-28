# Debug Battle Local Setup

## 1. Environment
```bash
cp .env.example .env
# Ensure .env has:
# NEXT_PUBLIC_DEBUG_BATTLE_ENABLED="true"
# ENABLE_DEBUG_EXECUTE_HTTP="false"
# (If enabling ENABLE_DEBUG_EXECUTE_HTTP="true" for direct curl tests, also set
#  DEBUG_EXECUTE_SECRET="<secret>" and pass -H "X-Debug-Execute-Key: <secret>" with a non-empty userId)
# JWT_SECRET="<same-secret-used-by-battle-arena>"
# NEXT_PUBLIC_APP_URL="http://localhost:3010" # if port 3000 is in use
```

## 2. Start Services (Postgres, Redis, Sandbox Runner, Battle Arena)
```bash
docker compose up -d --build
```

## 3. Database Migration & Seed
```bash
pnpm install
npx prisma migrate deploy && pnpm run db:generate
pnpm run seed:debug -- --with-local-users
```

If your local PostgreSQL instance is not baselined for Prisma Migrate (`P3005`), apply the Debug Battle migrations directly first:
```bash
docker exec -i cosmodex-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 < prisma/migrations/20261217163000_add_debug_battle_support/migration.sql
docker exec -i cosmodex-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 < prisma/migrations/20261228162000_normalize_debug_problem_variants/migration.sql
docker exec -i cosmodex-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 < prisma/migrations/20261228174500_add_variant_description/migration.sql
pnpm run db:generate
pnpm run seed:debug -- --with-local-users
```

Problem definitions & language variants live under `prisma/debug-problems/` and are populated into PostgreSQL (`8` problems, `20` variants, `64` judge cases) via `prisma/seed-debug-battles.ts`. When re-seeding after edits, clear cached verdicts and restart `battle-arena`:
```bash
docker exec cosmodex-redis sh -c 'redis-cli --scan --pattern "debug:cache:*" | xargs -r redis-cli del'
docker compose restart battle-arena
```

Local test accounts created (`--with-local-users`, skipped in production):
- `cadet_alpha@local.test` / `LocalDebugTest!2026`
- `cadet_beta@local.test` / `LocalDebugTest!2026`

## 4. Run App
```bash
# Default port 3000:
pnpm run dev

# Or custom port (e.g. 3010 if 3000 is occupied):
./node_modules/.bin/next dev --webpack -p 3010
```

## 5. Production Migration
See [Debug-Battle-Production-Migration.md](./Debug-Battle-Production-Migration.md) for the step-by-step production deployment runbook.
