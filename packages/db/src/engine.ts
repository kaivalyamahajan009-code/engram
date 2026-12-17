import { randomUUID } from "node:crypto";
import {
  AgentKindSchema,
  canWriteScope,
  checkBudget,
  computeInitialStability,
  computeProjectKey,
  contentHash,
  evaluateWritePlacement,
  generateApiToken,
  hashApiToken,
  hashedShingles,
  inForgetBoundary,
  jaccard,
  LearningDueReviewsInputSchema,
  LearningRecordAttemptInputSchema,
  matchesSuppression,
  mayReplaceScope,
  MemoryContextInputSchema,
  MemoryError,
  MemoryKindSchema,
  MemoryRecallInputSchema,
  MemoryReviseInputSchema,
  MemorySaveInputSchema,
  MemoryStatusSchema,
  MemoryTierSchema,
  MemoryWrapInputSchema,
  normalizeGitRemote,
  ResearchAddClaimInputSchema,
  ResearchListClaimsInputSchema,
  ScopeKindSchema,
  sha256,
  slotKey,
  slugify,
  startOfUtcDay,
  TrustLevelSchema,
  words,
} from "@cortex/kernel";
import type {
  AccessContext,
  AgentKind,
  DeletionReceipt,
  GraphEdge,
  GraphNode,
  LearningDueReviewsInput,
  LearningDueReviewsOutput,
  LearningRecordAttemptInput,
  LearningRecordAttemptOutput,
  MemoryContextInput,
  MemoryKind,
  MemoryRecallInput,
  MemoryRecallOutput,
  MemoryRecord,
  MemoryReviseInput,
  MemoryReviseOutput,
  MemorySaveInput,
  MemorySaveOutput,
  MemoryStatus,
  MemoryWrapInput,
  MemoryWrapOutput,
  OverviewStats,
  ProspectiveItem,
  ResearchAddClaimInput,
  ResearchAddClaimOutput,
  ResearchListClaimsInput,
  ResearchListClaimsOutput,
  SaveMemoryItem,
  ScopeKind,
  SuppressionScope,
} from "@cortex/kernel";
import { z } from "zod";
import type { Backend, BackendTx, FeedbackSignal, MemoryQuery, MemoryUpdate, NewMemory, StoredMemory } from "./backend";
import type {
  AgentTokenView,
  AuthResult,
  CardFilter,
  ConflictAction,
  ConflictDetailView,
  ConsolidationResult,
  ContextBriefing,
  CreateHumanMemoryInput,
  CreateProjectInput,
  CreateTokenInput,
  EmbeddingCandidate,
  EnqueueOptions,
  EntityLinkInput,
  ForgetOptions,
  ForgetPreviewInput,
  GraphFilter,
  Job,
  MemoryDetailView,
  MemoryListFilter,
  MemoryPatch,
  MemoryView,
  MentalModelCardView,
  MentalModelInput,
  OperationRequest,
  OperationSettlement,
  ProjectView,
  ProspectiveFilter,
  RecallOptions,
  RecallRequest,
  ReplayResult,
  ResolvedProject,
  ResolveConflictInput,
  ResolveProjectInput,
  ResolveReviewInput,
  ReviewItemView,
  RuntimeSettings,
  SettingsView,
  SupersedeInput,
  SuppressionsView,
  UsageToday,
  VaultOutboxItem,
} from "./dto";
import {
  briefingPriority,
  buildBriefing,
  composeWrap,
  conceptDueAt,
  DEFAULT_SETTINGS,
  defaultTier,
  feedbackFor,
  fuseRecall,
  initialConfidence,
  mentionsEntity,
  mergeSettings,
  parseSettingsPatch,
  planConsolidation,
  planProjectResolution,
  rebuildCard,
  requestHash,
  vaultPath,
} from "./logic";
import type { Channel, RecallCandidate } from "./logic";
import { memberOf, overviewContext, ownsRevision, rowContext, systemContext } from "./policy";
import {
  groupLedger,
  iso,
  renderCardMarkdown,
  scopeOf,
  toCardView,
  toConflictDetail,
  toConflictView,
  toEdgeView,
  toEntityView,
  toEventView,
  toGraphNode,
  toKernelMemory,
  toMemoryView,
  toProjectView,
  toReviewView,
  toSourceView,
  toSuppressionViews,
  toTokenView,
  toVersionViews,
} from "./views";
import type { ViewContext } from "./views";

export const EMBEDDING_DIMENSIONS = 1024;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const GRAPH_HUB_CAP = 50;
const MAX_JOB_ATTEMPTS = 5;
const LIVE_STATUSES: MemoryStatus[] = ["active", "pending_review", "superseded", "invalidated", "conflicted", "dormant", "archived", "rejected"];
const HISTORY_STATUSES: MemoryStatus[] = ["active", "superseded", "invalidated", "dormant", "archived", "conflicted"];
const SUPPRESSED = "Content is suppressed";

export interface EngineOptions {
  /** Tenant secret for HMAC project identities (`CORTEX_MASTER_SECRET`). */
  projectKeySecret: string;
  /** Tenant used by worker calls that omit one (`CORTEX_DEFAULT_TENANT_ID`). */
  defaultTenantId?: string;
  /** Defaults for `/api/v1/settings`, typically from the environment. */
  defaultSettings?: Partial<RuntimeSettings>;
  now?: () => number;
}

interface WriteOptions {
  id?: string;
  human?: { pinned: boolean; is_user_rule: boolean };
  skipConflicts?: boolean;
  /** Records that must own their row even when an equal memory exists (attempts, claims). */
  allowDuplicate?: boolean;
}

interface WriteOutcome {
  result: MemorySaveOutput["results"][number];
  row?: StoredMemory;
  reviewId?: string;
}

const CreateTokenSchema = z.object({
  label: z.string().trim().min(1).max(120),
  agent_kind: AgentKindSchema,
  machine_name: z.string().trim().max(120).default(""),
  trust_level: TrustLevelSchema.refine((t) => t !== "human", "Installs cannot hold human trust"),
  max_write_scope: ScopeKindSchema,
  allowed_workspaces: z.array(z.string().trim().regex(/^(?:\*|[\w.-]{1,64})$/)).optional(),
});
const WorkspaceSlug = z.string().trim().regex(/^[\w.-]{1,64}$/, "Invalid workspace");

