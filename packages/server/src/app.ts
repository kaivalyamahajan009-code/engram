import { stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { Hono } from "hono";
import type { Handler } from "hono";
import { createCtxSigner } from "@cortex/kernel";
import type { MemoryStore } from "@cortex/db";
import { createApiRoutes } from "./api";
import { AdminAuth, createMcpAuthenticator } from "./auth";
import type { McpAuthenticator } from "./auth";
import type { CortexConfig } from "./config";
import { createErrorHandler } from "./errors";
import { createLlmClient } from "./llm";
import type { LlmClient } from "./llm";
import { createLogger } from "./log";
import type { Logger } from "./log";
import { createMcpRoutes } from "./mcp";
import type { CtxSigner } from "./mcp";
import { CortexWorker } from "./worker";

export interface AppDeps {
  store: MemoryStore;
  config: CortexConfig;
  llm?: LlmClient;
  worker?: CortexWorker;
  ctxSigner?: CtxSigner;
  logger?: Logger;
  /** Overrides MCP bearer authentication (tests, custom identity providers). */
  authenticate?: McpAuthenticator;
}

/** Serves the built dashboard under `/app/`, falling back to `index.html` for client-side routes. */
function dashboardHandler(dir: string | null): Handler {
  const root = dir ? resolve(dir) : null;
  return async (c) => {
    if (!root) return c.text("Dashboard is not built. Run `bun run build:dashboard`.", 404);
    let relative: string;
    try {
      relative = decodeURIComponent(c.req.path.replace(/^\/app\/?/, ""));
    } catch {
      return c.text("Bad request", 400);
    }
    const target = resolve(root, relative || "index.html");
    if (target !== root && !target.startsWith(root + sep)) return c.text("Not found", 404);
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) {
      if (extname(relative)) return c.text("Not found", 404);
      return new Response(Bun.file(resolve(root, "index.html")), {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" },
      });
    }
    const file = Bun.file(target);
    return new Response(file, {
      headers: {
        "Content-Type": file.type,
        "Cache-Control": relative.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      },
    });
  };
}

/** Builds the Engram HTTP app. Every collaborator is injectable, so tests drive it with `app.request()`. */
export function createApp(deps: AppDeps): Hono {
  const { store, config } = deps;
  const logger = deps.logger ?? createLogger(config.logLevel);
  const llm = deps.llm ?? createLlmClient({ store, config, logger });
  const worker = deps.worker ?? new CortexWorker({ store, config, llm, logger });
  const signer = deps.ctxSigner ?? createCtxSigner(config.ctxSigningKey);
  const authenticate = deps.authenticate ?? createMcpAuthenticator({ store, config });
  const adminAuth = new AdminAuth(config);

  const app = new Hono();
  app.onError(createErrorHandler(logger));
  app.notFound((c) =>
    c.req.path.startsWith("/api/") ? c.json({ error: "Not found", code: "not_found" }, 404) : c.text("Not found", 404),
  );
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    if (c.req.path.startsWith("/app")) c.header("X-Frame-Options", "DENY");
  });

  app.get("/health", (c) => c.json({ ok: true, status: "healthy" }));
  app.get("/ready", async (c) => {
    try {
      await store.getDeletionGeneration(config.defaultTenantId);
      return c.json({ ok: true, status: "ready" });
    } catch (error) {
      logger.warn("ready.store_unavailable", { error: error instanceof Error ? error.message : String(error) });
      return c.json({ ok: false, status: "unavailable" }, 503);
    }
  });

  app.route("/mcp", createMcpRoutes({ store, config, llm, signer, authenticate, logger }));
  const api = createApiRoutes({ store, config, adminAuth, worker, llm });
  api.onError(createErrorHandler(logger));
  app.route("/api/v1", api);

  if (config.oauth.enabled && config.publicUrl)
    app.get("/.well-known/oauth-protected-resource", (c) =>
      c.json({
        resource: `${config.publicUrl}/mcp`,
        authorization_servers: [config.oauth.issuer],
        bearer_methods_supported: ["header"],
        scopes_supported: ["memory:read", "memory:propose"],
      }),
    );

  app.get("/", (c) => c.redirect("/app/", 302));
  app.get("/app", (c) => c.redirect("/app/", 302));
  app.get("/app/*", dashboardHandler(config.dashboardDir));
  return app;
}

export { loadConfig, testConfig } from "./config";
export type { CortexConfig } from "./config";
export { CortexWorker } from "./worker";
export { createLlmClient } from "./llm";
export { adminAccessContext } from "./auth";
