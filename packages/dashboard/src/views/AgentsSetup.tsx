import {
  AlertOctagon,
  Check,
  Copy,
  FolderGit2,
  KeyRound,
  Lock,
  Plus,
  ShieldAlert,
  ShieldOff,
  Terminal,
  Wrench,
  X,
} from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import type { FormEvent } from "react"
import { api } from "../api/client"
import { AgentBadge, ScopeBadge, TrustBadge } from "../components/Badges"
import { useToast } from "../components/Toast"
import type {
  AgentKind,
  AgentTokenSummary,
  CreateProjectPayload,
  MintTokenPayload,
  ProjectRecord,
  ScopeKind,
  TrustLevel,
} from "../types"
import { agentDisplayName, formatRelativeTime } from "../utils/format"
import {
  buildHarnessSnippets,
  defaultMcpUrl,
  TOKEN_PLACEHOLDER,
  UNIVERSAL_AGENT_RULES,
} from "../utils/snippets"
import { useEscapeKey } from "../utils/useEscapeKey"

interface AgentsSetupProps {
  onMutated: () => void
}

const HARNESS_KEYS: Array<Exclude<AgentKind, "human">> = [
  "claude-code",
  "codex",
  "cursor",
  "opencode",
  "gemini-cli",
  "antigravity",
]

