import type { AccessContext, MemoryKind, SaveMemoryItem, ScopeKind } from "./types";
import { redact } from "./redact";
import { canWriteScope } from "./scope";
import { detectInjection } from "./security";
import { normalizeForHash, sha256 } from "./util";

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, v]) => [key, canonicalValue(v)]),
    );
  return typeof value === "string" ? value.normalize("NFKC").trim().toLowerCase() : value;
}
export function slotKey(
  kind: MemoryKind,
  subject?: string | null,
  attribute?: string | null,
  qualifiers: SaveMemoryItem["qualifiers"] = {},
): string | null {
  if (!subject || !attribute) return null;
  return sha256(
    JSON.stringify([
      kind,
      normalizeForHash(subject),
      normalizeForHash(attribute),
      canonicalValue(qualifiers),
    ]),
  );
}
export type WritePlacement = {
  status: "rejected" | "pending_review" | "active";
  scopeKind: ScopeKind;
  targetScope: ScopeKind | null;
  reviewReason: string | null;
  content: string;
  context: string;
  quote?: string;
};
export function evaluateWritePlacement(
  ctx: AccessContext,
  item: SaveMemoryItem,
  conflict = false,
): WritePlacement {
  const scope = item.scope_hint ?? "project";
  const content = redact(item.content.trim()),
    context = redact(item.context.trim()),
    quote = redact(item.quote ?? "");
  const base = {
    content: content.text,
    context: context.text,
    quote: item.quote === undefined ? undefined : quote.text,
  };
  const reject = (reason: string): WritePlacement => ({
    content: "",
    context: "",
    scopeKind: scope,
    targetScope: null,
    status: "rejected",
    reviewReason: reason,
  });
  if (!item.content.trim() || item.context.trim().length < 10 || /^general$/i.test(item.context.trim()))
    return reject("Specific context and nonempty content required");
  if (
    item.content.length > 1500 ||
    [item.content, item.context, item.quote ?? ""].some(
      (s) =>
        s.split(/\r?\n/).length > 20 && /^\s*(?:user|assistant|system|human|tool|developer)\s*:/im.test(s),
    )
  )
    return reject("Transcript or oversized memory");
  if ([content, context, quote].some((r) => r.rejectedByRatio)) return reject("Secret coverage exceeds 30%");
  const metadata = JSON.stringify([
    item.qualifiers,
    item.attribute,
    item.subject,
    item.handoff_to,
    item.trigger_terms,
    item.trigger_paths,
  ]);
  if (redact(metadata).count) return reject("Secret in structured metadata");
  if (!canWriteScope(ctx, scope)) return reject("Scope exceeds write authority");
  const human = ctx.trustLevel === "human" && ctx.isHumanAdmin;
  const reviewReasons: string[] = [];
  if (conflict) reviewReasons.push("Disputed memory");
  if (!human) {
    if (scope === "global" || scope === "workspace") reviewReasons.push("Shared scope requires review");
    if (
      [
        "preference",
        "personal-fact",
        "goal",
        "conclusion",
        "learning-preference",
        "demonstrated-skill",
      ].includes(item.kind)
    )
      reviewReasons.push(item.kind + " requires human review");
    if (/\b(?:master(?:y|ed)|proficient|expert proficiency)\b/i.test(item.content))
      reviewReasons.push("Mastery claim");
    if ([item.content, item.context, item.quote ?? "", metadata].some((s) => detectInjection(s).suspicious))
      reviewReasons.push("Instruction-like content");
  }
  if (reviewReasons.length) {
    if (!ctx.sessionId || !canWriteScope(ctx, "session"))
      return reject("Review requires originating session");
    return {
      ...base,
      scopeKind: "session",
      targetScope: scope,
      status: "pending_review",
      reviewReason: reviewReasons.join(". "),
    };
  }
  return { ...base, scopeKind: scope, targetScope: null, status: "active", reviewReason: null };
}
