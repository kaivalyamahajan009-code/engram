import type {
  AccessContext,
  ActivityEvent,
  AgentKind,
  ConflictRecord,
  DeletionLedgerEntry,
  EdgeRecord,
  EntityRecord,
  EvidenceType,
  MemoryEventRecord,
  MemoryKind,
  MemoryRecord,
  MemorySourceRecord,
  MemoryStatus,
  MemoryTier,
  ProjectRecord,
  ProspectiveItem,
  ReviewQueueItem,
  ScopeKind,
  SuppressionRecord,
  SuppressionScope,
  TrustLevel,
} from "@cortex/kernel";
import type {
  ActivityType,
  AuthenticatedInstall,
  CardSection,
  CardType,
  Job,
  ProjectResolution,
  RuntimeSettings,
} from "./dto";

export type StoredMemory = MemoryRecord & { is_user_rule: boolean; has_embedding: boolean };

export interface NewMemory {
  id: string;
  tenant_id: string;
  workspace: string;
  project_id: string | null;
  session_id: string | null;
  agent_install_id: string | null;
  agent_kind: AgentKind | null;
  scope_kind: ScopeKind;
  tier: MemoryTier;
  kind: MemoryKind;
  status: MemoryStatus;
  trust_level: TrustLevel;
  evidence_type: EvidenceType;
  content: string;
  context: string;
  content_hash: string;
  slot_key: string | null;
  subject: string | null;
  attribute: string | null;
  qualifiers: MemoryRecord["qualifiers"];
  importance: number;
  confidence: number;
  pinned: boolean;
  strength: number;
  stability_days: number;
  valid_from: string;
  target_scope: ScopeKind | null;
  review_reason: string | null;
  expires_at: string | null;
  applies_to_agents: AgentKind[];
  supersedes_id: string | null;
  deletion_generation: number;
  is_user_rule: boolean;
}

export interface MemoryUpdate {
  status?: MemoryStatus;
  scope_kind?: ScopeKind;
  content?: string;
  context?: string;
  content_hash?: string;
  pinned?: boolean;
  importance?: number;
  trust_level?: TrustLevel;
  valid_until?: string | null;
  invalidated_at?: string | null;
  superseded_by?: string | null;
  target_scope?: ScopeKind | null;
  review_reason?: string | null;
  visibility?: MemoryRecord["visibility"];
  is_user_rule?: boolean;
  embedding?: number[];
}

export type MemoryOrder = "updated_desc" | "created_asc" | "pinned_updated" | "priority" | "valid_from_desc";

/** Structured filter evaluated under the transaction's visibility rules. */
export interface MemoryQuery {
  ids?: string[];
  statuses?: MemoryStatus[];
  scopes?: ScopeKind[];
  kinds?: MemoryKind[];
  tiers?: MemoryTier[];
  workspace?: string;
  projectId?: string | null;
  slotKey?: string;
  contentHash?: string;
  installId?: string;
  agent?: string;
  search?: string;
  visibleOnly?: boolean;
  updatedSince?: string;
  createdBefore?: string;
  validAt?: string;
  validFrom?: { from?: string; to?: string };
  needsEmbedding?: boolean;
  needsExtraction?: boolean;
  orderBy?: MemoryOrder;
  limit?: number;
  offset?: number;
}

export interface InstallRow extends AuthenticatedInstall {
  token_prefix: string;
  last_seen_at: string | null;
  revoked_at: string | null;
}

export interface NewInstall {
  id: string;
  label: string;
  machine_name: string;
  agent_kind: AgentKind;
  token_hash: string;
  token_prefix: string;
  trust_level: TrustLevel;
  max_write_scope: ScopeKind;
  allowed_workspaces: string[];
}

export type ProjectRow = ProjectRecord & { git_remote: string | null };

export interface NewProject {
  id: string;
  workspace: string;
  slug: string;
  name: string;
  project_key: string;
  isolated: boolean;
  git_remote: string | null;
  aliases: string[];
}

export interface ProjectCreatePlan {
  slug: string;
  name: string;
  project_key: string;
  git_remote: string | null;
  aliases: string[];
  isolated: boolean;
}

export interface SessionRow {
  id: string;
  tenant_id: string;
  workspace: string;
  project_id: string;
  principal_id: string;
  agent_install_id: string | null;
  client_session_ref: string | null;
  created_at: string;
}

