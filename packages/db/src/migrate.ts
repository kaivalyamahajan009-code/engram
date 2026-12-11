import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import type postgres from "postgres";
import { createDirectSql, toDriver } from "./client";
import type { PGliteLike, SqlDriver } from "./client";

export const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);

export interface MigrationOptions {
  directory?: URL;
  log?: (message: string) => void;
}

/** Applies `NNN_*.sql` files in lexical order, each with its tracking row in one transaction. */
export async function runMigrations(
  db: SqlDriver | postgres.Sql | PGliteLike,
  options: MigrationOptions = {},
): Promise<string[]> {
  const driver = toDriver(db);
  const directory = options.directory ?? MIGRATIONS_DIR;
  // A separate schema keeps the tracking table out of the application RLS surface.
  await driver.exec(`CREATE SCHEMA IF NOT EXISTS cortex_migrations;
    CREATE TABLE IF NOT EXISTS cortex_migrations.schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());`);
  const files = (await readdir(fileURLToPath(directory))).filter((name) => /^\d+_.+\.sql$/.test(name)).sort();
  const applied: string[] = [];
  for (const name of files) {
    const source = await readFile(new URL(name, directory), "utf8");
    const checksum = createHash("sha256").update(source).digest("hex");
    // Each migration must own one outer transaction so its DDL and tracking row commit together.
    const match = /^\s*BEGIN\s*;([\s\S]*)COMMIT\s*;\s*$/i.exec(source);
    if (!match) throw new Error(`Migration ${name} must have an outer BEGIN/COMMIT`);
    await driver.begin(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('cortex_migrations'))");
      const rows = await tx.query<{ checksum: string }>(
        "SELECT checksum FROM cortex_migrations.schema_migrations WHERE name = $1",
        [name],
      );
      if (rows[0]) {
        if (rows[0].checksum !== checksum) throw new Error(`Applied migration changed: ${name}`);
        return;
      }
      await tx.exec(match[1]!);
      await tx.query("INSERT INTO cortex_migrations.schema_migrations (name, checksum) VALUES ($1, $2)", [name, checksum]);
      applied.push(name);
      options.log?.(`Applied ${name}`);
    });
  }
  return applied;
}

if (import.meta.main) {
  const url = process.env.DATABASE_DIRECT_URL;
  if (!url) throw new Error("DATABASE_DIRECT_URL is required for migrations");
  const sql = createDirectSql(url, { max: 1 });
  try {
    const applied = await runMigrations(sql, { log: console.log });
    if (!applied.length) console.log("Database is up to date");
  } finally {
    await sql.end();
  }
}
