export type ScopeKind =
  | "session"
  | "project"
  | "workspace"
  | "global"
  | "agent_private"

export type MemoryTier =
  | "working"
  | "episodic"
  | "semantic"
  | "procedural"
  | "prospective"

export type MemoryKind =
  | "fact"
  | "preference"
  | "decision"
  | "procedure"
  | "gotcha"
  | "event"
  | "task-state"
  | "tool-outcome"
  | "personal-fact"
  | "project-context"
  | "goal"
  | "open-loop"
  | "condensed"
  | "prior-knowledge"
  | "quiz-attempt"
  | "demonstrated-skill"
  | "misconception"
  | "hint-required"
  | "teaching-intervention"
  | "retention-check"
  | "learning-preference"
  | "next-review"
  | "idea"
  | "hypothesis"
  | "claim"
  | "source"
  | "quotation"
  | "evidence"
  | "counter-evidence"
  | "experiment"
  | "open-question"
  | "conclusion"
  | "superseded-conclusion"

export type MemoryStatus =
  | "active"
  | "pending_review"
  | "superseded"
  | "invalidated"
  | "conflicted"
  | "dormant"
  | "archived"
  | "rejected"
  | "forgotten"

export type TrustLevel =
  | "human"
  | "user_stated_verified"
  | "user_stated"
  | "observed"
  | "tool"
  | "inferred"
  | "external"

export type EvidenceType =
  | "explicit"
  | "observed"
  | "inferred"
  | "source"
  | "quiz"
  | "tool"
  | "agent_report"

export type AgentKind =
  | "claude-code"
  | "codex"
  | "cursor"
  | "opencode"
  | "gemini-cli"
  | "antigravity"
  | "human"

export type EntityType =
  | "person"
  | "project"
  | "tool"
  | "service"
  | "decision"
  | "concept"

export type EdgeRelation =
  | "uses"
  | "depends_on"
  | "decided"
  | "blocks"
  | "prefers"
  | "authored"

export type ViewId =
  | "overview"
  | "review"
  | "explorer"
  | "graph"
  | "agents"
  | "forget"

export type AppMode = "live" | "preview"

export interface AuthMeResponse {
  authenticated: boolean
  principal_id: string
  storage_mode: string
  version: string
}

export interface ActivityEvent {
  id: string
  type:
    | "save"
    | "recall"
    | "wrap"
    | "review_approved"
    | "review_rejected"
    | "conflict_resolved"
    | "consolidation"
    | "forget"
    | "token_minted"
    | "token_revoked"
  agent_kind: AgentKind
  summary: string
  detail?: string
  scope?: ScopeKind
  memory_id?: string
  created_at: string
}

export interface OverviewResponse {
  counts: {
    total: number
    active: number
    pending_review: number
    conflicts: number
    dormant: number
    forgotten: number
    entities: number
    mental_models: number
    active_tokens: number
  }
  by_scope: Record<string, number>
  by_tier: Record<string, number>
  by_agent: Record<string, number>
  budget: {
    today_usd: number
    cap_usd: number
    today_tokens: number
    token_cap: number
    circuit_open: boolean
  }
  worker: {
    last_consolidation_at: string | null
    running: boolean
    queue_depth: number
  }
  recent_activity: ActivityEvent[]
}

export interface ConsolidationResult {
  ok: boolean
  compressed_episodes: number
  decayed_records: number
  entities_linked: number
  conflicts_detected: number
  duration_ms: number
  ran_at: string
}

