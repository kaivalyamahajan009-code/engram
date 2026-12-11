#!/usr/bin/env node
/**
 * Engram MCP — Tier-1a Zero-LLM Git-Delta Episodic Hook
 *
 * Runs at SessionEnd / Stop hooks across Claude Code, Codex CLI, Cursor, Gemini CLI,
 * OpenCode, and Antigravity. Captures real repository activity (commits, changed files,
 * branch, canonical git remote) with ZERO LLM tokens and <3s budget, fail-open.
 *
 * Environment variables:
 *   CORTEX_URL         e.g. https://cortex.your-tailnet.ts.net/mcp
 *   CORTEX_TOKEN       per-install Bearer token (ctx_...)
 *   CORTEX_AGENT       claude-code | codex | cursor | opencode | gemini-cli | antigravity
 *   CORTEX_WORKSPACE   optional workspace name (default: "default")
 *   CORTEX_SESSION_ID  optional client session id
 */

import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const TIMEOUT_MS = Number(process.env.CORTEX_HOOK_TIMEOUT_MS || 2400)
const CORTEX_URL = process.env.CORTEX_URL
const CORTEX_TOKEN = process.env.CORTEX_TOKEN
const CORTEX_AGENT = process.env.CORTEX_AGENT || "custom"
const CORTEX_WORKSPACE = process.env.CORTEX_WORKSPACE || "default"

function runGit(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 800,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
  } catch {
    return ""
  }
}

function readHookStdin() {
  try {
    if (process.stdin.isTTY) return {}
    const raw = readFileSync(0, "utf8").trim()
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

function detectProjectConfig(cwd) {
  for (const rel of [".cortex.json", ".opencode/memory.json"]) {
    const p = join(cwd, rel)
    if (existsSync(p)) {
      try {
        return JSON.parse(readFileSync(p, "utf8"))
      } catch {}
    }
  }
  return {}
}

async function main() {
  const stdin = readHookStdin()

  // Loop-prevention guards across harnesses (Claude Code stop_hook_active, Antigravity continuationActive)
  if (stdin.stop_hook_active === true || stdin.continuationActive === true) {
    process.exit(0)
  }

  if (!CORTEX_URL || !CORTEX_TOKEN) {
    process.exit(0)
  }

  const cwd = stdin.cwd || process.cwd()
  const localCfg = detectProjectConfig(cwd)
  const gitRemote = runGit(["remote", "get-url", "origin"], cwd)
  const rootCommit = runGit(["rev-list", "--max-parents=0", "HEAD"], cwd).split(/\r?\n/)[0] || ""
  const branch = runGit(["rev-parse", "--abbrev-ref", "HEAD"], cwd)
  const headSha = runGit(["rev-parse", "--short", "HEAD"], cwd)
  const recentLog = runGit(["log", "-n", "5", "--since=4 hours ago", "--pretty=format:%h|%s"], cwd)
  const statusShort = runGit(["status", "--porcelain=v1"], cwd)

  const commits = recentLog
    ? recentLog
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const idx = line.indexOf("|")
          return { sha: line.slice(0, idx), subject: line.slice(idx + 1) }
        })
    : []

  const dirtyFiles = statusShort
    ? statusShort
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(0, 20)
        .map((line) => line.slice(3).trim())
    : []

  // Skip no-op sessions with zero commits and zero modified files
  if (commits.length === 0 && dirtyFiles.length === 0) {
    process.exit(0)
  }

  const sessionRef =
    stdin.session_id ||
    stdin.conversation_id ||
    process.env.CORTEX_SESSION_ID ||
    `${CORTEX_AGENT}-${new Date().toISOString().slice(0, 13)}`

  const opSeed = JSON.stringify({ sessionRef, branch, headSha, commits, dirtyFiles })
  const clientOpId = `hook_${createHash("sha256").update(opSeed).digest("hex").slice(0, 20)}`

  const summaryParts = [
    `[${CORTEX_AGENT}] Session checkpoint on branch '${branch || "detached"}'`,
    commits.length ? `Commits (${commits.length}): ${commits.map((c) => `${c.sha} ${c.subject}`).join("; ")}` : "",
    dirtyFiles.length ? `Modified files (${dirtyFiles.length}): ${dirtyFiles.slice(0, 8).join(", ")}` : "",
  ].filter(Boolean)

  const body = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "memory_wrap",
      arguments: {
        client_op_id: clientOpId,
        project: localCfg.project || undefined,
        workspace: localCfg.workspace || CORTEX_WORKSPACE,
        summary: summaryParts.join(" | ").slice(0, 1400),
        outcomes: commits.map((c) => `Committed ${c.sha}: ${c.subject}`),
        artifacts: dirtyFiles,
        commits,
        // Extra metadata for project canonicalization if ctx wasn't passed
        git_remote: gitRemote || undefined,
        git_root_commit: rootCommit || undefined,
        branch: branch || undefined,
        client_session_ref: sessionRef,
      },
    },
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    await fetch(CORTEX_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${CORTEX_TOKEN}`,
        "MCP-Protocol-Version": "2026-07-28",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } catch {
    // Fail-open strictly: never block agent shutdown on transient network outage
  } finally {
    clearTimeout(timer)
  }
}

main().catch(() => process.exit(0))
