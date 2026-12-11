import type {
  ActivityEvent,
  AgentTokenSummary,
  ConflictDetail,
  ConsolidationResult,
  CreateHumanMemoryPayload,
  CreateProjectPayload,
  DeletionLedgerEntry,
  DeletionReceipt,
  GraphEdge,
  GraphNode,
  MemoryDetailResponse,
  MemoryEvent,
  MemoryPatch,
  MemoryQueryParams,
  MemoryRecord,
  MemorySource,
  MemoryVersion,
  MentalModelCard,
  MintTokenPayload,
  MintTokenResponse,
  OverviewResponse,
  ProjectRecord,
  ReplayVerificationResult,
  ReviewQueueItem,
  ScopeKind,
  SettingsResponse,
  SuppressionRecord,
  SuppressionsResponse,
} from "../types"

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString()
const daysAgo = (d: number) => new Date(Date.now() - d * 86400_000).toISOString()
const minsAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

function sha256HexStub(input: string): string {
  let h1 = 0xdeadbeef ^ input.length
  let h2 = 0x41c6ce57 ^ input.length
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  const part = (n: number) => (n >>> 0).toString(16).padStart(8, "0")
  return `${part(h1)}${part(h2)}${part(h1 ^ h2)}${part(h1 + h2)}${part(h2 * 3)}${part(h1 * 5)}${part(h1 ^ 0x9e3779b9)}${part(h2 ^ 0x85ebca6b)}`
}

class InteractivePreviewStore {
  private memories: MemoryRecord[] = []
  private versionsByMemory = new Map<string, MemoryVersion[]>()
  private sourcesByMemory = new Map<string, MemorySource[]>()
  private eventsByMemory = new Map<string, MemoryEvent[]>()
  private reviews: ReviewQueueItem[] = []
  private conflicts: ConflictDetail[] = []
  private nodes: GraphNode[] = []
  private edges: GraphEdge[] = []
  private cards: MentalModelCard[] = []
  private projects: ProjectRecord[] = []
  private tokens: AgentTokenSummary[] = []
  private suppressions: SuppressionRecord[] = []
  private ledger: DeletionLedgerEntry[] = []
  private deletionGeneration = 14
  private activity: ActivityEvent[] = []
  private settings: SettingsResponse = {
    daily_cost_cap_usd: 0.5,
    daily_token_cap: 350_000,
    llm_model: "gpt-5-nano",
    synthesis_model: "gpt-5-mini",
    embedding_model: "text-embedding-3-small",
    reranker_mode: "hybrid",
    vault_sync_enabled: true,
    public_oauth_enabled: false,
    telemetry_count: 47,
  }
  private spend = {
    today_usd: 0.04,
    today_tokens: 48_200,
  }
  private worker = {
    last_consolidation_at: minsAgo(38),
    running: false,
    queue_depth: 6,
  }
  private idCounter = 200

  constructor() {
    this.seed()
  }

  private nextId(prefix: string): string {
    this.idCounter += 1
    return `${prefix}_${this.idCounter.toString(36).padStart(4, "0")}`
  }

  private pushActivity(ev: Omit<ActivityEvent, "id" | "created_at">) {
    this.activity.unshift({
      ...ev,
      id: this.nextId("act"),
      created_at: new Date().toISOString(),
    })
    if (this.activity.length > 40) this.activity.pop()
  }

