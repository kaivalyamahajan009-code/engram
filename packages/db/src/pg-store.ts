// Bind pre-serialized JSON as text first. Otherwise postgres.js encodes it again as a JSON string.
import { randomUUID } from "node:crypto";
import { contentHash, hashedShingles, MemoryError } from "@cortex/kernel";
import type {
  AccessContext,
  ActivityEvent,
  AgentKind,
  MemoryKind,
  MemoryStatus,
  MemoryTier,
  ScopeKind,
  SuppressionScope,
} from "@cortex/kernel";
import type postgres from "postgres";
import type {
  AttemptRow,
  Backend,
  BackendTx,
  CardRow,
  ClaimRow,
  ConceptRow,
  ConflictRow,
  ConflictUpdate,
  EdgeRow,
  EntityRow,
  EventRow,
  FeedbackSignal,
  FeedbackValues,
  InstallRow,
  JobUpdate,
  LedgerRow,
  MemoryOrder,
  MemoryQuery,
  MemoryUpdate,
  NewActivity,
  NewCard,
  NewConflict,
  NewEdge,
  NewEntity,
  NewInstall,
  NewJob,
  NewMemory,
  NewOperation,
  NewProject,
  NewProspective,
  NewReview,
  NewSource,
  NewTelemetry,
  OperationUpdate,
  OutboxRow,
  OverviewCounts,
  ProjectCreatePlan,
  ProjectRow,
  ProspectiveRow,
  ReviewRow,
  ReviewUpdate,
  SessionRow,
  SettingsRow,
  SourceRow,
  StoredMemory,
  SuppressionRow,
  UsageRow,
  VersionRow,
} from "./backend";
import { applyAccessContext, rebindAccessContext, toDriver } from "./client";
import type { AccessOptions, PGliteLike, Row, SqlDriver, SqlTransaction } from "./client";
import type { AuthenticatedInstall, Job, ProjectResolution } from "./dto";
import { StoreEngine } from "./engine";
import type { EngineOptions } from "./engine";
import { isUuid } from "./logic";
import type { MemoryStore } from "./store";

const LEDGER_LOCK = "1330463564, 1";

const str = (v: unknown): string => String(v);
const strn = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: unknown): number => (typeof v === "number" ? v : Number(v));
const ts = (v: unknown): string => (v instanceof Date ? v : new Date(String(v))).toISOString();
const tsn = (v: unknown): string | null => (v === null || v === undefined ? null : ts(v));
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
function json<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined) return fallback;
  return (typeof v === "string" ? JSON.parse(v) : v) as T;
}

function mapError(error: unknown): never {
  if (error instanceof MemoryError) throw error;
  const e = error as { code?: string; message?: string };
  const message = e?.message ?? "Database error";
  switch (e?.code) {
    case "42501":
      throw new MemoryError(/row-level security/.test(message) ? "Not permitted by access policy" : message, "forbidden");
    case "P0002":
      throw new MemoryError(message, "not_found");
    case "23505":
      throw new MemoryError("A conflicting record already exists", "conflict");
    case "23503":
      throw new MemoryError("Referenced record not found", "invalid");
    case "22023":
    case "22P02":
    case "22007":
    case "22008":
    case "23502":
    case "23514":
      throw new MemoryError(message, "invalid");
    case "40001":
    case "40P01":
      throw new MemoryError("Concurrent update; retry the request", "conflict");
  }
  if (/Revision requires human review/.test(message)) throw new MemoryError(message, "forbidden");
  if (/Forgotten memory cannot be reactivated/.test(message)) throw new MemoryError(message, "forgotten");
  throw error;
}

