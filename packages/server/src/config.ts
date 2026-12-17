import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const SERVER_VERSION = "0.1.0";

export interface OAuthConfig {
  enabled: boolean;
  issuer: string | null;
  audience: string | null;
  jwksUrl: string | null;
}

export interface CortexConfig {
  port: number;
  host: string;
  nodeEnv: string;
  logLevel: "debug" | "info" | "warn" | "error";
  /** Public base URL (no trailing slash) used for setup snippets and Origin checks. */
  publicUrl: string | null;
  databaseUrl: string | null;
  databaseDirectUrl: string | null;
  /** Runtime role assumed per transaction (`null` keeps the connection role). */
  dbAppRole: string | null;
  useMemoryStore: boolean;
  masterSecret: string;
  /** Base64 PKCS8 Ed25519 key; `undefined` generates an ephemeral key (dev only). */
  ctxSigningKey: string | undefined;
  adminPassword: string | null;
  defaultTenantId: string;
  defaultUserId: string;
  openaiApiKey: string | null;
  openaiBaseUrl: string;
  llmModel: string;
  extractionModel: string | null;
  synthesisModel: string;
  embeddingModel: string;
  embeddingDim: number;
  rerankerMode: string;
  dailyCostCapUsd: number;
  dailyTokenCap: number;
  nightlyTokenCap: number;
  workerEnabled: boolean;
  microConsolidationMinutes: number;
  vaultSyncEnabled: boolean;
  vaultGitUrl: string | null;
  vaultLocalDir: string;
  oauth: OAuthConfig;
  /** Quarantined installs keep read access unless this is false. */
  quarantineAllowReads: boolean;
  /** Honor `X-Forwarded-For` for login rate limiting (only behind a trusted proxy). */
  trustProxy: boolean;
  /** Extra browser origins allowed to call `/mcp` and `/api/v1`. */
  allowedOrigins: string[];
  /** Built dashboard directory served at `/app/*`, if one exists. */
  dashboardDir: string | null;
  /** True when secrets were generated at boot because none were configured. */
  ephemeralSecrets: boolean;
}

const PLACEHOLDER = /^replace-with-/i;

const bool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? fallback : /^(?:1|true|yes|on)$/i.test(v.trim())));
const num = (fallback: number, schema: z.ZodNumber) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? fallback : Number(v)))
    .pipe(schema);
const text = z
  .string()
  .optional()
  .transform((v) => (v === undefined || !v.trim() || PLACEHOLDER.test(v.trim()) ? null : v.trim()));
const withDefault = (fallback: string) => text.transform((v) => v ?? fallback);

const EnvSchema = z.object({
  PORT: num(8787, z.number().int().min(0).max(65535)),
  HOST: withDefault("0.0.0.0"),
  NODE_ENV: withDefault("development"),
  LOG_LEVEL: withDefault("info").pipe(z.enum(["debug", "info", "warn", "error"])),
  CORTEX_PUBLIC_URL: text.pipe(z.url().nullable()),
  DATABASE_URL: text,
  DATABASE_DIRECT_URL: text,
  CORTEX_DB_APP_ROLE: text,
  CORTEX_USE_MEMORY_STORE: bool(false),
  CORTEX_MASTER_SECRET: text,
  CORTEX_CTX_SIGNING_KEY: text,
  CORTEX_ADMIN_PASSWORD: text,
  CORTEX_DEFAULT_TENANT_ID: withDefault("00000000-0000-4000-8000-000000000001"),
  CORTEX_DEFAULT_USER_ID: withDefault("00000000-0000-4000-8000-000000000001"),
  OPENAI_API_KEY: text,
  OPENAI_BASE_URL: withDefault("https://api.openai.com/v1"),
  CORTEX_LLM_MODEL: withDefault("gpt-5-nano"),
  CORTEX_EXTRACTION_MODEL: text,
  CORTEX_SYNTHESIS_MODEL: withDefault("gpt-5-mini"),
  CORTEX_EMBEDDING_MODEL: withDefault("text-embedding-3-small"),
  CORTEX_EMBEDDING_DIM: num(1024, z.number().int().positive()),
  CORTEX_RERANKER_MODE: withDefault("lexical-hybrid"),
  CORTEX_DAILY_COST_CAP_USD: num(0.5, z.number().finite().min(0)),
  CORTEX_DAILY_TOKEN_CAP: num(1_500_000, z.number().int().min(0)),
  CORTEX_NIGHTLY_TOKEN_CAP: num(300_000, z.number().int().min(0)),
  CORTEX_WORKER_ENABLED: bool(true),
  CORTEX_MICRO_CONSOLIDATION_MINUTES: num(30, z.number().positive().max(24 * 60)),
  CORTEX_VAULT_SYNC_ENABLED: bool(false),
  CORTEX_VAULT_GIT_URL: text,
  CORTEX_VAULT_LOCAL_DIR: withDefault(".vault-work"),
  CORTEX_PUBLIC_OAUTH_ENABLED: bool(false),
  CORTEX_OAUTH_ISSUER: text,
  CORTEX_OAUTH_AUDIENCE: text,
  CORTEX_OAUTH_JWKS_URL: text.pipe(z.url().nullable()),
  CORTEX_QUARANTINE_ALLOW_READS: bool(true),
  CORTEX_TRUST_PROXY: bool(false),
  CORTEX_ALLOWED_ORIGINS: text,
  CORTEX_DASHBOARD_DIR: text,
});