  private seed() {
    this.projects = [
      {
        id: "proj_cortex",
        slug: "cortex-mcp",
        name: "Engram MCP",
        workspace: "personal",
        git_remote: "git@github.com:kaivalya/cortex-mcp.git",
        isolated: false,
        memory_count: 11,
        created_at: daysAgo(45),
      },
      {
        id: "proj_nexus",
        slug: "nexus-gateway",
        name: "Nexus API Gateway",
        workspace: "work-acme",
        git_remote: "git@github.com:acme/nexus-gateway.git",
        isolated: false,
        memory_count: 6,
        created_at: daysAgo(90),
      },
      {
        id: "proj_vault",
        slug: "obsidian-bridge",
        name: "Obsidian Vault Bridge",
        workspace: "personal",
        git_remote: "git@github.com:kaivalya/obsidian-bridge.git",
        isolated: true,
        memory_count: 3,
        created_at: daysAgo(21),
      },
    ]

    this.memories = [
      {
        id: "mem_01a",
        content:
          "Always use Bun as the package manager and TypeScript runner across personal monorepos; avoid npm/yarn lockfiles.",
        context:
          "Global developer toolchain rule confirmed by user across Claude Code and Cursor sessions.",
        scope: "global",
        tier: "procedural",
        kind: "preference",
        status: "active",
        trust: "human",
        evidence_type: "explicit",
        agent_kind: "human",
        workspace: "personal",
        slot_key: "toolchain.package_manager",
        subject: "toolchain",
        attribute: "package_manager",
        quote: "Use bun everywhere in my personal repos, never generate package-lock.json.",
        importance: 10,
        confidence: 1.0,
        pinned: true,
        is_user_rule: true,
        version: 2,
        fsrs_stability_days: 96,
        fsrs_retrievability: 0.98,
        valid_from: daysAgo(60),
        valid_until: null,
        recorded_at: daysAgo(60),
        updated_at: daysAgo(12),
      },
      {
        id: "mem_02b",
        content:
          "MCP server transport uses Stateless Streamable HTTP (2026-07-28 revision) with zero Mcp-Session-Id sticky state so Tailscale Funnel reconnects seamlessly.",
        context:
          "Architecture decision for Engram MCP core transport layer in packages/server.",
        scope: "project",
        tier: "semantic",
        kind: "decision",
        status: "active",
        trust: "user_stated_verified",
        evidence_type: "explicit",
        agent_kind: "claude-code",
        install_id: "tok_claude_mac",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "cortex.mcp_transport",
        subject: "cortex",
        attribute: "mcp_transport",
        quote: "Keep /mcp completely stateless—no Mcp-Session-Id headers, no Roots, no Sampling.",
        importance: 9,
        confidence: 0.97,
        pinned: true,
        version: 2,
        fsrs_stability_days: 64,
        fsrs_retrievability: 0.95,
        valid_from: daysAgo(18),
        valid_until: null,
        recorded_at: daysAgo(18),
        updated_at: daysAgo(5),
      },
      {
        id: "mem_03c",
        content:
          "SQLite WAL + FTS5 hybrid BM25 + vector cosine recall runs locally in-process; lookup and recent modes must NEVER invoke an LLM.",
        context:
          "Latency and cost invariant for memory_recall in packages/kernel and packages/db.",
        scope: "project",
        tier: "semantic",
        kind: "decision",
        status: "active",
        trust: "user_stated_verified",
        evidence_type: "explicit",
        agent_kind: "codex",
        install_id: "tok_codex_win",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "cortex.recall_llm_invariant",
        subject: "cortex",
        attribute: "recall_llm_invariant",
        quote: "lookup & recent must stay sub-20ms and zero-LLM; passive impressions get 0 reinforcement credit.",
        importance: 9,
        confidence: 0.96,
        pinned: true,
        version: 1,
        fsrs_stability_days: 52,
        fsrs_retrievability: 0.93,
        valid_from: daysAgo(14),
        valid_until: null,
        recorded_at: daysAgo(14),
        updated_at: daysAgo(14),
      },
      {
        id: "mem_04d",
        content:
          "OpenCode requires codemode: false in opencode.json; otherwise it hides the 5 lean Engram memory tools behind code-mode execution.",
        context:
          "Cross-harness adapter gotcha discovered while configuring OpenCode against Engram MCP.",
        scope: "workspace",
        tier: "procedural",
        kind: "gotcha",
        status: "active",
        trust: "observed",
        evidence_type: "tool",
        agent_kind: "opencode",
        install_id: "tok_opencode_lin",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "opencode.codemode_flag",
        subject: "opencode",
        attribute: "codemode_flag",
        quote: "Verified: setting codemode: false immediately exposes memory_context through memory_revise.",
        importance: 8,
        confidence: 0.94,
        pinned: false,
        version: 1,
        fsrs_stability_days: 42,
        fsrs_retrievability: 0.91,
        valid_from: daysAgo(9),
        valid_until: null,
        recorded_at: daysAgo(9),
        updated_at: daysAgo(9),
      },
      {
        id: "mem_05e",
        content:
          "Finish wiring /api/v1/suppressions/replay restore verification test suite and verify FTS5 tombstones after snapshot restore.",
        context:
          "Prospective handoff from Claude Code after completing core erasure receipt implementation.",
        scope: "project",
        tier: "prospective",
        kind: "open-loop",
        status: "active",
        trust: "observed",
        evidence_type: "agent_report",
        agent_kind: "claude-code",
        install_id: "tok_claude_mac",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "handoff.suppression_replay_tests",
        subject: "suppressions",
        attribute: "replay_tests",
        importance: 8,
        confidence: 0.91,
        pinned: false,
        version: 1,
        fsrs_stability_days: 18,
        fsrs_retrievability: 0.89,
        valid_from: hoursAgo(6),
        valid_until: null,
        recorded_at: hoursAgo(6),
        updated_at: hoursAgo(6),
        handoff_to: "codex",
        trigger_paths: ["packages/db/src/suppressions.ts", "packages/server/src/routes/forget.ts"],
        trigger_terms: ["suppression", "replay", "restore"],
      },
      {
        id: "mem_06f",
        content:
          "Audit Cursor stop hook loop_limit: 0 behavior under background headless agents so memory_wrap never fires recursively.",
        context:
          "Open handoff created during Cursor adapter verification on Windows 11 workstation.",
        scope: "project",
        tier: "prospective",
        kind: "open-loop",
        status: "active",
        trust: "observed",
        evidence_type: "agent_report",
        agent_kind: "cursor",
        install_id: "tok_cursor_win",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "handoff.cursor_stop_hook",
        subject: "cursor_hook",
        attribute: "loop_guard",
        importance: 7,
        confidence: 0.88,
        pinned: false,
        version: 1,
        fsrs_stability_days: 14,
        fsrs_retrievability: 0.86,
        valid_from: hoursAgo(14),
        valid_until: null,
        recorded_at: hoursAgo(14),
        updated_at: hoursAgo(14),
        handoff_to: "cursor",
        trigger_paths: ["packages/adapters/scripts/setup-clients.mjs", ".cursor/hooks.json"],
        trigger_terms: ["loop_limit", "sessionEnd", "stop"],
      },
      {
        id: "mem_07g",
        content:
          "Gemini CLI requires httpUrl instead of url in ~/.gemini/settings.json and supports PreCompress hooks for episodic capture.",
        context:
          "Verified client config detail from Gemini CLI setup pass.",
        scope: "workspace",
        tier: "procedural",
        kind: "fact",
        status: "active",
        trust: "observed",
        evidence_type: "tool",
        agent_kind: "gemini-cli",
        install_id: "tok_gemini_mac",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "gemini_cli.mcp_key",
        subject: "gemini-cli",
        attribute: "mcp_key",
        importance: 7,
        confidence: 0.95,
        pinned: false,
        version: 1,
        fsrs_stability_days: 38,
        fsrs_retrievability: 0.9,
        valid_from: daysAgo(11),
        valid_until: null,
        recorded_at: daysAgo(11),
        updated_at: daysAgo(11),
      },
      {
        id: "mem_08h",
        content:
          "Nexus API Gateway rate limiter uses Redis sliding-window Lua scripts with 100ms clock skew grace across us-east-1 and eu-west-1.",
        context:
          "Production architecture fact recorded during incident postmortem review in Nexus Gateway.",
        scope: "project",
        tier: "semantic",
        kind: "fact",
        status: "active",
        trust: "observed",
        evidence_type: "source",
        agent_kind: "cursor",
        install_id: "tok_cursor_win",
        project_id: "proj_nexus",
        project_name: "Nexus API Gateway",
        workspace: "work-acme",
        slot_key: "nexus.rate_limiter_algo",
        subject: "nexus-gateway",
        attribute: "rate_limiter",
        importance: 8,
        confidence: 0.92,
        pinned: false,
        version: 1,
        fsrs_stability_days: 45,
        fsrs_retrievability: 0.87,
        valid_from: daysAgo(22),
        valid_until: null,
        recorded_at: daysAgo(22),
        updated_at: daysAgo(22),
      },
      {
        id: "mem_09i",
        content:
          "Use pnpm workspaces and Node 22 LTS for all work-acme repositories due to CI runner image pinning.",
        context:
          "Workspace-scoped package manager policy for Acme Corp repositories (shadows global Bun preference).",
        scope: "workspace",
        tier: "procedural",
        kind: "preference",
        status: "active",
        trust: "user_stated",
        evidence_type: "explicit",
        agent_kind: "codex",
        install_id: "tok_codex_win",
        project_id: "proj_nexus",
        project_name: "Nexus API Gateway",
        workspace: "work-acme",
        slot_key: "toolchain.package_manager",
        subject: "toolchain",
        attribute: "package_manager",
        quote: "In work-acme repos we must stick with pnpm because GitHub Actions runners are pinned to Node 22 + pnpm.",
        importance: 9,
        confidence: 0.95,
        pinned: true,
        version: 1,
        fsrs_stability_days: 70,
        fsrs_retrievability: 0.94,
        valid_from: daysAgo(30),
        valid_until: null,
        recorded_at: daysAgo(30),
        updated_at: daysAgo(30),
      },
      {
        id: "mem_10j",
        content:
          "Antigravity Stop hook fires with continuationActive: true during multi-step plans; exit 0 early unless continuationActive is false.",
        context:
          "Harness-specific hook guard stored in agent_private scope to avoid polluting other agents.",
        scope: "agent_private",
        tier: "procedural",
        kind: "gotcha",
        status: "active",
        trust: "observed",
        evidence_type: "tool",
        agent_kind: "antigravity",
        install_id: "tok_antigravity_win",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "antigravity.stop_guard",
        subject: "antigravity",
        attribute: "stop_guard",
        importance: 7,
        confidence: 0.93,
        pinned: false,
        version: 1,
        fsrs_stability_days: 33,
        fsrs_retrievability: 0.88,
        valid_from: daysAgo(7),
        valid_until: null,
        recorded_at: daysAgo(7),
        updated_at: daysAgo(7),
      },
      {
        id: "mem_11k",
        content:
          "Sleep consolidation completed episode batch #41: compressed 19 raw session logs into 3 durable semantic facts and linked 6 graph edges.",
        context:
          "Episodic consolidation digest from last night's scheduled worker pass.",
        scope: "project",
        tier: "episodic",
        kind: "condensed",
        status: "active",
        trust: "tool",
        evidence_type: "observed",
        agent_kind: "claude-code",
        install_id: "tok_claude_mac",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "consolidation.batch_41",
        importance: 5,
        confidence: 0.9,
        pinned: false,
        version: 1,
        fsrs_stability_days: 12,
        fsrs_retrievability: 0.79,
        valid_from: hoursAgo(11),
        valid_until: null,
        recorded_at: hoursAgo(11),
        updated_at: hoursAgo(11),
      },
      {
        id: "mem_12l",
        content:
          "Initial Engram prototype used SSE transport (/sse + /messages) with sticky in-memory session maps.",
        context:
          "Superseded architecture record retained in bi-temporal history for auditability.",
        scope: "project",
        tier: "semantic",
        kind: "decision",
        status: "superseded",
        trust: "observed",
        evidence_type: "agent_report",
        agent_kind: "claude-code",
        install_id: "tok_claude_mac",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "cortex.mcp_transport",
        subject: "cortex",
        attribute: "mcp_transport",
        importance: 6,
        confidence: 0.85,
        pinned: false,
        version: 1,
        fsrs_stability_days: 28,
        fsrs_retrievability: 0.42,
        valid_from: daysAgo(45),
        valid_until: daysAgo(18),
        recorded_at: daysAgo(45),
        updated_at: daysAgo(18),
        superseded_by: "mem_02b",
      },
      {
        id: "mem_13m",
        content:
          "Dashboard prefers clean dark-first Linear/Raycast observatory aesthetics with subtle hairline borders and crisp tabular numerals.",
        context:
          "UI design preference stated during Engram dashboard specification.",
        scope: "global",
        tier: "semantic",
        kind: "preference",
        status: "active",
        trust: "human",
        evidence_type: "explicit",
        agent_kind: "human",
        workspace: "personal",
        slot_key: "ui.dashboard_aesthetic",
        subject: "ui",
        attribute: "dashboard_aesthetic",
        quote: "Make sure you make a good dashboard for this — crisp dark-first with a working light-mode toggle.",
        importance: 8,
        confidence: 1.0,
        pinned: true,
        is_user_rule: true,
        version: 1,
        fsrs_stability_days: 55,
        fsrs_retrievability: 0.96,
        valid_from: daysAgo(3),
        valid_until: null,
        recorded_at: daysAgo(3),
        updated_at: daysAgo(3),
      },
      {
        id: "mem_14n",
        content:
          "Legacy Postgres pgvector migration spike paused until SQLite single-node deployment hits >250k active memories.",
        context:
          "Dormant scaling note automatically decayed after 21 days without active recall.",
        scope: "project",
        tier: "episodic",
        kind: "event",
        status: "dormant",
        trust: "inferred",
        evidence_type: "inferred",
        agent_kind: "gemini-cli",
        install_id: "tok_gemini_mac",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "cortex.pgvector_threshold",
        subject: "cortex",
        attribute: "pgvector_threshold",
        importance: 4,
        confidence: 0.74,
        pinned: false,
        version: 1,
        fsrs_stability_days: 8,
        fsrs_retrievability: 0.31,
        valid_from: daysAgo(34),
        valid_until: null,
        recorded_at: daysAgo(34),
        updated_at: daysAgo(21),
      },
      // Pending review memories
      {
        id: "mem_15p",
        content:
          "User prefers concise PR descriptions with bulleted test evidence and zero marketing adjectives.",
        context:
          "Inferred cross-project preference observed across 3 Cursor and Claude Code PR wraps.",
        scope: "session",
        tier: "semantic",
        kind: "preference",
        status: "pending_review",
        trust: "inferred",
        evidence_type: "inferred",
        agent_kind: "cursor",
        install_id: "tok_cursor_win",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "workflow.pr_style",
        subject: "workflow",
        attribute: "pr_style",
        quote: "Keep the PR summary tight—just what changed and exact test output.",
        importance: 7,
        confidence: 0.84,
        pinned: false,
        version: 1,
        fsrs_stability_days: 15,
        fsrs_retrievability: 0.92,
        valid_from: hoursAgo(3),
        valid_until: null,
        recorded_at: hoursAgo(3),
        updated_at: hoursAgo(3),
      },
      {
        id: "mem_16q",
        content:
          "All HTTP routes in work-acme services must emit X-Request-ID and structured JSON logs via pino.",
        context:
          "Workspace-level engineering standard proposed by Codex CLI during Nexus Gateway refactor.",
        scope: "project",
        tier: "procedural",
        kind: "procedure",
        status: "pending_review",
        trust: "observed",
        evidence_type: "source",
        agent_kind: "codex",
        install_id: "tok_codex_win",
        project_id: "proj_nexus",
        project_name: "Nexus API Gateway",
        workspace: "work-acme",
        slot_key: "acme.logging_standard",
        subject: "acme-services",
        attribute: "logging_standard",
        quote: "Every route handler in src/routes attaches req.id to the pino child logger.",
        importance: 8,
        confidence: 0.89,
        pinned: false,
        version: 1,
        fsrs_stability_days: 20,
        fsrs_retrievability: 0.94,
        valid_from: hoursAgo(5),
        valid_until: null,
        recorded_at: hoursAgo(5),
        updated_at: hoursAgo(5),
      },
      {
        id: "mem_17r",
        content:
          "Default daily LLM spend cap should be raised to $1.00 when running deep synthesis benchmarks.",
        context:
          "Budget tuning recommendation captured by Antigravity during synthetic recall evaluation.",
        scope: "session",
        tier: "working",
        kind: "decision",
        status: "pending_review",
        trust: "inferred",
        evidence_type: "agent_report",
        agent_kind: "antigravity",
        install_id: "tok_antigravity_win",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "cortex.daily_budget_cap",
        subject: "cortex",
        attribute: "daily_budget_cap",
        quote: "Benchmark suite hit 82% of the $0.50 daily cap during 200 synthesis queries.",
        importance: 6,
        confidence: 0.78,
        pinned: false,
        version: 1,
        fsrs_stability_days: 10,
        fsrs_retrievability: 0.91,
        valid_from: hoursAgo(2),
        valid_until: null,
        recorded_at: hoursAgo(2),
        updated_at: hoursAgo(2),
      },
      // Contested conflict pairs
      {
        id: "mem_18ca",
        content:
          "Nexus API Gateway staging deploy targets AWS ECS Fargate in us-east-1 via GitHub Actions OIDC.",
        context:
          "Recorded from infra/deploy.yml during Cursor deployment debugging.",
        scope: "project",
        tier: "semantic",
        kind: "fact",
        status: "conflicted",
        trust: "observed",
        evidence_type: "source",
        agent_kind: "cursor",
        install_id: "tok_cursor_win",
        project_id: "proj_nexus",
        project_name: "Nexus API Gateway",
        workspace: "work-acme",
        slot_key: "nexus.staging_target",
        subject: "nexus-gateway",
        attribute: "staging_target",
        quote: "deploy-staging.yml pushes container digest to ecs-cluster-staging-use1.",
        importance: 8,
        confidence: 0.87,
        pinned: false,
        version: 1,
        fsrs_stability_days: 30,
        fsrs_retrievability: 0.89,
        valid_from: daysAgo(15),
        valid_until: null,
        recorded_at: daysAgo(15),
        updated_at: hoursAgo(8),
      },
      {
        id: "mem_19cb",
        content:
          "Nexus API Gateway staging migrated to Fly.io iad region with zero-downtime blue/green machines.",
        context:
          "Reported by Claude Code after reading recent PR #418 infrastructure notes.",
        scope: "project",
        tier: "semantic",
        kind: "fact",
        status: "conflicted",
        trust: "user_stated",
        evidence_type: "explicit",
        agent_kind: "claude-code",
        install_id: "tok_claude_mac",
        project_id: "proj_nexus",
        project_name: "Nexus API Gateway",
        workspace: "work-acme",
        slot_key: "nexus.staging_target",
        subject: "nexus-gateway",
        attribute: "staging_target",
        quote: "We moved Nexus staging onto Fly.io iad yesterday to cut cold-deploy times from 6m to 20s.",
        importance: 9,
        confidence: 0.94,
        pinned: false,
        version: 1,
        fsrs_stability_days: 22,
        fsrs_retrievability: 0.96,
        valid_from: hoursAgo(8),
        valid_until: null,
        recorded_at: hoursAgo(8),
        updated_at: hoursAgo(8),
      },
      {
        id: "mem_20ca",
        content:
          "Engram default embedding model is text-embedding-3-small (1536 dims) for balanced recall precision and cost.",
        context:
          "Baseline model config recorded in packages/kernel embeddings registry.",
        scope: "project",
        tier: "semantic",
        kind: "decision",
        status: "conflicted",
        trust: "observed",
        evidence_type: "source",
        agent_kind: "opencode",
        install_id: "tok_opencode_lin",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "cortex.embedding_model",
        subject: "cortex",
        attribute: "embedding_model",
        quote: "DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small' (1536d).",
        importance: 8,
        confidence: 0.91,
        pinned: false,
        version: 1,
        fsrs_stability_days: 35,
        fsrs_retrievability: 0.9,
        valid_from: daysAgo(12),
        valid_until: null,
        recorded_at: daysAgo(12),
        updated_at: hoursAgo(4),
      },
      {
        id: "mem_21cb",
        content:
          "Engram switched local offline embeddings to nomic-embed-text-v1.5 (768 dims) via Ollama for air-gapped laptops.",
        context:
          "Saved by Gemini CLI during offline mode testing.",
        scope: "project",
        tier: "semantic",
        kind: "decision",
        status: "conflicted",
        trust: "inferred",
        evidence_type: "agent_report",
        agent_kind: "gemini-cli",
        install_id: "tok_gemini_mac",
        project_id: "proj_cortex",
        project_name: "Engram MCP",
        workspace: "personal",
        slot_key: "cortex.embedding_model",
        subject: "cortex",
        attribute: "embedding_model",
        quote: "Offline laptop profile ran nomic-embed-text-v1.5 locally over localhost:11434.",
        importance: 7,
        confidence: 0.81,
        pinned: false,
        version: 1,
        fsrs_stability_days: 14,
        fsrs_retrievability: 0.93,
        valid_from: hoursAgo(4),
        valid_until: null,
        recorded_at: hoursAgo(4),
        updated_at: hoursAgo(4),
      },
      {
        id: "mem_22ol",
        content:
          "Wire Obsidian Vault one-way Markdown mirror exporter for active semantic memories tagged #vault-sync.",
        context:
          "Prospective cross-agent handoff for isolated obsidian-bridge project.",
        scope: "project",
        tier: "prospective",
        kind: "open-loop",
        status: "active",
        trust: "user_stated",
        evidence_type: "explicit",
        agent_kind: "opencode",
        install_id: "tok_opencode_lin",
        project_id: "proj_vault",
        project_name: "Obsidian Vault Bridge",
        workspace: "personal",
        slot_key: "handoff.obsidian_sync",
        subject: "obsidian-bridge",
        attribute: "markdown_exporter",
        importance: 7,
        confidence: 0.92,
        pinned: false,
        version: 1,
        fsrs_stability_days: 19,
        fsrs_retrievability: 0.85,
        valid_from: daysAgo(2),
        valid_until: null,
        recorded_at: daysAgo(2),
        updated_at: daysAgo(2),
        handoff_to: "claude-code",
        trigger_paths: ["src/exporters/obsidian.ts", "src/vault/frontmatter.ts"],
        trigger_terms: ["vault", "obsidian", "markdown"],
      },
    ]

    // Seed bi-temporal version chains
    this.versionsByMemory.set("mem_01a", [
      {
        version: 1,
        content: "Prefer Bun for new TypeScript projects.",
        valid_from: daysAgo(90),
        valid_until: daysAgo(60),
        recorded_at: daysAgo(90),
        superseded_by: "mem_01a@v2",
        reason: "Initial observed preference from Cursor setup",
        changed_by: "cursor",
      },
      {
        version: 2,
        content:
          "Always use Bun as the package manager and TypeScript runner across personal monorepos; avoid npm/yarn lockfiles.",
        valid_from: daysAgo(60),
        valid_until: null,
        recorded_at: daysAgo(12),
        superseded_by: null,
        reason: "Promoted to [user-approved rule] by human",
        changed_by: "human",
      },
    ])

    this.versionsByMemory.set("mem_02b", [
      {
        version: 1,
        content:
          "Initial Engram prototype used SSE transport (/sse + /messages) with sticky in-memory session maps.",
        valid_from: daysAgo(45),
        valid_until: daysAgo(18),
        recorded_at: daysAgo(45),
        superseded_by: "mem_02b",
        reason: "Replaced by MCP 2026-07-28 Stateless Streamable HTTP",
        changed_by: "claude-code",
      },
      {
        version: 2,
        content:
          "MCP server transport uses Stateless Streamable HTTP (2026-07-28 revision) with zero Mcp-Session-Id sticky state so Tailscale Funnel reconnects seamlessly.",
        valid_from: daysAgo(18),
        valid_until: null,
        recorded_at: daysAgo(5),
        superseded_by: null,
        reason: "Verified across all 6 harnesses",
        changed_by: "claude-code",
      },
    ])

    for (const m of this.memories) {
      if (!this.versionsByMemory.has(m.id)) {
        this.versionsByMemory.set(m.id, [
          {
            version: m.version,
            content: m.content,
            valid_from: m.valid_from,
            valid_until: m.valid_until ?? null,
            recorded_at: m.recorded_at,
            superseded_by: m.superseded_by ?? null,
            reason: "Initial recorded state",
            changed_by: m.agent_kind,
          },
        ])
      }
      if (m.quote) {
        this.sourcesByMemory.set(m.id, [
          {
            id: this.nextId("src"),
            quote: m.quote,
            attestation: m.trust === "human" ? "human-direct" : "verbatim-turn-hash:sha256:9f82a1",
            agent_kind: m.agent_kind,
            session_ref: `sess_${m.id.slice(-3)}`,
            captured_at: m.recorded_at,
          },
        ])
      }
      this.eventsByMemory.set(m.id, [
        {
          id: this.nextId("evt"),
          action: "created",
          actor: m.agent_kind,
          note: `Recorded in ${m.scope} scope (${m.tier} tier)`,
          created_at: m.recorded_at,
        },
        ...(m.pinned
          ? [
              {
                id: this.nextId("evt"),
                action: "pinned",
                actor: "human",
                note: "Pinned for high-priority context injection",
                created_at: m.updated_at,
              },
            ]
          : []),
      ])
    }

    // Seed reviews
    this.reviews = [
      {
        id: "rev_01",
        state: "open",
        memory_id: "mem_15p",
        content:
          "User prefers concise PR descriptions with bulleted test evidence and zero marketing adjectives.",
        context:
          "Inferred cross-project preference observed across 3 Cursor and Claude Code PR wraps.",
        kind: "preference",
        tier: "semantic",
        agent_kind: "cursor",
        trust: "inferred",
        evidence_type: "inferred",
        from_scope: "session",
        target_scope: "global",
        review_reason:
          "Agent promotion from session -> global requires human verification before cross-workspace broadcast.",
        quote: "Keep the PR summary tight—just what changed and exact test output.",
        project_name: "Engram MCP",
        workspace: "personal",
        importance: 7,
        confidence: 0.84,
        created_at: hoursAgo(3),
      },
      {
        id: "rev_02",
        state: "open",
        memory_id: "mem_16q",
        content:
          "All HTTP routes in work-acme services must emit X-Request-ID and structured JSON logs via pino.",
        context:
          "Workspace-level engineering standard proposed by Codex CLI during Nexus Gateway refactor.",
        kind: "procedure",
        tier: "procedural",
        agent_kind: "codex",
        trust: "observed",
        evidence_type: "source",
        from_scope: "project",
        target_scope: "workspace",
        review_reason:
          "Cross-project promotion (project -> workspace) flagged by librarian policy for confirmation.",
        quote: "Every route handler in src/routes attaches req.id to the pino child logger.",
        project_name: "Nexus API Gateway",
        workspace: "work-acme",
        importance: 8,
        confidence: 0.89,
        created_at: hoursAgo(5),
      },
      {
        id: "rev_03",
        state: "open",
        memory_id: "mem_17r",
        content:
          "Default daily LLM spend cap should be raised to $1.00 when running deep synthesis benchmarks.",
        context:
          "Budget tuning recommendation captured by Antigravity during synthetic recall evaluation.",
        kind: "decision",
        tier: "working",
        agent_kind: "antigravity",
        trust: "inferred",
        evidence_type: "agent_report",
        from_scope: "session",
        target_scope: "project",
        review_reason:
          "Config/budget decision inferred by non-verified agent; review before activating in project scope.",
        quote: "Benchmark suite hit 82% of the $0.50 daily cap during 200 synthesis queries.",
        project_name: "Engram MCP",
        workspace: "personal",
        importance: 6,
        confidence: 0.78,
        created_at: hoursAgo(2),
      },
      {
        id: "rev_00_done",
        state: "resolved",
        memory_id: "mem_04d",
        content:
          "OpenCode requires codemode: false in opencode.json; otherwise it hides the 5 lean Engram memory tools behind code-mode execution.",
        context: "Cross-harness adapter gotcha.",
        kind: "gotcha",
        tier: "procedural",
        agent_kind: "opencode",
        trust: "observed",
        evidence_type: "tool",
        from_scope: "session",
        target_scope: "workspace",
        review_reason: "Promoted verified adapter gotcha to workspace scope.",
        project_name: "Engram MCP",
        workspace: "personal",
        importance: 8,
        confidence: 0.94,
        created_at: daysAgo(9),
        decision: "approve",
        resolved_at: daysAgo(9),
        resolution_note: "Confirmed in OpenCode 1.4",
      },
    ]

    // Seed conflicts
    const findMem = (id: string) => this.memories.find((m) => m.id === id)!
    this.conflicts = [
      {
        id: "conf_01",
        state: "open",
        slot_key: "nexus.staging_target",
        reason:
          "Contradictory deployment infrastructure asserted for Nexus API Gateway staging slot (`AWS ECS Fargate` vs `Fly.io iad`).",
        memory_a_id: "mem_18ca",
        memory_b_id: "mem_19cb",
        memory_a: findMem("mem_18ca"),
        memory_b: findMem("mem_19cb"),
        created_at: hoursAgo(8),
      },
      {
        id: "conf_02",
        state: "open",
        slot_key: "cortex.embedding_model",
        reason:
          "Competing embedding model defaults recorded for Engram MCP (`text-embedding-3-small` vs `nomic-embed-text-v1.5`). Scope shadowing may apply for offline profile.",
        memory_a_id: "mem_20ca",
        memory_b_id: "mem_21cb",
        memory_a: findMem("mem_20ca"),
        memory_b: findMem("mem_21cb"),
        created_at: hoursAgo(4),
      },
    ]

    // Seed Knowledge Graph (16 entities, 22 typed edges)
    this.nodes = [
      {
        id: "ent_kaivalya",
        name: "Kaivalya",
        type: "person",
        description: "Primary human operator & architect across personal and work-acme workspaces.",
        workspace: "personal",
        mention_count: 14,
        cited_memory_ids: ["mem_01a", "mem_13m", "mem_09i"],
      },
      {
        id: "ent_cortex",
        name: "Engram MCP",
        type: "project",
        description: "Cross-agent human-like AI memory control plane with bi-temporal history and FSRS decay.",
        workspace: "personal",
        project_id: "proj_cortex",
        mention_count: 24,
        cited_memory_ids: ["mem_02b", "mem_03c", "mem_05e", "mem_11k", "mem_20ca"],
      },
      {
        id: "ent_nexus",
        name: "Nexus Gateway",
        type: "project",
        description: "Acme Corp edge API gateway handling multi-region rate limiting and auth.",
        workspace: "work-acme",
        project_id: "proj_nexus",
        mention_count: 11,
        cited_memory_ids: ["mem_08h", "mem_09i", "mem_18ca", "mem_19cb"],
      },
      {
        id: "ent_obsidian",
        name: "Obsidian Bridge",
        type: "project",
        description: "Isolated project exporting curated semantic memories to local Markdown vaults.",
        workspace: "personal",
        project_id: "proj_vault",
        mention_count: 5,
        cited_memory_ids: ["mem_22ol"],
      },
      {
        id: "ent_bun",
        name: "Bun Runtime",
        type: "tool",
        description: "Preferred fast package manager and TS runtime for personal monorepos.",
        workspace: "personal",
        mention_count: 9,
        cited_memory_ids: ["mem_01a"],
      },
      {
        id: "ent_sqlite",
        name: "SQLite + FTS5",
        type: "service",
        description: "In-process WAL database powering sub-20ms hybrid BM25 + vector cosine recall.",
        workspace: "personal",
        project_id: "proj_cortex",
        mention_count: 13,
        cited_memory_ids: ["mem_03c", "mem_05e"],
      },
      {
        id: "ent_redis",
        name: "Redis Cluster",
        type: "service",
        description: "Distributed sliding-window rate limiter store for Nexus Gateway.",
        workspace: "work-acme",
        project_id: "proj_nexus",
        mention_count: 6,
        cited_memory_ids: ["mem_08h"],
      },
      {
        id: "ent_flyio",
        name: "Fly.io (iad)",
        type: "service",
        description: "Blue/green container deployment target proposed for Nexus staging.",
        workspace: "work-acme",
        project_id: "proj_nexus",
        mention_count: 4,
        cited_memory_ids: ["mem_19cb"],
      },
      {
        id: "ent_tailscale",
        name: "Tailscale Funnel",
        type: "service",
        description: "Zero-config HTTPS overlay exposing local Engram MCP endpoint across machines.",
        workspace: "personal",
        mention_count: 7,
        cited_memory_ids: ["mem_02b"],
      },
      {
        id: "ent_stateless_http",
        name: "Stateless Streamable HTTP",
        type: "decision",
        description: "MCP 2026-07-28 revision with zero Mcp-Session-Id sticky state.",
        workspace: "personal",
        project_id: "proj_cortex",
        mention_count: 10,
        cited_memory_ids: ["mem_02b", "mem_12l"],
      },
      {
        id: "ent_zero_llm_recall",
        name: "Zero-LLM Lookup Recall",
        type: "decision",
        description: "Hard invariant: memory_recall lookup & recent modes never call an LLM.",
        workspace: "personal",
        project_id: "proj_cortex",
        mention_count: 8,
        cited_memory_ids: ["mem_03c"],
      },
      {
        id: "ent_fsrs",
        name: "FSRS Decay Engine",
        type: "concept",
        description: "Spaced-repetition stability & retrievability scoring with 0 passive credit.",
        workspace: "personal",
        project_id: "proj_cortex",
        mention_count: 9,
        cited_memory_ids: ["mem_03c", "mem_11k", "mem_14n"],
      },
      {
        id: "ent_bitemporal",
        name: "Bi-Temporal Versioning",
        type: "concept",
        description: "Tracks valid_from/valid_until alongside recorded_at for as_of time-travel.",
        workspace: "personal",
        project_id: "proj_cortex",
        mention_count: 8,
        cited_memory_ids: ["mem_02b", "mem_12l"],
      },
      {
        id: "ent_suppressions",
        name: "Hash Suppression Ledger",
        type: "concept",
        description: "Non-reversible SHA-256 + shingle ledger blocking forgotten memories across restores.",
        workspace: "personal",
        project_id: "proj_cortex",
        mention_count: 7,
        cited_memory_ids: ["mem_05e"],
      },
      {
        id: "ent_claude",
        name: "Claude Code",
        type: "tool",
        description: "Anthropic CLI agent harness connected via HTTP MCP + SessionEnd hook.",
        workspace: "personal",
        mention_count: 12,
        cited_memory_ids: ["mem_02b", "mem_05e", "mem_19cb"],
      },
      {
        id: "ent_opencode",
        name: "OpenCode",
        type: "tool",
        description: "Terminal coding agent requiring codemode: false for direct 5-tool exposure.",
        workspace: "personal",
        mention_count: 6,
        cited_memory_ids: ["mem_04d", "mem_20ca", "mem_22ol"],
      },
    ]

    this.edges = [
      { id: "edg_01", source: "ent_kaivalya", target: "ent_cortex", relation: "authored", weight: 3, memory_id: "mem_02b" },
      { id: "edg_02", source: "ent_kaivalya", target: "ent_bun", relation: "prefers", weight: 3, memory_id: "mem_01a" },
      { id: "edg_03", source: "ent_kaivalya", target: "ent_nexus", relation: "authored", weight: 2, memory_id: "mem_09i" },
      { id: "edg_04", source: "ent_kaivalya", target: "ent_obsidian", relation: "authored", weight: 2, memory_id: "mem_22ol" },
      { id: "edg_05", source: "ent_cortex", target: "ent_sqlite", relation: "uses", weight: 3, memory_id: "mem_03c" },
      { id: "edg_06", source: "ent_cortex", target: "ent_bun", relation: "uses", weight: 2, memory_id: "mem_01a" },
      { id: "edg_07", source: "ent_cortex", target: "ent_tailscale", relation: "depends_on", weight: 2, memory_id: "mem_02b" },
      { id: "edg_08", source: "ent_cortex", target: "ent_stateless_http", relation: "decided", weight: 3, memory_id: "mem_02b" },
      { id: "edg_09", source: "ent_cortex", target: "ent_zero_llm_recall", relation: "decided", weight: 3, memory_id: "mem_03c" },
      { id: "edg_10", source: "ent_cortex", target: "ent_fsrs", relation: "uses", weight: 2, memory_id: "mem_11k" },
      { id: "edg_11", source: "ent_cortex", target: "ent_bitemporal", relation: "uses", weight: 2, memory_id: "mem_12l" },
      { id: "edg_12", source: "ent_cortex", target: "ent_suppressions", relation: "uses", weight: 2, memory_id: "mem_05e" },
      { id: "edg_13", source: "ent_stateless_http", target: "ent_tailscale", relation: "depends_on", weight: 2, memory_id: "mem_02b" },
      { id: "edg_14", source: "ent_zero_llm_recall", target: "ent_sqlite", relation: "depends_on", weight: 2, memory_id: "mem_03c" },
      { id: "edg_15", source: "ent_suppressions", target: "ent_sqlite", relation: "depends_on", weight: 2, memory_id: "mem_05e" },
      { id: "edg_16", source: "ent_claude", target: "ent_cortex", relation: "uses", weight: 3, memory_id: "mem_02b" },
      { id: "edg_17", source: "ent_opencode", target: "ent_cortex", relation: "uses", weight: 2, memory_id: "mem_04d" },
      { id: "edg_18", source: "ent_nexus", target: "ent_redis", relation: "depends_on", weight: 3, memory_id: "mem_08h" },
      { id: "edg_19", source: "ent_nexus", target: "ent_flyio", relation: "uses", weight: 2, memory_id: "mem_19cb" },
      { id: "edg_20", source: "ent_obsidian", target: "ent_cortex", relation: "depends_on", weight: 2, memory_id: "mem_22ol" },
      { id: "edg_21", source: "ent_fsrs", target: "ent_zero_llm_recall", relation: "depends_on", weight: 2, memory_id: "mem_03c" },
      { id: "edg_22", source: "ent_suppressions", target: "ent_obsidian", relation: "blocks", weight: 1, memory_id: "mem_22ol" },
    ]

    // Seed Living Mental Model Cards
    this.cards = [
      {
        id: "card_user_profile",
        card_type: "user_profile",
        title: "Operator Profile — Kaivalya",
        subtitle: "Global Identity, Toolchain & Review Preferences",
        workspace: "personal",
        summary:
          "Systems-focused developer running 6 concurrent AI coding harnesses across Windows 11 and macOS. Strong bias for zero-bloat local-first tooling, strict TypeScript contracts, and verifiable provenance over speculative inference.",
        sections: [
          {
            heading: "Verified User Rules",
            bullets: [
              {
                text: "Personal monorepos standardize on Bun; never emit npm/yarn lockfiles.",
                cited_ids: ["mem_01a"],
              },
              {
                text: "Work-Acme repositories shadow this rule with pnpm + Node 22 LTS for CI compatibility.",
                cited_ids: ["mem_09i"],
              },
              {
                text: "Control-plane UIs should follow dark-first Linear/Raycast clarity with working light mode.",
                cited_ids: ["mem_13m"],
              },
            ],
          },
          {
            heading: "Cross-Harness Operating Habits",
            bullets: [
              {
                text: "Uses Claude Code for deep architecture, Codex CLI for verification, and Cursor for rapid UI iteration.",
                cited_ids: ["mem_02b", "mem_03c", "mem_06f"],
              },
              {
                text: "Enforces data-only trust boundaries on all non-human memories.",
                cited_ids: ["mem_01a", "mem_04d"],
              },
            ],
          },
        ],
        cited_memory_ids: ["mem_01a", "mem_09i", "mem_13m", "mem_02b", "mem_03c", "mem_04d"],
        confidence: 0.97,
        version: 8,
        updated_at: hoursAgo(2),
      },
      {
        id: "card_proj_cortex",
        card_type: "project_brief",
        title: "Project State Brief — Engram MCP",
        subtitle: "Workspace: personal · Active Sprint",
        workspace: "personal",
        project_id: "proj_cortex",
        summary:
          "Stateless Streamable HTTP MCP server backed by SQLite WAL + FTS5 hybrid recall. All 6 client adapters verified; remaining focus is suppression ledger replay tests and dashboard observability.",
        sections: [
          {
            heading: "Locked Architecture Invariants",
            bullets: [
              {
                text: "Stateless Streamable HTTP (2026-07-28) replaces legacy SSE maps for clean Tailscale reconnects.",
                cited_ids: ["mem_02b", "mem_12l"],
              },
              {
                text: "Sub-20ms lookup/recent recall runs purely in SQLite/BM25+vectors with zero LLM calls.",
                cited_ids: ["mem_03c"],
              },
              {
                text: "OpenCode requires codemode: false; Gemini CLI uses httpUrl; Antigravity guards continuationActive.",
                cited_ids: ["mem_04d", "mem_07g", "mem_10j"],
              },
            ],
          },
          {
            heading: "Active Risks & Open Handoffs",
            bullets: [
              {
                text: "Pending restore-verification test suite for /api/v1/suppressions/replay (handed off to Codex).",
                cited_ids: ["mem_05e"],
              },
              {
                text: "Contested embedding default between OpenAI text-embedding-3-small and local nomic-embed-text-v1.5.",
                cited_ids: ["mem_20ca", "mem_21cb"],
              },
            ],
          },
        ],
        cited_memory_ids: ["mem_02b", "mem_03c", "mem_04d", "mem_05e", "mem_07g", "mem_10j", "mem_12l", "mem_20ca", "mem_21cb"],
        confidence: 0.94,
        version: 12,
        updated_at: minsAgo(42),
      },
      {
        id: "card_proj_nexus",
        card_type: "project_brief",
        title: "Project State Brief — Nexus API Gateway",
        subtitle: "Workspace: work-acme · Production Service",
        workspace: "work-acme",
        project_id: "proj_nexus",
        summary:
          "Multi-region edge gateway powered by Redis sliding-window Lua scripts under Node 22 + pnpm. Currently resolving staging deployment target conflict after recent Fly.io migration.",
        sections: [
          {
            heading: "Core Runtime Behavior",
            bullets: [
              {
                text: "Rate limiting uses Redis Lua sliding windows with 100ms cross-region clock grace.",
                cited_ids: ["mem_08h"],
              },
              {
                text: "Strict pnpm + Node 22 LTS dependency discipline across all workspace services.",
                cited_ids: ["mem_09i"],
              },
            ],
          },
          {
            heading: "Unresolved Contradictions",
            bullets: [
              {
                text: "Staging target contested between ECS Fargate (us-east-1) and newly migrated Fly.io (iad).",
                cited_ids: ["mem_18ca", "mem_19cb"],
              },
            ],
          },
        ],
        cited_memory_ids: ["mem_08h", "mem_09i", "mem_18ca", "mem_19cb"],
        confidence: 0.88,
        version: 5,
        updated_at: hoursAgo(7),
      },
    ]

    // Seed Agent Registry Tokens (All 6 Harnesses)
    this.tokens = [
      {
        id: "tok_claude_mac",
        label: "Claude Code — MacBook Pro",
        agent_kind: "claude-code",
        machine_name: "kaivalya-mbp-m4",
        trust_level: "user_stated_verified",
        max_write_scope: "workspace",
        allowed_workspaces: ["personal", "work-acme"],
        token_prefix: "ctx_live_cc9a",
        last_seen_at: minsAgo(6),
        write_count: 64,
        status: "active",
        created_at: daysAgo(40),
      },
      {
        id: "tok_codex_win",
        label: "Codex CLI — Windows Workstation",
        agent_kind: "codex",
        machine_name: "kaivalya-win11-desk",
        trust_level: "observed",
        max_write_scope: "workspace",
        allowed_workspaces: ["personal", "work-acme"],
        token_prefix: "ctx_live_cx4f",
        last_seen_at: minsAgo(19),
        write_count: 41,
        status: "active",
        created_at: daysAgo(32),
      },
      {
        id: "tok_cursor_win",
        label: "Cursor IDE — Primary Desktop",
        agent_kind: "cursor",
        machine_name: "kaivalya-win11-desk",
        trust_level: "observed",
        max_write_scope: "project",
        allowed_workspaces: ["personal", "work-acme"],
        token_prefix: "ctx_live_cu71",
        last_seen_at: minsAgo(3),
        write_count: 89,
        status: "active",
        created_at: daysAgo(44),
      },
      {
        id: "tok_opencode_lin",
        label: "OpenCode — DevBox SSH",
        agent_kind: "opencode",
        machine_name: "devbox-ubuntu-24",
        trust_level: "observed",
        max_write_scope: "project",
        allowed_workspaces: ["personal"],
        token_prefix: "ctx_live_oc2b",
        last_seen_at: hoursAgo(2),
        write_count: 23,
        status: "active",
        created_at: daysAgo(19),
      },
      {
        id: "tok_gemini_mac",
        label: "Gemini CLI — Research Terminal",
        agent_kind: "gemini-cli",
        machine_name: "kaivalya-mbp-m4",
        trust_level: "inferred",
        max_write_scope: "project",
        allowed_workspaces: ["personal"],
        token_prefix: "ctx_live_gm8d",
        last_seen_at: hoursAgo(4),
        write_count: 17,
        status: "active",
        created_at: daysAgo(15),
      },
      {
        id: "tok_antigravity_win",
        label: "Antigravity — Autonomous Runner",
        agent_kind: "antigravity",
        machine_name: "kaivalya-win11-desk",
        trust_level: "inferred",
        max_write_scope: "session",
        allowed_workspaces: ["personal"],
        token_prefix: "ctx_live_ag5e",
        last_seen_at: hoursAgo(1),
        write_count: 12,
        status: "active",
        created_at: daysAgo(10),
      },
    ]

    // Seed Suppressions & Deletion Ledger
    this.suppressions = [
      {
        id: "sup_01",
        content_hash: sha256HexStub("old-stripe-test-key-secret"),
        shingle_count: 18,
        scope: "global",
        deletion_generation: 14,
        reason: "Accidental credential paste scrubbed by operator",
        created_at: daysAgo(2),
      },
      {
        id: "sup_02",
        content_hash: sha256HexStub("deprecated-acme-client-phone"),
        shingle_count: 11,
        scope: "workspace",
        deletion_generation: 13,
        reason: "PII contact details purged after client offboarding",
        created_at: daysAgo(8),
      },
      {
        id: "sup_03",
        content_hash: sha256HexStub("hallucinated-docker-compose-port"),
        shingle_count: 14,
        scope: "project",
        deletion_generation: 12,
        reason: "Incorrect port assumption causing repeated agent failures",
        created_at: daysAgo(16),
      },
    ]

    this.ledger = [
      {
        id: "led_14",
        deletion_generation: 14,
        deleted_count: 1,
        sources_purged: true,
        reason: "Accidental credential paste scrubbed by operator",
        actor: "admin",
        created_at: daysAgo(2),
      },
      {
        id: "led_13",
        deletion_generation: 13,
        deleted_count: 3,
        sources_purged: true,
        reason: "PII contact details purged after client offboarding",
        actor: "admin",
        created_at: daysAgo(8),
      },
      {
        id: "led_12",
        deletion_generation: 12,
        deleted_count: 2,
        sources_purged: false,
        reason: "Incorrect port assumption causing repeated agent failures",
        actor: "admin",
        created_at: daysAgo(16),
      },
    ]

    // Seed Recent Cross-Agent Activity Feed
    this.activity = [
      {
        id: "act_01",
        type: "recall",
        agent_kind: "cursor",
        summary: "Cursor recalled 6 project memories (11ms, 0 LLM tokens)",
        detail: "mode=lookup · scope=project · Engram MCP",
        scope: "project",
        created_at: minsAgo(3),
      },
      {
        id: "act_02",
        type: "save",
        agent_kind: "claude-code",
        summary: "Claude Code wrapped session & created open-loop handoff to Codex",
        detail: "slot=handoff.suppression_replay_tests",
        scope: "project",
        memory_id: "mem_05e",
        created_at: minsAgo(24),
      },
      {
        id: "act_03",
        type: "consolidation",
        agent_kind: "human",
        summary: "Sleep consolidation compressed 19 episodes & updated FSRS decay",
        detail: "queue drained · 6 graph edges linked · $0.008",
        created_at: minsAgo(38),
      },
      {
        id: "act_04",
        type: "save",
        agent_kind: "antigravity",
        summary: "Antigravity proposed budget tuning decision (queued for review)",
        detail: "session -> project · pending_review",
        scope: "session",
        memory_id: "mem_17r",
        created_at: hoursAgo(2),
      },
      {
        id: "act_05",
        type: "save",
        agent_kind: "cursor",
        summary: "Cursor proposed global PR style preference (queued for review)",
        detail: "session -> global · confidence 84%",
        scope: "session",
        memory_id: "mem_15p",
        created_at: hoursAgo(3),
      },
      {
        id: "act_06",
        type: "save",
        agent_kind: "gemini-cli",
        summary: "Gemini CLI triggered slot conflict on cortex.embedding_model",
        detail: "Marked [CONTESTED] against OpenCode record",
        scope: "project",
        memory_id: "mem_21cb",
        created_at: hoursAgo(4),
      },
      {
        id: "act_07",
        type: "wrap",
        agent_kind: "codex",
        summary: "Codex CLI wrapped Nexus Gateway refactor (2 reinforced, 1 pending)",
        detail: "scope=workspace · work-acme",
        scope: "workspace",
        memory_id: "mem_16q",
        created_at: hoursAgo(5),
      },
    ]
  }