class Params {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

const MEMORY_COLUMNS = `m.id, m.tenant_id, m.workspace, m.project_id, m.session_id, m.agent_kind, m.scope_kind,
  m.agent_install_id, m.tier, m.kind, m.status, m.trust_level, m.evidence_type, m.visibility, m.content, m.context,
  m.content_hash, m.slot_key, m.subject, m.attribute, m.qualifiers, m.importance, m.confidence, m.pinned, m.strength,
  m.stability_days, m.retrieval_count, m.reinforcement_count, m.last_reinforced_at, m.valid_from, m.valid_until,
  m.recorded_at, m.invalidated_at, m.version, m.supersedes_id, m.superseded_by, m.target_scope, m.review_reason,
  m.expires_at, m.applies_to_agents, m.deletion_generation, m.created_at, m.updated_at, m.is_user_rule,
  (m.embedding IS NOT NULL) AS has_embedding`;

function mapMemory(r: Row): StoredMemory {
  return {
    id: str(r.id),
    tenant_id: str(r.tenant_id),
    workspace: str(r.workspace),
    project_id: strn(r.project_id),
    session_id: strn(r.session_id),
    agent_kind: strn(r.agent_kind) as AgentKind | null,
    scope_kind: str(r.scope_kind) as ScopeKind,
    agent_install_id: strn(r.agent_install_id),
    tier: str(r.tier) as MemoryTier,
    kind: str(r.kind) as MemoryKind,
    status: str(r.status) as MemoryStatus,
    trust_level: str(r.trust_level) as StoredMemory["trust_level"],
    evidence_type: str(r.evidence_type) as StoredMemory["evidence_type"],
    visibility: str(r.visibility) as StoredMemory["visibility"],
    content: str(r.content),
    context: str(r.context),
    content_hash: str(r.content_hash),
    slot_key: strn(r.slot_key),
    subject: strn(r.subject),
    attribute: strn(r.attribute),
    qualifiers: json(r.qualifiers, {}),
    importance: num(r.importance),
    confidence: num(r.confidence),
    pinned: r.pinned === true,
    strength: num(r.strength),
    stability_days: num(r.stability_days),
    retrieval_count: num(r.retrieval_count),
    reinforcement_count: num(r.reinforcement_count),
    last_reinforced_at: tsn(r.last_reinforced_at),
    valid_from: ts(r.valid_from),
    valid_until: tsn(r.valid_until),
    recorded_at: ts(r.recorded_at),
    invalidated_at: tsn(r.invalidated_at),
    version: num(r.version),
    supersedes_id: strn(r.supersedes_id),
    superseded_by: strn(r.superseded_by),
    target_scope: strn(r.target_scope) as ScopeKind | null,
    review_reason: strn(r.review_reason),
    expires_at: tsn(r.expires_at),
    applies_to_agents: strings(r.applies_to_agents) as AgentKind[],
    deletion_generation: num(r.deletion_generation),
    created_at: ts(r.created_at),
    updated_at: ts(r.updated_at),
    is_user_rule: r.is_user_rule === true,
    has_embedding: r.has_embedding === true,
  };
}

function memoryWhere(q: MemoryQuery, p: Params): string {
  const w: string[] = [];
  const uuids = (ids: string[]) => ids.filter(isUuid);
  if (q.ids) {
    const ids = uuids(q.ids);
    w.push(ids.length ? `m.id = ANY(${p.add(ids)}::uuid[])` : "false");
  }
  if (q.statuses) w.push(`m.status = ANY(${p.add(q.statuses)}::text[])`);
  if (q.scopes) w.push(`m.scope_kind = ANY(${p.add(q.scopes)}::text[])`);
  if (q.kinds) w.push(`m.kind = ANY(${p.add(q.kinds)}::text[])`);
  if (q.tiers) w.push(`m.tier = ANY(${p.add(q.tiers)}::text[])`);
  if (q.workspace) w.push(`m.workspace = ${p.add(q.workspace)}`);
  if (q.projectId !== undefined)
    w.push(q.projectId === null ? "m.project_id IS NULL" : isUuid(q.projectId) ? `m.project_id = ${p.add(q.projectId)}::uuid` : "false");
  if (q.slotKey) w.push(`m.slot_key = ${p.add(q.slotKey)}`);
  if (q.contentHash) w.push(`m.content_hash = ${p.add(q.contentHash)}`);
  if (q.installId) w.push(isUuid(q.installId) ? `m.agent_install_id = ${p.add(q.installId)}::uuid` : "false");
  if (q.agent) w.push(q.agent === "human" ? "m.agent_kind IS NULL" : `m.agent_kind = ${p.add(q.agent)}`);
  if (q.search) {
    const like = p.add(`%${q.search.replace(/[\\%_]/g, "\\$&")}%`);
    w.push(`(m.content ILIKE ${like} OR m.context ILIKE ${like} OR coalesce(m.slot_key,'') ILIKE ${like}
      OR coalesce(m.subject,'') ILIKE ${like} OR coalesce(m.attribute,'') ILIKE ${like} OR m.id::text ILIKE ${like})`);
  }
  if (q.visibleOnly) w.push("m.visibility = 'visible'");
  if (q.updatedSince) w.push(`m.updated_at > ${p.add(q.updatedSince)}::timestamptz`);
  if (q.createdBefore) w.push(`m.created_at <= ${p.add(q.createdBefore)}::timestamptz`);
  if (q.validAt) w.push(`m.valid_range @> ${p.add(q.validAt)}::timestamptz`);
  if (q.validFrom?.from) w.push(`m.valid_from >= ${p.add(q.validFrom.from)}::timestamptz`);
  if (q.validFrom?.to) w.push(`m.valid_from <= ${p.add(q.validFrom.to)}::timestamptz`);
  if (q.needsEmbedding) w.push("m.embedding IS NULL");
  if (q.needsExtraction) w.push(`m.embedding IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM memory_events e WHERE e.tenant_id = m.tenant_id AND e.memory_id = m.id
      AND e.event_type = 'entities_extracted' AND e.payload->>'content_hash' = m.content_hash
  )`);
  return w.length ? w.join(" AND ") : "true";
}

const ORDER: Record<MemoryOrder, string> = {
  updated_desc: "m.updated_at DESC, m.id",
  created_asc: "m.created_at ASC, m.id",
  pinned_updated: "m.pinned DESC, m.updated_at DESC, m.id",
  priority: "m.is_user_rule DESC, m.pinned DESC, m.importance DESC, m.updated_at DESC, m.id",
  valid_from_desc: "m.valid_from DESC, m.id",
};

function mapInstall(r: Row): InstallRow {
  return {
    id: str(r.id),
    tenant_id: str(r.tenant_id),
    label: str(r.label),
    machine_name: str(r.machine_name ?? ""),
    agent_kind: str(r.agent_kind) as AgentKind,
    trust_level: str(r.trust_level) as InstallRow["trust_level"],
    max_write_scope: str(r.max_write_scope) as ScopeKind,
    allowed_workspaces: strings(r.allowed_workspaces),
    token_prefix: str(r.token_prefix ?? ""),
    last_seen_at: tsn(r.last_seen_at),
    revoked_at: tsn(r.revoked_at),
    quarantined_at: tsn(r.quarantined_at),
    created_at: ts(r.created_at),
  };
}

function mapProject(r: Row): ProjectRow {
  return {
    id: str(r.id),
    tenant_id: str(r.tenant_id),
    workspace: str(r.workspace),
    slug: str(r.slug),
    name: str(r.name),
    project_key: str(r.project_key),
    isolated: r.isolated === true,
    git_remote: strn(r.git_remote),
    created_at: ts(r.created_at),
  };
}

function mapReview(r: Row): ReviewRow {
  return {
    id: str(r.id),
    tenant_id: str(r.tenant_id),
    memory_id: str(r.memory_id),
    reason: str(r.reason),
    state: str(r.state) as ReviewRow["state"],
    target_scope: str(r.target_scope) as ScopeKind,
    proposed_content: strn(r.proposed_content),
    resolved_by: strn(r.resolved_by),
    resolved_at: tsn(r.resolved_at),
    created_at: ts(r.created_at),
    decision: strn(r.decision) as ReviewRow["decision"],
    resolution_note: strn(r.resolution_note),
  };
}

function mapConflict(r: Row): ConflictRow {
  return {
    id: str(r.id),
    tenant_id: str(r.tenant_id),
    memory_a_id: str(r.memory_a_id),
    memory_b_id: str(r.memory_b_id),
    slot_key: str(r.slot_key),
    reason: str(r.reason),
    state: str(r.state) as ConflictRow["state"],
    resolution: strn(r.resolution),
    resolved_by: strn(r.resolved_by),
    resolved_at: tsn(r.resolved_at),
    created_at: ts(r.created_at),
  };
}

function mapProspective(r: Row): ProspectiveRow {
  return {
    id: str(r.id),
    tenant_id: str(r.tenant_id),
    memory_id: str(r.memory_id),
    handoff_to: strn(r.handoff_to),
    trigger_paths: strings(r.trigger_paths),
    trigger_terms: strings(r.trigger_terms),
    due_at: tsn(r.due_at),
    resolved_at: tsn(r.resolved_at),
  };
}

function mapCard(r: Row): CardRow {
  return {
    id: str(r.id),
    tenant_id: str(r.tenant_id),
    workspace: str(r.workspace),
    project_id: strn(r.project_id),
    kind: str(r.kind) as CardRow["kind"],
    title: str(r.title),
    markdown: str(r.markdown ?? ""),
    cited_memory_ids: strings(r.cited_memory_ids),
    refreshed_at: ts(r.refreshed_at),
    version: num(r.version),
    card: json(r.card, {}),
  };
}

function mapJob(r: Row): Job {
  return {
    id: str(r.id),
    tenant_id: str(r.tenant_id),
    kind: str(r.kind),
    payload: json(r.payload, {}),
    state: str(r.state) as Job["state"],
    attempts: num(r.attempts),
    available_at: ts(r.available_at),
    locked_at: tsn(r.locked_at),
    locked_by: strn(r.locked_by),
    last_error: strn(r.last_error),
    deletion_generation_at_enqueue: num(r.deletion_generation_at_enqueue),
    created_at: ts(r.created_at),
  };
}

function vectorLiteral(values: number[]): string {
  return "[" + values.map((v) => (Number.isFinite(v) ? String(v) : "0")).join(",") + "]";
}

class PgTx implements BackendTx {
  constructor(
    private sql: SqlTransaction,
    public ctx: AccessContext,
  ) {}

  private q<T extends Row = Row>(text: string, params: unknown[] = []): Promise<T[]> {
    return this.sql.query<T>(text, params);
  }
  private exec(text: string, params: unknown[] = []): Promise<number> {
    return this.sql.execute(text, params);
  }
  private get tenant(): string {
    return this.ctx.tenantId;
  }

  async rescope(ctx: AccessContext): Promise<void> {
    await rebindAccessContext(this.sql, ctx);
    this.ctx = ctx;
  }

  async attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
    const outer = this.sql;
    const ctx = this.ctx;
    try {
      return await outer.savepoint(async (inner) => {
        this.sql = inner;
        try {
          return await fn();
        } finally {
          this.sql = outer;
        }
      });
    } catch {
      this.ctx = ctx;
      return undefined;
    }
  }

  // Installs ------------------------------------------------------------------

  async listInstalls(): Promise<InstallRow[]> {
    return (
      await this.q(`SELECT id, tenant_id, label, machine_name, agent_kind, trust_level, max_write_scope, allowed_workspaces,
        token_prefix, last_seen_at, revoked_at, quarantined_at, created_at FROM agent_installs`)
    ).map(mapInstall);
  }
  async getInstall(id: string): Promise<InstallRow | undefined> {
    if (!isUuid(id)) return undefined;
    const rows = await this.q(
      `SELECT id, tenant_id, label, machine_name, agent_kind, trust_level, max_write_scope, allowed_workspaces,
        token_prefix, last_seen_at, revoked_at, quarantined_at, created_at FROM agent_installs WHERE id = $1::uuid`,
      [id],
    );
    return rows[0] ? mapInstall(rows[0]) : undefined;
  }
  async insertInstall(row: NewInstall): Promise<void> {
    await this.exec(
      `INSERT INTO agent_installs (id, tenant_id, label, machine_name, agent_kind, token_hash, token_prefix, trust_level,
        max_write_scope, allowed_workspaces) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10::text[])`,
      [row.id, this.tenant, row.label, row.machine_name, row.agent_kind, row.token_hash, row.token_prefix, row.trust_level,
        row.max_write_scope, row.allowed_workspaces],
    );
  }
  async updateInstall(id: string, patch: { revoked_at?: string; quarantined_at?: string }): Promise<boolean> {
    if (!isUuid(id)) return false;
    return (
      (await this.exec(
        `UPDATE agent_installs SET revoked_at = coalesce($2::timestamptz, revoked_at),
          quarantined_at = coalesce($3::timestamptz, quarantined_at) WHERE id = $1::uuid`,
        [id, patch.revoked_at ?? null, patch.quarantined_at ?? null],
      )) > 0
    );
  }
  async quarantineInstallMemories(installId: string): Promise<number> {
    if (!isUuid(installId)) return 0;
    return num((await this.q("SELECT cortex_policy.quarantine_install_memories($1::uuid) AS n", [installId]))[0]?.n ?? 0);
  }
  async installWriteCounts(): Promise<Record<string, number>> {
    const rows = await this.q<{ id: string; n: number }>(
      `SELECT agent_install_id::text AS id, count(*)::int AS n FROM memories
        WHERE agent_install_id IS NOT NULL AND status <> 'forgotten' GROUP BY 1`,
    );
    return Object.fromEntries(rows.map((r) => [r.id, num(r.n)]));
  }

