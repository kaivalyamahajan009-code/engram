import {
  clamp,
  computeFastTrace,
  computeProjectKey,
  computeReinforcementUpdate,
  estimateTokens,
  evaluateDormancy,
  finalScore,
  formatDataOnlyBriefing,
  hmacSha256,
  MemoryError,
  mmrSelect,
  normalizeGitRemote,
  sha256,
  shouldAbstain,
  slugify,
  weightedRrfScore,
  words,
} from "@cortex/kernel";
import type {
  AccessContext,
  MemoryKind,
  MemoryRecallInput,
  MemoryTier,
  MemoryWrapInput,
  RecallItem,
  SaveMemoryItem,
  TrustLevel,
} from "@cortex/kernel";
import { z } from "zod";
import type { AttemptRow, CardRow, FeedbackSignal, FeedbackValues, NewCard, ProjectCreatePlan, StoredMemory } from "./backend";
import type { CardSection, ResolveProjectInput, RuntimeSettings } from "./dto";
import { retrievabilityOf } from "./views";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.keys(value)
        .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + stableStringify((value as Record<string, unknown>)[k]))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}

/** Idempotency fingerprint. The principal and scope binding live on the stored key itself. */
export function requestHash(operation: string, input: unknown): string {
  return sha256(operation + ":" + stableStringify(input));
}

// ---------------------------------------------------------------------------
// Settings

export const DEFAULT_SETTINGS: RuntimeSettings = {
  daily_cost_cap_usd: 0.5,
  daily_token_cap: 1_500_000,
  llm_model: "gpt-5-nano",
  synthesis_model: "gpt-5-mini",
  embedding_model: "text-embedding-3-small",
  reranker_mode: "hybrid",
  vault_sync_enabled: false,
  public_oauth_enabled: false,
};

const model = z.string().trim().min(1).max(120);
export const RuntimeSettingsPatchSchema = z.object({
  daily_cost_cap_usd: z.number().finite().min(0).max(10_000).optional(),
  daily_token_cap: z.number().int().min(0).max(1_000_000_000).optional(),
  llm_model: model.optional(),
  synthesis_model: model.optional(),
  embedding_model: model.optional(),
  reranker_mode: z.enum(["hybrid", "cross-encoder", "bm25-only"]).optional(),
  vault_sync_enabled: z.boolean().optional(),
  public_oauth_enabled: z.boolean().optional(),
});

export function parseSettingsPatch(patch: unknown): Partial<RuntimeSettings> {
  const result = RuntimeSettingsPatchSchema.safeParse(patch);
  if (!result.success) throw new MemoryError("Invalid settings: " + result.error.issues[0]?.message, "invalid");
  return Object.fromEntries(Object.entries(result.data).filter(([, v]) => v !== undefined)) as Partial<RuntimeSettings>;
}

export function mergeSettings(defaults: RuntimeSettings, stored: Partial<RuntimeSettings> | undefined): RuntimeSettings {
  const valid = RuntimeSettingsPatchSchema.safeParse(stored ?? {});
  return { ...defaults, ...(valid.success ? (Object.fromEntries(Object.entries(valid.data).filter(([, v]) => v !== undefined)) as Partial<RuntimeSettings>) : {}) };
}

// ---------------------------------------------------------------------------
// Project identity

export interface ProjectPlan {
  ref: string | null;
  keys: string[];
  create: ProjectCreatePlan | null;
}

export function rootCommitKey(secret: string, commit: string): string {
  return "root:" + hmacSha256(secret, "root:" + commit).slice(0, 16);
}

