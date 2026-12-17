import { randomUUID } from "node:crypto";
import {
  canRecallSource,
  canReadMemory,
  canWriteScope,
  matchesSuppression,
  MemoryError,
  normalizeForHash,
  words,
} from "@cortex/kernel";
import type { AccessContext, ActivityEvent, AgentKind, ScopeKind, SuppressionScope } from "@cortex/kernel";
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
import type { AuthenticatedInstall, Job, ProjectResolution } from "./dto";
import { StoreEngine } from "./engine";
import type { EngineOptions } from "./engine";
import { isUuid, vaultPath } from "./logic";
import { memberOf, memoryVisible, REVIEW_KINDS } from "./policy";
import { seedPreviewData } from "./seed";
import type { MemoryStore } from "./store";
import { scopeOf } from "./views";

export const DEFAULT_TENANT_ID = "00000000-0000-4000-8000-000000000001";

type MemoryRow = StoredMemory & { embedding?: number[] };
type InstallRecord = InstallRow & { token_hash: string };

interface VersionRecord {
  tenant_id: string;
  memory_id: string;
  version: number;
  snapshot: Record<string, unknown>;
  payload: Record<string, unknown> | null;
  valid_from: string;
  valid_until: string | null;
  recorded_at: string;
  invalidated_at: string | null;
}

/** Plain-data state of the preview store; mirrors the PostgreSQL tables. */
export interface MemoryState {
  tenants: Set<string>;
  workspaces: Set<string>;
  projects: Map<string, ProjectRow>;
  aliases: Array<{ tenant_id: string; workspace: string; project_id: string; alias: string }>;
  installs: Map<string, InstallRecord>;
  sessions: Map<string, SessionRow>;
  ops: Map<string, { principal_id: string; workspace: string; project_id: string | null; session_id: string | null; request_hash: string; response: unknown }>;
  memories: Map<string, MemoryRow>;
  versions: VersionRecord[];
  sources: SourceRow[];
  events: EventRow[];
  prospective: ProspectiveRow[];
  reviews: ReviewRow[];
  conflicts: ConflictRow[];
  telemetry: Array<NewTelemetry & { id: string; tenant_id: string; created_at: string }>;
  entities: Map<string, Omit<EntityRow, "mention_count" | "cited_memory_ids">>;
  memoryEntities: Array<{ tenant_id: string; memory_id: string; entity_id: string }>;
  edges: EdgeRow[];
  cards: Map<string, CardRow>;
  suppressions: SuppressionRow[];
  ledger: LedgerRow[];
  ledgerSequence: number;
  activity: Array<ActivityEvent & { tenant_id: string; principal_id: string }>;
  settings: Map<string, SettingsRow>;
  operations: Array<{
    id: string;
    tenant_id: string;
    model: string;
    status: string;
    reserved_cost_usd: number;
    reserved_tokens: number;
    cost_usd: number;
    input_tokens: number;
    output_tokens: number;
    created_at: string;
    settled_at: string | null;
  }>;
  jobs: Map<string, Job & { finished_at: string | null }>;
  outbox: OutboxRow[];
  recallLog: Array<{ id: string; tenant_id: string; principal_id: string; returned_ids: string[]; created_at: string }>;
  concepts: Array<ConceptRow & { tenant_id: string }>;
  attempts: Array<AttemptRow & { tenant_id: string; response: string }>;
  claims: Array<{ id: string; tenant_id: string; memory_id: string; claim: string; created_at: string }>;
  claimEvidence: Array<{ id: string; tenant_id: string; claim_id: string; memory_id: string; created_at: string }>;
}

export function emptyState(): MemoryState {
  return {
    tenants: new Set(),
    workspaces: new Set(),
    projects: new Map(),
    aliases: [],
    installs: new Map(),
    sessions: new Map(),
    ops: new Map(),
    memories: new Map(),
    versions: [],
    sources: [],
    events: [],
    prospective: [],
    reviews: [],
    conflicts: [],
    telemetry: [],
    entities: new Map(),
    memoryEntities: [],
    edges: [],
    cards: new Map(),
    suppressions: [],
    ledger: [],
    ledgerSequence: 0,
    activity: [],
    settings: new Map(),
    operations: [],
    jobs: new Map(),
    outbox: [],
    recallLog: [],
    concepts: [],
    attempts: [],
    claims: [],
    claimEvidence: [],
  };
}

const copy = <T>(value: T): T => structuredClone(value);
const forbidden = (message = "Not permitted by access policy") => new MemoryError(message, "forbidden");
const DERIVED: ReadonlySet<string> = new Set([
  "embedding",
  "has_embedding",
  "strength",
  "stability_days",
  "confidence",
  "retrieval_count",
  "reinforcement_count",
  "last_reinforced_at",
  "updated_at",
  "recorded_at",
  "version",
]);

function payloadOf(row: MemoryRow): Record<string, unknown> {
  const { embedding: _e, has_embedding: _h, ...rest } = row;
  return copy(rest) as Record<string, unknown>;
}

function sameRevision(a: MemoryRow, b: MemoryRow): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((k) => !DERIVED.has(k)));
  return [...keys].every((k) => JSON.stringify((a as Record<string, unknown>)[k]) === JSON.stringify((b as Record<string, unknown>)[k]));
}

/** Mirrors the memories CHECK constraints. */
function assertConstraints(row: MemoryRow): void {
  const fail = (message: string) => {
    throw new MemoryError(message, "invalid");
  };
  if (row.session_id && !row.project_id) fail("Session rows require a project");
  if (["project", "session", "agent_private"].includes(row.scope_kind) && !row.project_id) fail(`${row.scope_kind} scope requires a project`);
  if (row.scope_kind === "session" && !row.session_id) fail("Session scope requires a session");
  if (row.scope_kind === "agent_private" && !row.agent_kind) fail("agent_private scope requires an agent kind");
  if (row.status === "pending_review" && (!row.session_id || !row.target_scope || !row.review_reason))
    fail("Pending rows require session, target scope and reason");
  if (row.is_user_rule && row.trust_level !== "human") fail("Only human memories can be user rules");
  if (row.importance < 1 || row.importance > 10) fail("importance out of range");
  if (row.stability_days < 0.1 || row.stability_days > 3650) fail("stability out of range");
  if ([row.confidence, row.strength].some((n) => n < 0 || n > 1)) fail("confidence or strength out of range");
}

