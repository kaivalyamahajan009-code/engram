#!/usr/bin/env node
/**
 * Cortex MCP — Tier-2a Zero-LLM Verbatim User-Quote Verifier
 *
 * Verifies that a quote claimed by an agent actually appears verbatim inside a
 * user-authored turn of a local transcript JSONL (never assistant/tool output),
 * and produces a deterministic attestation digest accepted by `memory_save`.
 *
 * Usage:
 *   node quote-verifier.mjs --transcript /path/to/session.jsonl --quote "exact user words"
 */

import { createHmac } from "node:crypto"
import { readFileSync } from "node:fs"

function normalizeWhitespace(s) {
  return s.replace(/\s+/g, " ").trim().toLowerCase()
}

export function extractUserTexts(jsonlRaw) {
  const texts = []
  for (const line of jsonlRaw.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const obj = JSON.parse(line)
      const role = obj.role || obj.type || obj.message?.role
      if (role !== "user" && role !== "human") continue
      const content = obj.content ?? obj.message?.content ?? obj.text
      if (typeof content === "string") {
        texts.push(content)
      } else if (Array.isArray(content)) {
        for (const part of content) {
          if (part && (part.type === "text" || part.type === "input_text") && typeof part.text === "string") {
            texts.push(part.text)
          }
        }
      }
    } catch {
      // ignore malformed JSONL line
    }
  }
  return texts
}

export function verifyUserQuote(jsonlRaw, quote, signingSecret = "") {
  const needle = normalizeWhitespace(quote)
  if (needle.length < 8) {
    return { verified: false, reason: "quote too short (minimum 8 chars)" }
  }
  const userTurns = extractUserTexts(jsonlRaw)
  const matchedIndex = userTurns.findIndex((t) => normalizeWhitespace(t).includes(needle))
  if (matchedIndex === -1) {
    return { verified: false, reason: "quote not found verbatim in any user-authored turn" }
  }
  const attestation = signingSecret
    ? `hmac-v1:${createHmac("sha256", signingSecret).update(needle).digest("hex").slice(0, 32)}`
    : `verified-local:turn-${matchedIndex}`
  return {
    verified: true,
    turnIndex: matchedIndex,
    attestation,
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("quote-verifier.mjs")) {
  const args = process.argv.slice(2)
  const tIdx = args.indexOf("--transcript")
  const qIdx = args.indexOf("--quote")
  if (tIdx === -1 || qIdx === -1 || !args[tIdx + 1] || !args[qIdx + 1]) {
    console.error("Usage: node quote-verifier.mjs --transcript <file.jsonl> --quote <text>")
    process.exit(1)
  }
  const raw = readFileSync(args[tIdx + 1], "utf8")
  const res = verifyUserQuote(raw, args[qIdx + 1], process.env.CORTEX_MASTER_SECRET || "")
  console.log(JSON.stringify(res, null, 2))
  process.exit(res.verified ? 0 : 2)
}
