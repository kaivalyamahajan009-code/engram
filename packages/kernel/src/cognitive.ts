import type { MemoryKind } from "./types";
import { clamp, shingles, jaccard } from "./util";

export function computeFastTrace(ageHours: number): number {
  return ageHours <= 72 ? Math.exp(-Math.max(0, ageHours) / 24) : 0;
}
const prior: Partial<Record<MemoryKind, number>> = {
  "tool-outcome": 0.5,
  "task-state": 0.75,
  event: 1,
  decision: 5,
  procedure: 7,
  preference: 10,
  "personal-fact": 10,
};
export function computeInitialStability(input: {
  kind: MemoryKind;
  importance: number;
  maxCosine?: number;
  consequence?: number;
}): number {
  const surprise = 1 - clamp(input.maxCosine ?? 1, 0, 1);
  return (
    (prior[input.kind] ?? 2) *
    (0.5 + clamp(input.importance, 1, 10) / 5) *
    (1 + 0.5 * surprise + clamp(input.consequence ?? 0, 0, 1))
  );
}
export function computeRetrievability(elapsedDays: number, stabilityDays: number): number {
  return (1 + ((19 / 81) * Math.max(0, elapsedDays)) / Math.max(0.1, stabilityDays)) ** -0.5;
}
export type ReinforcementSignal =
  | "passive_impression"
  | "used_id"
  | "corroborated"
  | "human_confirmed"
  | "wrong_id";
export function computeReinforcementUpdate(
  currentStability: number,
  currentStrength: number,
  signal: ReinforcementSignal,
  lastReinforcedAt: number | null,
  now = Date.now(),
) {
  const unchanged =
    signal === "passive_impression" ||
    (signal === "used_id" && lastReinforcedAt !== null && now - lastReinforcedAt < 6 * 3600_000);
  if (unchanged)
    return {
      stabilityDays: currentStability,
      strength: currentStrength,
      delta: 0,
      confidenceDelta: 0,
      flagReview: false,
      lastReinforcedAt,
    };
  const growth = { used_id: 1.12, corroborated: 1.6, human_confirmed: 2, wrong_id: 0.7 }[signal];
  const gain = { used_id: 0.04, corroborated: 0.16, human_confirmed: 0.28, wrong_id: -0.25 }[signal];
  const stabilityDays = clamp(currentStability * growth, 0.1, 3650);
  const strength = clamp(currentStrength + gain, 0, 1);
  return {
    stabilityDays,
    strength,
    delta: strength - currentStrength,
    confidenceDelta: signal === "wrong_id" ? -0.25 : 0,
    flagReview: signal === "wrong_id",
    lastReinforcedAt: now,
  };
}
export function weightedRrfScore(
  ranks: readonly (number | null)[],
  weights: readonly number[],
  k = 60,
): number {
  if (k < 0 || ranks.length !== weights.length) throw new RangeError("Invalid rank fusion parameters");
  return ranks.reduce<number>(
    (sum, rank, i) => sum + (rank !== null && rank >= 1 ? weights[i]! / (k + rank) : 0),
    0,
  );
}
export function finalScore(relevance: number, prior: number): number {
  return relevance * (0.6 + 0.4 * clamp(prior, 0, 1));
}
export function shouldAbstain(topScore: number, channelCount: number, threshold = 0.2): boolean {
  return channelCount < 1 || !Number.isFinite(topScore) || topScore <= 0 || topScore < threshold;
}
export function mmrSelect<T extends { id: string; content: string; score: number }>(
  candidates: readonly T[],
  limit: number,
  lambda = 0.7,
): T[] {
  const pending = candidates.map((item) => ({ item, tokens: shingles(item.content), similarity: 0 }));
  const selected: T[] = [];
  lambda = clamp(lambda, 0, 1);
  while (selected.length < limit && pending.length) {
    let best = 0,
      highest = -Infinity;
    for (const [i, candidate] of pending.entries()) {
      const score = lambda * candidate.item.score - (1 - lambda) * candidate.similarity;
      if (score > highest) {
        highest = score;
        best = i;
      }
    }
    const winner = pending.splice(best, 1)[0]!;
    selected.push(winner.item);
    for (const candidate of pending)
      candidate.similarity = Math.max(candidate.similarity, jaccard(candidate.tokens, winner.tokens));
  }
  return selected;
}
export function evaluateDormancy(input: {
  retrievability: number;
  strength: number;
  pinned: boolean;
  humanApprovedRule: boolean;
}): "active" | "dormant" | "archived" {
  if (input.pinned || input.humanApprovedRule || input.retrievability >= 0.4) return "active";
  return input.retrievability < 0.1 && input.strength < 0.2 ? "archived" : "dormant";
}
