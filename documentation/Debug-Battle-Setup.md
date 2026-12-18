# Debug Battle Local Setup

## 1. Environment
```bash
cp .env.example .env
# Ensure .env has:
# NEXT_PUBLIC_DEBUG_BATTLE_ENABLED="true"
# ENABLE_DEBUG_EXECUTE_HTTP="true"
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
