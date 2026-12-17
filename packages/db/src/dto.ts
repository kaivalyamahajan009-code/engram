import type { z } from "zod";
import type {
  AgentKind,
  EvidenceType,
  MemoryContextOutput,
  MemoryRecallInputSchema,
  MemoryKind,
  MemoryRecord,
  MemoryStatus,
  MemoryTier,
  ProjectRecord,
  ScopeKind,
  TrustLevel,
} from "@cortex/kernel";

/** Agent label used by the dashboard; rows without an install are human-authored. */
export type ActorKind = AgentKind | "human";

export type ActivityType =
  | "save"
  | "recall"
  | "wrap"
  | "review_approved"
  | "review_rejected"
  | "conflict_resolved"
  | "consolidation"
  | "forget"
  | "token_minted"
  | "token_revoked";

/** `MemoryRecord` as rendered by the dashboard (`packages/dashboard/src/types.ts`). */
export interface MemoryView {
  id: string;
  content: string;
  context: string;
  scope: ScopeKind;
  tier: MemoryTier;
  kind: MemoryKind;
  status: MemoryStatus;
  trust: TrustLevel;
  evidence_type: EvidenceType;
  agent_kind: ActorKind;
  install_id?: string;
  project_id?: string;
  project_name?: string;
  workspace?: string;
  slot_key?: string;
  subject?: string;
  attribute?: string;
  quote?: string;
  importance: number;
  confidence: number;
  pinned: boolean;
  is_user_rule?: boolean;
  version: number;
  fsrs_stability_days: number;
  fsrs_retrievability: number;
  valid_from: string;
  valid_until?: string | null;
  recorded_at: string;
  updated_at: string;
  superseded_by?: string | null;
  trigger_paths?: string[];
  trigger_terms?: string[];
  handoff_to?: string;
}

export interface MemoryVersionView {
  version: number;
  content: string;
  valid_from: string;
  valid_until?: string | null;
  recorded_at: string;
  superseded_by?: string | null;
  reason?: string;
  changed_by: string;
}

export interface MemorySourceView {
  id: string;
  quote: string;
  attestation?: string;
  agent_kind: ActorKind;
  session_ref?: string;
  captured_at: string;
}

export interface MemoryEventView {
  id: string;
  action: string;
  actor: string;
  note?: string;
  created_at: string;
}

export interface EntityView {
  id: string;
  name: string;
  type: string;
  description?: string;
  workspace?: string;
  project_id?: string;
  mention_count?: number;
  cited_memory_ids?: string[];
}

export interface EdgeView {
  id: string;
  source: string;
  target: string;
  relation: string;
  weight?: number;
  memory_id?: string;
}

export type ConflictAction = "keep_a" | "keep_b" | "keep_both" | "merge";

export interface ConflictView {
  id: string;
  state: "open" | "resolved";
  slot_key: string;
  reason: string;
  memory_a_id: string;
  memory_b_id: string;
  resolution_action?: ConflictAction;
  resolution_note?: string;
  resolved_at?: string;
  created_at: string;
}

export interface ConflictDetailView extends ConflictView {
  memory_a: MemoryView;
  memory_b: MemoryView;
}

export interface MemoryDetailView {
  memory: MemoryView;
  versions: MemoryVersionView[];
  sources: MemorySourceView[];
  events: MemoryEventView[];
  entities: EntityView[];
  edges: EdgeView[];
  conflicts: ConflictView[];
}

export interface ReviewItemView {
  id: string;
  state: "open" | "resolved";
  memory_id: string;
  content: string;
  context: string;
  kind: MemoryKind;
  tier: MemoryTier;
  agent_kind: ActorKind;
  trust: TrustLevel;
  evidence_type: EvidenceType;
  from_scope: ScopeKind;
  target_scope: ScopeKind;
  review_reason: string;
  quote?: string;
  project_name?: string;
  workspace?: string;
  importance: number;
  confidence: number;
  created_at: string;
  decision?: "approve" | "reject";
  resolved_at?: string;
  resolution_note?: string;
}

export type CardType = "user_profile" | "project_brief";

