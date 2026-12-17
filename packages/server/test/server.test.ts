import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryStore, PREVIEW_IDS, PREVIEW_TOKENS } from "@cortex/db";
import type { MemoryStore } from "@cortex/db";
import { createCtxSigner } from "@cortex/kernel";
import { adminAccessContext, CortexWorker, createApp, createLlmClient, testConfig } from "../src/app";
import { createMcpAuthenticator, JwksVerifier } from "../src/auth";
import { silentLogger } from "../src/log";
import { VaultProjector } from "../src/vault";

const ADMIN_PASSWORD = "correct-horse-battery-staple";
const REPO_REMOTE = "https://github.com/acme/cortex-acceptance.git";

interface Harness {
  store: InMemoryStore;
  app: ReturnType<typeof createApp>;
  worker: CortexWorker;
  config: ReturnType<typeof testConfig>;
  token: string;
  installId: string;
  cookie: string;
}

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw.split(";")[0] ?? "";
}

async function createHarness(options: {
  seed?: boolean;
  openaiApiKey?: string | null;
  extractionModel?: string;
  fetch?: typeof fetch;
  vaultLocalDir?: string;
} = {}): Promise<Harness> {
  const config = testConfig({
    adminPassword: ADMIN_PASSWORD,
    masterSecret: "test-master-secret-at-least-32-characters-long",
    publicUrl: "https://cortex.tailnet.ts.net",
    allowedOrigins: ["https://cortex.tailnet.ts.net"],
    openaiApiKey: options.openaiApiKey ?? null,
    extractionModel: options.extractionModel ?? null,
    ...(options.vaultLocalDir ? { vaultLocalDir: options.vaultLocalDir, vaultSyncEnabled: true } : {}),
  });
  const store = new InMemoryStore({
    projectKeySecret: config.masterSecret,
    defaultTenantId: config.defaultTenantId,
    seed: options.seed ?? false,
    defaultSettings: {
      daily_cost_cap_usd: config.dailyCostCapUsd,
      daily_token_cap: config.dailyTokenCap,
      vault_sync_enabled: config.vaultSyncEnabled,
    },
  });
  const llm = createLlmClient({ store, config, logger: silentLogger, fetch: options.fetch });
  const worker = new CortexWorker({ store, config, llm, logger: silentLogger });
  const app = createApp({ store, config, llm, worker, ctxSigner: createCtxSigner(), logger: silentLogger });

  const admin = adminAccessContext(config);
  const minted = await store.createToken(admin, {
    label: "Test Claude Code",
    agent_kind: "claude-code",
    machine_name: "dev-box",
    trust_level: "observed",
    max_write_scope: "global",
    allowed_workspaces: ["default", "personal"],
  });

  const loginRes = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: ADMIN_PASSWORD }),
  });
  expect(loginRes.status).toBe(200);
  const cookie = cookieFrom(loginRes);
  expect(cookie).toStartWith("cortex_admin_session=");

  return { store, app, worker, config, token: minted.token, installId: minted.record.id, cookie };
}

async function mcpPost(
  app: ReturnType<typeof createApp>,
  token: string,
  body: unknown,
  options: { path?: string; headers?: Record<string, string> } = {},
) {
  return app.request(options.path ?? "/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(options.headers ?? {}),
    },
    body: JSON.stringify(body),
  });
}

async function callTool(
  app: ReturnType<typeof createApp>,
  token: string,
  name: string,
  args: Record<string, unknown>,
  path = "/mcp",
) {
  const res = await mcpPost(
    app,
    token,
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    { path },
  );
  const payload = (await res.json()) as {
    result?: {
      content: Array<{ type: string; text: string }>;
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
    };
    error?: { code: number; message: string };
  };
  return { res, payload };
}

// ---------------------------------------------------------------------------
// 1. Probes, transport & MCP protocol negotiation

