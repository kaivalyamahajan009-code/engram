import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { generateSnippets, UNIVERSAL_AGENT_RULES } from "@cortex/adapters/scripts/setup-clients.mjs";
import {
  AgentKindSchema,
  MemoryError,
  MemoryKindSchema,
  MemoryStatusSchema,
  MemoryTierSchema,
  ScopeKindSchema,
  TrustLevelSchema,
} from "@cortex/kernel";
import type { MemoryStore, RuntimeSettings } from "@cortex/db";
import { clientIp, requireAdmin } from "./auth";
import type { AdminAuth, AdminEnv } from "./auth";
import type { CortexConfig } from "./config";
import { SERVER_VERSION } from "./config";
import type { LlmClient } from "./llm";
import { originGuard } from "./origin";
import type { CortexWorker } from "./worker";

export const TOKEN_PLACEHOLDER = "ctx_REPLACE_WITH_INSTALL_TOKEN";
const HOOK_SCRIPT = "$HOME/.cortex/hooks/git-episode-hook.mjs";
const HARNESS_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex CLI",
  cursor: "Cursor",
  opencode: "OpenCode",
  "gemini-cli": "Gemini CLI",
  antigravity: "Antigravity",
};

const id = z.string().trim().min(1).max(200);
const optionalId = z.preprocess((v) => (typeof v === "string" && !v.trim() ? undefined : v), id.optional());
const optionalText = z.preprocess((v) => (typeof v === "string" && !v.trim() ? undefined : v), z.string().trim().max(2000).optional());
const timestamp = z.iso.datetime({ offset: true });
const reviewState = z.enum(["open", "resolved"]).catch("open");

const LoginSchema = z.object({ password: z.string().min(1).max(1024) });
const CreateMemorySchema = z.object({
  content: z.string(),
  context: z.string(),
  scope: ScopeKindSchema,
  tier: MemoryTierSchema,
  kind: MemoryKindSchema,
  workspace: optionalId,
  project_id: optionalId,
  subject: optionalText,
  attribute: optionalText,
  importance: z.number().int().min(1).max(10).default(5),
  pinned: z.boolean().default(false),
  is_user_rule: z.boolean().default(false),
  valid_from: timestamp.optional(),
});
const PatchMemorySchema = z.object({
  content: z.string().optional(),
  pinned: z.boolean().optional(),
  scope: ScopeKindSchema.optional(),
  importance: z.number().int().min(1).max(10).optional(),
  status: MemoryStatusSchema.optional(),
  expected_version: z.number().int().positive().optional(),
});
const SupersedeSchema = z.object({
  new_content: z.string().trim().min(1),
  reason: z.string().trim().min(1),
  valid_from: timestamp.optional(),
});
const ResolveReviewSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  edited_content: z.string().optional(),
  target_scope: ScopeKindSchema.optional(),
  note: optionalText,
});
const ResolveConflictSchema = z.object({
  action: z.enum(["keep_a", "keep_b", "keep_both", "merge"]).optional(),
  winner_memory_id: id.optional(),
  merged_content: z.string().optional(),
  note: optionalText,
});
const CreateProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  workspace: z.string().trim().min(1).max(64),
  git_remote: z.string().trim().min(1).optional(),
  isolated: z.boolean().optional(),
  slug: z.string().trim().min(1).max(60).optional(),
});
const CreateTokenSchema = z.object({
  label: z.string().trim().min(1).max(120),
  agent_kind: AgentKindSchema,
  machine_name: z.string().trim().max(120).default(""),
  trust_level: TrustLevelSchema,
  max_write_scope: ScopeKindSchema,
  allowed_workspaces: z.array(z.string().trim().min(1)).optional(),
});
const RevokeTokenSchema = z.object({ quarantine_writes: z.boolean().default(false) });
const ForgetPreviewSchema = z.object({
  query: z.string().optional(),
  ids: z.array(id).max(500).optional(),
  scope: z.string().optional(),
});
const ForgetExecuteSchema = z.object({
  ids: z.array(id).min(1).max(500),
  reason: z.string().trim().min(1).max(2000),
  purge_sources: z.boolean().default(true),
  confirm: z.literal(true, { error: "confirm: true is required" }),
});

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const text = await c.req.text();
  let raw: unknown = {};
  if (text.trim()) {
    try {
      raw = JSON.parse(text);
    } catch {
      throw new MemoryError("Request body must be JSON", "invalid");
    }
  }
  return schema.parse(raw);
}