/** `.cortex.json` slug, then git remote HMAC key, then root-commit key. Never a folder name. */
export function planProjectResolution(input: ResolveProjectInput, secret: string): ProjectPlan {
  const raw = input.project?.trim() || null;
  const ref = raw ? (isUuid(raw) ? raw.toLowerCase() : slugify(raw)) : null;
  let remote: string | null = null;
  if (input.git_remote?.trim()) {
    try {
      remote = normalizeGitRemote(input.git_remote);
    } catch (error) {
      if (!ref && !input.git_root_commit) throw error;
    }
  }
  const keys: string[] = [];
  if (remote) keys.push(computeProjectKey(secret, remote));
  const root = input.git_root_commit?.trim().toLowerCase();
  if (root) {
    if (!/^[0-9a-f]{7,64}$/.test(root)) throw new MemoryError("git_root_commit must be a commit hash", "invalid");
    keys.push(rootCommitKey(secret, root));
  }
  if (!ref && !keys.length)
    throw new MemoryError(
      "Project identity required: .cortex.json project, git_remote or git_root_commit (folder names are never used)",
      "invalid",
    );
  const repo = remote?.split("/").at(-1) ?? null;
  const slug = ref && !isUuid(ref) ? ref : slugify(repo ?? "repo-" + keys[0]!.slice(-8));
  const create =
    input.create === false || (ref && isUuid(ref))
      ? null
      : {
          slug,
          name: raw && !isUuid(raw) ? raw : (repo ?? `Repository ${root?.slice(0, 7) ?? slug}`),
          project_key: keys[0] ?? "slug:" + slug,
          git_remote: remote,
          aliases: keys.slice(1),
          isolated: false,
        };
  return { ref, keys, create };
}

// ---------------------------------------------------------------------------
// Write defaults & cognition

const tierByKind: Partial<Record<MemoryKind, MemoryTier>> = {
  procedure: "procedural",
  gotcha: "procedural",
  event: "episodic",
  "tool-outcome": "episodic",
  "quiz-attempt": "episodic",
  experiment: "episodic",
  "task-state": "working",
  "open-loop": "prospective",
  "next-review": "prospective",
};
export function defaultTier(kind: MemoryKind): MemoryTier {
  return tierByKind[kind] ?? "semantic";
}

const trustWeight: Record<TrustLevel, number> = {
  human: 1,
  user_stated_verified: 0.95,
  user_stated: 0.85,
  observed: 0.8,
  tool: 0.75,
  inferred: 0.6,
  external: 0.4,
};
export function initialConfidence(trust: TrustLevel): number {
  return trust === "human" ? 1 : clamp(trustWeight[trust] - 0.05, 0.3, 0.95);
}

export function feedbackFor(row: StoredMemory, signal: FeedbackSignal, now: number) {
  const update = computeReinforcementUpdate(
    row.stability_days,
    row.strength,
    signal,
    row.last_reinforced_at ? Date.parse(row.last_reinforced_at) : null,
    now,
  );
  const changed = update.stabilityDays !== row.stability_days || update.strength !== row.strength;
  const values: FeedbackValues = {
    strength: update.strength,
    stability_days: update.stabilityDays,
    confidence: clamp(row.confidence + update.confidenceDelta, 0, 1),
  };
  return { changed, values };
}

export function vaultPath(row: { workspace: string; id: string }): string {
  return `90-Memory/${row.workspace}/${row.id}.md`;
}

// ---------------------------------------------------------------------------
// Recall fusion

export const CHANNELS = ["dense", "fts", "trigram", "graph", "prospective", "temporal"] as const;
export type Channel = (typeof CHANNELS)[number];
const CONTENT_CHANNELS: readonly Channel[] = ["dense", "fts", "trigram", "graph", "prospective"];
const RRF_K = 60;

export interface RecallCandidate {
  row: StoredMemory;
  ranks: Partial<Record<Channel, number>>;
  similarity?: number;
}

export interface FusionOptions {
  mode: NonNullable<MemoryRecallInput["mode"]>;
  queryWords: string[];
  limit: number;
  maxTokens: number;
  activeChannels: ReadonlySet<Channel>;
  now: number;
}

function weightsFor(mode: FusionOptions["mode"]): Record<Channel, number> {
  return {
    dense: 1,
    fts: 0.8,
    trigram: 0.5,
    graph: 0.6,
    prospective: 0.7,
    temporal: mode === "recent" ? 1 : mode === "history" ? 0.8 : 0.35,
  };
}