  // Projects & sessions ------------------------------------------------------

  async ensureWorkspace(slug: string): Promise<void> {
    await this.exec("INSERT INTO workspaces (tenant_id, slug, name) VALUES ($1::uuid, $2, $2) ON CONFLICT DO NOTHING", [this.tenant, slug]);
  }
  async listProjects(): Promise<ProjectRow[]> {
    return (await this.q("SELECT id, tenant_id, workspace, slug, name, project_key, isolated, git_remote, created_at FROM projects")).map(
      mapProject,
    );
  }
  async getProject(id: string): Promise<ProjectRow | undefined> {
    if (!isUuid(id)) return undefined;
    const rows = await this.q(
      "SELECT id, tenant_id, workspace, slug, name, project_key, isolated, git_remote, created_at FROM projects WHERE id = $1::uuid",
      [id],
    );
    return rows[0] ? mapProject(rows[0]) : undefined;
  }
  async insertProject(row: NewProject): Promise<void> {
    await this.exec(
      `INSERT INTO projects (id, tenant_id, workspace, slug, name, project_key, isolated, git_remote)
        VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8)`,
      [row.id, this.tenant, row.workspace, row.slug, row.name, row.project_key, row.isolated, row.git_remote],
    );
    for (const alias of row.aliases)
      await this.exec(
        "INSERT INTO project_aliases (tenant_id, workspace, project_id, alias) VALUES ($1::uuid, $2, $3::uuid, $4) ON CONFLICT DO NOTHING",
        [this.tenant, row.workspace, row.id, alias],
      );
  }
  async resolveProject(ref: string | null, keys: string[], create: ProjectCreatePlan | null) {
    const rows = await this.q("SELECT * FROM cortex_policy.resolve_project($1, $2::text[], $3::text::jsonb)", [
      ref,
      keys,
      create ? JSON.stringify(create) : null,
    ]);
    return rows[0] ? { ...mapProject(rows[0]), resolved_by: str(rows[0].resolved_by) as ProjectResolution } : undefined;
  }
  async projectMemoryCounts(): Promise<Record<string, number>> {
    const rows = await this.q<{ id: string; n: number }>(
      `SELECT project_id::text AS id, count(*)::int AS n FROM memories
        WHERE project_id IS NOT NULL AND status <> 'forgotten' GROUP BY 1`,
    );
    return Object.fromEntries(rows.map((r) => [r.id, num(r.n)]));
  }
  async openSession(clientRef: string | null): Promise<SessionRow> {
    const ctx = this.ctx;
    if (!ctx.projectId) throw new MemoryError("Sessions require a project", "invalid");
    const id = randomUUID();
    await this.exec(
      `INSERT INTO sessions (id, tenant_id, workspace, project_id, principal_id, agent_install_id, client_session_ref)
        VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6::uuid, $7)
        ON CONFLICT (tenant_id, project_id, principal_id, client_session_ref) DO NOTHING`,
      [id, ctx.tenantId, ctx.workspace, ctx.projectId, ctx.principalId, ctx.agentInstallId, clientRef],
    );
    const rows = await this.q(
      clientRef
        ? `SELECT * FROM sessions WHERE tenant_id = $1::uuid AND project_id = $2::uuid AND principal_id = $3 AND client_session_ref = $4`
        : `SELECT * FROM sessions WHERE id = $4::uuid AND tenant_id = $1::uuid AND project_id = $2::uuid AND principal_id = $3`,
      [ctx.tenantId, ctx.projectId, ctx.principalId, clientRef ?? id],
    );
    const r = rows[0];
    if (!r) throw new MemoryError("Session not available", "forbidden");
    return {
      id: str(r.id),
      tenant_id: str(r.tenant_id),
      workspace: str(r.workspace),
      project_id: str(r.project_id),
      principal_id: str(r.principal_id),
      agent_install_id: strn(r.agent_install_id),
      client_session_ref: strn(r.client_session_ref),
      created_at: ts(r.created_at),
    };
  }

  // Idempotency ---------------------------------------------------------------

  async claimOperation(opId: string, requestHash: string): Promise<{ response: unknown } | null> {
    const ctx = this.ctx;
    const inserted = await this.exec(
      `INSERT INTO client_ops (tenant_id, client_op_id, principal_id, workspace, project_id, session_id, request_hash)
        VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6::uuid, $7) ON CONFLICT (tenant_id, client_op_id) DO NOTHING`,
      [ctx.tenantId, opId, ctx.principalId, ctx.workspace, ctx.projectId, ctx.sessionId, requestHash],
    );
    if (inserted) return null;
    const row = (await this.q("SELECT request_hash, response FROM client_ops WHERE tenant_id = $1::uuid AND client_op_id = $2", [ctx.tenantId, opId]))[0];
    if (!row || row.request_hash !== requestHash || row.response === null || row.response === undefined)
      throw new MemoryError("Idempotency key reused with different request", "conflict");
    return { response: json(row.response, null) };
  }
  async finishOperation(opId: string, response: unknown): Promise<void> {
    await this.exec("UPDATE client_ops SET response = $3::text::jsonb WHERE tenant_id = $1::uuid AND client_op_id = $2", [
      this.tenant,
      opId,
      JSON.stringify(response),
    ]);
  }

  // Memories -----------------------------------------------------------------