export interface CardSection {
  heading: string;
  bullets: Array<{ text: string; cited_ids: string[] }>;
}

export interface MentalModelCardView {
  id: string;
  card_type: CardType;
  title: string;
  subtitle?: string;
  workspace?: string;
  project_id?: string;
  summary: string;
  sections: CardSection[];
  cited_memory_ids: string[];
  confidence: number;
  version: number;
  updated_at: string;
  /** Data-only markdown rendering, served as the `memory://` card resource. */
  markdown: string;
}

export interface ProjectView {
  id: string;
  slug: string;
  name: string;
  workspace: string;
  git_remote?: string;
  isolated: boolean;
  memory_count?: number;
  created_at: string;
}

export interface AgentTokenView {
  id: string;
  label: string;
  agent_kind: AgentKind;
  machine_name: string;
  trust_level: TrustLevel;
  max_write_scope: ScopeKind;
  allowed_workspaces: string[];
  token_prefix: string;
  last_seen_at: string | null;
  write_count: number;
  status: "active" | "revoked" | "quarantined";
  created_at: string;
}

export interface SuppressionView {
  id: string;
  content_hash: string;
  shingle_count: number;
  scope: ScopeKind;
  deletion_generation: number;
  reason: string;
  created_at: string;
}

export interface DeletionLedgerView {
  id: string;
  deletion_generation: number;
  deleted_count: number;
  sources_purged: boolean;
  reason: string;
  actor: string;
  created_at: string;
}

export interface SuppressionsView {
  items: SuppressionView[];
  deletion_generation: number;
  ledger: DeletionLedgerView[];
}

export interface ReplayResult {
  ok: boolean;
  deletion_generation: number;
  checked_records: number;
  re_suppressed_count: number;
  verified_at: string;
  message: string;
}

export interface ConsolidationResult {
  ok: boolean;
  compressed_episodes: number;
  decayed_records: number;
  entities_linked: number;
  conflicts_detected: number;
  duration_ms: number;
  ran_at: string;
  deletion_generation: number;
}

export type RerankerMode = "hybrid" | "cross-encoder" | "bm25-only";

export interface RuntimeSettings {
  daily_cost_cap_usd: number;
  daily_token_cap: number;
  llm_model: string;
  synthesis_model: string;
  embedding_model: string;
  reranker_mode: RerankerMode;
  vault_sync_enabled: boolean;
  public_oauth_enabled: boolean;
}

export interface SettingsView extends RuntimeSettings {
  telemetry_count: number;
}

// ---------------------------------------------------------------------------
// Inputs

export interface MemoryListFilter {
  q?: string;
  scope?: string;
  project_id?: string;
  workspace?: string;
  tier?: string;
  kind?: string;
  status?: string;
  agent?: string;
  as_of?: string;
  limit?: number;
  offset?: number;
}

export interface CreateHumanMemoryInput {
  content: string;
  context: string;
  scope: ScopeKind;
  tier: MemoryTier;
  kind: MemoryKind;
  workspace?: string;
  project_id?: string;
  subject?: string;
  attribute?: string;
  importance: number;
  pinned: boolean;
  is_user_rule: boolean;
  valid_from?: string;
}

export interface MemoryPatch {
  content?: string;
  pinned?: boolean;
  scope?: ScopeKind;
  importance?: number;
  status?: MemoryStatus;
  expected_version?: number;
}

export interface SupersedeInput {
  new_content: string;
  reason: string;
  valid_from?: string;
}

export interface ResolveReviewInput {
  decision: "approve" | "reject";
  edited_content?: string;
  target_scope?: ScopeKind;
  note?: string;
}

export interface ResolveConflictInput {
  action?: ConflictAction;
  winner_memory_id?: string;
  merged_content?: string;
  note?: string;
}

export interface GraphFilter {
  workspace?: string;
  project_id?: string;
  limit?: number;
}

export interface CardFilter {
  workspace?: string;
  project_id?: string;
}