/** Prior gate in [0,1]: retrievability, importance, trust, confidence and the 72h fast trace. */
export function recallPrior(row: StoredMemory, now: number): number {
  const ageHours = (now - Date.parse(row.created_at)) / HOUR_MS;
  const base =
    0.4 * retrievabilityOf(row, now) +
    0.25 * (row.importance / 10) +
    0.2 * trustWeight[row.trust_level] +
    0.15 * row.confidence +
    (row.tier === "working" ? 0.2 * computeFastTrace(ageHours) : 0);
  return clamp(row.pinned || row.is_user_rule ? Math.max(base, 0.9) : base, 0, 1);
}

/** Weighted RRF across channels, multiplicative relevance gating, MMR and a token budget. */
export function fuseRecall(candidates: RecallCandidate[], options: FusionOptions) {
  const weights = weightsFor(options.mode);
  const active = CHANNELS.filter((c) => options.activeChannels.has(c));
  const ideal = active.reduce((sum, c) => sum + weights[c] / (RRF_K + 1), 0);
  const queryDriven = options.mode === "lookup" || options.mode === "synthesize";
  const queryTerms = new Set(options.queryWords);
  const scored: Array<RecallItem & { row: StoredMemory }> = [];
  for (const candidate of candidates) {
    const contentHit = CONTENT_CHANNELS.some((c) => candidate.ranks[c] !== undefined);
    if (queryDriven && !contentHit) continue;
    const rrf = weightedRrfScore(
      active.map((c) => candidate.ranks[c] ?? null),
      active.map((c) => weights[c]),
      RRF_K,
    );
    const normalized = ideal > 0 ? rrf / ideal : 0;
    let relevance = normalized;
    if (queryDriven) {
      const itemWords = new Set(words(candidate.row.content + " " + candidate.row.context));
      const coverage = queryTerms.size ? [...queryTerms].filter((w) => itemWords.has(w)).length / queryTerms.size : 0;
      const evidence = Math.max(
        coverage,
        candidate.similarity ?? 0,
        candidate.ranks.graph !== undefined ? 0.5 : 0,
        candidate.ranks.prospective !== undefined ? 1 : 0,
      );
      relevance = normalized * (0.5 + 0.5 * evidence);
    }
    const score = finalScore(relevance, recallPrior(candidate.row, options.now));
    if (score <= 0) continue;
    scored.push({
      id: candidate.row.id,
      kind: candidate.row.kind,
      tier: candidate.row.tier,
      scope_kind: candidate.row.scope_kind,
      content: candidate.row.content,
      context: candidate.row.context,
      score: Math.round(score * 10_000) / 10_000,
      trust_level: candidate.row.trust_level,
      row: candidate.row,
    });
  }
  scored.sort((a, b) => b.score - a.score || b.row.updated_at.localeCompare(a.row.updated_at));
  const selected = mmrSelect(scored, options.limit, 0.7);
  const items: RecallItem[] = [];
  let tokens = 0;
  for (const { row: _row, ...item } of selected) {
    const cost = estimateTokens(item.content + " " + item.context);
    if (items.length && tokens + cost > options.maxTokens) break;
    tokens += cost;
    items.push(item);
  }
  const top = items[0]?.score ?? 0;
  const abstained = shouldAbstain(top, active.length, queryDriven ? 0.2 : 0);
  return { items: abstained ? [] : items, abstained, rows: selected.map((s) => s.row) };
}

// ---------------------------------------------------------------------------
// Briefing & wrap

export function buildBriefing(input: {
  slug: string;
  workspace: string;
  records: StoredMemory[];
  card?: CardRow;
  openLoops: StoredMemory[];
  conflictCount: number;
}): string {
  const data = [
    ...(input.card?.card.summary
      ? [{ id: input.card.id, content: input.card.card.summary, trust_level: "inferred" as TrustLevel }]
      : []),
    ...input.records.map((r) => ({ id: r.id, content: r.content, trust_level: r.trust_level, is_user_rule: r.is_user_rule })),
    ...input.openLoops.map((r) => ({ id: r.id, content: "Open loop: " + r.content, trust_level: r.trust_level })),
  ];
  return [
    `Project ${input.slug} in workspace ${slugify(input.workspace)}: ${input.records.length} key memories, ` +
      `${input.openLoops.length} open loops, ${input.conflictCount} pending conflicts.`,
    formatDataOnlyBriefing(data),
  ].join("\n");
}

