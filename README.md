# Engram

**Shared memory for the coding agents you use, across projects and sessions.**

Engram is a self-hosted memory server with a web dashboard. Connect your agents through the Model Context Protocol (MCP), and they can save decisions, look up earlier work, remember your preferences, and leave tasks for the next session. Each agent gets its own access token. PostgreSQL stores the memories, so they survive a closed terminal or a switch between tools.

![Engram’s knowledge graph in dark mode, with 16 demo entities connected across two projects.](docs/dashboard-graph.png)

*The [dashboard](#dashboard) with built-in demo data. Select a project to see its dependencies and the memories that mention it.*

For example, you and Claude Code decide that an import job should retry once because its upstream feed sometimes stalls. Claude saves the decision and leaves a reminder to test the timeout path. The next day, you open the repository in Codex. Engram can supply the reason for the retry, the relevant project notes, and the unfinished test.

| What you want to remember | What Engram does with it |
| --- | --- |
| “Why did we build it this way?” | Stores decisions with context, evidence and history so another session can retrieve the reasoning. |
| “Where did we leave off?” | Saves session summaries and open tasks, then includes relevant work in the next project briefing. |
| “Use these conventions across my projects.” | Holds approved preferences at global or workspace scope. |
| “That advice is out of date.” | Supports corrections, superseding records, conflicts and historical queries. |
| “Keep important lessons available.” | Uses importance, trust, recency and feedback to rank memories. |
| “Show me what my agents know.” | Provides a dashboard for inspecting records, reviewing proposals, browsing relationships and deleting memories. |

Jump to [architecture](#architecture), [memory and recall](#how-recall-works), [the dashboard](#dashboard), or [setup](#run-engram-locally).

## Architecture

![Engram architecture showing coding clients, the dashboard, authentication and policy, memory operations, the background worker, PostgreSQL and optional model calls.](docs/architecture.png)

Agents call five core tools through `/mcp`. The web dashboard at `/app/` uses the admin API under `/api/v1`. Both read and update the same records, so you can inspect a decision in the browser as soon as an agent saves it.

The repository includes setup snippets for Claude Code, Codex, Cursor, OpenCode, Gemini CLI and Antigravity. A stdio bridge is also available for clients that need a local process to reach the HTTP server. Shared memory depends on clients calling the tools or running a configured hook. The setup screen includes suggested agent instructions for session start, recall, saving and wrap-up.

| Component | Responsibility |
| --- | --- |
| `@cortex/kernel` | Memory types, scope rules, redaction, context signatures, ranking and decay formulas. |
| `@cortex/db` | Project identity, persistence, search, revisions, review decisions and deletion. Includes PostgreSQL and in-memory stores. |
| `@cortex/server` | Bun/Hono HTTP service, MCP tools, admin API, model requests and background consolidation. |
| `@cortex/dashboard` | React interface built with Vite and Tailwind CSS. |
| `@cortex/adapters` | Client configuration generators, Git activity hook and quote-verification helper. |

## A session from start to handoff

![Sequence diagram showing Claude Code opening a context, saving a decision and wrapping a session, followed by Codex opening its own context and retrieving that decision.](docs/agent-handoff.png)

1. **Open the project.** The agent calls `memory_context` with a repository identity and its current task. Engram returns a signed `ctx` handle, a briefing, pending conflicts and open tasks.
2. **Look up earlier work.** The agent calls `memory_recall` when an answer depends on previous decisions or events. Results include memory IDs, scope and trust labels.
3. **Save useful information.** The agent calls `memory_save` with a short fact, decision or procedure and enough context to explain when it applies. Writes pass through scope checks, redaction, duplicate detection and review rules.
4. **Leave a handoff.** The agent calls `memory_wrap` with what happened, decisions made and next steps. It can also identify memories it used or found wrong.
5. **Continue elsewhere.** Another authorized agent opens the same project and gets its own context. It can recall the saved work and continue the outstanding tasks.

Project identity can come from an explicit project reference, a normalized Git remote, or a root commit. This lets different checkouts resolve to the same repository. The server derives a project key from the remote using HMAC.

### The five core tools

| Tool | Typical use | Result |
| --- | --- | --- |
| `memory_context` | “Start work on the import service.” | Project identity, `ctx`, briefing, conflicts and open loops. |
| `memory_recall` | “Why does this job retry?” | Matching records and a recall receipt. Optional synthesis adds an answer with cited memory IDs. |
| `memory_save` | “Remember the retry decision.” | A per-item outcome such as active, pending review, duplicate, merged or rejected. |
| `memory_wrap` | “Save the session and what remains.” | Episode, decisions and prospective tasks, plus feedback on used or incorrect memories. |
| `memory_revise` | “Correct this record.” | Correction, invalidation, pin/unpin, merge or scoped forgetting, subject to permissions. |

Here are example tool arguments for saving the retry decision. Substitute the `ctx` returned by `memory_context`. Keep `client_op_id` stable when retrying the same write so Engram can recognize it.

```json
{
  "ctx": "<ctx returned by memory_context>",
  "client_op_id": "import-retry-decision-001",
  "items": [
    {
      "content": "The import job retries once after a timeout because the upstream feed sometimes stalls.",
      "context": "Retry policy for the import service's scheduled feed ingestion.",
      "kind": "decision",
      "scope_hint": "project",
      "evidence_type": "agent_report",
      "importance": 7
    }
  ]
}
```

The complete input and output schemas live alongside the tool definitions. [Tool schemas](packages/kernel/src/types.ts) · [Interface contracts](CONTRACTS.md)

## What a memory contains

A memory has content, context, kind, scope, source information and a lifecycle status. It also tracks importance, confidence, strength and stability. These fields let Engram distinguish a recent task update from a durable preference or a procedure worth keeping.

### Five memory tiers

| Tier | Purpose | Example |
| --- | --- | --- |
| Working | Short-lived task state | “The parser migration is in progress.” |
| Episodic | Events and completed work | “We fixed the duplicate import on Friday.” |
| Semantic | Facts, decisions and preferences | “The import job retries once.” |
| Procedural | Steps and recurring lessons | “Run the fixture rebuild before testing parser changes.” |
| Prospective | Unfinished work and reminders | “Add coverage for the timeout path.” |

Prospective items can carry trigger terms, file paths and an intended recipient. They can surface when a later query or project task matches them.

### Five sharing scopes

| Scope | Visibility and use |
| --- | --- |
| `global` | Shared across authorized contexts within the same tenant, for broadly applicable preferences and facts. |
| `workspace` | Shared across projects in a workspace, such as a work or personal collection. |
| `project` | Shared by authorized agents working on that repository. |
| `session` | Bound to the originating session, with additional visibility for human and observer records under the scope policy. |
| `agent_private` | Bound to an agent kind within a project, for client-specific notes. |

Agent tokens constrain workspaces and maximum write scope. Isolated projects suppress workspace memory and cannot promote records into global or workspace scope. Pending agent proposals remain in their originating session while awaiting review. [Scope policy](packages/kernel/src/scope.ts)

## How recall works

![Retrieval pipeline showing six candidate channels, weighted reciprocal rank fusion, memory priors, diversity selection and bounded results.](docs/retrieval.png)

Engram combines several ways of finding a record. PostgreSQL provides vector search, full-text indexes and trigram matching. Entity relationships add another route to relevant memories. Task triggers and timestamps help retrieve unfinished and recent work.

| Channel | What it contributes |
| --- | --- |
| Dense similarity | Meaning-based matches using 1,024-dimensional embeddings stored as `halfvec`, with an HNSW index. Requires stored and query embeddings. |
| Full-text search | Matches words and stems through both `simple` and `english` text-search indexes. |
| Trigram matching | Finds similar wording when text does not match exactly. |
| Entity graph | Finds memories linked to named entities, traversing up to two relationship edges with a hub-degree cap. |
| Prospective triggers | Retrieves unresolved tasks that match query terms or paths. |
| Temporal ordering | Supplies candidates for recent and historical queries. |

The engine merges active channel rankings using **weighted reciprocal rank fusion**. It then adjusts relevance using retrievability, importance, trust, confidence and the working-memory recency signal. **Maximal marginal relevance (MMR)** reduces repeated content in the selected results. A weak query match can return `abstained: true`.

The default result limit is eight records with a 1,500-token content target, configurable up to 4,000 tokens. The implementation permits the first selected record even when it exceeds the requested target, and response framing adds overhead. [Retrieval and ranking implementation](packages/db/src/logic.ts)

### Four recall modes

| Mode | Use it for |
| --- | --- |
| `lookup` | Finding records relevant to a question. This is the default. |
| `recent` | Picking up recent work, even without a query. |
| `history` | Exploring earlier decisions with optional validity and knowledge dates. |
| `synthesize` | Explicitly asking a model to compose an answer from retrieved records with cited IDs. |

When an API key is configured, query-based lookup can call the embedding model. Text generation is used for explicit synthesis. When embeddings are unavailable, the other applicable retrieval channels remain available. [MCP recall handler](packages/server/src/mcp.ts)

## How memories fade and strengthen

Engram gives recent working memory a short-lived boost and gives durable records a slower decay curve. Initial stability reflects the memory's kind and importance.

![Charts computed from the kernel showing the 72-hour working-memory signal, long-term retrievability for three memory kinds, and the effect of five feedback signals on stability.](docs/memory-curves.png)

The working-memory signal follows `exp(-age_hours / 24)` through 72 hours, then drops to zero. Longer-term retrievability follows a power-law curve based on elapsed time and stability. The chart evaluates the TypeScript functions directly. Its example records all have importance 5 and receive no reinforcement in the decay panel.

Feedback changes the next decay curve. A memory explicitly used in a task gains stability, corroboration across sessions adds more, and human confirmation adds the most. Flagging a record as wrong reduces its strength and confidence and sends it for review. Passive retrieval leaves stability unchanged. Repeated `used_ids` feedback has a six-hour cooldown.

Consolidation can move fading records into dormant or archived status. Pins and human-approved rules protect important records from ordinary dormancy. Dormant records can be included in recall when requested. [Memory formulas](packages/kernel/src/cognitive.ts) · [Consolidation rules](packages/db/src/logic.ts)

## Relationships and background consolidation

Engram builds its graph from **saved memories**. An agent or hook has to save a record first. The worker can then extract people, projects, tools, services, decisions and concepts from the text. It does not read your chat history.

![The worker embeds the import decision, extracts relationships and links them to the source. A failed extraction retries with the existing vector.](docs/knowledge-graph.png)

The worker runs every 30 minutes by default. You can also start a pass from **Overview → Consolidation → Run now**.

1. **Embed new memories.** With a configured model API and available budget, the worker stores vectors for semantic search.
2. **Consolidate records.** It merges exact duplicates, checks for conflicts, updates dormant and archived records, and links mentions of known entities.
3. **Extract relationships.** Each pass picks up to 16 active, visible memories that have embeddings and still need extraction, oldest first. Each model call handles up to four records from the same workspace and project. Engram saves the links and records completion for that version of the text.
4. **Refresh summaries.** The worker builds project and user cards from cited memories. A model can summarize the bullets. If Markdown sync is enabled, the worker also processes pending exports.

**Why can a memory show up in search before it appears on the map?** Embedding and extraction finish separately. If extraction fails, a later pass retries it using the existing embedding. If the model returns a valid result with no entities, that version is complete and adds no nodes.

Consolidation and basic cards work without a model. For model calls, Engram checks the daily cost and token limits before sending a request, then records actual usage. The default estimated cost limit is `$0.50` per day. [Worker](packages/server/src/worker.ts) · [Usage accounting](packages/server/src/llm.ts)

## Review, history and forgetting

**Human review controls broader sharing.** Agent writes to global or workspace scope require review, as do preferences, personal facts and several other sensitive memory kinds. Suspicious instruction-like content and disputed records also enter review. The dashboard supports approval, editing and rejection. Review decisions produce telemetry that could support a future model-training workflow. [Write placement](packages/kernel/src/placement.ts)

**Historical queries have two dates.** `as_of` asks what was valid at a given time. `known_at` selects the saved version available at a given time. For example, a deployment location might have changed on March 1 but only been recorded on March 4. These fields help inspect the change and when Engram learned about it. [Historical recall](packages/db/src/engine.ts)

**Deletion leaves a suppression record.** A forget operation removes memory payloads and related derived data within its boundary, advances a deletion generation, and records hashes used to detect reintroduced content. Worker writes check generation fences. A suppression replay can be run after restoring data. External backups and copies follow their own retention policies. [Suppression logic](packages/kernel/src/suppression.ts) · [Store implementation](packages/db/src/engine.ts)

Authentication uses per-install bearer tokens, while signed context handles bind requests to a caller and project. PostgreSQL enforces row-level policies under the runtime role. The kernel also applies secret-pattern redaction and instruction detection to incoming memories. These controls sit alongside human review and visible provenance. [Security kernel](packages/kernel/src/security.ts) · [Database policies](packages/db/migrations/002_rls.sql)

## Dashboard

Open `/app/` and choose **View demo** to try the examples below with sample data in your browser. Choose **Sign in** to inspect your own server. All four screenshots use the demo.

### See what your agents did

**Overview** shows recent saves and recalls, connected agents, pending reviews and the last consolidation run. In this example you can see when Claude Code left a handoff and when Cursor last queried the project.

![Overview in light mode showing recent agent activity, pending reviews, usage by agent and the last consolidation run.](docs/dashboard-overview.png)

### Follow a relationship to its source

Open **Knowledge graph → Map** and select **Nexus Gateway**. The detail panel lists Redis as a dependency. Open the first entry under **Source memories** to read what Cursor saved about the gateway’s rate limiter.

![Nexus Gateway selected in the graph, with its relationship to Redis and the source memory visible in the side panel.](docs/dashboard-entity.png)

Solid arrows show stored relationships. Dashed lines connect entities mentioned in the same memory. Toggle **Shared Memories** to hide those lines. The **Entities** tab lists the nodes, **Summaries** collects the project and user cards, and **Handoffs** shows unfinished work.

### Check conflicting memories

Search for `Nexus` in **Memories**. Cursor recorded AWS Fargate as the staging target. Claude Code reported a move to Fly.io. Both entries are marked **conflicted**. Open either record to inspect its history, then use **Review queue** to resolve the disagreement.

![A search for Nexus showing five memories, including conflicting staging targets from Cursor and Claude Code.](docs/dashboard-memories.png)

Use **Filters** to narrow the list by scope, tier, kind, status or agent. **Show memories as of** lets you inspect an earlier point in time.

Under **Agents & setup** you can issue or revoke tokens, limit access and copy client configurations. **Data & settings** lets you preview a deletion, inspect the deletion ledger and adjust runtime settings.

## Run Engram locally

Install Bun, clone the repository, then run the following from its root. The example uses PowerShell and starts a local in-memory server with sample data. Records reset when that process stops.

```powershell
git clone https://github.com/kaivalyamahajan009-code/engram.git
cd engram
bun install --frozen-lockfile
bun run build:dashboard
$env:HOST = "127.0.0.1"
$env:CORTEX_USE_MEMORY_STORE = "true"
$env:CORTEX_ADMIN_PASSWORD = "local-preview"
bun run dev:server
```

Open `http://127.0.0.1:8787/app/`, enter `local-preview`, and choose **Sign in**.

### Connect your agents

1. Open **Agents & setup** and mint a separate token for each client. Give the clients access to the same workspace.
2. Copy the generated configuration into that client's MCP settings. For local use, the endpoint is `http://127.0.0.1:8787/mcp`.
3. Add the suggested session instructions so the agent knows when to call Engram. Reopen or reload the client as needed to load its MCP configuration.
4. Open the same repository in two clients. Ask the first to save the import retry decision from the example, then ask the second to recall it using Engram.

An optional Git activity hook records commits, changed files and session handoffs. Configure its endpoint, token and workspace through the environment variables documented in the script. [Git activity hook](packages/adapters/scripts/git-episode-hook.mjs) · [Client configuration generator](packages/adapters/scripts/setup-clients.mjs)

`/mcp` accepts JSON-RPC POST requests from clients. Use `/app/` for the browser interface, `/health` for process health and `/ready` for a storage readiness check.

### Persistent storage and hosting

Use PostgreSQL with `vector`, `pg_trgm` and `pgcrypto` for persistent data. The included local Compose stack uses PostgreSQL 17 with pgvector. The production Compose file runs Engram against an external database and publishes its HTTP port on the host loopback interface.

Deployment settings use the `CORTEX_*` prefix, and internal workspace packages use `@cortex/*`. These identifiers support existing installations.

1. Copy `.env.example` to `.env` and fill in the database connections, master secret and dashboard password. Set `CORTEX_USE_MEMORY_STORE=false` for persistent storage.
2. Apply the SQL migrations using `bun run migrate` with `DATABASE_DIRECT_URL` pointing to a migration-capable connection. Configure the restricted `cortex_app` runtime role for application traffic.
3. Set `CORTEX_PUBLIC_URL` to the HTTPS origin your clients will use. Keep `CORTEX_MASTER_SECRET` stable and configure `CORTEX_CTX_SIGNING_KEY` to preserve signed context handles across restarts.
4. Build and start the service with `docker compose -f infra/docker-compose.prod.yml up -d --build`, then expose the loopback service through your HTTPS proxy or Tailscale Serve.
5. Open the hosted `/app/`, mint client tokens and use the hosted `/mcp` endpoint in their configurations.

The database guide covers the included Supabase setup. The deployment script provisions AWS infrastructure and therefore creates cloud resources when run. [Environment settings](.env.example) · [Database setup](infra/supabase-setup.md) · [Production Compose](infra/docker-compose.prod.yml) · [AWS provisioning script](infra/deploy-aws-mumbai.ps1)

### Optional features

| Feature | Configuration |
| --- | --- |
| Embeddings, entity extraction and generated summaries | Set `OPENAI_API_KEY`. Model names and usage caps are configurable. |
| Learning tools | Add `?profiles=learning` to the MCP URL to record attempts and retrieve due reviews. |
| Research tools | Add `?profiles=research` to manage claims and evidence. Both profiles can be requested together. |
| Markdown vault projection | Enable `CORTEX_VAULT_SYNC_ENABLED` and choose a local directory. The optional Git publisher replaces its dedicated projection branch with a fresh snapshot on each publish. |
| Public OAuth integration | Supply an external issuer, audience and JWKS URL. The server validates bearer JWTs and serves resource metadata. |

To use GPT-6 Luna for both graph extraction and card summaries, set these values in the server environment alongside `OPENAI_API_KEY`.

```dotenv
CORTEX_EXTRACTION_MODEL=gpt-6-luna
CORTEX_LLM_MODEL=gpt-6-luna
```

If you leave `CORTEX_EXTRACTION_MODEL` unset, extraction uses the fast model configured for summaries. Embeddings and explicit synthesis have separate settings in [`.env.example`](.env.example).

## Development

```powershell
bun run typecheck
bun test
bun run build
```

The test suite exercises the kernel, both store implementations, MCP transport, admin endpoints and worker behavior. PostgreSQL contract tests use PGlite.

### Refresh the README images

- **Diagrams and charts.** Install Pillow and matplotlib, keep Bun on `PATH`, then run [`python docs/render_diagrams.py`](docs/render_diagrams.py). The charts use the kernel’s own memory formulas.
- **Dashboard screenshots.** Build with `bun run build:dashboard`. With Node.js, `playwright-core` and Chromium available, run [`node docs/capture_dashboard.cjs`](docs/capture_dashboard.cjs). Set `CHROME_PATH` to your browser executable if you use a system install. The script serves the build inside an isolated browser context and blocks network requests to keep live data out of the screenshots.