export interface VersionRow {
  memory_id: string;
  version: number;
  payload: Record<string, unknown>;
  valid_from: string;
  valid_until: string | null;
  recorded_at: string;
  invalidated_at: string | null;
}

export type FeedbackSignal = "used_id" | "corroborated" | "human_confirmed" | "wrong_id";

export interface FeedbackValues {
  strength: number;
  stability_days: number;
  confidence: number;
}

export type SourceRow = MemorySourceRecord;
export interface NewSource {
  memory_id: string;
  scope_kind: ScopeKind;
  quote: string | null;
  quote_attested: boolean;
  file_path: string | null;
  commit_sha: string | null;
  message_id: string | null;
}
export type EventRow = MemoryEventRecord;

export type ProspectiveRow = ProspectiveItem;
export interface NewProspective {
  memory_id: string;
  handoff_to: string | null;
  trigger_paths: string[];
  trigger_terms: string[];
  due_at: string | null;
}

export interface ReviewRow extends ReviewQueueItem {
  decision: "approve" | "reject" | null;
  resolution_note: string | null;
}
export interface NewReview {
  memory_id: string;
  reason: string;
  target_scope: ScopeKind;
  proposed_content: string | null;
}
export interface ReviewUpdate {
  state: "resolved";
  decision: "approve" | "reject";
  resolved_by: string;
  resolved_at: string;
  resolution_note: string | null;
  target_scope?: ScopeKind;
  proposed_content?: string | null;
}

export type ConflictRow = ConflictRecord;
export interface NewConflict {
  memory_a_id: string;
  memory_b_id: string;
  slot_key: string;
  reason: string;
}
export interface ConflictUpdate {
  state: "resolved";
  resolution: string;
  resolved_by: string;
  resolved_at: string;
}

export interface NewTelemetry {
  task_type: string;
  input_payload: Record<string, unknown>;
  proposed_output: unknown;
  human_action: string;
  final_output: unknown;
}

export interface EntityRow extends EntityRecord {
  description: string;
  mention_count: number;
  cited_memory_ids: string[];
}
export interface NewEntity {
  workspace: string;
  project_id: string | null;
  canonical_name: string;
  type: string;
  aliases: string[];
  description: string;
}
export type EdgeRow = EdgeRecord;
export interface NewEdge {
  subject_id: string;
  predicate: string;
  object_id: string;
  weight: number;
  confidence: number;
  evidence_memory_id: string;
}

export interface CardBody {
  subtitle?: string;
  summary?: string;
  sections?: CardSection[];
  confidence?: number;
  stale?: boolean;
}
export interface CardRow {
  id: string;
  tenant_id: string;
  workspace: string;
  project_id: string | null;
  kind: CardType;
  title: string;
  markdown: string;
  cited_memory_ids: string[];
  refreshed_at: string;
  version: number;
  card: CardBody;
}
export type NewCard = Omit<CardRow, "tenant_id" | "refreshed_at" | "version">;

export type SuppressionRow = SuppressionRecord;
export interface LedgerRow extends DeletionLedgerEntry {
  receipt_id: string | null;
  actor: string | null;
}

export interface NewActivity {
  type: ActivityType;
  agent_kind: string;
  summary: string;
  detail?: string | null;
  scope?: ScopeKind | null;
  memory_id?: string | null;
}

export interface WorkerState {
  last_consolidation_at?: string | null;
}
export interface SettingsRow {
  settings: Partial<RuntimeSettings>;
  worker_state: WorkerState;
}

export interface OverviewCounts {
  open_reviews: number;
  open_conflicts: number;
  entities: number;
  cards: number;
  active_tokens: number;
  queued_jobs: number;
  running_jobs: number;
}

export interface UsageRow {
  cost_usd: number;
  reserved_usd: number;
  tokens: number;
  reserved_tokens: number;
}
export interface NewOperation {
  model: string;
  reserved_cost_usd: number;
  reserved_tokens: number;
}
export interface OperationUpdate {
  status: "settled" | "failed";
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
  settled_at: string;
}

