import { computeRetrievability } from "@cortex/kernel";
import type { GraphEdge, GraphNode, MemoryRecord, SuppressionScope } from "@cortex/kernel";
import type {
  CardRow,
  ConflictRow,
  EdgeRow,
  EntityRow,
  EventRow,
  InstallRow,
  LedgerRow,
  ProjectRow,
  ProspectiveRow,
  ReviewRow,
  SourceRow,
  StoredMemory,
  SuppressionRow,
  VersionRow,
} from "./backend";
import type {
  AgentTokenView,
  ConflictAction,
  ConflictDetailView,
  ConflictView,
  DeletionLedgerView,
  EdgeView,
  EntityView,
  MemoryEventView,
  MemorySourceView,
  MemoryVersionView,
  MemoryView,
  MentalModelCardView,
  ProjectView,
  ReviewItemView,
  SuppressionView,
} from "./dto";

const DAY_MS = 86_400_000;

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function retrievabilityOf(
  row: Pick<MemoryRecord, "last_reinforced_at" | "valid_from" | "created_at" | "stability_days">,
  now: number,
): number {
  const anchor = Date.parse(row.last_reinforced_at ?? row.created_at ?? row.valid_from);
  return computeRetrievability(Math.max(0, now - anchor) / DAY_MS, row.stability_days);
}

export function scopeOf(row: Pick<MemoryRecord, "tenant_id" | "workspace" | "project_id" | "session_id" | "agent_kind" | "scope_kind">): SuppressionScope {
  return {
    tenant_id: row.tenant_id,
    workspace: row.workspace,
    project_id: row.project_id,
    session_id: row.session_id,
    agent_kind: row.agent_kind,
    scope_kind: row.scope_kind,
  };
}

export function toKernelMemory(row: StoredMemory): MemoryRecord {
  const { is_user_rule: _rule, has_embedding: _embedding, ...record } = row;
  return record;
}

export interface ViewContext {
  now: number;
  projectNames?: ReadonlyMap<string, string>;
  quotes?: ReadonlyMap<string, string>;
  prospective?: ReadonlyMap<string, ProspectiveRow>;
}

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;

export function toMemoryView(row: StoredMemory, view: ViewContext): MemoryView {
  const prospective = view.prospective?.get(row.id);
  const project = row.project_id ? view.projectNames?.get(row.project_id) : undefined;
  const quote = view.quotes?.get(row.id);
  return {
    id: row.id,
    content: row.content,
    context: row.context,
    scope: row.scope_kind,
    tier: row.tier,
    kind: row.kind,
    status: row.status,
    trust: row.trust_level,
    evidence_type: row.evidence_type,
    agent_kind: row.agent_kind ?? "human",
    ...(row.agent_install_id ? { install_id: row.agent_install_id } : {}),
    ...(row.project_id ? { project_id: row.project_id } : {}),
    ...(project ? { project_name: project } : {}),
    workspace: row.workspace,
    ...(row.slot_key ? { slot_key: row.slot_key } : {}),
    ...(row.subject ? { subject: row.subject } : {}),
    ...(row.attribute ? { attribute: row.attribute } : {}),
    ...(quote ? { quote } : {}),
    importance: row.importance,
    confidence: round(row.confidence, 3),
    pinned: row.pinned,
    is_user_rule: row.is_user_rule,
    version: row.version,
    fsrs_stability_days: round(row.stability_days, 2),
    fsrs_retrievability: round(retrievabilityOf(row, view.now), 3),
    valid_from: row.valid_from,
    valid_until: row.valid_until,
    recorded_at: row.recorded_at,
    updated_at: row.updated_at,
    superseded_by: row.superseded_by,
    ...(prospective
      ? {
          trigger_paths: prospective.trigger_paths,
          trigger_terms: prospective.trigger_terms,
          ...(prospective.handoff_to ? { handoff_to: prospective.handoff_to } : {}),
        }
      : {}),
  };
}

export function toVersionViews(versions: VersionRow[], events: EventRow[]): MemoryVersionView[] {
  return versions.map((v) => {
    const p = v.payload;
    const event = events.find((e) => e.payload.version === v.version);
    const reason = event?.payload.reason ?? event?.payload.note;
    return {
      version: v.version,
      content: typeof p.content === "string" ? p.content : "[erased]",
      valid_from: v.valid_from,
      valid_until: v.valid_until,
      recorded_at: v.recorded_at,
      superseded_by: typeof p.superseded_by === "string" ? p.superseded_by : null,
      ...(typeof reason === "string" ? { reason } : typeof p.status === "string" ? { reason: `Status ${p.status}` } : {}),
      changed_by: event ? actorOf(event) : typeof p.agent_kind === "string" ? p.agent_kind : "human",
    };
  });
}