export interface MemoryRecord {
  id: string
  content: string
  context: string
  scope: ScopeKind
  tier: MemoryTier
  kind: MemoryKind
  status: MemoryStatus
  trust: TrustLevel
  evidence_type: EvidenceType
  agent_kind: AgentKind
  install_id?: string
  project_id?: string
  project_name?: string
  workspace?: string
  slot_key?: string
  subject?: string
  attribute?: string
  quote?: string
  importance: number
  confidence: number
  pinned: boolean
  is_user_rule?: boolean
  version: number
  fsrs_stability_days: number
  fsrs_retrievability: number
  valid_from: string
  valid_until?: string | null
  recorded_at: string
  updated_at: string
  superseded_by?: string | null
  trigger_paths?: string[]
  trigger_terms?: string[]
  handoff_to?: AgentKind | string
}

export interface MemoryVersion {
  version: number
  content: string
  valid_from: string
  valid_until?: string | null
  recorded_at: string
  superseded_by?: string | null
  reason?: string
  changed_by: string
}

export interface MemorySource {
  id: string
  quote: string
  attestation?: string
  agent_kind: AgentKind
  session_ref?: string
  captured_at: string
}

export interface MemoryEvent {
  id: string
  action: string
  actor: string
  note?: string
  created_at: string
}

export interface EntityRecord {
  id: string
  name: string
  type: EntityType
  description?: string
  workspace?: string
  project_id?: string
  mention_count?: number
  cited_memory_ids?: string[]
}

export interface EdgeRecord {
  id: string
  source: string
  target: string
  relation: EdgeRelation | string
  weight?: number
  memory_id?: string
}

export interface ConflictRecord {
  id: string
  state: "open" | "resolved"
  slot_key: string
  reason: string
  memory_a_id: string
  memory_b_id: string
  resolution_action?: "keep_a" | "keep_b" | "keep_both" | "merge"
  resolution_note?: string
  resolved_at?: string
  created_at: string
}

export interface ConflictDetail extends ConflictRecord {
  memory_a: MemoryRecord
  memory_b: MemoryRecord
}

export interface MemoryDetailResponse {
  memory: MemoryRecord
  versions: MemoryVersion[]
  sources: MemorySource[]
  events: MemoryEvent[]
  entities: EntityRecord[]
  edges: EdgeRecord[]
  conflicts: ConflictRecord[]
}

export interface ReviewQueueItem {
  id: string
  state: "open" | "resolved"
  memory_id: string
  content: string
  context: string
  kind: MemoryKind
  tier: MemoryTier
  agent_kind: AgentKind
  trust: TrustLevel
  evidence_type: EvidenceType
  from_scope: ScopeKind
  target_scope: ScopeKind
  review_reason: string
  quote?: string
  project_name?: string
  workspace?: string
  importance: number
  confidence: number
  created_at: string
  decision?: "approve" | "reject"
  resolved_at?: string
  resolution_note?: string
}

export interface GraphNode {
  id: string
  name: string
  type: EntityType
  description: string
  workspace?: string
  project_id?: string
  mention_count: number
  cited_memory_ids: string[]
}

export interface GraphEdge {
  id: string
  source: string
  target: string
  relation: EdgeRelation | string
  weight: number
  memory_id?: string
}

export interface MentalModelCard {
  id: string
  card_type: "user_profile" | "project_brief"
  title: string
  subtitle?: string
  workspace?: string
  project_id?: string
  summary: string
  sections: Array<{
    heading: string
    bullets: Array<{
      text: string
      cited_ids: string[]
    }>
  }>
  cited_memory_ids: string[]
  confidence: number
  version: number
  updated_at: string
}

export interface ProjectRecord {
  id: string
  slug: string
  name: string
  workspace: string
  git_remote?: string
  isolated: boolean
  memory_count?: number
  created_at: string
}

export interface AgentTokenSummary {
  id: string
  label: string
  agent_kind: AgentKind
  machine_name: string
  trust_level: TrustLevel
  max_write_scope: ScopeKind
  allowed_workspaces: string[]
  token_prefix: string
  last_seen_at: string | null
  write_count: number
  status: "active" | "revoked" | "quarantined"
  created_at: string
}

