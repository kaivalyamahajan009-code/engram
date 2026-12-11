import { z } from "zod";

export const ScopeKindSchema = z.enum(["session", "project", "workspace", "global", "agent_private"]);
export type ScopeKind = z.infer<typeof ScopeKindSchema>;

export const MemoryTierSchema = z.enum(["working", "episodic", "semantic", "procedural", "prospective"]);
export type MemoryTier = z.infer<typeof MemoryTierSchema>;

export const MemoryKindSchema = z.enum([
  "fact",
  "preference",
  "decision",
  "procedure",
  "gotcha",
  "event",
  "task-state",
  "tool-outcome",
  "personal-fact",
  "project-context",
  "goal",
  "open-loop",
  "condensed",
  "prior-knowledge",
  "quiz-attempt",
  "demonstrated-skill",
  "misconception",
  "hint-required",
  "teaching-intervention",
  "retention-check",
  "learning-preference",
  "next-review",
  "idea",
  "hypothesis",
  "claim",
  "source",
  "quotation",
  "evidence",
  "counter-evidence",
  "experiment",
  "open-question",
  "conclusion",
  "superseded-conclusion",
]);
export type MemoryKind = z.infer<typeof MemoryKindSchema>;

export const MemoryStatusSchema = z.enum([
  "active",
  "pending_review",
  "superseded",
  "invalidated",
  "conflicted",
  "dormant",
  "archived",
  "rejected",
  "forgotten",
]);
export type MemoryStatus = z.infer<typeof MemoryStatusSchema>;

export const TrustLevelSchema = z.enum([
  "human",
  "user_stated_verified",
  "user_stated",
  "observed",
  "tool",
  "inferred",
  "external",
]);
export type TrustLevel = z.infer<typeof TrustLevelSchema>;

export const EvidenceTypeSchema = z.enum([
  "explicit",
  "observed",
  "inferred",
  "source",
  "quiz",
  "tool",
  "agent_report",
]);
export type EvidenceType = z.infer<typeof EvidenceTypeSchema>;

export const AgentKindSchema = z.enum([
  "claude-code",
  "codex",
  "cursor",
  "opencode",
  "gemini-cli",
  "antigravity",
  "custom",
]);
export type AgentKind = z.infer<typeof AgentKindSchema>;

const id = z.string().min(1);
const text = z.string();
const strings = z.array(text);
const timestamp = z.iso.datetime({ offset: true });
const nullableId = id.nullable();
const nullableTime = timestamp.nullable();
const count = z.number().int().nonnegative();
const unit = z.number().min(0).max(1);
const metadata = z.record(text, z.json());
const row = { id, tenant_id: id };
const location = { workspace: id, project_id: nullableId };
const scope = {
  ...location,
  session_id: nullableId,
  agent_kind: AgentKindSchema.nullable(),
  scope_kind: ScopeKindSchema,
};
const context = { ctx: id.optional(), project: id.optional(), workspace: id.optional() };