  async findMemories(query: MemoryQuery): Promise<StoredMemory[]> {
    const p = new Params();
    const where = memoryWhere(query, p);
    const limit = query.limit !== undefined ? ` LIMIT ${p.add(query.limit)}` : "";
    const offset = query.offset ? ` OFFSET ${p.add(query.offset)}` : "";
    const rows = await this.q(
      `SELECT ${MEMORY_COLUMNS} FROM memories m WHERE ${where} ORDER BY ${ORDER[query.orderBy ?? "updated_desc"]}${limit}${offset}`,
      p.values,
    );
    return rows.map(mapMemory);
  }
  async countMemories(query: MemoryQuery): Promise<number> {
    const p = new Params();
    return num((await this.q(`SELECT count(*)::int AS n FROM memories m WHERE ${memoryWhere(query, p)}`, p.values))[0]?.n ?? 0);
  }
  async memoryStats() {
    const rows = await this.q(
      `SELECT status, scope_kind, tier, coalesce(agent_kind, 'human') AS agent, count(*)::int AS n FROM memories m GROUP BY 1, 2, 3, 4`,
    );
    return rows.map((r) => ({
      status: str(r.status) as MemoryStatus,
      scope_kind: str(r.scope_kind) as ScopeKind,
      tier: str(r.tier) as MemoryTier,
      agent: str(r.agent),
      count: num(r.n),
    }));
  }
  async insertMemory(row: NewMemory): Promise<StoredMemory> {
    await this.exec(
      `INSERT INTO memories (id, tenant_id, workspace, project_id, session_id, agent_install_id, agent_kind, scope_kind, tier,
        kind, status, trust_level, evidence_type, content, context, content_hash, slot_key, subject, attribute, qualifiers,
        importance, confidence, pinned, strength, stability_days, valid_from, target_scope, review_reason, expires_at,
        applies_to_agents, supersedes_id, deletion_generation, is_user_rule)
      VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6::uuid, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
        $19, $20::text::jsonb, $21, $22, $23, $24, $25, $26::timestamptz, $27, $28, $29::timestamptz, $30::text[], $31::uuid, $32, $33)`,
      [
        row.id, row.tenant_id, row.workspace, row.project_id, row.session_id, row.agent_install_id, row.agent_kind,
        row.scope_kind, row.tier, row.kind, row.status, row.trust_level, row.evidence_type, row.content, row.context,
        row.content_hash, row.slot_key, row.subject, row.attribute, JSON.stringify(row.qualifiers), row.importance,
        row.confidence, row.pinned, row.strength, row.stability_days, row.valid_from, row.target_scope, row.review_reason,
        row.expires_at, row.applies_to_agents, row.supersedes_id, row.deletion_generation, row.is_user_rule,
      ],
    );
    const stored = (await this.findMemories({ ids: [row.id] }))[0];
    if (!stored) throw new MemoryError("Inserted memory is not visible to its writer", "forbidden");
    return stored;
  }
  async updateMemory(id: string, patch: MemoryUpdate, expectedVersion?: number): Promise<boolean> {
    if (!isUuid(id)) return false;
    const p = new Params();
    const sets: string[] = [];
    const plain = ["status", "scope_kind", "content", "context", "content_hash", "trust_level", "target_scope", "review_reason", "visibility"] as const;
    for (const key of plain) if (patch[key] !== undefined) sets.push(`${key} = ${p.add(patch[key])}`);
    if (patch.pinned !== undefined) sets.push(`pinned = ${p.add(patch.pinned)}::boolean`);
    if (patch.is_user_rule !== undefined) sets.push(`is_user_rule = ${p.add(patch.is_user_rule)}::boolean`);
    if (patch.importance !== undefined) sets.push(`importance = ${p.add(patch.importance)}::smallint`);
    if (patch.valid_until !== undefined) sets.push(`valid_until = ${p.add(patch.valid_until)}::timestamptz`);
    if (patch.invalidated_at !== undefined) sets.push(`invalidated_at = ${p.add(patch.invalidated_at)}::timestamptz`);
    if (patch.superseded_by !== undefined) sets.push(`superseded_by = ${p.add(patch.superseded_by)}::uuid`);
    if (patch.embedding !== undefined) sets.push(`embedding = ${p.add(vectorLiteral(patch.embedding))}::halfvec(1024)`);
    if (!sets.length) return true;
    const version = expectedVersion !== undefined ? ` AND m.version = ${p.add(expectedVersion)}::int` : "";
    const count = await this.exec(`UPDATE memories m SET ${sets.join(", ")} WHERE m.id = ${p.add(id)}::uuid${version}`, p.values);
    if (!count && expectedVersion !== undefined) {
      const current = (await this.findMemories({ ids: [id] }))[0];
      if (current && current.version !== expectedVersion)
        throw new MemoryError(`Version conflict: memory is at version ${current.version}`, "conflict");
    }
    return count > 0;
  }
  async history(ids: string[]): Promise<VersionRow[]> {
    const valid = ids.filter(isUuid);
    if (!valid.length) return [];
    return (await this.q("SELECT * FROM cortex_policy.visible_history($1::uuid[])", [valid])).map((r) => ({
      memory_id: str(r.memory_id),
      version: num(r.version),
      payload: json(r.payload, {}),
      valid_from: ts(r.valid_from),
      valid_until: tsn(r.valid_until),
      recorded_at: ts(r.recorded_at),
      invalidated_at: tsn(r.invalidated_at),
    }));
  }
  async lockGeneration(): Promise<number> {
    await this.q(`SELECT true AS locked FROM (SELECT pg_advisory_xact_lock_shared(${LEDGER_LOCK})) AS l`);
    return this.currentGeneration();
  }
  async currentGeneration(): Promise<number> {
    return num((await this.q("SELECT cortex_policy.current_deletion_generation()::float8 AS g"))[0]?.g ?? 0);
  }
  async isSuppressed(content: string, target: SuppressionScope): Promise<boolean> {
    const rows = await this.q("SELECT cortex_policy.is_content_suppressed($1, $2::text[], $3::text::jsonb) AS s", [
      contentHash(content),
      hashedShingles(content),
      JSON.stringify(target),
    ]);
    return rows[0]?.s === true;
  }
  async applyFeedback(id: string, signal: FeedbackSignal, values: FeedbackValues, reason: string | null): Promise<string | null> {
    const rows = await this.q("SELECT cortex_policy.apply_memory_feedback($1::uuid, $2, $3::float8, $4::float8, $5::float8, $6) AS review_id", [
      id,
      signal,
      values.strength,
      values.stability_days,
      values.confidence,
      reason,
    ]);
    return strn(rows[0]?.review_id);
  }
  async flagForReview(id: string, reason: string): Promise<string> {
    return str((await this.q("SELECT cortex_policy.flag_memory_for_review($1::uuid, $2) AS id", [id, reason]))[0]?.id);
  }
  async forgetMemory(id: string, reason: string, shingles: string[], purgeSources: boolean, receiptId: string): Promise<number> {
    const rows = await this.q(
      "SELECT cortex_policy.record_scoped_forget($1::uuid, $2, $3::text[], $4::boolean, $5::uuid)::float8 AS g",
      [id, reason, shingles, purgeSources, receiptId],
    );
    return num(rows[0]?.g);
  }

  // Recall channels ------------------------------------------------------------

  async denseChannel(embedding: number[], query: MemoryQuery, k: number) {
    await this.q("SELECT set_config('hnsw.iterative_scan', 'relaxed_order', true), set_config('hnsw.max_scan_tuples', '20000', true)");
    const p = new Params();
    const vector = p.add(vectorLiteral(embedding));
    const where = memoryWhere(query, p);
    const rows = await this.q(
      `SELECT m.id, 1 - (m.embedding <=> ${vector}::halfvec(1024)) AS sim FROM memories m
        WHERE m.embedding IS NOT NULL AND ${where} ORDER BY m.embedding <=> ${vector}::halfvec(1024) LIMIT ${p.add(k)}`,
      p.values,
    );
    return rows.map((r) => ({ id: str(r.id), similarity: num(r.sim) }));
  }
  async lexicalChannels(text: string, terms: string[], query: MemoryQuery, k: number) {
    if (!terms.length) return { fts: [], trigram: [] };
    const p = new Params();
    const tsquery = p.add(terms.slice(0, 64).join(" | "));
    const where = memoryWhere(query, p);
    const fts = await this.q(
      `WITH q AS (SELECT to_tsquery('simple', ${tsquery}) AS qs, to_tsquery('english', ${tsquery}) AS qe)
        SELECT m.id, greatest(ts_rank_cd(m.tsv_simple, q.qs), ts_rank_cd(m.tsv_english, q.qe)) AS rank
        FROM memories m, q WHERE (m.tsv_simple @@ q.qs OR m.tsv_english @@ q.qe) AND ${where}
        ORDER BY rank DESC, m.updated_at DESC LIMIT ${p.add(k)}`,
      p.values,
    );
    await this.q("SELECT set_config('pg_trgm.word_similarity_threshold', '0.5', true)");
    const t = new Params();
    const needle = t.add(terms.join(" ").slice(0, 200) || text.slice(0, 200));
    const trigram = await this.q(
      `SELECT m.id, word_similarity(${needle}, m.content) AS sim FROM memories m
        WHERE ${needle} <% m.content AND ${memoryWhere(query, t)} ORDER BY sim DESC, m.updated_at DESC LIMIT ${t.add(k)}`,
      t.values,
    );
    return {
      fts: fts.map((r) => ({ id: str(r.id), rank: num(r.rank) })),
      trigram: trigram.map((r) => ({ id: str(r.id), similarity: num(r.sim) })),
    };
  }
  async graphChannel(normalizedQuery: string, query: MemoryQuery, k: number, hubCap: number) {
    const p = new Params();
    const text = p.add(normalizedQuery);
    const hub = p.add(hubCap);
    const where = memoryWhere(query, p);
    const rows = await this.q(
      `WITH RECURSIVE seeds AS (
          SELECT e.id FROM entities e
          WHERE (length(e.canonical_name) >= 3 AND (' ' || ${text} || ' ') LIKE
              ('% ' || btrim(regexp_replace(lower(e.canonical_name), '[^[:alnum:]]+', ' ', 'g')) || ' %'))
            OR EXISTS (SELECT 1 FROM unnest(e.aliases) a WHERE length(a) >= 3 AND (' ' || ${text} || ' ') LIKE
              ('% ' || btrim(regexp_replace(lower(a), '[^[:alnum:]]+', ' ', 'g')) || ' %'))
          LIMIT 24
        ),
        walk(id, hops) AS (
          SELECT id, 0 FROM seeds
          UNION
          SELECT CASE WHEN g.subject_id = w.id THEN g.object_id ELSE g.subject_id END, w.hops + 1
          FROM walk w JOIN edges g ON (g.subject_id = w.id OR g.object_id = w.id) AND g.valid_until IS NULL
          WHERE w.hops < 2 AND (SELECT count(*) FROM edges h
            WHERE (h.subject_id = w.id OR h.object_id = w.id) AND h.valid_until IS NULL) <= ${hub}
        ),
        reach AS (SELECT id, min(hops) AS hops FROM walk GROUP BY id)
      SELECT me.memory_id AS id, min(r.hops) AS hops
      FROM reach r JOIN memory_entities me ON me.entity_id = r.id JOIN memories m ON m.id = me.memory_id
      WHERE ${where} GROUP BY me.memory_id ORDER BY min(r.hops), me.memory_id LIMIT ${p.add(k)}`,
      p.values,
    );
    return rows.map((r) => ({ id: str(r.id), hops: num(r.hops) }));
  }
  async prospectiveChannel(terms: string[], paths: string[], query: MemoryQuery, k: number): Promise<string[]> {
    const p = new Params();
    const termParam = p.add(terms);
    const pathParam = p.add(paths);
    const rows = await this.q(
      `SELECT DISTINCT p.memory_id AS id FROM prospective_items p JOIN memories m ON m.id = p.memory_id
        WHERE p.resolved_at IS NULL AND (p.trigger_terms && ${termParam}::text[] OR EXISTS (
          SELECT 1 FROM unnest(p.trigger_paths) tp, unnest(${pathParam}::text[]) qp
          WHERE length(tp) > 0 AND (starts_with(qp, tp) OR starts_with(tp, qp))))
          AND ${memoryWhere(query, p)} LIMIT ${p.add(k)}`,
      p.values,
    );
    return rows.map((r) => str(r.id));
  }
  async logRecall(entry: { query_hash: string; returned_ids: string[]; latency_ms: number; abstained: boolean }): Promise<string> {
    const ctx = this.ctx;
    const id = randomUUID();
    await this.exec(
      `INSERT INTO recall_log (id, tenant_id, principal_id, workspace, project_id, session_id, query_hash, returned_ids, latency_ms, abstained)
        VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid, $6::uuid, $7, $8::uuid[], $9, $10)`,
      [id, ctx.tenantId, ctx.principalId, ctx.workspace, ctx.projectId, ctx.sessionId, entry.query_hash, entry.returned_ids,
        entry.latency_ms, entry.abstained],
    );
    return id;
  }

