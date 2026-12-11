import { ArrowRight, Brain, Eye, Lock, Moon, Server, Sun } from "lucide-react"
import { useState } from "react"
import type { FormEvent } from "react"

interface LoginScreenProps {
  serverOnline: boolean
  onLogin: (password: string) => Promise<void>
  onEnterPreview: () => void
  theme: "dark" | "light"
  onToggleTheme: () => void
}

export function LoginScreen({
  serverOnline,
  onLogin,
  onEnterPreview,
  theme,
  onToggleTheme,
}: LoginScreenProps) {
  const [password, setPassword] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!password.trim()) return
    setError(null)
    setSubmitting(true)
    try {
      await onLogin(password)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Authentication failed. Check your Engram admin password.",
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden surface-canvas px-4 py-12">
      {/* Subtle radial glow */}
      <div
        className="pointer-events-none absolute -top-40 left-1/2 h-[420px] w-[680px] -translate-x-1/2 rounded-full opacity-25 blur-3xl"
        style={{
          background:
            "radial-gradient(circle, rgba(99,102,241,0.45) 0%, rgba(16,185,129,0.12) 45%, transparent 72%)",
        }}
      />

      <button
        type="button"
        onClick={onToggleTheme}
        className="absolute top-5 right-5 inline-flex items-center gap-1.5 rounded-lg border border-hairline surface-card px-2.5 py-1.5 text-xs font-medium text-secondary hover:text-primary"
      >
        {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        {theme === "dark" ? "Light" : "Dark"}
      </button>

      <div className="relative z-10 w-full max-w-[400px] animate-modal-in">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-indigo-500/30 bg-indigo-500/12 text-indigo-500 dark:text-indigo-400 shadow-lg shadow-indigo-500/10">
            <Brain className="h-5 w-5" />
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-primary">
            Engram MCP
          </h1>
          <p className="mt-1 text-[13px] text-secondary">
            Cross-agent memory observatory & control plane
          </p>
        </div>

        <div className="surface-card rounded-2xl p-6 shadow-2xl shadow-black/20">
          <div className="mb-5 flex items-center justify-between rounded-lg border border-hairline surface-elevated px-3 py-2 text-xs">
            <span className="inline-flex items-center gap-2 text-secondary">
              <Server className="h-3.5 w-3.5 text-muted" />
              Engram Server Status
            </span>
            <span
              className={`inline-flex items-center gap-1.5 font-medium ${
                serverOnline ? "text-emerald-500" : "text-amber-500"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  serverOnline ? "bg-emerald-500" : "bg-amber-500"
                }`}
              />
              {serverOnline ? "Reachable (Auth Required)" : "Standalone / Offline"}
            </span>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="cortex-admin-password"
                className="mb-1.5 block text-xs font-medium text-secondary"
              >
                Admin Password
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <input
                  id="cortex-admin-password"
                  type="password"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter CORTEX_ADMIN_PASSWORD"
                  className="w-full rounded-lg border border-hairline surface-elevated py-2 pr-3 pl-9 text-sm text-primary placeholder:text-muted focus:border-indigo-500/60 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
            </div>

            {error && (
              <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-500 dark:text-rose-300">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting || !password.trim()}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? "Signing in..." : "Sign in to Live Server"}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          <div className="my-5 flex items-center gap-3">
            <div className="h-px flex-1 bg-slate-500/15" />
            <span className="text-[11px] font-medium uppercase tracking-wider text-muted">
              or
            </span>
            <div className="h-px flex-1 bg-slate-500/15" />
          </div>

          <button
            type="button"
            onClick={onEnterPreview}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-strong surface-elevated px-4 py-2.5 text-sm font-medium text-primary transition hover:border-indigo-500/40 hover:bg-indigo-500/10"
          >
            <Eye className="h-4 w-4 text-indigo-400" />
            Explore Interactive Preview
          </button>
          <p className="mt-2.5 text-center text-[11px] leading-relaxed text-muted">
            Interactive Preview runs a full mutable simulation across Claude Code, Codex, Cursor, OpenCode, Gemini CLI, and Antigravity.
          </p>
        </div>
      </div>
    </div>
  )
}
