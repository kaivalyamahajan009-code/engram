import { expect, test } from "bun:test";
import {
  computeFastTrace,
  computeInitialStability,
  computeReinforcementUpdate,
  computeRetrievability,
  weightedRrfScore,
  finalScore,
  shouldAbstain,
  mmrSelect,
  evaluateDormancy,
  checkBudget,
  estimateOpenAICostUsd,
} from "../src";
test("working memory and power-law long-term retention", () => {
  expect(computeFastTrace(0)).toBe(1);
  expect(computeFastTrace(72)).toBeCloseTo(Math.exp(-3));
  expect(computeFastTrace(72.001)).toBe(0);
  expect(computeRetrievability(0, 2)).toBe(1);
  expect(computeRetrievability(2, 2)).toBeCloseTo(0.9, 10);
  expect(computeRetrievability(4, 2)).toBeLessThan(computeRetrievability(4, 4));
  const base = { kind: "procedure", importance: 2, maxCosine: 1, consequence: 0 } as const;
  for (const extra of [{ importance: 9 }, { maxCosine: 0.1 }, { consequence: 1 }]) {
    expect(computeInitialStability({ ...base, ...extra })).toBeGreaterThan(computeInitialStability(base));
  }
});
test("passive impressions never reinforce, even across cooldown boundaries", () => {
  for (const now of [0, 23_000_000, 50_000_000])
    for (const last of [null, 0, 90_000_000]) {
      expect(computeReinforcementUpdate(3, 0.25, "passive_impression", last, now)).toEqual({
        stabilityDays: 3,
        strength: 0.25,
        delta: 0,
        confidenceDelta: 0,
        flagReview: false,
        lastReinforcedAt: last,
      });
    }
  expect(computeReinforcementUpdate(3, 0.25, "used_id", 0, 6 * 3600_000 - 1).delta).toBe(0);
  expect(computeReinforcementUpdate(3, 0.25, "used_id", 0, 6 * 3600_000).delta).toBeGreaterThan(0);
  expect(computeReinforcementUpdate(3650, 1, "human_confirmed", null).stabilityDays).toBe(3650);
  expect(computeReinforcementUpdate(3, 0.25, "corroborated", null).stabilityDays).toBeGreaterThan(4);
  const wrong = computeReinforcementUpdate(3, 0.25, "wrong_id", null);
  expect(wrong.flagReview).toBe(true);
  expect(wrong.confidenceDelta).toBeLessThan(0);
  expect(wrong.strength).toBe(0);
});
test("rank fusion, gating, abstention, and diverse top-k selection", () => {
  expect(weightedRrfScore([1, null, 2], [1, 1, 0.25])).toBeCloseTo(1 / 61 + 0.25 / 62, 10);
  expect(finalScore(0, 1)).toBe(0);
  expect(finalScore(0.8, 0)).toBeCloseTo(0.48);
  expect(shouldAbstain(0.9, 0, 0.3)).toBe(true);
  expect(shouldAbstain(0.25, 2, 0.3)).toBe(true);
  expect(shouldAbstain(0.3, 1, 0.3)).toBe(false);
  const candidates = [
    { id: "a", score: 1, content: "Migrations add a database index" },
    { id: "b", score: 0.99, content: "Migrations add a database index" },
    { id: "c", score: 0.85, content: "Detached workers process telemetry" },
  ];
  expect(mmrSelect(candidates, 2).map((x) => x.id)).toEqual(["a", "c"]);
  expect(mmrSelect(candidates, 0)).toEqual([]);
});
test("dormant memories and protected rules", () => {
  const weak = { retrievability: 0.05, strength: 0.1, pinned: false, humanApprovedRule: false };
  expect(evaluateDormancy(weak)).toBe("archived");
  expect(evaluateDormancy({ ...weak, strength: 0.8 })).toBe("dormant");
  expect(evaluateDormancy({ ...weak, pinned: true })).toBe("active");
  expect(evaluateDormancy({ ...weak, humanApprovedRule: true })).toBe("active");
});
test("budget includes concurrent reservations and rejects invalid amounts", () => {
  const budget = {
    costUsd: 0.2,
    reservedUsd: 0.1,
    estimatedUsd: 0.1,
    dailyCapUsd: 0.5,
    tokens: 100,
    estimatedTokens: 20,
    dailyTokenCap: 120,
  };
  expect(checkBudget(budget).allowed).toBe(true);
  for (const change of [
    { reservedUsd: 0.3 },
    { reservedTokens: 1 },
    { estimatedTokens: -1 },
    { costUsd: NaN },
  ])
    expect(checkBudget({ ...budget, ...change }).allowed).toBe(false);
  expect(estimateOpenAICostUsd("gpt-5-mini", 1_000_000, 100_000)).toBeCloseTo(0.45);
});
