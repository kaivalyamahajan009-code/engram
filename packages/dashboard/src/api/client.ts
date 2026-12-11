import type {
  ActivityEvent,
  AgentTokenSummary,
  AppMode,
  AuthMeResponse,
  ConflictDetail,
  ConsolidationResult,
  CreateHumanMemoryPayload,
  CreateProjectPayload,
  DeletionReceipt,
  EntityType,
  ForgetExecutePayload,
  ForgetPreviewPayload,
  GraphEdge,
  GraphNode,
  MemoryDetailResponse,
  MemoryPatch,
  MemoryQueryParams,
  MemoryRecord,
  MentalModelCard,
  MintTokenPayload,
  MintTokenResponse,
  OverviewResponse,
  ProjectRecord,
  ReplayVerificationResult,
  ResolveConflictPayload,
  ResolveReviewPayload,
  ReviewQueueItem,
  RevokeTokenResponse,
  SettingsResponse,
  SetupSnippet,
  SetupSnippetsResponse,
  SupersedePayload,
  SuppressionsResponse,
} from "../types"
import { buildHarnessSnippets, defaultMcpUrl } from "../utils/snippets"
import { previewStore } from "./mockStore"

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

let unauthorizedHandler: (() => void) | null = null

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set("Accept", "application/json")
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json")
  }
  const res = await fetch(path, { ...init, credentials: "include", headers })
  if (!res.ok) {
    let message = `HTTP ${res.status}`
    try {
      const data = (await res.json()) as { error?: string; message?: string }
      message = data.error ?? data.message ?? message
    } catch {
      // non-JSON error body
    }
    if (res.status === 401 && !path.startsWith("/api/v1/auth/")) {
      unauthorizedHandler?.()
    }
    throw new ApiError(res.status, message)
  }
  if (res.status === 204) return undefined as T
  const text = await res.text()
  return (text ? JSON.parse(text) : undefined) as T
}

const postJson = (body?: unknown): RequestInit => ({
  method: "POST",
  body: body === undefined ? undefined : JSON.stringify(body),
})

function buildQuery(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "" && v !== "all") qs.set(k, String(v))
  }
  const q = qs.toString()
  return q ? `?${q}` : ""
}

const seg = encodeURIComponent

// ---------------------------------------------------------------------------
// Live-response normalizers: the contract fixes envelopes but not every record
// field, so missing optionals are defaulted here instead of crashing views.
// ---------------------------------------------------------------------------

const num = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])

function normalizeMemory(raw: Partial<MemoryRecord>): MemoryRecord {
  const now = new Date().toISOString()
  return {
    ...raw,
    id: raw.id ?? "",
    content: raw.content ?? "",
    context: raw.context ?? "",
    scope: raw.scope ?? "project",
    tier: raw.tier ?? "semantic",
    kind: raw.kind ?? "fact",
    status: raw.status ?? "active",
    trust: raw.trust ?? "observed",
    evidence_type: raw.evidence_type ?? "observed",
    agent_kind: raw.agent_kind ?? "human",
    importance: num(raw.importance, 5),
    confidence: num(raw.confidence, 1),
    pinned: Boolean(raw.pinned),
    version: num(raw.version, 1),
    fsrs_stability_days: num(raw.fsrs_stability_days, 0),
    fsrs_retrievability: num(raw.fsrs_retrievability, 1),
    valid_from: raw.valid_from ?? raw.recorded_at ?? now,
    recorded_at: raw.recorded_at ?? now,
    updated_at: raw.updated_at ?? raw.recorded_at ?? now,
  }
}

const ENTITY_TYPES: EntityType[] = [
  "person",
  "project",
  "tool",
  "service",
  "decision",
  "concept",
]

function normalizeNode(raw: Partial<GraphNode>): GraphNode {
  return {
    ...raw,
    id: raw.id ?? "",
    name: raw.name ?? raw.id ?? "",
    type: raw.type && ENTITY_TYPES.includes(raw.type) ? raw.type : "concept",
    description: raw.description ?? "",
    mention_count: num(raw.mention_count, 0),
    cited_memory_ids: arr<string>(raw.cited_memory_ids),
  }
}

function normalizeEdge(raw: Partial<GraphEdge>): GraphEdge {
  return {
    ...raw,
    id: raw.id ?? `${raw.source}->${raw.target}:${raw.relation}`,
    source: raw.source ?? "",
    target: raw.target ?? "",
    relation: raw.relation ?? "related",
    weight: num(raw.weight, 1),
  }
}