  // Provenance -----------------------------------------------------------------

  async insertSource(row: NewSource): Promise<void> {
    const ctx = this.ctx;
    const human = ctx.isHumanAdmin && !ctx.agentInstallId;
    await this.exec(
      `INSERT INTO memory_sources (tenant_id, memory_id, workspace, project_id, session_id, agent_kind, scope_kind, quote,
        quote_attested, file_path, commit_sha, message_id)
        VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6, $7, $8, $9, $10, $11, $12)`,
      [ctx.tenantId, row.memory_id, ctx.workspace, ctx.projectId, row.scope_kind === "session" ? ctx.sessionId : null,
        human && row.scope_kind !== "agent_private" ? null : ctx.agentKind, row.scope_kind, row.quote, row.quote_attested,
        row.file_path, row.commit_sha, row.message_id],
    );
  }
  async listSources(memoryIds: string[]): Promise<SourceRow[]> {
    const ids = memoryIds.filter(isUuid);
    if (!ids.length) return [];
    return (await this.q("SELECT * FROM memory_sources WHERE memory_id = ANY($1::uuid[]) ORDER BY created_at", [ids])).map((r) => ({
      id: str(r.id),
      tenant_id: str(r.tenant_id),
      memory_id: str(r.memory_id),
      workspace: str(r.workspace),
      project_id: strn(r.project_id),
      session_id: strn(r.session_id),
      agent_kind: strn(r.agent_kind) as AgentKind | null,
      scope_kind: str(r.scope_kind) as ScopeKind,
      quote: strn(r.quote),
      quote_attested: r.quote_attested === true,
      file_path: strn(r.file_path),
      commit_sha: strn(r.commit_sha),
      message_id: strn(r.message_id),
      created_at: ts(r.created_at),
    }));
  }
  async insertEvent(memoryId: string, type: string, payload: Record<string, unknown>): Promise<void> {
    await this.exec(
      "INSERT INTO memory_events (tenant_id, memory_id, event_type, principal_id, payload) VALUES ($1::uuid, $2::uuid, $3, $4, $5::text::jsonb)",
      [this.tenant, memoryId, type, this.ctx.principalId, JSON.stringify(payload)],
    );
  }
  async listEvents(memoryId: string): Promise<EventRow[]> {
    if (!isUuid(memoryId)) return [];
    return (await this.q("SELECT * FROM memory_events WHERE memory_id = $1::uuid ORDER BY created_at, id", [memoryId])).map((r) => ({
      id: str(r.id),
      tenant_id: str(r.tenant_id),
      memory_id: str(r.memory_id),
      event_type: str(r.event_type),
      principal_id: str(r.principal_id),
      payload: json(r.payload, {}),
      created_at: ts(r.created_at),
    }));
  }

  // Prospective ----------------------------------------------------------------

  async insertProspective(row: NewProspective): Promise<void> {
    await this.exec(
      `INSERT INTO prospective_items (tenant_id, memory_id, handoff_to, trigger_paths, trigger_terms, due_at)
        VALUES ($1::uuid, $2::uuid, $3, $4::text[], $5::text[], $6::timestamptz)`,
      [this.tenant, row.memory_id, row.handoff_to, row.trigger_paths, row.trigger_terms, row.due_at],
    );
  }
  async listProspective(filter: { memoryIds?: string[]; unresolvedOnly?: boolean; handoffTo?: string; limit?: number }) {
    const p = new Params();
    const w = ["true"];
    if (filter.memoryIds) w.push(`p.memory_id = ANY(${p.add(filter.memoryIds.filter(isUuid))}::uuid[])`);
    if (filter.unresolvedOnly) w.push("p.resolved_at IS NULL AND m.status IN ('active', 'pending_review')");
    if (filter.handoffTo) w.push(`p.handoff_to = ${p.add(filter.handoffTo)}`);
    const rows = await this.q(
      `SELECT p.* FROM prospective_items p JOIN memories m ON m.id = p.memory_id WHERE ${w.join(" AND ")}
        ORDER BY m.created_at DESC, p.id LIMIT ${p.add(filter.limit ?? 500)}`,
      p.values,
    );
    return rows.map(mapProspective);
  }

  // Reviews, conflicts & telemetry --------------------------------------------

