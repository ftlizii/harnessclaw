import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Stethoscope,
  Wrench,
  XCircle,
} from 'lucide-react'

type DoctorStatus = 'pass' | 'warn' | 'fail'
type DoctorRepairLevel = 'default' | 'manual'
type DoctorRepairAction =
  | 'bootstrap_home'
  | 'bootstrap_storage'
  | 'bootstrap_model_config'
  | 'download_engine_binary'
  | 'restart_engine'

interface DoctorCheck {
  id: string
  label: string
  status: DoctorStatus
  detail: string
  repairable?: boolean
  repairAction?: DoctorRepairAction
  repairLevel?: DoctorRepairLevel
}

interface DoctorGroup {
  id: 'environment' | 'engine' | 'model' | 'data'
  title: string
  status: DoctorStatus
  summary: string
  checks: DoctorCheck[]
}

interface DoctorReport {
  generatedAt: number
  overallStatus: DoctorStatus
  groups: DoctorGroup[]
}

const STORAGE_KEY = 'doctor:last-report'

function getStatusMeta(status: DoctorStatus) {
  if (status === 'pass') {
    return {
      label: 'Pass',
      icon: CheckCircle2,
      badge: 'text-emerald-700 bg-emerald-50 border-emerald-200',
      text: 'text-emerald-700',
    }
  }
  if (status === 'warn') {
    return {
      label: 'Warn',
      icon: AlertTriangle,
      badge: 'text-amber-700 bg-amber-50 border-amber-200',
      text: 'text-amber-700',
    }
  }
  return {
    label: 'Fail',
    icon: XCircle,
    badge: 'text-rose-700 bg-rose-50 border-rose-200',
    text: 'text-rose-700',
  }
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
}

function getActionLabel(action: DoctorRepairAction): string {
  if (action === 'download_engine_binary') return 'Download engine binary'
  if (action === 'restart_engine') return 'Restart engine'
  if (action === 'bootstrap_model_config') return 'Rebuild model config'
  if (action === 'bootstrap_storage') return 'Init storage'
  return 'Init home directory'
}

