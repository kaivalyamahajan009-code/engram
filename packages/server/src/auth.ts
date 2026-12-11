import { constants, createHash, createPublicKey, randomBytes, timingSafeEqual, verify as verifySignature } from "node:crypto";
import type { JsonWebKey, KeyObject } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { hashApiToken, hmacSha256 } from "@cortex/kernel";
import type { AccessContext } from "@cortex/kernel";
import type { AuthenticatedInstall, MemoryStore } from "@cortex/db";
import type { CortexConfig } from "./config";

export const ADMIN_COOKIE = "cortex_admin_session";
export const ADMIN_HEADER = "x-cortex-admin-token";
const SESSION_TTL_SECONDS = 12 * 3600;

/** MCP tools that mutate memory; quarantined installs and OAuth clients may not call them. */
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  "memory_save",
  "memory_wrap",
  "memory_revise",
  "learning_record_attempt",
  "research_add_claim",
]);

/** Public OAuth clients may read and propose session-scoped memories, nothing more. */
const OAUTH_TOOLS: ReadonlySet<string> = new Set([
  "memory_context",
  "memory_recall",
  "memory_save",
  "learning_due_reviews",
  "research_list_claims",
]);

export function constantTimeEqual(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();
  return timingSafeEqual(digest(a), digest(b)) && a.length === b.length;
}

/** The dashboard principal: a human admin across every workspace, unbound to a project. */
export function adminAccessContext(
  config: Pick<CortexConfig, "defaultTenantId" | "defaultUserId">,
  tenantId = config.defaultTenantId,
): AccessContext {
  return {
    tenantId,
    principalId: config.defaultUserId,
    userId: config.defaultUserId,
    agentInstallId: null,
    agentKind: "custom",
    trustLevel: "human",
    maxWriteScope: "global",
    allowedWorkspaces: ["*"],
    workspace: "default",
    projectId: null,
    projectIsolated: false,
    sessionId: null,
    isHumanAdmin: true,
  };
}

export function isSecureRequest(c: Context): boolean {
  if (new URL(c.req.url).protocol === "https:") return true;
  return c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() === "https";
}

export function clientIp(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
  }
  const server = c.env as { requestIP?: (req: Request) => { address: string } | null } | undefined;
  try {
    return server?.requestIP?.(c.req.raw)?.address ?? "unknown";
  } catch {
    return "unknown";
  }
}

// ---------------------------------------------------------------------------
// Login rate limiting

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records an attempt, or reports how long to wait when the window is full. */
  attempt(key: string): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0]! + this.windowMs - now) / 1000)) };
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000)
      for (const [k, times] of this.hits) if (!times.some((t) => t > now - this.windowMs)) this.hits.delete(k);
    return { allowed: true };
  }

  reset(key: string): void {
    this.hits.delete(key);
  }
}

// ---------------------------------------------------------------------------
// Admin sessions

interface SessionClaims {
  sub: string;
  exp: number;
  nonce: string;
}

export class AdminAuth {
  /** Machine credential for `X-Cortex-Admin-Token`, derived from the master secret. */
  readonly apiToken: string;
  readonly limiter = new SlidingWindowLimiter(10, 5 * 60_000);
  private readonly sessionKey: string;
  private readonly revoked = new Map<string, number>();

  constructor(private readonly config: CortexConfig) {
    this.sessionKey = hmacSha256(config.masterSecret, "cortex:admin-session");
    this.apiToken = "cta_" + hmacSha256(config.masterSecret, "cortex:admin-api-token");
  }

  get loginEnabled(): boolean {
    return !!this.config.adminPassword;
  }

  verifyPassword(password: unknown): boolean {
    const expected = this.config.adminPassword;
    return !!expected && typeof password === "string" && constantTimeEqual(password, expected);
  }

