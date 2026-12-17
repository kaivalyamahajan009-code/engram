import { checkBudget, estimateOpenAICostUsd, estimateTokens, MemoryError } from "@cortex/kernel";
import type { MemoryStore, RuntimeSettings } from "@cortex/db";
import type { z } from "zod";
import { adminAccessContext } from "./auth";
import type { CortexConfig } from "./config";
import { errorMessage, silentLogger } from "./log";
import type { Logger } from "./log";

export type LlmFailure = { ok: false; reason: "disabled" | "budget" | "error"; message: string };
export type LlmOutcome<T> = { ok: true; value: T; costUsd: number } | LlmFailure;

export interface ChatJsonOptions<T> {
  /** Extraction can override the fast model independently of card summaries. */
  tier: "fast" | "extraction" | "synthesis";
  system: string;
  user: string;
  schema: z.ZodType<T>;
  maxOutputTokens?: number;
}

export interface LlmClient {
  /** True when an API key is configured; budget may still refuse individual calls. */
  readonly enabled: boolean;
  embedTexts(tenantId: string, texts: string[]): Promise<LlmOutcome<number[][]>>;
  chatJson<T>(tenantId: string, options: ChatJsonOptions<T>): Promise<LlmOutcome<T>>;
  /** Drops cached runtime settings after `PATCH /api/v1/settings`. */
  invalidateSettings(): void;
}

type KnownModel = Parameters<typeof estimateOpenAICostUsd>[0];
const KNOWN_MODELS: ReadonlySet<string> = new Set<KnownModel>(["gpt-6-luna", "gpt-4o-mini", "gpt-5-nano", "gpt-5-mini", "text-embedding-3-small"]);
/** Conservative USD per million tokens for models the kernel table does not price. */
const FALLBACK_PRICE = { chat: [1.25, 10], embedding: [0.13, 0] } as const;
const EMBED_BATCH = 64;
const MAX_EMBED_CHARS = 8000;
const REQUEST_TIMEOUT_MS = 30_000;

function costUsd(model: string, kind: "chat" | "embedding", input: number, output: number): number {
  if (KNOWN_MODELS.has(model)) return estimateOpenAICostUsd(model as KnownModel, input, output);
  const [inPrice, outPrice] = FALLBACK_PRICE[kind];
  return (input * inPrice + output * outPrice) / 1_000_000;
}

/** gpt-5 and o-series models reject `temperature` but accept a reasoning effort. */
function isReasoningModel(model: string): boolean {
  return /^(?:gpt-5|o\d)/i.test(model);
}

