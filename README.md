# Cortex MCP

Cortex lets coding agents share memory across sessions. If you tell Claude Code why a job retries after a timeout, Codex can look up that decision the next time it works on the same repository. Each agent connects to the same MCP server with its own token.

## How it fits together

![Coding agents send MCP requests and the dashboard uses the admin API. The server and its background worker share a PostgreSQL database.](docs/architecture.png)

Project decisions stay with the repository. Workspace memory can span several projects, and global memory holds facts you want available across workspaces. Agents can also keep session notes and agent-specific records. The dashboard lets you inspect what was saved, review proposed changes and revoke an agent’s access.

## Run it locally

From a fresh clone, run these commands in PowerShell with Bun installed.

```powershell
bun install --frozen-lockfile
bun run build:dashboard
$env:HOST = "127.0.0.1"
$env:CORTEX_USE_MEMORY_STORE = "true"
$env:CORTEX_ADMIN_PASSWORD = "local-preview"
bun run dev:server
```

Open [the local dashboard](http://127.0.0.1:8787/app/), enter `local-preview`, and choose **Sign in to Live Server**. This setup starts with sample data and resets when the server restarts.

## Try a handoff

1. In **Agents & Setup**, mint a token for each client and copy its MCP configuration. Give both clients access to the same workspace. The local endpoint is `http://127.0.0.1:8787/mcp`.
2. Open the same repository in both clients. Ask the first one, “Use Cortex to save this project decision: the import job retries once after a timeout because the upstream feed sometimes stalls.”
3. Start a fresh session in the second client and ask, “Use Cortex to look up our retry policy for the import job. Why did we choose it?”

![Claude Code opens a project context and saves a decision. Codex opens its own context for the same project and recalls the decision.](docs/agent-handoff.png)

`memory_context` opens a project briefing. `memory_save` records a fact or decision, and `memory_recall` retrieves it. Use `memory_wrap` to leave the next session a summary and unfinished work. Use `memory_revise` when a record needs a correction. Agent proposals for global or workspace memory go through human review.

## Keep data between restarts

Use PostgreSQL with pgvector for persistent storage. The [environment example](.env.example) lists the connection and authentication settings. Follow the [database setup guide](infra/supabase-setup.md) to create the runtime role and apply the migrations. The [production Compose file](infra/docker-compose.prod.yml) runs Cortex against that database and binds the service to localhost for use behind a private HTTPS endpoint.

For tool arguments and return values, see the [interface contracts](CONTRACTS.md). To check a change, run `bun run typecheck` and `bun test`.
