import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react"
import { createContext, useCallback, useContext, useState } from "react"
import type { ReactNode } from "react"

export type ToastKind = "success" | "info" | "warning" | "error"

interface ToastItem {
  id: string
  kind: ToastKind
  title: string
  description?: string
}

interface ToastContextValue {
  pushToast: (title: string, opts?: { kind?: ToastKind; description?: string }) => void
}

const ToastContext = createContext<ToastContextValue>({
  pushToast: () => {},
})

export function useToast() {
  return useContext(ToastContext)
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const pushToast = useCallback(
    (title: string, opts?: { kind?: ToastKind; description?: string }) => {
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      const item: ToastItem = {
        id,
        kind: opts?.kind ?? "success",
        title,
        description: opts?.description,
      }
      setToasts((prev) => [...prev.slice(-3), item])
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id))
      }, 4200)
    },
    [],
  )

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div
        aria-live="polite"
        aria-label="Notifications"
        className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-full max-w-sm flex-col gap-2"
      >
        {toasts.map((t) => {
          const Icon =
            t.kind === "success"
              ? CheckCircle2
              : t.kind === "error"
                ? XCircle
                : t.kind === "warning"
                  ? AlertTriangle
                  : Info
          const iconClass =
            t.kind === "success"
              ? "text-emerald-500"
              : t.kind === "error"
                ? "text-rose-500"
                : t.kind === "warning"
                  ? "text-amber-500"
                  : "text-indigo-400"
          return (
            <div
              key={t.id}
              role={t.kind === "error" ? "alert" : "status"}
              className="pointer-events-auto animate-modal-in surface-card flex items-start gap-2.5 rounded-xl px-3.5 py-3 shadow-xl shadow-black/25"
            >
              <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconClass}`} />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-primary leading-snug">
                  {t.title}
                </p>
                {t.description && (
                  <p className="mt-0.5 text-[12px] text-secondary leading-snug">
                    {t.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                className="rounded-md p-0.5 text-muted hover:text-primary"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )
        })}
      </div>
    </ToastContext.Provider>
  )
}