function invalid(message: string): MemoryError {
  return new MemoryError(message, "invalid");
}
function notFound(message = "Memory not found"): MemoryError {
  return new MemoryError(message, "not_found");
}
function laterIso(a: string, b: string): string {
  return Date.parse(a) >= Date.parse(b) ? a : b;
}
function appliesTo(row: StoredMemory, ctx: AccessContext): boolean {
  return ctx.isHumanAdmin || !row.applies_to_agents.length || row.applies_to_agents.includes(ctx.agentKind);
}
function scopesFor(scope: MemoryRecallInput["scope"]): ScopeKind[] | undefined {
  if (scope === "project") return ["project", "session", "agent_private"];
  if (scope === "workspace" || scope === "global") return [scope];
  return undefined;
}
function pathTokens(text: string): string[] {
  return text
    .split(/\s+/)
    .filter((t) => /[\\/]/.test(t) || /\.\w{1,8}$/.test(t))
    .map((t) => t.replace(/\\/g, "/").replace(/^["'`(]+|["'`),.;:]+$/g, ""))
    .filter(Boolean);
}
function normalizeTerms(terms: string[] | undefined): string[] {
  return [...new Set((terms ?? []).flatMap((t) => words(t)))].slice(0, 32);
}
function canonicalName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/** All `MemoryStore` behavior, shared by the PostgreSQL and in-memory backends. */
export class StoreEngine {
  readonly kind: "postgres" | "memory";
  protected readonly secret: string;
  protected readonly defaultTenantId: string;
  protected readonly defaults: RuntimeSettings;
  protected readonly clock: () => number;

  constructor(
    protected readonly backend: Backend,
    options: EngineOptions,
  ) {
    if (!options.projectKeySecret) throw new Error("projectKeySecret is required");
    this.kind = backend.kind;
    this.secret = options.projectKeySecret;
    this.defaultTenantId = options.defaultTenantId ?? "00000000-0000-4000-8000-000000000001";
    this.defaults = mergeSettings(DEFAULT_SETTINGS, options.defaultSettings);
    this.clock = options.now ?? Date.now;
  }

  async close(): Promise<void> {
    await this.backend.close();
  }

  protected nowIso(): string {
    return iso(this.clock());
  }

  private run<T>(ctx: AccessContext, fn: (tx: BackendTx) => Promise<T>): Promise<T> {
    return this.backend.run(ctx, fn);
  }

  private system<T>(tenantId: string | undefined, fn: (tx: BackendTx) => Promise<T>): Promise<T> {
    return this.backend.run(systemContext(tenantId ?? this.defaultTenantId), fn);
  }

  /** Acts within the workspace and project that own `row`, as the write policies require. */
  private async withRow<T>(
    tx: BackendTx,
    row: { workspace: string; project_id: string | null; agent_kind?: AgentKind | null },
    fn: () => Promise<T>,
  ): Promise<T> {
    const previous = tx.ctx;
    const project = row.project_id ? await tx.getProject(row.project_id) : undefined;
    await tx.rescope(rowContext(previous, row, project?.isolated ?? true));
    const result = await fn();
    await tx.rescope(previous);
    return result;
  }

  private async one(tx: BackendTx, id: string, query: MemoryQuery = {}): Promise<StoredMemory | undefined> {
    return (await tx.findMemories({ ...query, ids: [id] }))[0];
  }

  private async viewContext(tx: BackendTx, rows: StoredMemory[]): Promise<ViewContext> {
    const ids = rows.map((r) => r.id);
    const projects = await tx.listProjects();
    const sources = ids.length ? await tx.listSources(ids) : [];
    const prospective = ids.length ? await tx.listProspective({ memoryIds: ids }) : [];
    const quotes = new Map<string, string>();
    for (const s of sources) if (s.quote && !quotes.has(s.memory_id)) quotes.set(s.memory_id, s.quote);
    return {
      now: this.clock(),
      projectNames: new Map(projects.map((p) => [p.id, p.name])),
      quotes,
      prospective: new Map(prospective.map((p) => [p.memory_id, p])),
    };
  }

  private async views(tx: BackendTx, rows: StoredMemory[]): Promise<MemoryView[]> {
    const view = await this.viewContext(tx, rows);
    return rows.map((r) => toMemoryView(r, view));
  }

  private async reinforce(tx: BackendTx, row: StoredMemory, signal: FeedbackSignal, reason: string | null) {
    const { changed, values } = feedbackFor(row, signal, this.clock());
    if (!changed && signal !== "wrong_id") return { changed: false, reviewId: null as string | null };
    const reviewId = await tx.applyFeedback(row.id, signal, values, reason);
    return { changed, reviewId };
  }

  private async activity(
    tx: BackendTx,
    type: Parameters<BackendTx["insertActivity"]>[0]["type"],
    summary: string,
    extra: { detail?: string; scope?: ScopeKind; memory_id?: string; agent_kind?: string } = {},
  ) {
    const ctx = tx.ctx;
    await tx.insertActivity({
      type,
      agent_kind: extra.agent_kind ?? (ctx.isHumanAdmin && ctx.agentInstallId === null ? "human" : ctx.agentKind),
      summary,
      detail: extra.detail ?? null,
      scope: extra.scope ?? null,
      memory_id: extra.memory_id ?? null,
    });
  }

  // -------------------------------------------------------------------------
  // Auth & installs

  async authenticateInstall(tokenHash: string): Promise<AuthResult | null> {
    if (!/^[0-9a-f]{64}$/.test(tokenHash)) return null;
    const install = await this.backend.authenticate(tokenHash);
    return install ? { status: install.quarantined_at ? "quarantined" : "active", install } : null;
  }

  async listTokens(ctx: AccessContext): Promise<AgentTokenView[]> {
    return this.run(overviewContext(ctx), async (tx) => {
      const counts = await tx.installWriteCounts();
      return (await tx.listInstalls())
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((i) => toTokenView(i, counts[i.id] ?? 0));
    });
  }

  async createToken(ctx: AccessContext, input: CreateTokenInput): Promise<{ token: string; record: AgentTokenView }> {
    const base = overviewContext(ctx);
    const parsed = CreateTokenSchema.safeParse(input);
    if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? "Invalid token request");
    const data = parsed.data;
    const workspaces = [...new Set(data.allowed_workspaces?.length ? data.allowed_workspaces : [ctx.workspace])];
    for (const ws of workspaces)
      if (ws === "*" ? !ctx.allowedWorkspaces.includes("*") : !memberOf(ctx, ws))
        throw new MemoryError(`Workspace not permitted: ${ws}`, "forbidden");
    const token = generateApiToken();
    const id = randomUUID();
    return this.run(base, async (tx) => {
      for (const ws of workspaces) if (ws !== "*") await tx.ensureWorkspace(ws);
      await tx.insertInstall({
        id,
        label: data.label,
        machine_name: data.machine_name,
        agent_kind: data.agent_kind,
        token_hash: hashApiToken(token),
        token_prefix: token.slice(0, 12),
        trust_level: data.trust_level,
        max_write_scope: data.max_write_scope,
        allowed_workspaces: workspaces,
      });
      await this.activity(tx, "token_minted", `Minted install token for ${data.label}`, {
        agent_kind: data.agent_kind,
        detail: `machine=${data.machine_name || "unknown"} · max_scope=${data.max_write_scope}`,
      });
      const install = await tx.getInstall(id);
      if (!install) throw notFound("Install not found");
      return { token, record: toTokenView(install, 0) };
    });
  }

  async revokeToken(ctx: AccessContext, id: string, quarantineWrites: boolean) {
    return this.disableInstall(ctx, id, true, quarantineWrites);
  }

  async quarantineToken(ctx: AccessContext, id: string) {
    return this.disableInstall(ctx, id, false, true);
  }

  private async disableInstall(ctx: AccessContext, id: string, revoke: boolean, quarantine: boolean) {
    return this.run(overviewContext(ctx), async (tx) => {
      const install = await tx.getInstall(id);
      if (!install) throw notFound("Token not found");
      const now = this.nowIso();
      const patch = {
        ...(revoke && !install.revoked_at ? { revoked_at: now } : {}),
        ...(quarantine && !install.quarantined_at ? { quarantined_at: now } : {}),
      };
      if (Object.keys(patch).length) await tx.updateInstall(id, patch);
      const quarantined = quarantine ? await tx.quarantineInstallMemories(id) : 0;
      await this.activity(
        tx,
        "token_revoked",
        quarantine
          ? `${revoke ? "Revoked & quarantined" : "Quarantined"} ${install.label} (${quarantined} writes isolated)`
          : `Revoked install token ${install.label}`,
        { agent_kind: install.agent_kind, detail: `prefix=${install.token_prefix}` },
      );
      const updated = (await tx.getInstall(id))!;
      const counts = await tx.installWriteCounts();
      return { record: toTokenView(updated, counts[id] ?? 0), quarantined_count: quarantined };
    });
  }

  // -------------------------------------------------------------------------
  // Projects

  private unboundContext(ctx: AccessContext, workspace: string): AccessContext {
    if (!memberOf(ctx, workspace)) throw new MemoryError("Workspace not permitted", "forbidden");
    return { ...ctx, workspace, projectId: null, projectIsolated: !ctx.isHumanAdmin, sessionId: null };
  }

  private async resolveWithin(tx: BackendTx, input: ResolveProjectInput): Promise<ResolvedProject> {
    const plan = planProjectResolution(input, this.secret);
    const found = await tx.resolveProject(plan.ref, plan.keys, plan.create);
    if (!found) throw notFound("Project not found");
    const { resolved_by, ...project } = found;
    return { project, resolved_by, created: resolved_by === "created" };
  }

  async resolveProject(ctx: AccessContext, input: ResolveProjectInput): Promise<ResolvedProject> {
    const workspace = input.workspace ?? ctx.workspace;
    return this.run(this.unboundContext(ctx, workspace), (tx) => this.resolveWithin(tx, { ...input, workspace }));
  }

  async listProjects(ctx: AccessContext): Promise<ProjectView[]> {
    const admin = ctx.isHumanAdmin;
    return this.run(admin ? overviewContext(ctx) : ctx, async (tx) => {
      const counts = admin ? await tx.projectMemoryCounts() : undefined;
      return (await tx.listProjects())
        .sort((a, b) => a.workspace.localeCompare(b.workspace) || a.name.localeCompare(b.name))
        .map((p) => toProjectView(p, counts ? (counts[p.id] ?? 0) : undefined));
    });
  }

  async createProject(ctx: AccessContext, input: CreateProjectInput): Promise<ProjectView> {
    const base = overviewContext(ctx);
    const name = input.name?.trim();
    if (!name || name.length > 120) throw invalid("Project name required");
    const workspace = WorkspaceSlug.parse(input.workspace);
    if (!memberOf(ctx, workspace)) throw new MemoryError("Workspace not permitted", "forbidden");
    const remote = input.git_remote?.trim() ? normalizeGitRemote(input.git_remote) : null;
    const requested = slugify(input.slug ?? name);
    return this.run(base, async (tx) => {
      await tx.ensureWorkspace(workspace);
      const taken = new Set((await tx.listProjects()).filter((p) => p.workspace === workspace).map((p) => p.slug));
      let slug = requested;
      for (let n = 2; taken.has(slug); n++) slug = `${requested}-${n}`;
      const id = randomUUID();
      await tx.insertProject({
        id,
        workspace,
        slug,
        name,
        project_key: remote ? computeProjectKey(this.secret, remote) : "slug:" + slug,
        isolated: input.isolated ?? false,
        git_remote: remote,
        aliases: [],
      });
      const project = await tx.getProject(id);
      if (!project) throw notFound("Project not found");
      return toProjectView(project, 0);
    });
  }

  // -------------------------------------------------------------------------
  // Core MCP operations

  async contextBriefing(ctx: AccessContext, rawInput: MemoryContextInput): Promise<ContextBriefing> {
    const input = MemoryContextInputSchema.parse(rawInput);
    const workspace = input.workspace ?? ctx.workspace;
    const base = this.unboundContext(ctx, workspace);
    return this.run(base, async (tx) => {
      const { project, resolved_by } = await this.resolveWithin(tx, {
        workspace,
        ...(input.project ? { project: input.project } : !input.git_remote && !input.git_root_commit && ctx.projectId && ctx.workspace === workspace ? { project: ctx.projectId } : {}),
        ...(input.git_remote ? { git_remote: input.git_remote } : {}),
        ...(input.git_root_commit ? { git_root_commit: input.git_root_commit } : {}),
      });
      const projectCtx: AccessContext = { ...base, projectId: project.id, projectIsolated: project.isolated };
      await tx.rescope(projectCtx);
      const session = await tx.openSession(input.client_session_ref ?? null);
      await tx.rescope({ ...projectCtx, sessionId: session.id });
      const now = this.clock();
      const live = (await tx.findMemories({ statuses: ["active"], visibleOnly: true, orderBy: "priority", limit: 80 })).filter(
        (r) => appliesTo(r, ctx) && (!r.expires_at || Date.parse(r.expires_at) > now),
      );
      let records = live.filter((r) => r.kind !== "open-loop").sort((a, b) => briefingPriority(b, now) - briefingPriority(a, now)).slice(0, 12);
      if (input.task?.trim()) {
        const recall = await this.runRecall(tx, MemoryRecallInputSchema.parse({ query: input.task, limit: 5 }), {}, false);
        const extra = await tx.findMemories({ ids: recall.items.map((i) => i.id).filter((id) => !records.some((r) => r.id === id)) });
        records = [...extra, ...records].slice(0, 14);
      }
      const conflicts = (await tx.listConflicts({ state: "open" })).slice(0, 10);
      const loops = (await tx.listProspective({ unresolvedOnly: true, limit: 50 }))
        .filter((p) => !p.handoff_to || p.handoff_to === ctx.agentKind)
        .slice(0, 10);
      const loopRows = loops.length ? await tx.findMemories({ ids: loops.map((l) => l.memory_id), statuses: ["active", "pending_review"] }) : [];
      const card = (await tx.listCards({ projectId: project.id })).find((c) => c.kind === "project_brief");
      const recent = await tx.countMemories({ statuses: ["active"], visibleOnly: true, updatedSince: iso(now - 7 * DAY_MS) });
      return {
        project: { id: project.id, slug: project.slug, name: project.name, workspace: project.workspace, resolved_by },
        workspace: project.workspace,
        session_id: session.id,
        project_isolated: project.isolated,
        briefing: buildBriefing({
          slug: project.slug,
          workspace: project.workspace,
          records,
          ...(card ? { card } : {}),
          openLoops: loopRows,
          conflictCount: conflicts.length,
        }),
        pending_conflicts: conflicts,
        open_loops: loops,
        recent_count: recent,
      };
    });
  }

  private suppressionTarget(ctx: AccessContext, scope: ScopeKind, human: boolean): SuppressionScope {
    return {
      tenant_id: ctx.tenantId,
      workspace: ctx.workspace,
      project_id: ctx.projectId,
      session_id: human ? (scope === "session" ? ctx.sessionId : null) : ctx.sessionId,
      agent_kind: human ? (scope === "agent_private" ? ctx.agentKind : null) : ctx.agentKind,
      scope_kind: scope,
    };
  }

  private async nearDuplicate(tx: BackendTx, content: string, kind: MemoryKind, scope: ScopeKind, shingles: string[]) {
    if (shingles.length < 3) return undefined;
    const ctx = tx.ctx;
    const query: MemoryQuery = { statuses: ["active"], scopes: [scope], kinds: [kind], visibleOnly: true, workspace: ctx.workspace };
    const { fts, trigram } = await tx.lexicalChannels(content, words(content), query, 8);
    const ids = [...new Set([...trigram, ...fts].map((c) => c.id))];
    if (!ids.length) return undefined;
    return (await tx.findMemories({ ...query, ids })).find(
      (row) =>
        (scope === "global" || scope === "workspace" || row.project_id === ctx.projectId) &&
        jaccard(hashedShingles(row.content), shingles) >= 0.85,
    );
  }

  /** The single write pipeline for agent saves, wrap facts, proposals and human creates. */
  private async writeItem(tx: BackendTx, item: SaveMemoryItem, index: number, generation: number, opts: WriteOptions = {}): Promise<WriteOutcome> {
    const ctx = tx.ctx;
    const reject = (reason: string): WriteOutcome => ({ result: { index, status: "rejected", reason } });
    const human = ctx.isHumanAdmin && ctx.trustLevel === "human";
    let old: StoredMemory | undefined;
    if (item.supersedes_id) {
      old = await this.one(tx, item.supersedes_id);
      const replaceable = old && (human ? !["forgotten", "superseded", "rejected"].includes(old.status) : inForgetBoundary(ctx, old));
      if (!replaceable) return reject("Memory not found or not writable");
    }
    if (item.expected_version !== undefined && (!old || old.version !== item.expected_version)) return reject("Version conflict");
    const scope = item.scope_hint ?? (old ? (old.target_scope ?? old.scope_kind) : "project");
    if (old && !mayReplaceScope(scope, old.scope_kind === "session" && old.target_scope ? old.target_scope : old.scope_kind))
      return reject("Supersession cannot narrow scope");
    const placed: SaveMemoryItem = { ...item, scope_hint: scope };
    let placement = evaluateWritePlacement(ctx, placed);
    if (placement.status === "rejected") return reject(placement.reviewReason ?? "Rejected");
    const hash = contentHash(placement.content);
    const slot = slotKey(item.kind, item.subject, item.attribute, item.qualifiers);
    const rivals = slot
      ? (await tx.findMemories({ slotKey: slot, statuses: ["active"], visibleOnly: true })).filter(
          (r) => r.id !== old?.id && r.content_hash !== hash,
        )
      : [];
    const ownsOld = !old || ownsRevision(ctx, old);
    if (!human && (rivals.length || !ownsOld)) {
      placement = evaluateWritePlacement(ctx, placed, true);
      if (placement.status === "rejected") return reject(placement.reviewReason ?? "Rejected");
    }
    const shingles = hashedShingles(placement.content);
    for (const target of [placement.scopeKind, placement.targetScope])
      if (target && (await tx.isSuppressed(placement.content, this.suppressionTarget(ctx, target, human)))) return reject(SUPPRESSED);

    if (!old && !opts.allowDuplicate) {
      const same = (await tx.findMemories({ contentHash: hash, statuses: ["active", "pending_review"], visibleOnly: true })).find(
        (r) =>
          r.scope_kind === placement.scopeKind &&
          r.workspace === ctx.workspace &&
          (placement.scopeKind === "global" || placement.scopeKind === "workspace" || r.project_id === ctx.projectId),
      );
      const near = same ?? (placement.status === "active" ? await this.nearDuplicate(tx, placement.content, item.kind, placement.scopeKind, shingles) : undefined);
      if (near) {
        if (near.status === "active" && near.session_id !== ctx.sessionId) await this.reinforce(tx, near, "corroborated", null);
        return { result: { index, id: near.id, status: same ? "duplicate" : "merged", version: near.version }, row: near };
      }
    }

    const id = opts.id ?? randomUUID();
    const importance = item.importance ?? 5;
    const trust = human ? "human" : ctx.trustLevel;
    const row: NewMemory = {
      id,
      tenant_id: ctx.tenantId,
      workspace: ctx.workspace,
      project_id: ctx.projectId,
      session_id: human ? (placement.scopeKind === "session" ? ctx.sessionId : null) : ctx.sessionId,
      agent_install_id: human ? null : ctx.agentInstallId,
      agent_kind: human ? (placement.scopeKind === "agent_private" ? ctx.agentKind : null) : ctx.agentKind,
      scope_kind: placement.scopeKind,
      tier: item.tier ?? defaultTier(item.kind),
      kind: item.kind,
      status: placement.status,
      trust_level: trust,
      evidence_type: item.evidence_type ?? (human ? "explicit" : "agent_report"),
      content: placement.content,
      context: placement.context,
      content_hash: hash,
      slot_key: slot,
      subject: item.subject ?? null,
      attribute: item.attribute ?? null,
      qualifiers: item.qualifiers ?? {},
      importance,
      confidence: initialConfidence(trust),
      pinned: opts.human?.pinned ?? false,
      strength: 0.5,
      stability_days: computeInitialStability({ kind: item.kind, importance }),
      valid_from: item.valid_from ?? this.nowIso(),
      target_scope: placement.targetScope,
      review_reason: placement.reviewReason,
      expires_at: null,
      applies_to_agents: item.applies_to_agents ?? [],
      supersedes_id: old?.id ?? null,
      deletion_generation: generation,
      is_user_rule: opts.human?.is_user_rule ?? false,
    };
    const stored = await tx.insertMemory(row);
    await tx.insertEvent(id, "created", { version: 1, status: row.status, scope: row.scope_kind, agent_kind: row.agent_kind ?? "human" });
    if ((item.quote !== undefined || item.quote_attestation) && ctx.projectId && (human || ctx.sessionId))
      await tx.insertSource({
        memory_id: id,
        scope_kind: human ? (row.scope_kind === "global" || row.scope_kind === "workspace" ? "project" : row.scope_kind) : "session",
        quote: placement.quote ?? null,
        quote_attested: false,
        file_path: null,
        commit_sha: null,
        message_id: item.quote_attestation ?? null,
      });
    if (row.kind === "open-loop" || row.tier === "prospective" || item.handoff_to || item.trigger_paths?.length || item.trigger_terms?.length)
      await tx.insertProspective({
        memory_id: id,
        handoff_to: item.handoff_to ?? null,
        trigger_paths: (item.trigger_paths ?? []).map((p) => p.replace(/\\/g, "/")),
        trigger_terms: normalizeTerms(item.trigger_terms),
        due_at: null,
      });
    let reviewId: string | undefined;
    if (row.status === "pending_review")
      reviewId = (await tx.insertReview({ memory_id: id, reason: row.review_reason!, target_scope: row.target_scope!, proposed_content: row.content })).id;
    if (!opts.skipConflicts)
      for (const rival of rivals)
        await tx.insertConflict({
          memory_a_id: rival.id,
          memory_b_id: id,
          slot_key: slot!,
          reason: `Contradicting values recorded for ${item.subject}.${item.attribute}`,
        });
    if (old && row.status === "active") {
      const updated = await tx.updateMemory(
        old.id,
        { status: "superseded", valid_until: laterIso(old.valid_from, row.valid_from), superseded_by: id },
        item.expected_version ?? old.version,
      );
      if (!updated) throw new MemoryError("Memory not found or not writable", "forbidden");
      await tx.insertEvent(old.id, "superseded", { version: old.version + 1, by: id });
    }
    return {
      result: {
        index,
        id,
        status: row.status as "active" | "pending_review",
        version: stored.version,
        ...(row.status === "pending_review" && row.review_reason ? { reason: row.review_reason } : {}),
        ...(rivals.length ? { conflicts: rivals.map((r) => r.id) } : {}),
      },
      row: stored,
      ...(reviewId ? { reviewId } : {}),
    };
  }

  private async idempotent<T>(tx: BackendTx, operation: string, opId: string | undefined, input: unknown, fn: () => Promise<T>): Promise<T> {
    if (!opId) return fn();
    const replay = await tx.claimOperation(opId, requestHash(operation, input));
    if (replay) return replay.response as T;
    const result = await fn();
    await tx.finishOperation(opId, result);
    return result;
  }

  async save(ctx: AccessContext, rawInput: MemorySaveInput): Promise<MemorySaveOutput> {
    const input = MemorySaveInputSchema.parse(rawInput);
    return this.run(ctx, (tx) =>
      this.idempotent(tx, "memory_save", input.client_op_id, input, async () => {
        const generation = await tx.lockGeneration();
        const results: MemorySaveOutput["results"] = [];
        for (const [index, item] of input.items.entries()) results.push((await this.writeItem(tx, item, index, generation)).result);
        const stored = results.filter((r) => r.status === "active" || r.status === "pending_review");
        if (stored.length)
          await this.activity(tx, "save", `Saved ${stored.length} memor${stored.length === 1 ? "y" : "ies"}`, {
            detail: `${stored.filter((r) => r.status === "pending_review").length} pending review`,
            ...(stored.length === 1 && stored[0]!.id ? { memory_id: stored[0]!.id } : {}),
          });
        return { results };
      }),
    );
  }

  private async runRecall(tx: BackendTx, input: MemoryRecallInput, options: RecallOptions, log: boolean): Promise<MemoryRecallOutput> {
    const started = performance.now();
    const ctx = tx.ctx;
    const now = this.clock();
    const mode = input.mode ?? "lookup";
    const text = (input.query ?? "").trim();
    const terms = words(text);
    const temporal = mode === "history" || !!input.as_of || !!input.known_at;
    const statuses: MemoryStatus[] = temporal
      ? HISTORY_STATUSES
      : ["active", "pending_review", ...(input.include_dormant ? (["dormant"] as const) : [])];
    const scopes = scopesFor(input.scope);
    const query: MemoryQuery = {
      statuses,
      visibleOnly: true,
      ...(scopes ? { scopes } : {}),
      ...(input.kinds?.length ? { kinds: input.kinds } : {}),
      ...(input.as_of ? { validAt: input.as_of } : {}),
      ...(input.known_at ? { createdBefore: input.known_at } : {}),
      ...(input.time_range ? { validFrom: input.time_range } : {}),
    };
    const limit = Math.min(50, input.limit);
    const k = Math.min(200, Math.max(40, limit * 5));
    const fusionMode = (mode === "lookup" || mode === "synthesize") && !terms.length ? "recent" : mode;
    const candidates = new Map<string, Omit<RecallCandidate, "row">>();
    const active = new Set<Channel>();
    const add = (channel: Channel, ids: string[]) => {
      if (ids.length) active.add(channel);
      ids.forEach((id, i) => {
        const entry = candidates.get(id) ?? { ranks: {} };
        entry.ranks[channel] ??= i + 1;
        candidates.set(id, entry);
      });
    };
    if (options.queryEmbedding?.length === EMBEDDING_DIMENSIONS && terms.length && fusionMode !== "recent") {
      const dense = await tx.denseChannel(options.queryEmbedding, query, k);
      add("dense", dense.map((d) => d.id));
      for (const d of dense) candidates.get(d.id)!.similarity = Math.max(0, d.similarity);
    }
    if (terms.length) {
      const lexical = await tx.lexicalChannels(text, terms, query, k);
      add("fts", lexical.fts.map((c) => c.id));
      add("trigram", lexical.trigram.map((c) => c.id));
      add("graph", (await tx.graphChannel(terms.join(" "), query, k, GRAPH_HUB_CAP)).map((c) => c.id));
      add("prospective", await tx.prospectiveChannel(terms, pathTokens(text), query, k));
    }
    if (fusionMode !== "lookup" && fusionMode !== "synthesize")
      add(
        "temporal",
        (await tx.findMemories({ ...query, orderBy: fusionMode === "history" ? "valid_from_desc" : "updated_desc", limit: k })).map((r) => r.id),
      );
    let rows = candidates.size ? await tx.findMemories({ ...query, ids: [...candidates.keys()] }) : [];
    rows = rows.filter((r) => appliesTo(r, ctx) && (temporal || !r.expires_at || Date.parse(r.expires_at) > now));
    if (input.known_at && rows.length) {
      const knownAt = Date.parse(input.known_at);
      const versions = await tx.history(rows.map((r) => r.id));
      rows = rows.flatMap((row) => {
        const known = versions.filter((v) => v.memory_id === row.id && Date.parse(v.recorded_at) <= knownAt).at(-1);
        const p = known?.payload;
        if (!p || typeof p.content !== "string") return [];
        return [{ ...row, content: p.content, context: typeof p.context === "string" ? p.context : row.context, version: known.version }];
      });
    }
    const fused = fuseRecall(
      rows.map((row) => ({ row, ...candidates.get(row.id)! })),
      { mode: fusionMode, queryWords: terms, limit, maxTokens: input.max_tokens, activeChannels: active, now },
    );
    const receipt = log
      ? await tx.logRecall({
          query_hash: sha256(text),
          returned_ids: fused.items.map((i) => i.id),
          latency_ms: Math.max(0, Math.round(performance.now() - started)),
          abstained: fused.abstained,
        })
      : randomUUID();
    return { mode, abstained: fused.abstained, effective_scope: input.scope ?? "auto", receipt_id: receipt, items: fused.items };
  }

  async recall(ctx: AccessContext, rawInput: RecallRequest, options: RecallOptions = {}): Promise<MemoryRecallOutput> {
    const input = MemoryRecallInputSchema.parse(rawInput);
    return this.run(ctx, (tx) => this.runRecall(tx, input, options, true));
  }

  async wrap(ctx: AccessContext, rawInput: MemoryWrapInput): Promise<MemoryWrapOutput> {
    const input = MemoryWrapInputSchema.parse(rawInput);
    return this.run(ctx, (tx) =>
      this.idempotent(tx, "memory_wrap", input.client_op_id, input, async () => {
        const generation = await tx.lockGeneration();
        const plan = composeWrap(input, ctx);
        const write = async (item: SaveMemoryItem, index: number) => this.writeItem(tx, item, index, generation);
        const episode = await write(plan.episode, 0);
        const outcomes = [episode];
        for (const item of [...plan.decisions, ...plan.facts]) outcomes.push(await write(item, outcomes.length));
        let loopsCreated = 0;
        for (const item of plan.loops) {
          const outcome = await write(item, outcomes.length);
          outcomes.push(outcome);
          if (outcome.result.status === "active" || outcome.result.status === "pending_review") loopsCreated++;
        }
        const episodeRow = episode.row;
        if (episodeRow && (episode.result.status === "active" || episode.result.status === "pending_review") && ctx.projectId && ctx.sessionId) {
          for (const commit of (input.commits ?? []).slice(0, 20))
            await tx.insertSource({
              memory_id: episodeRow.id,
              scope_kind: "session",
              quote: commit.subject.slice(0, 500),
              quote_attested: false,
              file_path: commit.files?.[0] ?? null,
              commit_sha: commit.sha,
              message_id: null,
            });
          for (const artifact of (input.artifacts ?? []).slice(0, 20))
            await tx.insertSource({
              memory_id: episodeRow.id,
              scope_kind: "session",
              quote: null,
              quote_attested: false,
              file_path: artifact,
              commit_sha: null,
              message_id: null,
            });
        }
        let reinforced = 0;
        let flagged = 0;
        const wrongIds = new Set(input.wrong_ids ?? []);
        for (const id of new Set(input.used_ids ?? [])) {
          if (wrongIds.has(id)) continue;
          const row = await this.one(tx, id, { statuses: ["active", "dormant", "pending_review"], visibleOnly: true });
          if (row && (await this.reinforce(tx, row, "used_id", null)).changed) reinforced++;
        }
        for (const id of wrongIds) {
          const row = await this.one(tx, id, { statuses: ["active", "dormant", "pending_review"], visibleOnly: true });
          if (!row) continue;
          await this.reinforce(tx, row, "wrong_id", `Flagged wrong by ${ctx.agentKind} at session wrap-up`);
          flagged++;
        }
        const stored = outcomes.filter((o) => o.result.status === "active" || o.result.status === "pending_review");
        const pending = stored.filter((o) => o.result.status === "pending_review").length;
        const conflicts = [...new Set(outcomes.flatMap((o) => o.result.conflicts ?? []))];
        const report =
          `Stored ${stored.length} memories (${pending} pending review), ${loopsCreated} open loops, ` +
          `reinforced ${reinforced}, flagged ${flagged} as wrong` +
          (conflicts.length ? `, ${conflicts.length} conflicts opened` : "") +
          ".";
        await this.activity(tx, "wrap", `Session wrap: ${stored.length} stored, ${loopsCreated} open loops`, {
          detail: `reinforced=${reinforced} flagged=${flagged}`,
          ...(episodeRow ? { memory_id: episodeRow.id } : {}),
        });
        return {
          wrap_id: episode.result.id ?? randomUUID(),
          stored_count: stored.length,
          pending_review_count: pending,
          open_loops_created: loopsCreated,
          reinforced_count: reinforced,
          flagged_wrong_count: flagged,
          conflicts,
          report,
        };
      }),
    );
  }

  async revise(ctx: AccessContext, rawInput: MemoryReviseInput): Promise<MemoryReviseOutput> {
    const input = MemoryReviseInputSchema.parse(rawInput);
    return this.run(ctx, (tx) =>
      this.idempotent(tx, "memory_revise", input.client_op_id, input, async () => {
        const row = await this.one(tx, input.id);
        if (!row) throw notFound();
        if (row.status === "forgotten") throw new MemoryError("Memory was forgotten", "forgotten");
        if (input.expected_version !== undefined && input.expected_version !== row.version)
          throw new MemoryError(`Version conflict: memory is at version ${row.version}`, "conflict");
        const act = <T>(fn: () => Promise<T>) => (ctx.isHumanAdmin ? this.withRow(tx, row, fn) : fn());
        const owns = ownsRevision(ctx, row);
        const now = this.nowIso();
        const base = { id: row.id, action: input.action };
        switch (input.action) {
          case "forget": {
            const receipt = await this.forgetWithin(tx, [row.id], input.reason, true);
            return { ...base, status: "forgotten", deletion_receipt: receipt, message: "Memory forgotten and suppressed" };
          }
          case "pin":
          case "unpin": {
            if (!ctx.isHumanAdmin) throw new MemoryError("Pinning requires a human admin", "forbidden");
            await act(() => tx.updateMemory(row.id, { pinned: input.action === "pin" }, row.version));
            await act(() => tx.insertEvent(row.id, input.action === "pin" ? "pinned" : "unpinned", { version: row.version + 1, reason: input.reason }));
            return { ...base, status: row.status, message: input.action === "pin" ? "Pinned" : "Unpinned" };
          }
          case "invalidate":
          case "merge": {
            const target = input.action === "merge" ? await this.one(tx, input.merge_into!, { visibleOnly: true }) : undefined;
            if (input.action === "merge" && (!target || target.status !== "active")) throw notFound("Merge target not found");
            if (owns) {
              const patch: MemoryUpdate =
                input.action === "merge"
                  ? { status: "superseded", superseded_by: target!.id, valid_until: laterIso(row.valid_from, now) }
                  : { status: "invalidated", invalidated_at: now, valid_until: laterIso(row.valid_from, now) };
              if (!(await act(() => tx.updateMemory(row.id, patch, row.version)))) throw new MemoryError("Memory not writable", "forbidden");
              await act(() => tx.insertEvent(row.id, input.action === "merge" ? "merged" : "invalidated", { version: row.version + 1, reason: input.reason }));
              return { ...base, status: patch.status!, message: input.action === "merge" ? `Merged into ${target!.id}` : "Invalidated" };
            }
            const reviewId = await tx.flagForReview(
              row.id,
              input.action === "merge"
                ? `${ctx.agentKind} proposes merging into ${target!.id}: ${input.reason}`
                : `${ctx.agentKind} proposes invalidation: ${input.reason}`,
            );
            return { ...base, status: row.status, review_id: reviewId, message: "Proposed for human review" };
          }
          case "correct": {
            const content = input.new_content!;
            const scope = row.status === "pending_review" ? (row.target_scope ?? "project") : row.scope_kind;
            const placement = evaluateWritePlacement(ctx, { content, context: row.context, kind: row.kind, scope_hint: scope });
            if (owns && placement.status !== "rejected" && (placement.status === "active" || row.status === "pending_review")) {
              const hash = contentHash(placement.content);
              if (await tx.isSuppressed(placement.content, scopeOf(row))) throw new MemoryError(SUPPRESSED, "conflict");
              if (!(await act(() => tx.updateMemory(row.id, { content: placement.content, content_hash: hash }, row.version))))
                throw new MemoryError("Memory not writable", "forbidden");
              await act(() => tx.insertEvent(row.id, "corrected", { version: row.version + 1, reason: input.reason }));
              return { ...base, status: row.status, message: `Corrected to version ${row.version + 1}` };
            }
            const generation = await tx.lockGeneration();
            const outcome = await act(() =>
              this.writeItem(
                tx,
                {
                  content,
                  context: row.context,
                  kind: row.kind,
                  tier: row.tier,
                  scope_hint: scope,
                  supersedes_id: row.id,
                  importance: row.importance,
                  ...(row.subject ? { subject: row.subject } : {}),
                  ...(row.attribute ? { attribute: row.attribute } : {}),
                  ...(Object.keys(row.qualifiers).length ? { qualifiers: row.qualifiers as SaveMemoryItem["qualifiers"] } : {}),
                },
                0,
                generation,
              ),
            );
            if (outcome.result.status === "rejected")
              throw new MemoryError(outcome.result.reason ?? "Correction rejected", outcome.result.reason === SUPPRESSED ? "conflict" : "invalid");
            return {
              ...base,
              status: outcome.result.status,
              ...(outcome.result.id ? { new_id: outcome.result.id } : {}),
              ...(outcome.reviewId ? { review_id: outcome.reviewId } : {}),
              message: outcome.result.status === "pending_review" ? "Correction proposed for human review" : "Superseded with corrected memory",
            };
          }
        }
      }),
    );
  }

  async get(ctx: AccessContext, id: string): Promise<MemoryRecord | undefined> {
    return this.run(ctx, async (tx) => {
      const row = await this.one(tx, id, { visibleOnly: true });
      return row && row.status !== "forgotten" ? toKernelMemory(row) : undefined;
    });
  }

  // -------------------------------------------------------------------------
  // Learning & research profiles

  async recordLearningAttempt(ctx: AccessContext, rawInput: LearningRecordAttemptInput): Promise<LearningRecordAttemptOutput> {
    const input = LearningRecordAttemptInputSchema.parse(rawInput);
    if (!ctx.projectId) throw invalid("Learning attempts require a project context");
    return this.run(ctx, (tx) =>
      this.idempotent(tx, "learning_record_attempt", input.client_op_id, input, async () => {
        const concept = await tx.ensureConcept(input.concept.trim().toLowerCase());
        const generation = await tx.lockGeneration();
        const outcome = await this.writeItem(
          tx,
          {
            content: `Attempt on "${input.concept.trim()}" was ${input.correct ? "correct" : "incorrect"}: ${input.response.trim()}`.slice(0, 1500),
            context: `Learning attempt for concept ${input.concept.trim()}`,
            kind: "quiz-attempt",
            tier: "episodic",
            evidence_type: "quiz",
            scope_hint: "project",
          },
          0,
          generation,
          { allowDuplicate: true },
        );
        if (!outcome.row || outcome.result.status === "rejected") throw invalid(outcome.result.reason ?? "Attempt rejected");
        const attempt = await tx.insertAttempt({ concept_id: concept.id, memory_id: outcome.row.id, response: input.response, correct: input.correct });
        return { attempt_id: attempt, concept_id: concept.id };
      }),
    );
  }

  async listDueReviews(ctx: AccessContext, rawInput: LearningDueReviewsInput): Promise<LearningDueReviewsOutput> {
    const input = LearningDueReviewsInputSchema.parse(rawInput);
    return this.run(ctx, async (tx) => {
      const now = this.clock();
      const items = (await tx.listConcepts(500))
        .map((c) => ({ concept_id: c.id, concept: c.concept, due_at: conceptDueAt(c, c.attempts) }))
        .filter((c) => Date.parse(c.due_at) <= now)
        .sort((a, b) => a.due_at.localeCompare(b.due_at));
      return { items: items.slice(0, input.limit ?? 10) };
    });
  }

  async addResearchClaim(ctx: AccessContext, rawInput: ResearchAddClaimInput): Promise<ResearchAddClaimOutput> {
    const input = ResearchAddClaimInputSchema.parse(rawInput);
    return this.run(ctx, (tx) =>
      this.idempotent(tx, "research_add_claim", input.client_op_id, input, async () => {
        const generation = await tx.lockGeneration();
        const outcome = await this.writeItem(
          tx,
          { content: input.claim, context: "Research claim recorded via research_add_claim", kind: "claim", tier: "semantic", evidence_type: "source", scope_hint: "project" },
          0,
          generation,
          { allowDuplicate: true },
        );
        if (!outcome.row || outcome.result.status === "rejected") throw invalid(outcome.result.reason ?? "Claim rejected");
        const claimId = await tx.insertClaim(outcome.row.id, outcome.row.content);
        const evidence = input.evidence_ids?.length ? await tx.findMemories({ ids: input.evidence_ids, visibleOnly: true }) : [];
        for (const row of evidence) await tx.attempt(() => tx.insertClaimEvidence(claimId, row.id));
        return { claim_id: claimId };
      }),
    );
  }

  async listResearchClaims(ctx: AccessContext, rawInput: ResearchListClaimsInput): Promise<ResearchListClaimsOutput> {
    const input = ResearchListClaimsInputSchema.parse(rawInput);
    return this.run(ctx, async (tx) => ({
      items: (await tx.listClaims(input.limit ?? 20)).map((c) => ({ id: c.id, claim: c.claim, evidence_ids: c.evidence_ids })),
    }));
  }

  // -------------------------------------------------------------------------
  // Dashboard

  async getOverview(ctx: AccessContext): Promise<OverviewStats> {
    return this.run(overviewContext(ctx), async (tx) => {
      const stats = await tx.memoryStats();
      const counts = await tx.overviewCounts();
      const now = this.clock();
      const settingsRow = await tx.getSettingsRow();
      const settings = mergeSettings(this.defaults, settingsRow?.settings);
      const usage = await tx.usageSince(iso(startOfUtcDay(now)), iso(now - HOUR_MS));
      const tally = (pick: (s: (typeof stats)[number]) => string | null) => {
        const out: Record<string, number> = {};
        for (const s of stats) {
          if (s.status === "forgotten" || s.status === "rejected") continue;
          const key = pick(s);
          if (key) out[key] = (out[key] ?? 0) + s.count;
        }
        return out;
      };
      const statusCount = (status: MemoryStatus) => stats.filter((s) => s.status === status).reduce((n, s) => n + s.count, 0);
      return {
        counts: {
          total: stats.filter((s) => s.status !== "forgotten").reduce((n, s) => n + s.count, 0),
          active: statusCount("active"),
          pending_review: counts.open_reviews,
          conflicts: counts.open_conflicts,
          dormant: statusCount("dormant"),
          forgotten: statusCount("forgotten"),
          entities: counts.entities,
          mental_models: counts.cards,
          active_tokens: counts.active_tokens,
        },
        by_scope: tally((s) => s.scope_kind),
        by_tier: tally((s) => s.tier),
        by_agent: tally((s) => (s.agent === "human" ? null : s.agent)),
        budget: {
          today_usd: Math.round(usage.cost_usd * 10_000) / 10_000,
          cap_usd: settings.daily_cost_cap_usd,
          today_tokens: usage.tokens,
          token_cap: settings.daily_token_cap,
          circuit_open:
            usage.cost_usd + usage.reserved_usd >= settings.daily_cost_cap_usd ||
            usage.tokens + usage.reserved_tokens >= settings.daily_token_cap,
        },
        worker: {
          last_consolidation_at: settingsRow?.worker_state.last_consolidation_at ?? null,
          running: counts.running_jobs > 0,
          queue_depth: counts.queued_jobs,
        },
        recent_activity: await tx.listActivity(25),
      };
    });
  }

  async listMemories(ctx: AccessContext, filter: MemoryListFilter): Promise<{ items: MemoryView[]; total: number }> {
    const pick = <T>(schema: z.ZodType<T>, value: string | undefined): T | undefined => {
      if (value === undefined || value === "" || value === "all") return undefined;
      const parsed = schema.safeParse(value);
      if (!parsed.success) throw invalid(`Invalid filter value: ${value}`);
      return parsed.data;
    };
    const status = pick(MemoryStatusSchema, filter.status);
    const scope = pick(ScopeKindSchema, filter.scope);
    const tier = pick(MemoryTierSchema, filter.tier);
    const kind = pick(MemoryKindSchema, filter.kind);
    const asOf = filter.as_of && !Number.isNaN(Date.parse(filter.as_of)) ? new Date(filter.as_of).toISOString() : undefined;
    if (filter.as_of && !asOf) throw invalid("Invalid as_of timestamp");
    const query: MemoryQuery = {
      statuses: status ? [status] : asOf ? HISTORY_STATUSES : LIVE_STATUSES,
      ...(scope ? { scopes: [scope] } : {}),
      ...(tier ? { tiers: [tier] } : {}),
      ...(kind ? { kinds: [kind] } : {}),
      ...(filter.agent && filter.agent !== "all" ? { agent: filter.agent } : {}),
      ...(filter.project_id && filter.project_id !== "all" ? { projectId: filter.project_id } : {}),
      ...(filter.workspace && filter.workspace !== "all" ? { workspace: filter.workspace } : {}),
      ...(filter.q?.trim() ? { search: filter.q.trim() } : {}),
      ...(asOf ? { validAt: asOf, createdBefore: asOf } : {}),
    };
    const limit = Math.min(500, Math.max(1, Math.floor(filter.limit ?? 100)));
    const offset = Math.max(0, Math.floor(filter.offset ?? 0));
    return this.run(overviewContext(ctx), async (tx) => {
      const total = await tx.countMemories(query);
      let rows = await tx.findMemories({ ...query, orderBy: "pinned_updated", limit, offset });
      if (asOf && rows.length) {
        const versions = await tx.history(rows.map((r) => r.id));
        rows = rows.map((row) => {
          const v = versions.filter((x) => x.memory_id === row.id && x.recorded_at <= asOf).at(-1);
          return v && typeof v.payload.content === "string"
            ? { ...row, content: v.payload.content, version: v.version, ...(typeof v.payload.status === "string" ? { status: v.payload.status as MemoryStatus } : {}) }
            : row;
        });
      }
      return { items: await this.views(tx, rows), total };
    });
  }

  async getMemoryDetail(ctx: AccessContext, id: string): Promise<MemoryDetailView> {
    return this.run(overviewContext(ctx), async (tx) => {
      const row = await this.one(tx, id);
      if (!row) throw notFound();
      const events = await tx.listEvents(id);
      return {
        memory: (await this.views(tx, [row]))[0]!,
        versions: toVersionViews(await tx.history([id]), events),
        sources: (await tx.listSources([id])).map(toSourceView),
        events: events.map(toEventView).sort((a, b) => b.created_at.localeCompare(a.created_at)),
        entities: (await tx.listEntities({ memoryId: id })).map(toEntityView),
        edges: (await tx.listEdges({ memoryId: id })).map(toEdgeView),
        conflicts: (await tx.listConflicts({ memoryId: id })).map(toConflictView),
      };
    });
  }

  async createHumanMemory(ctx: AccessContext, input: CreateHumanMemoryInput): Promise<MemoryView> {
    const base = overviewContext(ctx);
    const scope = ScopeKindSchema.parse(input.scope);
    if (scope === "session" || scope === "agent_private") throw invalid(`A human memory cannot be ${scope}-scoped`);
    if (scope === "project" && !input.project_id) throw invalid("Project scope requires project_id");
    const importance = Math.round(input.importance ?? 5);
    if (importance < 1 || importance > 10) throw invalid("importance must be 1..10");
    return this.run(base, async (tx) => {
      const project = input.project_id ? await tx.getProject(input.project_id) : undefined;
      if (input.project_id && !project) throw notFound("Project not found");
      const workspace = WorkspaceSlug.parse(project?.workspace ?? input.workspace ?? ctx.workspace);
      if (project && input.workspace && input.workspace !== project.workspace) throw invalid("Project belongs to another workspace");
      if (!memberOf(base, workspace)) throw new MemoryError("Workspace not permitted", "forbidden");
      await tx.ensureWorkspace(workspace);
      await tx.rescope({ ...base, workspace, projectId: project?.id ?? null, projectIsolated: project?.isolated ?? false });
      const generation = await tx.lockGeneration();
      const outcome = await this.writeItem(
        tx,
        {
          content: input.content,
          context: input.context,
          kind: MemoryKindSchema.parse(input.kind),
          tier: MemoryTierSchema.parse(input.tier),
          scope_hint: scope,
          evidence_type: "explicit",
          importance,
          ...(input.subject?.trim() ? { subject: input.subject.trim() } : {}),
          ...(input.attribute?.trim() ? { attribute: input.attribute.trim() } : {}),
          ...(input.valid_from ? { valid_from: input.valid_from } : {}),
        },
        0,
        generation,
        { human: { pinned: input.pinned || input.is_user_rule, is_user_rule: input.is_user_rule } },
      );
      if (outcome.result.status === "rejected" || !outcome.row)
        throw new MemoryError(outcome.result.reason ?? "Rejected", outcome.result.reason === SUPPRESSED ? "conflict" : "invalid");
      const row = outcome.row;
      if (outcome.result.status === "active") {
        await tx.insertOutbox({ memory_id: row.id, operation: "upsert", path: vaultPath(row) });
        await this.activity(tx, "save", input.is_user_rule ? "Human created [user-approved rule]" : "Human added direct memory", {
          scope: row.scope_kind,
          memory_id: row.id,
        });
      }
      await tx.rescope(base);
      return (await this.views(tx, [row]))[0]!;
    });
  }

  async patchMemory(ctx: AccessContext, id: string, patch: MemoryPatch): Promise<MemoryView> {
    const base = overviewContext(ctx);
    return this.run(base, async (tx) => {
      const row = await this.one(tx, id);
      if (!row) throw notFound();
      if (row.status === "forgotten") throw new MemoryError("Memory was forgotten", "forgotten");
      if (patch.expected_version !== undefined && patch.expected_version !== row.version)
        throw new MemoryError(`Version conflict: memory is at version ${row.version}`, "conflict");
      const update: MemoryUpdate = {};
      const events: Array<[string, Record<string, string>]> = [];
      await this.withRow(tx, row, async () => {
        const rowCtx = tx.ctx;
        if (patch.content !== undefined && patch.content.trim() !== row.content) {
          const placement = evaluateWritePlacement(rowCtx, {
            content: patch.content,
            context: row.context,
            kind: row.kind,
            scope_hint: rowCtx.projectId ? "project" : "global",
          });
          if (placement.status === "rejected") throw invalid(placement.reviewReason ?? "Content rejected");
          const hash = contentHash(placement.content);
          if (await tx.isSuppressed(placement.content, scopeOf(row))) throw new MemoryError(SUPPRESSED, "conflict");
          update.content = placement.content;
          update.content_hash = hash;
          events.push(["edited", { note: `Updated to v${row.version + 1}` }]);
        }
        if (patch.pinned !== undefined && patch.pinned !== row.pinned) {
          update.pinned = patch.pinned;
          events.push([patch.pinned ? "pinned" : "unpinned", {}]);
        }
        if (patch.importance !== undefined) {
          const importance = Math.round(patch.importance);
          if (importance < 1 || importance > 10) throw invalid("importance must be 1..10");
          update.importance = importance;
        }
        if (patch.scope !== undefined && patch.scope !== row.scope_kind) {
          const scope = ScopeKindSchema.parse(patch.scope);
          if (row.status === "pending_review") throw invalid("Resolve the review to change a proposal's scope");
          if (scope === "session" || scope === "agent_private") throw invalid(`Cannot move a memory into ${scope} scope`);
          if (!canWriteScope(rowCtx, scope) || !mayReplaceScope(scope, row.scope_kind))
            throw new MemoryError(`Scope ${scope} not permitted for this memory`, "forbidden");
          update.scope_kind = scope;
          events.push(["rescoped", { note: `${row.scope_kind} -> ${scope}` }]);
        }
        if (patch.status !== undefined && patch.status !== row.status) {
          const status = MemoryStatusSchema.parse(patch.status);
          if (!["active", "dormant", "archived", "invalidated", "superseded"].includes(status) || row.status === "pending_review")
            throw invalid(`Cannot change status from ${row.status} to ${status}`);
          update.status = status;
          if (status === "invalidated") Object.assign(update, { invalidated_at: this.nowIso(), valid_until: laterIso(row.valid_from, this.nowIso()) });
          if (status === "active" && row.status === "invalidated") Object.assign(update, { invalidated_at: null, valid_until: null });
          events.push(["status_changed", { note: `${row.status} -> ${status}` }]);
        }
        if (!Object.keys(update).length) return;
        if (!(await tx.updateMemory(id, update, row.version))) throw new MemoryError("Memory not writable", "forbidden");
        for (const [type, payload] of events) await tx.insertEvent(id, type, { ...payload, version: row.version + 1, agent_kind: "human" });
        await tx.insertOutbox({ memory_id: id, operation: "upsert", path: vaultPath(row) });
      });
      const updated = await this.one(tx, id);
      return (await this.views(tx, [updated!]))[0]!;
    });
  }

  async supersedeMemory(ctx: AccessContext, id: string, input: SupersedeInput): Promise<{ old_id: string; new_memory: MemoryView }> {
    const base = overviewContext(ctx);
    if (!input.new_content?.trim()) throw invalid("new_content required");
    if (!input.reason?.trim()) throw invalid("reason required");
    return this.run(base, async (tx) => {
      const old = await this.one(tx, id);
      if (!old) throw notFound();
      if (old.status === "forgotten") throw new MemoryError("Memory was forgotten", "forgotten");
      if (old.status === "pending_review") throw invalid("Resolve the pending review instead of superseding it");
      const outcome = await this.withRow(tx, old, async () => {
        const generation = await tx.lockGeneration();
        const result = await this.writeItem(
          tx,
          {
            content: input.new_content,
            context: old.context,
            kind: old.kind,
            tier: old.tier,
            scope_hint: old.scope_kind,
            supersedes_id: old.id,
            importance: old.importance,
            evidence_type: "explicit",
            ...(input.valid_from ? { valid_from: input.valid_from } : {}),
            ...(old.subject ? { subject: old.subject } : {}),
            ...(old.attribute ? { attribute: old.attribute } : {}),
            ...(Object.keys(old.qualifiers).length ? { qualifiers: old.qualifiers as SaveMemoryItem["qualifiers"] } : {}),
          },
          0,
          generation,
          { human: { pinned: old.pinned, is_user_rule: old.is_user_rule } },
        );
        if (result.result.status === "rejected" || !result.row)
          throw new MemoryError(result.result.reason ?? "Rejected", result.result.reason === SUPPRESSED ? "conflict" : "invalid");
        await tx.insertEvent(result.row.id, "superseded_predecessor", { version: 1, reason: input.reason, agent_kind: "human" });
        await tx.insertOutbox({ memory_id: result.row.id, operation: "upsert", path: vaultPath(result.row) });
        return result;
      });
      await this.activity(tx, "save", `Superseded ${old.id} -> ${outcome.row!.id}`, {
        detail: input.reason,
        scope: outcome.row!.scope_kind,
        memory_id: outcome.row!.id,
      });
      return { old_id: old.id, new_memory: (await this.views(tx, [outcome.row!]))[0]! };
    });
  }

  async listReviews(ctx: AccessContext, state: "open" | "resolved" = "open"): Promise<ReviewItemView[]> {
    return this.run(overviewContext(ctx), async (tx) => {
      const reviews = await tx.listReviews({ state });
      const rows = reviews.length ? await tx.findMemories({ ids: reviews.map((r) => r.memory_id) }) : [];
      const view = await this.viewContext(tx, rows);
      const byId = new Map(rows.map((r) => [r.id, r]));
      return reviews
        .flatMap((r) => (byId.has(r.memory_id) ? [toReviewView(r, byId.get(r.memory_id)!, view)] : []))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
    });
  }

  private async activateProposal(tx: BackendTx, row: StoredMemory, targetScope: ScopeKind, content: string | null, now: string) {
    const target = targetScope;
    if (target !== "session" && !canWriteScope({ ...tx.ctx, trustLevel: "human" }, target))
      throw new MemoryError(`Target scope ${target} not permitted for this project`, "forbidden");
    const update: MemoryUpdate = {
      status: "active",
      scope_kind: target,
      target_scope: null,
      review_reason: null,
      trust_level: content ? "human" : row.trust_level === "human" ? "human" : "user_stated_verified",
    };
    if (content) {
      const placement = evaluateWritePlacement({ ...tx.ctx, trustLevel: "human" }, {
        content,
        context: row.context,
        kind: row.kind,
        scope_hint: tx.ctx.projectId ? "project" : "global",
      });
      if (placement.status === "rejected") throw invalid(placement.reviewReason ?? "Edited content rejected");
      update.content = placement.content;
      update.content_hash = contentHash(placement.content);
    }
    const finalContent = update.content ?? row.content;
    if (await tx.isSuppressed(finalContent, { ...scopeOf(row), scope_kind: target }))
      throw new MemoryError(SUPPRESSED, "conflict");
    if (!(await tx.updateMemory(row.id, update, row.version))) throw new MemoryError("Memory not writable", "forbidden");
    if (row.supersedes_id) {
      const old = await this.one(tx, row.supersedes_id);
      if (old && ["active", "dormant", "conflicted"].includes(old.status))
        await this.withRow(tx, old, async () => {
          await tx.updateMemory(old.id, { status: "superseded", valid_until: laterIso(old.valid_from, now), superseded_by: row.id });
          await tx.insertEvent(old.id, "superseded", { version: old.version + 1, by: row.id, agent_kind: "human" });
        });
    }
    const fresh = await this.one(tx, row.id);
    if (fresh) await this.reinforce(tx, fresh, "human_confirmed", null);
    return { status: "active" as MemoryStatus, scope: target, content: finalContent };
  }

  async resolveReview(ctx: AccessContext, id: string, input: ResolveReviewInput): Promise<ReviewItemView> {
    const base = overviewContext(ctx);
    if (input.decision !== "approve" && input.decision !== "reject") throw invalid("decision must be approve or reject");
    const targetOverride = input.target_scope ? ScopeKindSchema.parse(input.target_scope) : undefined;
    return this.run(base, async (tx) => {
      const review = (await tx.listReviews({ ids: [id] }))[0];
      if (!review) throw notFound("Review item not found");
      if (review.state === "resolved") throw new MemoryError("Review already resolved", "conflict");
      const memory = await this.one(tx, review.memory_id);
      if (!memory || memory.status === "forgotten") throw new MemoryError("Memory was forgotten", "forgotten");
      const now = this.nowIso();
      const edited = input.edited_content?.trim() || null;
      const proposed = review.proposed_content ?? memory.content;
      let final: { status: MemoryStatus; scope: ScopeKind; content: string } = {
        status: memory.status,
        scope: memory.scope_kind,
        content: memory.content,
      };
      await this.withRow(tx, memory, async () => {
        if (memory.status === "pending_review") {
          if (input.decision === "approve") final = await this.activateProposal(tx, memory, targetOverride ?? review.target_scope, edited, now);
          else {
            await tx.updateMemory(memory.id, { status: "rejected" }, memory.version);
            final = { ...final, status: "rejected" };
          }
        } else if (input.decision === "approve") {
          if (edited && edited !== memory.content) {
            const hash = contentHash(edited);
            if (await tx.isSuppressed(edited, scopeOf(memory))) throw new MemoryError(SUPPRESSED, "conflict");
            await tx.updateMemory(memory.id, { content: edited, content_hash: hash, trust_level: "human" }, memory.version);
            final = { ...final, content: edited };
          }
          const fresh = await this.one(tx, memory.id);
          if (fresh) await this.reinforce(tx, fresh, "human_confirmed", null);
        } else {
          await tx.updateMemory(memory.id, { status: "invalidated", invalidated_at: now, valid_until: laterIso(memory.valid_from, now) }, memory.version);
          final = { ...final, status: "invalidated" };
        }
        await tx.insertEvent(memory.id, "reviewed", {
          decision: input.decision,
          version: memory.version + 1,
          agent_kind: "human",
          ...(input.note ? { note: input.note } : {}),
        });
        if (final.status === "active") await tx.insertOutbox({ memory_id: memory.id, operation: "upsert", path: vaultPath(memory) });
      });
      await tx.updateReview(id, {
        state: "resolved",
        decision: input.decision,
        resolved_by: ctx.principalId,
        resolved_at: now,
        resolution_note: input.note?.trim() || null,
        ...(input.decision === "approve" && memory.status === "pending_review" ? { target_scope: final.scope } : {}),
        ...(edited ? { proposed_content: edited } : {}),
      });
      await tx.insertTelemetry({
        task_type: "review_resolution",
        input_payload: {
          memory_id: memory.id,
          review_id: review.id,
          reason: review.reason,
          kind: memory.kind,
          from_scope: memory.scope_kind,
          context: memory.context,
          agent_kind: memory.agent_kind ?? "human",
        },
        proposed_output: { status: memory.status === "pending_review" ? "active" : memory.status, scope: review.target_scope, content: proposed },
        human_action: input.decision === "approve" ? (edited ? "edit_approve" : "approve") : "reject",
        final_output: final,
      });
      await this.activity(
        tx,
        input.decision === "approve" ? "review_approved" : "review_rejected",
        input.decision === "approve"
          ? `Approved ${memory.id} into ${final.scope} scope (+1 telemetry pair)`
          : `Rejected proposed memory ${memory.id} (+1 telemetry pair)`,
        { scope: final.scope, memory_id: memory.id, ...(input.note ? { detail: input.note } : {}) },
      );
      const updatedReview = (await tx.listReviews({ ids: [id] }))[0]!;
      const updatedMemory = (await this.one(tx, memory.id))!;
      return toReviewView(updatedReview, updatedMemory, await this.viewContext(tx, [updatedMemory]));
    });
  }

  async listConflicts(ctx: AccessContext, state: "open" | "resolved" = "open"): Promise<ConflictDetailView[]> {
    return this.run(overviewContext(ctx), async (tx) => this.conflictDetails(tx, await tx.listConflicts({ state })));
  }

  private async conflictDetails(tx: BackendTx, conflicts: Awaited<ReturnType<BackendTx["listConflicts"]>>): Promise<ConflictDetailView[]> {
    const rows = conflicts.length ? await tx.findMemories({ ids: conflicts.flatMap((c) => [c.memory_a_id, c.memory_b_id]) }) : [];
    const view = await this.viewContext(tx, rows);
    const byId = new Map(rows.map((r) => [r.id, toMemoryView(r, view)]));
    return conflicts
      .flatMap((c) => (byId.has(c.memory_a_id) && byId.has(c.memory_b_id) ? [toConflictDetail(c, byId.get(c.memory_a_id)!, byId.get(c.memory_b_id)!)] : []))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async resolveConflict(ctx: AccessContext, id: string, input: ResolveConflictInput): Promise<ConflictDetailView> {
    const base = overviewContext(ctx);
    return this.run(base, async (tx) => {
      const conflict = (await tx.listConflicts({ ids: [id] }))[0];
      if (!conflict) throw notFound("Conflict not found");
      if (conflict.state === "resolved") throw new MemoryError("Conflict already resolved", "conflict");
      let action: ConflictAction | undefined = input.action;
      if (!action && input.winner_memory_id === conflict.memory_a_id) action = "keep_a";
      if (!action && input.winner_memory_id === conflict.memory_b_id) action = "keep_b";
      if (!action || !["keep_a", "keep_b", "keep_both", "merge"].includes(action))
        throw invalid("action or a winner_memory_id from this conflict is required");
      const a = await this.one(tx, conflict.memory_a_id);
      const b = await this.one(tx, conflict.memory_b_id);
      if (!a || !b || a.status === "forgotten" || b.status === "forgotten") throw new MemoryError("A conflicting memory was forgotten", "forgotten");
      const now = this.nowIso();
      const closeReviews = async (row: StoredMemory, decision: "approve" | "reject") => {
        for (const review of await tx.listReviews({ state: "open", memoryIds: [row.id] }))
          await tx.updateReview(review.id, {
            state: "resolved",
            decision,
            resolved_by: ctx.principalId,
            resolved_at: now,
            resolution_note: `Resolved via conflict ${conflict.id} (${action})`,
          });
      };
      const keep = async (row: StoredMemory) => {
        if (row.status === "pending_review") {
          await this.withRow(tx, row, () => this.activateProposal(tx, row, row.target_scope ?? "project", null, now));
          await closeReviews(row, "approve");
        } else if (row.status === "conflicted")
          await this.withRow(tx, row, () => tx.updateMemory(row.id, { status: "active" }, row.version));
      };
      const retire = async (row: StoredMemory, winner: string) => {
        await this.withRow(tx, row, async () => {
          if (row.status === "pending_review") await tx.updateMemory(row.id, { status: "rejected" }, row.version);
          else if (["active", "dormant", "conflicted"].includes(row.status))
            await tx.updateMemory(row.id, { status: "superseded", valid_until: laterIso(row.valid_from, now), superseded_by: winner }, row.version);
          await tx.insertEvent(row.id, "conflict_retired", { version: row.version + 1, by: winner, agent_kind: "human" });
        });
        await closeReviews(row, "reject");
      };
      let mergedId: string | undefined;
      if (action === "keep_a") {
        await keep(a);
        await retire(b, a.id);
      } else if (action === "keep_b") {
        await keep(b);
        await retire(a, b.id);
      } else if (action === "keep_both") {
        await keep(a);
        await keep(b);
      } else {
        const content = input.merged_content?.trim() || `${a.content} / ${b.content}`;
        const outcome = await this.withRow(tx, a, async () => {
          const generation = await tx.lockGeneration();
          return this.writeItem(
            tx,
            {
              content,
              context: `Merged resolution for contested slot ${conflict.slot_key.slice(0, 12)}`,
              kind: a.kind,
              tier: a.tier,
              scope_hint: a.status === "pending_review" ? (a.target_scope ?? "project") : a.scope_kind,
              importance: Math.max(a.importance, b.importance),
              evidence_type: "explicit",
              ...(a.subject ? { subject: a.subject } : {}),
              ...(a.attribute ? { attribute: a.attribute } : {}),
              ...(Object.keys(a.qualifiers).length ? { qualifiers: a.qualifiers as SaveMemoryItem["qualifiers"] } : {}),
            },
            0,
            generation,
            { human: { pinned: false, is_user_rule: false }, skipConflicts: true },
          );
        });
        if (!outcome.row || outcome.result.status === "rejected")
          throw new MemoryError(outcome.result.reason ?? "Merge rejected", outcome.result.reason === SUPPRESSED ? "conflict" : "invalid");
        mergedId = outcome.row.id;
        await retire(a, mergedId);
        await retire(b, mergedId);
      }
      await tx.updateConflict(id, {
        state: "resolved",
        resolution: JSON.stringify({ action, ...(input.note ? { note: input.note } : {}), ...(mergedId ? { merged_id: mergedId } : {}) }),
        resolved_by: ctx.principalId,
        resolved_at: now,
      });
      await tx.insertTelemetry({
        task_type: "conflict_resolution",
        input_payload: {
          conflict_id: conflict.id,
          slot_key: conflict.slot_key,
          reason: conflict.reason,
          memory_ids: [a.id, b.id],
          a_content: a.content,
          b_content: b.content,
        },
        proposed_output: { action: "keep_b", winner: b.id },
        human_action: action,
        final_output: { action, ...(mergedId ? { merged_id: mergedId, merged_content: input.merged_content ?? null } : {}) },
      });
      await this.activity(tx, "conflict_resolved", `Resolved [CONTESTED] slot via ${action}`, {
        detail: input.note ?? conflict.reason.slice(0, 120),
      });
      return (await this.conflictDetails(tx, await tx.listConflicts({ ids: [id] })))[0]!;
    });
  }

  async getGraph(ctx: AccessContext, filter: GraphFilter = {}): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
    const limit = Math.min(500, Math.max(1, filter.limit ?? 80));
    return this.run(overviewContext(ctx), async (tx) => {
      const entities = (
        await tx.listEntities({
          ...(filter.workspace ? { workspace: filter.workspace } : {}),
          ...(filter.project_id ? { projectId: filter.project_id } : {}),
        })
      )
        .sort((a, b) => b.mention_count - a.mention_count || a.canonical_name.localeCompare(b.canonical_name))
        .slice(0, limit);
      const ids = new Set(entities.map((e) => e.id));
      const edges = ids.size ? await tx.listEdges({ entityIds: [...ids] }) : [];
      return {
        nodes: entities.map(toGraphNode),
        edges: edges.filter((e) => ids.has(e.subject_id) && ids.has(e.object_id) && !e.valid_until).map(toEdgeView),
      };
    });
  }

  async listMentalModels(ctx: AccessContext, filter: CardFilter = {}): Promise<MentalModelCardView[]> {
    return this.run(ctx.isHumanAdmin ? overviewContext(ctx) : ctx, async (tx) =>
      (
        await tx.listCards({
          ...(filter.workspace ? { workspace: filter.workspace } : {}),
          ...(filter.project_id ? { projectId: filter.project_id } : {}),
        })
      )
        .sort((a, b) => (a.kind === b.kind ? b.refreshed_at.localeCompare(a.refreshed_at) : a.kind === "user_profile" ? -1 : 1))
        .map(toCardView),
    );
  }

  async upsertMentalModel(ctx: AccessContext, input: MentalModelInput): Promise<MentalModelCardView> {
    const base = overviewContext(ctx);
    if (input.card_type !== "user_profile" && input.card_type !== "project_brief") throw invalid("Invalid card_type");
    if (!input.title?.trim()) throw invalid("title required");
    const workspace = WorkspaceSlug.parse(input.workspace);
    if (!memberOf(base, workspace)) throw new MemoryError("Workspace not permitted", "forbidden");
    const sections = (input.sections ?? []).map((s) => ({
      heading: String(s.heading),
      bullets: (s.bullets ?? []).map((b) => ({ text: String(b.text), cited_ids: [...(b.cited_ids ?? [])] })),
    }));
    const cited = [...new Set(input.cited_memory_ids ?? sections.flatMap((s) => s.bullets.flatMap((b) => b.cited_ids)))];
    return this.run(base, async (tx) => {
      if (input.project_id && !(await tx.getProject(input.project_id))) throw notFound("Project not found");
      const id = input.id ?? randomUUID();
      const card = {
        ...(input.subtitle ? { subtitle: input.subtitle } : {}),
        summary: input.summary ?? "",
        sections,
        confidence: Math.min(1, Math.max(0, input.confidence ?? 0.5)),
      };
      await tx.saveCard({
        id,
        workspace,
        project_id: input.project_id ?? null,
        kind: input.card_type,
        title: input.title.trim(),
        markdown: renderCardMarkdown({ title: input.title.trim(), card }),
        cited_memory_ids: cited,
        card,
      });
      const saved = (await tx.listCards({ ids: [id] }))[0];
      if (!saved) throw notFound("Card not found");
      return toCardView(saved);
    });
  }

  async refreshMentalModel(ctx: AccessContext, id: string): Promise<MentalModelCardView> {
    return this.run(overviewContext(ctx), async (tx) => {
      const card = (await tx.listCards({ ids: [id] }))[0];
      if (!card) throw notFound("Card not found");
      const memories =
        card.kind === "user_profile"
          ? (await tx.findMemories({ statuses: ["active"], scopes: ["global", "workspace"], visibleOnly: true, limit: 400 })).filter(
              (m) => m.scope_kind === "global" || m.workspace === card.workspace,
            )
          : await tx.findMemories({
              statuses: ["active"],
              visibleOnly: true,
              workspace: card.workspace,
              ...(card.project_id ? { projectId: card.project_id } : { scopes: ["workspace", "global"] }),
              limit: 400,
            });
      const rebuilt = rebuildCard(card, memories, this.clock());
      await tx.saveCard({ ...rebuilt, markdown: renderCardMarkdown(rebuilt) });
      return toCardView((await tx.listCards({ ids: [id] }))[0]!);
    });
  }

  async listProspectiveItems(ctx: AccessContext, filter: ProspectiveFilter = {}): Promise<ProspectiveItem[]> {
    return this.run(ctx.isHumanAdmin && !ctx.projectId ? overviewContext(ctx) : ctx, (tx) =>
      tx.listProspective({
        unresolvedOnly: !filter.include_resolved,
        ...(filter.handoff_to ? { handoffTo: filter.handoff_to } : {}),
        limit: Math.min(500, filter.limit ?? 100),
      }),
    );
  }

  // -------------------------------------------------------------------------
  // Forget & audit

  async previewForget(ctx: AccessContext, input: ForgetPreviewInput): Promise<{ candidates: MemoryView[] }> {
    const scope = input.scope && input.scope !== "all" ? ScopeKindSchema.parse(input.scope) : undefined;
    return this.run(overviewContext(ctx), async (tx) => {
      if (!input.ids?.length && !input.query?.trim() && !scope) return { candidates: [] };
      const rows = await tx.findMemories({
        statuses: LIVE_STATUSES,
        ...(input.ids?.length ? { ids: input.ids } : {}),
        ...(input.query?.trim() ? { search: input.query.trim() } : {}),
        ...(scope ? { scopes: [scope] } : {}),
        orderBy: "pinned_updated",
        limit: 200,
      });
      return { candidates: await this.views(tx, rows) };
    });
  }

  private async forgetWithin(tx: BackendTx, ids: string[], reason: string, purgeSources: boolean): Promise<DeletionReceipt> {
    const ctx = tx.ctx;
    const why = reason.trim();
    if (!why) throw invalid("Reason required");
    const unique = [...new Set(ids)];
    if (!unique.length || unique.length > 500) throw invalid("Select between 1 and 500 memories");
    const rows = await tx.findMemories({ ids: unique });
    for (const id of unique) {
      const row = rows.find((r) => r.id === id);
      if (!row) throw notFound("Memory not found or not writable");
      if (row.status === "forgotten") throw new MemoryError("Memory already forgotten", "forgotten");
      if (!ctx.isHumanAdmin && !inForgetBoundary(ctx, row)) throw notFound("Memory not found or not writable");
    }
    const receiptId = randomUUID();
    let generation = 0;
    for (const id of unique) {
      const row = rows.find((r) => r.id === id)!;
      generation = await tx.forgetMemory(id, why, hashedShingles(row.content), purgeSources, receiptId);
    }
    await this.activity(tx, "forget", `Forgot ${unique.length} record(s) [gen #${generation}]`, {
      detail: `${purgeSources ? "Sources purged · " : ""}${why}`.slice(0, 300),
    });
    return {
      receipt_id: receiptId,
      deleted_ids: unique,
      deleted_count: unique.length,
      deletion_generation: generation,
      suppressions_created: unique.length * 2,
      sources_purged: purgeSources,
      reason: why,
      executed_at: this.nowIso(),
    };
  }

  async forget(ctx: AccessContext, ids: string[], reason: string, options: ForgetOptions = {}): Promise<DeletionReceipt> {
    return this.run(ctx.isHumanAdmin ? overviewContext(ctx) : ctx, (tx) =>
      this.forgetWithin(tx, ids, reason, options.purgeSources ?? true),
    );
  }

  async listSuppressions(ctx: AccessContext): Promise<SuppressionsView> {
    return this.run(overviewContext(ctx), async (tx) => ({
      items: toSuppressionViews(await tx.listSuppressions()),
      deletion_generation: await tx.currentGeneration(),
      ledger: groupLedger(await tx.listLedger()),
    }));
  }

  async replaySuppressions(ctx: AccessContext): Promise<ReplayResult> {
    return this.run(overviewContext(ctx), async (tx) => {
      const suppressions = await tx.listSuppressions();
      const rows = await tx.findMemories({ statuses: LIVE_STATUSES });
      const resurrected = rows.filter((row) => matchesSuppression(row.content, suppressions, { ...scopeOf(row), id: row.id }));
      let generation = await tx.currentGeneration();
      const receiptId = randomUUID();
      for (const row of resurrected)
        generation = await tx.forgetMemory(row.id, `Suppression replay (generation ${generation})`, hashedShingles(row.content), true, receiptId);
      const content = suppressions.filter((s) => s.kind === "content").length;
      return {
        ok: true,
        deletion_generation: generation,
        checked_records: rows.length,
        re_suppressed_count: resurrected.length,
        verified_at: this.nowIso(),
        message: resurrected.length
          ? `Re-suppressed ${resurrected.length} resurrected memories against ${content} hash/shingle suppressions (gen #${generation}).`
          : `Verified ${rows.length} live memories against ${content} hash/shingle suppressions (gen #${generation}). Zero resurrected records detected.`,
      };
    });
  }

  async getDeletionGeneration(tenantId: string): Promise<number> {
    return this.system(tenantId, (tx) => tx.currentGeneration());
  }

  // -------------------------------------------------------------------------
  // Operations

  async getUsageToday(tenantId: string): Promise<UsageToday> {
    return this.system(tenantId, async (tx) => {
      const now = this.clock();
      const settings = mergeSettings(this.defaults, (await tx.getSettingsRow())?.settings);
      const usage = await tx.usageSince(iso(startOfUtcDay(now)), iso(now - HOUR_MS));
      return {
        ...usage,
        cap_usd: settings.daily_cost_cap_usd,
        token_cap: settings.daily_token_cap,
        circuit_open:
          usage.cost_usd + usage.reserved_usd >= settings.daily_cost_cap_usd ||
          usage.tokens + usage.reserved_tokens >= settings.daily_token_cap,
      };
    });
  }

  async reserveOperation(tenantId: string, op: OperationRequest): Promise<{ id: string }> {
    if (!op.model?.trim()) throw invalid("model required");
    if (![op.estimated_usd, op.estimated_tokens].every((n) => Number.isFinite(n) && n >= 0)) throw invalid("Invalid estimate");
    return this.system(tenantId, async (tx) => {
      await tx.lockBudget();
      const now = this.clock();
      const settings = mergeSettings(this.defaults, (await tx.getSettingsRow())?.settings);
      const usage = await tx.usageSince(iso(startOfUtcDay(now)), iso(now - HOUR_MS));
      const verdict = checkBudget({
        costUsd: usage.cost_usd,
        reservedUsd: usage.reserved_usd,
        tokens: usage.tokens,
        reservedTokens: usage.reserved_tokens,
        estimatedUsd: op.estimated_usd,
        estimatedTokens: Math.ceil(op.estimated_tokens),
        dailyCapUsd: settings.daily_cost_cap_usd,
        dailyTokenCap: settings.daily_token_cap,
      });
      if (!verdict.allowed) throw new MemoryError(verdict.reason ?? "Daily budget exhausted", "cost_limit");
      return { id: await tx.insertOperation({ model: op.model.trim(), reserved_cost_usd: op.estimated_usd, reserved_tokens: Math.ceil(op.estimated_tokens) }) };
    });
  }

  async settleOperation(id: string, settlement: OperationSettlement, tenantId?: string): Promise<void> {
    const { cost_usd, input_tokens, output_tokens } = settlement;
    if (!Number.isFinite(cost_usd) || cost_usd < 0 || ![input_tokens, output_tokens].every((n) => Number.isSafeInteger(n) && n >= 0))
      throw invalid("Invalid settlement");
    await this.system(tenantId, async (tx) => {
      const settled = await tx.settleOperation(id, {
        status: settlement.status ?? "settled",
        cost_usd,
        input_tokens,
        output_tokens,
        settled_at: this.nowIso(),
      });
      if (!settled) throw notFound("Operation not found or already settled");
    });
  }

  async enqueueJob(tenantId: string, kind: string, payload: Record<string, unknown> = {}, options: EnqueueOptions = {}): Promise<string> {
    if (!/^[\w.:-]{1,64}$/.test(kind)) throw invalid("Invalid job kind");
    return this.system(tenantId, async (tx) =>
      tx.insertJob({
        kind,
        payload,
        available_at: options.availableAt ?? this.nowIso(),
        deletion_generation_at_enqueue: await tx.currentGeneration(),
      }),
    );
  }

  async claimNextJob(workerId: string, tenantId?: string): Promise<Job | null> {
    const now = this.clock();
    return this.system(tenantId, async (tx) => (await tx.claimJob(workerId, iso(now), iso(now - 15 * 60_000))) ?? null);
  }

  async completeJob(jobId: string, status: "succeeded" | "failed", error?: string, tenantId?: string): Promise<void> {
    await this.system(tenantId, async (tx) => {
      const job = await tx.getJob(jobId);
      if (!job) throw notFound("Job not found");
      const now = this.clock();
      const retry = status === "failed" && job.attempts < MAX_JOB_ATTEMPTS;
      await tx.updateJob(jobId, {
        state: retry ? "queued" : status,
        last_error: error?.slice(0, 2000) ?? null,
        finished_at: retry ? null : iso(now),
        ...(retry ? { available_at: iso(now + 2 ** job.attempts * 30_000) } : {}),
      });
    });
  }

  async listMemoriesNeedingEmbedding(tenantId: string, limit: number): Promise<EmbeddingCandidate[]> {
    return this.workerCandidates(tenantId, limit, "embedding");
  }

  async listMemoriesNeedingExtraction(tenantId: string, limit: number): Promise<EmbeddingCandidate[]> {
    return this.workerCandidates(tenantId, limit, "extraction");
  }

  private async workerCandidates(tenantId: string, limit: number, stage: "embedding" | "extraction"): Promise<EmbeddingCandidate[]> {
    return this.system(tenantId, async (tx) => {
      const generation = await tx.currentGeneration();
      return (
        await tx.findMemories({
          needsEmbedding: stage === "embedding",
          needsExtraction: stage === "extraction",
          statuses: stage === "embedding" ? ["active", "pending_review", "dormant"] : ["active"],
          visibleOnly: true,
          orderBy: "created_asc",
          limit: Math.min(500, Math.max(1, Math.floor(limit))),
        })
      ).map((r) => ({
        id: r.id,
        content_hash: r.content_hash,
        tenant_id: r.tenant_id,
        workspace: r.workspace,
        project_id: r.project_id,
        content: r.content,
        context: r.context,
        deletion_generation: generation,
      }));
    });
  }

  async saveMemoryEmbedding(tenantId: string, memoryId: string, embedding: number[], expectedGeneration: number): Promise<void> {
    if (embedding.length !== EMBEDDING_DIMENSIONS || !embedding.every(Number.isFinite))
      throw invalid(`Embedding must have ${EMBEDDING_DIMENSIONS} finite dimensions`);
    await this.system(tenantId, async (tx) => {
      const generation = await tx.lockGeneration();
      if (generation !== expectedGeneration) throw new MemoryError("Deletion generation changed", "conflict");
      const row = await this.one(tx, memoryId);
      if (!row) throw notFound();
      if (row.status === "forgotten") throw new MemoryError("Memory was forgotten", "forgotten");
      if (!(await this.withRow(tx, row, () => tx.updateMemory(memoryId, { embedding }))))
        throw new MemoryError("Memory not writable", "forbidden");
    });
  }

  async recordEntityLinks(tenantId: string, input: EntityLinkInput): Promise<{ entities: number; edges: number }> {
    return this.system(tenantId, async (tx) => {
      if (input.extraction && await tx.lockGeneration() !== input.extraction.deletion_generation)
        throw new MemoryError("Deletion generation changed", "conflict");
      const row = await this.one(tx, input.memory_id);
      if (!row) throw notFound();
      if (row.status === "forgotten") throw new MemoryError("Memory was forgotten", "forgotten");
      if (input.extraction && (row.status !== "active" || row.visibility !== "visible" || row.content_hash !== input.extraction.content_hash))
        throw new MemoryError("Memory changed during extraction", "conflict");
      return this.withRow(tx, row, async () => {
        const byName = new Map<string, string>();
        for (const entity of input.entities) {
          const name = canonicalName(entity.name);
          if (!name || !entity.type?.trim()) continue;
          const id = await tx.upsertEntity({
            workspace: row.workspace,
            project_id: row.project_id,
            canonical_name: name,
            type: entity.type.trim(),
            aliases: [...new Set([entity.name.trim(), ...(entity.aliases ?? []).map((a) => a.trim())].filter(Boolean))],
            description: entity.description?.trim() ?? "",
          });
          byName.set(name, id);
          await tx.linkEntity(row.id, id);
        }
        let edges = 0;
        for (const edge of input.edges ?? []) {
          const subject = byName.get(canonicalName(edge.subject));
          const object = byName.get(canonicalName(edge.object));
          if (!subject || !object || subject === object || !edge.predicate?.trim()) continue;
          if (
            await tx.insertEdge({
              subject_id: subject,
              predicate: edge.predicate.trim(),
              object_id: object,
              weight: edge.weight ?? 1,
              confidence: Math.min(1, Math.max(0, edge.confidence ?? 0.5)),
              evidence_memory_id: row.id,
            })
          )
            edges++;
        }
        if (input.extraction) await tx.insertEvent(row.id, "entities_extracted", { content_hash: row.content_hash });
        return { entities: byName.size, edges };
      });
    });
  }

  async runConsolidationDataPass(tenantId: string): Promise<ConsolidationResult> {
    const started = performance.now();
    return this.system(tenantId, async (tx) => {
      const generation = await tx.lockGeneration();
      const now = this.clock();
      const rows = (await tx.findMemories({ statuses: ["active"], visibleOnly: true, orderBy: "created_asc", limit: 5000 })).filter(
        (r) => r.status === "active",
      );
      const plan = planConsolidation(rows, now);
      for (const { row, keeper } of plan.superseded)
        await this.withRow(tx, row, async () => {
          await tx.updateMemory(row.id, { status: "superseded", superseded_by: keeper.id, valid_until: laterIso(row.valid_from, iso(now)) }, row.version);
          await tx.insertEvent(row.id, "deduplicated", { version: row.version + 1, by: keeper.id, agent_kind: "worker" });
        });
      for (const { row, status } of plan.transitions)
        await this.withRow(tx, row, () => tx.updateMemory(row.id, { status }, row.version));
      const known = await tx.listConflicts({});
      const pairs = new Set(known.flatMap((c) => [`${c.memory_a_id}|${c.memory_b_id}`, `${c.memory_b_id}|${c.memory_a_id}`]));
      let conflicts = 0;
      for (const { a, b, slot_key } of plan.conflicts) {
        if (pairs.has(`${a.id}|${b.id}`)) continue;
        await this.withRow(tx, b, () =>
          tx.insertConflict({ memory_a_id: a.id, memory_b_id: b.id, slot_key, reason: "Consolidation found contradicting values for one slot" }),
        );
        pairs.add(`${a.id}|${b.id}`);
        conflicts++;
      }
      const retired = new Set([...plan.superseded.map((s) => s.row.id), ...plan.transitions.map((t) => t.row.id)]);
      const entities = await tx.listEntities({});
      let linked = 0;
      const live = rows.filter((r) => !retired.has(r.id));
      for (const entity of entities) {
        const names = [entity.canonical_name, ...entity.aliases];
        for (const row of live) {
          if (row.workspace !== entity.workspace || (entity.project_id && entity.project_id !== row.project_id)) continue;
          if (entity.cited_memory_ids.includes(row.id) || !mentionsEntity(row.content, names)) continue;
          if (await this.withRow(tx, row, () => tx.linkEntity(row.id, entity.id))) linked++;
        }
      }
      const settingsRow = await tx.getSettingsRow();
      const settings = mergeSettings(this.defaults, settingsRow?.settings);
      const since = settingsRow?.worker_state.last_consolidation_at ?? null;
      if (settings.vault_sync_enabled)
        for (const row of live)
          if (
            ["project", "workspace", "global"].includes(row.scope_kind) &&
            (row.tier === "semantic" || row.tier === "procedural") &&
            (!since || row.updated_at > since)
          )
            await tx.insertOutbox({ memory_id: row.id, operation: "upsert", path: vaultPath(row) });
      const ranAt = iso(now);
      await tx.saveSettingsRow({ settings: settingsRow?.settings ?? {}, worker_state: { ...settingsRow?.worker_state, last_consolidation_at: ranAt } });
      if (generation !== (await tx.currentGeneration())) throw new MemoryError("Deletion generation changed", "conflict");
      const duration = Math.round(performance.now() - started);
      await this.activity(
        tx,
        "consolidation",
        `Sleep consolidation merged ${plan.superseded.length} duplicates, decayed ${plan.transitions.length}, linked ${linked} entities`,
        { agent_kind: "human", detail: `conflicts=${conflicts} · duration=${duration}ms` },
      );
      return {
        ok: true,
        compressed_episodes: plan.superseded.length,
        decayed_records: plan.transitions.length,
        entities_linked: linked,
        conflicts_detected: conflicts,
        duration_ms: duration,
        ran_at: ranAt,
        deletion_generation: generation,
      };
    });
  }

  async listVaultOutbox(tenantId: string, limit: number): Promise<VaultOutboxItem[]> {
    return this.system(tenantId, async (tx) => {
      const rows = await tx.listOutbox(Math.min(500, Math.max(1, Math.floor(limit))));
      const ids = rows.flatMap((r) => (r.operation === "upsert" && r.memory_id ? [r.memory_id] : []));
      const memories = new Map((ids.length ? await tx.findMemories({ ids, visibleOnly: true }) : []).map((m) => [m.id, m]));
      return rows.map((r) => {
        const memory = r.memory_id ? memories.get(r.memory_id) : undefined;
        return {
          id: r.id,
          tenant_id: r.tenant_id,
          memory_id: r.memory_id,
          operation: r.operation,
          path: r.path,
          created_at: r.created_at,
          memory: memory && memory.status !== "forgotten" ? toKernelMemory(memory) : null,
        };
      });
    });
  }

  async markVaultOutboxSent(id: string, tenantId?: string): Promise<void> {
    await this.system(tenantId, async (tx) => {
      if (!(await tx.markOutbox(id))) throw notFound("Outbox entry not found");
    });
  }

  // -------------------------------------------------------------------------
  // Settings

  async getSettings(ctx: AccessContext): Promise<SettingsView> {
    return this.run(overviewContext(ctx), async (tx) => ({
      ...mergeSettings(this.defaults, (await tx.getSettingsRow())?.settings),
      telemetry_count: await tx.countTelemetry(),
    }));
  }

  async updateSettings(ctx: AccessContext, patch: Partial<RuntimeSettings>): Promise<SettingsView> {
    const parsed = parseSettingsPatch(patch);
    return this.run(overviewContext(ctx), async (tx) => {
      const row = await tx.getSettingsRow();
      const settings = { ...row?.settings, ...parsed };
      await tx.saveSettingsRow({ settings, worker_state: row?.worker_state ?? {} });
      return { ...mergeSettings(this.defaults, settings), telemetry_count: await tx.countTelemetry() };
    });
  }
}