export interface NewJob {
  kind: string;
  payload: Record<string, unknown>;
  available_at: string;
  deletion_generation_at_enqueue: number;
}
export interface JobUpdate {
  state: Job["state"];
  last_error: string | null;
  finished_at: string | null;
  available_at?: string;
}

export interface OutboxRow {
  id: string;
  tenant_id: string;
  memory_id: string | null;
  operation: "upsert" | "delete";
  path: string;
  processed_at: string | null;
  created_at: string;
}

export interface ConceptRow {
  id: string;
  workspace: string;
  project_id: string;
  concept: string;
  due_at: string | null;
  created_at: string;
}
export interface AttemptRow {
  id: string;
  concept_id: string;
  memory_id: string;
  correct: boolean;
  created_at: string;
}
export interface ClaimRow {
  id: string;
  memory_id: string;
  claim: string;
  evidence_ids: string[];
  created_at: string;
}

/** Row-level primitives evaluated inside one transaction under `ctx`'s policies. */
export interface BackendTx {
  readonly ctx: AccessContext;
  /** Rebinds the policy context for the rest of the transaction. */
  rescope(ctx: AccessContext): Promise<void>;
  /** Runs `fn` in a savepoint; a failure rolls back its effects and yields `undefined`. */
  attempt<T>(fn: () => Promise<T>): Promise<T | undefined>;

  listInstalls(): Promise<InstallRow[]>;
  getInstall(id: string): Promise<InstallRow | undefined>;
  insertInstall(row: NewInstall): Promise<void>;
  updateInstall(id: string, patch: { revoked_at?: string; quarantined_at?: string }): Promise<boolean>;
  /** Hides every live memory written by the install (admin only); returns the count. */
  quarantineInstallMemories(installId: string): Promise<number>;
  installWriteCounts(): Promise<Record<string, number>>;

  ensureWorkspace(slug: string): Promise<void>;
  listProjects(): Promise<ProjectRow[]>;
  getProject(id: string): Promise<ProjectRow | undefined>;
  insertProject(row: NewProject): Promise<void>;
  resolveProject(
    ref: string | null,
    keys: string[],
    create: ProjectCreatePlan | null,
  ): Promise<(ProjectRow & { resolved_by: ProjectResolution }) | undefined>;
  projectMemoryCounts(): Promise<Record<string, number>>;
  openSession(clientRef: string | null): Promise<SessionRow>;

  /** Claims an idempotency key; returns the stored response when this request already ran. */
  claimOperation(opId: string, requestHash: string): Promise<{ response: unknown } | null>;
  finishOperation(opId: string, response: unknown): Promise<void>;

  findMemories(query: MemoryQuery): Promise<StoredMemory[]>;
  countMemories(query: MemoryQuery): Promise<number>;
  memoryStats(): Promise<Array<{ status: MemoryStatus; scope_kind: ScopeKind; tier: MemoryTier; agent: string; count: number }>>;
  insertMemory(row: NewMemory): Promise<StoredMemory>;
  /** False when the row is not visible or not writable; throws `conflict` on a stale version. */
  updateMemory(id: string, patch: MemoryUpdate, expectedVersion?: number): Promise<boolean>;
  history(ids: string[]): Promise<VersionRow[]>;
  /** Shared deletion-ledger lock for the rest of the transaction, then the current generation. */
  lockGeneration(): Promise<number>;
  currentGeneration(): Promise<number>;
  /** Whether new content would re-create forgotten content at `target` (kernel matchesSuppression semantics). */
  isSuppressed(content: string, target: SuppressionScope): Promise<boolean>;
  applyFeedback(id: string, signal: FeedbackSignal, values: FeedbackValues, reason: string | null): Promise<string | null>;
  flagForReview(id: string, reason: string): Promise<string>;
  forgetMemory(id: string, reason: string, shingles: string[], purgeSources: boolean, receiptId: string): Promise<number>;

  denseChannel(embedding: number[], query: MemoryQuery, k: number): Promise<Array<{ id: string; similarity: number }>>;
  lexicalChannels(
    text: string,
    terms: string[],
    query: MemoryQuery,
    k: number,
  ): Promise<{ fts: Array<{ id: string; rank: number }>; trigram: Array<{ id: string; similarity: number }> }>;
  graphChannel(normalizedQuery: string, query: MemoryQuery, k: number, hubCap: number): Promise<Array<{ id: string; hops: number }>>;
  prospectiveChannel(terms: string[], paths: string[], query: MemoryQuery, k: number): Promise<string[]>;
  logRecall(entry: { query_hash: string; returned_ids: string[]; latency_ms: number; abstained: boolean }): Promise<string>;

