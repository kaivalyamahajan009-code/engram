import type {
  AccessContext,
  DeletionReceipt,
  GraphEdge,
  GraphNode,
  LearningDueReviewsInput,
  LearningDueReviewsOutput,
  LearningRecordAttemptInput,
  LearningRecordAttemptOutput,
  MemoryContextInput,
  MemoryRecallOutput,
  MemoryRecord,
  MemoryReviseInput,
  MemoryReviseOutput,
  MemorySaveInput,
  MemorySaveOutput,
  MemoryWrapInput,
  MemoryWrapOutput,
  OverviewStats,
  ProspectiveItem,
  ResearchAddClaimInput,
  ResearchAddClaimOutput,
  ResearchListClaimsInput,
  ResearchListClaimsOutput,
} from "@cortex/kernel";
import type {
  AgentTokenView,
  AuthResult,
  CardFilter,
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

/**
 * The complete storage surface used by `@cortex/server`. Methods taking an `AccessContext`
 * expect a server-authenticated context; dashboard methods additionally require
 * `isHumanAdmin`. Worker methods take a tenant id and run as that tenant's system principal.
 * Failures are `MemoryError`s whose `status` is the HTTP status to return.
 */
export interface MemoryStore {
  readonly kind: "postgres" | "memory";

  // Auth & installs
  authenticateInstall(tokenHash: string): Promise<AuthResult | null>;
  listTokens(ctx: AccessContext): Promise<AgentTokenView[]>;
  createToken(ctx: AccessContext, input: CreateTokenInput): Promise<{ token: string; record: AgentTokenView }>;
  revokeToken(
    ctx: AccessContext,
    id: string,
    quarantineWrites: boolean,
  ): Promise<{ record: AgentTokenView; quarantined_count: number }>;
  /** Blocks writes and hides an install's memories without revoking its reads. */
  quarantineToken(ctx: AccessContext, id: string): Promise<{ record: AgentTokenView; quarantined_count: number }>;

  // Projects & resolution
  resolveProject(ctx: AccessContext, input: ResolveProjectInput): Promise<ResolvedProject>;
  listProjects(ctx: AccessContext): Promise<ProjectView[]>;
  createProject(ctx: AccessContext, input: CreateProjectInput): Promise<ProjectView>;

  // Core MCP memory operations
  contextBriefing(ctx: AccessContext, input: MemoryContextInput): Promise<ContextBriefing>;
  save(ctx: AccessContext, input: MemorySaveInput): Promise<MemorySaveOutput>;
  recall(ctx: AccessContext, input: RecallRequest, options?: RecallOptions): Promise<MemoryRecallOutput>;
  wrap(ctx: AccessContext, input: MemoryWrapInput): Promise<MemoryWrapOutput>;
  revise(ctx: AccessContext, input: MemoryReviseInput): Promise<MemoryReviseOutput>;
  get(ctx: AccessContext, id: string): Promise<MemoryRecord | undefined>;

  // Optional learning & research profiles
  recordLearningAttempt(ctx: AccessContext, input: LearningRecordAttemptInput): Promise<LearningRecordAttemptOutput>;
  listDueReviews(ctx: AccessContext, input: LearningDueReviewsInput): Promise<LearningDueReviewsOutput>;
  addResearchClaim(ctx: AccessContext, input: ResearchAddClaimInput): Promise<ResearchAddClaimOutput>;
  listResearchClaims(ctx: AccessContext, input: ResearchListClaimsInput): Promise<ResearchListClaimsOutput>;

  // Dashboard inspection & CRUD
  getOverview(ctx: AccessContext): Promise<OverviewStats>;
  listMemories(ctx: AccessContext, filter: MemoryListFilter): Promise<{ items: MemoryView[]; total: number }>;
  getMemoryDetail(ctx: AccessContext, id: string): Promise<MemoryDetailView>;
  createHumanMemory(ctx: AccessContext, input: CreateHumanMemoryInput): Promise<MemoryView>;
  patchMemory(ctx: AccessContext, id: string, patch: MemoryPatch): Promise<MemoryView>;
  supersedeMemory(ctx: AccessContext, id: string, input: SupersedeInput): Promise<{ old_id: string; new_memory: MemoryView }>;

  // Review & conflicts (resolutions log training_telemetry preference pairs)
  listReviews(ctx: AccessContext, state?: "open" | "resolved"): Promise<ReviewItemView[]>;
  resolveReview(ctx: AccessContext, id: string, input: ResolveReviewInput): Promise<ReviewItemView>;
  listConflicts(ctx: AccessContext, state?: "open" | "resolved"): Promise<ConflictDetailView[]>;
  resolveConflict(ctx: AccessContext, id: string, input: ResolveConflictInput): Promise<ConflictDetailView>;

  // Knowledge graph, mental models & prospective memory
  getGraph(ctx: AccessContext, filter?: GraphFilter): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }>;
  listMentalModels(ctx: AccessContext, filter?: CardFilter): Promise<MentalModelCardView[]>;
  upsertMentalModel(ctx: AccessContext, card: MentalModelInput): Promise<MentalModelCardView>;
  /** Deterministic rebuild from the card's live cited memories (no LLM). */
  refreshMentalModel(ctx: AccessContext, id: string): Promise<MentalModelCardView>;
  listProspectiveItems(ctx: AccessContext, filter?: ProspectiveFilter): Promise<ProspectiveItem[]>;

  // Forget, suppressions & audit
  previewForget(ctx: AccessContext, input: ForgetPreviewInput): Promise<{ candidates: MemoryView[] }>;
  forget(ctx: AccessContext, ids: string[], reason: string, options?: ForgetOptions): Promise<DeletionReceipt>;
  listSuppressions(ctx: AccessContext): Promise<SuppressionsView>;
  replaySuppressions(ctx: AccessContext): Promise<ReplayResult>;
  getDeletionGeneration(tenantId: string): Promise<number>;

  // Operations: cost ledger, worker queue, embeddings, consolidation, vault
  getUsageToday(tenantId: string): Promise<UsageToday>;
  reserveOperation(tenantId: string, op: OperationRequest): Promise<{ id: string }>;
  settleOperation(id: string, settlement: OperationSettlement, tenantId?: string): Promise<void>;
  enqueueJob(tenantId: string, kind: string, payload?: Record<string, unknown>, options?: EnqueueOptions): Promise<string>;
  claimNextJob(workerId: string, tenantId?: string): Promise<Job | null>;
  completeJob(jobId: string, status: "succeeded" | "failed", error?: string, tenantId?: string): Promise<void>;
  listMemoriesNeedingEmbedding(tenantId: string, limit: number): Promise<EmbeddingCandidate[]>;
  listMemoriesNeedingExtraction(tenantId: string, limit: number): Promise<EmbeddingCandidate[]>;
  saveMemoryEmbedding(tenantId: string, memoryId: string, embedding: number[], expectedGeneration: number): Promise<void>;
  recordEntityLinks(tenantId: string, input: EntityLinkInput): Promise<{ entities: number; edges: number }>;
  runConsolidationDataPass(tenantId: string): Promise<ConsolidationResult>;
  listVaultOutbox(tenantId: string, limit: number): Promise<VaultOutboxItem[]>;
  markVaultOutboxSent(id: string, tenantId?: string): Promise<void>;

  // Settings & telemetry
  getSettings(ctx: AccessContext): Promise<SettingsView>;
  updateSettings(ctx: AccessContext, patch: Partial<RuntimeSettings>): Promise<SettingsView>;

  close(): Promise<void>;
}