function normalizeCard(raw: Partial<MentalModelCard>): MentalModelCard {
  return {
    ...raw,
    id: raw.id ?? "",
    card_type: raw.card_type ?? "project_brief",
    title: raw.title ?? "Mental model",
    summary: raw.summary ?? "",
    sections: arr<MentalModelCard["sections"][number]>(raw.sections).map((s) => ({
      heading: s.heading ?? "",
      bullets: arr<{ text: string; cited_ids: string[] }>(s.bullets).map((b) => ({
        text: b.text ?? "",
        cited_ids: arr<string>(b.cited_ids),
      })),
    })),
    cited_memory_ids: arr<string>(raw.cited_memory_ids),
    confidence: num(raw.confidence, 0),
    version: num(raw.version, 1),
    updated_at: raw.updated_at ?? new Date().toISOString(),
  }
}

function normalizeToken(raw: Partial<AgentTokenSummary>): AgentTokenSummary {
  return {
    ...raw,
    id: raw.id ?? "",
    label: raw.label ?? raw.id ?? "",
    agent_kind: raw.agent_kind ?? "human",
    machine_name: raw.machine_name ?? "",
    trust_level: raw.trust_level ?? "observed",
    max_write_scope: raw.max_write_scope ?? "project",
    allowed_workspaces: arr<string>(raw.allowed_workspaces),
    token_prefix: raw.token_prefix ?? "ctx_",
    last_seen_at: raw.last_seen_at ?? null,
    write_count: num(raw.write_count, 0),
    status: raw.status ?? "active",
    created_at: raw.created_at ?? new Date().toISOString(),
  }
}

function normalizeProject(raw: Partial<ProjectRecord>): ProjectRecord {
  return {
    ...raw,
    id: raw.id ?? "",
    slug: raw.slug ?? raw.id ?? "",
    name: raw.name ?? raw.slug ?? raw.id ?? "",
    workspace: raw.workspace ?? "personal",
    isolated: Boolean(raw.isolated),
    created_at: raw.created_at ?? new Date().toISOString(),
  }
}

function normalizeReview(raw: Partial<ReviewQueueItem>): ReviewQueueItem {
  return {
    ...raw,
    id: raw.id ?? "",
    state: raw.state ?? "open",
    memory_id: raw.memory_id ?? "",
    content: raw.content ?? "",
    context: raw.context ?? "",
    kind: raw.kind ?? "fact",
    tier: raw.tier ?? "semantic",
    agent_kind: raw.agent_kind ?? "human",
    trust: raw.trust ?? "observed",
    evidence_type: raw.evidence_type ?? "observed",
    from_scope: raw.from_scope ?? "session",
    target_scope: raw.target_scope ?? "project",
    review_reason: raw.review_reason ?? "",
    importance: num(raw.importance, 5),
    confidence: num(raw.confidence, 0),
    created_at: raw.created_at ?? new Date().toISOString(),
  }
}

function normalizeConflict(raw: Partial<ConflictDetail>): ConflictDetail {
  const aId = raw.memory_a_id ?? raw.memory_a?.id ?? ""
  const bId = raw.memory_b_id ?? raw.memory_b?.id ?? ""
  return {
    ...raw,
    id: raw.id ?? "",
    state: raw.state ?? "open",
    slot_key: raw.slot_key ?? "",
    reason: raw.reason ?? "",
    memory_a_id: aId,
    memory_b_id: bId,
    memory_a: normalizeMemory(raw.memory_a ?? { id: aId, content: "(memory unavailable)" }),
    memory_b: normalizeMemory(raw.memory_b ?? { id: bId, content: "(memory unavailable)" }),
    created_at: raw.created_at ?? new Date().toISOString(),
  }
}

function normalizeActivity(raw: Partial<ActivityEvent>, idx: number): ActivityEvent {
  return {
    ...raw,
    id: raw.id ?? `act_${idx}`,
    type: raw.type ?? "save",
    agent_kind: raw.agent_kind ?? "human",
    summary: raw.summary ?? "",
    created_at: raw.created_at ?? new Date().toISOString(),
  }
}