export const AccessContextSchema = z.strictObject({
  tenantId: id,
  principalId: id,
  userId: nullableId,
  agentInstallId: nullableId,
  agentKind: AgentKindSchema,
  trustLevel: TrustLevelSchema,
  maxWriteScope: ScopeKindSchema,
  allowedWorkspaces: strings,
  workspace: id,
  projectId: nullableId,
  projectIsolated: z.boolean(),
  sessionId: nullableId,
  isHumanAdmin: z.boolean(),
});
export const MemoryRecordSchema = z.object({
  ...row,
  ...scope,
  agent_install_id: nullableId,
  tier: MemoryTierSchema,
  kind: MemoryKindSchema,
  status: MemoryStatusSchema,
  trust_level: TrustLevelSchema,
  evidence_type: EvidenceTypeSchema,
  content: text,
  context: text,
  content_hash: id,
  slot_key: nullableId,
  subject: nullableId,
  attribute: nullableId,
  qualifiers: metadata,
  importance: z.number().int().min(1).max(10),
  confidence: unit,
  pinned: z.boolean(),
  strength: unit,
  stability_days: z.number().positive(),
  retrieval_count: count,
  reinforcement_count: count,
  last_reinforced_at: nullableTime,
  valid_from: timestamp,
  valid_until: nullableTime,
  recorded_at: timestamp,
  invalidated_at: nullableTime,
  version: count.positive(),
  supersedes_id: nullableId,
  superseded_by: nullableId,
  target_scope: ScopeKindSchema.nullable(),
  review_reason: text.nullable(),
  expires_at: nullableTime,
  applies_to_agents: z.array(AgentKindSchema),
  deletion_generation: count,
  created_at: timestamp,
  updated_at: timestamp,
  visibility: z.enum(["visible", "hidden", "quarantined"]),
});
export const MemoryVersionRecordSchema = z.object({
  ...row,
  memory_id: id,
  version: count.positive(),
  snapshot: metadata,
  valid_from: timestamp,
  valid_until: nullableTime,
  recorded_at: timestamp,
  invalidated_at: nullableTime,
});
export const MemorySourceRecordSchema = z.object({
  ...row,
  ...scope,
  memory_id: id,
  quote: text.nullable(),
  quote_attested: z.boolean(),
  file_path: nullableId,
  commit_sha: nullableId,
  message_id: nullableId,
  created_at: timestamp,
});
export const MemoryEventRecordSchema = z.object({
  ...row,
  memory_id: id,
  event_type: id,
  principal_id: id,
  payload: metadata,
  created_at: timestamp,
});
export const EntityRecordSchema = z.object({
  ...row,
  ...location,
  canonical_name: id,
  type: id,
  aliases: strings,
  created_at: timestamp,
});
export const EdgeRecordSchema = z.object({
  ...row,
  subject_id: id,
  predicate: id,
  object_id: id,
  weight: z.number(),
  confidence: unit,
  valid_from: timestamp,
  valid_until: nullableTime,
  evidence_memory_id: id,
});
export const MentalModelCardSchema = z.object({
  ...row,
  ...location,
  kind: id,
  title: id,
  markdown: text,
  cited_memory_ids: strings,
  refreshed_at: timestamp,
});
export const ProspectiveItemSchema = z.object({
  ...row,
  memory_id: id,
  handoff_to: nullableId,
  trigger_paths: strings,
  trigger_terms: strings,
  due_at: nullableTime,
  resolved_at: nullableTime,
});
export const ReviewQueueItemSchema = z.object({
  ...row,
  memory_id: id,
  reason: id,
  state: z.enum(["open", "resolved"]),
  target_scope: ScopeKindSchema,
  proposed_content: text.nullable(),
  resolved_by: nullableId,
  resolved_at: nullableTime,
  created_at: timestamp,
});
export const ConflictRecordSchema = z.object({
  ...row,
  memory_a_id: id,
  memory_b_id: id,
  slot_key: id,
  reason: id,
  state: z.enum(["open", "resolved"]),
  resolution: text.nullable(),
  resolved_by: nullableId,
  resolved_at: nullableTime,
  created_at: timestamp,
});
export const SuppressionScopeSchema = z.object({ ...scope, tenant_id: id });
export const SuppressionRecordSchema = z.object({
  ...row,
  kind: z.enum(["content", "memory"]),
  value: id,
  shingles: strings,
  scope: SuppressionScopeSchema.nullable(),
  reason: text,
  deletion_generation: count,
  created_at: timestamp,
});
export const DeletionLedgerEntrySchema = z.object({
  tenant_id: id,
  generation: count,
  target_memory_id: id,
  content_hash: id,
  shingles: strings,
  scope: SuppressionScopeSchema.nullable(),
  reason: text,
  purged_at: nullableTime,
  created_at: timestamp,
});
export const AgentTokenSummarySchema = z.object({
  ...row,
  label: id,
  agent_kind: AgentKindSchema,
  machine_name: text,
  trust_level: TrustLevelSchema,
  max_write_scope: ScopeKindSchema,
  allowed_workspaces: strings,
  revoked_at: nullableTime,
  quarantined_at: nullableTime,
  created_at: timestamp,
});
export const ProjectRecordSchema = z.object({
  ...row,
  workspace: id,
  slug: id,
  name: id,
  project_key: id,
  isolated: z.boolean(),
  created_at: timestamp,
});
export const TrainingTelemetryRecordSchema = z.object({
  ...row,
  task_type: id,
  input_payload: metadata,
  proposed_output: z.json(),
  human_action: id,
  final_output: z.json(),
  created_at: timestamp,
});
export const RecallItemSchema = z.object({
  id,
  kind: MemoryKindSchema,
  tier: MemoryTierSchema,
  scope_kind: ScopeKindSchema,
  content: text,
  context: text,
  score: z.number(),
  trust_level: TrustLevelSchema,
});
export const DeletionReceiptSchema = z.object({
  receipt_id: id,
  deleted_ids: strings,
  deleted_count: count,
  deletion_generation: count,
  suppressions_created: count,
  sources_purged: z.boolean(),
  reason: text,
  executed_at: timestamp,
});
export const GraphNodeSchema = z.object({
  id,
  name: id,
  type: id,
  description: text,
  mention_count: count,
  workspace: id.optional(),
  project_id: id.optional(),
  cited_memory_ids: strings,
});
export const GraphEdgeSchema = z.object({
  id,
  source: id,
  target: id,
  relation: id,
  weight: z.number(),
  memory_id: id.optional(),
});
export const ActivityEventSchema = z.object({
  id,
  type: id,
  agent_kind: AgentKindSchema.or(z.literal("human")),
  summary: text,
  detail: text.optional(),
  scope: ScopeKindSchema.optional(),
  memory_id: id.optional(),
  created_at: timestamp,
});
export type ActivityEvent = z.infer<typeof ActivityEventSchema>;
export const OverviewStatsSchema = z.object({
  counts: z.object({
    total: count,
    active: count,
    pending_review: count,
    conflicts: count,
    dormant: count,
    forgotten: count,
    entities: count,
    mental_models: count,
    active_tokens: count,
  }),
  by_scope: z.record(text, count),
  by_tier: z.record(text, count),
  by_agent: z.record(text, count),
  budget: z.object({
    today_usd: z.number(),
    cap_usd: z.number(),
    today_tokens: count,
    token_cap: count,
    circuit_open: z.boolean(),
  }),
  worker: z.object({ last_consolidation_at: nullableTime, running: z.boolean(), queue_depth: count }),
  recent_activity: z.array(ActivityEventSchema),
});
const content = text.trim().min(1).max(1500);
const reason = text.trim().min(1);
export const SaveMemoryItemSchema = z.strictObject({
  content,
  context: text.trim().min(10),
  kind: MemoryKindSchema,
  tier: MemoryTierSchema.optional(),
  scope_hint: ScopeKindSchema.optional(),
  evidence_type: EvidenceTypeSchema.optional(),
  quote: text.optional(),
  quote_attestation: id.optional(),
  subject: id.optional(),
  attribute: id.optional(),
  qualifiers: metadata.optional(),
  valid_from: timestamp.optional(),
  supersedes_id: id.optional(),
  expected_version: count.positive().optional(),
  importance: z.number().int().min(1).max(10).optional(),
  trigger_paths: strings.optional(),
  trigger_terms: strings.optional(),
  handoff_to: id.optional(),
  applies_to_agents: z.array(AgentKindSchema).optional(),
});
export const MemoryContextInputSchema = z.strictObject({
  cwd: id.optional(),
  git_remote: id.optional(),
  git_root_commit: id.optional(),
  branch: id.optional(),
  project: id.optional(),
  workspace: id.optional(),
  task: text.optional(),
  client_session_ref: id.optional(),
});
export const MemoryContextOutputSchema = z.object({
  ctx: id,
  project: z.object({ id, slug: id, name: id, workspace: id, resolved_by: id }),
  briefing: text,
  pending_conflicts: z.array(ConflictRecordSchema),
  open_loops: z.array(ProspectiveItemSchema),
  recent_count: count,
});
const mode = z.enum(["lookup", "recent", "history", "synthesize"]);
const recallScope = z.enum(["auto", "project", "workspace", "global", "all_projects"]);
export const MemoryRecallInputSchema = z.strictObject({
  ...context,
  query: text.optional(),
  scope: recallScope.optional(),
  mode: mode.optional(),
  kinds: z.array(MemoryKindSchema).optional(),
  time_range: z.strictObject({ from: timestamp.optional(), to: timestamp.optional() }).optional(),
  as_of: timestamp.optional(),
  known_at: timestamp.optional(),
  max_tokens: count.positive().max(4000).default(1500),
  limit: count.positive().default(8),
  include_history: z.boolean().optional(),
  include_dormant: z.boolean().optional(),
});
export const MemoryRecallOutputSchema = z.object({
  mode,
  abstained: z.boolean(),
  effective_scope: recallScope,
  receipt_id: id,
  items: z.array(RecallItemSchema),
  synthesis: z.object({ answer: text, cited_ids: strings }).optional(),
});
export const MemorySaveInputSchema = z.strictObject({
  ...context,
  client_op_id: id,
  used_receipts: strings.optional(),
  items: z.array(SaveMemoryItemSchema).min(1).max(10),
});
export const MemorySaveOutputSchema = z.object({
  results: z.array(
    z.object({
      index: count,
      id: id.optional(),
      status: z.enum(["active", "pending_review", "merged", "duplicate", "rejected"]),
      reason: text.optional(),
      version: count.positive().optional(),
      conflicts: strings.optional(),
    }),
  ),
});
export const MemoryWrapInputSchema = z.strictObject({
  ...context,
  client_op_id: id,
  summary: reason,
  outcomes: strings.optional(),
  decisions: strings.optional(),
  next_steps: strings.optional(),
  handoff_to: id.optional(),
  facts: z.array(SaveMemoryItemSchema).optional(),
  used_ids: strings.optional(),
  wrong_ids: strings.optional(),
  artifacts: strings.optional(),
  commits: z
    .array(
      z.strictObject({
        sha: id,
        subject: id,
        files: strings.optional(),
      }),
    )
    .optional(),
});
export const MemoryWrapOutputSchema = z.object({
  wrap_id: id,
  stored_count: count,
  pending_review_count: count,
  open_loops_created: count,
  reinforced_count: count,
  flagged_wrong_count: count,
  conflicts: strings,
  report: text,
});
const action = z.enum(["correct", "invalidate", "pin", "unpin", "merge", "forget"]);
export const MemoryReviseInputSchema = z
  .strictObject({
    ...context,
    id,
    action,
    new_content: content.optional(),
    merge_into: id.optional(),
    expected_version: count.positive().optional(),
    reason,
    client_op_id: id.optional(),
  })
  .refine((v) => v.action !== "correct" || !!v.new_content, "Correction requires new_content")
  .refine(
    (v) => v.action !== "merge" || (!!v.merge_into && v.merge_into !== v.id),
    "Merge requires another memory",
  );