function trigrams(word: string): Set<string> {
  const padded = `  ${word} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i++) out.add(padded.slice(i, i + 3));
  return out;
}
function trigramSimilarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter || 1);
}
/** A light suffix stripper standing in for the `english` text-search configuration. */
function stem(word: string): string {
  return word.replace(/(?:ing|ed|es|s)$/u, "") || word;
}
function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

const ORDER: Record<MemoryOrder, (a: MemoryRow, b: MemoryRow) => number> = {
  updated_desc: (a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id),
  created_asc: (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
  pinned_updated: (a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id),
  priority: (a, b) =>
    Number(b.is_user_rule) - Number(a.is_user_rule) ||
    Number(b.pinned) - Number(a.pinned) ||
    b.importance - a.importance ||
    b.updated_at.localeCompare(a.updated_at) ||
    a.id.localeCompare(b.id),
  valid_from_desc: (a, b) => b.valid_from.localeCompare(a.valid_from) || a.id.localeCompare(b.id),
};

function matchesQuery(row: MemoryRow, q: MemoryQuery): boolean {
  if (q.ids && !q.ids.includes(row.id)) return false;
  if (q.statuses && !q.statuses.includes(row.status)) return false;
  if (q.scopes && !q.scopes.includes(row.scope_kind)) return false;
  if (q.kinds && !q.kinds.includes(row.kind)) return false;
  if (q.tiers && !q.tiers.includes(row.tier)) return false;
  if (q.workspace && row.workspace !== q.workspace) return false;
  if (q.projectId !== undefined && row.project_id !== q.projectId) return false;
  if (q.slotKey && row.slot_key !== q.slotKey) return false;
  if (q.contentHash && row.content_hash !== q.contentHash) return false;
  if (q.installId && row.agent_install_id !== q.installId) return false;
  if (q.agent && (q.agent === "human" ? row.agent_kind !== null : row.agent_kind !== q.agent)) return false;
  if (q.search) {
    const needle = q.search.toLowerCase();
    if (![row.content, row.context, row.slot_key ?? "", row.subject ?? "", row.attribute ?? "", row.id].some((v) => v.toLowerCase().includes(needle)))
      return false;
  }
  if (q.visibleOnly && row.visibility !== "visible") return false;
  if (q.updatedSince && !(row.updated_at > q.updatedSince)) return false;
  if (q.createdBefore && !(row.created_at <= q.createdBefore)) return false;
  if (q.validAt && !(row.valid_from <= q.validAt && (row.valid_until === null || q.validAt < row.valid_until))) return false;
  if (q.validFrom?.from && row.valid_from < q.validFrom.from) return false;
  if (q.validFrom?.to && row.valid_from > q.validFrom.to) return false;
  if (q.needsEmbedding && row.has_embedding) return false;
  return true;
}

class MemoryTx implements BackendTx {
  constructor(
    private readonly backend: MemoryBackend,
    public ctx: AccessContext,
  ) {}

  private get s(): MemoryState {
    return this.backend.state;
  }
  private now(): string {
    return this.backend.tick();
  }

  // Policy emulation -------------------------------------------------------------

  private get admin(): boolean {
    return this.ctx.isHumanAdmin;
  }
  private tenantOk(tenant: string): boolean {
    return tenant === this.ctx.tenantId && !!this.ctx.principalId;
  }
  private member(workspace: string): boolean {
    return memberOf(this.ctx, workspace);
  }
  private adminOverview(): boolean {
    return this.ctx.isHumanAdmin && !this.ctx.projectId;
  }
  /** `cortex_policy.isolated()` evaluated against the stored project. */
  private isolated(): boolean {
    const ctx = this.ctx;
    if (!ctx.projectId) return !ctx.isHumanAdmin;
    const p = this.s.projects.get(ctx.projectId);
    return p && p.tenant_id === ctx.tenantId && p.workspace === ctx.workspace && this.member(p.workspace) ? p.isolated : true;
  }
  private norm(): AccessContext {
    return { ...this.ctx, projectIsolated: this.isolated() };
  }
  private projectMatch(workspace: string, project: string | null): boolean {
    return workspace === this.ctx.workspace && this.member(workspace) && project !== null && project === this.ctx.projectId;
  }
  private install(): InstallRecord | undefined {
    const id = this.ctx.agentInstallId;
    const install = id ? this.s.installs.get(id) : undefined;
    return install && this.tenantOk(install.tenant_id) ? install : undefined;
  }
  private activeInstall(writable: boolean): boolean {
    const i = this.install();
    return (
      !!i &&
      i.agent_kind === this.ctx.agentKind &&
      !i.revoked_at &&
      (!writable || !i.quarantined_at) &&
      (i.allowed_workspaces.includes(this.ctx.workspace) || i.allowed_workspaces.includes("*"))
    );
  }
  /** `cortex_policy.authorized_target()`. */
  private authorizedTarget(scope: ScopeKind): boolean {
    if ((scope === "workspace" || scope === "global") && this.isolated()) return false;
    if (this.admin) return true;
    const i = this.install();
    if (!i || !this.activeInstall(true)) return false;
    return canWriteScope({ ...this.norm(), maxWriteScope: i.max_write_scope, trustLevel: i.trust_level, projectIsolated: false }, scope);
  }
  private visible(row: MemoryRow): boolean {
    return memoryVisible(this.norm(), row);
  }
  /** `cortex_policy.scope_visible(..., shared => admin())`, composed from the kernel read rule. */
  private scopeVisibleForWrite(row: MemoryRow): boolean {
    const probe = this.admin ? row : { ...row, agent_install_id: row.agent_install_id ?? "-", trust_level: "inferred" as const };
    return canReadMemory(this.norm(), { ...probe, status: "active", visibility: "visible" });
  }
  /** `cortex_policy.memory_writable()`. */
  private writable(row: MemoryRow): boolean {
    const ctx = this.ctx;
    if (!this.tenantOk(row.tenant_id) || !this.authorizedTarget(row.scope_kind)) return false;
    if (!this.member(row.workspace) || row.workspace !== ctx.workspace) return false;
    if (row.project_id !== null && !this.projectMatch(row.workspace, row.project_id)) return false;
    if (!this.scopeVisibleForWrite(row)) return false;
    if (row.target_scope && !this.authorizedTarget(row.target_scope)) return false;
    if (this.admin) return true;
    return (
      row.agent_install_id !== null &&
      row.agent_install_id === ctx.agentInstallId &&
      row.agent_kind === ctx.agentKind &&
      row.trust_level !== "human" &&
      this.install()?.trust_level === row.trust_level &&
      row.session_id !== null &&
      row.session_id === ctx.sessionId &&
      !row.pinned &&
      row.visibility === "visible" &&
      ["session", "project", "agent_private"].includes(row.scope_kind) &&
      (row.status === "pending_review" || (row.target_scope === null && row.review_reason === null && !REVIEW_KINDS.includes(row.kind))) &&
      (row.status !== "pending_review" || row.scope_kind === "session")
    );
  }
  private memory(id: string): MemoryRow | undefined {
    const row = this.s.memories.get(id);
    return row && this.visible(row) ? row : undefined;
  }
  private writableMemory(id: string): MemoryRow | undefined {
    const row = this.s.memories.get(id);
    return row && this.writable(row) ? row : undefined;
  }
  private projectVisible(p: ProjectRow): boolean {
    return (
      this.tenantOk(p.tenant_id) &&
      this.member(p.workspace) &&
      (this.admin || (p.workspace === this.ctx.workspace && (!p.isolated || p.id === this.ctx.projectId)))
    );
  }
  private entityVisible(e: Omit<EntityRow, "mention_count" | "cited_memory_ids">): boolean {
    if (!this.tenantOk(e.tenant_id)) return false;
    if (!this.projectMatch(e.workspace, e.project_id) && !(this.admin && this.member(e.workspace))) return false;
    return this.admin || this.s.memoryEntities.some((l) => l.entity_id === e.id && !!this.memory(l.memory_id));
  }
  private cardVisible(c: CardRow): boolean {
    if (!this.tenantOk(c.tenant_id)) return false;
    const scoped =
      this.projectMatch(c.workspace, c.project_id) ||
      (c.project_id === null && this.member(c.workspace) && c.workspace === this.ctx.workspace && !this.isolated()) ||
      (this.adminOverview() && this.member(c.workspace));
    return scoped && (this.admin || (c.cited_memory_ids.length > 0 && c.cited_memory_ids.every((id) => !!this.memory(id))));
  }
  private requireAdmin(): void {
    if (!this.admin) throw forbidden();
  }

  // Mirrors of the memories triggers ---------------------------------------------

  private store(previous: MemoryRow | undefined, next: MemoryRow): MemoryRow {
    const now = this.now();
    if (previous) {
      if (previous.status === "forgotten" && next.status !== "forgotten") throw new MemoryError("Forgotten memory cannot be reactivated", "forgotten");
      if (sameRevision(previous, next)) {
        next.version = previous.version;
        next.recorded_at = previous.recorded_at;
        next.updated_at = now;
        this.s.memories.set(next.id, next);
        return next;
      }
      next.version = previous.version + 1;
    } else next.version = 1;
    if (next.status === "forgotten")
      Object.assign(next, {
        content: "[forgotten]",
        context: "",
        embedding: undefined,
        has_embedding: false,
        slot_key: null,
        subject: null,
        attribute: null,
        qualifiers: {},
        review_reason: null,
        target_scope: null,
      });
    next.recorded_at = now;
    next.updated_at = now;
    assertConstraints(next);
    this.s.memories.set(next.id, next);
    this.s.versions.push({
      tenant_id: next.tenant_id,
      memory_id: next.id,
      version: next.version,
      snapshot: { status: next.status, content_hash: next.content_hash },
      payload: next.status === "forgotten" ? null : payloadOf(next),
      valid_from: next.valid_from,
      valid_until: next.valid_until,
      recorded_at: next.recorded_at,
      invalidated_at: next.invalidated_at,
    });
    if (next.status === "forgotten") for (const v of this.s.versions) if (v.memory_id === next.id) v.payload = null;
    return next;
  }

  private guardAgentRevision(old: MemoryRow, next: MemoryRow): void {
    if (this.admin) return;
    if (
      (old.status === "pending_review" && !["pending_review", "forgotten", "invalidated"].includes(next.status)) ||
      old.scope_kind !== next.scope_kind ||
      old.kind !== next.kind ||
      old.project_id !== next.project_id ||
      old.workspace !== next.workspace ||
      old.session_id !== next.session_id ||
      old.agent_install_id !== next.agent_install_id
    )
      throw forbidden("Revision requires human review");
  }

  // Context -------------------------------------------------------------------------

  async rescope(ctx: AccessContext): Promise<void> {
    this.ctx = ctx;
  }

  async attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
    const snapshot = copy(this.s);
    const ctx = this.ctx;
    try {
      return await fn();
    } catch {
      this.backend.state = snapshot;
      this.ctx = ctx;
      return undefined;
    }
  }

  // Installs -------------------------------------------------------------------------

  private installView(i: InstallRecord): InstallRow {
    const { token_hash: _hash, ...rest } = i;
    return copy(rest);
  }
  async listInstalls(): Promise<InstallRow[]> {
    return [...this.s.installs.values()]
      .filter((i) => this.tenantOk(i.tenant_id) && (this.admin || i.id === this.ctx.agentInstallId))
      .map((i) => this.installView(i));
  }
  async getInstall(id: string): Promise<InstallRow | undefined> {
    return (await this.listInstalls()).find((i) => i.id === id);
  }
  async insertInstall(row: NewInstall): Promise<void> {
    this.requireAdmin();
    if ((row.trust_level as string) === "human") throw new MemoryError("Installs cannot hold human trust", "invalid");
    if ([...this.s.installs.values()].some((i) => i.token_hash === row.token_hash)) throw new MemoryError("A conflicting record already exists", "conflict");
    this.s.installs.set(row.id, {
      ...copy(row),
      tenant_id: this.ctx.tenantId,
      last_seen_at: null,
      revoked_at: null,
      quarantined_at: null,
      created_at: this.now(),
    });
  }
  async updateInstall(id: string, patch: { revoked_at?: string; quarantined_at?: string }): Promise<boolean> {
    const install = this.s.installs.get(id);
    if (!install || !this.admin || !this.tenantOk(install.tenant_id)) return false;
    install.revoked_at = patch.revoked_at ?? install.revoked_at;
    install.quarantined_at = patch.quarantined_at ?? install.quarantined_at;
    return true;
  }
  /** Mirror of `cortex_policy.quarantine_install_memories`. */
  async quarantineInstallMemories(installId: string): Promise<number> {
    if (!this.admin || !this.ctx.principalId) throw forbidden("Quarantine requires a human admin");
    let count = 0;
    for (const row of [...this.s.memories.values()])
      if (
        this.tenantOk(row.tenant_id) &&
        row.agent_install_id === installId &&
        row.visibility === "visible" &&
        row.status !== "forgotten" &&
        this.member(row.workspace)
      ) {
        this.store(row, { ...copy(row), visibility: "quarantined" });
        count++;
      }
    return count;
  }
  async installWriteCounts(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const row of this.s.memories.values())
      if (row.agent_install_id && row.status !== "forgotten" && this.visible(row)) out[row.agent_install_id] = (out[row.agent_install_id] ?? 0) + 1;
    return out;
  }

  // Projects & sessions ------------------------------------------------------------

  async ensureWorkspace(slug: string): Promise<void> {
    this.requireAdmin();
    this.s.workspaces.add(`${this.ctx.tenantId}|${slug}`);
  }
  async listProjects(): Promise<ProjectRow[]> {
    return [...this.s.projects.values()].filter((p) => this.projectVisible(p)).map(copy);
  }
  async getProject(id: string): Promise<ProjectRow | undefined> {
    const p = this.s.projects.get(id);
    return p && this.projectVisible(p) ? copy(p) : undefined;
  }
  private putProject(row: NewProject, tenant: string): ProjectRow {
    const clash = [...this.s.projects.values()].some(
      (p) => p.tenant_id === tenant && p.workspace === row.workspace && (p.slug === row.slug || p.project_key === row.project_key),
    );
    if (clash) throw new MemoryError("A conflicting record already exists", "conflict");
    if (!this.s.workspaces.has(`${tenant}|${row.workspace}`)) throw new MemoryError("Referenced record not found", "invalid");
    const project: ProjectRow = {
      id: row.id,
      tenant_id: tenant,
      workspace: row.workspace,
      slug: row.slug,
      name: row.name,
      project_key: row.project_key,
      isolated: row.isolated,
      git_remote: row.git_remote,
      created_at: this.now(),
    };
    this.s.projects.set(project.id, project);
    for (const alias of row.aliases)
      if (!this.s.aliases.some((a) => a.tenant_id === tenant && a.workspace === row.workspace && a.alias === alias))
        this.s.aliases.push({ tenant_id: tenant, workspace: row.workspace, project_id: project.id, alias });
    return project;
  }
  async insertProject(row: NewProject): Promise<void> {
    if (!this.admin || !this.member(row.workspace)) throw forbidden();
    this.putProject(row, this.ctx.tenantId);
  }
  /** Mirror of `cortex_policy.resolve_project` (SECURITY DEFINER: sees isolated projects). */
  async resolveProject(ref: string | null, keys: string[], create: ProjectCreatePlan | null) {
    const ctx = this.ctx;
    const ws = ctx.workspace;
    if (!this.tenantOk(ctx.tenantId) || !this.member(ws)) throw forbidden("Workspace not permitted");
    if (!this.admin && !this.activeInstall(false)) throw forbidden("Install not permitted in workspace");
    const inWorkspace = [...this.s.projects.values()].filter((p) => p.tenant_id === ctx.tenantId && p.workspace === ws);
    const aliased = (alias: string) =>
      this.s.aliases.find((a) => a.tenant_id === ctx.tenantId && a.workspace === ws && a.alias === alias)?.project_id;
    let found: ProjectRow | undefined;
    let by: ProjectResolution | undefined;
    if (ref) {
      found = inWorkspace.find((p) => p.id === ref) ?? inWorkspace.find((p) => p.slug === ref) ?? inWorkspace.find((p) => p.id === aliased(ref));
      if (found) by = "cortex_json";
    }
    for (const key of found ? [] : keys) {
      found = inWorkspace.find((p) => p.project_key === key || p.id === aliased(key));
      if (found) {
        by = key.startsWith("git:") ? "git_remote" : key.startsWith("root:") ? "root_commit" : "project_key";
        break;
      }
    }
    if (!found && create) {
      if (!this.admin && !this.activeInstall(true)) throw forbidden("Install may not register projects");
      this.s.workspaces.add(`${ctx.tenantId}|${ws}`);
      const existing = inWorkspace.find((p) => p.project_key === create.project_key);
      if (existing) [found, by] = [existing, "project_key"];
      else {
        let slug = create.slug;
        for (let n = 2; inWorkspace.some((p) => p.slug === slug) || aliased(slug); n++) slug = `${create.slug}-${n}`;
        found = this.putProject(
          { id: randomUUID(), workspace: ws, slug, name: create.name, project_key: create.project_key, isolated: this.admin && create.isolated, git_remote: create.git_remote, aliases: create.aliases },
          ctx.tenantId,
        );
        by = "created";
      }
    }
    return found && by ? { ...copy(found), resolved_by: by } : undefined;
  }
  async projectMemoryCounts(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const row of this.s.memories.values())
      if (row.project_id && row.status !== "forgotten" && this.visible(row)) out[row.project_id] = (out[row.project_id] ?? 0) + 1;
    return out;
  }
  async openSession(clientRef: string | null): Promise<SessionRow> {
    const ctx = this.ctx;
    if (!ctx.projectId) throw new MemoryError("Sessions require a project", "invalid");
    if (!this.projectMatch(ctx.workspace, ctx.projectId)) throw forbidden();
    if (clientRef) {
      const existing = [...this.s.sessions.values()].find(
        (s) => s.tenant_id === ctx.tenantId && s.project_id === ctx.projectId && s.principal_id === ctx.principalId && s.client_session_ref === clientRef,
      );
      if (existing) return copy(existing);
    }
    const session: SessionRow = {
      id: randomUUID(),
      tenant_id: ctx.tenantId,
      workspace: ctx.workspace,
      project_id: ctx.projectId,
      principal_id: ctx.principalId,
      agent_install_id: ctx.agentInstallId,
      client_session_ref: clientRef,
      created_at: this.now(),
    };
    this.s.sessions.set(session.id, session);
    return copy(session);
  }

  // Idempotency --------------------------------------------------------------------

  async claimOperation(opId: string, requestHash: string): Promise<{ response: unknown } | null> {
    const ctx = this.ctx;
    const key = `${ctx.tenantId}|${opId}`;
    const existing = this.s.ops.get(key);
    if (!existing) {
      this.s.ops.set(key, {
        principal_id: ctx.principalId,
        workspace: ctx.workspace,
        project_id: ctx.projectId,
        session_id: ctx.sessionId,
        request_hash: requestHash,
        response: null,
      });
      return null;
    }
    const mine =
      existing.principal_id === ctx.principalId &&
      existing.workspace === ctx.workspace &&
      existing.project_id === ctx.projectId &&
      existing.session_id === ctx.sessionId;
    if (!mine || existing.request_hash !== requestHash || existing.response === null)
      throw new MemoryError("Idempotency key reused with different request", "conflict");
    return { response: copy(existing.response) };
  }
  async finishOperation(opId: string, response: unknown): Promise<void> {
    const op = this.s.ops.get(`${this.ctx.tenantId}|${opId}`);
    if (op) op.response = copy(response);
  }

  // Memories -----------------------------------------------------------------------

  private rows(query: MemoryQuery): MemoryRow[] {
    const rows = [...this.s.memories.values()].filter((r) => this.visible(r) && matchesQuery(r, query));
    if (!query.needsExtraction) return rows;
    const done = new Set(this.s.events.filter((e) => e.event_type === "entities_extracted")
      .map((e) => e.memory_id + ":" + e.payload.content_hash));
    return rows.filter((r) => r.has_embedding && !done.has(r.id + ":" + r.content_hash));
  }
  private out(row: MemoryRow): StoredMemory {
    const { embedding: _embedding, ...rest } = row;
    return copy(rest);
  }
  async findMemories(query: MemoryQuery): Promise<StoredMemory[]> {
    const rows = this.rows(query).sort(ORDER[query.orderBy ?? "updated_desc"]);
    const start = query.offset ?? 0;
    return rows.slice(start, query.limit !== undefined ? start + query.limit : undefined).map((r) => this.out(r));
  }
  async countMemories(query: MemoryQuery): Promise<number> {
    return this.rows(query).length;
  }
  async memoryStats() {
    const groups = new Map<string, { status: StoredMemory["status"]; scope_kind: ScopeKind; tier: StoredMemory["tier"]; agent: string; count: number }>();
    for (const r of this.rows({})) {
      const agent = r.agent_kind ?? "human";
      const key = [r.status, r.scope_kind, r.tier, agent].join("|");
      const g = groups.get(key) ?? { status: r.status, scope_kind: r.scope_kind, tier: r.tier, agent, count: 0 };
      g.count++;
      groups.set(key, g);
    }
    return [...groups.values()];
  }
  async insertMemory(row: NewMemory): Promise<StoredMemory> {
    const now = this.now();
    const next: MemoryRow = {
      ...copy(row),
      visibility: "visible",
      retrieval_count: 0,
      reinforcement_count: 0,
      last_reinforced_at: null,
      valid_until: null,
      recorded_at: now,
      invalidated_at: null,
      version: 1,
      superseded_by: null,
      created_at: now,
      updated_at: now,
      has_embedding: false,
    };
    if (this.s.memories.has(row.id)) throw new MemoryError("A conflicting record already exists", "conflict");
    if (!this.s.workspaces.has(`${row.tenant_id}|${row.workspace}`)) throw new MemoryError("Referenced record not found", "invalid");
    if (row.project_id && this.s.projects.get(row.project_id)?.workspace !== row.workspace) throw new MemoryError("Referenced record not found", "invalid");
    if (row.session_id && this.s.sessions.get(row.session_id)?.project_id !== row.project_id) throw new MemoryError("Referenced record not found", "invalid");
    assertConstraints(next);
    if (!this.writable(next)) throw forbidden();
    this.store(undefined, next);
    if (!this.visible(next)) throw forbidden("Inserted memory is not visible to its writer");
    return this.out(next);
  }
  private applyPatch(row: MemoryRow, patch: MemoryUpdate): MemoryRow {
    const next: MemoryRow = { ...copy(row) };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      if (key === "embedding") {
        next.embedding = [...(value as number[])];
        next.has_embedding = true;
      } else (next as Record<string, unknown>)[key] = value;
    }
    return next;
  }
  async updateMemory(id: string, patch: MemoryUpdate, expectedVersion?: number): Promise<boolean> {
    const row = this.s.memories.get(id);
    if (!row || !this.visible(row)) return false;
    if (expectedVersion !== undefined && row.version !== expectedVersion)
      throw new MemoryError(`Version conflict: memory is at version ${row.version}`, "conflict");
    if (!this.writable(row)) return false;
    const next = this.applyPatch(row, patch);
    this.guardAgentRevision(row, next);
    // An UPDATE that reads columns must leave a row its SELECT policies still admit.
    if (!this.writable(next) || !this.visible(next)) throw forbidden();
    this.store(row, next);
    return true;
  }
  async history(ids: string[]): Promise<VersionRow[]> {
    const allowed = new Set(
      ids.filter((id) => {
        const row = this.s.memories.get(id);
        return row && this.visible(row) && (row.status !== "forgotten" || this.admin);
      }),
    );
    return this.s.versions
      .filter((v) => allowed.has(v.memory_id))
      .sort((a, b) => a.memory_id.localeCompare(b.memory_id) || a.version - b.version)
      .map((v) => ({
        memory_id: v.memory_id,
        version: v.version,
        payload: copy(v.payload ?? v.snapshot),
        valid_from: v.valid_from,
        valid_until: v.valid_until,
        recorded_at: v.recorded_at,
        invalidated_at: v.invalidated_at,
      }));
  }
  async lockGeneration(): Promise<number> {
    return this.currentGeneration();
  }
  async currentGeneration(): Promise<number> {
    return this.s.ledger.filter((l) => l.tenant_id === this.ctx.tenantId).reduce((max, l) => Math.max(max, l.generation), 0);
  }
  async isSuppressed(content: string, target: SuppressionScope): Promise<boolean> {
    if (!this.tenantOk(target.tenant_id)) throw forbidden("Suppression check requires the authenticated tenant");
    const contentSuppressions = this.s.suppressions.filter((s) => s.tenant_id === target.tenant_id && s.kind === "content");
    return matchesSuppression(content, contentSuppressions, target);
  }
  /** Mirror of `cortex_policy.apply_memory_feedback`. */
  async applyFeedback(id: string, signal: FeedbackSignal, values: FeedbackValues, reason: string | null): Promise<string | null> {
    if (signal === "human_confirmed" && !this.admin) throw forbidden("Only a human may confirm a memory");
    const row = this.s.memories.get(id);
    if (!row || !["active", "dormant", "pending_review"].includes(row.status) || !this.visible(row)) throw new MemoryError("Memory not found", "not_found");
    if (!this.admin && !this.activeInstall(true)) throw forbidden("Install may not reinforce memories");
    const within = (v: number, lo: number, hi: number) => v >= lo && v <= hi;
    if (
      !within(values.strength, Math.max(0, row.strength - 0.25 - 1e-9), Math.min(1, row.strength + 0.28 + 1e-9)) ||
      !within(values.stability_days, Math.max(0.1, row.stability_days * 0.69), Math.min(3650, row.stability_days * 2.01)) ||
      !within(values.confidence, Math.max(0, row.confidence - 0.25 - 1e-9), row.confidence + 1e-9)
    )
      throw new MemoryError("Reinforcement outside permitted bounds", "invalid");
    const next: MemoryRow = {
      ...copy(row),
      strength: values.strength,
      stability_days: values.stability_days,
      confidence: values.confidence,
      reinforcement_count: row.reinforcement_count + (signal === "wrong_id" ? 0 : 1),
      retrieval_count: row.retrieval_count + (signal === "used_id" ? 1 : 0),
      last_reinforced_at: this.now(),
      status: signal !== "wrong_id" && row.status === "dormant" ? "active" : row.status,
    };
    this.store(row, next);
    this.pushEvent(row, "reinforced", { signal, strength_delta: values.strength - row.strength, agent_kind: this.ctx.agentKind });
    return signal === "wrong_id" ? this.flagForReview(id, reason ?? "Flagged for review") : null;
  }
  private pushEvent(row: MemoryRow, type: string, payload: Record<string, unknown>): void {
    this.s.events.push({
      id: randomUUID(),
      tenant_id: row.tenant_id,
      memory_id: row.id,
      event_type: type,
      principal_id: this.ctx.principalId,
      payload: copy(payload) as EventRow["payload"],
      created_at: this.now(),
    });
  }
  /** Mirror of `cortex_policy.flag_memory_for_review`. */
  async flagForReview(id: string, reason: string): Promise<string> {
    const row = this.s.memories.get(id);
    if (!row || row.status === "forgotten" || !this.visible(row)) throw new MemoryError("Memory not found", "not_found");
    if (!this.admin && !this.activeInstall(true)) throw forbidden("Install may not flag memories");
    let review = this.s.reviews.find((r) => r.memory_id === id && r.state === "open");
    if (!review) {
      review = {
        id: randomUUID(),
        tenant_id: row.tenant_id,
        memory_id: id,
        reason: (reason.trim() || "Flagged for review").slice(0, 500),
        state: "open",
        target_scope: row.scope_kind,
        proposed_content: null,
        resolved_by: null,
        resolved_at: null,
        created_at: this.now(),
        decision: null,
        resolution_note: null,
      };
      this.s.reviews.push(review);
    }
    this.pushEvent(row, "flagged", { review_id: review.id, agent_kind: this.ctx.agentKind });
    return review.id;
  }
  /** Mirror of `cortex_policy.record_scoped_forget`. */
  async forgetMemory(id: string, reason: string, shingles: string[], purgeSources: boolean, receiptId: string): Promise<number> {
    const ctx = this.ctx;
    if (!ctx.principalId) throw forbidden("Forget requires an authenticated principal");
    if (!reason.trim()) throw new MemoryError("Reason required", "invalid");
    const row = this.s.memories.get(id);
    const notFound = () => new MemoryError("Memory not found or not writable", "not_found");
    if (!row || !this.tenantOk(row.tenant_id) || row.status === "forgotten" || !this.visible(row)) throw notFound();
    if (!this.admin && (!this.activeInstall(true) || !this.authorizedTarget(row.scope_kind) || (row.scope_kind === "session" && !ctx.sessionId)))
      throw notFound();
    const s = this.s;
    const now = this.now();
    const scope = scopeOf(row);
    const sorted = [...new Set(shingles)].sort();
    const generation = ++s.ledgerSequence;
    s.ledger.push({
      tenant_id: row.tenant_id,
      generation,
      target_memory_id: id,
      content_hash: row.content_hash,
      shingles: sorted,
      scope,
      reason,
      purged_at: purgeSources ? now : null,
      created_at: now,
      receipt_id: receiptId,
      actor: ctx.principalId,
    });
    for (const [kind, value, sh] of [["content", row.content_hash, sorted], ["memory", id, []]] as const)
      s.suppressions.push({ id: randomUUID(), tenant_id: row.tenant_id, kind, value, shingles: [...sh], scope, reason, deletion_generation: generation, created_at: now });
    this.store(row, { ...copy(row), status: "forgotten", deletion_generation: generation, pinned: false, is_user_rule: false });
    if (purgeSources) s.sources = s.sources.filter((x) => x.memory_id !== id);
    else for (const x of s.sources) if (x.memory_id === id) Object.assign(x, { quote: null, quote_attested: false });
    for (const r of s.reviews.filter((r) => r.memory_id === id)) {
      if (r.state === "open")
        Object.assign(r, { state: "resolved", decision: r.decision ?? "reject", resolved_by: ctx.principalId, resolved_at: now, resolution_note: `Forgotten (generation ${generation})` });
      r.proposed_content = null;
    }
    for (const c of s.conflicts)
      if ((c.memory_a_id === id || c.memory_b_id === id) && c.state === "open")
        Object.assign(c, { state: "resolved", resolved_by: ctx.principalId, resolved_at: now, resolution: JSON.stringify({ action: "forgotten", generation }) });
    for (const p of s.prospective) if (p.memory_id === id) Object.assign(p, { resolved_at: p.resolved_at ?? now, trigger_terms: [], trigger_paths: [] });
    s.edges = s.edges.filter((e) => e.evidence_memory_id !== id);
    const unlinked = new Set(s.memoryEntities.filter((l) => l.memory_id === id).map((l) => l.entity_id));
    s.memoryEntities = s.memoryEntities.filter((l) => l.memory_id !== id);
    for (const entityId of unlinked)
      if (!s.memoryEntities.some((l) => l.entity_id === entityId) && !s.edges.some((e) => e.subject_id === entityId || e.object_id === entityId))
        s.entities.delete(entityId);
    for (const card of s.cards.values()) {
      if (!card.cited_memory_ids.includes(id)) continue;
      const jobId = randomUUID();
      s.jobs.set(jobId, {
        id: jobId,
        tenant_id: card.tenant_id,
        kind: "refresh_card",
        payload: { card_id: card.id },
        state: "queued",
        attempts: 0,
        available_at: now,
        locked_at: null,
        locked_by: null,
        last_error: null,
        deletion_generation_at_enqueue: generation,
        created_at: now,
        finished_at: null,
      });
      card.cited_memory_ids = card.cited_memory_ids.filter((m) => m !== id);
      card.markdown = "";
      card.version++;
      card.refreshed_at = now;
      card.card = {
        ...(card.card.subtitle ? { subtitle: card.card.subtitle } : {}),
        ...(card.card.confidence !== undefined ? { confidence: card.card.confidence } : {}),
        stale: true,
        summary: "Refresh pending: a cited memory was forgotten.",
        sections: (card.card.sections ?? []).map((sec) => ({ heading: sec.heading, bullets: sec.bullets.filter((b) => !b.cited_ids.includes(id)) })),
      };
    }
    s.telemetry = s.telemetry.filter((t) => {
      const memoryIds = t.input_payload.memory_ids;
      return t.input_payload.memory_id !== id && !(Array.isArray(memoryIds) && memoryIds.includes(id));
    });
    const claimIds = new Set(s.claims.filter((c) => c.memory_id === id).map((c) => c.id));
    s.claimEvidence = s.claimEvidence.filter((e) => e.memory_id !== id && !claimIds.has(e.claim_id));
    s.claims = s.claims.filter((c) => c.memory_id !== id);
    for (const a of s.attempts) if (a.memory_id === id) a.response = "";
    for (const a of s.activity) if (a.memory_id === id) delete a.detail;
    for (const e of s.events) if (e.memory_id === id) e.payload = {};
    this.pushEvent(row, "forgotten", { generation, receipt_id: receiptId, sources_purged: purgeSources });
    s.outbox = s.outbox.filter((o) => !(o.memory_id === id && o.operation === "upsert" && !o.processed_at));
    s.outbox.push({ id: randomUUID(), tenant_id: row.tenant_id, memory_id: id, operation: "delete", path: vaultPath(row), processed_at: null, created_at: now });
    return generation;
  }

  // Recall channels ----------------------------------------------------------------

  async denseChannel(embedding: number[], query: MemoryQuery, k: number) {
    return this.rows(query)
      .filter((r) => r.embedding)
      .map((r) => ({ id: r.id, similarity: cosine(embedding, r.embedding!) }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, k);
  }
  async lexicalChannels(text: string, terms: string[], query: MemoryQuery, k: number) {
    const rows = this.rows(query);
    const stems = new Set(terms.map(stem));
    const fts = rows
      .map((r) => {
        const own = words(r.content + " " + r.context);
        const hits = new Set(own.filter((w) => stems.has(stem(w))).map(stem));
        return { row: r, rank: hits.size / (stems.size || 1) };
      })
      .filter((x) => x.rank > 0)
      .sort((a, b) => b.rank - a.rank || b.row.updated_at.localeCompare(a.row.updated_at))
      .slice(0, k)
      .map((x) => ({ id: x.row.id, rank: x.rank }));
    const needle = terms.length ? terms : words(text);
    const trigram = rows
      .map((r) => {
        const own = [...new Set(words(r.content))];
        const sims = needle.map((t) => own.reduce((best, w) => Math.max(best, trigramSimilarity(t, w)), 0));
        return { row: r, similarity: sims.length ? sims.reduce((a, b) => a + b, 0) / sims.length : 0 };
      })
      .filter((x) => x.similarity >= 0.5)
      .sort((a, b) => b.similarity - a.similarity || b.row.updated_at.localeCompare(a.row.updated_at))
      .slice(0, k)
      .map((x) => ({ id: x.row.id, similarity: x.similarity }));
    return { fts, trigram };
  }
  async graphChannel(normalizedQuery: string, query: MemoryQuery, k: number, hubCap: number) {
    const haystack = ` ${normalizedQuery} `;
    const named = (name: string) => {
      const n = normalizeForHash(name);
      return n.length >= 3 && haystack.includes(` ${n} `);
    };
    const entities = [...this.s.entities.values()].filter((e) => this.entityVisible(e));
    const visibleIds = new Set(entities.map((e) => e.id));
    const edges = this.s.edges.filter(
      (g) => !g.valid_until && visibleIds.has(g.subject_id) && visibleIds.has(g.object_id) && !!this.memory(g.evidence_memory_id),
    );
    const degree = (id: string) => edges.filter((g) => g.subject_id === id || g.object_id === id).length;
    const hops = new Map<string, number>();
    let frontier = entities.filter((e) => named(e.canonical_name) || e.aliases.some(named)).slice(0, 24).map((e) => e.id);
    for (const id of frontier) hops.set(id, 0);
    for (let depth = 1; depth <= 2 && frontier.length; depth++) {
      const next: string[] = [];
      for (const id of frontier) {
        if (degree(id) > hubCap) continue;
        for (const g of edges) {
          const other = g.subject_id === id ? g.object_id : g.object_id === id ? g.subject_id : null;
          if (other && !hops.has(other)) {
            hops.set(other, depth);
            next.push(other);
          }
        }
      }
      frontier = next;
    }
    const best = new Map<string, number>();
    for (const link of this.s.memoryEntities) {
      const h = hops.get(link.entity_id);
      const row = this.s.memories.get(link.memory_id);
      if (h === undefined || !row || !this.visible(row) || !matchesQuery(row, query)) continue;
      best.set(row.id, Math.min(best.get(row.id) ?? h, h));
    }
    return [...best.entries()]
      .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
      .slice(0, k)
      .map(([id, h]) => ({ id, hops: h }));
  }
  async prospectiveChannel(terms: string[], paths: string[], query: MemoryQuery, k: number): Promise<string[]> {
    const out = new Set<string>();
    for (const p of this.s.prospective) {
      if (p.resolved_at) continue;
      const row = this.s.memories.get(p.memory_id);
      if (!row || !this.visible(row) || !matchesQuery(row, query)) continue;
      const termHit = p.trigger_terms.some((t) => terms.includes(t));
      const pathHit = p.trigger_paths.some((tp) => tp && paths.some((qp) => qp.startsWith(tp) || tp.startsWith(qp)));
      if (termHit || pathHit) out.add(row.id);
    }
    return [...out].slice(0, k);
  }
  async logRecall(entry: { query_hash: string; returned_ids: string[]; latency_ms: number; abstained: boolean }): Promise<string> {
    const id = randomUUID();
    this.s.recallLog.push({ id, tenant_id: this.ctx.tenantId, principal_id: this.ctx.principalId, returned_ids: [...entry.returned_ids], created_at: this.now() });
    return id;
  }

  // Provenance ---------------------------------------------------------------------

  async insertSource(row: NewSource): Promise<void> {
    const ctx = this.ctx;
    const memory = this.writableMemory(row.memory_id);
    const allowed =
      !!memory &&
      this.projectMatch(ctx.workspace, ctx.projectId) &&
      (this.admin || (row.scope_kind === "session" && !!ctx.sessionId && !row.quote_attested));
    if (!allowed) throw forbidden();
    const human = ctx.isHumanAdmin && !ctx.agentInstallId;
    this.s.sources.push({
      id: randomUUID(),
      tenant_id: ctx.tenantId,
      memory_id: row.memory_id,
      workspace: ctx.workspace,
      project_id: ctx.projectId,
      session_id: row.scope_kind === "session" ? ctx.sessionId : null,
      agent_kind: human && row.scope_kind !== "agent_private" ? null : ctx.agentKind,
      scope_kind: row.scope_kind,
      quote: row.quote,
      quote_attested: row.quote_attested,
      file_path: row.file_path,
      commit_sha: row.commit_sha,
      message_id: row.message_id,
      created_at: this.now(),
    });
  }
  async listSources(memoryIds: string[]): Promise<SourceRow[]> {
    const ctx = this.norm();
    return this.s.sources
      .filter((src) => {
        const memory = memoryIds.includes(src.memory_id) ? this.memory(src.memory_id) : undefined;
        if (!memory) return false;
        if (this.adminOverview() && this.member(src.workspace)) return true;
        return canRecallSource(ctx, src, { ...memory, status: memory.status === "pending_review" ? "pending_review" : "active" });
      })
      .map(copy);
  }
  async insertEvent(memoryId: string, type: string, payload: Record<string, unknown>): Promise<void> {
    const memory = this.writableMemory(memoryId);
    if (!memory) throw forbidden();
    this.pushEvent(memory, type, payload);
  }
  async listEvents(memoryId: string): Promise<EventRow[]> {
    if (!this.admin || !this.memory(memoryId)) return [];
    return this.s.events.filter((e) => e.memory_id === memoryId).map(copy);
  }

  // Prospective ----------------------------------------------------------------------

  async insertProspective(row: NewProspective): Promise<void> {
    if (!this.writableMemory(row.memory_id)) throw forbidden();
    this.s.prospective.push({ id: randomUUID(), tenant_id: this.ctx.tenantId, resolved_at: null, ...copy(row) });
  }
  async listProspective(filter: { memoryIds?: string[]; unresolvedOnly?: boolean; handoffTo?: string; limit?: number }) {
    return this.s.prospective
      .flatMap((p) => {
        const memory = this.memory(p.memory_id);
        if (!memory) return [];
        if (filter.memoryIds && !filter.memoryIds.includes(p.memory_id)) return [];
        if (filter.unresolvedOnly && (p.resolved_at || !["active", "pending_review"].includes(memory.status))) return [];
        if (filter.handoffTo && p.handoff_to !== filter.handoffTo) return [];
        return [{ p, created: memory.created_at }];
      })
      .sort((a, b) => b.created.localeCompare(a.created) || a.p.id.localeCompare(b.p.id))
      .slice(0, filter.limit ?? 500)
      .map(({ p }) => copy(p));
  }

  // Reviews, conflicts & telemetry ----------------------------------------------------

  async insertReview(row: NewReview): Promise<ReviewRow> {
    if (!this.writableMemory(row.memory_id)) throw forbidden();
    const review: ReviewRow = {
      id: randomUUID(),
      tenant_id: this.ctx.tenantId,
      ...copy(row),
      state: "open",
      resolved_by: null,
      resolved_at: null,
      created_at: this.now(),
      decision: null,
      resolution_note: null,
    };
    this.s.reviews.push(review);
    return copy(review);
  }
  async listReviews(filter: { state?: "open" | "resolved"; memoryIds?: string[]; ids?: string[] }): Promise<ReviewRow[]> {
    return this.s.reviews
      .filter(
        (r) =>
          this.tenantOk(r.tenant_id) &&
          !!this.memory(r.memory_id) &&
          (!filter.state || r.state === filter.state) &&
          (!filter.memoryIds || filter.memoryIds.includes(r.memory_id)) &&
          (!filter.ids || filter.ids.includes(r.id)),
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(copy);
  }
  async updateReview(id: string, patch: ReviewUpdate): Promise<boolean> {
    const review = this.s.reviews.find((r) => r.id === id);
    if (!review || !this.admin || !this.memory(review.memory_id)) return false;
    Object.assign(review, {
      state: patch.state,
      decision: patch.decision,
      resolved_by: patch.resolved_by,
      resolved_at: patch.resolved_at,
      resolution_note: patch.resolution_note,
      ...(patch.target_scope ? { target_scope: patch.target_scope } : {}),
      ...(patch.proposed_content !== undefined ? { proposed_content: patch.proposed_content } : {}),
    });
    return true;
  }
  async insertConflict(row: NewConflict): Promise<ConflictRow> {
    const a = this.memory(row.memory_a_id);
    const b = this.memory(row.memory_b_id);
    if (!a || !b || (!this.writable(a) && !this.writable(b)) || a.id === b.id) throw forbidden();
    const conflict: ConflictRow = {
      id: randomUUID(),
      tenant_id: this.ctx.tenantId,
      ...copy(row),
      state: "open",
      resolution: null,
      resolved_by: null,
      resolved_at: null,
      created_at: this.now(),
    };
    this.s.conflicts.push(conflict);
    return copy(conflict);
  }
  async listConflicts(filter: { state?: "open" | "resolved"; memoryId?: string; ids?: string[] }): Promise<ConflictRow[]> {
    return this.s.conflicts
      .filter(
        (c) =>
          this.tenantOk(c.tenant_id) &&
          !!this.memory(c.memory_a_id) &&
          !!this.memory(c.memory_b_id) &&
          (!filter.state || c.state === filter.state) &&
          (!filter.memoryId || c.memory_a_id === filter.memoryId || c.memory_b_id === filter.memoryId) &&
          (!filter.ids || filter.ids.includes(c.id)),
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(copy);
  }
  async updateConflict(id: string, patch: ConflictUpdate): Promise<boolean> {
    const conflict = this.s.conflicts.find((c) => c.id === id);
    if (!conflict || !this.admin || !this.memory(conflict.memory_a_id) || !this.memory(conflict.memory_b_id)) return false;
    Object.assign(conflict, patch);
    return true;
  }
  async insertTelemetry(row: NewTelemetry): Promise<void> {
    this.requireAdmin();
    this.s.telemetry.push({ id: randomUUID(), tenant_id: this.ctx.tenantId, created_at: this.now(), ...copy(row) });
  }
  async countTelemetry(): Promise<number> {
    return this.admin ? this.s.telemetry.filter((t) => this.tenantOk(t.tenant_id)).length : 0;
  }

  // Graph & cards ----------------------------------------------------------------------

  async listEntities(filter: { workspace?: string; projectId?: string; memoryId?: string; limit?: number }): Promise<EntityRow[]> {
    return [...this.s.entities.values()]
      .filter(
        (e) =>
          this.entityVisible(e) &&
          (!filter.workspace || e.workspace === filter.workspace) &&
          (!filter.projectId || e.project_id === filter.projectId) &&
          (!filter.memoryId || this.s.memoryEntities.some((l) => l.entity_id === e.id && l.memory_id === filter.memoryId)),
      )
      .map((e) => {
        const cited = this.s.memoryEntities
          .filter((l) => l.entity_id === e.id)
          .map((l) => this.memory(l.memory_id))
          .filter((m): m is MemoryRow => !!m && m.status !== "forgotten")
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        return { ...copy(e), mention_count: cited.length, cited_memory_ids: cited.slice(0, 20).map((m) => m.id) };
      })
      .sort((a, b) => b.mention_count - a.mention_count || a.canonical_name.localeCompare(b.canonical_name))
      .slice(0, filter.limit ?? 1000);
  }
  async listEdges(filter: { entityIds?: string[]; memoryId?: string }): Promise<EdgeRow[]> {
    const visible = (id: string) => {
      const e = this.s.entities.get(id);
      return !!e && this.entityVisible(e);
    };
    return this.s.edges
      .filter(
        (g) =>
          this.tenantOk(g.tenant_id) &&
          !!this.memory(g.evidence_memory_id) &&
          visible(g.subject_id) &&
          visible(g.object_id) &&
          (!filter.entityIds || filter.entityIds.includes(g.subject_id) || filter.entityIds.includes(g.object_id)) &&
          (!filter.memoryId || g.evidence_memory_id === filter.memoryId),
      )
      .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))
      .map(copy);
  }
  async upsertEntity(row: NewEntity): Promise<string> {
    if (!this.admin || !this.member(row.workspace)) throw forbidden();
    const existing = [...this.s.entities.values()].find(
      (e) =>
        e.tenant_id === this.ctx.tenantId &&
        e.workspace === row.workspace &&
        e.project_id === row.project_id &&
        e.type === row.type &&
        e.canonical_name === row.canonical_name,
    );
    if (existing) {
      existing.aliases = [...existing.aliases, ...row.aliases.filter((a) => !existing.aliases.includes(a))];
      if (row.description) existing.description = row.description;
      return existing.id;
    }
    const id = randomUUID();
    this.s.entities.set(id, { id, tenant_id: this.ctx.tenantId, created_at: this.now(), ...copy(row) });
    return id;
  }
  async linkEntity(memoryId: string, entityId: string): Promise<boolean> {
    if (!this.admin || !this.memory(memoryId)) throw forbidden();
    if (this.s.memoryEntities.some((l) => l.memory_id === memoryId && l.entity_id === entityId)) return false;
    this.s.memoryEntities.push({ tenant_id: this.ctx.tenantId, memory_id: memoryId, entity_id: entityId });
    return true;
  }
  async insertEdge(row: NewEdge): Promise<boolean> {
    this.requireAdmin();
    if (
      this.s.edges.some(
        (g) => g.subject_id === row.subject_id && g.predicate === row.predicate && g.object_id === row.object_id && g.evidence_memory_id === row.evidence_memory_id && !g.valid_until,
      )
    )
      return false;
    this.s.edges.push({ id: randomUUID(), tenant_id: this.ctx.tenantId, valid_from: this.now(), valid_until: null, ...copy(row) });
    return true;
  }
  async listCards(filter: { workspace?: string; projectId?: string | null; ids?: string[] }): Promise<CardRow[]> {
    return [...this.s.cards.values()]
      .filter(
        (c) =>
          this.cardVisible(c) &&
          (!filter.workspace || c.workspace === filter.workspace) &&
          (filter.projectId === undefined || c.project_id === filter.projectId) &&
          (!filter.ids || filter.ids.includes(c.id)),
      )
      .sort((a, b) => b.refreshed_at.localeCompare(a.refreshed_at))
      .map(copy);
  }
  async saveCard(row: NewCard): Promise<void> {
    if (!this.admin || !this.member(row.workspace)) throw forbidden();
    const existing = this.s.cards.get(row.id);
    this.s.cards.set(row.id, {
      ...copy(row),
      cited_memory_ids: row.cited_memory_ids.filter((id) => this.s.memories.has(id)),
      tenant_id: this.ctx.tenantId,
      version: existing ? existing.version + 1 : 1,
      refreshed_at: this.now(),
    });
  }

  // Audit, activity & settings --------------------------------------------------------

  async listSuppressions(): Promise<SuppressionRow[]> {
    return this.admin
      ? this.s.suppressions.filter((x) => this.tenantOk(x.tenant_id)).sort((a, b) => b.deletion_generation - a.deletion_generation).map(copy)
      : [];
  }
  async listLedger(): Promise<LedgerRow[]> {
    return this.admin ? this.s.ledger.filter((x) => this.tenantOk(x.tenant_id)).sort((a, b) => b.generation - a.generation).map(copy) : [];
  }
  async insertActivity(row: NewActivity): Promise<void> {
    this.s.activity.push({
      id: randomUUID(),
      tenant_id: this.ctx.tenantId,
      principal_id: this.ctx.principalId,
      type: row.type,
      agent_kind: row.agent_kind as ActivityEvent["agent_kind"],
      summary: row.summary,
      ...(row.detail ? { detail: row.detail } : {}),
      ...(row.scope ? { scope: row.scope } : {}),
      ...(row.memory_id ? { memory_id: row.memory_id } : {}),
      created_at: this.now(),
    });
  }
  async listActivity(limit: number): Promise<ActivityEvent[]> {
    if (!this.admin) return [];
    return this.s.activity
      .filter((a) => this.tenantOk(a.tenant_id))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit)
      .map(({ tenant_id: _t, principal_id: _p, ...event }) => copy(event));
  }
  async getSettingsRow(): Promise<SettingsRow | undefined> {
    if (!this.admin) return undefined;
    const row = this.s.settings.get(this.ctx.tenantId);
    return row ? copy(row) : undefined;
  }
  async saveSettingsRow(row: SettingsRow): Promise<void> {
    this.requireAdmin();
    this.s.settings.set(this.ctx.tenantId, copy(row));
  }
  async overviewCounts(): Promise<OverviewCounts> {
    const jobs = this.admin ? [...this.s.jobs.values()].filter((j) => this.tenantOk(j.tenant_id)) : [];
    return {
      open_reviews: (await this.listReviews({ state: "open" })).length,
      open_conflicts: (await this.listConflicts({ state: "open" })).length,
      entities: [...this.s.entities.values()].filter((e) => this.entityVisible(e)).length,
      cards: [...this.s.cards.values()].filter((c) => this.cardVisible(c)).length,
      active_tokens: (await this.listInstalls()).filter((i) => !i.revoked_at && !i.quarantined_at).length,
      queued_jobs: jobs.filter((j) => j.state === "queued").length,
      running_jobs: jobs.filter((j) => j.state === "running").length,
    };
  }

  // Budget, jobs & outbox --------------------------------------------------------------

  async lockBudget(): Promise<void> {
    this.requireAdmin();
  }
  async usageSince(since: string, staleReservationsBefore: string): Promise<UsageRow> {
    const usage = { cost_usd: 0, reserved_usd: 0, tokens: 0, reserved_tokens: 0 };
    if (!this.admin) return usage;
    for (const op of this.s.operations) {
      if (!this.tenantOk(op.tenant_id) || (op.settled_at ?? op.created_at) < since) continue;
      if (op.status === "reserved") {
        if (op.created_at < staleReservationsBefore) continue;
        usage.reserved_usd += op.reserved_cost_usd;
        usage.reserved_tokens += op.reserved_tokens;
      } else {
        usage.cost_usd += op.cost_usd;
        usage.tokens += op.input_tokens + op.output_tokens;
      }
    }
    return usage;
  }
  async insertOperation(row: NewOperation): Promise<string> {
    this.requireAdmin();
    const id = randomUUID();
    this.s.operations.push({
      id,
      tenant_id: this.ctx.tenantId,
      model: row.model,
      status: "reserved",
      reserved_cost_usd: row.reserved_cost_usd,
      reserved_tokens: row.reserved_tokens,
      cost_usd: 0,
      input_tokens: 0,
      output_tokens: 0,
      created_at: this.now(),
      settled_at: null,
    });
    return id;
  }
  async settleOperation(id: string, patch: OperationUpdate): Promise<boolean> {
    const op = this.s.operations.find((o) => o.id === id && this.tenantOk(o.tenant_id));
    if (!op || !this.admin || op.status !== "reserved") return false;
    Object.assign(op, { ...patch, reserved_cost_usd: 0, reserved_tokens: 0 });
    return true;
  }
  async insertJob(row: NewJob): Promise<string> {
    this.requireAdmin();
    const id = randomUUID();
    this.s.jobs.set(id, {
      id,
      tenant_id: this.ctx.tenantId,
      kind: row.kind,
      payload: copy(row.payload),
      state: "queued",
      attempts: 0,
      available_at: row.available_at,
      locked_at: null,
      locked_by: null,
      last_error: null,
      deletion_generation_at_enqueue: row.deletion_generation_at_enqueue,
      created_at: this.now(),
      finished_at: null,
    });
    return id;
  }
  async claimJob(workerId: string, now: string, staleBefore: string): Promise<Job | undefined> {
    if (!this.admin) return undefined;
    const job = [...this.s.jobs.values()]
      .filter(
        (j) =>
          this.tenantOk(j.tenant_id) &&
          ((j.state === "queued" && j.available_at <= now) || (j.state === "running" && !!j.locked_at && j.locked_at < staleBefore)),
      )
      .sort((a, b) => a.available_at.localeCompare(b.available_at) || a.id.localeCompare(b.id))[0];
    if (!job) return undefined;
    Object.assign(job, { state: "running", locked_at: now, locked_by: workerId, attempts: job.attempts + 1 });
    const { finished_at: _f, ...out } = job;
    return copy(out);
  }
  async getJob(id: string): Promise<Job | undefined> {
    const job = this.s.jobs.get(id);
    if (!job || !this.admin || !this.tenantOk(job.tenant_id)) return undefined;
    const { finished_at: _f, ...out } = job;
    return copy(out);
  }
  async updateJob(id: string, patch: JobUpdate): Promise<boolean> {
    const job = this.s.jobs.get(id);
    if (!job || !this.admin || !this.tenantOk(job.tenant_id)) return false;
    Object.assign(job, {
      state: patch.state,
      last_error: patch.last_error,
      finished_at: patch.finished_at,
      available_at: patch.available_at ?? job.available_at,
      locked_at: patch.state === "running" ? job.locked_at : null,
    });
    return true;
  }
  async insertOutbox(row: { memory_id: string | null; operation: "upsert" | "delete"; path: string }): Promise<void> {
    this.requireAdmin();
    this.s.outbox.push({ id: randomUUID(), tenant_id: this.ctx.tenantId, processed_at: null, created_at: this.now(), ...row });
  }
  async listOutbox(limit: number): Promise<OutboxRow[]> {
    if (!this.admin) return [];
    return this.s.outbox
      .filter((o) => this.tenantOk(o.tenant_id) && !o.processed_at)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map(copy);
  }
  async markOutbox(id: string): Promise<boolean> {
    const row = this.s.outbox.find((o) => o.id === id && this.tenantOk(o.tenant_id) && !o.processed_at);
    if (!row || !this.admin) return false;
    row.processed_at = this.now();
    return true;
  }

  // Learning & research ----------------------------------------------------------------

  private conceptVisible(c: ConceptRow & { tenant_id: string }): boolean {
    return this.tenantOk(c.tenant_id) && this.projectMatch(c.workspace, c.project_id);
  }
  async ensureConcept(concept: string): Promise<ConceptRow> {
    const ctx = this.ctx;
    if (!ctx.projectId || !this.projectMatch(ctx.workspace, ctx.projectId)) throw forbidden();
    let row = this.s.concepts.find((c) => c.tenant_id === ctx.tenantId && c.workspace === ctx.workspace && c.project_id === ctx.projectId && c.concept === concept);
    if (!row) {
      row = { id: randomUUID(), tenant_id: ctx.tenantId, workspace: ctx.workspace, project_id: ctx.projectId, concept, due_at: null, created_at: this.now() };
      this.s.concepts.push(row);
    }
    const { tenant_id: _t, ...out } = row;
    return copy(out);
  }
  async insertAttempt(row: { concept_id: string; memory_id: string; response: string; correct: boolean }): Promise<string> {
    const concept = this.s.concepts.find((c) => c.id === row.concept_id);
    if (!this.writableMemory(row.memory_id) || !concept || !this.conceptVisible(concept)) throw forbidden();
    const id = randomUUID();
    this.s.attempts.push({ id, tenant_id: this.ctx.tenantId, created_at: this.now(), ...row });
    return id;
  }
  async listConcepts(limit: number): Promise<Array<ConceptRow & { attempts: AttemptRow[] }>> {
    return this.s.concepts
      .filter((c) => this.conceptVisible(c))
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .slice(0, limit)
      .map(({ tenant_id: _t, ...c }) => ({
        ...copy(c),
        attempts: this.s.attempts
          .filter((a) => a.concept_id === c.id && !!this.memory(a.memory_id))
          .sort((a, b) => a.created_at.localeCompare(b.created_at))
          .map((a) => ({ id: a.id, concept_id: a.concept_id, memory_id: a.memory_id, correct: a.correct, created_at: a.created_at })),
      }));
  }
  async insertClaim(memoryId: string, claim: string): Promise<string> {
    if (!this.writableMemory(memoryId)) throw forbidden();
    const id = randomUUID();
    this.s.claims.push({ id, tenant_id: this.ctx.tenantId, memory_id: memoryId, claim, created_at: this.now() });
    return id;
  }
  async insertClaimEvidence(claimId: string, memoryId: string): Promise<void> {
    const claim = this.s.claims.find((c) => c.id === claimId);
    if (!this.writableMemory(memoryId) || !claim || !this.memory(claim.memory_id)) throw forbidden();
    this.s.claimEvidence.push({ id: randomUUID(), tenant_id: this.ctx.tenantId, claim_id: claimId, memory_id: memoryId, created_at: this.now() });
  }
  async listClaims(limit: number): Promise<ClaimRow[]> {
    return this.s.claims
      .filter((c) => this.tenantOk(c.tenant_id) && !!this.memory(c.memory_id))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit)
      .map((c) => ({
        id: c.id,
        memory_id: c.memory_id,
        claim: c.claim,
        created_at: c.created_at,
        evidence_ids: this.s.claimEvidence.filter((e) => e.claim_id === c.id && !!this.memory(e.memory_id)).map((e) => e.memory_id),
      }));
  }
}

class MemoryBackend implements Backend {
  readonly kind = "memory" as const;
  state: MemoryState = emptyState();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly clock: () => number) {}

  tick(): string {
    return new Date(this.clock()).toISOString();
  }

  run<T>(ctx: AccessContext, fn: (tx: BackendTx) => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      const snapshot = copy(this.state);
      try {
        return await fn(new MemoryTx(this, ctx));
      } catch (error) {
        this.state = snapshot;
        throw error;
      }
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  async authenticate(tokenHash: string): Promise<AuthenticatedInstall | null> {
    await this.queue;
    const install = [...this.state.installs.values()].find((i) => i.token_hash === tokenHash && !i.revoked_at);
    if (!install) return null;
    const now = this.clock();
    if (!install.last_seen_at || Date.parse(install.last_seen_at) < now - 5 * 60_000) install.last_seen_at = new Date(now).toISOString();
    const { token_hash: _h, token_prefix: _p, last_seen_at: _s, revoked_at: _r, ...out } = install;
    return copy(out);
  }

  async close(): Promise<void> {}
}

export interface InMemoryStoreOptions extends Partial<EngineOptions> {
  /** Load the realistic multi-agent preview dataset (default true). */
  seed?: boolean;
}

/** Ephemeral store with the exact `MemoryStore` semantics. Nothing persists after exit. */
export class InMemoryStore extends StoreEngine implements MemoryStore {
  /** Direct state access for tests and preview tooling. */
  readonly state: () => MemoryState;

  constructor(options: InMemoryStoreOptions = {}) {
    const clock = options.now ?? Date.now;
    const backend = new MemoryBackend(clock);
    const tenantId = options.defaultTenantId ?? DEFAULT_TENANT_ID;
    super(backend, { projectKeySecret: "cortex-preview-secret", ...options, defaultTenantId: tenantId, now: clock });
    backend.state.tenants.add(tenantId);
    backend.state.workspaces.add(`${tenantId}|default`);
    if (options.seed !== false) seedPreviewData(backend.state, { tenantId, now: clock(), secret: this.secret });
    this.state = () => backend.state;
  }
}