const here = fileURLToPath(new URL(".", import.meta.url));

/** `packages/server/public` (Docker image) first, then the workspace dashboard build. */
function findDashboardDir(explicit: string | null): string | null {
  const candidates = explicit
    ? [resolve(explicit)]
    : [resolve(here, "../public"), resolve(here, "../../dashboard/dist")];
  return candidates.find((dir) => existsSync(resolve(dir, "index.html"))) ?? null;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

export function loadConfig(env: Record<string, string | undefined> = process.env): CortexConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ConfigError(`Invalid environment: ${issue?.path.join(".")}: ${issue?.message}`);
  }
  const e = parsed.data;
  const production = e.NODE_ENV === "production";
  const useMemoryStore = e.CORTEX_USE_MEMORY_STORE || !e.DATABASE_URL;

  if (production && !useMemoryStore && (!e.CORTEX_MASTER_SECRET || e.CORTEX_MASTER_SECRET.length < 32))
    throw new ConfigError("CORTEX_MASTER_SECRET (>= 32 chars) is required in production");
  if (e.CORTEX_PUBLIC_OAUTH_ENABLED && (!e.CORTEX_OAUTH_ISSUER || !e.CORTEX_OAUTH_AUDIENCE || !e.CORTEX_OAUTH_JWKS_URL))
    throw new ConfigError("Public OAuth requires CORTEX_OAUTH_ISSUER, CORTEX_OAUTH_AUDIENCE and CORTEX_OAUTH_JWKS_URL");

  const publicUrl = e.CORTEX_PUBLIC_URL?.replace(/\/+$/, "") ?? null;
  const rawRole = env.CORTEX_DB_APP_ROLE;
  const dbAppRole = rawRole === undefined ? "cortex_app" : rawRole.trim() === "" ? null : rawRole.trim();
  return {
    port: e.PORT,
    host: e.HOST,
    nodeEnv: e.NODE_ENV,
    logLevel: e.LOG_LEVEL,
    publicUrl,
    databaseUrl: e.DATABASE_URL,
    databaseDirectUrl: e.DATABASE_DIRECT_URL ?? e.DATABASE_URL,
    dbAppRole,
    useMemoryStore,
    masterSecret: e.CORTEX_MASTER_SECRET ?? randomBytes(32).toString("hex"),
    ctxSigningKey: e.CORTEX_CTX_SIGNING_KEY ?? undefined,
    adminPassword: e.CORTEX_ADMIN_PASSWORD,
    defaultTenantId: e.CORTEX_DEFAULT_TENANT_ID,
    defaultUserId: e.CORTEX_DEFAULT_USER_ID,
    openaiApiKey: e.OPENAI_API_KEY,
    openaiBaseUrl: e.OPENAI_BASE_URL.replace(/\/+$/, ""),
    llmModel: e.CORTEX_LLM_MODEL,
    extractionModel: e.CORTEX_EXTRACTION_MODEL,
    synthesisModel: e.CORTEX_SYNTHESIS_MODEL,
    embeddingModel: e.CORTEX_EMBEDDING_MODEL,
    embeddingDim: e.CORTEX_EMBEDDING_DIM,
    rerankerMode: e.CORTEX_RERANKER_MODE,
    dailyCostCapUsd: e.CORTEX_DAILY_COST_CAP_USD,
    dailyTokenCap: e.CORTEX_DAILY_TOKEN_CAP,
    nightlyTokenCap: e.CORTEX_NIGHTLY_TOKEN_CAP,
    workerEnabled: e.CORTEX_WORKER_ENABLED,
    microConsolidationMinutes: e.CORTEX_MICRO_CONSOLIDATION_MINUTES,
    vaultSyncEnabled: e.CORTEX_VAULT_SYNC_ENABLED,
    vaultGitUrl: e.CORTEX_VAULT_GIT_URL,
    vaultLocalDir: resolve(e.CORTEX_VAULT_LOCAL_DIR),
    oauth: {
      enabled: e.CORTEX_PUBLIC_OAUTH_ENABLED,
      issuer: e.CORTEX_OAUTH_ISSUER,
      audience: e.CORTEX_OAUTH_AUDIENCE,
      jwksUrl: e.CORTEX_OAUTH_JWKS_URL,
    },
    quarantineAllowReads: e.CORTEX_QUARANTINE_ALLOW_READS,
    trustProxy: e.CORTEX_TRUST_PROXY,
    allowedOrigins: [
      ...(publicUrl ? [new URL(publicUrl).origin] : []),
      ...(e.CORTEX_ALLOWED_ORIGINS?.split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean) ?? []),
    ],
    dashboardDir: findDashboardDir(e.CORTEX_DASHBOARD_DIR),
    ephemeralSecrets: !e.CORTEX_MASTER_SECRET,
  };
}

/** Config for tests and embedding: defaults plus explicit overrides, no environment. */
export function testConfig(overrides: Partial<CortexConfig> = {}): CortexConfig {
  return { ...loadConfig({ CORTEX_USE_MEMORY_STORE: "true", CORTEX_WORKER_ENABLED: "false" }), ...overrides };
}