  async insertReview(row: NewReview): Promise<ReviewRow> {
    const id = randomUUID();
    await this.exec(
      `INSERT INTO review_items (id, tenant_id, memory_id, reason, target_scope, proposed_content)
        VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6)`,
      [id, this.tenant, row.memory_id, row.reason, row.target_scope, row.proposed_content],
    );
    return (await this.listReviews({ ids: [id] }))[0]!;
  }
  async listReviews(filter: { state?: "open" | "resolved"; memoryIds?: string[]; ids?: string[] }): Promise<ReviewRow[]> {
    const p = new Params();
    const w = ["true"];
    if (filter.state) w.push(`r.state = ${p.add(filter.state)}`);
    if (filter.memoryIds) w.push(`r.memory_id = ANY(${p.add(filter.memoryIds.filter(isUuid))}::uuid[])`);
    if (filter.ids) w.push(`r.id = ANY(${p.add(filter.ids.filter(isUuid))}::uuid[])`);
    return (await this.q(`SELECT r.* FROM review_items r WHERE ${w.join(" AND ")} ORDER BY r.created_at DESC`, p.values)).map(mapReview);
  }
  async updateReview(id: string, patch: ReviewUpdate): Promise<boolean> {
    return (
      (await this.exec(
        `UPDATE review_items SET state = $2, decision = $3, resolved_by = $4, resolved_at = $5::timestamptz, resolution_note = $6,
          target_scope = coalesce($7, target_scope), proposed_content = CASE WHEN $8::boolean THEN $9 ELSE proposed_content END
          WHERE id = $1::uuid`,
        [id, patch.state, patch.decision, patch.resolved_by, patch.resolved_at, patch.resolution_note, patch.target_scope ?? null,
          patch.proposed_content !== undefined, patch.proposed_content ?? null],
      )) > 0
    );
  }
  async insertConflict(row: NewConflict): Promise<ConflictRow> {
    const id = randomUUID();
    await this.exec(
      `INSERT INTO conflicts (id, tenant_id, memory_a_id, memory_b_id, slot_key, reason) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6)`,
      [id, this.tenant, row.memory_a_id, row.memory_b_id, row.slot_key, row.reason],
    );
    return (await this.listConflicts({ ids: [id] }))[0] ?? {
      id,
      tenant_id: this.tenant,
      ...row,
      state: "open",
      resolution: null,
      resolved_by: null,
      resolved_at: null,
      created_at: new Date().toISOString(),
    };
  }
  async listConflicts(filter: { state?: "open" | "resolved"; memoryId?: string; ids?: string[] }): Promise<ConflictRow[]> {
    const p = new Params();
    const w = ["true"];
    if (filter.state) w.push(`c.state = ${p.add(filter.state)}`);
    if (filter.memoryId) {
      const id = p.add(isUuid(filter.memoryId) ? filter.memoryId : null);
      w.push(`(c.memory_a_id = ${id}::uuid OR c.memory_b_id = ${id}::uuid)`);
    }
    if (filter.ids) w.push(`c.id = ANY(${p.add(filter.ids.filter(isUuid))}::uuid[])`);
    return (await this.q(`SELECT c.* FROM conflicts c WHERE ${w.join(" AND ")} ORDER BY c.created_at DESC`, p.values)).map(mapConflict);
  }
  async updateConflict(id: string, patch: ConflictUpdate): Promise<boolean> {
    return (
      (await this.exec(
        "UPDATE conflicts SET state = $2, resolution = $3, resolved_by = $4, resolved_at = $5::timestamptz WHERE id = $1::uuid",
        [id, patch.state, patch.resolution, patch.resolved_by, patch.resolved_at],
      )) > 0
    );
  }
  async insertTelemetry(row: NewTelemetry): Promise<void> {
    await this.exec(
      `INSERT INTO training_telemetry (tenant_id, task_type, input_payload, proposed_output, human_action, final_output)
        VALUES ($1::uuid, $2, $3::text::jsonb, $4::text::jsonb, $5, $6::text::jsonb)`,
      [this.tenant, row.task_type, JSON.stringify(row.input_payload), JSON.stringify(row.proposed_output), row.human_action,
        JSON.stringify(row.final_output)],
    );
  }
  async countTelemetry(): Promise<number> {
    return num((await this.q("SELECT count(*)::int AS n FROM training_telemetry"))[0]?.n ?? 0);
  }

  // Graph & cards --------------------------------------------------------------

  async listEntities(filter: { workspace?: string; projectId?: string; memoryId?: string; limit?: number }): Promise<EntityRow[]> {
    const p = new Params();
    const w = ["true"];
    if (filter.workspace) w.push(`e.workspace = ${p.add(filter.workspace)}`);
    if (filter.projectId) w.push(`e.project_id = ${p.add(isUuid(filter.projectId) ? filter.projectId : null)}::uuid`);
    if (filter.memoryId)
      w.push(`EXISTS (SELECT 1 FROM memory_entities x WHERE x.entity_id = e.id AND x.memory_id = ${p.add(isUuid(filter.memoryId) ? filter.memoryId : null)}::uuid)`);
    const rows = await this.q(
      `SELECT e.id, e.tenant_id, e.workspace, e.project_id, e.canonical_name, e.type, e.aliases, e.description, e.created_at,
          (SELECT count(*)::int FROM memory_entities me JOIN memories mm ON mm.id = me.memory_id
            WHERE me.entity_id = e.id AND mm.status <> 'forgotten') AS mention_count,
          coalesce((SELECT array_agg(c.memory_id::text) FROM (SELECT me.memory_id FROM memory_entities me
            JOIN memories mm ON mm.id = me.memory_id WHERE me.entity_id = e.id AND mm.status <> 'forgotten'
            ORDER BY mm.updated_at DESC LIMIT 20) c), '{}') AS cited
        FROM entities e WHERE ${w.join(" AND ")} ORDER BY mention_count DESC, e.canonical_name LIMIT ${p.add(filter.limit ?? 1000)}`,
      p.values,
    );
    return rows.map((r) => ({
      id: str(r.id),
      tenant_id: str(r.tenant_id),
      workspace: str(r.workspace),
      project_id: strn(r.project_id),
      canonical_name: str(r.canonical_name),
      type: str(r.type),
      aliases: strings(r.aliases),
      description: str(r.description ?? ""),
      created_at: ts(r.created_at),
      mention_count: num(r.mention_count),
      cited_memory_ids: strings(r.cited),
    }));
  }
  async listEdges(filter: { entityIds?: string[]; memoryId?: string }): Promise<EdgeRow[]> {
    const p = new Params();
    const w = ["true"];
    if (filter.entityIds) {
      const ids = p.add(filter.entityIds.filter(isUuid));
      w.push(`(g.subject_id = ANY(${ids}::uuid[]) OR g.object_id = ANY(${ids}::uuid[]))`);
    }
    if (filter.memoryId) w.push(`g.evidence_memory_id = ${p.add(isUuid(filter.memoryId) ? filter.memoryId : null)}::uuid`);
    return (await this.q(`SELECT g.* FROM edges g WHERE ${w.join(" AND ")} ORDER BY g.weight DESC, g.id`, p.values)).map((r) => ({
      id: str(r.id),
      tenant_id: str(r.tenant_id),
      subject_id: str(r.subject_id),
      predicate: str(r.predicate),
      object_id: str(r.object_id),
      weight: num(r.weight),
      confidence: num(r.confidence),
      valid_from: ts(r.valid_from),
      valid_until: tsn(r.valid_until),
      evidence_memory_id: str(r.evidence_memory_id),
    }));
  }
  async upsertEntity(row: NewEntity): Promise<string> {
    const rows = await this.q(
      `INSERT INTO entities (tenant_id, workspace, project_id, canonical_name, type, aliases, description)
        VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6::text[], $7)
        ON CONFLICT (tenant_id, workspace, project_id, type, canonical_name) DO UPDATE SET
          aliases = entities.aliases || coalesce((SELECT array_agg(a) FROM unnest(EXCLUDED.aliases) a WHERE a <> ALL(entities.aliases)), '{}'),
          description = CASE WHEN EXCLUDED.description <> '' THEN EXCLUDED.description ELSE entities.description END
        RETURNING id`,
      [this.tenant, row.workspace, row.project_id, row.canonical_name, row.type, row.aliases, row.description],
    );
    return str(rows[0]?.id);
  }
  async linkEntity(memoryId: string, entityId: string): Promise<boolean> {
    return (
      (await this.exec(
        "INSERT INTO memory_entities (tenant_id, memory_id, entity_id) VALUES ($1::uuid, $2::uuid, $3::uuid) ON CONFLICT DO NOTHING",
        [this.tenant, memoryId, entityId],
      )) > 0
    );
  }
  async insertEdge(row: NewEdge): Promise<boolean> {
    return (
      (await this.exec(
        `INSERT INTO edges (tenant_id, subject_id, predicate, object_id, weight, confidence, evidence_memory_id)
          SELECT $1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7::uuid
          WHERE NOT EXISTS (SELECT 1 FROM edges g WHERE g.subject_id = $2::uuid AND g.predicate = $3 AND g.object_id = $4::uuid
            AND g.evidence_memory_id = $7::uuid AND g.valid_until IS NULL)`,
        [this.tenant, row.subject_id, row.predicate, row.object_id, row.weight, row.confidence, row.evidence_memory_id],
      )) > 0
    );
  }
  async listCards(filter: { workspace?: string; projectId?: string | null; ids?: string[] }): Promise<CardRow[]> {
    const p = new Params();
    const w = ["true"];
    if (filter.workspace) w.push(`c.workspace = ${p.add(filter.workspace)}`);
    if (filter.projectId !== undefined)
      w.push(filter.projectId === null ? "c.project_id IS NULL" : `c.project_id = ${p.add(isUuid(filter.projectId) ? filter.projectId : null)}::uuid`);
    if (filter.ids) w.push(`c.id = ANY(${p.add(filter.ids.filter(isUuid))}::uuid[])`);
    return (
      await this.q(
        `SELECT c.id, c.tenant_id, c.workspace, c.project_id, c.kind, c.title, c.markdown, c.cited_memory_ids::text[] AS cited_memory_ids,
          c.refreshed_at, c.version, c.card FROM mental_models c WHERE ${w.join(" AND ")} ORDER BY c.refreshed_at DESC`,
        p.values,
      )
    ).map(mapCard);
  }
  async saveCard(row: NewCard): Promise<void> {
    await this.exec(
      `INSERT INTO mental_models (id, tenant_id, workspace, project_id, kind, title, markdown, cited_memory_ids, card)
        VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7, $8::uuid[], $9::text::jsonb)
        ON CONFLICT (id) DO UPDATE SET workspace = EXCLUDED.workspace, project_id = EXCLUDED.project_id, kind = EXCLUDED.kind,
          title = EXCLUDED.title, markdown = EXCLUDED.markdown, cited_memory_ids = EXCLUDED.cited_memory_ids, card = EXCLUDED.card,
          version = mental_models.version + 1, refreshed_at = now()`,
      [row.id, this.tenant, row.workspace, row.project_id, row.kind, row.title, row.markdown, row.cited_memory_ids.filter(isUuid),
        JSON.stringify(row.card)],
    );
  }

