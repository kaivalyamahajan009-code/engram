import postgres from "postgres";
import type { AccessContext } from "@cortex/kernel";

export type Row = Record<string, unknown>;

/** The narrow SQL surface the store needs, satisfied by `postgres` and by PGlite. */
export interface SqlExecutor {
  query<T extends Row = Row>(text: string, params?: readonly unknown[]): Promise<T[]>;
  /** Runs a statement and returns the number of affected rows. */
  execute(text: string, params?: readonly unknown[]): Promise<number>;
}
export interface SqlTransaction extends SqlExecutor {
  savepoint<T>(fn: (tx: SqlTransaction) => Promise<T>): Promise<T>;
  /** Runs a parameterless multi-statement script. */
  exec(script: string): Promise<void>;
}
export interface SqlDriver extends SqlExecutor {
  begin<T>(fn: (tx: SqlTransaction) => Promise<T>): Promise<T>;
  /** Runs a parameterless multi-statement script. */
  exec(script: string): Promise<void>;
  close(): Promise<void>;
}

/** Structural subset of `@electric-sql/pglite` used by the store. */
export interface PGliteLike {
  query<T>(text: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
  exec(script: string): Promise<unknown>;
  transaction<T>(fn: (tx: PGliteTransactionLike) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export interface PGliteTransactionLike {
  query<T>(text: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
  exec(script: string): Promise<unknown>;
}

export type Database = postgres.Sql;

/** Prepared statements cannot be shared safely through a transaction pooler. */
export function createDatabase(url: string, options: postgres.Options<Record<string, never>> = {}): Database {
  return postgres(url, { max: 10, idle_timeout: 20, connect_timeout: 10, ...options, prepare: false });
}

/** Session-mode connection for migrations and the background worker. */
export function createDirectSql(url: string, options: postgres.Options<Record<string, never>> = {}): Database {
  return postgres(url, { max: 4, idle_timeout: 30, connect_timeout: 10, ...options, prepare: false });
}

function pgArrayLiteral(values: readonly unknown[]): string {
  const items = values.map((v) =>
    v === null || v === undefined ? "NULL" : '"' + String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"',
  );
  return "{" + items.join(",") + "}";
}

function postgresParams(params: readonly unknown[]): postgres.ParameterOrJSON<never>[] {
  // String parameters are sent untyped; explicit casts in the SQL give them their types.
  return params.map((p) => (Array.isArray(p) ? pgArrayLiteral(p) : p)) as postgres.ParameterOrJSON<never>[];
}

export function postgresDriver(sql: postgres.Sql): SqlDriver {
  const executor = (q: postgres.Sql | postgres.TransactionSql): SqlExecutor => ({
    async query<T extends Row>(text: string, params: readonly unknown[] = []) {
      return [...(await q.unsafe(text, postgresParams(params)))] as unknown as T[];
    },
    async execute(text: string, params: readonly unknown[] = []) {
      return (await q.unsafe(text, postgresParams(params))).count;
    },
  });
  const transaction = (tx: postgres.TransactionSql): SqlTransaction => ({
    ...executor(tx),
    savepoint: <T>(fn: (inner: SqlTransaction) => Promise<T>) =>
      tx.savepoint((sp) => fn(transaction(sp))) as Promise<T>,
    exec: async (script: string) => {
      await tx.unsafe(script);
    },
  });
  return {
    ...executor(sql),
    begin: <T>(fn: (tx: SqlTransaction) => Promise<T>) => sql.begin((tx) => fn(transaction(tx))) as Promise<T>,
    exec: async (script: string) => {
      await sql.unsafe(script);
    },
    close: () => sql.end(),
  };
}

export function pgliteDriver(db: PGliteLike): SqlDriver {
  let savepoints = 0;
  const executor = (q: PGliteTransactionLike): SqlExecutor => ({
    async query<T extends Row>(text: string, params: readonly unknown[] = []) {
      return (await q.query<T>(text, [...params])).rows;
    },
    async execute(text: string, params: readonly unknown[] = []) {
      return (await q.query(text, [...params])).affectedRows ?? 0;
    },
  });
  const transaction = (tx: PGliteTransactionLike): SqlTransaction => ({
    ...executor(tx),
    exec: async (script: string) => {
      await tx.exec(script);
    },
    async savepoint<T>(fn: (inner: SqlTransaction) => Promise<T>) {
      const name = `cortex_sp_${++savepoints}`;
      await tx.exec(`SAVEPOINT ${name}`);
      try {
        const result = await fn(transaction(tx));
        await tx.exec(`RELEASE SAVEPOINT ${name}`);
        return result;
      } catch (error) {
        await tx.exec(`ROLLBACK TO SAVEPOINT ${name}`);
        throw error;
      }
    },
  });
  return {
    ...executor(db),
    begin: <T>(fn: (tx: SqlTransaction) => Promise<T>) => db.transaction((tx) => fn(transaction(tx))),
    exec: async (script: string) => {
      await db.exec(script);
    },
    close: () => db.close(),
  };
}

export function isSqlDriver(value: unknown): value is SqlDriver {
  return !!value && typeof (value as SqlDriver).begin === "function" && typeof (value as SqlDriver).exec === "function"
    && typeof (value as postgres.Sql).unsafe !== "function";
}

export function toDriver(db: SqlDriver | postgres.Sql | PGliteLike): SqlDriver {
  if (isSqlDriver(db)) return db;
  if (typeof (db as postgres.Sql).unsafe === "function") return postgresDriver(db as postgres.Sql);
  return pgliteDriver(db as PGliteLike);
}

export const ACCESS_SETTINGS = [
  "tenant_id",
  "principal_id",
  "workspace",
  "project_id",
  "session_id",
  "agent_kind",
  "agent_install_id",
  "is_human_admin",
  "allowed_workspaces",
] as const;

export function accessSettings(ctx: AccessContext): Record<(typeof ACCESS_SETTINGS)[number], string> {
  return {
    tenant_id: ctx.tenantId,
    principal_id: ctx.principalId,
    workspace: ctx.workspace,
    project_id: ctx.projectId ?? "",
    session_id: ctx.sessionId ?? "",
    agent_kind: ctx.agentKind,
    agent_install_id: ctx.agentInstallId ?? "",
    is_human_admin: String(ctx.isHumanAdmin),
    allowed_workspaces: JSON.stringify(ctx.allowedWorkspaces),
  };
}

export interface AccessOptions {
  /** Runtime role assumed for the transaction; `null` keeps the connection's role. */
  role?: string | null;
}

/** Binds the transaction-local `app.*` policy settings. Safe under transaction pooling. */
export async function applyAccessContext(tx: SqlExecutor, ctx: AccessContext, options: AccessOptions = {}): Promise<void> {
  const role = options.role === undefined ? "cortex_app" : options.role;
  if (role !== null && !/^[a-z_][a-z0-9_]*$/.test(role)) throw new Error("Invalid runtime role name");
  const settings = accessSettings(ctx);
  const names = [...(role ? ["role"] : []), "search_path", ...ACCESS_SETTINGS.map((k) => `app.${k}`)];
  const values = [...(role ? [role] : []), "public, extensions", ...ACCESS_SETTINGS.map((k) => settings[k])];
  const calls = names.map((_, i) => `set_config($${i * 2 + 1}, $${i * 2 + 2}, true)`).join(", ");
  await tx.query(`SELECT ${calls}`, names.flatMap((name, i) => [name, values[i]]));
}

/** Rebinds the policy settings mid-transaction, e.g. to act within one project. */
export async function rebindAccessContext(tx: SqlExecutor, ctx: AccessContext): Promise<void> {
  const settings = accessSettings(ctx);
  const calls = ACCESS_SETTINGS.map((_, i) => `set_config($${i * 2 + 1}, $${i * 2 + 2}, true)`).join(", ");
  await tx.query(`SELECT ${calls}`, ACCESS_SETTINGS.flatMap((key) => [`app.${key}`, settings[key]]));
}

/** BEGIN, bind role and all nine `app.*` settings with set_config(..., true), run, COMMIT. */
export async function withAccessContext<T>(
  db: SqlDriver | postgres.Sql | PGliteLike,
  ctx: AccessContext,
  fn: (tx: SqlTransaction) => Promise<T>,
  options: AccessOptions = {},
): Promise<T> {
  return toDriver(db).begin(async (tx) => {
    await applyAccessContext(tx, ctx, options);
    return fn(tx);
  });
}

/** Use only with a trusted admin context on the direct worker connection. */
export async function withWorkerContext<T>(
  db: SqlDriver | postgres.Sql | PGliteLike,
  ctx: AccessContext,
  fn: (tx: SqlTransaction) => Promise<T>,
  options: AccessOptions = {},
): Promise<T> {
  if (!ctx.isHumanAdmin) throw new Error("Worker context must be an admin");
  return withAccessContext(db, ctx, fn, options);
}
