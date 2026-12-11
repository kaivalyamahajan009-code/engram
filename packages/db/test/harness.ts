import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite/vector";
import { hashApiToken } from "@cortex/kernel";
import type { AccessContext, AgentKind, ScopeKind, TrustLevel } from "@cortex/kernel";
import { InMemoryStore } from "../src/memory-store";
import { runMigrations } from "../src/migrate";
import { PgMemoryStore } from "../src/pg-store";
import { pgliteDriver } from "../src/client";
import type { AuthenticatedInstall, ContextBriefing, MemoryStore } from "../src";

export const TENANT = "00000000-0000-4000-8000-000000000001";

export interface AgentOptions {
  agent?: AgentKind;
  trust?: Exclude<TrustLevel, "human">;
  maxScope?: ScopeKind;
  workspaces?: string[];
  workspace?: string;
  remote?: string;
  project?: string;
  sessionRef?: string;
}

export interface AgentHandle {
  ctx: AccessContext;
  base: AccessContext;
  token: string;
  installId: string;
  briefing: ContextBriefing;
  /** Opens another session of the same install in the same project. */
  session(ref: string): Promise<AccessContext>;
}

export interface Harness {
  name: "memory" | "postgres";
  store: MemoryStore;
  admin: AccessContext;
  clock: { offset: number; now(): number };
  agent(options?: AgentOptions): Promise<AgentHandle>;
  /** A fresh store over the same data (a restart for PostgreSQL). */
  reopen(): Promise<MemoryStore>;
  unique(prefix?: string): string;
  close(): Promise<void>;
  pg?: PGlite;
}

export const adminContext = (tenantId = TENANT): AccessContext => ({
  tenantId,
  principalId: "admin",
  userId: null,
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
});

export function installContext(install: AuthenticatedInstall, workspace: string): AccessContext {
  return {
    tenantId: install.tenant_id,
    principalId: install.id,
    userId: null,
    agentInstallId: install.id,
    agentKind: install.agent_kind,
    trustLevel: install.trust_level,
    maxWriteScope: install.max_write_scope,
    allowedWorkspaces: install.allowed_workspaces,
    workspace,
    projectId: null,
    projectIsolated: true,
    sessionId: null,
    isHumanAdmin: false,
  };
}

function harness(name: Harness["name"], store: MemoryStore, clock: Harness["clock"], reopen: () => Promise<MemoryStore>, close: () => Promise<void>): Harness {
  let counter = 0;
  const admin = adminContext();
  const h: Harness = {
    name,
    store,
    admin,
    clock,
    reopen,
    close,
    unique: (prefix = "u") => `${prefix}${Date.now().toString(36)}${++counter}`,
    async agent(options = {}) {
      const workspace = options.workspace ?? "default";
      const minted = await store.createToken(admin, {
        label: `Test ${options.agent ?? "codex"} ${h.unique()}`,
        agent_kind: options.agent ?? "codex",
        machine_name: "ci",
        trust_level: options.trust ?? "inferred",
        max_write_scope: options.maxScope ?? "global",
        allowed_workspaces: options.workspaces ?? [workspace],
      });
      const auth = await store.authenticateInstall(hashApiToken(minted.token));
      if (!auth) throw new Error("minted token did not authenticate");
      const base = installContext(auth.install, workspace);
      const open = async (ref: string) => {
        const briefing = await store.contextBriefing(base, {
          ...(options.project ? { project: options.project } : { git_remote: options.remote ?? `github.com/acme/${h.unique("repo")}` }),
          workspace,
          client_session_ref: ref,
        });
        const ctx: AccessContext = {
          ...base,
          workspace: briefing.workspace,
          projectId: briefing.project.id,
          projectIsolated: briefing.project_isolated,
          sessionId: briefing.session_id,
        };
        return { briefing, ctx };
      };
      const first = await open(options.sessionRef ?? h.unique("session"));
      return {
        ctx: first.ctx,
        base,
        token: minted.token,
        installId: auth.install.id,
        briefing: first.briefing,
        session: async (ref: string) => (await open(ref)).ctx,
      };
    },
  };
  return h;
}

function testClock(): Harness["clock"] {
  const clock = { offset: 0, now: () => Date.now() + clock.offset };
  return clock;
}

export async function memoryHarness(): Promise<Harness> {
  const clock = testClock();
  const store = new InMemoryStore({ seed: false, projectKeySecret: "test-secret", now: () => clock.now() });
  return harness("memory", store, clock, async () => store, () => store.close());
}

export async function bootPglite(): Promise<PGlite> {
  const db = await PGlite.create({ extensions: { pgcrypto, pg_trgm, vector } });
  await runMigrations(pgliteDriver(db));
  return db;
}

export async function postgresHarness(): Promise<Harness> {
  const clock = testClock();
  const db = await bootPglite();
  const open = () => new PgMemoryStore(db, { projectKeySecret: "test-secret", now: () => clock.now() });
  const h = harness("postgres", open(), clock, async () => open(), () => db.close());
  h.pg = db;
  return h;
}