export interface MintTokenPayload {
  label: string
  agent_kind: AgentKind
  machine_name: string
  trust_level: TrustLevel
  max_write_scope: ScopeKind
  allowed_workspaces: string[]
}

export interface MintTokenResponse {
  token: string
  record: AgentTokenSummary
}

export interface SetupSnippet {
  key: Exclude<AgentKind, "human">
  name: string
  title: string
  notes: string[]
  mcpConfigPath: string
  mcpConfig: string
  hooksConfigPath?: string
  hooksConfig?: string
}

export interface SuppressionRecord {
  id: string
  content_hash: string
  shingle_count: number
  scope: ScopeKind
  deletion_generation: number
  reason: string
  created_at: string
}

export interface DeletionLedgerEntry {
  id: string
  deletion_generation: number
  deleted_count: number
  sources_purged: boolean
  reason: string
  actor: string
  created_at: string
}

export interface DeletionReceipt {
  receipt_id: string
  deletion_generation: number
  deleted_ids: string[]
  deleted_count: number
  suppressions_created: number
  sources_purged: boolean
  reason: string
  executed_at: string
}

export interface SuppressionsResponse {
  items: SuppressionRecord[]
  deletion_generation: number
  ledger: DeletionLedgerEntry[]
}

export interface ReplayVerificationResult {
  ok: boolean
  deletion_generation: number
  checked_records: number
  re_suppressed_count: number
  verified_at: string
  message: string
}

export interface SettingsResponse {
  daily_cost_cap_usd: number
  daily_token_cap: number
  llm_model: string
  synthesis_model: string
  embedding_model: string
  reranker_mode: "hybrid" | "cross-encoder" | "bm25-only"
  vault_sync_enabled: boolean
  public_oauth_enabled: boolean
  telemetry_count: number
}

export interface MemoryQueryParams {
  q?: string
  scope?: string
  project_id?: string
  workspace?: string
  tier?: string
  kind?: string
  status?: string
  agent?: string
  as_of?: string
  limit?: number
  offset?: number
}

export interface CreateHumanMemoryPayload {
  content: string
  context: string
  scope: ScopeKind
  tier: MemoryTier
  kind: MemoryKind
  workspace?: string
  project_id?: string
  subject?: string
  attribute?: string
  importance: number
  pinned: boolean
  is_user_rule: boolean
}

/** `PATCH /api/v1/memories/:id` */
export type MemoryPatch = Partial<
  Pick<MemoryRecord, "content" | "pinned" | "scope" | "importance" | "status">
> & { expected_version?: number }

/** `POST /api/v1/memories/:id/supersede` */
export interface SupersedePayload {
  new_content: string
  reason: string
  valid_from?: string
}

/** `POST /api/v1/reviews/:id/resolve` */
export interface ResolveReviewPayload {
  decision: "approve" | "reject"
  edited_content?: string
  target_scope?: ScopeKind
  note?: string
}

export type ConflictAction = "keep_a" | "keep_b" | "keep_both" | "merge"

/** `POST /api/v1/conflicts/:id/resolve` */
export interface ResolveConflictPayload {
  winner_memory_id?: string
  action: ConflictAction
  merged_content?: string
  note?: string
}

/** `POST /api/v1/projects` */
export interface CreateProjectPayload {
  name: string
  workspace: string
  git_remote?: string
  isolated?: boolean
}

/** `POST /api/v1/tokens/:id/revoke` */
export interface RevokeTokenResponse {
  ok?: boolean
  quarantined_count?: number
}

/** `GET /api/v1/setup/snippets` */
export interface SetupSnippetsResponse {
  items: SetupSnippet[]
  mcp_url?: string
}

/** `POST /api/v1/forget/preview` */
export interface ForgetPreviewPayload {
  query?: string
  ids?: string[]
  scope?: string
}

/** `POST /api/v1/forget/execute` */
export interface ForgetExecutePayload {
  ids: string[]
  reason: string
  purge_sources?: boolean
  confirm: true
}