export function briefingPriority(row: StoredMemory, now: number): number {
  return (
    (row.is_user_rule ? 4 : 0) +
    (row.pinned ? 2 : 0) +
    (row.scope_kind === "project" || row.scope_kind === "agent_private" ? 0.5 : 0) +
    (row.importance / 10) * retrievabilityOf(row, now)
  );
}

export interface WrapPlan {
  episode: SaveMemoryItem;
  decisions: SaveMemoryItem[];
  loops: SaveMemoryItem[];
  facts: SaveMemoryItem[];
}

function clip(text: string, max = 1500): string {
  return text.length <= max ? text : text.slice(0, max - 1).trimEnd() + "…";
}

export function composeWrap(input: MemoryWrapInput, ctx: AccessContext): WrapPlan {
  const outcomes = (input.outcomes ?? []).filter((o) => o.trim());
  const episode: SaveMemoryItem = {
    content: clip([input.summary.trim(), ...outcomes.map((o) => "- " + o.trim())].join("\n")),
    context: `Session wrap-up recorded by ${ctx.agentKind}`,
    kind: "event",
    tier: "episodic",
    evidence_type: "agent_report",
    importance: 4,
  };
  const decisions = (input.decisions ?? [])
    .filter((d) => d.trim())
    .map<SaveMemoryItem>((d) => ({
      content: clip(d.trim()),
      context: "Decision recorded during session wrap-up",
      kind: "decision",
      tier: "semantic",
      evidence_type: "agent_report",
      importance: 6,
    }));
  const steps = (input.next_steps ?? []).filter((s) => s.trim());
  const loopTexts = steps.length ? steps : input.handoff_to ? [`Continue from previous session: ${clip(input.summary, 400)}`] : [];
  const loops = loopTexts.map<SaveMemoryItem>((step) => ({
    content: clip(step.trim()),
    context: "Next step recorded during session wrap-up",
    kind: "open-loop",
    tier: "prospective",
    evidence_type: "agent_report",
    importance: 5,
    trigger_terms: [...new Set(words(step))].slice(0, 6),
    ...(input.handoff_to ? { handoff_to: input.handoff_to } : {}),
  }));
  return { episode, decisions, loops, facts: input.facts ?? [] };
}

// ---------------------------------------------------------------------------
// Consolidation

export interface ConsolidationPlan {
  superseded: Array<{ row: StoredMemory; keeper: StoredMemory }>;
  transitions: Array<{ row: StoredMemory; status: "dormant" | "archived" }>;
  conflicts: Array<{ a: StoredMemory; b: StoredMemory; slot_key: string }>;
}

function keeperOrder(a: StoredMemory, b: StoredMemory): number {
  return (
    Number(b.pinned) - Number(a.pinned) ||
    Number(b.trust_level === "human") - Number(a.trust_level === "human") ||
    b.importance - a.importance ||
    a.created_at.localeCompare(b.created_at) ||
    a.id.localeCompare(b.id)
  );
}

/** Deterministic, LLM-free sleep pass over active memories. */
export function planConsolidation(rows: StoredMemory[], now: number): ConsolidationPlan {
  const plan: ConsolidationPlan = { superseded: [], transitions: [], conflicts: [] };
  const groups = new Map<string, StoredMemory[]>();
  for (const row of rows) {
    const key = [row.workspace, row.project_id, row.scope_kind, row.session_id ?? "", row.agent_kind ?? "", row.content_hash].join("|");
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const retired = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [keeper, ...rest] = [...group].sort(keeperOrder);
    for (const row of rest) {
      plan.superseded.push({ row, keeper: keeper! });
      retired.add(row.id);
    }
  }
  for (const row of rows) {
    if (retired.has(row.id) || row.pinned) continue;
    const humanRule = row.is_user_rule || row.trust_level === "human";
    let status = evaluateDormancy({
      retrievability: retrievabilityOf(row, now),
      strength: row.strength,
      pinned: row.pinned,
      humanApprovedRule: humanRule,
    });
    if (status === "active" && row.tier === "working" && !humanRule && computeFastTrace((now - Date.parse(row.created_at)) / HOUR_MS) === 0)
      status = "dormant";
    if (status !== "active") plan.transitions.push({ row, status });
  }
  // Slot contradictions are only meaningful within one project's shared view.
  const slots = new Map<string, StoredMemory[]>();
  for (const row of rows)
    if (row.slot_key && !retired.has(row.id) && ["project", "workspace", "global"].includes(row.scope_kind)) {
      const key = [row.slot_key, row.workspace, row.project_id ?? ""].join("|");
      slots.set(key, [...(slots.get(key) ?? []), row]);
    }
  for (const group of slots.values()) {
    const slot_key = group[0]!.slot_key!;
    const ordered = [...group].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    for (let i = 0; i < ordered.length; i++)
      for (let j = i + 1; j < ordered.length; j++)
        if (ordered[i]!.content_hash !== ordered[j]!.content_hash)
          plan.conflicts.push({ a: ordered[i]!, b: ordered[j]!, slot_key });
  }
  return plan;
}

