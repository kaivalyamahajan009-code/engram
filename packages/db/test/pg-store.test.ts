import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { contentHash, hashApiToken, hashedShingles } from "@cortex/kernel";
import { pgliteDriver, withAccessContext } from "../src/client";
import { runMigrations } from "../src/migrate";
import { PgMemoryStore } from "../src/pg-store";
import { storeContract } from "./contract";
import { adminContext, bootPglite, installContext, postgresHarness, TENANT } from "./harness";

describe("PgMemoryStore on PGlite PostgreSQL 17", () => storeContract(postgresHarness));

describe("PostgreSQL policy layer", () => {
  let db: PGlite;
  let store: PgMemoryStore;
  const admin = adminContext();
  beforeAll(async () => {
    db = await bootPglite();
    store = new PgMemoryStore(db, { projectKeySecret: "test-secret" });
  }, 120_000);
  afterAll(async () => {
    await db?.close();
  });

  async function agent(remote: string) {
    const minted = await store.createToken(admin, {
      label: remote,
      agent_kind: "codex",
      machine_name: "ci",
      trust_level: "inferred",
      max_write_scope: "project",
      allowed_workspaces: ["default"],
    });
    const auth = (await store.authenticateInstall(hashApiToken(minted.token)))!;
    const base = installContext(auth.install, "default");
    const briefing = await store.contextBriefing(base, { git_remote: remote, client_session_ref: "s1" });
    return {
      token: minted.token,
      id: auth.install.id,
      ctx: { ...base, projectId: briefing.project.id, projectIsolated: briefing.project_isolated, sessionId: briefing.session_id },
    };
  }

  test("migrations are idempotent and FORCE RLS covers every public table, including 004 additions", async () => {
    expect(await runMigrations(pgliteDriver(db))).toEqual([]);
    expect((await db.query<{ version: string }>("SELECT version()")).rows[0]!.version).toContain("PostgreSQL 17");
    const tables = await db.query<{ relname: string; protected: boolean }>(`SELECT relname,
      relrowsecurity AND relforcerowsecurity AND relowner <> 'cortex_app'::regrole AS protected
      FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'`);
    expect(tables.rows.length).toBeGreaterThanOrEqual(33);
    expect(tables.rows.filter((t) => !t.protected)).toEqual([]);
    expect(tables.rows.map((t) => t.relname)).toEqual(expect.arrayContaining(["runtime_settings", "activity_log"]));
  });

  test("withAccessContext binds the runtime role and all nine app.* settings transaction-locally", async () => {
    const ctx = { ...admin, projectId: null, sessionId: null };
    const row = await withAccessContext(pgliteDriver(db), ctx, async (tx) =>
      (await tx.query<Record<string, string>>(`SELECT current_user AS role,
        current_setting('app.tenant_id') AS tenant_id, current_setting('app.principal_id') AS principal_id,
        current_setting('app.workspace') AS workspace, current_setting('app.project_id') AS project_id,
        current_setting('app.session_id') AS session_id, current_setting('app.agent_kind') AS agent_kind,
        current_setting('app.agent_install_id') AS agent_install_id, current_setting('app.is_human_admin') AS is_human_admin,
        current_setting('app.allowed_workspaces') AS allowed_workspaces`))[0]!,
    );
    expect(row).toEqual({
      role: "cortex_app",
      tenant_id: TENANT,
      principal_id: "admin",
      workspace: "default",
      project_id: "",
      session_id: "",
      agent_kind: "custom",
      agent_install_id: "",
      is_human_admin: "true",
      allowed_workspaces: '["*"]',
    });
    expect((await db.query<{ u: string; t: string }>("SELECT current_user AS u, current_setting('app.tenant_id', true) AS t")).rows[0]).toEqual({
      u: "postgres",
      t: "",
    });
  });

  test("agents check suppressions through the definer helper without reading hashes or the ledger", async () => {
    const a = await agent("github.com/acme/suppress");
    const content = "The staging bastion host is reachable on port 2222 from the office VPN";
    const saved = await store.save(a.ctx, { client_op_id: "suppress-1", items: [{ content, context: "Network access detail for staging", kind: "fact" }] });
    await store.forget(a.ctx, [saved.results[0]!.id!], "Sensitive network detail");
    const target = {
      tenant_id: TENANT,
      workspace: "default",
      project_id: a.ctx.projectId,
      session_id: a.ctx.sessionId,
      agent_kind: "codex",
      scope_kind: "project",
    };
    await withAccessContext(pgliteDriver(db), a.ctx, async (tx) => {
      expect(await tx.query("SELECT * FROM suppressions")).toHaveLength(0);
      expect(await tx.query("SELECT * FROM suppression_shingles")).toHaveLength(0);
      expect(await tx.query("SELECT * FROM deletion_ledger")).toHaveLength(0);
      const check = (text: string, scope: object) =>
        tx.query<{ s: boolean }>("SELECT cortex_policy.is_content_suppressed($1, $2::text[], $3::jsonb) AS s", [
          contentHash(text),
          hashedShingles(text),
          JSON.stringify(scope),
        ]);
      expect((await check(content, target))[0]!.s).toBe(true);
      expect((await check(content + " today", target))[0]!.s).toBe(true);
      expect((await check("Completely unrelated sentence about lunch menus", target))[0]!.s).toBe(false);
      await expect(check(content, { ...target, tenant_id: "00000000-0000-4000-8000-0000000000ff" })).rejects.toThrow();
    });
    await expect(withAccessContext(pgliteDriver(db), a.ctx, (tx) => tx.query("SELECT token_hash FROM agent_installs"))).rejects.toThrow();
  });

  test("authenticate_install_v2 returns quarantined installs and hides revoked ones", async () => {
    const a = await agent("github.com/acme/auth");
    const call = () =>
      withAccessContext(pgliteDriver(db), { ...admin, isHumanAdmin: false, principalId: "anonymous", allowedWorkspaces: [] }, (tx) =>
        tx.query<{ id: string; quarantined_at: Date | null }>("SELECT id, quarantined_at FROM cortex_policy.authenticate_install_v2($1)", [
          hashApiToken(a.token),
        ]),
      );
    expect((await call())[0]).toMatchObject({ id: a.id, quarantined_at: null });
    await store.quarantineToken(admin, a.id);
    expect((await call())[0]!.quarantined_at).not.toBeNull();
    await store.revokeToken(admin, a.id, false);
    expect(await call()).toHaveLength(0);
  });

  test("feedback helper refuses reinforcement outside kernel bounds and human confirmation by agents", async () => {
    const a = await agent("github.com/acme/bounds");
    const saved = await store.save(a.ctx, { client_op_id: "bounds-1", items: [{ content: "Bounds test memory about retries", context: "Retry policy for the queue worker", kind: "fact" }] });
    const id = saved.results[0]!.id!;
    await withAccessContext(pgliteDriver(db), a.ctx, async (tx) => {
      await expect(tx.query("SELECT cortex_policy.apply_memory_feedback($1::uuid, 'used_id', 1, 3000, 0.55, null)", [id])).rejects.toThrow();
    });
    await withAccessContext(pgliteDriver(db), a.ctx, async (tx) => {
      await expect(tx.query("SELECT cortex_policy.apply_memory_feedback($1::uuid, 'human_confirmed', 0.6, 2, 0.55, null)", [id])).rejects.toThrow();
    });
  });
});