function normalizeReceipt(raw: Partial<DeletionReceipt>, req: ForgetExecutePayload): DeletionReceipt {
  const deletedIds = arr<string>(raw.deleted_ids)
  const deletedCount = num(raw.deleted_count, deletedIds.length || req.ids.length)
  return {
    receipt_id: raw.receipt_id ?? "receipt",
    deletion_generation: num(raw.deletion_generation, 0),
    deleted_ids: deletedIds.length > 0 ? deletedIds : req.ids,
    deleted_count: deletedCount,
    suppressions_created: num(raw.suppressions_created, deletedCount),
    sources_purged: raw.sources_purged ?? Boolean(req.purge_sources),
    reason: raw.reason ?? req.reason,
    executed_at: raw.executed_at ?? new Date().toISOString(),
  }
}

const HARNESS_KEYS = new Set<string>([
  "claude-code",
  "codex",
  "cursor",
  "opencode",
  "gemini-cli",
  "antigravity",
])

function normalizeSnippets(raw: unknown): SetupSnippetsResponse {
  const body = (raw ?? {}) as Record<string, unknown>
  const list = Array.isArray(raw) ? raw : arr<unknown>(body.items ?? body.snippets)
  const items = list.filter(
    (s): s is SetupSnippet =>
      typeof s === "object" &&
      s !== null &&
      HARNESS_KEYS.has(String((s as SetupSnippet).key)) &&
      typeof (s as SetupSnippet).mcpConfig === "string",
  )
  const url = body.mcp_url ?? body.server_url ?? body.url
  return { items, mcp_url: typeof url === "string" ? url : undefined }
}

const previewDelay = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * The preview store mutates its records in place, so calls cross a simulated network
 * boundary: arguments and results are deep-copied and React state never aliases store data.
 */
const previewLocal = new Proxy(previewStore, {
  get(target, prop, receiver) {
    const value: unknown = Reflect.get(target, prop, receiver)
    if (typeof value !== "function") return value
    return (...args: unknown[]) =>
      structuredClone(value.apply(target, structuredClone(args)))
  },
})

export interface AuthProbeResult {
  status: "authenticated" | "unauthenticated" | "offline"
  me?: AuthMeResponse
}

/**
 * Typed client for the dashboard REST surface (`/api/v1/*`, CONTRACTS.md §3).
 * In "preview" mode every call is served by the in-browser InteractivePreviewStore
 * so the dashboard is fully usable without a running Cortex server.
 */
export class CortexApiClient {
  mode: AppMode = "preview"

  setMode(mode: AppMode) {
    this.mode = mode
  }

  /** Invoked when a live call returns 401 (expired admin session). */
  setUnauthorizedHandler(handler: (() => void) | null) {
    unauthorizedHandler = handler
  }

  private get preview() {
    return this.mode === "preview"
  }

  // ---- Auth ---------------------------------------------------------------

  async probeAuth(): Promise<AuthProbeResult> {
    try {
      const res = await fetch("/api/v1/auth/me", {
        credentials: "include",
        headers: { Accept: "application/json" },
      })
      if (res.status === 401 || res.status === 403) {
        return { status: "unauthenticated" }
      }
      const contentType = res.headers.get("content-type") ?? ""
      if (!res.ok || !contentType.includes("application/json")) {
        return { status: "offline" }
      }
      const me = (await res.json()) as AuthMeResponse
      if (me?.authenticated) {
        this.mode = "live"
        return { status: "authenticated", me }
      }
      return { status: "unauthenticated", me }
    } catch {
      return { status: "offline" }
    }
  }

  async login(password: string): Promise<{ ok: boolean; mode?: string }> {
    const res = await apiFetch<{ ok: boolean; mode?: "live" | "memory-store" }>(
      "/api/v1/auth/login",
      postJson({ password }),
    )
    if (!res?.ok) throw new ApiError(401, "Authentication failed")
    this.mode = "live"
    return res
  }

  async logout(): Promise<void> {
    if (this.preview) return
    try {
      await apiFetch("/api/v1/auth/logout", postJson())
    } catch {
      // session may already be gone
    }
  }

  async getMe(): Promise<AuthMeResponse | null> {
    if (this.preview) return null
    return apiFetch<AuthMeResponse>("/api/v1/auth/me")
  }

  // ---- Overview & worker --------------------------------------------------

