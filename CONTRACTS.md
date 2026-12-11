# Engram MCP — Canonical Architecture & Interface Contracts

Single source of truth for all parallel packages (`@cortex/kernel`, `@cortex/db`, `@cortex/server`, `@cortex/dashboard`, `@cortex/adapters`).

---

## 1. Domain Vocabulary & Scopes

- **Scopes (`ScopeKind`)**: `"session" | "project" | "workspace" | "global" | "agent_private"`
  - Note: `"user"` from legacy `opencode-memory` maps to `"global"`.
  - `global`: readable across authorized workspaces; agent writes require human review unless verified user-stated preference/fact.
  - `workspace`: sharing boundary across projects in the same workspace (e.g. `personal`, `work-acme`).
  - `project`: canonical repository (`git:<hmac16>` / `.cortex.json` / root commit / registered slug). Isolated projects (`projects.isolated = true`) can read `global` but cannot promote/write up to `global` or `workspace`.
  - `session`: originating session; human/observer rows readable across same-project sessions; unreviewed agent session writes readable ONLY in originating session.
  - `agent_private`: originating `agent_kind` + `project_id` only (for harness-specific quirks).
- **Memory Tiers (`MemoryTier`)**: `"working" | "episodic" | "semantic" | "procedural" | "prospective"`
- **Memory Kinds (`MemoryKind`)**:
  - Core: `"fact" | "preference" | "decision" | "procedure" | "gotcha" | "event" | "task-state" | "tool-outcome" | "personal-fact" | "project-context" | "goal" | "open-loop" | "condensed"`
  - Learning profile (`?profiles=learning`): `"prior-knowledge" | "quiz-attempt" | "demonstrated-skill" | "misconception" | "hint-required" | "teaching-intervention" | "retention-check" | "learning-preference" | "next-review"`
  - Research profile (`?profiles=research`): `"idea" | "hypothesis" | "claim" | "source" | "quotation" | "evidence" | "counter-evidence" | "experiment" | "open-question" | "conclusion" | "superseded-conclusion"`
- **Memory Status (`MemoryStatus`)**: `"active" | "pending_review" | "superseded" | "invalidated" | "conflicted" | "dormant" | "archived" | "rejected" | "forgotten"`
- **Trust Tiers (`TrustLevel`)**: `"human" | "user_stated_verified" | "user_stated" | "observed" | "tool" | "inferred" | "external"`
- **Evidence Types (`EvidenceType`)**: `"explicit" | "observed" | "inferred" | "source" | "quiz" | "tool" | "agent_report"`

---

## 2. MCP Surface (`POST /mcp` — Stateless Streamable HTTP)

Supports MCP protocol revisions `2026-07-28` (stateless, no `Mcp-Session-Id`, no `Roots`, no `Sampling`), `2025-11-25`, and `2025-06-18`.

### 5 Core Tools (Default)
1. **`memory_context`**:
   - Input: `{ cwd?, git_remote?, git_root_commit?, branch?, project?, workspace?, task?, client_session_ref? }`
   - Output: `{ ctx, project: { id, slug, name, workspace, resolved_by }, briefing, pending_conflicts, open_loops, recent_count }`
2. **`memory_recall`**:
   - Input: `{ query?, ctx?, project?, workspace?, scope?: "auto"|"project"|"workspace"|"global"|"all_projects", mode?: "lookup"|"recent"|"history"|"synthesize", kinds?, time_range?: { from?, to? }, as_of?, known_at?, max_tokens?: number (default 1500, max 4000), limit?: number (default 8), include_history?: boolean, include_dormant?: boolean }`
   - Output: `{ mode, abstained, effective_scope, receipt_id, items: RecallItem[], synthesis?: { answer, cited_ids } }`
   - Rules: `lookup` & `recent` NEVER call an LLM; passive impressions earn **0 reinforcement credit**.
3. **`memory_save`**:
   - Input: `{ ctx?, project?, workspace?, client_op_id: string, used_receipts?: string[], items: SaveMemoryItem[] (1..10) }`
   - Each `SaveMemoryItem`: `{ content (1..1500 chars), context (>=10 chars, rejects "general"), kind, tier?, scope_hint?, evidence_type?, quote?, quote_attestation?, subject?, attribute?, qualifiers?, valid_from?, supersedes_id?, expected_version?, importance?: 1..10, trigger_paths?: string[], trigger_terms?: string[], handoff_to?: string, applies_to_agents?: string[] }`
   - Output: `{ results: Array<{ index, id?, status: "active"|"pending_review"|"merged"|"duplicate"|"rejected", reason?, version?, conflicts?: string[] }> }`
4. **`memory_wrap`**:
   - Input: `{ ctx?, project?, workspace?, client_op_id: string, summary: string, outcomes?: string[], decisions?: string[], next_steps?: string[], handoff_to?: string, facts?: SaveMemoryItem[], used_ids?: string[], wrong_ids?: string[], artifacts?: string[], commits?: Array<{ sha, subject, files? }> }`
   - Output: `{ wrap_id, stored_count, pending_review_count, open_loops_created, reinforced_count, flagged_wrong_count, conflicts: string[], report: string }`
