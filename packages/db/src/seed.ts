import { createHash } from "node:crypto";
import {
  computeInitialStability,
  computeProjectKey,
  contentHash,
  hashApiToken,
  hashedShingles,
  slotKey,
} from "@cortex/kernel";
import type { AgentKind, EvidenceType, MemoryKind, MemoryStatus, MemoryTier, ScopeKind, TrustLevel } from "@cortex/kernel";
import type { CardRow, SessionRow, StoredMemory } from "./backend";
import { rootCommitKey, vaultPath } from "./logic";
import type { MemoryState } from "./memory-store";
import { renderCardMarkdown, scopeOf } from "./views";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const id = (group: number, n: number) => `5eed0000-0000-4000-8000-${String(group * 1000 + n).padStart(12, "0")}`;

/** Deterministic tokens for the six preview installs (memory store only). */
export const PREVIEW_TOKENS: Readonly<Record<Exclude<AgentKind, "custom">, string>> = Object.fromEntries(
  (["claude-code", "codex", "cursor", "opencode", "gemini-cli", "antigravity"] as const).map((agent) => [
    agent,
    "ctx_" + createHash("sha256").update("cortex-preview:" + agent).digest("base64url").slice(0, 43),
  ]),
) as Record<Exclude<AgentKind, "custom">, string>;

export const PREVIEW_IDS = {
  projects: { cortex: id(1, 1), nexus: id(1, 2), vault: id(1, 3) },
  installs: {
    "claude-code": id(2, 1),
    codex: id(2, 2),
    cursor: id(2, 3),
    opencode: id(2, 4),
    "gemini-cli": id(2, 5),
    antigravity: id(2, 6),
  },
} as const;

interface MemorySpec {
  n: number;
  content: string;
  context: string;
  kind: MemoryKind;
  tier: MemoryTier;
  scope: ScopeKind;
  workspace: string;
  project?: string | null;
  agent?: Exclude<AgentKind, "custom"> | null;
  status?: MemoryStatus;
  evidence?: EvidenceType;
  subject?: string;
  attribute?: string;
  importance?: number;
  pinned?: boolean;
  rule?: boolean;
  ageDays: number;
  target?: ScopeKind;
  reason?: string;
  confidence?: number;
  strength?: number;
  lastReinforcedDays?: number;
  quote?: string;
}