  getOverview(): OverviewResponse {
    const active = this.memories.filter((m) => m.status === "active").length
    const pendingReview = this.reviews.filter((r) => r.state === "open").length
    const openConflicts = this.conflicts.filter((c) => c.state === "open").length
    const dormant = this.memories.filter((m) => m.status === "dormant").length
    const forgotten = this.memories.filter((m) => m.status === "forgotten").length + this.suppressions.length

    const byScope: Record<string, number> = {
      global: 0,
      workspace: 0,
      project: 0,
      session: 0,
      agent_private: 0,
    }
    const byTier: Record<string, number> = {
      working: 0,
      episodic: 0,
      semantic: 0,
      procedural: 0,
      prospective: 0,
    }
    const byAgent: Record<string, number> = {
      "claude-code": 0,
      codex: 0,
      cursor: 0,
      opencode: 0,
      "gemini-cli": 0,
      antigravity: 0,
    }

    for (const m of this.memories) {
      if (m.status === "forgotten" || m.status === "rejected") continue
      byScope[m.scope] = (byScope[m.scope] ?? 0) + 1
      byTier[m.tier] = (byTier[m.tier] ?? 0) + 1
      if (m.agent_kind !== "human") {
        byAgent[m.agent_kind] = (byAgent[m.agent_kind] ?? 0) + 1
      }
    }

    // Weight agent activity by token write counts for richer observability
    for (const tok of this.tokens) {
      if (tok.status === "active" && tok.agent_kind !== "human") {
        byAgent[tok.agent_kind] = tok.write_count
      }
    }

    return {
      counts: {
        total: this.memories.filter((m) => m.status !== "forgotten").length,
        active,
        pending_review: pendingReview,
        conflicts: openConflicts,
        dormant,
        forgotten,
        entities: this.nodes.length,
        mental_models: this.cards.length,
        active_tokens: this.tokens.filter((t) => t.status === "active").length,
      },
      by_scope: byScope,
      by_tier: byTier,
      by_agent: byAgent,
      budget: {
        today_usd: this.spend.today_usd,
        cap_usd: this.settings.daily_cost_cap_usd,
        today_tokens: this.spend.today_tokens,
        token_cap: this.settings.daily_token_cap,
        circuit_open:
          this.spend.today_usd >= this.settings.daily_cost_cap_usd ||
          this.spend.today_tokens >= this.settings.daily_token_cap,
      },
      worker: { ...this.worker },
      recent_activity: [...this.activity],
    }
  }