export const MemoryReviseOutputSchema = z.object({
  id,
  action,
  status: id,
  new_id: id.optional(),
  review_id: id.optional(),
  deletion_receipt: DeletionReceiptSchema.optional(),
  message: text,
});
export const LearningRecordAttemptInputSchema = z.strictObject({
  ...context,
  client_op_id: id,
  concept: id,
  response: text,
  correct: z.boolean(),
});
export const LearningRecordAttemptOutputSchema = z.object({ attempt_id: id, concept_id: id });
export const LearningDueReviewsInputSchema = z.strictObject({
  ...context,
  limit: count.positive().optional(),
});
export const LearningDueReviewsOutputSchema = z.object({
  items: z.array(z.object({ concept_id: id, concept: id, due_at: timestamp })),
});
export const ResearchAddClaimInputSchema = z.strictObject({
  ...context,
  client_op_id: id,
  claim: content,
  evidence_ids: strings.optional(),
});
export const ResearchAddClaimOutputSchema = z.object({ claim_id: id });
export const ResearchListClaimsInputSchema = z.strictObject({
  ...context,
  limit: count.positive().optional(),
});
export const ResearchListClaimsOutputSchema = z.object({
  items: z.array(z.object({ id, claim: text, evidence_ids: strings })),
});
export type AccessContext = z.infer<typeof AccessContextSchema>;
export type MemoryRecord = z.infer<typeof MemoryRecordSchema>;
export type MemoryVersionRecord = z.infer<typeof MemoryVersionRecordSchema>;
export type MemorySourceRecord = z.infer<typeof MemorySourceRecordSchema>;
export type MemoryEventRecord = z.infer<typeof MemoryEventRecordSchema>;
export type EntityRecord = z.infer<typeof EntityRecordSchema>;
export type EdgeRecord = z.infer<typeof EdgeRecordSchema>;
export type MentalModelCard = z.infer<typeof MentalModelCardSchema>;
export type ProspectiveItem = z.infer<typeof ProspectiveItemSchema>;
export type ReviewQueueItem = z.infer<typeof ReviewQueueItemSchema>;
export type ConflictRecord = z.infer<typeof ConflictRecordSchema>;
export type SuppressionScope = z.infer<typeof SuppressionScopeSchema>;
export type SuppressionRecord = z.infer<typeof SuppressionRecordSchema>;
export type DeletionLedgerEntry = z.infer<typeof DeletionLedgerEntrySchema>;
export type AgentTokenSummary = z.infer<typeof AgentTokenSummarySchema>;
export type ProjectRecord = z.infer<typeof ProjectRecordSchema>;
export type TrainingTelemetryRecord = z.infer<typeof TrainingTelemetryRecordSchema>;
export type RecallItem = z.infer<typeof RecallItemSchema>;
export type DeletionReceipt = z.infer<typeof DeletionReceiptSchema>;
export type GraphNode = z.infer<typeof GraphNodeSchema>;
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;
export type OverviewStats = z.infer<typeof OverviewStatsSchema>;
export type SaveMemoryItem = z.infer<typeof SaveMemoryItemSchema>;
export type MemoryContextInput = z.infer<typeof MemoryContextInputSchema>;
export type MemoryContextOutput = z.infer<typeof MemoryContextOutputSchema>;
export type MemoryRecallInput = z.infer<typeof MemoryRecallInputSchema>;
export type MemoryRecallOutput = z.infer<typeof MemoryRecallOutputSchema>;
export type MemorySaveInput = z.infer<typeof MemorySaveInputSchema>;
export type MemorySaveOutput = z.infer<typeof MemorySaveOutputSchema>;
export type MemoryWrapInput = z.infer<typeof MemoryWrapInputSchema>;
export type MemoryWrapOutput = z.infer<typeof MemoryWrapOutputSchema>;
export type MemoryReviseInput = z.infer<typeof MemoryReviseInputSchema>;
export type MemoryReviseOutput = z.infer<typeof MemoryReviseOutputSchema>;
export type LearningRecordAttemptInput = z.infer<typeof LearningRecordAttemptInputSchema>;
export type LearningRecordAttemptOutput = z.infer<typeof LearningRecordAttemptOutputSchema>;
export type LearningDueReviewsInput = z.infer<typeof LearningDueReviewsInputSchema>;
export type LearningDueReviewsOutput = z.infer<typeof LearningDueReviewsOutputSchema>;
export type ResearchAddClaimInput = z.infer<typeof ResearchAddClaimInputSchema>;
export type ResearchAddClaimOutput = z.infer<typeof ResearchAddClaimOutputSchema>;
export type ResearchListClaimsInput = z.infer<typeof ResearchListClaimsInputSchema>;
export type ResearchListClaimsOutput = z.infer<typeof ResearchListClaimsOutputSchema>;

export const toolSchemas = {
  memory_context: { input: MemoryContextInputSchema, output: MemoryContextOutputSchema },
  memory_recall: { input: MemoryRecallInputSchema, output: MemoryRecallOutputSchema },
  memory_save: { input: MemorySaveInputSchema, output: MemorySaveOutputSchema },
  memory_wrap: { input: MemoryWrapInputSchema, output: MemoryWrapOutputSchema },
  memory_revise: { input: MemoryReviseInputSchema, output: MemoryReviseOutputSchema },
  learning_record_attempt: {
    input: LearningRecordAttemptInputSchema,
    output: LearningRecordAttemptOutputSchema,
  },
  learning_due_reviews: { input: LearningDueReviewsInputSchema, output: LearningDueReviewsOutputSchema },
  research_add_claim: { input: ResearchAddClaimInputSchema, output: ResearchAddClaimOutputSchema },
  research_list_claims: { input: ResearchListClaimsInputSchema, output: ResearchListClaimsOutputSchema },
} as const;