describe("probes and stateless MCP transport", () => {
  test("GET /health and GET /ready return healthy/ready without auth, and 503 when store fails", async () => {
    const { app, config } = await createHarness();

    const health = await app.request("/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, status: "healthy" });

    const ready = await app.request("/ready");
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ ok: true, status: "ready" });

    const root = await app.request("/");
    expect(root.status).toBe(302);
    expect(root.headers.get("location")).toBe("/app/");

    const brokenStore = {
      kind: "postgres",
      async getDeletionGeneration() {
        throw new Error("connection refused");
      },
    } as unknown as MemoryStore;
    const brokenApp = createApp({ store: brokenStore, config, logger: silentLogger });
    const unready = await brokenApp.request("/ready");
    expect(unready.status).toBe(503);
    expect(await unready.json()).toEqual({ ok: false, status: "unavailable" });
  });

  test("GET /mcp and DELETE /mcp return 405 Method Not Allowed with Allow: POST and no Mcp-Session-Id", async () => {
    const { app } = await createHarness();
    for (const method of ["GET", "DELETE"] as const) {
      const res = await app.request("/mcp", { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
      expect(res.headers.get("mcp-session-id")).toBeNull();
    }
  });

  test("initialize negotiates 2026-07-28 and 2025-11-25, notifications/initialized returns 202, Origin guard blocks evil origins", async () => {
    const { app, token } = await createHarness();

    for (const version of ["2026-07-28", "2025-11-25", "2025-06-18"]) {
      const res = await mcpPost(
        app,
        token,
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: version } },
        { headers: { "MCP-Protocol-Version": version } },
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("mcp-session-id")).toBeNull();
      const body = (await res.json()) as { result: { protocolVersion: string; instructions: string; serverInfo: { name: string } } };
      expect(body.result.protocolVersion).toBe(version);
      expect(body.result.serverInfo.name).toBe("engram");
      expect(body.result.instructions).toContain("<memory-records>");
    }

    const notif = await mcpPost(app, token, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notif.status).toBe(202);

    const batch = await mcpPost(app, token, [
      { jsonrpc: "2.0", id: "p1", method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: "p2", method: "prompts/list" },
    ]);
    expect(batch.status).toBe(200);
    const replies = (await batch.json()) as Array<{ id: string; result: Record<string, unknown> }>;
    expect(replies.map((r) => r.id)).toEqual(["p1", "p2"]);
    expect((replies[1]!.result.prompts as Array<{ name: string }>).map((p) => p.name)).toEqual([
      "session_start",
      "wrap_up",
      "resolve_conflicts",
    ]);

    const evil = await mcpPost(
      app,
      token,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { headers: { Origin: "https://evil.example", Host: "127.0.0.1:8787" } },
    );
    expect(evil.status).toBe(403);
  });

  test("tools/list exposes exact 5 core tools by default and 9 with ?profiles=learning,research", async () => {
    const { app, token } = await createHarness();

    const coreRes = await mcpPost(app, token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const core = (await coreRes.json()) as { result: { tools: Array<{ name: string }> } };
    expect(core.result.tools.map((t) => t.name)).toEqual([
      "memory_context",
      "memory_recall",
      "memory_save",
      "memory_wrap",
      "memory_revise",
    ]);

    const fullRes = await mcpPost(
      app,
      token,
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { path: "/mcp?profiles=learning,research" },
    );
    const full = (await fullRes.json()) as { result: { tools: Array<{ name: string }> } };
    expect(full.result.tools.map((t) => t.name)).toEqual([
      "memory_context",
      "memory_recall",
      "memory_save",
      "memory_wrap",
      "memory_revise",
      "learning_record_attempt",
      "learning_due_reviews",
      "research_add_claim",
      "research_list_claims",
    ]);
  });

  test("prompts/get and resources/read serve system map, profile, project card and pending reviews", async () => {
    const { app } = await createHarness({ seed: true });
    const token = PREVIEW_TOKENS["claude-code"];

    const promptRes = await mcpPost(app, token, {
      jsonrpc: "2.0",
      id: 1,
      method: "prompts/get",
      params: { name: "session_start", arguments: { task: "Check suppression replay" } },
    });
    expect(promptRes.status).toBe(200);
    const promptBody = (await promptRes.json()) as { result: { messages: Array<{ content: { text: string } }> } };
    expect(promptBody.result.messages[0]!.content.text).toContain("memory_context");

    for (const uri of [
      "memory://system/map",
      "memory://profile",
      `memory://project/${PREVIEW_IDS.projects.cortex}/card`,
      "memory://review/pending",
    ]) {
      const res = await mcpPost(app, token, { jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri } });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: { contents: Array<{ uri: string; text: string }> } };
      expect(body.result.contents[0]!.uri).toBe(uri);
      expect(body.result.contents[0]!.text.length).toBeGreaterThan(20);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. End-to-end 5-tool acceptance flow (+ optional profiles)

describe("end-to-end 5-tool acceptance flow", () => {
  test("context -> save -> recall (zero passive reinforcement) -> wrap -> revise (pin/correct/forget + suppression)", async () => {
    const { app, store, token } = await createHarness();

    // 1. memory_context -> signed ctx
    const ctxCall = await callTool(app, token, "memory_context", {
      git_remote: REPO_REMOTE,
      workspace: "personal",
      task: "Implement stateless HTTP server",
      client_session_ref: "sess-e2e-1",
    });
    expect(ctxCall.res.status).toBe(200);
    expect(ctxCall.payload.result?.isError).toBe(false);
    const ctxOut = ctxCall.payload.result!.structuredContent as {
      ctx: string;
      project: { id: string; slug: string; workspace: string };
      briefing: string;
    };
    expect(ctxOut.ctx).toContain(".");
    expect(ctxOut.project.workspace).toBe("personal");
    expect(ctxOut.briefing).toContain("<memory-records>");

    // 2. memory_save: active decision + pending_review preference + secret redaction
    const rawSecret = "sk-proj-1234567890abcdefghij1234567890";
    const saveCall = await callTool(app, token, "memory_save", {
      ctx: ctxOut.ctx,
      client_op_id: "op-save-1",
      items: [
        {
          content: "Cortex MCP server runs stateless Streamable HTTP on Bun and Hono without session maps.",
          context: "Transport architecture decision finalized during server build",
          kind: "decision",
          scope_hint: "project",
          subject: "cortex-server",
          attribute: "http-transport",
          importance: 8,
        },
        {
          content: "User prefers dark-first dashboards with keyboard shortcuts.",
          context: "Explicit UI preference stated during dashboard review",
          kind: "preference",
          scope_hint: "global",
          quote: "Make the dashboard dark-first with keyboard shortcuts.",
        },
        {
          content: `Staging worker deployment notes: the legacy webhook endpoint failed until the operator rotated key ${rawSecret} and redeployed the container cleanly.`,
          context: "Incident postmortem recorded after staging deployment recovery",
          kind: "gotcha",
          scope_hint: "project",
        },
      ],
    });
    expect(saveCall.payload.result?.isError).toBe(false);
    const saved = saveCall.payload.result!.structuredContent as {
      results: Array<{ index: number; id?: string; status: string; reason?: string }>;
    };
    expect(saved.results[0]!.status).toBe("active");
    expect(saved.results[1]!.status).toBe("pending_review");
    expect(saved.results[2]!.status).toBe("active");

    const decisionId = saved.results[0]!.id!;
    const redactedId = saved.results[2]!.id!;
    const storedRedacted = store.state().memories.get(redactedId)!;
    expect(storedRedacted.content).not.toContain(rawSecret);
    expect(storedRedacted.content).toContain("[REDACTED:openai-key]");

    // "general" context rejection
    const generalReject = await callTool(app, token, "memory_save", {
      ctx: ctxOut.ctx,
      client_op_id: "op-save-general",
      items: [
        {
          content: "Never use vague context strings when storing memories.",
          context: "general",
          kind: "fact",
        },
      ],
    });
    expect(generalReject.payload.result?.isError).toBe(true);

    // 3. memory_recall (lookup + recent) — confirm passive recall does NOT inflate reinforcement
    const beforeRecall = store.state().memories.get(decisionId)!;
    expect(beforeRecall.reinforcement_count).toBe(0);
    const initialStability = beforeRecall.stability_days;

    const lookup = await callTool(app, token, "memory_recall", {
      ctx: ctxOut.ctx,
      query: "stateless Streamable HTTP Hono",
      mode: "lookup",
    });
    expect(lookup.payload.result?.isError).toBe(false);
    expect(lookup.payload.result!.content[0]!.text).toContain("<memory-records>");
    const lookupOut = lookup.payload.result!.structuredContent as { items: Array<{ id: string }> };
    expect(lookupOut.items.some((i) => i.id === decisionId)).toBe(true);

    const recent = await callTool(app, token, "memory_recall", {
      ctx: ctxOut.ctx,
      mode: "recent",
    });
    expect(recent.payload.result?.isError).toBe(false);
    const recentOut = recent.payload.result!.structuredContent as { items: Array<{ id: string }> };
    expect(recentOut.items.some((i) => i.id === decisionId)).toBe(true);

    const afterRecall = store.state().memories.get(decisionId)!;
    expect(afterRecall.reinforcement_count).toBe(0);
    expect(afterRecall.stability_days).toBe(initialStability);

    // 4. memory_wrap: reinforces used_ids, flags wrong_ids, creates open loops
    const wrap = await callTool(app, token, "memory_wrap", {
      ctx: ctxOut.ctx,
      client_op_id: "op-wrap-1",
      summary: "Implemented stateless MCP endpoint and verified recall channels.",
      decisions: ["Keep memory_recall lookup strictly zero-LLM."],
      next_steps: ["Wire live smoke test against /health and /mcp"],
      handoff_to: "codex",
      used_ids: [decisionId],
      wrong_ids: [redactedId],
    });
    expect(wrap.payload.result?.isError).toBe(false);
    const wrapOut = wrap.payload.result!.structuredContent as {
      reinforced_count: number;
      flagged_wrong_count: number;
      open_loops_created: number;
    };
    expect(wrapOut.reinforced_count).toBe(1);
    expect(wrapOut.flagged_wrong_count).toBe(1);
    expect(wrapOut.open_loops_created).toBe(1);
    expect(store.state().memories.get(decisionId)!.reinforcement_count).toBe(1);
    expect(store.state().memories.get(decisionId)!.stability_days).toBeGreaterThan(initialStability);

    // 5. memory_revise: pin (forbidden for agent), correct, forget -> recall 0 hits & re-save suppressed
    const pinAttempt = await callTool(app, token, "memory_revise", {
      ctx: ctxOut.ctx,
      id: decisionId,
      action: "pin",
      reason: "Attempt agent self-pin",
    });
    expect(pinAttempt.payload.result?.isError).toBe(true);
    expect((pinAttempt.payload.result?.structuredContent as { code: string }).code).toBe("forbidden");

    const correctedText = "Cortex MCP server runs stateless Streamable HTTP on Bun 1.4 and Hono 4 without session maps.";
    const correctCall = await callTool(app, token, "memory_revise", {
      ctx: ctxOut.ctx,
      id: decisionId,
      action: "correct",
      new_content: correctedText,
      reason: "Include runtime versions",
    });
    expect(correctCall.payload.result?.isError).toBe(false);
    expect(store.state().memories.get(decisionId)!.content).toBe(correctedText);

    const forgetCall = await callTool(app, token, "memory_revise", {
      ctx: ctxOut.ctx,
      id: decisionId,
      action: "forget",
      reason: "Delete superseded transport note permanently",
    });
    expect(forgetCall.payload.result?.isError).toBe(false);
    const forgetOut = forgetCall.payload.result!.structuredContent as {
      status: string;
      deletion_receipt?: { deleted_ids: string[]; deletion_generation: number };
    };
    expect(forgetOut.status).toBe("forgotten");
    expect(forgetOut.deletion_receipt?.deleted_ids).toEqual([decisionId]);

    const afterForget = await callTool(app, token, "memory_recall", {
      ctx: ctxOut.ctx,
      query: "stateless Streamable HTTP Bun Hono",
      mode: "lookup",
    });
    const afterForgetOut = afterForget.payload.result!.structuredContent as { items: Array<{ id: string }> };
    expect(afterForgetOut.items.some((i) => i.id === decisionId)).toBe(false);

    const resaveCall = await callTool(app, token, "memory_save", {
      ctx: ctxOut.ctx,
      client_op_id: "op-resave-forgotten",
      items: [
        {
          content: correctedText,
          context: "Attempting to re-save a forgotten decision",
          kind: "decision",
          scope_hint: "project",
        },
      ],
    });
    const resaveOut = resaveCall.payload.result!.structuredContent as {
      results: Array<{ status: string; reason?: string }>;
    };
    expect(resaveOut.results[0]!.status).toBe("rejected");
    expect(resaveOut.results[0]!.reason).toContain("suppressed");
  });

  test("optional learning & research profile tools work when enabled via ?profiles=learning,research", async () => {
    const { app, token } = await createHarness();
    const path = "/mcp?profiles=learning,research";

    const ctxCall = await callTool(app, token, "memory_context", { git_remote: REPO_REMOTE, workspace: "personal" }, path);
    const ctx = (ctxCall.payload.result!.structuredContent as { ctx: string }).ctx;

    const attempt = await callTool(
      app,
      token,
      "learning_record_attempt",
      { ctx, client_op_id: "learn-1", concept: "postgres-rls", response: "Forgot FORCE ROW LEVEL SECURITY", correct: false },
      path,
    );
    expect(attempt.payload.result?.isError).toBe(false);

    const due = await callTool(app, token, "learning_due_reviews", { ctx, limit: 10 }, path);
    expect(due.payload.result?.isError).toBe(false);
    expect((due.payload.result!.structuredContent as { items: unknown[] }).items).toHaveLength(1);

    const mastery = await callTool(
      app,
      token,
      "learning_record_attempt",
      { ctx, client_op_id: "learn-2", concept: "postgres-rls", response: "Enabled FORCE ROW LEVEL SECURITY", correct: true },
      path,
    );
    expect(mastery.payload.result?.isError).toBe(false);
    const dueAfter = await callTool(app, token, "learning_due_reviews", { ctx, limit: 10 }, path);
    expect((dueAfter.payload.result!.structuredContent as { items: unknown[] }).items).toHaveLength(0);

    const claim = await callTool(
      app,
      token,
      "research_add_claim",
      { ctx, client_op_id: "claim-1", claim: "Weighted RRF improves precision over raw cosine similarity." },
      path,
    );
    expect(claim.payload.result?.isError).toBe(false);

    const listed = await callTool(app, token, "research_list_claims", { ctx, limit: 10 }, path);
    expect(listed.payload.result?.isError).toBe(false);
    expect((listed.payload.result!.structuredContent as { items: unknown[] }).items).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 3. Auth: invalid/revoked Bearer -> 401, quarantined -> 403 on writes, OAuth JWT

describe("MCP authentication and authorization", () => {
  test("missing, unknown, and revoked bearer tokens return 401", async () => {
    const { app, token, installId, cookie } = await createHarness();

    const noAuth = await app.request("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get("www-authenticate")).toContain("Bearer");

    const unknown = await mcpPost(app, "ctx_unknown_token_value_1234567890", { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(unknown.status).toBe(401);

    const revoke = await app.request(`/api/v1/tokens/${installId}/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ quarantine_writes: false }),
    });
    expect(revoke.status).toBe(200);

    const revoked = await mcpPost(app, token, { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(revoked.status).toBe(401);
  });

  test("quarantined install allows reads and rejects all write tools with 403", async () => {
    const { app, store, config, token, installId } = await createHarness();

    const ctxCall = await callTool(app, token, "memory_context", { git_remote: REPO_REMOTE, workspace: "personal" });
    const ctx = (ctxCall.payload.result!.structuredContent as { ctx: string }).ctx;

    await store.quarantineToken(adminAccessContext(config), installId);

    // Reads remain permitted
    const recall = await callTool(app, token, "memory_recall", { ctx, mode: "recent" });
    expect(recall.res.status).toBe(200);
    expect(recall.payload.result?.isError).toBe(false);

    // Every write tool is rejected with HTTP 403
    for (const [name, args, path] of [
      ["memory_save", { ctx, client_op_id: "q1", items: [{ content: "blocked", context: "quarantined write test", kind: "fact" }] }, "/mcp"],
      ["memory_wrap", { ctx, client_op_id: "q2", summary: "blocked wrap" }, "/mcp"],
      ["memory_revise", { ctx, id: "00000000-0000-4000-8000-000000000099", action: "invalidate", reason: "blocked" }, "/mcp"],
      ["learning_record_attempt", { ctx, client_op_id: "q3", concept: "rls", response: "x", correct: true }, "/mcp?profiles=learning"],
      ["research_add_claim", { ctx, client_op_id: "q4", claim: "blocked claim" }, "/mcp?profiles=research"],
    ] as const) {
      const denied = await callTool(app, token, name, args, path);
      expect(denied.res.status).toBe(403);
    }
  });

  test("public OAuth 2.1 JWT bearer verifies signature via JWKS and restricts to read+propose tools", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig" };
    const issuer = "https://auth.example.com";
    const audience = "https://cortex.tailnet.ts.net/mcp";
    const jwksUrl = "https://auth.example.com/.well-known/jwks.json";

    const config = testConfig({
      publicUrl: "https://cortex.tailnet.ts.net",
      oauth: { enabled: true, issuer, audience, jwksUrl },
    });
    const store = new InMemoryStore({ projectKeySecret: config.masterSecret, defaultTenantId: config.defaultTenantId, seed: true });
    const jwks = new JwksVerifier({
      jwksUrl,
      issuer,
      audience,
      fetch: (async () => new Response(JSON.stringify({ keys: [jwk] }), { headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch,
    });
    const authenticate = createMcpAuthenticator({ store, config, jwks });
    const app = createApp({ store, config, authenticate, logger: silentLogger });

    const now = Math.floor(Date.now() / 1000);
    const head = Buffer.from(JSON.stringify({ alg: "EdDSA", kid: "k1", typ: "JWT" })).toString("base64url");
    const claims = Buffer.from(
      JSON.stringify({ iss: issuer, aud: audience, sub: "mobile-user", exp: now + 300, cortex_workspaces: ["personal"] }),
    ).toString("base64url");
    const sig = sign(null, Buffer.from(`${head}.${claims}`), privateKey).toString("base64url");
    const jwt = `${head}.${claims}.${sig}`;

    const wellKnown = await app.request("/.well-known/oauth-protected-resource");
    expect(wellKnown.status).toBe(200);

    const recall = await callTool(app, jwt, "memory_recall", { mode: "recent", workspace: "personal" });
    expect(recall.res.status).toBe(200);

    const wrap = await callTool(app, jwt, "memory_wrap", { client_op_id: "oauth-1", summary: "Should be forbidden" });
    expect(wrap.res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// 4. Admin REST API (/api/v1/*)

describe("admin REST API", () => {
  test("auth lifecycle: unauthorized 401, login cookie, /auth/me, X-Cortex-Admin-Token, logout, and rate limit", async () => {
    const { app, cookie } = await createHarness();

    expect((await app.request("/api/v1/overview")).status).toBe(401);

    const meAnon = await (await app.request("/api/v1/auth/me")).json();
    expect(meAnon).toMatchObject({ authenticated: false, storage_mode: "memory-store" });

    const meCookie = await (await app.request("/api/v1/auth/me", { headers: { Cookie: cookie } })).json();
    expect(meCookie).toMatchObject({ authenticated: true, storage_mode: "memory-store" });

    const viaHeader = await app.request("/api/v1/overview", { headers: { "X-Cortex-Admin-Token": ADMIN_PASSWORD } });
    expect(viaHeader.status).toBe(200);

    const logout = await app.request("/api/v1/auth/logout", { method: "POST", headers: { Cookie: cookie } });
    expect(logout.status).toBe(200);
    // Revoked session nonce can no longer authenticate even if replayed
    expect((await app.request("/api/v1/overview", { headers: { Cookie: cookie } })).status).toBe(401);

    // Rate limiting after 10 bad login attempts
    let lastStatus = 0;
    for (let i = 0; i < 11; i++) {
      const res = await app.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "wrong-password" }),
      });
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });

  test("covers overview, memories CRUD, reviews (+telemetry), conflicts, graph, cards, projects, tokens, forget, suppressions, setup snippets, worker & settings", async () => {
    const { app, cookie } = await createHarness({ seed: true });
    const auth = { Cookie: cookie, "Content-Type": "application/json" };

    // Overview
    const overview = (await (await app.request("/api/v1/overview", { headers: { Cookie: cookie } })).json()) as {
      counts: { active: number; pending_review: number; conflicts: number };
      budget: { cap_usd: number };
    };
    expect(overview.counts.active).toBeGreaterThan(0);
    expect(overview.counts.pending_review).toBeGreaterThan(0);
    expect(overview.counts.conflicts).toBeGreaterThan(0);

    // Memories: list, create human memory, detail, patch, expected_version 409, supersede
    const listed = (await (await app.request("/api/v1/memories?limit=5", { headers: { Cookie: cookie } })).json()) as {
      items: Array<{ id: string }>;
      total: number;
    };
    expect(listed.items.length).toBeGreaterThan(0);

    const createRes = await app.request("/api/v1/memories", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        content: "Always run bun test before merging server changes.",
        context: "Operator workflow rule created in dashboard",
        scope: "global",
        tier: "procedural",
        kind: "procedure",
        workspace: "personal",
        importance: 9,
        pinned: true,
        is_user_rule: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; version: number; pinned: boolean; trust: string };
    expect(created.trust).toBe("human");
    expect(created.pinned).toBe(true);

    const detail = (await (await app.request(`/api/v1/memories/${created.id}`, { headers: { Cookie: cookie } })).json()) as {
      memory: { id: string };
      versions: unknown[];
      events: unknown[];
    };
    expect(detail.memory.id).toBe(created.id);
    expect(detail.events.length).toBeGreaterThan(0);

    const patched = (await (
      await app.request(`/api/v1/memories/${created.id}`, {
        method: "PATCH",
        headers: auth,
        body: JSON.stringify({ importance: 10, expected_version: created.version }),
      })
    ).json()) as { version: number; importance: number };
    expect(patched.importance).toBe(10);

    const stalePatch = await app.request(`/api/v1/memories/${created.id}`, {
      method: "PATCH",
      headers: auth,
      body: JSON.stringify({ importance: 3, expected_version: 999 }),
    });
    expect(stalePatch.status).toBe(409);

    const superseded = (await (
      await app.request(`/api/v1/memories/${created.id}/supersede`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          new_content: "Always run bun run typecheck and bun test before merging server changes.",
          reason: "Include typecheck step",
        }),
      })
    ).json()) as { old_id: string; new_memory: { id: string } };
    expect(superseded.old_id).toBe(created.id);
    expect(superseded.new_memory.id).not.toBe(created.id);

    // Reviews: resolve logs training telemetry
    const settingsBefore = (await (await app.request("/api/v1/settings", { headers: { Cookie: cookie } })).json()) as {
      telemetry_count: number;
    };
    const reviews = (await (await app.request("/api/v1/reviews?state=open", { headers: { Cookie: cookie } })).json()) as {
      items: Array<{ id: string }>;
    };
    expect(reviews.items.length).toBeGreaterThan(0);
    const resolveReview = await app.request(`/api/v1/reviews/${reviews.items[0]!.id}/resolve`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ decision: "approve", note: "Looks accurate" }),
    });
    expect(resolveReview.status).toBe(200);
    const settingsAfter = (await (await app.request("/api/v1/settings", { headers: { Cookie: cookie } })).json()) as {
      telemetry_count: number;
    };
    expect(settingsAfter.telemetry_count).toBe(settingsBefore.telemetry_count + 1);

    // Conflicts: list + resolve
    const conflicts = (await (await app.request("/api/v1/conflicts?state=open", { headers: { Cookie: cookie } })).json()) as {
      items: Array<{ id: string }>;
    };
    expect(conflicts.items.length).toBeGreaterThan(0);
    const resolveConflict = await app.request(`/api/v1/conflicts/${conflicts.items[0]!.id}/resolve`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ action: "keep_a", note: "Verified in config" }),
    });
    expect(resolveConflict.status).toBe(200);

    // Graph & Mental Model Cards
    const graph = (await (await app.request("/api/v1/graph?limit=20", { headers: { Cookie: cookie } })).json()) as {
      nodes: unknown[];
      edges: unknown[];
    };
    expect(graph.nodes.length).toBeGreaterThan(0);

    const cards = (await (await app.request("/api/v1/cards", { headers: { Cookie: cookie } })).json()) as {
      items: Array<{ id: string }>;
    };
    expect(cards.items.length).toBeGreaterThan(0);
    const refreshedCard = await app.request(`/api/v1/cards/${cards.items[0]!.id}/refresh`, {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(refreshedCard.status).toBe(200);

    // Projects & Tokens
    const projRes = await app.request("/api/v1/projects", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ name: "Orbit API", workspace: "personal", git_remote: "https://github.com/acme/orbit.git" }),
    });
    expect(projRes.status).toBe(201);
    const projects = (await (await app.request("/api/v1/projects", { headers: { Cookie: cookie } })).json()) as { items: unknown[] };
    expect(projects.items.length).toBeGreaterThan(0);

    const mintRes = await app.request("/api/v1/tokens", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        label: "Cursor Laptop",
        agent_kind: "cursor",
        machine_name: "win-11",
        trust_level: "observed",
        max_write_scope: "project",
        allowed_workspaces: ["personal"],
      }),
    });
    expect(mintRes.status).toBe(201);
    const minted = (await mintRes.json()) as { token: string; record: { id: string } };
    expect(minted.token).toStartWith("ctx_");
    expect((await mcpPost(app, minted.token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(200);

    const revokeRes = await app.request(`/api/v1/tokens/${minted.record.id}/revoke`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ quarantine_writes: true }),
    });
    expect(revokeRes.status).toBe(200);
    expect((await mcpPost(app, minted.token, { jsonrpc: "2.0", id: 2, method: "ping" })).status).toBe(401);

    // Setup snippets
    const snippets = (await (await app.request("/api/v1/setup/snippets", { headers: { Cookie: cookie } })).json()) as {
      mcp_url: string;
      server_url: string;
      url: string;
      snippets: Array<{ key: string; mcpConfig: string }>;
      universal_rules: string;
    };
    expect(snippets.mcp_url).toBe("https://cortex.tailnet.ts.net/mcp");
    expect(snippets.url).toBe(snippets.mcp_url);
    expect(snippets.snippets.map((s) => s.key)).toEqual([
      "claude-code",
      "codex",
      "cursor",
      "opencode",
      "gemini-cli",
      "antigravity",
    ]);
    expect(snippets.universal_rules).toContain("memory_context");

    // Forget preview + execute (confirm required) + suppressions + replay
    const preview = (await (
      await app.request("/api/v1/forget/preview", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ ids: [superseded.new_memory.id] }),
      })
    ).json()) as { candidates: Array<{ id: string }> };
    expect(preview.candidates.map((c) => c.id)).toEqual([superseded.new_memory.id]);

    const unconfirmed = await app.request("/api/v1/forget/execute", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ ids: [superseded.new_memory.id], reason: "Missing confirm" }),
    });
    expect(unconfirmed.status).toBe(400);

    const executed = (await (
      await app.request("/api/v1/forget/execute", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ ids: [superseded.new_memory.id], reason: "Cleanup test record", purge_sources: true, confirm: true }),
      })
    ).json()) as { deleted_ids: string[]; deletion_generation: number };
    expect(executed.deleted_ids).toEqual([superseded.new_memory.id]);

    const suppressions = (await (await app.request("/api/v1/suppressions", { headers: { Cookie: cookie } })).json()) as {
      items: unknown[];
      deletion_generation: number;
      ledger: unknown[];
    };
    expect(suppressions.deletion_generation).toBeGreaterThanOrEqual(executed.deletion_generation);
    expect(suppressions.items.length).toBeGreaterThan(0);

    const replay = (await (
      await app.request("/api/v1/suppressions/replay", { method: "POST", headers: { Cookie: cookie } })
    ).json()) as { ok: boolean; re_suppressed_count: number };
    expect(replay.ok).toBe(true);
    expect(replay.re_suppressed_count).toBe(0);

    // Worker consolidation & Settings GET/PATCH
    const consolidated = (await (
      await app.request("/api/v1/worker/consolidate", { method: "POST", headers: { Cookie: cookie } })
    ).json()) as { ok: boolean; cards_refreshed: number };
    expect(consolidated.ok).toBe(true);
    expect(consolidated.cards_refreshed).toBeGreaterThan(0);

    const updatedSettings = (await (
      await app.request("/api/v1/settings", {
        method: "PATCH",
        headers: auth,
        body: JSON.stringify({ daily_cost_cap_usd: 1.25, reranker_mode: "bm25-only" }),
      })
    ).json()) as { daily_cost_cap_usd: number; reranker_mode: string };
    expect(updatedSettings.daily_cost_cap_usd).toBe(1.25);
    expect(updatedSettings.reranker_mode).toBe("bm25-only");
  });
});

// ---------------------------------------------------------------------------
// 5. LLM budget-guarded synthesis, worker embeddings/entities & 1-way vault sync

describe("LLM synthesis, consolidation worker and vault projection", () => {
  test("memory_recall(mode=synthesize) and worker embed/extract respect budget and settle usage", async () => {
    let extractionCalls = 0;
    const models: string[] = [];
    const unitVector = Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0));
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/embeddings")) {
        const body = JSON.parse(String(init?.body)) as { input: string[] };
        return new Response(
          JSON.stringify({
            data: body.input.map((_, index) => ({ index, embedding: unitVector })),
            usage: { prompt_tokens: body.input.length * 12, total_tokens: body.input.length * 12 },
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      const req = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ role: string; content: string }> };
      models.push(req.model);
      const sys = req.messages[0]?.content ?? "";
      const user = req.messages[1]?.content ?? "";
      if (sys.includes("Extract named entities")) {
        if (++extractionCalls === 1) return new Response("model_not_found", { status: 404 });
        const ids = [...user.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]!);
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    memories: ids.map((id) => ({
                      id,
                      entities: [{ name: "Hono", type: "tool", description: "HTTP router" }],
                      edges: [],
                    })),
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 50, completion_tokens: 30 },
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      if (sys.includes("mental-model card")) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ summary: "Concise card summary from live cited records." }) } }],
            usage: { prompt_tokens: 40, completion_tokens: 15 },
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      const firstId = /"id":"([^"]+)"/.exec(user)?.[1] ?? "";
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  answer: "The server uses Hono for stateless HTTP routing.",
                  cited_ids: [firstId, "hallucinated-id-filtered-out"],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 60, completion_tokens: 20 },
        }),
        { headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const { app, store, worker, token, config } = await createHarness({ openaiApiKey: "sk-test-fake-key", extractionModel: "gpt-6-luna", fetch: mockFetch });
    const ctxCall = await callTool(app, token, "memory_context", { git_remote: REPO_REMOTE, workspace: "personal" });
    const ctx = (ctxCall.payload.result!.structuredContent as { ctx: string }).ctx;

    const saved = await callTool(app, token, "memory_save", {
      ctx,
      client_op_id: "op-llm-1",
      items: [
        {
          content: "The Cortex HTTP server uses Hono for routing and middleware.",
          context: "HTTP framework selection recorded during implementation",
          kind: "decision",
        },
      ],
    });
    const memId = ((saved.payload.result!.structuredContent as { results: Array<{ id: string }> }).results[0]!).id;

    // A failed extraction must retry even after the embedding has been saved.
    const failed = await worker.runConsolidationPass(config.defaultTenantId);
    expect(failed.embedded).toBe(1);
    expect(failed.entities_extracted).toBe(0);
    expect(failed.skipped.join(" ")).toContain("HTTP 404");
    const pass = await worker.runConsolidationPass(config.defaultTenantId);
    expect(pass.embedded).toBe(0);
    expect(pass.entities_extracted).toBe(1);
    expect(pass.cards_refreshed).toBeGreaterThanOrEqual(1);
    await worker.runConsolidationPass(config.defaultTenantId);
    expect(extractionCalls).toBe(2);
    expect(models.filter((model) => model === "gpt-6-luna")).toHaveLength(2);
    expect(models).toContain(config.llmModel);

    // Synthesize filters out hallucinated citations
    const synth = await callTool(app, token, "memory_recall", {
      ctx,
      query: "What HTTP framework does Cortex use?",
      mode: "synthesize",
    });
    expect(synth.payload.result?.isError).toBe(false);
    const synthOut = synth.payload.result!.structuredContent as { synthesis?: { answer: string; cited_ids: string[] } };
    expect(synthOut.synthesis?.answer).toContain("Hono");
    expect(synthOut.synthesis?.cited_ids).toEqual([memId]);

    const usage = await store.getUsageToday(config.defaultTenantId);
    expect(usage.tokens).toBeGreaterThan(0);
    expect(usage.cost_usd).toBeGreaterThan(0);
  });

  test("1-way vault projection writes Markdown on upsert and deletes file when forgotten", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cortex-vault-test-"));
    try {
      const { store, worker, config } = await createHarness({ vaultLocalDir: dir });
      const admin = adminAccessContext(config);

      const created = await store.createHumanMemory(admin, {
        content: "Supabase Mumbai ap-south-1 hosts the primary Postgres 17 database.",
        context: "Production hosting decision for Cortex MCP",
        scope: "global",
        tier: "semantic",
        kind: "decision",
        workspace: "personal",
        importance: 8,
        pinned: false,
        is_user_rule: false,
      });

      const pass1 = await worker.runConsolidationPass(config.defaultTenantId);
      expect(pass1.vault_synced).toBeGreaterThanOrEqual(1);
      const notePath = join(dir, "90-Memory", "personal", `${created.id}.md`);
      expect(existsSync(notePath)).toBe(true);
      const md = await readFile(notePath, "utf8");
      expect(md).toContain("Supabase Mumbai ap-south-1");

      await store.forget(admin, [created.id], "Remove hosting detail");
      const pass2 = await worker.runConsolidationPass(config.defaultTenantId);
      expect(pass2.vault_synced).toBeGreaterThanOrEqual(1);
      expect(existsSync(notePath)).toBe(false);

      // Verify path traversal safety in VaultProjector
      const projector = new VaultProjector(dir, null, silentLogger);
      const handled = await projector.apply([
        {
          id: "unsafe-1",
          tenant_id: config.defaultTenantId,
          memory_id: null,
          operation: "delete",
          path: "../../escape.md",
          created_at: new Date().toISOString(),
          memory: null,
        },
      ]);
      expect(handled).toEqual(["unsafe-1"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