  // Forget audit ---------------------------------------------------------------

  async listSuppressions(): Promise<SuppressionRow[]> {
    return (
      await this.q(
        `SELECT id, tenant_id, kind, value, shingles, scope, reason, deletion_generation::float8 AS deletion_generation, created_at
          FROM suppressions ORDER BY deletion_generation DESC, created_at DESC`,
      )
    ).map((r) => ({
      id: str(r.id),
      tenant_id: str(r.tenant_id),
      kind: str(r.kind) as SuppressionRow["kind"],
      value: str(r.value),
      shingles: strings(r.shingles),
      scope: json<SuppressionScope | null>(r.scope, null),
      reason: str(r.reason),
      deletion_generation: num(r.deletion_generation),
      created_at: ts(r.created_at),
    }));
  }
  async listLedger(): Promise<LedgerRow[]> {
    return (
      await this.q(
        `SELECT tenant_id, generation::float8 AS generation, target_memory_id, content_hash, shingles, scope, reason, purged_at,
          created_at, receipt_id, actor FROM deletion_ledger ORDER BY generation DESC`,
      )
    ).map((r) => ({
      tenant_id: str(r.tenant_id),
      generation: num(r.generation),
      target_memory_id: str(r.target_memory_id),
      content_hash: str(r.content_hash),
      shingles: strings(r.shingles),
      scope: json<SuppressionScope | null>(r.scope, null),
      reason: str(r.reason),
      purged_at: tsn(r.purged_at),
      created_at: ts(r.created_at),
      receipt_id: strn(r.receipt_id),
      actor: strn(r.actor),
    }));
  }

  // Activity, settings & counts --------------------------------------------------