5. **`memory_revise`**:
   - Input: `{ ctx?, project?, workspace?, id: string, action: "correct"|"invalidate"|"pin"|"unpin"|"merge"|"forget", new_content?, merge_into?, expected_version?, reason: string, client_op_id?: string }`
   - Output: `{ id, action, status, new_id?, review_id?, deletion_receipt?: DeletionReceipt, message }`

### Optional Domain Tools (`?profiles=learning,research`)
- `learning_record_attempt` / `learning_due_reviews`
- `research_add_claim` / `research_list_claims`

### Prompts & Resources
- Prompts: `session_start`, `wrap_up`, `resolve_conflicts`
- Resources: `memory://system/map`, `memory://profile`, `memory://project/{id}/card`, `memory://review/pending`

---

## 3. Dashboard REST API (`/api/v1/*`)

Authenticated via admin session cookie (`cortex_admin_session`) OR `X-Cortex-Admin-Token` header.
Health probes (unauthenticated, data-free): `GET /health`, `GET /ready`.

- **Auth**
  - `POST /api/v1/auth/login` `{ password }` → `{ ok: true, mode: "live"|"memory-store" }`
  - `POST /api/v1/auth/logout` → `{ ok: true }`
  - `GET /api/v1/auth/me` → `{ authenticated, principal_id, storage_mode, version }`
- **Overview & Health**
  - `GET /api/v1/overview` → `{ counts: { total, active, pending_review, conflicts, dormant, forgotten, entities, mental_models, active_tokens }, by_scope, by_tier, by_agent, budget: { today_usd, cap_usd, today_tokens, token_cap, circuit_open }, worker: { last_consolidation_at, running, queue_depth }, recent_activity: ActivityEvent[] }`
  - `POST /api/v1/worker/consolidate` → triggers manual sleep-consolidation pass, returns summary
- **Memories & Time-Travel**
  - `GET /api/v1/memories?q=&scope=&project_id=&workspace=&tier=&kind=&status=&agent=&as_of=&limit=&offset=` → `{ items: MemoryRecord[], total }`
  - `GET /api/v1/memories/:id` → `{ memory, versions: MemoryVersion[], sources: MemorySource[], events: MemoryEvent[], entities: EntityRecord[], edges: EdgeRecord[], conflicts: ConflictRecord[] }`
  - `POST /api/v1/memories` → human-trust direct create (`trust = "human"`)
  - `PATCH /api/v1/memories/:id` `{ content?, pinned?, scope?, importance?, status?, expected_version? }` → updated `MemoryRecord`
  - `POST /api/v1/memories/:id/supersede` `{ new_content, reason, valid_from? }` → `{ old_id, new_memory }`
- **Review Queue & Conflicts**
  - `GET /api/v1/reviews?state=open|resolved` → `{ items: ReviewQueueItem[] }`
  - `POST /api/v1/reviews/:id/resolve` `{ decision: "approve"|"reject", edited_content?, target_scope?, note? }` → resolves review + logs `training_telemetry` preference pair
  - `GET /api/v1/conflicts?state=open|resolved` → `{ items: ConflictDetail[] }`
  - `POST /api/v1/conflicts/:id/resolve` `{ winner_memory_id? | action: "keep_a"|"keep_b"|"keep_both"|"merge", merged_content?, note? }`
- **Knowledge Graph & Living Mental Models (Cards)**
  - `GET /api/v1/graph?workspace=&project_id=&limit=80` → `{ nodes: GraphNode[], edges: GraphEdge[] }`
  - `GET /api/v1/cards?workspace=&project_id=` → `{ items: MentalModelCard[] }`
  - `POST /api/v1/cards/:id/refresh` → refreshes a Mental Model card
- **Agent Registry, Tokens & Setup Hub**
  - `GET /api/v1/projects` → `{ items: ProjectRecord[] }`
  - `POST /api/v1/projects` `{ name, workspace, git_remote?, isolated? }` → created `ProjectRecord`
  - `GET /api/v1/tokens` → `{ items: AgentTokenSummary[] }` (never returns plaintext token after creation)
  - `POST /api/v1/tokens` `{ label, agent_kind, machine_name, trust_level, max_write_scope, allowed_workspaces? }` → `{ token: "ctx_...", record: AgentTokenSummary }`
  - `POST /api/v1/tokens/:id/revoke` `{ quarantine_writes?: boolean }` → revokes token & optionally quarantines all writes from that install
  - `GET /api/v1/setup/snippets` → ready-to-copy MCP + hook snippets for Claude Code, Codex CLI, Cursor, OpenCode, Gemini CLI, Antigravity
- **Forget, Suppressions & Audit Ledger**
  - `POST /api/v1/forget/preview` `{ query?, ids?, scope? }` → `{ candidates: MemoryRecord[] }`
  - `POST /api/v1/forget/execute` `{ ids: string[], reason: string, purge_sources?: boolean, confirm: true }` → `DeletionReceipt`
  - `GET /api/v1/suppressions` → `{ items: SuppressionRecord[], deletion_generation: number, ledger: DeletionLedgerEntry[] }`
  - `POST /api/v1/suppressions/replay` → replays deletion ledger across store (restore verification)
- **Settings & Budget**
  - `GET /api/v1/settings` → `{ daily_cost_cap_usd, daily_token_cap, llm_model, synthesis_model, embedding_model, reranker_mode, vault_sync_enabled, public_oauth_enabled, telemetry_count }`
  - `PATCH /api/v1/settings` → updates runtime caps/flags
