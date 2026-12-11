#!/usr/bin/env bun
/**
 * cortex-bridge — Thin Local Stdio-to-Streamable-HTTP MCP Proxy (~120 LOC)
 *
 * Bridges any stdio-only MCP client to a remote Cortex Streamable HTTP endpoint (`POST /mcp`).
 * Automatically injects canonical local Git identity (`git_remote`, `git_root_commit`, `branch`)
 * into `memory_context` and `memory_wrap` calls when omitted by the client.
 *
 * Design invariant: ZERO local SQLite split-brain. Fails loudly with a clear JSON-RPC error
 * when the remote Cortex server is unreachable.
 *
 * Environment variables:
 *   CORTEX_URL    e.g. https://cortex.your-tailnet.ts.net/mcp (required)
 *   CORTEX_TOKEN  per-install Bearer token ctx_... (required)
 *   CORTEX_CWD    optional working directory override (default: process.cwd())
 */

import { execFileSync } from "node:child_process"
import { createInterface } from "node:readline"

const CORTEX_URL = process.env.CORTEX_URL?.trim()
const CORTEX_TOKEN = process.env.CORTEX_TOKEN?.trim()
const DEFAULT_CWD = process.env.CORTEX_CWD?.trim() || process.cwd()
const PROTOCOL_VERSION = "2026-07-28"

if (!CORTEX_URL || !CORTEX_TOKEN) {
  process.stderr.write("[cortex-bridge] ERROR: CORTEX_URL and CORTEX_TOKEN environment variables are required.\n")
  process.exit(1)
}

function runGit(args: string[], cwd: string): string | undefined {
  try {
    const out = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 1200,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    return out || undefined
  } catch {
    return undefined
  }
}

function enrichGitIdentity(msg: unknown): unknown {
  if (!msg || typeof msg !== "object") return msg
  const req = msg as Record<string, unknown>
  if (req.method !== "tools/call" || !req.params || typeof req.params !== "object") return msg
  const params = req.params as Record<string, unknown>
  const name = params.name
  if (name !== "memory_context" && name !== "memory_wrap") return msg

  const args = (params.arguments && typeof params.arguments === "object"
    ? { ...(params.arguments as Record<string, unknown>) }
    : {}) as Record<string, unknown>

  const cwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd : DEFAULT_CWD
  if (!args.git_remote) args.git_remote = runGit(["remote", "get-url", "origin"], cwd)
  if (!args.git_root_commit) {
    const roots = runGit(["rev-list", "--max-parents=0", "HEAD"], cwd)
    args.git_root_commit = roots?.split(/\r?\n/)[0]
  }
  if (!args.branch) args.branch = runGit(["rev-parse", "--abbrev-ref", "HEAD"], cwd)

  return {
    ...req,
    params: {
      ...params,
      arguments: args,
    },
  }
}

function writeJsonLine(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

async function forwardMessage(rawLine: string): Promise<void> {
  const trimmed = rawLine.trim()
  if (!trimmed) return

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    writeJsonLine({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "cortex-bridge: invalid JSON on stdin" },
    })
    return
  }

  const enriched = Array.isArray(parsed) ? parsed.map(enrichGitIdentity) : enrichGitIdentity(parsed)
  const reqId = !Array.isArray(parsed) && parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).id : undefined
  const isNotification = !Array.isArray(parsed) && reqId === undefined

  try {
    const res = await fetch(CORTEX_URL!, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${CORTEX_TOKEN}`,
        "MCP-Protocol-Version": PROTOCOL_VERSION,
      },
      body: JSON.stringify(enriched),
    })

    if (res.status === 202 || res.status === 204 || isNotification) {
      return
    }

    const text = await res.text()
    if (!res.ok) {
      writeJsonLine({
        jsonrpc: "2.0",
        id: reqId ?? null,
        error: {
          code: -32000,
          message: `cortex-bridge: remote server returned HTTP ${res.status}: ${text.slice(0, 400)}`,
        },
      })
      return
    }

    if (!text.trim()) return

    const contentType = res.headers.get("content-type") ?? ""
    if (contentType.includes("text/event-stream")) {
      for (const line of text.split(/\r?\n/)) {
        if (line.startsWith("data:")) {
          const data = line.slice(5).trim()
          if (data && data !== "[DONE]") process.stdout.write(`${data}\n`)
        }
      }
      return
    }

    process.stdout.write(`${text.trim()}\n`)
  } catch (err) {
    if (isNotification) return
    const detail = err instanceof Error ? err.message : String(err)
    writeJsonLine({
      jsonrpc: "2.0",
      id: reqId ?? null,
      error: {
        code: -32001,
        message: `cortex-bridge: remote Cortex server unreachable at ${CORTEX_URL} (${detail}). Fail-loud invariant active — no local fallback cache.`,
      },
    })
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on("line", (line) => {
  void forwardMessage(line)
})
rl.on("close", () => {
  process.exit(0)
})
