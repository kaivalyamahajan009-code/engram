interface Rule {
  name: string;
  pattern: RegExp;
}
const rules: Rule[] = [
  {
    name: "private-key",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  },
  { name: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "github-token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,})/g },
  { name: "anthropic-key", pattern: /\bsk-ant-[\w-]{20,}/g },
  { name: "openai-key", pattern: /\bsk-(?:proj-|svcacct-)?[\w-]{20,}/g },
  { name: "google-api-key", pattern: /\bAIza[\w-]{35}/g },
  { name: "supabase-key", pattern: /\b(?:sbp_|sb_secret_)[\w-]{12,}/g },
  { name: "tailscale-key", pattern: /\btskey-(?:auth|api|client|scim|webhook)-[\w-]{10,}/g },
  { name: "gitlab-token", pattern: /\bglpat-[\w-]{12,}/g },
  { name: "npm-token", pattern: /\bnpm_[A-Za-z0-9]{16,}/g },
  { name: "cortex-token", pattern: /\bctx_[\w-]{32,}/g },
  { name: "slack-token", pattern: /\bxox[abposr]-[\w-]{10,}/g },
  { name: "stripe-key", pattern: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { name: "jwt", pattern: /\beyJ[\w-]{5,}\.[\w-]{2,}\.[\w-]+/g },
  { name: "bearer", pattern: /\b(?:bearer|token)\s+([A-Za-z0-9._~+/-]{6,}=*)/gi },
  { name: "url-credentials", pattern: /\b[a-z][a-z0-9+.-]*:\/\/([^/\s@?#]+)(?=@)/gi },
  {
    name: "assignment",
    pattern:
      /\b[\w.-]*(?:secret|token|password|passwd|pwd|api[_-]?key|private[_-]?key|access[_-]?key|auth)[\w.-]*["']?\s*[:=]\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"',;}\x60]+))/gi,
  },
];
function highEntropy(value: string): boolean {
  if (/^[0-9a-f]{1,64}$/i.test(value) || !/[a-z]/.test(value) || !/[A-Z]/.test(value) || !/\d/.test(value))
    return false;
  const frequencies = new Map<string, number>();
  for (const char of value) frequencies.set(char, (frequencies.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const n of frequencies.values()) {
    const p = n / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy >= 4.2;
}

export function redact(input: string) {
  const spans: { start: number; end: number; name: string }[] = [];
  for (const { name, pattern } of rules) {
    for (const match of input.matchAll(pattern)) {
      const secret = match.slice(1).find((group) => group !== undefined) ?? match[0];
      const start = match.index + match[0].lastIndexOf(secret);
      spans.push({ start, end: start + secret.length, name });
    }
  }
  for (const match of input.matchAll(/[A-Za-z0-9+/=_-]{32,}/g)) {
    if (highEntropy(match[0]))
      spans.push({ start: match.index, end: match.index + match[0].length, name: "high-entropy" });
  }
  // Measure the union on the original input. Nested detections must neither leak suffixes nor inflate the ratio.
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: typeof spans = [];
  for (const span of spans) {
    const previous = merged.at(-1);
    if (previous && span.start < previous.end) previous.end = Math.max(previous.end, span.end);
    else merged.push(span);
  }
  let cursor = 0,
    removed = 0,
    text = "";
  for (const { start, end, name } of merged) {
    text += input.slice(cursor, start) + "[REDACTED:" + name + "]";
    removed += end - start;
    cursor = end;
  }
  const redactedRatio = input.length ? removed / input.length : 0;
  return {
    text: text + input.slice(cursor),
    count: merged.length,
    rules: [...new Set(spans.map((s) => s.name))],
    redactedRatio,
    rejectedByRatio: redactedRatio > 0.3,
  };
}
