import type { SuppressionRecord, SuppressionScope } from "./types";
import { scopeCovers } from "./scope";
import { contentHash, hashedShingles, jaccard } from "./util";

export function matchesSuppression(
  content: string,
  suppressions: readonly Pick<SuppressionRecord, "kind" | "value" | "scope" | "shingles" | "tenant_id">[],
  target: SuppressionScope & { id?: string },
): boolean {
  const hash = contentHash(content);
  const shingles = hashedShingles(content);
  return suppressions.some((s) => {
    if (s.tenant_id !== target.tenant_id || (s.scope !== null && !scopeCovers(s.scope, target))) return false;
    if (s.kind === "memory") return s.value === target.id;
    return (
      s.kind === "content" &&
      (s.value === hash || (shingles.length > 0 && jaccard(shingles, s.shingles) >= 0.6))
    );
  });
}
