import { createDatabase } from "./client";
import type { RerankerMode, RuntimeSettings } from "./dto";
import { DEFAULT_TENANT_ID, InMemoryStore } from "./memory-store";
import { PgMemoryStore } from "./pg-store";
import type { MemoryStore } from "./store";

type Env = Record<string, string | undefined>;

function numberFrom(value: string | undefined): number | undefined {
  const n = value === undefined || value === "" ? NaN : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** Settings defaults from `.env`; `/api/v1/settings` overrides persist per tenant. */
export function settingsFromEnv(env: Env = process.env): Partial<RuntimeSettings> {
  const reranker = env.CORTEX_RERANKER_MODE;
  const settings: Partial<RuntimeSettings> = {
    ...(numberFrom(env.CORTEX_DAILY_COST_CAP_USD) !== undefined ? { daily_cost_cap_usd: numberFrom(env.CORTEX_DAILY_COST_CAP_USD)! } : {}),
    ...(numberFrom(env.CORTEX_DAILY_TOKEN_CAP) !== undefined ? { daily_token_cap: Math.floor(numberFrom(env.CORTEX_DAILY_TOKEN_CAP)!) } : {}),
    ...(env.CORTEX_LLM_MODEL ? { llm_model: env.CORTEX_LLM_MODEL } : {}),
    ...(env.CORTEX_SYNTHESIS_MODEL ? { synthesis_model: env.CORTEX_SYNTHESIS_MODEL } : {}),
    ...(env.CORTEX_EMBEDDING_MODEL ? { embedding_model: env.CORTEX_EMBEDDING_MODEL } : {}),
    ...(reranker ? { reranker_mode: (["hybrid", "cross-encoder", "bm25-only"].includes(reranker) ? reranker : "hybrid") as RerankerMode } : {}),
    ...(env.CORTEX_VAULT_SYNC_ENABLED ? { vault_sync_enabled: env.CORTEX_VAULT_SYNC_ENABLED === "true" } : {}),
    ...(env.CORTEX_PUBLIC_OAUTH_ENABLED ? { public_oauth_enabled: env.CORTEX_PUBLIC_OAUTH_ENABLED === "true" } : {}),
  };
  return settings;
}

/** `CORTEX_USE_MEMORY_STORE=true` selects the seeded preview store; otherwise PostgreSQL via `DATABASE_URL`. */
export function createStoreFromEnv(env: Env = process.env): MemoryStore {
  const defaultTenantId = env.CORTEX_DEFAULT_TENANT_ID || DEFAULT_TENANT_ID;
  const defaultSettings = settingsFromEnv(env);
  if (env.CORTEX_USE_MEMORY_STORE === "true")
    return new InMemoryStore({
      defaultTenantId,
      defaultSettings,
      ...(env.CORTEX_MASTER_SECRET ? { projectKeySecret: env.CORTEX_MASTER_SECRET } : {}),
    });
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required unless CORTEX_USE_MEMORY_STORE=true");
  if (!env.CORTEX_MASTER_SECRET) throw new Error("CORTEX_MASTER_SECRET is required for project identity keys");
  return new PgMemoryStore(createDatabase(env.DATABASE_URL), {
    projectKeySecret: env.CORTEX_MASTER_SECRET,
    defaultTenantId,
    defaultSettings,
    role: env.CORTEX_DB_APP_ROLE === "" ? null : (env.CORTEX_DB_APP_ROLE ?? "cortex_app"),
  });
}