  async insertActivity(row: NewActivity): Promise<void> {
    await this.exec(
      `INSERT INTO activity_log (tenant_id, principal_id, type, agent_kind, summary, detail, scope, memory_id)
        VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8::uuid)`,
      [this.tenant, this.ctx.principalId, row.type, row.agent_kind, row.summary, row.detail ?? null, row.scope ?? null, row.memory_id ?? null],
    );
  }
  async listActivity(limit: number): Promise<ActivityEvent[]> {
    return (await this.q("SELECT * FROM activity_log ORDER BY created_at DESC, id LIMIT $1", [limit])).map((r) => ({
      id: str(r.id),
      type: str(r.type),
      agent_kind: str(r.agent_kind) as ActivityEvent["agent_kind"],
      summary: str(r.summary),
      ...(r.detail ? { detail: str(r.detail) } : {}),
      ...(r.scope ? { scope: str(r.scope) as ScopeKind } : {}),
      ...(r.memory_id ? { memory_id: str(r.memory_id) } : {}),
      created_at: ts(r.created_at),
    }));
  }
  async getSettingsRow(): Promise<SettingsRow | undefined> {
    const r = (await this.q("SELECT settings, worker_state FROM runtime_settings WHERE tenant_id = $1::uuid", [this.tenant]))[0];
    return r ? { settings: json(r.settings, {}), worker_state: json(r.worker_state, {}) } : undefined;
  }
  async saveSettingsRow(row: SettingsRow): Promise<void> {
    await this.exec(
      `INSERT INTO runtime_settings (tenant_id, settings, worker_state, updated_by) VALUES ($1::uuid, $2::text::jsonb, $3::text::jsonb, $4)
        ON CONFLICT (tenant_id) DO UPDATE SET settings = EXCLUDED.settings, worker_state = EXCLUDED.worker_state,
          updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [this.tenant, JSON.stringify(row.settings), JSON.stringify(row.worker_state), this.ctx.principalId],
    );
  }
  async overviewCounts(): Promise<OverviewCounts> {
    const r = (
      await this.q(`SELECT
        (SELECT count(*)::int FROM review_items WHERE state = 'open') AS open_reviews,
        (SELECT count(*)::int FROM conflicts WHERE state = 'open') AS open_conflicts,
        (SELECT count(*)::int FROM entities) AS entities,
        (SELECT count(*)::int FROM mental_models) AS cards,
        (SELECT count(*)::int FROM agent_installs WHERE revoked_at IS NULL AND quarantined_at IS NULL) AS active_tokens,
        (SELECT count(*)::int FROM jobs WHERE state = 'queued') AS queued_jobs,
        (SELECT count(*)::int FROM jobs WHERE state = 'running') AS running_jobs`)
    )[0]!;
    return {
      open_reviews: num(r.open_reviews),
      open_conflicts: num(r.open_conflicts),
      entities: num(r.entities),
      cards: num(r.cards),
      active_tokens: num(r.active_tokens),
      queued_jobs: num(r.queued_jobs),
      running_jobs: num(r.running_jobs),
    };
  }

  // Budget, jobs & outbox --------------------------------------------------------

  async lockBudget(): Promise<void> {
    await this.q("SELECT true AS locked FROM (SELECT pg_advisory_xact_lock(hashtext('cortex_budget:' || $1))) AS l", [this.tenant]);
  }
  async usageSince(since: string, staleReservationsBefore: string): Promise<UsageRow> {
    const r = (
      await this.q(
        `SELECT
          coalesce(sum(cost_usd) FILTER (WHERE status <> 'reserved'), 0)::float8 AS cost,
          coalesce(sum(reserved_cost_usd) FILTER (WHERE status = 'reserved' AND created_at >= $2::timestamptz), 0)::float8 AS reserved,
          coalesce(sum(input_tokens + output_tokens) FILTER (WHERE status <> 'reserved'), 0)::float8 AS tokens,
          coalesce(sum(reserved_tokens) FILTER (WHERE status = 'reserved' AND created_at >= $2::timestamptz), 0)::float8 AS reserved_tokens
        FROM operations WHERE coalesce(settled_at, created_at) >= $1::timestamptz`,
        [since, staleReservationsBefore],
      )
    )[0]!;
    return { cost_usd: num(r.cost), reserved_usd: num(r.reserved), tokens: num(r.tokens), reserved_tokens: num(r.reserved_tokens) };
  }
  async insertOperation(row: NewOperation): Promise<string> {
    const id = randomUUID();
    await this.exec(
      `INSERT INTO operations (id, tenant_id, model, status, reserved_cost_usd, reserved_tokens) VALUES ($1::uuid, $2::uuid, $3, 'reserved', $4, $5)`,
      [id, this.tenant, row.model, row.reserved_cost_usd, row.reserved_tokens],
    );
    return id;
  }
  async settleOperation(id: string, patch: OperationUpdate): Promise<boolean> {
    if (!isUuid(id)) return false;
    return (
      (await this.exec(
        `UPDATE operations SET status = $2, cost_usd = $3, input_tokens = $4, output_tokens = $5, reserved_cost_usd = 0,
          reserved_tokens = 0, settled_at = $6::timestamptz WHERE id = $1::uuid AND status = 'reserved'`,
        [id, patch.status, patch.cost_usd, patch.input_tokens, patch.output_tokens, patch.settled_at],
      )) > 0
    );
  }
  async insertJob(row: NewJob): Promise<string> {
    const id = randomUUID();
    await this.exec(
      `INSERT INTO jobs (id, tenant_id, kind, payload, available_at, deletion_generation_at_enqueue)
        VALUES ($1::uuid, $2::uuid, $3, $4::text::jsonb, $5::timestamptz, $6)`,
      [id, this.tenant, row.kind, JSON.stringify(row.payload), row.available_at, row.deletion_generation_at_enqueue],
    );
    return id;
  }
  async claimJob(workerId: string, now: string, staleBefore: string): Promise<Job | undefined> {
    const rows = await this.q(
      `UPDATE jobs j SET state = 'running', locked_at = $2::timestamptz, locked_by = $1, attempts = j.attempts + 1
        WHERE j.id = (SELECT q.id FROM jobs q
          WHERE (q.state = 'queued' AND q.available_at <= $2::timestamptz) OR (q.state = 'running' AND q.locked_at < $3::timestamptz)
          ORDER BY q.available_at, q.id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING j.*`,
      [workerId, now, staleBefore],
    );
    return rows[0] ? mapJob(rows[0]) : undefined;
  }
  async getJob(id: string): Promise<Job | undefined> {
    if (!isUuid(id)) return undefined;
    const rows = await this.q("SELECT * FROM jobs WHERE id = $1::uuid", [id]);
    return rows[0] ? mapJob(rows[0]) : undefined;
  }
  async updateJob(id: string, patch: JobUpdate): Promise<boolean> {
    return (
      (await this.exec(
        `UPDATE jobs SET state = $2, last_error = $3, finished_at = $4::timestamptz,
          available_at = coalesce($5::timestamptz, available_at), locked_at = CASE WHEN $2 = 'running' THEN locked_at END
          WHERE id = $1::uuid`,
        [id, patch.state, patch.last_error, patch.finished_at, patch.available_at ?? null],
      )) > 0
    );
  }
  async insertOutbox(row: { memory_id: string | null; operation: "upsert" | "delete"; path: string }): Promise<void> {
    await this.exec("INSERT INTO vault_outbox (tenant_id, memory_id, operation, path) VALUES ($1::uuid, $2::uuid, $3, $4)", [
      this.tenant,
      row.memory_id,
      row.operation,
      row.path,
    ]);
  }
  async listOutbox(limit: number): Promise<OutboxRow[]> {
    return (await this.q("SELECT * FROM vault_outbox WHERE processed_at IS NULL ORDER BY created_at, id LIMIT $1", [limit])).map((r) => ({
      id: str(r.id),
      tenant_id: str(r.tenant_id),
      memory_id: strn(r.memory_id),
      operation: str(r.operation) as OutboxRow["operation"],
      path: str(r.path),
      processed_at: tsn(r.processed_at),
      created_at: ts(r.created_at),
    }));
  }
  async markOutbox(id: string): Promise<boolean> {
    if (!isUuid(id)) return false;
    return (await this.exec("UPDATE vault_outbox SET processed_at = now() WHERE id = $1::uuid AND processed_at IS NULL", [id])) > 0;
  }

  // Learning & research ----------------------------------------------------------

  async ensureConcept(concept: string): Promise<ConceptRow> {
    const ctx = this.ctx;
    await this.exec(
      `INSERT INTO learning_concepts (tenant_id, workspace, project_id, concept) VALUES ($1::uuid, $2, $3::uuid, $4)
        ON CONFLICT (tenant_id, workspace, project_id, concept) DO NOTHING`,
      [ctx.tenantId, ctx.workspace, ctx.projectId, concept],
    );
    const r = (
      await this.q("SELECT * FROM learning_concepts WHERE workspace = $1 AND project_id = $2::uuid AND concept = $3", [
        ctx.workspace,
        ctx.projectId,
        concept,
      ])
    )[0];
    if (!r) throw new MemoryError("Concept not visible", "forbidden");
    return {
      id: str(r.id),
      workspace: str(r.workspace),
      project_id: str(r.project_id),
      concept: str(r.concept),
      due_at: tsn(r.due_at),
      created_at: ts(r.created_at),
    };
  }
  async insertAttempt(row: { concept_id: string; memory_id: string; response: string; correct: boolean }): Promise<string> {
    const id = randomUUID();
    await this.exec(
      `INSERT INTO learning_attempts (id, tenant_id, concept_id, memory_id, response, correct) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6)`,
      [id, this.tenant, row.concept_id, row.memory_id, row.response, row.correct],
    );
    return id;
  }
  async listConcepts(limit: number): Promise<Array<ConceptRow & { attempts: AttemptRow[] }>> {
    const rows = await this.q(
      `SELECT c.id, c.workspace, c.project_id, c.concept, c.due_at, c.created_at,
          coalesce(json_agg(json_build_object('id', a.id, 'memory_id', a.memory_id, 'correct', a.correct, 'created_at', a.created_at)
            ORDER BY a.created_at) FILTER (WHERE a.id IS NOT NULL), '[]') AS attempts
        FROM learning_concepts c LEFT JOIN learning_attempts a ON a.concept_id = c.id
        GROUP BY c.id ORDER BY c.created_at LIMIT $1`,
      [limit],
    );
    return rows.map((r) => ({
      id: str(r.id),
      workspace: str(r.workspace),
      project_id: str(r.project_id),
      concept: str(r.concept),
      due_at: tsn(r.due_at),
      created_at: ts(r.created_at),
      attempts: json<Array<Record<string, unknown>>>(r.attempts, []).map((a) => ({
        id: str(a.id),
        concept_id: str(r.id),
        memory_id: str(a.memory_id),
        correct: a.correct === true,
        created_at: ts(a.created_at),
      })),
    }));
  }
  async insertClaim(memoryId: string, claim: string): Promise<string> {
    const id = randomUUID();
    await this.exec("INSERT INTO research_claims (id, tenant_id, memory_id, claim) VALUES ($1::uuid, $2::uuid, $3::uuid, $4)", [
      id,
      this.tenant,
      memoryId,
      claim,
    ]);
    return id;
  }
  async insertClaimEvidence(claimId: string, memoryId: string): Promise<void> {
    await this.exec("INSERT INTO claim_evidence (tenant_id, claim_id, memory_id) VALUES ($1::uuid, $2::uuid, $3::uuid)", [
      this.tenant,
      claimId,
      memoryId,
    ]);
  }
  async listClaims(limit: number): Promise<ClaimRow[]> {
    return (
      await this.q(
        `SELECT c.id, c.memory_id, c.claim, c.created_at,
            coalesce(array_agg(e.memory_id::text ORDER BY e.created_at) FILTER (WHERE e.id IS NOT NULL), '{}') AS evidence
          FROM research_claims c LEFT JOIN claim_evidence e ON e.claim_id = c.id
          GROUP BY c.id ORDER BY c.created_at DESC LIMIT $1`,
        [limit],
      )
    ).map((r) => ({
      id: str(r.id),
      memory_id: str(r.memory_id),
      claim: str(r.claim),
      evidence_ids: strings(r.evidence),
      created_at: ts(r.created_at),
    }));
  }
}

class PgBackend implements Backend {
  readonly kind = "postgres" as const;

  constructor(
    private readonly db: SqlDriver,
    private readonly options: AccessOptions,
  ) {}

  async run<T>(ctx: AccessContext, fn: (tx: BackendTx) => Promise<T>): Promise<T> {
    try {
      return await this.db.begin(async (sql) => {
        await applyAccessContext(sql, ctx, this.options);
        return fn(new PgTx(sql, ctx));
      });
    } catch (error) {
      mapError(error);
    }
  }

  async authenticate(tokenHash: string): Promise<AuthenticatedInstall | null> {
    try {
      return await this.db.begin(async (sql) => {
        const role = this.options.role === undefined ? "cortex_app" : this.options.role;
        if (role) await sql.query("SELECT set_config('role', $1, true)", [role]);
        const row = (await sql.query("SELECT * FROM cortex_policy.authenticate_install_v2($1)", [tokenHash]))[0];
        if (!row) return null;
        const { token_prefix: _prefix, last_seen_at: _seen, revoked_at: _revoked, ...install } = mapInstall(row);
        return install;
      });
    } catch (error) {
      mapError(error);
    }
  }

  close(): Promise<void> {
    return this.db.close();
  }
}

export interface PgMemoryStoreOptions extends EngineOptions, AccessOptions {}

/** PostgreSQL 17 store. Every request runs in one RLS-bound transaction as `cortex_app`. */
export class PgMemoryStore extends StoreEngine implements MemoryStore {
  constructor(db: SqlDriver | postgres.Sql | PGliteLike, options: PgMemoryStoreOptions) {
    super(new PgBackend(toDriver(db), { ...(options.role !== undefined ? { role: options.role } : {}) }), options);
  }
}
