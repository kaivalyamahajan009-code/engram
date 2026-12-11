# Supabase Mumbai (`ap-south-1`) Bootstrap Guide

Cortex MCP is built specifically to take advantage of **Supabase PostgreSQL 17** in **Mumbai (`ap-south-1`)** alongside your AWS Mumbai server (~1–3 ms round-trip latency).

## 1. Create Your Supabase Project
1. Open [Supabase Dashboard](https://supabase.com/dashboard) → **New Project**.
2. Choose **Region: Asia South (Mumbai) — `ap-south-1`** (matches AWS Mumbai).
3. Save your database password securely.

## 2. Grab Both Connection Strings
In **Project Settings → Database → Connection String**:
- **`DATABASE_URL`** (Transaction Pooler, port `6543`, `?pgbouncer=true` / `prepare: false`): used for high-concurrency MCP & REST requests. Cortex sets transaction-local RLS (`SET LOCAL app.*`) inside every `BEGIN ... COMMIT` block so Supabase's Supavisor transaction pooler is 100% safe.
- **`DATABASE_DIRECT_URL`** (Direct / Session connection, port `5432`): used for running SQL migrations and the background sleep-consolidation worker.

## 3. Run Migrations
From your local machine (or AWS Mumbai server) after setting `DATABASE_DIRECT_URL` in `.env`:

```powershell
bun run migrate
```

Or paste the SQL files directly in the Supabase SQL Editor in order:
1. `packages/db/migrations/001_schema.sql`
2. `packages/db/migrations/002_rls.sql`
3. `packages/db/migrations/003_seed_dev.sql`
4. `packages/db/migrations/004_agent_policy_helpers.sql`

## 4. Verify Extensions & RLS
In the Supabase SQL Editor, run:

```sql
SELECT extname, extversion FROM pg_extension WHERE extname IN ('vector', 'pg_trgm', 'pgcrypto');
SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('memories', 'agent_installs', 'deletion_ledger');
```

All three tables should report `relrowsecurity = true` and `relforcerowsecurity = true`.

## 5. Dedicated Non-Owner Runtime Role (Recommended)
`002_rls.sql` creates `cortex_app` (`NOINHERIT NOBYPASSRLS`) so even application bugs cannot bypass Row-Level Security. Set a password for `cortex_app` in SQL Editor:

```sql
ALTER ROLE cortex_app LOGIN PASSWORD 'replace-with-strong-password';
```

Then point `DATABASE_URL` at `cortex_app`!