function numberParam(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new MemoryError(`Invalid number: ${value}`, "invalid");
  return n;
}

/** Drops absent query parameters so store filters only see what the client sent. */
function defined<T extends Record<string, unknown>>(value: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== "")) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

export interface ApiDeps {
  store: MemoryStore;
  config: CortexConfig;
  adminAuth: AdminAuth;
  worker: CortexWorker;
  llm: LlmClient;
}

/** The dashboard REST surface (CONTRACTS.md §3), mounted at `/api/v1`. */
export function createApiRoutes(deps: ApiDeps): Hono<AdminEnv> {
  const { store, config, adminAuth, worker, llm } = deps;
  const storageMode = store.kind === "memory" ? "memory-store" : "live";
  const api = new Hono<AdminEnv>();
  api.use("*", originGuard(config.allowedOrigins));

  // ---- Auth (public) --------------------------------------------------------

  api.post("/auth/login", async (c) => {
    const ip = clientIp(c, config.trustProxy);
    const limit = adminAuth.limiter.attempt(ip);
    if (!limit.allowed) {
      c.header("Retry-After", String(limit.retryAfterSeconds));
      return c.json({ error: "Too many login attempts. Try again later.", code: "rate_limited" }, 429);
    }
    if (!adminAuth.loginEnabled)
      return c.json({ error: "Admin login is disabled: set CORTEX_ADMIN_PASSWORD", code: "unavailable" }, 503);
    const { password } = await readBody(c, LoginSchema);
    if (!adminAuth.verifyPassword(password)) return c.json({ error: "Invalid password", code: "unauthorized" }, 401);
    adminAuth.limiter.reset(ip);
    adminAuth.startSession(c);
    return c.json({ ok: true, mode: storageMode });
  });

  api.post("/auth/logout", (c) => {
    adminAuth.endSession(c);
    return c.json({ ok: true });
  });

  api.get("/auth/me", (c) => {
    const admin = adminAuth.authenticate(c);
    return c.json({
      authenticated: !!admin,
      principal_id: admin?.principalId ?? "",
      storage_mode: storageMode,
      version: SERVER_VERSION,
    });
  });

  // ---- Everything below requires an admin session or token -------------------

  api.use("*", requireAdmin(adminAuth));

  api.get("/overview", async (c) => {
    const overview = await store.getOverview(c.get("admin"));
    return c.json({ ...overview, worker: { ...overview.worker, running: overview.worker.running || worker.running } });
  });

  api.post("/worker/consolidate", async (c) => c.json(await worker.runConsolidationPass(c.get("admin").tenantId)));

  // ---- Memories & time travel ----------------------------------------------

  api.get("/memories", async (c) => {
    const q = c.req.query();
    const filter = defined({
      q: q.q,
      scope: q.scope,
      project_id: q.project_id,
      workspace: q.workspace,
      tier: q.tier,
      kind: q.kind,
      status: q.status,
      agent: q.agent,
      as_of: q.as_of,
      limit: numberParam(q.limit),
      offset: numberParam(q.offset),
    });
    return c.json(await store.listMemories(c.get("admin"), filter));
  });

  api.get("/memories/:id", async (c) => c.json(await store.getMemoryDetail(c.get("admin"), c.req.param("id"))));

  api.post("/memories", async (c) => {
    const input = await readBody(c, CreateMemorySchema);
    return c.json(await store.createHumanMemory(c.get("admin"), input), 201);
  });

  api.patch("/memories/:id", async (c) => {
    const patch = await readBody(c, PatchMemorySchema);
    return c.json(await store.patchMemory(c.get("admin"), c.req.param("id"), patch));
  });

  api.post("/memories/:id/supersede", async (c) => {
    const input = await readBody(c, SupersedeSchema);
    return c.json(await store.supersedeMemory(c.get("admin"), c.req.param("id"), input));
  });

  // ---- Review queue & conflicts ----------------------------------------------

  api.get("/reviews", async (c) =>
    c.json({ items: await store.listReviews(c.get("admin"), reviewState.parse(c.req.query("state"))) }),
  );

  api.post("/reviews/:id/resolve", async (c) => {
    const input = await readBody(c, ResolveReviewSchema);
    return c.json(
      await store.resolveReview(c.get("admin"), c.req.param("id"), input),
    );
  });

  api.get("/conflicts", async (c) =>
    c.json({ items: await store.listConflicts(c.get("admin"), reviewState.parse(c.req.query("state"))) }),
  );

  api.post("/conflicts/:id/resolve", async (c) => {
    const input = await readBody(c, ResolveConflictSchema);
    return c.json(await store.resolveConflict(c.get("admin"), c.req.param("id"), input));
  });

  // ---- Knowledge graph & mental model cards ----------------------------------

  api.get("/graph", async (c) => {
    const filter = defined({
      workspace: c.req.query("workspace"),
      project_id: c.req.query("project_id"),
      limit: numberParam(c.req.query("limit")) ?? 80,
    });
    return c.json(await store.getGraph(c.get("admin"), filter));
  });

  api.get("/cards", async (c) => {
    const filter = defined({ workspace: c.req.query("workspace"), project_id: c.req.query("project_id") });
    return c.json({ items: await store.listMentalModels(c.get("admin"), filter) });
  });

  api.post("/cards/:id/refresh", async (c) => c.json(await store.refreshMentalModel(c.get("admin"), c.req.param("id"))));

  // ---- Projects, tokens & setup hub -------------------------------------------

  api.get("/projects", async (c) => c.json({ items: await store.listProjects(c.get("admin")) }));

  api.post("/projects", async (c) => {
    const input = await readBody(c, CreateProjectSchema);
    return c.json(await store.createProject(c.get("admin"), input), 201);
  });

  api.get("/tokens", async (c) => c.json({ items: await store.listTokens(c.get("admin")) }));

  api.post("/tokens", async (c) => {
    const input = await readBody(c, CreateTokenSchema);
    return c.json(await store.createToken(c.get("admin"), input), 201);
  });

  api.post("/tokens/:id/revoke", async (c) => {
    const { quarantine_writes } = await readBody(c, RevokeTokenSchema);
    const result = await store.revokeToken(c.get("admin"), c.req.param("id"), quarantine_writes);
    return c.json({ ok: true, ...result });
  });

  api.get("/setup/snippets", (c) => {
    const forwardedHost = config.trustProxy ? c.req.header("x-forwarded-host") : undefined;
    const forwardedProto = config.trustProxy ? c.req.header("x-forwarded-proto") : undefined;
    const serverUrl =
      config.publicUrl ??
      (forwardedHost ? `${forwardedProto ?? "https"}://${forwardedHost}` : new URL(c.req.url).origin);
    const mcpUrl = `${serverUrl}/mcp`;
    const generated = generateSnippets({ url: mcpUrl, token: TOKEN_PLACEHOLDER, hookScript: HOOK_SCRIPT });
    const snippets = Object.entries(generated).map(([key, snippet]) => ({ key, name: HARNESS_NAMES[key] ?? key, ...snippet }));
    return c.json({ mcp_url: mcpUrl, server_url: serverUrl, url: mcpUrl, snippets, universal_rules: UNIVERSAL_AGENT_RULES });
  });

  // ---- Forget, suppressions & audit ledger ------------------------------------

  api.post("/forget/preview", async (c) => {
    const input = await readBody(c, ForgetPreviewSchema);
    return c.json(await store.previewForget(c.get("admin"), input));
  });

  api.post("/forget/execute", async (c) => {
    const { ids, reason, purge_sources } = await readBody(c, ForgetExecuteSchema);
    return c.json(await store.forget(c.get("admin"), ids, reason, { purgeSources: purge_sources }));
  });

  api.get("/suppressions", async (c) => c.json(await store.listSuppressions(c.get("admin"))));

  api.post("/suppressions/replay", async (c) => c.json(await store.replaySuppressions(c.get("admin"))));

  // ---- Settings & budget --------------------------------------------------------

  api.get("/settings", async (c) => c.json(await store.getSettings(c.get("admin"))));

  api.patch("/settings", async (c) => {
    const patch = await readBody(c, z.record(z.string(), z.unknown()));
    const updated = await store.updateSettings(c.get("admin"), patch as Partial<RuntimeSettings>);
    llm.invalidateSettings();
    return c.json(updated);
  });

  return api;
}