export function AgentsSetup({ onMutated }: AgentsSetupProps) {
  const { pushToast } = useToast()
  const [tokens, setTokens] = useState<AgentTokenSummary[]>([])
  const [loading, setLoading] = useState(true)

  // Mint modal state
  const [mintOpen, setMintOpen] = useState(false)
  const [minting, setMinting] = useState(false)
  const [mintForm, setMintForm] = useState<MintTokenPayload>({
    label: "",
    agent_kind: "claude-code",
    machine_name: "",
    trust_level: "observed",
    max_write_scope: "project",
    allowed_workspaces: ["personal"],
  })
  const [workspacesInput, setWorkspacesInput] = useState("personal")
  const [mintedSecret, setMintedSecret] = useState<{
    token: string
    label: string
    agent_kind: AgentKind
  } | null>(null)

  // Revoke confirmation modal state
  const [revokeTarget, setRevokeTarget] = useState<{
    record: AgentTokenSummary
    quarantine: boolean
  } | null>(null)
  const [revoking, setRevoking] = useState(false)

  // Project registry state
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [projectOpen, setProjectOpen] = useState(false)
  const [creatingProject, setCreatingProject] = useState(false)
  const [projectForm, setProjectForm] = useState<CreateProjectPayload>({
    name: "",
    workspace: "personal",
    git_remote: "",
    isolated: false,
  })

  // 6-Harness Setup Hub state
  const [serverUrl, setServerUrl] = useState(defaultMcpUrl)
  const [serverUrlEdited, setServerUrlEdited] = useState(false)
  const [serverAdvertisedUrl, setServerAdvertisedUrl] = useState<string | null>(null)
  const [snippetToken, setSnippetToken] = useState(TOKEN_PLACEHOLDER)
  const [activeHarness, setActiveHarness] =
    useState<Exclude<AgentKind, "human">>("claude-code")
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [showUniversalRules, setShowUniversalRules] = useState(false)

  useEscapeKey(mintOpen, () => setMintOpen(false))
  useEscapeKey(projectOpen, () => setProjectOpen(false))
  useEscapeKey(Boolean(revokeTarget) && !revoking, () => setRevokeTarget(null))

  const loadTokens = async () => {
    setLoading(true)
    try {
      const res = await api.listTokens()
      setTokens(res.items)
    } catch (err) {
      pushToast("Failed to load agent installs", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setLoading(false)
    }
  }

  const loadProjects = async () => {
    try {
      const res = await api.listProjects()
      setProjects(res.items)
    } catch (err) {
      pushToast("Failed to load registered projects", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }

  useEffect(() => {
    void loadTokens()
    void loadProjects()
    if (api.mode === "live") {
      api
        .getSetupSnippets()
        .then((res) => {
          if (res.mcp_url) setServerAdvertisedUrl(res.mcp_url)
        })
        .catch(() => {
          // Built-in templates remain available without the server snippet endpoint.
        })
    }
  }, [])

  useEffect(() => {
    if (serverAdvertisedUrl && !serverUrlEdited) setServerUrl(serverAdvertisedUrl)
  }, [serverAdvertisedUrl, serverUrlEdited])

  const snippets = useMemo(
    () => buildHarnessSnippets(serverUrl, snippetToken),
    [serverUrl, snippetToken],
  )
  const activeSnippet =
    snippets.find((s) => s.key === activeHarness) ?? snippets[0]

  const copyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      pushToast(`Copied ${label}`)
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800)
    } catch {
      pushToast("Clipboard access unavailable", { kind: "warning" })
    }
  }

  const handleMintSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!mintForm.label.trim() || !mintForm.machine_name.trim()) return
    setMinting(true)
    try {
      const allowed = workspacesInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
      const res = await api.mintToken({
        ...mintForm,
        allowed_workspaces: allowed.length > 0 ? allowed : ["personal"],
      })
      setMintedSecret({
        token: res.token,
        label: res.record.label,
        agent_kind: res.record.agent_kind,
      })
      setSnippetToken(res.token)
      if (res.record.agent_kind !== "human") {
        setActiveHarness(res.record.agent_kind)
      }
      setMintOpen(false)
      setMintForm({
        label: "",
        agent_kind: "claude-code",
        machine_name: "",
        trust_level: "observed",
        max_write_scope: "project",
        allowed_workspaces: ["personal"],
      })
      pushToast("Minted new agent install token", {
        description:
          "Token is populated into the 6-Harness Setup Hub below. Copy it now—it will never be shown again.",
      })
      await loadTokens()
      onMutated()
    } catch (err) {
      pushToast("Failed to mint token", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setMinting(false)
    }
  }

  const handleCreateProject = async (e: FormEvent) => {
    e.preventDefault()
    if (!projectForm.name.trim() || !projectForm.workspace.trim()) return
    setCreatingProject(true)
    try {
      const created = await api.createProject(projectForm)
      pushToast(`Registered project ${created.name}`, {
        description: `${created.slug} · ${created.workspace}${created.isolated ? " · isolated" : ""}`,
      })
      setProjectOpen(false)
      setProjectForm({ name: "", workspace: projectForm.workspace, git_remote: "", isolated: false })
      await loadProjects()
      onMutated()
    } catch (err) {
      pushToast("Failed to register project", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setCreatingProject(false)
    }
  }

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return
    setRevoking(true)
    try {
      const res = await api.revokeToken(
        revokeTarget.record.id,
        revokeTarget.quarantine,
      )
      pushToast(
        revokeTarget.quarantine
          ? `Revoked & quarantined ${revokeTarget.record.label}`
          : `Revoked token for ${revokeTarget.record.label}`,
        {
          kind: "warning",
          description: revokeTarget.quarantine
            ? `${res.quarantined_count ?? 0} active writes isolated from recall.`
            : "Agent install can no longer authenticate to /mcp.",
        },
      )
      setRevokeTarget(null)
      await loadTokens()
      onMutated()
    } catch (err) {
      pushToast("Failed to revoke token", {
        kind: "error",
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setRevoking(false)
    }
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* One-Time Secret Banner */}
      {mintedSecret && (
        <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/[0.08] p-4 animate-modal-in">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                <KeyRound className="h-4 w-4" />
                One-Time Bearer Token Generated — {mintedSecret.label}
              </div>
              <p className="text-xs text-secondary">
                Copy this secret now. For security, Engram only stores a salted hash and will never display the plaintext token again. It has been auto-injected into the 6-Harness Setup Hub below.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setMintedSecret(null)}
              className="rounded-lg p-1 text-muted hover:text-primary"
              aria-label="Dismiss secret banner"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code className="flex-1 truncate rounded-lg border border-emerald-500/30 surface-card px-3 py-2 font-mono text-xs text-primary">
              {mintedSecret.token}
            </code>
            <button
              type="button"
              onClick={() =>
                void copyText("minted", mintedSecret.token, "Bearer token")
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              {copiedKey === "minted" ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copiedKey === "minted" ? "Copied" : "Copy Token"}
            </button>
          </div>
        </div>
      )}

      {/* Registered Agent Installs Table */}
      <section className="surface-card overflow-hidden rounded-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-primary">
              Registered Agent Installs & Token Kill Switch
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              Per-machine Bearer tokens with scoped trust ceilings and instant quarantine.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMintOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500"
          >
            <Plus className="h-3.5 w-3.5" />
            Mint New Install Token
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-hairline bg-elevated text-[11px] uppercase tracking-wider text-muted">
                <th className="px-5 py-2.5 font-semibold">Install Label & Machine</th>
                <th className="px-4 py-2.5 font-semibold">Harness</th>
                <th className="px-4 py-2.5 font-semibold">Trust / Max Scope</th>
                <th className="px-4 py-2.5 font-semibold">Last Seen</th>
                <th className="px-4 py-2.5 font-semibold text-right">Writes</th>
                <th className="px-4 py-2.5 font-semibold">Status</th>
                <th className="px-5 py-2.5 font-semibold text-right">Kill Switch</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-muted">
                    Loading agent installs...
                  </td>
                </tr>
              ) : tokens.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-muted">
                    No agent installs yet. Mint a token, then paste the generated config from the Setup Hub below.
                  </td>
                </tr>
              ) : (
                tokens.map((tok) => (
                  <tr key={tok.id} className="transition hover:bg-slate-500/[0.03]">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-primary">{tok.label}</div>
                      <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-muted">
                        <span>{tok.machine_name}</span>
                        <span>·</span>
                        <span>{tok.token_prefix}••••</span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <AgentBadge agent={tok.agent_kind} />
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <TrustBadge trust={tok.trust_level} />
                        <ScopeBadge scope={tok.max_write_scope} />
                      </div>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap font-mono text-[11px] text-secondary">
                      {formatRelativeTime(tok.last_seen_at)}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono font-semibold text-primary tabular-nums">
                      {tok.write_count}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
                          tok.status === "active"
                            ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                            : tok.status === "quarantined"
                              ? "border-rose-500/35 bg-rose-500/15 text-rose-700 dark:text-rose-300"
                              : "border-slate-500/25 bg-slate-500/12 text-slate-600 dark:text-slate-400"
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            tok.status === "active"
                              ? "bg-emerald-400"
                              : tok.status === "quarantined"
                                ? "bg-rose-400"
                                : "bg-slate-400"
                          }`}
                        />
                        {tok.status}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right whitespace-nowrap">
                      {tok.status === "active" ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setRevokeTarget({ record: tok, quarantine: false })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-hairline surface-elevated px-2.5 py-1 text-[11px] font-medium text-secondary transition hover:border-amber-500/40 hover:text-amber-500"
                          >
                            <ShieldOff className="h-3 w-3" />
                            Revoke
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setRevokeTarget({ record: tok, quarantine: true })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-600 dark:text-rose-300 transition hover:bg-rose-500/20"
                          >
                            <AlertOctagon className="h-3 w-3" />
                            Revoke & Quarantine
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-muted">Disabled</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Project Registry */}
      <section className="surface-card overflow-hidden rounded-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-5 py-4">
          <div className="flex items-center gap-2">
            <FolderGit2 className="h-4 w-4 text-emerald-500" />
            <div>
              <h2 className="text-sm font-semibold text-primary">Project Registry</h2>
              <p className="mt-0.5 text-xs text-muted">
                Canonical project identities agents resolve via git remote, root commit or <code className="font-mono">.cortex.json</code>.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setProjectOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-hairline surface-elevated px-3.5 py-2 text-xs font-semibold text-primary transition hover:border-strong"
          >
            <Plus className="h-3.5 w-3.5" />
            Register Project
          </button>
        </div>

        {projects.length === 0 ? (
          <p className="px-5 py-8 text-center text-xs text-muted">
            No projects registered yet. Agents auto-register projects on their first <code className="font-mono">memory_context</code> call.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 p-5 md:grid-cols-2 xl:grid-cols-3">
            {projects.map((p) => (
              <div key={p.id} className="rounded-xl border border-hairline surface-elevated p-3.5 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-primary">{p.name}</div>
                    <div className="truncate font-mono text-[11px] text-muted">{p.slug}</div>
                  </div>
                  {p.isolated ? (
                    <span
                      title="Isolated: can read global, cannot promote to workspace/global"
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
                    >
                      <Lock className="h-2.5 w-2.5" />
                      Isolated
                    </span>
                  ) : (
                    <span className="shrink-0 rounded-md border border-cyan-500/25 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-medium text-cyan-700 dark:text-cyan-300">
                      {p.workspace}
                    </span>
                  )}
                </div>
                <div className="mt-2.5 truncate font-mono text-[11px] text-secondary" title={p.git_remote}>
                  {p.git_remote || "no git remote"}
                </div>
                <div className="mt-2 flex items-center justify-between border-t border-hairline pt-2 font-mono text-[10px] text-muted tabular-nums">
                  <span>{p.memory_count ?? 0} memories</span>
                  <span>registered {formatRelativeTime(p.created_at)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 6-Harness Setup Hub */}
      <section className="surface-card overflow-hidden rounded-2xl">
        <div className="border-b border-hairline px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Wrench className="h-4 w-4 text-indigo-400" />
              <div>
                <h2 className="text-sm font-semibold text-primary">
                  6-Harness Client Setup Hub
                </h2>
                <p className="text-xs text-muted">
                  Verified Stateless Streamable HTTP configs + session hooks with live URL & token substitution.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowUniversalRules((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline surface-elevated px-3 py-1.5 text-xs font-medium text-primary hover:border-indigo-500/40"
            >
              <Terminal className="h-3.5 w-3.5 text-indigo-400" />
              {showUniversalRules ? "Hide" : "Show"} Universal Agent Rules
            </button>
          </div>

          {/* Dynamic URL & Token Inputs */}
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="block">
              <span className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted">
                Engram MCP Endpoint URL
                {serverAdvertisedUrl && serverUrl === serverAdvertisedUrl && (
                  <span className="text-emerald-600 dark:text-emerald-400">
                    advertised by server
                  </span>
                )}
              </span>
              <input
                value={serverUrl}
                spellCheck={false}
                onChange={(e) => {
                  setServerUrlEdited(true)
                  setServerUrl(e.target.value)
                }}
                className="w-full rounded-lg border border-hairline surface-elevated px-3 py-1.5 font-mono text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted">
                Install Bearer Token (auto-fills on Mint)
                {snippetToken !== TOKEN_PLACEHOLDER && snippetToken.trim() && (
                  <button
                    type="button"
                    onClick={() => setSnippetToken(TOKEN_PLACEHOLDER)}
                    className="text-indigo-500 hover:underline dark:text-indigo-400"
                  >
                    Use placeholder
                  </button>
                )}
              </span>
              <input
                value={snippetToken}
                spellCheck={false}
                onChange={(e) => setSnippetToken(e.target.value)}
                className="w-full rounded-lg border border-hairline surface-elevated px-3 py-1.5 font-mono text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
              />
            </label>
          </div>

          {/* 6 Harness Tabs */}
          <div className="mt-4 flex flex-wrap gap-1.5" role="tablist" aria-label="Agent harness">
            {snippets.map((s) => {
              const active = s.key === activeHarness
              return (
                <button
                  key={s.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveHarness(s.key)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? "border-indigo-500/45 bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                      : "border-hairline surface-elevated text-secondary hover:text-primary"
                  }`}
                >
                  {s.name}
                </button>
              )
            })}
          </div>
        </div>

        {/* Active Harness Config Content */}
        <div className="p-5 space-y-4">
          <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/[0.05] p-3.5 text-xs">
            <div className="font-semibold text-primary">{activeSnippet.title}</div>
            <ul className="mt-1.5 list-disc space-y-1 pl-4 text-secondary">
              {activeSnippet.notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </div>

          <div
            className={`grid grid-cols-1 gap-4 ${
              activeSnippet.hooksConfig ? "lg:grid-cols-2" : ""
            }`}
          >
            {/* MCP Config Snippet */}
            <div className="overflow-hidden rounded-xl border border-hairline surface-elevated">
              <div className="flex items-center justify-between border-b border-hairline px-3.5 py-2 text-xs">
                <code className="font-mono text-[11px] text-secondary">
                  {activeSnippet.mcpConfigPath}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      `mcp_${activeSnippet.key}`,
                      activeSnippet.mcpConfig,
                      `${activeSnippet.name} MCP config`,
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-hairline surface-card px-2 py-1 text-[11px] font-medium text-primary hover:border-indigo-500/40"
                >
                  {copiedKey === `mcp_${activeSnippet.key}` ? (
                    <Check className="h-3 w-3 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  Copy
                </button>
              </div>
              <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-primary">
                {activeSnippet.mcpConfig}
              </pre>
            </div>

            {/* Hooks Config Snippet */}
            {activeSnippet.hooksConfig && (
              <div className="overflow-hidden rounded-xl border border-hairline surface-elevated">
                <div className="flex items-center justify-between border-b border-hairline px-3.5 py-2 text-xs">
                  <code className="font-mono text-[11px] text-secondary">
                    {activeSnippet.hooksConfigPath}
                  </code>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        `hook_${activeSnippet.key}`,
                        activeSnippet.hooksConfig!,
                        `${activeSnippet.name} hooks config`,
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-hairline surface-card px-2 py-1 text-[11px] font-medium text-primary hover:border-indigo-500/40"
                  >
                    {copiedKey === `hook_${activeSnippet.key}` ? (
                      <Check className="h-3 w-3 text-emerald-500" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    Copy
                  </button>
                </div>
                <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-primary">
                  {activeSnippet.hooksConfig}
                </pre>
              </div>
            )}
          </div>

          {showUniversalRules && (
            <div className="overflow-hidden rounded-xl border border-hairline surface-elevated">
              <div className="flex items-center justify-between border-b border-hairline px-3.5 py-2 text-xs">
                <span className="font-mono text-[11px] font-semibold text-primary">
                  Universal Agent Memory Protocol (CLAUDE.md / AGENTS.md / .cursorrules / GEMINI.md)
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      "universal_rules",
                      UNIVERSAL_AGENT_RULES,
                      "Universal Agent Rules",
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-hairline surface-card px-2 py-1 text-[11px] font-medium text-primary hover:border-indigo-500/40"
                >
                  {copiedKey === "universal_rules" ? (
                    <Check className="h-3 w-3 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  Copy Rules
                </button>
              </div>
              <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-secondary whitespace-pre-wrap">
                {UNIVERSAL_AGENT_RULES}
              </pre>
            </div>
          )}
        </div>
      </section>

      {/* Mint New Install Token Modal */}
      {mintOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 px-4 backdrop-blur-xs animate-fade-in"
          onClick={() => setMintOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="mint-token-title"
            className="w-full max-w-md overflow-hidden rounded-2xl surface-card shadow-2xl animate-modal-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
              <div>
                <h3 id="mint-token-title" className="text-sm font-semibold text-primary">
                  Mint Agent Install Token
                </h3>
                <p className="text-[11px] text-muted">
                  Issues a one-time Bearer token (`ctx_...`) bound to a harness & machine.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMintOpen(false)}
                aria-label="Close"
                className="rounded-lg p-1 text-muted hover:text-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleMintSubmit} className="space-y-3.5 p-5">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-secondary">
                  Install Label
                </span>
                <input
                  autoFocus
                  required
                  value={mintForm.label}
                  onChange={(e) =>
                    setMintForm((p) => ({ ...p, label: e.target.value }))
                  }
                  placeholder="e.g. Claude Code — Linux Laptop"
                  className="w-full rounded-lg border border-hairline surface-elevated px-3 py-2 text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-secondary">
                    Agent Harness
                  </span>
                  <select
                    value={mintForm.agent_kind}
                    onChange={(e) =>
                      setMintForm((p) => ({
                        ...p,
                        agent_kind: e.target.value as AgentKind,
                      }))
                    }
                    className="w-full rounded-lg border border-hairline surface-elevated px-2.5 py-2 text-xs text-primary"
                  >
                    {HARNESS_KEYS.map((h) => (
                      <option key={h} value={h}>
                        {agentDisplayName(h)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-secondary">
                    Machine Name
                  </span>
                  <input
                    required
                    value={mintForm.machine_name}
                    onChange={(e) =>
                      setMintForm((p) => ({
                        ...p,
                        machine_name: e.target.value,
                      }))
                    }
                    placeholder="e.g. thinkpad-x1"
                    className="w-full rounded-lg border border-hairline surface-elevated px-3 py-2 text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-secondary">
                    Trust Ceiling
                  </span>
                  <select
                    value={mintForm.trust_level}
                    onChange={(e) =>
                      setMintForm((p) => ({
                        ...p,
                        trust_level: e.target.value as TrustLevel,
                      }))
                    }
                    className="w-full rounded-lg border border-hairline surface-elevated px-2.5 py-2 text-xs text-primary"
                  >
                    <option value="user_stated_verified">user_stated_verified</option>
                    <option value="user_stated">user_stated</option>
                    <option value="observed">observed</option>
                    <option value="tool">tool</option>
                    <option value="inferred">inferred</option>
                  </select>
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-secondary">
                    Max Direct Write Scope
                  </span>
                  <select
                    value={mintForm.max_write_scope}
                    onChange={(e) =>
                      setMintForm((p) => ({
                        ...p,
                        max_write_scope: e.target.value as ScopeKind,
                      }))
                    }
                    className="w-full rounded-lg border border-hairline surface-elevated px-2.5 py-2 text-xs text-primary"
                  >
                    <option value="session">session</option>
                    <option value="project">project</option>
                    <option value="workspace">workspace</option>
                    <option value="global">global</option>
                  </select>
                </label>
              </div>

              <label className="block">
                <span className="mb-1 block text-xs font-medium text-secondary">
                  Allowed Workspaces (comma-separated)
                </span>
                <input
                  value={workspacesInput}
                  onChange={(e) => setWorkspacesInput(e.target.value)}
                  placeholder="personal, work-acme"
                  className="w-full rounded-lg border border-hairline surface-elevated px-3 py-2 text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
                />
              </label>

              <div className="flex justify-end gap-2 border-t border-hairline pt-3">
                <button
                  type="button"
                  onClick={() => setMintOpen(false)}
                  className="rounded-lg border border-hairline surface-elevated px-3.5 py-2 text-xs font-medium text-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={minting}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {minting ? "Minting..." : "Mint Token"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Revoke / Quarantine Confirmation Modal */}
      {revokeTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 px-4 backdrop-blur-xs animate-fade-in"
          onClick={() => setRevokeTarget(null)}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label={
              revokeTarget.quarantine ? "Revoke token and quarantine writes" : "Revoke token"
            }
            className="w-full max-w-md overflow-hidden rounded-2xl surface-card shadow-2xl animate-modal-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-rose-500/30 bg-rose-500/12 text-rose-500">
                  <ShieldAlert className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-primary">
                    {revokeTarget.quarantine
                      ? "Revoke Token & Quarantine All Writes?"
                      : "Revoke Agent Install Token?"}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-secondary">
                    Install:{" "}
                    <strong className="text-primary">
                      {revokeTarget.record.label}
                    </strong>{" "}
                    ({revokeTarget.record.machine_name}).
                  </p>
                  <p className="mt-2 text-xs leading-relaxed text-secondary">
                    {revokeTarget.quarantine
                      ? `Immediately blocks token ${revokeTarget.record.token_prefix}•••• AND invalidates all active memories written by this install so compromised or noisy writes stop appearing in recall.`
                      : `Immediately invalidates token ${revokeTarget.record.token_prefix}••••. Existing memories written by this install remain untouched.`}
                  </p>
                </div>
              </div>

              <div className="mt-5 flex justify-end gap-2">
                <button
                  type="button"
                  autoFocus
                  onClick={() => setRevokeTarget(null)}
                  className="rounded-lg border border-hairline surface-elevated px-3.5 py-2 text-xs font-medium text-secondary hover:text-primary"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={revoking}
                  onClick={() => void handleConfirmRevoke()}
                  className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                    revokeTarget.quarantine
                      ? "bg-rose-600 hover:bg-rose-500"
                      : "bg-amber-600 hover:bg-amber-500"
                  }`}
                >
                  {revoking
                    ? "Applying..."
                    : revokeTarget.quarantine
                      ? "Revoke & Quarantine"
                      : "Revoke Token"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Register Project Modal */}
      {projectOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 px-4 backdrop-blur-xs animate-fade-in"
          onClick={() => setProjectOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="register-project-title"
            className="w-full max-w-md overflow-hidden rounded-2xl surface-card shadow-2xl animate-modal-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
              <div>
                <h3 id="register-project-title" className="text-sm font-semibold text-primary">
                  Register Project
                </h3>
                <p className="text-[11px] text-muted">
                  Pre-register a canonical project so every harness resolves to the same memory scope.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProjectOpen(false)}
                aria-label="Close"
                className="rounded-lg p-1 text-muted hover:text-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateProject} className="space-y-3.5 p-5">
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-secondary">
                    Project Name
                  </span>
                  <input
                    autoFocus
                    required
                    value={projectForm.name}
                    onChange={(e) => setProjectForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="e.g. Nexus API Gateway"
                    className="w-full rounded-lg border border-hairline surface-elevated px-3 py-2 text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-secondary">
                    Workspace
                  </span>
                  <input
                    required
                    value={projectForm.workspace}
                    onChange={(e) =>
                      setProjectForm((p) => ({ ...p, workspace: e.target.value }))
                    }
                    placeholder="personal"
                    className="w-full rounded-lg border border-hairline surface-elevated px-3 py-2 text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
                  />
                </label>
              </div>

              <label className="block">
                <span className="mb-1 block text-xs font-medium text-secondary">
                  Git Remote (optional)
                </span>
                <input
                  value={projectForm.git_remote ?? ""}
                  spellCheck={false}
                  onChange={(e) =>
                    setProjectForm((p) => ({ ...p, git_remote: e.target.value }))
                  }
                  placeholder="git@github.com:acme/nexus-gateway.git"
                  className="w-full rounded-lg border border-hairline surface-elevated px-3 py-2 font-mono text-xs text-primary focus:border-indigo-500/50 focus:outline-none"
                />
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] p-3">
                <input
                  type="checkbox"
                  checked={Boolean(projectForm.isolated)}
                  onChange={(e) =>
                    setProjectForm((p) => ({ ...p, isolated: e.target.checked }))
                  }
                  className="mt-0.5 accent-amber-500"
                />
                <div className="text-xs">
                  <div className="font-semibold text-primary">Isolated project</div>
                  <p className="mt-0.5 text-[11px] text-secondary">
                    Can read global memories but can never promote or write up into workspace/global scope (client work, sensitive repos).
                  </p>
                </div>
              </label>

              <div className="flex justify-end gap-2 border-t border-hairline pt-3">
                <button
                  type="button"
                  onClick={() => setProjectOpen(false)}
                  className="rounded-lg border border-hairline surface-elevated px-3.5 py-2 text-xs font-medium text-secondary hover:text-primary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingProject || !projectForm.name.trim()}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {creatingProject ? "Registering..." : "Register Project"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