export function DoctorSection() {
  const [report, setReport] = useState<DoctorReport | null>(null)
  const [running, setRunning] = useState(false)
  const [repairing, setRepairing] = useState<string | null>(null)
  const [defaultRepairing, setDefaultRepairing] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return
    try {
      setReport(JSON.parse(raw) as DoctorReport)
    } catch {
      sessionStorage.removeItem(STORAGE_KEY)
    }
  }, [])

  const runDoctor = async () => {
    setRunning(true)
    setError('')
    try {
      const next = await window.doctor.run()
      setReport(next)
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch (runError) {
      setError(String(runError))
    } finally {
      setRunning(false)
    }
  }

  const handleDefaultRepair = async () => {
    setDefaultRepairing(true)
    setError('')
    try {
      const result = await window.doctor.repairDefault()
      if (!result.ok) {
        setError(result.error || 'Default repair failed')
      }
      const next = await window.doctor.run()
      setReport(next)
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch (repairError) {
      setError(String(repairError))
    } finally {
      setDefaultRepairing(false)
    }
  }

  const handleManualRepair = async (action: DoctorRepairAction) => {
    setRepairing(action)
    setError('')
    try {
      const result = await window.doctor.repair(action)
      if (!result.ok) {
        setError(result.error || 'Manual repair failed')
      }
      const next = await window.doctor.run()
      setReport(next)
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch (repairError) {
      setError(String(repairError))
    } finally {
      setRepairing(null)
    }
  }

  const summary = useMemo(() => {
    if (!report) return null
    const pass = report.groups.filter((group) => group.status === 'pass').length
    const warn = report.groups.filter((group) => group.status === 'warn').length
    const fail = report.groups.filter((group) => group.status === 'fail').length

    const defaultRepairs = new Set<DoctorRepairAction>()
    const manualRepairs = new Set<DoctorRepairAction>()
    for (const group of report.groups) {
      for (const check of group.checks) {
        if (!check.repairable || !check.repairAction) continue
        if (check.repairLevel === 'manual') manualRepairs.add(check.repairAction)
        else defaultRepairs.add(check.repairAction)
      }
    }

    return {
      pass,
      warn,
      fail,
      defaultRepairCount: defaultRepairs.size,
      manualRepairCount: manualRepairs.size,
    }
  }, [report])

  const overallMeta = report ? getStatusMeta(report.overallStatus) : null

  return (
    <div>
      <div className="mb-6">
        <div className="mb-2 flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent">
            <Stethoscope size={16} className="text-foreground" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-foreground">Doctor</h2>
            <p className="text-xs text-muted-foreground">
              Run diagnostics, apply default fixes, then use manual repair when needed.
            </p>
          </div>
        </div>

        {report && overallMeta && (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
            <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 ${overallMeta.badge}`}>
              <overallMeta.icon size={12} />
              {overallMeta.label}
            </span>
            <span className="text-muted-foreground">Last run: {formatTime(report.generatedAt)}</span>
            {summary && (
              <span className="text-muted-foreground">
                {summary.pass} pass / {summary.warn} warn / {summary.fail} fail
              </span>
            )}
          </div>
        )}
      </div>

      <div className="mb-4 flex items-center gap-2">
        <button
          type="button"
          onClick={() => void handleDefaultRepair()}
          disabled={defaultRepairing}
          className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
        >
          {defaultRepairing ? <Loader2 size={14} className="animate-spin" /> : <Wrench size={14} />}
          {defaultRepairing ? 'Repairing...' : 'Default Repair'}
        </button>

        <button
          type="button"
          onClick={() => void runDoctor()}
          disabled={running}
          className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
        >
          {running ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          {running ? 'Checking...' : 'Run Check'}
        </button>
      </div>

      {error && (
        <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {error}
        </div>
      )}

      {!report ? (
        <div className="rounded-2xl border border-dashed border-border bg-card px-6 py-10 text-center">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-accent">
            <ShieldAlert size={18} className="text-foreground" />
          </div>
          <h3 className="text-base font-medium text-foreground">No diagnosis report yet</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Click "Run Check" to inspect your local chain.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {report.groups.map((group) => {
            const meta = getStatusMeta(group.status)
            const manualActions = Array.from(
              new Set(
                group.checks
                  .filter((check) => check.repairable && check.repairAction && check.repairLevel === 'manual')
                  .map((check) => check.repairAction as DoctorRepairAction),
              ),
            )
            const defaultFixCount = group.checks.filter(
              (check) => check.repairable && check.repairAction && check.repairLevel !== 'manual',
            ).length

            return (
              <section key={group.id} className="rounded-2xl border border-border bg-card p-4 shadow-sm">
                <div className="mb-3 flex items-start justify-between gap-3">
                  <div>
                    <div className="mb-1 flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-foreground">{group.title}</h3>
                      <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${meta.badge}`}>
                        <meta.icon size={11} />
                        {meta.label}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">{group.summary}</p>
                    {defaultFixCount > 0 && (
                      <p className="mt-1 text-xs text-muted-foreground">Default repair can handle {defaultFixCount} checks.</p>
                    )}
                  </div>

                  {manualActions.length > 0 && (
                    <div className="flex flex-wrap justify-end gap-2">
                      {manualActions.map((action) => (
                        <button
                          key={action}
                          type="button"
                          onClick={() => void handleManualRepair(action)}
                          disabled={repairing === action}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {repairing === action ? <Loader2 size={12} className="animate-spin" /> : <Wrench size={12} />}
                          {getActionLabel(action)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-2.5">
                  {group.checks.map((check) => {
                    const checkMeta = getStatusMeta(check.status)
                    const repairHint = check.repairable
                      ? (check.repairLevel === 'manual' ? 'Manual repair' : 'Default repair')
                      : ''

                    return (
                      <div key={check.id} className="rounded-xl border border-border/80 bg-background px-3 py-2.5">
                        <div className="mb-1 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <checkMeta.icon size={13} className={checkMeta.text} />
                            <span className="text-sm font-medium text-foreground">{check.label}</span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            {repairHint && (
                              <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                                {repairHint}
                              </span>
                            )}
                            <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${checkMeta.badge}`}>
                              {checkMeta.label}
                            </span>
                          </div>
                        </div>
                        <p className="text-xs text-muted-foreground">{check.detail}</p>
                      </div>
                    )
                  })}
                </div>
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
