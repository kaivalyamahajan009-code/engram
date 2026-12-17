const usdPerMillionTokens = {
  "gpt-6-luna": [0.10, 0.50],
  "gpt-4o-mini": [0.15, 0.6],
  "gpt-5-nano": [0.05, 0.4],
  "gpt-5-mini": [0.25, 2],
  "text-embedding-3-small": [0.02, 0],
} as const;
export function estimateOpenAICostUsd(
  model: keyof typeof usdPerMillionTokens,
  inputTokens: number,
  outputTokens = 0,
): number {
  if (![inputTokens, outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw new RangeError("Invalid token count");
  const [input, output] = usdPerMillionTokens[model];
  return (inputTokens * input + outputTokens * output) / 1_000_000;
}
export function checkBudget(input: {
  costUsd: number;
  reservedUsd: number;
  tokens: number;
  estimatedUsd: number;
  estimatedTokens: number;
  dailyCapUsd: number;
  dailyTokenCap: number;
  reservedTokens?: number;
}): { allowed: boolean; reason?: string } {
  if (!Object.values(input).every((n) => Number.isFinite(n) && n >= 0))
    return { allowed: false, reason: "Invalid budget" };
  if (input.costUsd + input.reservedUsd + input.estimatedUsd > input.dailyCapUsd)
    return { allowed: false, reason: "Daily cost cap" };
  if (input.tokens + (input.reservedTokens ?? 0) + input.estimatedTokens > input.dailyTokenCap)
    return { allowed: false, reason: "Daily token cap" };
  return { allowed: true };
}
