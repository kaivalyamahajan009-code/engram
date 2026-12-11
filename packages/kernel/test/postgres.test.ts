import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite/vector";

let db: PGlite;
const tenant = "00000000-0000-4000-8000-000000000001";
const project = "00000000-0000-4000-8000-000000000002";
const session = "00000000-0000-4000-8000-000000000003";
const install = "00000000-0000-4000-8000-000000000004";
const memory = "00000000-0000-4000-8000-000000000005";
const migrations = ["001_schema", "002_rls", "003_seed_dev"];

beforeAll(async () => {
  db = await PGlite.create({ extensions: { pgcrypto, pg_trgm, vector } });
  // Exercise mixed extension locations, as on upgraded Supabase installations.
  await db.exec("CREATE EXTENSION pg_trgm WITH SCHEMA public");
  for (let run = 0; run < 2; run++) {
    for (const migration of migrations) {
      const url = new URL("../../db/migrations/" + migration + ".sql", import.meta.url);
      await db.exec(await readFile(url, "utf8"));
    }
  }
  await db.query(
    "INSERT INTO projects(id,tenant_id,workspace,slug,name,project_key) VALUES ($1,$2,'default','repo','Test repo','repo')",
    [project, tenant],
  );
  await db.query(
    "INSERT INTO agent_installs(id,tenant_id,label,token_hash,agent_kind,trust_level,max_write_scope,allowed_workspaces) VALUES ($1,$2,'Test',repeat('a',64),'codex','inferred','global',ARRAY['default'])",
    [install, tenant],
  );
  await db.query(
    "INSERT INTO sessions(id,tenant_id,workspace,project_id,principal_id,agent_install_id) VALUES ($1,$2,'default',$3,'principal',$4)",
    [session, tenant, project, install],
  );
}, 60000);
afterAll(async () => {
  await db?.close();
});

async function asAgent(callback: () => Promise<void>) {
  await db.exec("BEGIN; SET LOCAL ROLE cortex_app");
  try {
    for (const [key, value] of Object.entries({
      tenant_id: tenant,
      workspace: "default",
      project_id: project,
      session_id: session,
      principal_id: "principal",
      agent_install_id: install,
      agent_kind: "codex",
      is_human_admin: "false",
      allowed_workspaces: '["default"]',
    })) {
      await db.query("SELECT set_config($1,$2,true)", ["app." + key, value]);
    }
    await callback();
  } finally {
    await db.exec("ROLLBACK");
  }
}
async function insertPending() {
  await db.query(
    `INSERT INTO memories(id,tenant_id,workspace,project_id,session_id,agent_install_id,agent_kind,scope_kind,
    tier,kind,status,trust_level,evidence_type,content,context,content_hash,target_scope,review_reason)
    VALUES ($1,$2,'default',$3,$4,$5,'codex','session','semantic','fact','pending_review','inferred',
    'agent_report','example content','project context','hash','workspace','Proposed shared fact')`,
    [memory, tenant, project, session, install],
  );
}
test("PostgreSQL 17 migrations replay and FORCE RLS on every public table", async () => {
  expect((await db.query<{ version: string }>("SELECT version()")).rows[0]?.version).toContain(
    "PostgreSQL 17",
  );
  const result = await db.query<{ total: number; protected: boolean }>(`SELECT count(*)::int AS total,
    bool_and(relrowsecurity AND relforcerowsecurity AND relowner <> 'cortex_app'::regrole) AS protected
    FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'`);
  expect(result.rows[0]!.total).toBeGreaterThanOrEqual(30);
  expect(result.rows[0]!.protected).toBe(true);
  expect((await db.query("SELECT * FROM workspaces")).rows).toHaveLength(1);
});
test("dedicated role authenticates by exact digest without direct registry access", async () => {
  await db.exec("BEGIN; SET LOCAL ROLE cortex_app");
  try {
    const query = "SELECT id FROM cortex_policy.authenticate_install($1)";
    expect((await db.query(query, ["a".repeat(64)])).rows).toEqual([{ id: install }]);
    expect((await db.query(query, ["a%"])).rows).toHaveLength(0);
    expect((await db.query("SELECT id FROM memories")).rows).toHaveLength(0);
    await expect(db.query("SELECT token_hash FROM agent_installs")).rejects.toThrow();
  } finally {
    await db.exec("ROLLBACK");
  }
});
test("pending memory and dependent review rows disappear together outside their session or tenant", async () => {
  await asAgent(async () => {
    await insertPending();
    await db.query(
      "INSERT INTO review_items(tenant_id,memory_id,reason,target_scope) VALUES ($1,$2,'shared','workspace')",
      [tenant, memory],
    );
    async function check(n: number) {
      for (const table of ["memories", "review_items"])
        expect((await db.query("SELECT id FROM " + table)).rows).toHaveLength(n);
    }
    await check(1);
    await db.query("SELECT set_config('app.session_id','other',true)");
    await check(0);
    await db.query("SELECT set_config('app.is_human_admin','true',true)");
    await check(1);
    await db.query("SELECT set_config('app.tenant_id','other',true)");
    await check(0);
  });
});
test("install cannot approve its proposal or promote from an isolated project", async () => {
  await asAgent(async () => {
    await insertPending();
    await expect(
      db.query("UPDATE memories SET status='active', target_scope=NULL, review_reason=NULL"),
    ).rejects.toThrow();
  });
  await asAgent(async () => {
    await db.exec(
      "SET LOCAL app.is_human_admin='true'; UPDATE projects SET isolated=true; SET LOCAL app.is_human_admin='false'",
    );
    await expect(insertPending()).rejects.toThrow();
  });
});
test("version content survives revision and is erased on forget while bi-temporal audit survives", async () => {
  await asAgent(async () => {
    await insertPending();
    await db.exec("SET LOCAL app.is_human_admin='true'");
    await db.query("UPDATE memories SET content='revised' WHERE id=$1", [memory]);
    const versions = () =>
      db.query<{ content: string | null }>(
        "SELECT snapshot->>'content' AS content FROM cortex_policy.memory_history($1) ORDER BY version",
        [memory],
      );
    expect((await versions()).rows.map((v) => v.content)).toEqual(["example content", "revised"]);
    await db.query("UPDATE memories SET status='forgotten' WHERE id=$1", [memory]);
    expect((await versions()).rows.map((v) => v.content)).toEqual([null, null, null]);
    expect((await db.query("SELECT payload FROM memory_version_payloads")).rows).toHaveLength(0);
    await expect(db.exec("DELETE FROM memory_versions")).rejects.toThrow();
  });
});
