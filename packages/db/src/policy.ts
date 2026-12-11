import { canReadMemory, MemoryError } from "@cortex/kernel";
import type { AccessContext, AgentKind, MemoryKind, MemoryRecord } from "@cortex/kernel";

/** Kinds an agent may only propose; mirrors evaluateWritePlacement and `memory_writable`. */
export const REVIEW_KINDS: readonly MemoryKind[] = [
  "preference",
  "personal-fact",
  "goal",
  "conclusion",
  "learning-preference",
  "demonstrated-skill",
];

export const SYSTEM_PRINCIPAL = "system:worker";

type ScopedRow = Pick<
  MemoryRecord,
  | "tenant_id"
  | "workspace"
  | "project_id"
  | "session_id"
  | "scope_kind"
  | "agent_kind"
  | "status"
  | "trust_level"
  | "visibility"
  | "agent_install_id"
>;

export function requireAdmin(ctx: AccessContext): void {
  if (!ctx.isHumanAdmin) throw new MemoryError("Human admin required", "forbidden");
}

export function memberOf(ctx: AccessContext, workspace: string): boolean {
  return !!workspace && (ctx.allowedWorkspaces.includes(workspace) || ctx.allowedWorkspaces.includes("*"));
}

/** The dashboard context: a human admin without a project binding. */
export function isAdminOverview(ctx: AccessContext): boolean {
  return ctx.isHumanAdmin && !ctx.projectId;
}

/** Visibility under the memories SELECT policies (002 plus the 004 admin overview). */
export function memoryVisible(ctx: AccessContext, row: ScopedRow): boolean {
  if (!ctx.principalId || row.tenant_id !== ctx.tenantId) return false;
  if (isAdminOverview(ctx) && memberOf(ctx, row.workspace)) return true;
  if (row.status === "pending_review") return canReadMemory(ctx, row);
  // canReadMemory only admits active rows; superseded, dormant and other lifecycle states
  // share the active row's scope rules, while forgotten and rejected rows stay admin-only.
  if (!canReadMemory(ctx, { ...row, status: "active" })) return false;
  return (row.status !== "forgotten" && row.status !== "rejected") || ctx.isHumanAdmin;
}

/** Whether the context may revise the row in place rather than propose a reviewed change. */
export function ownsRevision(ctx: AccessContext, row: MemoryRecord): boolean {
  if (ctx.isHumanAdmin) return true;
  return (
    row.agent_install_id !== null &&
    row.agent_install_id === ctx.agentInstallId &&
    row.agent_kind === ctx.agentKind &&
    row.session_id !== null &&
    row.session_id === ctx.sessionId &&
    row.trust_level === ctx.trustLevel &&
    row.trust_level !== "human" &&
    !row.pinned &&
    row.visibility === "visible" &&
    ["session", "project", "agent_private"].includes(row.scope_kind) &&
    (row.status === "pending_review" ||
      (row.target_scope === null && row.review_reason === null && !REVIEW_KINDS.includes(row.kind))) &&
    (row.status !== "pending_review" || row.scope_kind === "session")
  );
}

/** The tenant's worker principal: an admin across all workspaces without a project binding. */
export function systemContext(tenantId: string): AccessContext {
  return {
    tenantId,
    principalId: SYSTEM_PRINCIPAL,
    userId: null,
    agentInstallId: null,
    agentKind: "custom",
    trustLevel: "human",
    maxWriteScope: "global",
    allowedWorkspaces: ["*"],
    workspace: "default",
    projectId: null,
    projectIsolated: false,
    sessionId: null,
    isHumanAdmin: true,
  };
}

/** Drops any project or session binding so an admin sees the whole tenant. */
export function overviewContext(ctx: AccessContext): AccessContext {
  requireAdmin(ctx);
  return { ...ctx, projectId: null, projectIsolated: false, sessionId: null, trustLevel: "human", maxWriteScope: "global" };
}

/** Binds a context to the workspace and project that own a row, as RLS writes require. */
export function rowContext(
  ctx: AccessContext,
  row: { workspace: string; project_id: string | null; agent_kind?: AgentKind | null },
  isolated: boolean,
): AccessContext {
  return {
    ...ctx,
    workspace: row.workspace,
    projectId: row.project_id,
    projectIsolated: row.project_id ? isolated : false,
    // agent_private rows are only addressable under their own agent kind, even for admins.
    ...(ctx.isHumanAdmin && row.agent_kind ? { agentKind: row.agent_kind } : {}),
  };
}