export function createLlmClient(deps: {
  store: MemoryStore;
  config: CortexConfig;
  logger?: Logger;
  fetch?: typeof fetch;
}): LlmClient {
  const { store, config } = deps;
  const log = deps.logger ?? silentLogger;
  const doFetch = deps.fetch ?? fetch;
  const apiKey = config.openaiApiKey;
  const settingsCache = new Map<string, { at: number; value: RuntimeSettings }>();

  async function settings(tenantId: string): Promise<RuntimeSettings> {
    const hit = settingsCache.get(tenantId);
    if (hit && Date.now() - hit.at < 30_000) return hit.value;
    const { telemetry_count: _count, ...value } = await store.getSettings(adminAccessContext(config, tenantId));
    settingsCache.set(tenantId, { at: Date.now(), value });
    return value;
  }

  /** Budget check, ledger reservation, request, settlement — the only path to OpenAI. */
  async function guarded<T>(
    tenantId: string,
    request: { model: string; kind: "chat" | "embedding"; inputTokens: number; outputTokens: number },
    call: () => Promise<{ value: T; inputTokens: number; outputTokens: number }>,
  ): Promise<LlmOutcome<T>> {
    if (!apiKey) return { ok: false, reason: "disabled", message: "OPENAI_API_KEY is not configured" };
    const estimatedTokens = request.inputTokens + request.outputTokens;
    const estimatedUsd = costUsd(request.model, request.kind, request.inputTokens, request.outputTokens);
    let reservation: { id: string };
    try {
      const usage = await store.getUsageToday(tenantId);
      const verdict = checkBudget({
        costUsd: usage.cost_usd,
        reservedUsd: usage.reserved_usd,
        tokens: usage.tokens,
        reservedTokens: usage.reserved_tokens,
        estimatedUsd,
        estimatedTokens,
        dailyCapUsd: usage.cap_usd,
        dailyTokenCap: usage.token_cap,
      });
      if (usage.circuit_open || !verdict.allowed)
        return { ok: false, reason: "budget", message: verdict.reason ?? "Daily spend circuit breaker is open" };
      reservation = await store.reserveOperation(tenantId, {
        model: request.model,
        estimated_usd: estimatedUsd,
        estimated_tokens: estimatedTokens,
      });
    } catch (error) {
      if (error instanceof MemoryError && error.code === "cost_limit")
        return { ok: false, reason: "budget", message: error.message };
      throw error;
    }
    const settle = (settlement: Parameters<MemoryStore["settleOperation"]>[1]) =>
      store
        .settleOperation(reservation.id, settlement, tenantId)
        .catch((error) => log.warn("llm.settle_failed", { error: errorMessage(error) }));
    let result: Awaited<ReturnType<typeof call>>;
    try {
      result = await call();
    } catch (error) {
      await settle({ cost_usd: 0, input_tokens: 0, output_tokens: 0, status: "failed" });
      log.warn("llm.request_failed", { model: request.model, error: errorMessage(error) });
      return { ok: false, reason: "error", message: errorMessage(error) };
    }
    const spent = costUsd(request.model, request.kind, result.inputTokens, result.outputTokens);
    await settle({ cost_usd: spent, input_tokens: result.inputTokens, output_tokens: result.outputTokens });
    return { ok: true, value: result.value, costUsd: spent };
  }

  async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
    const res = await doFetch(`${config.openaiBaseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`OpenAI ${path} returned HTTP ${res.status}: ${text.slice(0, 300)}`);
    return JSON.parse(text) as Record<string, unknown>;
  }

  const usageOf = (body: Record<string, unknown>) =>
    (body.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };

  async function embedBatch(tenantId: string, model: string, texts: string[]): Promise<LlmOutcome<number[][]>> {
    const inputs = texts.map((t) => t.slice(0, MAX_EMBED_CHARS));
    const inputTokens = inputs.reduce((n, t) => n + estimateTokens(t), 0);
    return guarded(tenantId, { model, kind: "embedding", inputTokens, outputTokens: 0 }, async () => {
      const body = await post("/embeddings", { model, input: inputs, dimensions: config.embeddingDim });
      const data = (body.data ?? []) as Array<{ index: number; embedding: number[] }>;
      const vectors = [...data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
      if (vectors.length !== inputs.length || vectors.some((v) => v.length !== config.embeddingDim))
        throw new Error(`Expected ${inputs.length} embeddings of ${config.embeddingDim} dimensions`);
      const usage = usageOf(body);
      return { value: vectors, inputTokens: usage.prompt_tokens ?? usage.total_tokens ?? inputTokens, outputTokens: 0 };
    });
  }

  return {
    enabled: !!apiKey,

    async embedTexts(tenantId, texts) {
      if (!apiKey) return { ok: false, reason: "disabled", message: "OPENAI_API_KEY is not configured" };
      if (!texts.length) return { ok: true, value: [], costUsd: 0 };
      const model = (await settings(tenantId)).embedding_model;
      const vectors: number[][] = [];
      let spent = 0;
      for (let i = 0; i < texts.length; i += EMBED_BATCH) {
        const batch = await embedBatch(tenantId, model, texts.slice(i, i + EMBED_BATCH));
        if (!batch.ok) return batch;
        vectors.push(...batch.value);
        spent += batch.costUsd;
      }
      return { ok: true, value: vectors, costUsd: spent };
    },

    async chatJson<T>(tenantId: string, options: ChatJsonOptions<T>): Promise<LlmOutcome<T>> {
      if (!apiKey) return { ok: false, reason: "disabled", message: "OPENAI_API_KEY is not configured" };
      const runtime = await settings(tenantId);
      const model = options.tier === "synthesis" ? runtime.synthesis_model
        : options.tier === "extraction" ? config.extractionModel ?? runtime.llm_model
        : runtime.llm_model;
      const maxOutput = options.maxOutputTokens ?? 800;
      const inputTokens = estimateTokens(options.system) + estimateTokens(options.user) + 16;
      return guarded(tenantId, { model, kind: "chat", inputTokens, outputTokens: maxOutput }, async () => {
        const body = await post("/chat/completions", {
          model,
          messages: [
            { role: "system", content: options.system },
            { role: "user", content: options.user },
          ],
          response_format: { type: "json_object" },
          max_completion_tokens: maxOutput,
          ...(model.startsWith("gpt-6") ? {} : isReasoningModel(model) ? { reasoning_effort: "minimal" } : { temperature: 0 }),
        });
        const choice = ((body.choices ?? []) as Array<{ message?: { content?: string | null } }>)[0];
        const content = choice?.message?.content;
        if (!content) throw new Error("Empty model response");
        const parsed = options.schema.safeParse(JSON.parse(content));
        if (!parsed.success) throw new Error("Model response did not match the expected JSON shape");
        const usage = usageOf(body);
        return {
          value: parsed.data,
          inputTokens: usage.prompt_tokens ?? inputTokens,
          outputTokens: usage.completion_tokens ?? maxOutput,
        };
      });
    },

    invalidateSettings() {
      settingsCache.clear();
    },
  };
}