  async getOverview(): Promise<OverviewResponse> {
    if (this.preview) return previewLocal.getOverview()
    const raw = await apiFetch<Partial<OverviewResponse>>("/api/v1/overview")
    return {
      counts: {
        total: num(raw.counts?.total, 0),
        active: num(raw.counts?.active, 0),
        pending_review: num(raw.counts?.pending_review, 0),
        conflicts: num(raw.counts?.conflicts, 0),
        dormant: num(raw.counts?.dormant, 0),
        forgotten: num(raw.counts?.forgotten, 0),
        entities: num(raw.counts?.entities, 0),
        mental_models: num(raw.counts?.mental_models, 0),
        active_tokens: num(raw.counts?.active_tokens, 0),
      },
      by_scope: raw.by_scope ?? {},
      by_tier: raw.by_tier ?? {},
      by_agent: raw.by_agent ?? {},
      budget: {
        today_usd: num(raw.budget?.today_usd, 0),
        cap_usd: num(raw.budget?.cap_usd, 0.5),
        today_tokens: num(raw.budget?.today_tokens, 0),
        token_cap: num(raw.budget?.token_cap, 350_000),
        circuit_open: Boolean(raw.budget?.circuit_open),
      },
      worker: {
        last_consolidation_at: raw.worker?.last_consolidation_at ?? null,
        running: Boolean(raw.worker?.running),
        queue_depth: num(raw.worker?.queue_depth, 0),
      },
      recent_activity: arr<Partial<ActivityEvent>>(raw.recent_activity).map(normalizeActivity),
    }
  }

  async triggerConsolidation(): Promise<ConsolidationResult> {
    if (this.preview) {
      await previewDelay(380)
      return previewLocal.consolidate()
    }
    const raw = await apiFetch<Partial<ConsolidationResult>>(
      "/api/v1/worker/consolidate",
      postJson(),
    )
    return {
      ok: raw?.ok ?? true,
      compressed_episodes: num(raw?.compressed_episodes, 0),
      decayed_records: num(raw?.decayed_records, 0),
      entities_linked: num(raw?.entities_linked, 0),
      conflicts_detected: num(raw?.conflicts_detected, 0),
      duration_ms: num(raw?.duration_ms, 0),
      ran_at: raw?.ran_at ?? new Date().toISOString(),
    }
  }

  // ---- Memories & time-travel ---------------------------------------------

  async listMemories(
    params: MemoryQueryParams = {},
  ): Promise<{ items: MemoryRecord[]; total: number }> {
    if (this.preview) return previewLocal.listMemories(params)
    const raw = await apiFetch<{ items: Partial<MemoryRecord>[]; total: number }>(
      `/api/v1/memories${buildQuery({ ...params })}`,
    )
    const items = arr<Partial<MemoryRecord>>(raw?.items).map(normalizeMemory)
    return { items, total: num(raw?.total, items.length) }
  }

  async getMemoryDetail(id: string): Promise<MemoryDetailResponse> {
    if (this.preview) {
      const detail = previewLocal.getMemoryDetail(id)
      if (!detail) throw new ApiError(404, "Memory not found")
      return detail
    }
    const raw = await apiFetch<Partial<MemoryDetailResponse>>(`/api/v1/memories/${seg(id)}`)
    return {
      memory: normalizeMemory(raw.memory ?? { id }),
      versions: arr(raw.versions),
      sources: arr(raw.sources),
      events: arr(raw.events),
      entities: arr(raw.entities),
      edges: arr(raw.edges),
      conflicts: arr(raw.conflicts),
    }
  }

  async createHumanMemory(payload: CreateHumanMemoryPayload): Promise<MemoryRecord> {
    const clean: CreateHumanMemoryPayload = {
      ...payload,
      content: payload.content.trim(),
      context: payload.context.trim(),
      workspace: payload.workspace?.trim() || undefined,
      project_id: payload.project_id || undefined,
      subject: payload.subject?.trim() || undefined,
      attribute: payload.attribute?.trim() || undefined,
    }
    if (this.preview) return previewLocal.createHumanMemory(clean)
    return normalizeMemory(
      await apiFetch<Partial<MemoryRecord>>("/api/v1/memories", postJson(clean)),
    )
  }