function actorOf(event: EventRow): string {
  return typeof event.payload.agent_kind === "string" ? event.payload.agent_kind : event.principal_id;
}

export function toSourceView(source: SourceRow): MemorySourceView {
  return {
    id: source.id,
    quote: source.quote ?? "",
    ...(source.message_id ? { attestation: source.message_id } : {}),
    agent_kind: source.agent_kind ?? "human",
    ...(source.session_id ? { session_ref: source.session_id } : {}),
    captured_at: source.created_at,
  };
}

export function toEventView(event: EventRow): MemoryEventView {
  const note = event.payload.note ?? event.payload.reason ?? event.payload.signal;
  return {
    id: event.id,
    action: event.event_type,
    actor: actorOf(event),
    ...(typeof note === "string" ? { note } : {}),
    created_at: event.created_at,
  };
}

export function entityName(entity: Pick<EntityRow, "aliases" | "canonical_name">): string {
  return entity.aliases[0] ?? entity.canonical_name;
}

export function toEntityView(entity: EntityRow): EntityView {
  return {
    id: entity.id,
    name: entityName(entity),
    type: entity.type,
    description: entity.description,
    workspace: entity.workspace,
    ...(entity.project_id ? { project_id: entity.project_id } : {}),
    mention_count: entity.mention_count,
    cited_memory_ids: entity.cited_memory_ids,
  };
}

export function toGraphNode(entity: EntityRow): GraphNode {
  return {
    id: entity.id,
    name: entityName(entity),
    type: entity.type,
    description: entity.description,
    mention_count: entity.mention_count,
    workspace: entity.workspace,
    ...(entity.project_id ? { project_id: entity.project_id } : {}),
    cited_memory_ids: entity.cited_memory_ids,
  };
}

export function toEdgeView(edge: EdgeRow): EdgeView & GraphEdge {
  return {
    id: edge.id,
    source: edge.subject_id,
    target: edge.object_id,
    relation: edge.predicate,
    weight: edge.weight,
    memory_id: edge.evidence_memory_id,
  };
}

export function parseResolution(resolution: string | null): { action?: string; note?: string } {
  if (!resolution) return {};
  try {
    const parsed = JSON.parse(resolution) as { action?: unknown; note?: unknown };
    return {
      ...(typeof parsed.action === "string" ? { action: parsed.action } : {}),
      ...(typeof parsed.note === "string" ? { note: parsed.note } : {}),
    };
  } catch {
    return { note: resolution };
  }
}

const conflictActions: readonly string[] = ["keep_a", "keep_b", "keep_both", "merge"];

export function toConflictView(conflict: ConflictRow): ConflictView {
  const resolution = parseResolution(conflict.resolution);
  return {
    id: conflict.id,
    state: conflict.state,
    slot_key: conflict.slot_key,
    reason: conflict.reason,
    memory_a_id: conflict.memory_a_id,
    memory_b_id: conflict.memory_b_id,
    ...(resolution.action && conflictActions.includes(resolution.action)
      ? { resolution_action: resolution.action as ConflictAction }
      : {}),
    ...(resolution.note ? { resolution_note: resolution.note } : {}),
    ...(conflict.resolved_at ? { resolved_at: conflict.resolved_at } : {}),
    created_at: conflict.created_at,
  };
}

export function toConflictDetail(conflict: ConflictRow, a: MemoryView, b: MemoryView): ConflictDetailView {
  return { ...toConflictView(conflict), memory_a: a, memory_b: b };
}