  consolidate(): ConsolidationResult {
    const ranAt = new Date().toISOString()
    const processed = Math.max(this.worker.queue_depth, 3)
    this.worker.last_consolidation_at = ranAt
    this.worker.queue_depth = 0
    this.spend.today_usd = Number((this.spend.today_usd + 0.006).toFixed(4))
    this.spend.today_tokens += 4_120

    this.pushActivity({
      type: "consolidation",
      agent_kind: "human",
      summary: `Manual sleep consolidation compressed ${processed} episodes & refreshed FSRS scores`,
      detail: `duration=640ms · +$0.006`,
    })

    return {
      ok: true,
      compressed_episodes: processed,
      decayed_records: 4,
      entities_linked: 2,
      conflicts_detected: 0,
      duration_ms: 640,
      ran_at: ranAt,
    }
  }

  listMemories(params: MemoryQueryParams = {}): {
    items: MemoryRecord[]
    total: number
  } {
    let list = this.memories.filter((m) => m.status !== "forgotten")

    // Bi-temporal time-travel filter
    if (params.as_of) {
      const targetTs = new Date(params.as_of).getTime()
      if (!Number.isNaN(targetTs)) {
        list = list
          .map((m) => {
            const versions = this.versionsByMemory.get(m.id) ?? []
            const match = [...versions]
              .reverse()
              .find((v) => {
                const vf = new Date(v.valid_from).getTime()
                const vu = v.valid_until ? new Date(v.valid_until).getTime() : Infinity
                return vf <= targetTs && targetTs < vu
              })
            if (match) {
              return {
                ...m,
                content: match.content,
                version: match.version,
                valid_from: match.valid_from,
                valid_until: match.valid_until,
                status:
                  m.status === "superseded" && !match.valid_until
                    ? "active"
                    : m.status,
              }
            }
            const vf = new Date(m.valid_from).getTime()
            const vu = m.valid_until ? new Date(m.valid_until).getTime() : Infinity
            if (vf <= targetTs && targetTs < vu) return m
            return null
          })
          .filter((x): x is MemoryRecord => x !== null)
      }
    }

    if (params.q && params.q.trim()) {
      const q = params.q.toLowerCase().trim()
      list = list.filter(
        (m) =>
          m.content.toLowerCase().includes(q) ||
          m.context.toLowerCase().includes(q) ||
          (m.slot_key && m.slot_key.toLowerCase().includes(q)) ||
          (m.quote && m.quote.toLowerCase().includes(q)) ||
          m.id.toLowerCase().includes(q) ||
          (m.project_name && m.project_name.toLowerCase().includes(q)),
      )
    }

    if (params.scope && params.scope !== "all") {
      list = list.filter((m) => m.scope === params.scope)
    }
    if (params.tier && params.tier !== "all") {
      list = list.filter((m) => m.tier === params.tier)
    }
    if (params.kind && params.kind !== "all") {
      list = list.filter((m) => m.kind === params.kind)
    }
    if (params.status && params.status !== "all") {
      list = list.filter((m) => m.status === params.status)
    }
    if (params.agent && params.agent !== "all") {
      list = list.filter((m) => m.agent_kind === params.agent)
    }
    if (params.project_id && params.project_id !== "all") {
      list = list.filter((m) => m.project_id === params.project_id)
    }
    if (params.workspace && params.workspace !== "all") {
      list = list.filter((m) => m.workspace === params.workspace)
    }

    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
    })

    const total = list.length
    const offset = params.offset ?? 0
    const limit = params.limit ?? 100
    return { items: list.slice(offset, offset + limit), total }
  }

  getMemoryDetail(id: string): MemoryDetailResponse | null {
    const memory = this.memories.find((m) => m.id === id)
    if (!memory) return null
    const versions = this.versionsByMemory.get(id) ?? []
    const sources = this.sourcesByMemory.get(id) ?? []
    const events = this.eventsByMemory.get(id) ?? []
    const entities = this.nodes.filter((n) => n.cited_memory_ids.includes(id))
    const edges = this.edges.filter((e) => e.memory_id === id)
    const conflicts = this.conflicts.filter(
      (c) => c.memory_a_id === id || c.memory_b_id === id,
    )
    return {
      memory,
      versions,
      sources,
      events,
      entities,
      edges,
      conflicts,
    }
  }

  createHumanMemory(payload: CreateHumanMemoryPayload): MemoryRecord {
    const now = new Date().toISOString()
    const id = this.nextId("mem")
    const project = this.projects.find((p) => p.id === payload.project_id)
    const slotKey =
      payload.subject && payload.attribute
        ? `${payload.subject}.${payload.attribute}`
        : undefined
    const record: MemoryRecord = {
      id,
      content: payload.content.trim(),
      context: payload.context.trim(),
      scope: payload.scope,
      tier: payload.tier,
      kind: payload.kind,
      status: "active",
      trust: "human",
      evidence_type: "explicit",
      agent_kind: "human",
      project_id: project?.id,
      project_name: project?.name,
      workspace: payload.workspace || project?.workspace || "personal",
      slot_key: slotKey,
      subject: payload.subject || undefined,
      attribute: payload.attribute || undefined,
      importance: payload.importance,
      confidence: 1.0,
      pinned: payload.pinned || payload.is_user_rule,
      is_user_rule: payload.is_user_rule,
      version: 1,
      fsrs_stability_days: payload.is_user_rule ? 120 : 60,
      fsrs_retrievability: 1.0,
      valid_from: now,
      valid_until: null,
      recorded_at: now,
      updated_at: now,
    }
    this.memories.unshift(record)
    this.versionsByMemory.set(id, [
      {
        version: 1,
        content: record.content,
        valid_from: now,
        valid_until: null,
        recorded_at: now,
        superseded_by: null,
        reason: payload.is_user_rule
          ? "Created as [user-approved rule] by human operator"
          : "Created directly by human operator",
        changed_by: "human",
      },
    ])
    this.eventsByMemory.set(id, [
      {
        id: this.nextId("evt"),
        action: "human_create",
        actor: "human",
        note: `Direct human-trust memory (${record.scope})`,
        created_at: now,
      },
    ])
    this.pushActivity({
      type: "save",
      agent_kind: "human",
      summary: payload.is_user_rule
        ? "Human created [user-approved rule]"
        : "Human added direct memory",
      detail: record.content.slice(0, 72),
      scope: record.scope,
      memory_id: id,
    })
    return record
  }

  patchMemory(id: string, { expected_version, ...patch }: MemoryPatch): MemoryRecord | null {
    const idx = this.memories.findIndex((m) => m.id === id)
    if (idx === -1) return null
    const prev = this.memories[idx]
    if (expected_version !== undefined && expected_version !== prev.version) {
      throw new Error(
        `Version conflict: expected v${expected_version}, current is v${prev.version}`,
      )
    }
    const now = new Date().toISOString()
    const contentChanged =
      patch.content !== undefined && patch.content.trim() !== prev.content

    const next: MemoryRecord = {
      ...prev,
      ...patch,
      content: patch.content !== undefined ? patch.content.trim() : prev.content,
      version: contentChanged ? prev.version + 1 : prev.version,
      updated_at: now,
    }
    this.memories[idx] = next

    if (contentChanged) {
      const vers = this.versionsByMemory.get(id) ?? []
      if (vers.length > 0) {
        vers[vers.length - 1] = {
          ...vers[vers.length - 1],
          valid_until: now,
        }
      }
      vers.push({
        version: next.version,
        content: next.content,
        valid_from: now,
        valid_until: null,
        recorded_at: now,
        superseded_by: null,
        reason: "Inline edit via Memory Inspector",
        changed_by: "human",
      })
      this.versionsByMemory.set(id, vers)
    }

    const evts = this.eventsByMemory.get(id) ?? []
    evts.unshift({
      id: this.nextId("evt"),
      action:
        patch.pinned !== undefined && patch.pinned !== prev.pinned
          ? patch.pinned
            ? "pinned"
            : "unpinned"
          : "edited",
      actor: "human",
      note: contentChanged ? `Updated to v${next.version}` : "Metadata updated",
      created_at: now,
    })
    this.eventsByMemory.set(id, evts)
    return next
  }

  supersedeMemory(
    id: string,
    payload: { new_content: string; reason: string; valid_from?: string },
  ): { old_id: string; new_memory: MemoryRecord } | null {
    const prev = this.memories.find((m) => m.id === id)
    if (!prev) return null
    const now = new Date().toISOString()
    const validFrom = payload.valid_from || now
    const newId = this.nextId("mem")

    prev.status = "superseded"
    prev.valid_until = validFrom
    prev.superseded_by = newId
    prev.updated_at = now

    const newMemory: MemoryRecord = {
      ...prev,
      id: newId,
      content: payload.new_content.trim(),
      status: "active",
      trust: "human",
      agent_kind: "human",
      version: prev.version + 1,
      valid_from: validFrom,
      valid_until: null,
      recorded_at: now,
      updated_at: now,
      superseded_by: null,
      fsrs_retrievability: 1.0,
    }
    this.memories.unshift(newMemory)

    const prevVersions = (this.versionsByMemory.get(id) ?? []).map((v, i, arr) =>
      i === arr.length - 1 ? { ...v, valid_until: validFrom, superseded_by: newId } : v,
    )
    this.versionsByMemory.set(id, prevVersions)
    this.versionsByMemory.set(newId, [
      ...prevVersions,
      {
        version: newMemory.version,
        content: newMemory.content,
        valid_from: validFrom,
        valid_until: null,
        recorded_at: now,
        superseded_by: null,
        reason: payload.reason,
        changed_by: "human",
      },
    ])
    this.eventsByMemory.set(newId, [
      {
        id: this.nextId("evt"),
        action: "superseded_predecessor",
        actor: "human",
        note: `Supersedes ${id}: ${payload.reason}`,
        created_at: now,
      },
    ])
    this.pushActivity({
      type: "save",
      agent_kind: "human",
      summary: `Superseded ${id} -> ${newId}`,
      detail: payload.reason,
      scope: newMemory.scope,
      memory_id: newId,
    })

    return { old_id: id, new_memory: newMemory }
  }

  listReviews(state: "open" | "resolved" = "open"): ReviewQueueItem[] {
    return this.reviews.filter((r) => r.state === state)
  }

  resolveReview(
    id: string,
    payload: {
      decision: "approve" | "reject"
      edited_content?: string
      target_scope?: ScopeKind
      note?: string
    },
  ): ReviewQueueItem | null {
    const item = this.reviews.find((r) => r.id === id)
    if (!item) return null
    const now = new Date().toISOString()
    item.state = "resolved"
    item.decision = payload.decision
    item.resolved_at = now
    item.resolution_note = payload.note
    if (payload.target_scope) item.target_scope = payload.target_scope
    if (payload.edited_content && payload.edited_content.trim()) {
      item.content = payload.edited_content.trim()
    }

    const mem = this.memories.find((m) => m.id === item.memory_id)
    if (mem) {
      if (payload.decision === "approve") {
        mem.status = "active"
        mem.scope = item.target_scope
        mem.content = item.content
        mem.trust = payload.edited_content ? "human" : "user_stated_verified"
        mem.updated_at = now
      } else {
        mem.status = "rejected"
        mem.updated_at = now
      }
    }

    this.settings.telemetry_count += 1
    this.pushActivity({
      type: payload.decision === "approve" ? "review_approved" : "review_rejected",
      agent_kind: "human",
      summary:
        payload.decision === "approve"
          ? `Approved ${item.memory_id} into ${item.target_scope} scope (+1 telemetry pair)`
          : `Rejected proposed memory ${item.memory_id} (+1 telemetry pair)`,
      detail: payload.note || item.content.slice(0, 68),
      scope: item.target_scope,
      memory_id: item.memory_id,
    })

    return item
  }

  listConflicts(state: "open" | "resolved" = "open"): ConflictDetail[] {
    return this.conflicts
      .filter((c) => c.state === state)
      .map((c) => ({
        ...c,
        memory_a: this.memories.find((m) => m.id === c.memory_a_id) ?? c.memory_a,
        memory_b: this.memories.find((m) => m.id === c.memory_b_id) ?? c.memory_b,
      }))
  }

  resolveConflict(
    id: string,
    payload: {
      action: "keep_a" | "keep_b" | "keep_both" | "merge"
      merged_content?: string
      note?: string
    },
  ): ConflictDetail | null {
    const conf = this.conflicts.find((c) => c.id === id)
    if (!conf) return null
    const now = new Date().toISOString()
    const memA = this.memories.find((m) => m.id === conf.memory_a_id)
    const memB = this.memories.find((m) => m.id === conf.memory_b_id)

    if (payload.action === "keep_a" && memA && memB) {
      memA.status = "active"
      memA.updated_at = now
      memB.status = "superseded"
      memB.valid_until = now
      memB.superseded_by = memA.id
      memB.updated_at = now
    } else if (payload.action === "keep_b" && memA && memB) {
      memB.status = "active"
      memB.updated_at = now
      memA.status = "superseded"
      memA.valid_until = now
      memA.superseded_by = memB.id
      memA.updated_at = now
    } else if (payload.action === "keep_both" && memA && memB) {
      memA.status = "active"
      memB.status = "active"
      memB.scope = memB.scope === "project" ? "session" : "workspace"
      memA.updated_at = now
      memB.updated_at = now
    } else if (payload.action === "merge" && memA && memB) {
      const merged = this.createHumanMemory({
        content: payload.merged_content?.trim() || `${memA.content} / ${memB.content}`,
        context: `Merged resolution for contested slot ${conf.slot_key}`,
        scope: memA.scope,
        tier: memA.tier,
        kind: memA.kind,
        workspace: memA.workspace,
        project_id: memA.project_id,
        subject: memA.subject,
        attribute: memA.attribute,
        importance: Math.max(memA.importance, memB.importance),
        pinned: false,
        is_user_rule: false,
      })
      memA.status = "superseded"
      memA.valid_until = now
      memA.superseded_by = merged.id
      memB.status = "superseded"
      memB.valid_until = now
      memB.superseded_by = merged.id
    }

    conf.state = "resolved"
    conf.resolution_action = payload.action
    conf.resolution_note = payload.note
    conf.resolved_at = now
    this.settings.telemetry_count += 1

    this.pushActivity({
      type: "conflict_resolved",
      agent_kind: "human",
      summary: `Resolved [CONTESTED] slot ${conf.slot_key} via ${payload.action}`,
      detail: payload.note || conf.reason.slice(0, 72),
    })

    return conf
  }

  getGraph(): { nodes: GraphNode[]; edges: GraphEdge[] } {
    return {
      nodes: [...this.nodes],
      edges: [...this.edges],
    }
  }

  getCards(): MentalModelCard[] {
    return [...this.cards]
  }

  refreshCard(id: string): MentalModelCard | null {
    const card = this.cards.find((c) => c.id === id)
    if (!card) return null
    card.version += 1
    card.updated_at = new Date().toISOString()
    card.confidence = Math.min(0.99, Number((card.confidence + 0.01).toFixed(2)))
    this.spend.today_usd = Number((this.spend.today_usd + 0.003).toFixed(4))
    this.spend.today_tokens += 1_850
    return { ...card }
  }

  listProjects(): ProjectRecord[] {
    return this.projects.map((p) => ({
      ...p,
      memory_count: this.memories.filter(
        (m) => m.project_id === p.id && m.status !== "forgotten",
      ).length,
    }))
  }

  createProject(payload: CreateProjectPayload): ProjectRecord {
    const slug =
      payload.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || this.nextId("project")
    if (this.projects.some((p) => p.slug === slug)) {
      throw new Error(`Project slug "${slug}" is already registered`)
    }
    const record: ProjectRecord = {
      id: this.nextId("proj"),
      slug,
      name: payload.name,
      workspace: payload.workspace || "personal",
      git_remote: payload.git_remote,
      isolated: Boolean(payload.isolated),
      memory_count: 0,
      created_at: new Date().toISOString(),
    }
    this.projects.push(record)
    return { ...record }
  }

  listTokens(): AgentTokenSummary[] {
    return [...this.tokens]
  }

  mintToken(payload: MintTokenPayload): MintTokenResponse {
    const rand = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 14)
    const token = `ctx_live_${rand}`
    const record: AgentTokenSummary = {
      id: this.nextId("tok"),
      label: payload.label.trim(),
      agent_kind: payload.agent_kind,
      machine_name: payload.machine_name.trim(),
      trust_level: payload.trust_level,
      max_write_scope: payload.max_write_scope,
      allowed_workspaces:
        payload.allowed_workspaces.length > 0 ? payload.allowed_workspaces : ["personal"],
      token_prefix: token.slice(0, 13),
      last_seen_at: null,
      write_count: 0,
      status: "active",
      created_at: new Date().toISOString(),
    }
    this.tokens.unshift(record)
    this.pushActivity({
      type: "token_minted",
      agent_kind: payload.agent_kind,
      summary: `Minted install token for ${record.label}`,
      detail: `machine=${record.machine_name} · max_scope=${record.max_write_scope}`,
    })
    return { token, record }
  }

  revokeToken(
    id: string,
    quarantineWrites: boolean,
  ): { record: AgentTokenSummary; quarantined_count: number } | null {
    const tok = this.tokens.find((t) => t.id === id)
    if (!tok) return null
    tok.status = quarantineWrites ? "quarantined" : "revoked"
    let quarantinedCount = 0
    if (quarantineWrites) {
      for (const m of this.memories) {
        if (m.install_id === id && m.status === "active") {
          m.status = "invalidated"
          m.updated_at = new Date().toISOString()
          quarantinedCount += 1
        }
      }
    }
    this.pushActivity({
      type: "token_revoked",
      agent_kind: tok.agent_kind,
      summary: quarantineWrites
        ? `Revoked & quarantined ${tok.label} (${quarantinedCount} writes isolated)`
        : `Revoked install token ${tok.label}`,
      detail: `prefix=${tok.token_prefix}`,
    })
    return { record: { ...tok }, quarantined_count: quarantinedCount }
  }

  previewForget(payload: {
    query?: string
    ids?: string[]
    scope?: string
  }): { candidates: MemoryRecord[] } {
    if (payload.ids && payload.ids.length > 0) {
      const set = new Set(payload.ids)
      return {
        candidates: this.memories.filter(
          (m) => set.has(m.id) && m.status !== "forgotten",
        ),
      }
    }
    const q = (payload.query ?? "").toLowerCase().trim()
    let list = this.memories.filter((m) => m.status !== "forgotten")
    if (payload.scope && payload.scope !== "all") {
      list = list.filter((m) => m.scope === payload.scope)
    }
    if (q) {
      list = list.filter(
        (m) =>
          m.content.toLowerCase().includes(q) ||
          m.context.toLowerCase().includes(q) ||
          (m.slot_key && m.slot_key.toLowerCase().includes(q)) ||
          (m.quote && m.quote.toLowerCase().includes(q)) ||
          m.id.toLowerCase().includes(q),
      )
    }
    return { candidates: list }
  }

  executeForget(payload: {
    ids: string[]
    reason: string
    purge_sources?: boolean
  }): DeletionReceipt {
    const now = new Date().toISOString()
    this.deletionGeneration += 1
    const gen = this.deletionGeneration
    const deletedIds: string[] = []

    for (const id of payload.ids) {
      const m = this.memories.find((x) => x.id === id)
      if (!m || m.status === "forgotten") continue
      m.status = "forgotten"
      m.updated_at = now
      if (payload.purge_sources) {
        m.quote = undefined
        this.sourcesByMemory.delete(id)
      }
      deletedIds.push(id)

      const words = m.content.split(/\s+/).filter(Boolean)
      this.suppressions.unshift({
        id: this.nextId("sup"),
        content_hash: sha256HexStub(m.content),
        shingle_count: Math.max(4, Math.max(1, words.length - 2)),
        scope: m.scope,
        deletion_generation: gen,
        reason: payload.reason,
        created_at: now,
      })
    }

    // Also close any open review/conflict referencing deleted ids
    const delSet = new Set(deletedIds)
    for (const r of this.reviews) {
      if (delSet.has(r.memory_id) && r.state === "open") {
        r.state = "resolved"
        r.decision = "reject"
        r.resolved_at = now
        r.resolution_note = `Forgotten (gen ${gen})`
      }
    }

    this.ledger.unshift({
      id: `led_${gen}`,
      deletion_generation: gen,
      deleted_count: deletedIds.length,
      sources_purged: Boolean(payload.purge_sources),
      reason: payload.reason,
      actor: "admin",
      created_at: now,
    })

    this.pushActivity({
      type: "forget",
      agent_kind: "human",
      summary: `Executed 2-step forget on ${deletedIds.length} record(s) [gen #${gen}]`,
      detail: `${payload.purge_sources ? "Sources purged · " : ""}${payload.reason}`,
    })

    return {
      receipt_id: this.nextId("rcpt"),
      deletion_generation: gen,
      deleted_ids: deletedIds,
      deleted_count: deletedIds.length,
      suppressions_created: deletedIds.length,
      sources_purged: Boolean(payload.purge_sources),
      reason: payload.reason,
      executed_at: now,
    }
  }

  getSuppressions(): SuppressionsResponse {
    return {
      items: [...this.suppressions],
      deletion_generation: this.deletionGeneration,
      ledger: [...this.ledger],
    }
  }

  replaySuppressions(): ReplayVerificationResult {
    const activeCount = this.memories.filter((m) => m.status !== "forgotten").length
    return {
      ok: true,
      deletion_generation: this.deletionGeneration,
      checked_records: activeCount,
      re_suppressed_count: 0,
      verified_at: new Date().toISOString(),
      message: `Verified ${activeCount} live memories against ${this.suppressions.length} hash/shingle suppressions (gen #${this.deletionGeneration}). Zero resurrected records detected.`,
    }
  }

  getSettings(): SettingsResponse {
    return { ...this.settings }
  }

  patchSettings(patch: Partial<SettingsResponse>): SettingsResponse {
    this.settings = {
      ...this.settings,
      ...patch,
      telemetry_count: this.settings.telemetry_count,
    }
    return { ...this.settings }
  }
}

export const previewStore = new InteractivePreviewStore()