  async patchMemory(id: string, patch: MemoryPatch): Promise<MemoryRecord> {
    if (this.preview) {
      const updated = previewLocal.patchMemory(id, patch)
      if (!updated) throw new ApiError(404, "Memory not found")
      return updated
    }
    return normalizeMemory(
      await apiFetch<Partial<MemoryRecord>>(`/api/v1/memories/${seg(id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      }),
    )
  }

  async supersedeMemory(
    id: string,
    payload: SupersedePayload,
  ): Promise<{ old_id: string; new_memory: MemoryRecord }> {
    if (this.preview) {
      const res = previewLocal.supersedeMemory(id, payload)
      if (!res) throw new ApiError(404, "Memory not found")
      return res
    }
    const raw = await apiFetch<{ old_id?: string; new_memory: Partial<MemoryRecord> }>(
      `/api/v1/memories/${seg(id)}/supersede`,
      postJson(payload),
    )
    return { old_id: raw.old_id ?? id, new_memory: normalizeMemory(raw.new_memory ?? {}) }
  }

  // ---- Review queue & conflicts -------------------------------------------

  async listReviews(state: "open" | "resolved" = "open"): Promise<{ items: ReviewQueueItem[] }> {
    if (this.preview) return { items: previewLocal.listReviews(state) }
    const raw = await apiFetch<{ items: Partial<ReviewQueueItem>[] }>(
      `/api/v1/reviews${buildQuery({ state })}`,
    )
    return { items: arr<Partial<ReviewQueueItem>>(raw?.items).map(normalizeReview) }
  }

  async resolveReview(id: string, payload: ResolveReviewPayload): Promise<void> {
    if (this.preview) {
      if (!previewLocal.resolveReview(id, payload)) {
        throw new ApiError(404, "Review item not found")
      }
      return
    }
    await apiFetch(`/api/v1/reviews/${seg(id)}/resolve`, postJson(payload))
  }

  async listConflicts(state: "open" | "resolved" = "open"): Promise<{ items: ConflictDetail[] }> {
    if (this.preview) return { items: previewLocal.listConflicts(state) }
    const raw = await apiFetch<{ items: Partial<ConflictDetail>[] }>(
      `/api/v1/conflicts${buildQuery({ state })}`,
    )
    return { items: arr<Partial<ConflictDetail>>(raw?.items).map(normalizeConflict) }
  }

  async resolveConflict(id: string, payload: ResolveConflictPayload): Promise<void> {
    if (this.preview) {
      if (!previewLocal.resolveConflict(id, payload)) {
        throw new ApiError(404, "Conflict not found")
      }
      return
    }
    await apiFetch(`/api/v1/conflicts/${seg(id)}/resolve`, postJson(payload))
  }

  // ---- Knowledge graph & mental-model cards -------------------------------

  async getGraph(params?: {
    workspace?: string
    project_id?: string
    limit?: number
  }): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
    if (this.preview) return previewLocal.getGraph()
    const raw = await apiFetch<{ nodes: Partial<GraphNode>[]; edges: Partial<GraphEdge>[] }>(
      `/api/v1/graph${buildQuery({
        workspace: params?.workspace,
        project_id: params?.project_id,
        limit: params?.limit ?? 80,
      })}`,
    )
    return {
      nodes: arr<Partial<GraphNode>>(raw?.nodes).map(normalizeNode),
      edges: arr<Partial<GraphEdge>>(raw?.edges).map(normalizeEdge),
    }
  }

  async listCards(params?: {
    workspace?: string
    project_id?: string
  }): Promise<{ items: MentalModelCard[] }> {
    if (this.preview) return { items: previewLocal.getCards() }
    const raw = await apiFetch<{ items: Partial<MentalModelCard>[] }>(
      `/api/v1/cards${buildQuery({ workspace: params?.workspace, project_id: params?.project_id })}`,
    )
    return { items: arr<Partial<MentalModelCard>>(raw?.items).map(normalizeCard) }
  }

  async refreshCard(id: string): Promise<MentalModelCard | null> {
    if (this.preview) {
      await previewDelay(320)
      const card = previewLocal.refreshCard(id)
      if (!card) throw new ApiError(404, "Card not found")
      return card
    }
    const raw = await apiFetch<Partial<MentalModelCard> & { card?: Partial<MentalModelCard> }>(
      `/api/v1/cards/${seg(id)}/refresh`,
      postJson(),
    )
    const card = raw?.card ?? raw
    return card?.id ? normalizeCard(card) : null
  }

  // ---- Projects, tokens & setup hub ---------------------------------------

  async listProjects(): Promise<{ items: ProjectRecord[] }> {
    if (this.preview) return { items: previewLocal.listProjects() }
    const raw = await apiFetch<{ items: Partial<ProjectRecord>[] }>("/api/v1/projects")
    return { items: arr<Partial<ProjectRecord>>(raw?.items).map(normalizeProject) }
  }

  async createProject(payload: CreateProjectPayload): Promise<ProjectRecord> {
    const clean: CreateProjectPayload = {
      name: payload.name.trim(),
      workspace: payload.workspace.trim(),
      git_remote: payload.git_remote?.trim() || undefined,
      isolated: payload.isolated ?? false,
    }
    if (this.preview) return previewLocal.createProject(clean)
    return normalizeProject(
      await apiFetch<Partial<ProjectRecord>>("/api/v1/projects", postJson(clean)),
    )
  }

  async listTokens(): Promise<{ items: AgentTokenSummary[] }> {
    if (this.preview) return { items: previewLocal.listTokens() }
    const raw = await apiFetch<{ items: Partial<AgentTokenSummary>[] }>("/api/v1/tokens")
    return { items: arr<Partial<AgentTokenSummary>>(raw?.items).map(normalizeToken) }
  }

  async mintToken(payload: MintTokenPayload): Promise<MintTokenResponse> {
    if (this.preview) return previewLocal.mintToken(payload)
    const raw = await apiFetch<{ token: string; record: Partial<AgentTokenSummary> }>(
      "/api/v1/tokens",
      postJson(payload),
    )
    return { token: raw.token, record: normalizeToken(raw.record ?? {}) }
  }

  async revokeToken(id: string, quarantineWrites: boolean): Promise<RevokeTokenResponse> {
    if (this.preview) {
      const res = previewLocal.revokeToken(id, quarantineWrites)
      if (!res) throw new ApiError(404, "Token not found")
      return { ok: true, quarantined_count: res.quarantined_count }
    }
    const raw = await apiFetch<RevokeTokenResponse | undefined>(
      `/api/v1/tokens/${seg(id)}/revoke`,
      postJson({ quarantine_writes: quarantineWrites }),
    )
    return { ok: raw?.ok ?? true, quarantined_count: raw?.quarantined_count }
  }

  async getSetupSnippets(): Promise<SetupSnippetsResponse> {
    if (this.preview) {
      const url = defaultMcpUrl()
      return { items: buildHarnessSnippets(url, ""), mcp_url: url }
    }
    return normalizeSnippets(await apiFetch<unknown>("/api/v1/setup/snippets"))
  }

  // ---- Forget, suppressions & audit ledger --------------------------------

  async previewForget(payload: ForgetPreviewPayload): Promise<{ candidates: MemoryRecord[] }> {
    if (this.preview) return previewLocal.previewForget(payload)
    const raw = await apiFetch<{ candidates: Partial<MemoryRecord>[] }>(
      "/api/v1/forget/preview",
      postJson(payload),
    )
    return { candidates: arr<Partial<MemoryRecord>>(raw?.candidates).map(normalizeMemory) }
  }

  async executeForget(payload: ForgetExecutePayload): Promise<DeletionReceipt> {
    if (this.preview) return previewLocal.executeForget(payload)
    const raw = await apiFetch<Partial<DeletionReceipt>>(
      "/api/v1/forget/execute",
      postJson(payload),
    )
    return normalizeReceipt(raw ?? {}, payload)
  }

  async getSuppressions(): Promise<SuppressionsResponse> {
    if (this.preview) return previewLocal.getSuppressions()
    const raw = await apiFetch<Partial<SuppressionsResponse>>("/api/v1/suppressions")
    return {
      items: arr(raw?.items),
      deletion_generation: num(raw?.deletion_generation, 0),
      ledger: arr(raw?.ledger),
    }
  }

  async replaySuppressions(): Promise<ReplayVerificationResult> {
    if (this.preview) {
      await previewDelay(340)
      return previewLocal.replaySuppressions()
    }
    const raw = await apiFetch<Partial<ReplayVerificationResult>>(
      "/api/v1/suppressions/replay",
      postJson(),
    )
    const checked = num(raw?.checked_records, 0)
    const resuppressed = num(raw?.re_suppressed_count, 0)
    return {
      ok: raw?.ok ?? true,
      deletion_generation: num(raw?.deletion_generation, 0),
      checked_records: checked,
      re_suppressed_count: resuppressed,
      verified_at: raw?.verified_at ?? new Date().toISOString(),
      message:
        raw?.message ??
        `Replayed deletion ledger across ${checked} records · ${resuppressed} re-suppressed.`,
    }
  }

  // ---- Settings & budget --------------------------------------------------

  async getSettings(): Promise<SettingsResponse> {
    if (this.preview) return previewLocal.getSettings()
    return apiFetch<SettingsResponse>("/api/v1/settings")
  }

  async patchSettings(patch: Partial<SettingsResponse>): Promise<SettingsResponse> {
    if (this.preview) return previewLocal.patchSettings(patch)
    return apiFetch<SettingsResponse>("/api/v1/settings", {
      method: "PATCH",
      body: JSON.stringify(patch),
    })
  }
}

export const api = new CortexApiClient()