  startSession(c: Context): void {
    const claims: SessionClaims = {
      sub: this.config.defaultUserId,
      exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
      nonce: randomBytes(16).toString("base64url"),
    };
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    setCookie(c, ADMIN_COOKIE, `${body}.${this.sign(body)}`, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/",
      secure: isSecureRequest(c),
      maxAge: SESSION_TTL_SECONDS,
    });
  }

  endSession(c: Context): void {
    const claims = this.readSession(getCookie(c, ADMIN_COOKIE));
    if (claims) this.revoked.set(claims.nonce, claims.exp);
    deleteCookie(c, ADMIN_COOKIE, { path: "/", httpOnly: true, sameSite: "Strict", secure: isSecureRequest(c) });
  }

  /** The admin context for a valid session cookie or admin token header, else `null`. */
  authenticate(c: Context): AccessContext | null {
    const header = c.req.header(ADMIN_HEADER);
    if (header) {
      const valid =
        constantTimeEqual(header, this.apiToken) ||
        (!!this.config.adminPassword && constantTimeEqual(header, this.config.adminPassword));
      return valid ? adminAccessContext(this.config) : null;
    }
    return this.readSession(getCookie(c, ADMIN_COOKIE)) ? adminAccessContext(this.config) : null;
  }

  private sign(body: string): string {
    return hmacSha256(this.sessionKey, body);
  }

  private readSession(value: string | undefined): SessionClaims | null {
    if (!value || value.length > 1024) return null;
    const [body, signature, extra] = value.split(".");
    if (!body || !signature || extra !== undefined || !constantTimeEqual(signature, this.sign(body))) return null;
    let claims: SessionClaims;
    try {
      claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionClaims;
    } catch {
      return null;
    }
    const now = Math.floor(Date.now() / 1000);
    if (typeof claims.exp !== "number" || claims.exp <= now || typeof claims.nonce !== "string") return null;
    for (const [nonce, exp] of this.revoked) if (exp <= now) this.revoked.delete(nonce);
    return this.revoked.has(claims.nonce) ? null : claims;
  }
}

export type AdminEnv = { Variables: { admin: AccessContext } };

export function requireAdmin(auth: AdminAuth): MiddlewareHandler<AdminEnv> {
  return async (c, next) => {
    const admin = auth.authenticate(c);
    if (!admin) return c.json({ error: "Unauthorized", code: "unauthorized" }, 401);
    c.set("admin", admin);
    await next();
  };
}

// ---------------------------------------------------------------------------
// Public OAuth 2.1 bearer tokens (JWKS-verified JWTs)

interface JwtClaims {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  exp?: unknown;
  nbf?: unknown;
  cortex_workspaces?: unknown;
}

type Algorithm = { hash: string | null; kty: string; pss?: boolean; ieee?: boolean };
const ALGORITHMS: Record<string, Algorithm> = {
  RS256: { hash: "sha256", kty: "RSA" },
  RS384: { hash: "sha384", kty: "RSA" },
  RS512: { hash: "sha512", kty: "RSA" },
  PS256: { hash: "sha256", kty: "RSA", pss: true },
  ES256: { hash: "sha256", kty: "EC", ieee: true },
  ES384: { hash: "sha384", kty: "EC", ieee: true },
  EdDSA: { hash: null, kty: "OKP" },
};
const CLOCK_SKEW_SECONDS = 60;

export class JwksVerifier {
  private keys = new Map<string, { key: KeyObject; kty: string }>();
  private fetchedAt = 0;

  constructor(
    private readonly options: { jwksUrl: string; issuer: string; audience: string; fetch?: typeof fetch },
  ) {}

  async verify(token: string): Promise<{ sub: string; workspaces: string[] }> {
    const [head, payload, signature, extra] = token.split(".");
    if (!head || !payload || !signature || extra !== undefined) throw new Error("Malformed JWT");
    const header = JSON.parse(Buffer.from(head, "base64url").toString("utf8")) as { alg?: string; kid?: string };
    const alg = header.alg ? ALGORITHMS[header.alg] : undefined;
    if (!alg) throw new Error("Unsupported JWT algorithm");
    const key = await this.key(header.kid ?? "", alg.kty);
    const valid = verifySignature(
      alg.hash,
      Buffer.from(`${head}.${payload}`),
      {
        key,
        ...(alg.pss ? { padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST } : {}),
        ...(alg.ieee ? { dsaEncoding: "ieee-p1363" as const } : {}),
      },
      Buffer.from(signature, "base64url"),
    );
    if (!valid) throw new Error("Invalid JWT signature");
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as JwtClaims;
    const now = Math.floor(Date.now() / 1000);
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== this.options.issuer) throw new Error("Unexpected issuer");
    if (!audiences.includes(this.options.audience)) throw new Error("Unexpected audience");
    if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SECONDS <= now) throw new Error("Expired JWT");
    if (typeof claims.nbf === "number" && claims.nbf - CLOCK_SKEW_SECONDS > now) throw new Error("JWT not yet valid");
    if (typeof claims.sub !== "string" || !claims.sub) throw new Error("JWT subject required");
    const workspaces = Array.isArray(claims.cortex_workspaces)
      ? claims.cortex_workspaces.filter((w): w is string => typeof w === "string" && /^[\w.-]{1,64}$/.test(w))
      : [];
    return { sub: claims.sub, workspaces: workspaces.length ? workspaces : ["default"] };
  }

  private async key(kid: string, kty: string): Promise<KeyObject> {
    const cached = () => {
      const entry = kid ? this.keys.get(kid) : [...this.keys.values()].find((k) => k.kty === kty);
      return entry && entry.kty === kty ? entry.key : undefined;
    };
    const fresh = Date.now() - this.fetchedAt < 10 * 60_000;
    const hit = fresh ? cached() : undefined;
    if (hit) return hit;
    if (Date.now() - this.fetchedAt > 30_000 || !fresh) await this.refresh();
    const key = cached();
    if (!key) throw new Error("Unknown JWT signing key");
    return key;
  }

  private async refresh(): Promise<void> {
    const res = await (this.options.fetch ?? fetch)(this.options.jwksUrl, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`JWKS fetch failed: HTTP ${res.status}`);
    const body = (await res.json()) as { keys?: Array<JsonWebKey & { kid?: string; use?: string }> };
    const keys = new Map<string, { key: KeyObject; kty: string }>();
    for (const [i, jwk] of (body.keys ?? []).entries()) {
      if (jwk.use && jwk.use !== "sig") continue;
      try {
        keys.set(jwk.kid ?? `#${i}`, { key: createPublicKey({ key: jwk, format: "jwk" }), kty: String(jwk.kty) });
      } catch {
        // Skip keys this runtime cannot import.
      }
    }
    this.keys = keys;
    this.fetchedAt = Date.now();
  }
}