export interface MentalModelInput {
  id?: string;
  card_type: CardType;
  title: string;
  subtitle?: string;
  workspace: string;
  project_id?: string | null;
  summary: string;
  sections: CardSection[];
  cited_memory_ids?: string[];
  confidence?: number;
}

export interface ProspectiveFilter {
  handoff_to?: string;
  include_resolved?: boolean;
  limit?: number;
}

export interface ForgetPreviewInput {
  query?: string;
  ids?: string[];
  scope?: string;
}

export interface ForgetOptions {
  purgeSources?: boolean;
}

export interface CreateTokenInput {
  label: string;
  agent_kind: AgentKind;
  machine_name: string;
  trust_level: TrustLevel;
  max_write_scope: ScopeKind;
  allowed_workspaces?: string[];
}

export interface CreateProjectInput {
  name: string;
  workspace: string;
  git_remote?: string;
  isolated?: boolean;
  slug?: string;
}

export interface ResolveProjectInput {
  workspace?: string;
  /** Canonical slug from `.cortex.json` (or a project id). */
  project?: string;
  git_remote?: string;
  git_root_commit?: string;
  /** Accepted for diagnostics only; folder names are never used as identity. */
  cwd?: string;
  create?: boolean;
}

export type ProjectResolution = "cortex_json" | "git_remote" | "root_commit" | "project_key" | "created";

export interface ResolvedProject {
  project: ProjectRecord & { git_remote: string | null };
  resolved_by: ProjectResolution;
  created: boolean;
}

export interface AuthenticatedInstall {
  id: string;
  tenant_id: string;
  label: string;
  machine_name: string;
  agent_kind: AgentKind;
  trust_level: TrustLevel;
  max_write_scope: ScopeKind;
  allowed_workspaces: string[];
  quarantined_at: string | null;
  created_at: string;
}

/** `null` means unknown or revoked (401); quarantined installs may read but not write (403). */
export type AuthResult = { status: "active" | "quarantined"; install: AuthenticatedInstall };

export interface ContextBriefing extends Omit<MemoryContextOutput, "ctx"> {
  workspace: string;
  session_id: string;
  project_isolated: boolean;
}

/** `memory_recall` arguments before defaults are applied; parsed values are accepted too. */
export type RecallRequest = z.input<typeof MemoryRecallInputSchema>;

export interface RecallOptions {
  /** Query embedding computed by the server; enables the dense channel. */
  queryEmbedding?: number[] | null;
}

export interface UsageToday {
  cost_usd: number;
  reserved_usd: number;
  tokens: number;
  reserved_tokens: number;
  cap_usd: number;
  token_cap: number;
  circuit_open: boolean;
}

export interface OperationRequest {
  model: string;
  estimated_usd: number;
  estimated_tokens: number;
}

export interface OperationSettlement {
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
  status?: "settled" | "failed";
}

export interface Job {
  id: string;
  tenant_id: string;
  kind: string;
  payload: Record<string, unknown>;
  state: "queued" | "running" | "succeeded" | "failed";
  attempts: number;
  available_at: string;
  locked_at: string | null;
  locked_by: string | null;
  last_error: string | null;
  deletion_generation_at_enqueue: number;
  created_at: string;
}

export interface EnqueueOptions {
  availableAt?: string;
}

export interface EmbeddingCandidate {
  id: string;
  content_hash: string;
  tenant_id: string;
  workspace: string;
  project_id: string | null;
  content: string;
  context: string;
  /** Pass back to `saveMemoryEmbedding` so a concurrent forget fences the write. */
  deletion_generation: number;
}

export interface VaultOutboxItem {
  id: string;
  tenant_id: string;
  memory_id: string | null;
  operation: "upsert" | "delete";
  path: string;
  created_at: string;
  memory: MemoryRecord | null;
}

export interface EntityLinkInput {
  memory_id: string;
  /** Worker completion is atomic with the links, including valid empty results. */
  extraction?: { content_hash: string; deletion_generation: number };
  entities: Array<{ name: string; type: string; description?: string; aliases?: string[] }>;
  edges?: Array<{ subject: string; predicate: string; object: string; weight?: number; confidence?: number }>;
}
