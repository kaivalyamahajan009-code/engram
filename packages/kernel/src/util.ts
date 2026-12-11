import { createHmac, createHash, randomBytes, randomUUID } from "node:crypto";

export type MemoryErrorCode =
  | "forgotten"
  | "not_found"
  | "conflict"
  | "invalid"
  | "forbidden"
  | "unauthorized"
  | "cost_limit";
const httpStatus = {
  forgotten: 410,
  not_found: 404,
  conflict: 409,
  invalid: 400,
  forbidden: 403,
  unauthorized: 401,
  cost_limit: 429,
};
export class MemoryError extends Error {
  constructor(
    message: string,
    readonly code: MemoryErrorCode,
    readonly status = httpStatus[code],
  ) {
    super(message);
    this.name = "MemoryError";
  }
}
export function hmacSha256(secret: string, input: string): string {
  return createHmac("sha256", secret).update(input).digest("hex");
}
export function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function shortHash(input: string, length = 16): string {
  return sha256(input).slice(0, length);
}

export function randomId(prefix?: string): string {
  return prefix ? `${prefix}_${randomBytes(16).toString("hex")}` : randomUUID();
}

export function deterministicId(prefix: string, ...parts: (string | number)[]): string {
  return `${prefix}_${shortHash(JSON.stringify(parts), 20)}`;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function normalizeForHash(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function contentHash(text: string): string {
  return sha256(normalizeForHash(text));
}

const STOPWORDS = new Set(
  "a an and are as at be but by for from has have i in is it its of on or that the this to was were will with you your we our they them he she not no do does did can could should would into about than then so if what which who how when where".split(
    " ",
  ),
);

export function words(text: string): string[] {
  return normalizeForHash(text)
    .split(" ")
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

export function shingles(text: string, size = 3): string[] {
  if (!Number.isSafeInteger(size) || size <= 0)
    throw new RangeError("Shingle size must be a positive integer");
  const w = words(text);
  if (w.length < size) return w.length ? [w.join(" ")] : [];
  const out: string[] = [];
  for (let i = 0; i + size <= w.length; i++) out.push(w.slice(i, i + size).join(" "));
  return out;
}

/** Hashed shingles let suppression compare near-duplicates without retaining forgotten text. */
export function hashedShingles(text: string): string[] {
  return [...new Set(shingles(text).map((s) => shortHash(s, 12)))];
}

export function jaccard(a: Iterable<string>, b: Iterable<string>): number {
  const sa = new Set(a);
  const sb = new Set(b);
  if (sa.size === 0 && sb.size === 0) return 1;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  return inter / (sa.size + sb.size - inter);
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function startOfUtcDay(now = Date.now()): number {
  return now - (((now % 86_400_000) + 86_400_000) % 86_400_000);
}

export function startOfLocalDay(now = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function slugify(text: string, max = 60): string {
  const s = normalizeForHash(text).replace(/\s+/g, "-").slice(0, max).replace(/-+$/g, "");
  return s || "untitled";
}