// ---------------------------------------------------------------------------
// MCP bearer authentication

export interface McpPrincipal {
  kind: "install" | "oauth";
  /** Server-authenticated context, not yet bound to a project or session. */
  base: AccessContext;
  quarantined: boolean;
  /** Tool names this principal may call; `null` permits every exposed tool. */
  allowedTools: ReadonlySet<string> | null;
}

export type McpAuthResult = { ok: true; principal: McpPrincipal } | { ok: false; status: 401 | 403; message: string };
export type McpAuthenticator = (authorization: string | undefined) => Promise<McpAuthResult>;

function installContext(install: AuthenticatedInstall): AccessContext {
  const workspaces = install.allowed_workspaces.length ? install.allowed_workspaces : ["default"];
  return {
    tenantId: install.tenant_id,
    principalId: install.id,
    userId: null,
    agentInstallId: install.id,
    agentKind: install.agent_kind,
    trustLevel: install.trust_level,
    maxWriteScope: install.max_write_scope,
    allowedWorkspaces: workspaces,
    workspace: workspaces.find((w) => w !== "*") ?? "default",
    projectId: null,
    projectIsolated: true,
    sessionId: null,
    isHumanAdmin: false,
  };
}

export function createMcpAuthenticator(deps: {
  store: MemoryStore;
  config: CortexConfig;
  jwks?: JwksVerifier | null;
}): McpAuthenticator {
  const { store, config } = deps;
  const jwks =
    deps.jwks !== undefined
      ? deps.jwks
      : config.oauth.enabled && config.oauth.jwksUrl && config.oauth.issuer && config.oauth.audience
        ? new JwksVerifier({ jwksUrl: config.oauth.jwksUrl, issuer: config.oauth.issuer, audience: config.oauth.audience })
        : null;
  const unauthorized = (message: string): McpAuthResult => ({ ok: false, status: 401, message });

  return async (authorization) => {
    const token = /^Bearer\s+(\S+)\s*$/i.exec(authorization ?? "")?.[1];
    if (!token) return unauthorized("Missing bearer token");
    if (token.startsWith("ctx_")) {
      const auth = await store.authenticateInstall(hashApiToken(token));
      if (!auth) return unauthorized("Invalid or revoked token");
      const quarantined = auth.status === "quarantined";
      if (quarantined && !config.quarantineAllowReads)
        return { ok: false, status: 403, message: "This install is quarantined" };
      return { ok: true, principal: { kind: "install", base: installContext(auth.install), quarantined, allowedTools: null } };
    }
    if (jwks && token.split(".").length === 3) {
      try {
        const { sub, workspaces } = await jwks.verify(token);
        const base: AccessContext = {
          tenantId: config.defaultTenantId,
          principalId: `oauth:${sub}`,
          userId: null,
          agentInstallId: null,
          agentKind: "custom",
          trustLevel: "external",
          maxWriteScope: "session",
          allowedWorkspaces: workspaces,
          workspace: workspaces[0]!,
          projectId: null,
          projectIsolated: true,
          sessionId: null,
          isHumanAdmin: false,
        };
        return { ok: true, principal: { kind: "oauth", base, quarantined: false, allowedTools: OAUTH_TOOLS } };
      } catch {
        return unauthorized("Invalid OAuth access token");
      }
    }
    return unauthorized("Invalid bearer token");
  };
}