  insertSource(row: NewSource): Promise<void>;
  listSources(memoryIds: string[]): Promise<SourceRow[]>;
  insertEvent(memoryId: string, type: string, payload: Record<string, unknown>): Promise<void>;
  listEvents(memoryId: string): Promise<EventRow[]>;

  insertProspective(row: NewProspective): Promise<void>;
  listProspective(filter: {
    memoryIds?: string[];
    unresolvedOnly?: boolean;
    handoffTo?: string;
    limit?: number;
  }): Promise<ProspectiveRow[]>;

  insertReview(row: NewReview): Promise<ReviewRow>;
  listReviews(filter: { state?: "open" | "resolved"; memoryIds?: string[]; ids?: string[] }): Promise<ReviewRow[]>;
  updateReview(id: string, patch: ReviewUpdate): Promise<boolean>;
  insertConflict(row: NewConflict): Promise<ConflictRow>;
  listConflicts(filter: { state?: "open" | "resolved"; memoryId?: string; ids?: string[] }): Promise<ConflictRow[]>;
  updateConflict(id: string, patch: ConflictUpdate): Promise<boolean>;
  insertTelemetry(row: NewTelemetry): Promise<void>;
  countTelemetry(): Promise<number>;

  listEntities(filter: { workspace?: string; projectId?: string; memoryId?: string; limit?: number }): Promise<EntityRow[]>;
  listEdges(filter: { entityIds?: string[]; memoryId?: string }): Promise<EdgeRow[]>;
  upsertEntity(row: NewEntity): Promise<string>;
  linkEntity(memoryId: string, entityId: string): Promise<boolean>;
  insertEdge(row: NewEdge): Promise<boolean>;
  listCards(filter: { workspace?: string; projectId?: string | null; ids?: string[] }): Promise<CardRow[]>;
  saveCard(row: NewCard): Promise<void>;

  listSuppressions(): Promise<SuppressionRow[]>;
  listLedger(): Promise<LedgerRow[]>;

  insertActivity(row: NewActivity): Promise<void>;
  listActivity(limit: number): Promise<ActivityEvent[]>;
  getSettingsRow(): Promise<SettingsRow | undefined>;
  saveSettingsRow(row: SettingsRow): Promise<void>;
  overviewCounts(): Promise<OverviewCounts>;

  /** Serializes budget reservations for the tenant until the transaction ends. */
  lockBudget(): Promise<void>;
  usageSince(since: string, staleReservationsBefore: string): Promise<UsageRow>;
  insertOperation(row: NewOperation): Promise<string>;
  settleOperation(id: string, patch: OperationUpdate): Promise<boolean>;
  insertJob(row: NewJob): Promise<string>;
  claimJob(workerId: string, now: string, staleBefore: string): Promise<Job | undefined>;
  getJob(id: string): Promise<Job | undefined>;
  updateJob(id: string, patch: JobUpdate): Promise<boolean>;
  insertOutbox(row: { memory_id: string | null; operation: "upsert" | "delete"; path: string }): Promise<void>;
  listOutbox(limit: number): Promise<OutboxRow[]>;
  markOutbox(id: string): Promise<boolean>;

  ensureConcept(concept: string): Promise<ConceptRow>;
  insertAttempt(row: { concept_id: string; memory_id: string; response: string; correct: boolean }): Promise<string>;
  listConcepts(limit: number): Promise<Array<ConceptRow & { attempts: AttemptRow[] }>>;
  insertClaim(memoryId: string, claim: string): Promise<string>;
  insertClaimEvidence(claimId: string, memoryId: string): Promise<void>;
  listClaims(limit: number): Promise<ClaimRow[]>;
}

export interface Backend {
  readonly kind: "postgres" | "memory";
  run<T>(ctx: AccessContext, fn: (tx: BackendTx) => Promise<T>): Promise<T>;
  authenticate(tokenHash: string): Promise<AuthenticatedInstall | null>;
  close(): Promise<void>;
}
