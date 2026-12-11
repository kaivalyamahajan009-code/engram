#!/usr/bin/env bun
import { createDatabase, createDirectSql, InMemoryStore, PgMemoryStore } from "@cortex/db";
import type { MemoryStore, RuntimeSettings } from "@cortex/db";
import { createCtxSigner } from "@cortex/kernel";
import { createApp } from "./app";
import { loadConfig } from "./config";
import type { CortexConfig } from "./config";
import { createLlmClient } from "./llm";
import { createLogger, errorMessage } from "./log";
import type { Logger } from "./log";
import { CortexWorker } from "./worker";

function defaultSettings(config: CortexConfig): Partial<RuntimeSettings> {
  const reranker =
    config.rerankerMode === "cross-encoder" || config.rerankerMode === "bm25-only" ? config.rerankerMode : "hybrid";
  return {
    daily_cost_cap_usd: config.dailyCostCapUsd,
    daily_token_cap: config.dailyTokenCap,
    llm_model: config.llmModel,
    synthesis_model: config.synthesisModel,
    embedding_model: config.embeddingModel,
    reranker_mode: reranker,
    vault_sync_enabled: config.vaultSyncEnabled,
    public_oauth_enabled: config.oauth.enabled,
  };
}

/** The API store uses the pooled URL; the worker gets a session-mode connection on the direct URL. */
function createStores(config: CortexConfig, logger: Logger): { store: MemoryStore; workerStore: MemoryStore } {
  const options = {
    projectKeySecret: config.masterSecret,
    defaultTenantId: config.defaultTenantId,
    defaultSettings: defaultSettings(config),
  };
  if (config.useMemoryStore) {
    const seed = config.nodeEnv !== "production";
    if (seed) logger.warn("store.preview_seeded", { note: "In-memory store is seeded with preview data and preview tokens" });
    const store = new InMemoryStore({ ...options, seed });
    return { store, workerStore: store };
  }
  const pgOptions = { ...options, role: config.dbAppRole };
  const store = new PgMemoryStore(createDatabase(config.databaseUrl!), pgOptions);
  const workerStore =
    config.databaseDirectUrl && config.databaseDirectUrl !== config.databaseUrl
      ? new PgMemoryStore(createDirectSql(config.databaseDirectUrl), pgOptions)
      : store;
  return { store, workerStore };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const { store, workerStore } = createStores(config, logger);
  const llm = createLlmClient({ store, config, logger });
  const worker = new CortexWorker({
    store: workerStore,
    config,
    llm: workerStore === store ? llm : createLlmClient({ store: workerStore, config, logger }),
    logger,
  });
  const app = createApp({ store, config, llm, worker, ctxSigner: createCtxSigner(config.ctxSigningKey), logger });

  if (config.ephemeralSecrets)
    logger.warn("config.ephemeral_secrets", { note: "CORTEX_MASTER_SECRET is unset; sessions and project keys reset on restart" });
  if (!config.ctxSigningKey) logger.warn("config.ephemeral_ctx_key", { note: "CORTEX_CTX_SIGNING_KEY is unset; ctx handles reset on restart" });
  if (!config.adminPassword) logger.warn("config.admin_login_disabled", { note: "Set CORTEX_ADMIN_PASSWORD to enable /app login" });
  if (config.workerEnabled) worker.start();

  const server = Bun.serve({ port: config.port, hostname: config.host, fetch: app.fetch, idleTimeout: 60 });
  logger.info("server.started", {
    url: `http://${config.host}:${server.port}`,
    storage: store.kind,
    dashboard: !!config.dashboardDir,
    llm: !!config.openaiApiKey,
    worker: config.workerEnabled,
  });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info("server.stopping", { signal });
    await server.stop();
    await worker.stop();
    await store.close();
    if (workerStore !== store) await workerStore.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error) => {
  process.stderr.write(`[cortex] fatal: ${errorMessage(error)}\n`);
  process.exit(1);
});