export function toReviewView(review: ReviewRow, memory: StoredMemory, view: ViewContext): ReviewItemView {
  const project = memory.project_id ? view.projectNames?.get(memory.project_id) : undefined;
  const quote = view.quotes?.get(memory.id);
  return {
    id: review.id,
    state: review.state,
    memory_id: review.memory_id,
    content: review.proposed_content ?? memory.content,
    context: memory.context,
    kind: memory.kind,
    tier: memory.tier,
    agent_kind: memory.agent_kind ?? "human",
    trust: memory.trust_level,
    evidence_type: memory.evidence_type,
    from_scope: memory.scope_kind,
    target_scope: review.target_scope,
    review_reason: review.reason,
    ...(quote ? { quote } : {}),
    ...(project ? { project_name: project } : {}),
    workspace: memory.workspace,
    importance: memory.importance,
    confidence: round(memory.confidence, 3),
    created_at: review.created_at,
    ...(review.decision ? { decision: review.decision } : {}),
    ...(review.resolved_at ? { resolved_at: review.resolved_at } : {}),
    ...(review.resolution_note ? { resolution_note: review.resolution_note } : {}),
  };
}

export function renderCardMarkdown(card: Pick<CardRow, "title" | "card">): string {
  const lines = [`# ${card.title}`];
  if (card.card.subtitle) lines.push(`_${card.card.subtitle}_`);
  if (card.card.summary) lines.push("", card.card.summary);
  for (const section of card.card.sections ?? []) {
    lines.push("", `## ${section.heading}`);
    for (const bullet of section.bullets)
      lines.push(`- ${bullet.text}${bullet.cited_ids.length ? ` [${bullet.cited_ids.join(", ")}]` : ""}`);
  }
  return lines.join("\n");
}

export function toCardView(card: CardRow): MentalModelCardView {
  return {
    id: card.id,
    card_type: card.kind,
    title: card.title,
    ...(card.card.subtitle ? { subtitle: card.card.subtitle } : {}),
    workspace: card.workspace,
    ...(card.project_id ? { project_id: card.project_id } : {}),
    summary: card.card.summary ?? "",
    sections: card.card.sections ?? [],
    cited_memory_ids: card.cited_memory_ids,
    confidence: card.card.confidence ?? 0.5,
    version: card.version,
    updated_at: card.refreshed_at,
    markdown: card.markdown || renderCardMarkdown(card),
  };
}

export function toProjectView(project: ProjectRow, memoryCount?: number): ProjectView {
  return {
    id: project.id,
    slug: project.slug,
    name: project.name,
    workspace: project.workspace,
    ...(project.git_remote ? { git_remote: project.git_remote } : {}),
    isolated: project.isolated,
    ...(memoryCount !== undefined ? { memory_count: memoryCount } : {}),
    created_at: project.created_at,
  };
}

export function toTokenView(install: InstallRow, writeCount: number): AgentTokenView {
  return {
    id: install.id,
    label: install.label,
    agent_kind: install.agent_kind,
    machine_name: install.machine_name,
    trust_level: install.trust_level,
    max_write_scope: install.max_write_scope,
    allowed_workspaces: install.allowed_workspaces,
    token_prefix: install.token_prefix,
    last_seen_at: install.last_seen_at,
    write_count: writeCount,
    status: install.quarantined_at ? "quarantined" : install.revoked_at ? "revoked" : "active",
    created_at: install.created_at,
  };
}

export function toSuppressionViews(rows: SuppressionRow[]): SuppressionView[] {
  return rows
    .filter((s) => s.kind === "content")
    .map((s) => ({
      id: s.id,
      content_hash: s.value,
      shingle_count: s.shingles.length,
      scope: s.scope?.scope_kind ?? "global",
      deletion_generation: s.deletion_generation,
      reason: s.reason,
      created_at: s.created_at,
    }))
    .sort((a, b) => b.deletion_generation - a.deletion_generation);
}

/** One dashboard ledger entry per forget execution (receipt), newest first. */
export function groupLedger(rows: LedgerRow[]): DeletionLedgerView[] {
  const groups = new Map<string, DeletionLedgerView>();
  for (const row of rows) {
    const key = row.receipt_id ?? `gen_${row.generation}`;
    const entry = groups.get(key);
    if (entry) {
      entry.deleted_count++;
      entry.deletion_generation = Math.max(entry.deletion_generation, row.generation);
      entry.sources_purged &&= row.purged_at !== null;
    } else
      groups.set(key, {
        id: key,
        deletion_generation: row.generation,
        deleted_count: 1,
        sources_purged: row.purged_at !== null,
        reason: row.reason,
        actor: row.actor ?? "admin",
        created_at: row.created_at,
      });
  }
  return [...groups.values()].sort((a, b) => b.deletion_generation - a.deletion_generation);
}
