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
  | 'restart_engine'
  | 'bootstrap_model_config'
  | 'bootstrap_storage'
  | 'download_engine_binary'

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
      label: '通过',
      icon: CheckCircle2,
      badge: 'text-emerald-700 bg-emerald-50 border-emerald-200',
      text: 'text-emerald-700',
    }
  }
  if (status === 'warn') {
    return {
      label: '告警',
      icon: AlertTriangle,
      badge: 'text-amber-700 bg-amber-50 border-amber-200',
      text: 'text-amber-700',
    }
  }
  return {
    label: '失败',
    icon: XCircle,
    badge: 'text-rose-700 bg-rose-50 border-rose-200',
    text: 'text-rose-700',
  }
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
}

function getActionLabel(action: DoctorRepairAction): string {
  if (action === 'download_engine_binary') return '下载引擎二进制'
  if (action === 'restart_engine') return '重启引擎'
  if (action === 'bootstrap_model_config') return '重建模型配置'
  if (action === 'bootstrap_storage') return '初始化存储目录'
  return '初始化主目录'
}

export function DoctorPage() {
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
        setError(result.error || '默认修复失败')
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
        setError(result.error || '手动修复失败')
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
    <div className="h-full overflow-y-auto bg-background">
      <div className="mx-auto w-full max-w-6xl px-8 py-8">
        <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="mb-2 flex items-center gap-2.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent">
                <Stethoscope size={20} className="text-foreground" />
              </div>
              <div>
                <h1 className="text-2xl font-semibold text-foreground">Doctor</h1>
                <p className="text-sm text-muted-foreground">
                  分级修复模式：默认修复处理低风险项，手动修复由你确认执行。
                </p>
              </div>
            </div>

            {report && overallMeta && (
              <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
                <span className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 ${overallMeta.badge}`}>
                  <overallMeta.icon size={14} />
                  {overallMeta.label}
                </span>
                <span className="text-muted-foreground">上次检查: {formatTime(report.generatedAt)}</span>
                {summary && (
                  <span className="text-muted-foreground">
                    {summary.pass}通过 / {summary.warn}告警 / {summary.fail}失败
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleDefaultRepair()}
              disabled={defaultRepairing}
              className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
            >
              {defaultRepairing ? <Loader2 size={16} className="animate-spin" /> : <Wrench size={16} />}
              {defaultRepairing ? '默认修复中...' : '默认修复'}
            </button>

            <button
              type="button"
              onClick={() => void runDoctor()}
              disabled={running}
              className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
            >
              {running ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
              {running ? '检查中...' : '开始检查'}
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-6 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        )}

        {!report ? (
          <div className="rounded-2xl border border-dashed border-border bg-card px-8 py-14 text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-accent">
              <ShieldAlert size={20} className="text-foreground" />
            </div>
            <h2 className="text-lg font-medium text-foreground">尚未运行自检</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              点击“开始检查”生成当前本地链路诊断；点击“默认修复”可先尝试自动恢复基础环境。
            </p>
          </div>
        ) : (
          <div className="grid gap-5 xl:grid-cols-2">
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
                <section key={group.id} className="rounded-2xl border border-border bg-card p-5 shadow-sm">
                  <div className="mb-4 flex items-start justify-between gap-3">
                    <div>
                      <div className="mb-1 flex items-center gap-2">
                        <h2 className="text-lg font-semibold text-foreground">{group.title}</h2>
                        <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs ${meta.badge}`}>
                          <meta.icon size={12} />
                          {meta.label}
                        </span>
                      </div>
                      <p className="text-sm text-muted-foreground">{group.summary}</p>
                      {defaultFixCount > 0 && (
                        <p className="mt-1 text-xs text-muted-foreground">默认修复可处理该分组的 {defaultFixCount} 项问题。</p>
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
                            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {repairing === action ? <Loader2 size={13} className="animate-spin" /> : <Wrench size={13} />}
                            {getActionLabel(action)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-3">
                    {group.checks.map((check) => {
                      const checkMeta = getStatusMeta(check.status)
                      const repairHint = check.repairable
                        ? (check.repairLevel === 'manual' ? '手动修复' : '默认修复')
                        : ''

                      return (
                        <div key={check.id} className="rounded-xl border border-border/80 bg-background px-4 py-3">
                          <div className="mb-1 flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2">
                              <checkMeta.icon size={14} className={checkMeta.text} />
                              <span className="text-sm font-medium text-foreground">{check.label}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              {repairHint && (
                                <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                                  {repairHint}
                                </span>
                              )}
                              <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${checkMeta.badge}`}>
                                {checkMeta.label}
                              </span>
                            </div>
                          </div>
                          <p className="text-sm text-muted-foreground">{check.detail}</p>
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
    </div>
  )
}
