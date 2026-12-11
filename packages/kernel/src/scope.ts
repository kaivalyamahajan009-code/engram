import type { AccessContext, MemoryRecord, ScopeKind, SuppressionScope } from "./types";

type ScopedRow = Pick<
  MemoryRecord,
  "tenant_id" | "workspace" | "project_id" | "session_id" | "scope_kind" | "agent_kind"
>;
type ReadRow = ScopedRow & Pick<MemoryRecord, "status" | "trust_level" | "visibility" | "agent_install_id">;
const rank: Record<ScopeKind, number> = { session: 0, agent_private: 1, project: 1, workspace: 2, global: 3 };
function hasWorkspace(ctx: AccessContext, workspace: string) {
  return (
    !!ctx.tenantId &&
    !!ctx.principalId &&
    !!workspace &&
    (ctx.allowedWorkspaces.includes(workspace) || ctx.allowedWorkspaces.includes("*"))
  );
}
function sameProject(ctx: AccessContext, row: ScopedRow) {
  return !!ctx.projectId && ctx.projectId === row.project_id && ctx.workspace === row.workspace;
}
function sameSession(ctx: AccessContext, row: ScopedRow) {
  return sameProject(ctx, row) && !!ctx.sessionId && ctx.sessionId === row.session_id;
}
function visibleScope(ctx: AccessContext, row: ScopedRow, observedSession = false) {
  if (ctx.tenantId !== row.tenant_id || !hasWorkspace(ctx, ctx.workspace)) return false;
  if (row.scope_kind === "global") return true;
  if (!hasWorkspace(ctx, row.workspace)) return false;
  switch (row.scope_kind) {
    case "workspace":
      return !ctx.projectIsolated && row.workspace === ctx.workspace;
    case "project":
      return sameProject(ctx, row);
    case "agent_private":
      return sameProject(ctx, row) && row.agent_kind === ctx.agentKind;
    case "session":
      return sameSession(ctx, row) || (observedSession && sameProject(ctx, row));
    default:
      return false;
  }
}
export function canReadMemory(ctx: AccessContext, row: ReadRow): boolean {
  if (
    row.visibility !== "visible" ||
    !visibleScope(
      ctx,
      row,
      ctx.isHumanAdmin || (row.agent_install_id === null && ["observed", "human"].includes(row.trust_level)),
    )
  )
    return false;
  if (row.status === "pending_review") return ctx.isHumanAdmin || sameSession(ctx, row);
  return row.status === "active";
}
export function canRecallSource(
  ctx: AccessContext,
  source: ScopedRow & { memory_id: string },
  via: ReadRow & { id: string },
): boolean {
  if (
    !source.memory_id ||
    source.memory_id !== via.id ||
    !canReadMemory(ctx, via) ||
    !visibleScope(ctx, source)
  )
    return false;
  if (sameProject(ctx, source)) return true;
  return (
    via.scope_kind === "workspace" &&
    source.scope_kind === "workspace" &&
    via.workspace === source.workspace &&
    source.workspace === ctx.workspace
  );
}
export function mayReplaceScope(newScope: ScopeKind, oldScope: ScopeKind): boolean {
  // Private memories form a separate namespace, incomparable with shared scopes.
  if (newScope === "agent_private" || oldScope === "agent_private") return newScope === oldScope;
  return rank[newScope] >= rank[oldScope];
}
export function canWriteScope(ctx: AccessContext, target: ScopeKind): boolean {
  if (!hasWorkspace(ctx, ctx.workspace) || !(target in rank) || rank[target] > rank[ctx.maxWriteScope])
    return false;
  if (ctx.maxWriteScope === "agent_private" && target !== "agent_private" && target !== "session")
    return false;
  if (ctx.projectIsolated && (target === "workspace" || target === "global")) return false;
  if (ctx.trustLevel === "external" && target !== "session") return false;
  if (target === "session") return !!ctx.projectId && !!ctx.sessionId;
  if (target === "project" || target === "agent_private") return !!ctx.projectId;
  return true;
}
export function inForgetBoundary(ctx: AccessContext, row: ReadRow): boolean {
  if (
    row.visibility !== "visible" ||
    !visibleScope(
      ctx,
      row,
      ctx.isHumanAdmin || (row.agent_install_id === null && ["human", "observed"].includes(row.trust_level)),
    )
  )
    return false;
  if (row.status === "pending_review" && !ctx.isHumanAdmin && !sameSession(ctx, row)) return false;
  return canWriteScope(ctx, row.scope_kind);
}
export function scopeCovers(scope: SuppressionScope, target: ScopedRow): boolean {
  if (scope.tenant_id !== target.tenant_id) return false;
  // A wider copy also needs suppression wherever it would re-expose forgotten content.
  if (scope.scope_kind === "global" || target.scope_kind === "global") return true;
  if (scope.workspace !== target.workspace) return false;
  if (scope.scope_kind === "workspace" || target.scope_kind === "workspace") return true;
  if (!scope.project_id || scope.project_id !== target.project_id) return false;
  if (scope.scope_kind === "project" || target.scope_kind === "project") return true;
  if (scope.scope_kind === "agent_private")
    return (
      target.scope_kind === "agent_private" && !!scope.agent_kind && scope.agent_kind === target.agent_kind
    );
  return (
    scope.scope_kind === "session" &&
    target.scope_kind === "session" &&
    !!scope.session_id &&
    scope.session_id === target.session_id
  );
}