export function seedPreviewData(state: MemoryState, options: { tenantId: string; now: number; secret: string }): void {
  const { tenantId, now, secret } = options;
  const at = (msAgo: number) => new Date(now - msAgo).toISOString();
  const { projects: P, installs: I } = PREVIEW_IDS;
  for (const ws of ["default", "personal", "work-acme"]) state.workspaces.add(`${tenantId}|${ws}`);

  const projects = [
    { id: P.cortex, workspace: "personal", slug: "cortex-mcp", name: "Cortex MCP", remote: "github.com/kaivalya/cortex-mcp", isolated: false, age: 45 },
    { id: P.nexus, workspace: "work-acme", slug: "nexus-gateway", name: "Nexus API Gateway", remote: "github.com/acme/nexus-gateway", isolated: false, age: 90 },
    { id: P.vault, workspace: "personal", slug: "obsidian-bridge", name: "Obsidian Vault Bridge", remote: "github.com/kaivalya/obsidian-bridge", isolated: true, age: 21 },
  ];
  for (const p of projects) {
    state.projects.set(p.id, {
      id: p.id,
      tenant_id: tenantId,
      workspace: p.workspace,
      slug: p.slug,
      name: p.name,
      project_key: computeProjectKey(secret, p.remote),
      isolated: p.isolated,
      git_remote: p.remote,
      created_at: at(p.age * DAY),
    });
    state.aliases.push({ tenant_id: tenantId, workspace: p.workspace, project_id: p.id, alias: rootCommitKey(secret, createHash("sha1").update(p.slug).digest("hex")) });
  }

  const installs: Array<[Exclude<AgentKind, "custom">, string, string, TrustLevel, ScopeKind, string[], number, number]> = [
    ["claude-code", "Claude Code — MacBook Pro", "kaivalya-mbp-m4", "user_stated_verified", "workspace", ["personal", "work-acme"], 40, 6 / 60],
    ["codex", "Codex CLI — Windows Workstation", "kaivalya-win11-desk", "observed", "workspace", ["personal", "work-acme"], 38, 0.4],
    ["cursor", "Cursor — Windows Workstation", "kaivalya-win11-desk", "inferred", "project", ["personal", "work-acme"], 30, 1.5],
    ["opencode", "OpenCode — Linux Box", "kaivalya-fedora", "observed", "project", ["personal"], 25, 26],
    ["gemini-cli", "Gemini CLI — MacBook Pro", "kaivalya-mbp-m4", "inferred", "project", ["personal", "work-acme"], 18, 5],
    ["antigravity", "Antigravity — Windows Workstation", "kaivalya-win11-desk", "inferred", "project", ["personal"], 12, 3],
  ];
  for (const [agent, label, machine, trust, maxScope, workspaces, age, seenHours] of installs) {
    const token = PREVIEW_TOKENS[agent];
    state.installs.set(I[agent], {
      id: I[agent],
      tenant_id: tenantId,
      label,
      machine_name: machine,
      agent_kind: agent,
      trust_level: trust,
      max_write_scope: maxScope,
      allowed_workspaces: workspaces,
      token_hash: hashApiToken(token),
      token_prefix: token.slice(0, 12),
      last_seen_at: at(seenHours * HOUR),
      revoked_at: null,
      quarantined_at: null,
      created_at: at(age * DAY),
    });
  }
  const trustOf = (agent: Exclude<AgentKind, "custom">) => state.installs.get(I[agent])!.trust_level;

  const sessions = new Map<string, string>();
  const sessionFor = (agent: Exclude<AgentKind, "custom">, project: string, ageDays: number) => {
    const key = `${agent}|${project}`;
    const existing = sessions.get(key);
    if (existing) return existing;
    const p = state.projects.get(project)!;
    const session: SessionRow = {
      id: id(3, sessions.size + 1),
      tenant_id: tenantId,
      workspace: p.workspace,
      project_id: project,
      principal_id: I[agent],
      agent_install_id: I[agent],
      client_session_ref: `${agent}-preview`,
      created_at: at(ageDays * DAY + HOUR),
    };
    state.sessions.set(session.id, session);
    sessions.set(key, session.id);
    return session.id;
  };

  const memories = new Map<number, StoredMemory>();
  const addMemory = (spec: MemorySpec): StoredMemory => {
    const agent = spec.agent ?? null;
    const project = spec.project ?? null;
    const human = agent === null;
    const trust: TrustLevel = human ? "human" : trustOf(agent);
    const importance = spec.importance ?? 6;
    const created = at(spec.ageDays * DAY);
    const row: StoredMemory = {
      id: id(4, spec.n),
      tenant_id: tenantId,
      workspace: spec.workspace,
      project_id: project,
      session_id: human || !project ? null : sessionFor(agent, project, spec.ageDays),
      agent_kind: agent,
      scope_kind: spec.scope,
      agent_install_id: human ? null : I[agent],
      tier: spec.tier,
      kind: spec.kind,
      status: spec.status ?? "active",
      trust_level: trust,
      evidence_type: spec.evidence ?? (human ? "explicit" : "agent_report"),
      visibility: "visible",
      content: spec.content,
      context: spec.context,
      content_hash: contentHash(spec.content),
      slot_key: slotKey(spec.kind, spec.subject, spec.attribute, {}),
      subject: spec.subject ?? null,
      attribute: spec.attribute ?? null,
      qualifiers: {},
      importance,
      confidence: spec.confidence ?? (human ? 1 : 0.85),
      pinned: spec.pinned ?? false,
      strength: spec.strength ?? 0.6,
      stability_days: computeInitialStability({ kind: spec.kind, importance }) * (spec.pinned ? 4 : 1.5),
      retrieval_count: spec.lastReinforcedDays !== undefined ? 3 : 0,
      reinforcement_count: spec.lastReinforcedDays !== undefined ? 2 : 0,
      last_reinforced_at: spec.lastReinforcedDays !== undefined ? at(spec.lastReinforcedDays * DAY) : null,
      valid_from: created,
      valid_until: null,
      recorded_at: created,
      invalidated_at: null,
      version: 1,
      supersedes_id: null,
      superseded_by: null,
      target_scope: spec.target ?? null,
      review_reason: spec.reason ?? null,
      expires_at: null,
      applies_to_agents: [],
      deletion_generation: 0,
      created_at: created,
      updated_at: created,
      is_user_rule: spec.rule ?? false,
      has_embedding: false,
    };
    memories.set(spec.n, row);
    if (spec.quote && row.project_id)
      state.sources.push({
        id: id(10, spec.n),
        tenant_id: tenantId,
        memory_id: row.id,
        workspace: row.workspace,
        project_id: row.project_id,
        session_id: row.session_id,
        agent_kind: row.agent_kind,
        scope_kind: row.session_id ? "session" : "project",
        quote: spec.quote,
        quote_attested: human,
        file_path: null,
        commit_sha: null,
        message_id: null,
        created_at: created,
      });
    return row;
  };

  const base: MemorySpec[] = [
    { n: 1, content: "Always use Bun as the package manager and TypeScript runner across personal monorepos; never commit npm or yarn lockfiles.", context: "Global developer toolchain rule confirmed by the user across Claude Code and Cursor sessions.", kind: "preference", tier: "procedural", scope: "global", workspace: "personal", subject: "toolchain", attribute: "package_manager", importance: 10, pinned: true, rule: true, ageDays: 60, lastReinforcedDays: 2, quote: "Use bun everywhere in my personal repos, never generate package-lock.json." },
    { n: 2, content: "Control-plane dashboards are dark-first with a working light mode, Linear/Raycast clarity and no decorative gradients.", context: "Global UI preference stated by the user while reviewing the Cortex observatory.", kind: "preference", tier: "semantic", scope: "global", workspace: "personal", subject: "ui", attribute: "theme", importance: 8, pinned: true, rule: true, ageDays: 33, lastReinforcedDays: 4 },
    { n: 3, content: "The MCP endpoint uses stateless Streamable HTTP (2026-07-28) with no Mcp-Session-Id, so Tailscale Funnel reconnects never lose state.", context: "Architecture decision for the Cortex MCP transport layer in packages/server.", kind: "decision", tier: "semantic", scope: "project", workspace: "personal", project: P.cortex, agent: "claude-code", subject: "cortex", attribute: "mcp_transport", importance: 9, ageDays: 18, lastReinforcedDays: 1, quote: "Keep /mcp completely stateless: no Mcp-Session-Id, no Roots, no Sampling." },
    { n: 4, content: "memory_recall lookup and recent modes never call an LLM; passive impressions earn zero reinforcement credit.", context: "Latency and cost invariant for recall in packages/kernel and packages/db.", kind: "decision", tier: "semantic", scope: "project", workspace: "personal", project: P.cortex, agent: "codex", subject: "cortex", attribute: "recall_llm_invariant", importance: 9, ageDays: 14, lastReinforcedDays: 3 },
    { n: 5, content: "OpenCode needs codemode set to false in opencode.json, otherwise the five Cortex memory tools are hidden behind code-mode execution.", context: "Cross-harness adapter gotcha found while configuring OpenCode against Cortex MCP.", kind: "gotcha", tier: "procedural", scope: "workspace", workspace: "personal", project: P.cortex, agent: "opencode", evidence: "tool", subject: "opencode", attribute: "codemode_flag", importance: 8, ageDays: 9, quote: "Verified: setting codemode false immediately exposes memory_context through memory_revise." },
    { n: 6, content: "Forget is two-clock: tombstone and suppress inside the request transaction, then let the worker purge derived copies fenced by deletion_generation.", context: "Procedure for implementing hard erasure in Cortex MCP storage and worker.", kind: "procedure", tier: "procedural", scope: "project", workspace: "personal", project: P.cortex, agent: "claude-code", importance: 8, ageDays: 11 },
    { n: 7, content: "Cursor reads remote MCP servers from .cursor/mcp.json and needs a Bearer header per install token.", context: "Cursor adapter setup detail for connecting to Cortex MCP over HTTP.", kind: "gotcha", tier: "procedural", scope: "project", workspace: "personal", project: P.cortex, agent: "cursor", importance: 6, ageDays: 7 },
    { n: 8, content: "Gemini CLI expects httpUrl rather than url for Streamable HTTP servers in settings.json.", context: "Gemini CLI adapter configuration gotcha for Cortex MCP.", kind: "gotcha", tier: "procedural", scope: "project", workspace: "personal", project: P.cortex, agent: "gemini-cli", importance: 6, ageDays: 6 },
    { n: 9, content: "Antigravity stop hooks must exit early when continuationActive is true to avoid recursive wrap-ups.", context: "Antigravity hook loop-prevention gotcha in packages/adapters.", kind: "gotcha", tier: "procedural", scope: "project", workspace: "personal", project: P.cortex, agent: "antigravity", importance: 7, ageDays: 5 },
    { n: 10, content: "Nexus rate limiting uses Redis Lua sliding windows with a 100ms cross-region clock grace.", context: "Core runtime behavior of the Nexus API Gateway rate limiter.", kind: "decision", tier: "semantic", scope: "project", workspace: "work-acme", project: P.nexus, agent: "codex", subject: "nexus", attribute: "rate_limiter", importance: 8, ageDays: 20 },
    { n: 11, content: "Work-acme services use pnpm with Node 22 LTS for CI compatibility, shadowing the personal Bun rule.", context: "Workspace engineering standard for all work-acme repositories.", kind: "preference", tier: "procedural", scope: "workspace", workspace: "work-acme", subject: "toolchain", attribute: "package_manager_acme", importance: 9, pinned: true, rule: true, ageDays: 50 },
    { n: 12, content: "Wired the dashboard Forget & Audit view to /api/v1/suppressions and verified ledger grouping by receipt.", context: "Session wrap-up recorded by cursor on branch feat/forget-audit.", kind: "event", tier: "episodic", scope: "project", workspace: "personal", project: P.cortex, agent: "cursor", importance: 4, ageDays: 1 },
    { n: 13, content: "Add a restore-verification test for /api/v1/suppressions/replay covering near-duplicate shingles.", context: "Next step recorded during session wrap-up for the suppression ledger.", kind: "open-loop", tier: "prospective", scope: "project", workspace: "personal", project: P.cortex, agent: "claude-code", importance: 7, ageDays: 0.2 },
    { n: 14, content: "Migration 004 adds definer helpers for scoped forget and suppression checks; RLS tests are being extended.", context: "Current task state for the storage layer work in packages/db.", kind: "task-state", tier: "working", scope: "project", workspace: "personal", project: P.cortex, agent: "codex", importance: 5, ageDays: 0.1 },
    { n: 15, content: "Early prototype stored memories in a single JSON file per workspace.", context: "Historical storage decision from the first Cortex prototype.", kind: "decision", tier: "semantic", scope: "project", workspace: "personal", project: P.cortex, agent: "claude-code", status: "dormant", importance: 3, ageDays: 44, strength: 0.15 },
    { n: 16, content: "Cortex embeds memories with nomic-embed-text-v1.5 running locally.", context: "Embedding model choice for Cortex MCP recall.", kind: "decision", tier: "semantic", scope: "project", workspace: "personal", project: P.cortex, agent: "gemini-cli", subject: "cortex", attribute: "embedding_model", importance: 7, ageDays: 30 },
    { n: 17, content: "Cortex embeds memories with text-embedding-3-small at 1024 dimensions to match halfvec(1024).", context: "Embedding model choice for Cortex MCP recall.", kind: "decision", tier: "semantic", scope: "project", workspace: "personal", project: P.cortex, subject: "cortex", attribute: "embedding_model", importance: 8, ageDays: 10 },
    { n: 18, content: "The user prefers concise PR descriptions with bulleted test evidence and no marketing adjectives.", context: "Inferred preference observed across Cursor and Claude Code PR wrap-ups.", kind: "preference", tier: "semantic", scope: "session", workspace: "personal", project: P.cortex, agent: "cursor", status: "pending_review", target: "global", reason: "Shared scope requires review. preference requires human review", importance: 7, ageDays: 0.125, confidence: 0.84, quote: "Keep the PR summary tight: just what changed and the exact test output." },
    { n: 19, content: "All work-acme HTTP routes emit X-Request-ID and structured JSON logs via pino.", context: "Workspace standard proposed by Codex CLI during the Nexus Gateway refactor.", kind: "procedure", tier: "procedural", scope: "session", workspace: "work-acme", project: P.nexus, agent: "codex", status: "pending_review", target: "workspace", reason: "Shared scope requires review", evidence: "source", importance: 8, ageDays: 0.2, confidence: 0.89 },
    { n: 20, content: "Nexus staging deploys to AWS ECS Fargate in us-east-1.", context: "Deployment target for the Nexus API Gateway staging environment.", kind: "fact", tier: "semantic", scope: "project", workspace: "work-acme", project: P.nexus, agent: "claude-code", subject: "nexus", attribute: "staging_target", importance: 7, ageDays: 12 },
    { n: 21, content: "Nexus staging now deploys to Fly.io in the iad region after the blue/green migration.", context: "Deployment target for the Nexus API Gateway staging environment.", kind: "fact", tier: "semantic", scope: "project", workspace: "work-acme", project: P.nexus, agent: "codex", subject: "nexus", attribute: "staging_target", importance: 7, ageDays: 0.35 },
    { n: 22, content: "The vault bridge writes read-only notes to 90-Memory/ in a squashed orphan commit so git history never keeps forgotten text.", context: "Export design for the isolated Obsidian Vault Bridge project.", kind: "decision", tier: "semantic", scope: "project", workspace: "personal", project: P.vault, agent: "claude-code", importance: 8, ageDays: 15 },
    { n: 23, content: "On this machine Claude Code needs NODE_OPTIONS=--max-old-space-size=8192 for the dashboard build.", context: "Harness-specific quirk for the Claude Code install on the MacBook.", kind: "gotcha", tier: "procedural", scope: "agent_private", workspace: "personal", project: P.cortex, agent: "claude-code", importance: 4, ageDays: 3 },
  ];
  for (const spec of base) addMemory(spec);

  // Bi-temporal history: #3 was corrected in place, #16 was superseded by #17.
  const versions: Array<{ row: StoredMemory; content: string; version: number; recordedDaysAgo: number; status?: MemoryStatus }> = [];
  const m3 = memories.get(3)!;
  versions.push({ row: m3, content: "The MCP endpoint uses SSE sessions with a per-client session map.", version: 1, recordedDaysAgo: 18 });
  Object.assign(m3, { version: 2, recorded_at: at(5 * DAY), updated_at: at(5 * DAY) });
  const m16 = memories.get(16)!;
  const m17 = memories.get(17)!;
  versions.push({ row: m16, content: m16.content, version: 1, recordedDaysAgo: 30 });
  Object.assign(m16, { status: "superseded", version: 2, superseded_by: m17.id, valid_until: m17.valid_from, recorded_at: m17.created_at, updated_at: m17.created_at });
  Object.assign(m17, { supersedes_id: m16.id });

  // Forgotten rows: content is gone, only hashes, shingles and the ledger remain.
  const forgotten = [
    { n: 24, text: "The staging database password for nexus is stored in the team 1Password vault under nexus-staging.", ws: "work-acme", project: P.nexus, agent: "codex" as const, days: 6, reason: "Credential reference removed at user request" },
    { n: 25, text: "Kaivalya's home address is used for hardware deliveries of the build server.", ws: "personal", project: P.cortex, agent: "claude-code" as const, days: 2, reason: "Personal data erasure request" },
  ];
  for (const [i, f] of forgotten.entries()) {
    const row = addMemory({ n: f.n, content: f.text, context: "Erased content", kind: "fact", tier: "semantic", scope: "project", workspace: f.ws, project: f.project, agent: f.agent, ageDays: f.days + 3 });
    const generation = i + 1;
    const scope = scopeOf(row);
    const shingles = [...hashedShingles(f.text)].sort();
    state.ledgerSequence = generation;
    state.ledger.push({ tenant_id: tenantId, generation, target_memory_id: row.id, content_hash: row.content_hash, shingles, scope, reason: f.reason, purged_at: at(f.days * DAY), created_at: at(f.days * DAY), receipt_id: id(11, generation), actor: "admin" });
    state.suppressions.push(
      { id: id(12, generation * 2 - 1), tenant_id: tenantId, kind: "content", value: row.content_hash, shingles, scope, reason: f.reason, deletion_generation: generation, created_at: at(f.days * DAY) },
      { id: id(12, generation * 2), tenant_id: tenantId, kind: "memory", value: row.id, shingles: [], scope, reason: f.reason, deletion_generation: generation, created_at: at(f.days * DAY) },
    );
    Object.assign(row, { status: "forgotten", content: "[forgotten]", context: "", subject: null, attribute: null, slot_key: null, deletion_generation: generation, version: 2, recorded_at: at(f.days * DAY), updated_at: at(f.days * DAY) });
    state.outbox.push({ id: id(13, generation), tenant_id: tenantId, memory_id: row.id, operation: "delete", path: vaultPath(row), processed_at: at(f.days * DAY - HOUR), created_at: at(f.days * DAY) });
  }

  for (const row of memories.values()) {
    state.memories.set(row.id, row);
    const history = versions.filter((v) => v.row === row);
    for (const v of history)
      state.versions.push({ tenant_id: tenantId, memory_id: row.id, version: v.version, snapshot: { status: v.status ?? "active", content_hash: contentHash(v.content) }, payload: { ...structuredClone(row), content: v.content, version: v.version, status: v.status ?? "active", superseded_by: null, valid_until: null }, valid_from: row.valid_from, valid_until: null, recorded_at: at(v.recordedDaysAgo * DAY), invalidated_at: null });
    if (!history.length && row.version === 2)
      state.versions.push({ tenant_id: tenantId, memory_id: row.id, version: 1, snapshot: { status: "active", content_hash: row.content_hash }, payload: null, valid_from: row.valid_from, valid_until: null, recorded_at: row.created_at, invalidated_at: null });
    const { has_embedding: _h, ...payload } = row;
    state.versions.push({ tenant_id: tenantId, memory_id: row.id, version: row.version, snapshot: { status: row.status, content_hash: row.content_hash }, payload: row.status === "forgotten" ? null : structuredClone(payload), valid_from: row.valid_from, valid_until: row.valid_until, recorded_at: row.recorded_at, invalidated_at: null });
    state.events.push({ id: id(14, state.events.length + 1), tenant_id: tenantId, memory_id: row.id, event_type: "created", principal_id: row.agent_install_id ?? "admin", payload: { version: 1, agent_kind: row.agent_kind ?? "human" }, created_at: row.created_at });
  }
  state.events.push({ id: id(14, 900), tenant_id: tenantId, memory_id: m3.id, event_type: "corrected", principal_id: I["claude-code"], payload: { version: 2, reason: "Transport moved to stateless Streamable HTTP", agent_kind: "claude-code" }, created_at: at(5 * DAY) });

  state.prospective.push(
    { id: id(15, 1), tenant_id: tenantId, memory_id: memories.get(13)!.id, handoff_to: "codex", trigger_paths: ["packages/db/"], trigger_terms: ["suppression", "replay", "restore"], due_at: null, resolved_at: null },
    { id: id(15, 2), tenant_id: tenantId, memory_id: memories.get(14)!.id, handoff_to: null, trigger_paths: ["packages/db/migrations/"], trigger_terms: ["migration", "rls"], due_at: null, resolved_at: null },
  );

  const review = (n: number, memory: number, state_: "open" | "resolved", hoursAgo: number, extra: Partial<MemoryState["reviews"][number]> = {}) => {
    const m = memories.get(memory)!;
    state.reviews.push({ id: id(8, n), tenant_id: tenantId, memory_id: m.id, reason: m.review_reason ?? "Promoted verified adapter gotcha to workspace scope", state: state_, target_scope: m.target_scope ?? m.scope_kind, proposed_content: m.content, resolved_by: null, resolved_at: null, created_at: at(hoursAgo * HOUR), decision: null, resolution_note: null, ...extra });
  };
  review(1, 18, "open", 3);
  review(2, 19, "open", 5);
  review(3, 5, "resolved", 9 * 24, { decision: "approve", resolved_by: "admin", resolved_at: at(9 * DAY), resolution_note: "Confirmed in OpenCode 1.4" });
  Object.assign(memories.get(5)!, { trust_level: "user_stated_verified" });

  state.conflicts.push({ id: id(9, 1), tenant_id: tenantId, memory_a_id: memories.get(20)!.id, memory_b_id: memories.get(21)!.id, slot_key: memories.get(20)!.slot_key!, reason: "Contradicting values recorded for nexus.staging_target (AWS ECS Fargate vs Fly.io iad)", state: "open", resolution: null, resolved_by: null, resolved_at: null, created_at: at(8 * HOUR) });

  const entities: Array<[number, string, string, string, string | null, string, number[]]> = [
    [1, "Kaivalya", "person", "personal", null, "Primary human operator across personal and work-acme workspaces.", [1, 2, 11]],
    [2, "Cortex MCP", "project", "personal", P.cortex, "Cross-agent memory control plane with bi-temporal history and FSRS decay.", [3, 4, 6, 17]],
    [3, "Nexus Gateway", "project", "work-acme", P.nexus, "Acme edge API gateway handling multi-region rate limiting.", [10, 20, 21]],
    [4, "Bun", "tool", "personal", null, "Preferred package manager and TypeScript runtime for personal monorepos.", [1]],
    [5, "Redis", "service", "work-acme", P.nexus, "Sliding-window rate limiter store for Nexus Gateway.", [10]],
    [6, "Fly.io", "service", "work-acme", P.nexus, "Blue/green container target proposed for Nexus staging.", [21]],
    [7, "Streamable HTTP", "decision", "personal", P.cortex, "Stateless MCP transport without sticky sessions.", [3]],
    [8, "Suppression Ledger", "concept", "personal", P.cortex, "Hash and shingle ledger that blocks forgotten memories across restores.", [6, 13]],
    [9, "OpenCode", "tool", "personal", null, "Terminal coding agent that needs codemode false.", [5]],
    [10, "Embedding Model", "concept", "personal", P.cortex, "Dense retrieval channel model choice.", [17]],
  ];
  for (const [n, name, type, ws, project, description, cites] of entities) {
    state.entities.set(id(5, n), { id: id(5, n), tenant_id: tenantId, workspace: ws, project_id: project, canonical_name: name.toLowerCase(), type, aliases: [name], description, created_at: at(40 * DAY) });
    for (const c of cites) state.memoryEntities.push({ tenant_id: tenantId, memory_id: memories.get(c)!.id, entity_id: id(5, n) });
  }
  const edges: Array<[number, number, string, number, number, number]> = [
    [1, 1, "authored", 2, 3, 3],
    [2, 1, "prefers", 4, 3, 1],
    [3, 2, "uses", 4, 2, 1],
    [4, 2, "decided", 7, 3, 3],
    [5, 2, "uses", 8, 2, 6],
    [6, 3, "depends_on", 5, 3, 10],
    [7, 3, "uses", 6, 2, 21],
    [8, 9, "uses", 2, 2, 5],
    [9, 2, "uses", 10, 2, 17],
    [10, 1, "authored", 3, 2, 11],
  ];
  for (const [n, s, predicate, o, weight, evidence] of edges)
    state.edges.push({ id: id(6, n), tenant_id: tenantId, subject_id: id(5, s), predicate, object_id: id(5, o), weight, confidence: 0.8, valid_from: at(30 * DAY), valid_until: null, evidence_memory_id: memories.get(evidence)!.id });

  const card = (n: number, kind: CardRow["kind"], title: string, ws: string, project: string | null, subtitle: string, summary: string, sections: Array<[string, Array<[string, number[]]>]>, confidence: number, version: number, hoursAgo: number) => {
    const body = { subtitle, summary, confidence, sections: sections.map(([heading, bullets]) => ({ heading, bullets: bullets.map(([text, refs]) => ({ text, cited_ids: refs.map((r) => memories.get(r)!.id) })) })) };
    const row: CardRow = { id: id(7, n), tenant_id: tenantId, workspace: ws, project_id: project, kind, title, markdown: "", cited_memory_ids: [...new Set(sections.flatMap(([, b]) => b.flatMap(([, refs]) => refs.map((r) => memories.get(r)!.id))))], refreshed_at: at(hoursAgo * HOUR), version, card: body };
    row.markdown = renderCardMarkdown(row);
    state.cards.set(row.id, row);
  };
  card(1, "user_profile", "Operator Profile — Kaivalya", "personal", null, "Global identity, toolchain & review preferences",
    "Systems-focused developer running six AI coding harnesses across Windows and macOS, biased toward local-first tooling and verifiable provenance.",
    [["Verified User Rules", [["Personal monorepos standardize on Bun; never emit npm or yarn lockfiles.", [1]], ["Dashboards are dark-first with a working light mode.", [2]]]], ["Cross-Harness Habits", [["OpenCode runs with codemode false so the memory tools stay visible.", [5]]]]],
    0.97, 8, 2);
  card(2, "project_brief", "Project State Brief — Cortex MCP", "personal", P.cortex, "Workspace: personal · Active sprint",
    "Stateless Streamable HTTP MCP server on PostgreSQL 17 with zero-LLM lookup recall; current focus is suppression replay verification.",
    [["Locked Architecture Invariants", [["Stateless Streamable HTTP replaces SSE session maps.", [3]], ["Lookup and recent recall never call an LLM.", [4]], ["Embeddings use text-embedding-3-small at 1024 dimensions.", [17]]]], ["Active Risks & Handoffs", [["Restore-verification tests for suppression replay are handed to Codex.", [13]], ["Forget remains two-clock with generation fencing.", [6]]]]],
    0.94, 12, 0.7);

  const activity: Array<[string, string, string, string | null, number, number | null]> = [
    ["save", "codex", "Saved 2 memories", "1 pending review", 0.5, 21],
    ["wrap", "cursor", "Session wrap: 1 stored, 0 open loops", "reinforced=2 flagged=0", 1, 12],
    ["save", "cursor", "Saved 1 memory", "1 pending review", 3, 18],
    ["consolidation", "human", "Sleep consolidation merged 3 duplicates, decayed 4, linked 2 entities", "conflicts=1 · duration=640ms", 0.63, null],
    ["review_approved", "human", "Approved OpenCode gotcha into workspace scope (+1 telemetry pair)", "Confirmed in OpenCode 1.4", 9 * 24, 5],
    ["forget", "human", "Forgot 1 record(s) [gen #2]", "Sources purged · Personal data erasure request", 2 * 24, null],
    ["token_minted", "antigravity", "Minted install token for Antigravity — Windows Workstation", "machine=kaivalya-win11-desk · max_scope=project", 12 * 24, null],
    ["wrap", "claude-code", "Session wrap: 2 stored, 1 open loops", "reinforced=1 flagged=0", 5, 13],
  ];
  for (const [i, [type, agent, summary, detail, hoursAgo, memory]] of activity.entries())
    state.activity.push({ id: id(16, i + 1), tenant_id: tenantId, principal_id: "seed", type, agent_kind: agent as AgentKind | "human", summary, ...(detail ? { detail } : {}), ...(memory ? { memory_id: memories.get(memory)!.id } : {}), created_at: at(hoursAgo * HOUR) });

  state.telemetry.push(
    { id: id(17, 1), tenant_id: tenantId, created_at: at(9 * DAY), task_type: "review_resolution", input_payload: { memory_id: memories.get(5)!.id, reason: "Shared scope requires review" }, proposed_output: { status: "active", scope: "workspace" }, human_action: "approve", final_output: { status: "active", scope: "workspace" } },
    { id: id(17, 2), tenant_id: tenantId, created_at: at(4 * DAY), task_type: "conflict_resolution", input_payload: { memory_ids: [memories.get(16)!.id, memories.get(17)!.id] }, proposed_output: { action: "keep_b" }, human_action: "keep_b", final_output: { action: "keep_b" } },
  );
  state.operations.push(
    { id: id(18, 1), tenant_id: tenantId, model: "text-embedding-3-small", status: "settled", reserved_cost_usd: 0, reserved_tokens: 0, cost_usd: 0.0012, input_tokens: 41_000, output_tokens: 0, created_at: at(2 * HOUR), settled_at: at(2 * HOUR) },
    { id: id(18, 2), tenant_id: tenantId, model: "gpt-5-nano", status: "settled", reserved_cost_usd: 0, reserved_tokens: 0, cost_usd: 0.0388, input_tokens: 6_000, output_tokens: 1_200, created_at: at(HOUR), settled_at: at(HOUR) },
  );
  for (const [n, kind, payload] of [[1, "embed_memories", { limit: 64 }], [2, "refresh_card", { card_id: id(7, 2) }]] as const)
    state.jobs.set(id(19, n), { id: id(19, n), tenant_id: tenantId, kind, payload: { ...payload }, state: "queued", attempts: 0, available_at: at(10 * 60_000), locked_at: null, locked_by: null, last_error: null, deletion_generation_at_enqueue: 2, created_at: at(10 * 60_000), finished_at: null });
  state.settings.set(tenantId, { settings: {}, worker_state: { last_consolidation_at: at(38 * 60_000) } });
}