export function mentionsEntity(content: string, names: string[]): boolean {
  const haystack = " " + words(content).join(" ") + " ";
  return names.some((name) => {
    const needle = words(name).join(" ");
    return needle.length >= 3 && haystack.includes(" " + needle + " ");
  });
}

// ---------------------------------------------------------------------------
// Learning profile

/** Incorrect attempts are due immediately; each consecutive success doubles the interval. */
export function conceptDueAt(concept: { due_at: string | null; created_at: string }, attempts: AttemptRow[]): string {
  const ordered = [...attempts].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const last = ordered.at(-1);
  if (!last) return concept.due_at ?? concept.created_at;
  if (!last.correct) return last.created_at;
  let streak = 0;
  for (let i = ordered.length - 1; i >= 0 && ordered[i]!.correct; i--) streak++;
  return new Date(Date.parse(last.created_at) + Math.min(60, 2 ** (streak - 1)) * DAY_MS).toISOString();
}

// ---------------------------------------------------------------------------
// Mental model cards

function bullet(row: StoredMemory) {
  return { text: row.content.length > 220 ? row.content.slice(0, 219).trimEnd() + "…" : row.content, cited_ids: [row.id] };
}

/** Rebuilds a card from live memories in its scope without calling a model. */
export function rebuildCard(card: CardRow, memories: StoredMemory[], now: number): NewCard {
  const live = memories
    .filter((m) => m.status === "active" && m.visibility === "visible")
    .sort((a, b) => briefingPriority(b, now) - briefingPriority(a, now));
  const pick = (predicate: (m: StoredMemory) => boolean, n: number) => live.filter(predicate).slice(0, n);
  const sections: CardSection[] =
    card.kind === "user_profile"
      ? [
          { heading: "Verified User Rules", bullets: pick((m) => m.is_user_rule, 6).map(bullet) },
          {
            heading: "Preferences & Personal Facts",
            bullets: pick((m) => ["preference", "personal-fact", "learning-preference"].includes(m.kind) && !m.is_user_rule, 6).map(bullet),
          },
        ]
      : [
          { heading: "Decisions", bullets: pick((m) => m.kind === "decision", 6).map(bullet) },
          { heading: "Gotchas & Procedures", bullets: pick((m) => m.kind === "gotcha" || m.kind === "procedure", 6).map(bullet) },
          { heading: "Open Loops", bullets: pick((m) => m.kind === "open-loop", 5).map(bullet) },
        ];
  const nonEmpty = sections.filter((s) => s.bullets.length);
  const cited = [...new Set(nonEmpty.flatMap((s) => s.bullets.flatMap((b) => b.cited_ids)))];
  const confidence = cited.length
    ? Math.round((live.filter((m) => cited.includes(m.id)).reduce((s, m) => s + m.confidence, 0) / cited.length) * 100) / 100
    : 0.5;
  return {
    id: card.id,
    workspace: card.workspace,
    project_id: card.project_id,
    kind: card.kind,
    title: card.title,
    markdown: "",
    cited_memory_ids: cited,
    card: {
      ...(card.card.subtitle ? { subtitle: card.card.subtitle } : {}),
      summary: `${live.length} active memories in scope; ${cited.length} cited below.`,
      sections: nonEmpty,
      confidence,
    },
  };
}
