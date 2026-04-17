import { existsSync, rmSync, statSync, readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { getDb } from './db'
import {
  HARNESSCLAW_DIR,
  ENGINE_CONFIG_PATH,
  ensureDir,
  ensureHarnessclawConfigInitialized,
  getBundledBinaryFileName,
  readEngineConfig,
  readHarnessclawConfig,
  saveEngineConfig,
} from './config'
import { DB_DIR, DB_PATH, LOGS_DIR } from './runtime-paths'

export type DoctorStatus = 'pass' | 'warn' | 'fail'
export type DoctorGroupId = 'environment' | 'engine' | 'model' | 'data'
export type DoctorRepairLevel = 'default' | 'manual'
export type DoctorRepairAction =
  | 'bootstrap_home'
  | 'bootstrap_storage'
  | 'bootstrap_model_config'
  | 'download_engine_binary'
  | 'restart_engine'

export interface DoctorCheck {
  id: string
  label: string
  status: DoctorStatus
  detail: string
  repairable?: boolean
  repairAction?: DoctorRepairAction
  repairLevel?: DoctorRepairLevel
}

export interface DoctorGroup {
  id: DoctorGroupId
  title: string
  status: DoctorStatus
  summary: string
  checks: DoctorCheck[]
}

export interface DoctorReport {
  generatedAt: number
  overallStatus: DoctorStatus
  groups: DoctorGroup[]
}

interface ActiveModelConfig {
  mode: 'direct' | 'bifrost'
  provider: string
  model: string
  apiKey: string
  baseUrl: string
}

interface DoctorRunOptions {
  engineBinaryPath: string | null
  harnessStatus: {
    status: string
    clientId: string
    sessionId: string
    subscriptions: string[]
  }
  probeTransport: () => Promise<boolean>
}

const DEFAULT_REPAIR_ACTIONS: DoctorRepairAction[] = [
  'bootstrap_home',
  'bootstrap_storage',
  'bootstrap_model_config',
]

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '')
}

function expandUserHomePath(value: string): string {
  const normalized = value.trim()
  if (!normalized) return normalized
  if (normalized === '~') return homedir()
  if (normalized.startsWith('~/') || normalized.startsWith('~\\')) {
    return join(homedir(), normalized.slice(2))
  }
  return normalized
}

function deriveStatus(checks: DoctorCheck[]): DoctorStatus {
  if (checks.some((item) => item.status === 'fail')) return 'fail'
  if (checks.some((item) => item.status === 'warn')) return 'warn'
  return 'pass'
}

function deriveSummary(title: string, status: DoctorStatus): string {
  if (status === 'pass') return `${title} ok`
  if (status === 'warn') return `${title} has warnings`
  return `${title} has failures`
}

function getBinaryFormat(path: string): 'pe' | 'elf' | 'mach-o' | 'unknown' {
  try {
    const header = readFileSync(path).subarray(0, 4)
    const hex = Array.from(header).map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase()
    if (hex.startsWith('4D5A')) return 'pe'
    if (hex === '7F454C46') return 'elf'
    if (hex === 'CFFAEDFE' || hex === 'FEEDFACF' || hex === 'CAFEBABE') return 'mach-o'
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

function expectedBinaryFormat(platform: NodeJS.Platform = process.platform): 'pe' | 'mach-o' | 'elf' {
  if (platform === 'win32') return 'pe'
  if (platform === 'darwin') return 'mach-o'
  return 'elf'
}

function getLocalEngineBinaryPath(platform: NodeJS.Platform = process.platform): string {
  const extension = platform === 'win32' ? '.exe' : ''
  return join(HARNESSCLAW_DIR, 'bin', `harnessclaw-engine${extension}`)
}

function getEngineDownloadUrls(): string[] {
  const envUrl = (process.env.HARNESSCLAW_ENGINE_DOWNLOAD_URL || '').trim()
  const fileCandidates = [
    getBundledBinaryFileName('harnessclaw-engine'),
    process.platform === 'win32' ? 'harnessclaw-engine.exe' : 'harnessclaw-engine',
    'harnessclaw-engine',
  ]
  const repos = [
    (process.env.HARNESSCLAW_ENGINE_GITHUB_REPO || '').trim(),
    'harnessclaw/harnessclaw',
    'ftlizii/harnessclaw',
  ].filter(Boolean)

  const urls: string[] = []
  if (envUrl) urls.push(envUrl)
  for (const repo of repos) {
    for (const file of fileCandidates) {
      urls.push(`https://raw.githubusercontent.com/${repo}/main/resources/bin/${file}`)
    }
  }
  return [...new Set(urls)]
}

export async function downloadEngineBinaryForCurrentPlatform(): Promise<{
  ok: boolean
  error?: string
  url?: string
  path?: string
}> {
  const urls = getEngineDownloadUrls()
  const localBinDir = join(HARNESSCLAW_DIR, 'bin')
  const targetPath = getLocalEngineBinaryPath()
  const tempPath = `${targetPath}.download.tmp`
  const expected = expectedBinaryFormat()
  const failures: string[] = []

  ensureDir(localBinDir)

  for (const url of urls) {
    try {
      const response = await fetch(url, { redirect: 'follow' })
      if (!response.ok) {
        failures.push(`${url} -> HTTP ${response.status}`)
        continue
      }

      const bytes = Buffer.from(await response.arrayBuffer())
      if (!bytes.length) {
        failures.push(`${url} -> empty response`)
        continue
      }

      writeFileSync(tempPath, bytes)
      const format = getBinaryFormat(tempPath)
      if (format !== expected) {
        failures.push(`${url} -> format ${format}, expected ${expected}`)
        rmSync(tempPath, { force: true })
        continue
      }

      renameSync(tempPath, targetPath)
      if (process.platform !== 'win32') {
        chmodSync(targetPath, 0o755)
      }

      return { ok: true, url, path: targetPath }
    } catch (error) {
      failures.push(`${url} -> ${String(error)}`)
      rmSync(tempPath, { force: true })
    }
  }

  return {
    ok: false,
    error: `No compatible engine binary found. ${failures.slice(0, 5).join(' | ')}`,
  }
}

function makeGroup(id: DoctorGroupId, title: string, checks: DoctorCheck[]): DoctorGroup {
  const status = deriveStatus(checks)
  return {
    id,
    title,
    status,
    summary: deriveSummary(title, status),
    checks,
  }
}

function checkDirectory(
  id: string,
  label: string,
  path: string,
  repairAction?: DoctorRepairAction,
): DoctorCheck {
  if (!existsSync(path)) {
    return {
      id,
      label,
      status: 'warn',
      detail: `Missing directory: ${path}`,
      repairable: Boolean(repairAction),
      repairAction,
      repairLevel: repairAction ? 'default' : undefined,
    }
  }

  if (!statSync(path).isDirectory()) {
    return {
      id,
      label,
      status: 'fail',
      detail: `Path exists but is not a directory: ${path}`,
    }
  }

  return {
    id,
    label,
    status: 'pass',
    detail: path,
  }
}

function checkWritableDir(
  id: string,
  label: string,
  path: string,
  repairAction?: DoctorRepairAction,
): DoctorCheck {
  const dirCheck = checkDirectory(id, label, path, repairAction)
  if (dirCheck.status !== 'pass') return dirCheck

  const probeFile = join(path, `.doctor-write-${Date.now()}.tmp`)
  try {
    writeFileSync(probeFile, 'ok', 'utf-8')
    rmSync(probeFile, { force: true })
    return {
      id,
      label,
      status: 'pass',
      detail: `Writable: ${path}`,
    }
  } catch (error) {
    return {
      id,
      label,
      status: 'fail',
      detail: `Not writable: ${String(error)}`,
    }
  }
}

function getWorkspaceDirFromConfig(config: Record<string, unknown>): string {
  const agents = asRecord(config.agents)
  const defaults = asRecord(agents.defaults)
  const workspace = asString(defaults.workspace)
  return expandUserHomePath(workspace || '~/.harnessclaw/workspace')
}

function getSkillsDirFromWorkspace(workspace: string): string {
  if (workspace.endsWith('/skills') || workspace.endsWith('\\skills')) {
    return workspace
  }
  return `${workspace.replace(/[\\/]$/, '')}/skills`
}

function getActiveModelConfig(config: Record<string, unknown>): ActiveModelConfig | null {
  const llm = asRecord(config.llm)
  const bifrost = asRecord(llm.bifrost)
  const bifrostEnabled = bifrost.enabled === true
  if (bifrostEnabled) {
    return {
      mode: 'bifrost',
      provider: asString(bifrost.provider),
      model: asString(bifrost.model),
      apiKey: asString(bifrost.api_key),
      baseUrl: asString(bifrost.base_url),
    }
  }

  const providerName = asString(llm.default_provider)
  const providers = asRecord(llm.providers)
  const activeProvider = asRecord(providers[providerName])
  return {
    mode: 'direct',
    provider: providerName,
    model: asString(activeProvider.model),
    apiKey: asString(activeProvider.api_key),
    baseUrl: asString(activeProvider.base_url),
  }
}

async function safeReadText(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ''
  }
}

async function smokeTestOpenAI(active: ActiveModelConfig): Promise<DoctorCheck> {
  if (!active.baseUrl || !active.apiKey || !active.model) {
    return {
      id: 'model:smoke',
      label: 'Model availability',
      status: 'warn',
      detail: 'OpenAI-compatible config is incomplete, skipped.',
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  try {
    const modelsResponse = await fetch(`${trimTrailingSlash(active.baseUrl)}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${active.apiKey}` },
      signal: controller.signal,
    })

    if (modelsResponse.ok) {
      const payload = await modelsResponse.json().catch(() => ({}))
      const list = Array.isArray((payload as { data?: unknown[] }).data)
        ? (payload as { data: Array<Record<string, unknown>> }).data
        : []
      const matched = list.some((item) => asString(item.id) === active.model)
      return {
        id: 'model:smoke',
        label: 'Model availability',
        status: matched ? 'pass' : 'warn',
        detail: matched
          ? `Auth + model list ok: ${active.model}`
          : `Endpoint reachable, but model not in list: ${active.model}`,
      }
    }

    if (modelsResponse.status === 404) {
      const chatResponse = await fetch(`${trimTrailingSlash(active.baseUrl)}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${active.apiKey}`,
        },
        body: JSON.stringify({
          model: active.model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
          temperature: 0,
        }),
        signal: controller.signal,
      })

      if (chatResponse.ok) {
        return {
          id: 'model:smoke',
          label: 'Model availability',
          status: 'pass',
          detail: `Chat fallback probe ok: ${active.model}`,
        }
      }

      const body = await safeReadText(chatResponse)
      return {
        id: 'model:smoke',
        label: 'Model availability',
        status: chatResponse.status === 401 || chatResponse.status === 403 ? 'fail' : 'warn',
        detail: `Chat fallback failed: HTTP ${chatResponse.status}${body ? ` / ${body.slice(0, 180)}` : ''}`,
      }
    }

    const body = await safeReadText(modelsResponse)
    return {
      id: 'model:smoke',
      label: 'Model availability',
      status: modelsResponse.status === 401 || modelsResponse.status === 403 ? 'fail' : 'warn',
      detail: `Model-list probe failed: HTTP ${modelsResponse.status}${body ? ` / ${body.slice(0, 180)}` : ''}`,
    }
  } catch (error) {
    return {
      id: 'model:smoke',
      label: 'Model availability',
      status: 'fail',
      detail: `Probe exception: ${String(error)}`,
    }
  } finally {
    clearTimeout(timer)
  }
}

async function smokeTestAnthropic(active: ActiveModelConfig): Promise<DoctorCheck> {
  if (!active.baseUrl || !active.apiKey || !active.model) {
    return {
      id: 'model:smoke',
      label: 'Model availability',
      status: 'warn',
      detail: 'Anthropic config is incomplete, skipped.',
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  try {
    const response = await fetch(`${trimTrailingSlash(active.baseUrl)}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': active.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: active.model,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      }),
      signal: controller.signal,
    })

    if (response.ok) {
      return {
        id: 'model:smoke',
        label: 'Model availability',
        status: 'pass',
        detail: `Anthropic probe ok: ${active.model}`,
      }
    }

    const body = await safeReadText(response)
    return {
      id: 'model:smoke',
      label: 'Model availability',
      status: response.status === 401 || response.status === 403 ? 'fail' : 'warn',
      detail: `Anthropic probe failed: HTTP ${response.status}${body ? ` / ${body.slice(0, 180)}` : ''}`,
    }
  } catch (error) {
    return {
      id: 'model:smoke',
      label: 'Model availability',
      status: 'fail',
      detail: `Probe exception: ${String(error)}`,
    }
  } finally {
    clearTimeout(timer)
  }
}

async function smokeTestModel(config: Record<string, unknown>): Promise<DoctorCheck> {
  const active = getActiveModelConfig(config)
  if (!active || !active.provider) {
    return {
      id: 'model:smoke',
      label: 'Model availability',
      status: 'warn',
      detail: 'No active provider found, skipped.',
    }
  }

  if (active.provider === 'openai') return smokeTestOpenAI(active)
  if (active.provider === 'anthropic') return smokeTestAnthropic(active)

  return {
    id: 'model:smoke',
    label: 'Model availability',
    status: 'warn',
    detail: `No built-in probe for provider: ${active.provider}`,
  }
}

async function checkClawhub(config: Record<string, unknown>): Promise<DoctorCheck[]> {
  const token = asString(config.token)
  const tokenCheck: DoctorCheck = {
    id: 'data:clawhub-token',
    label: 'ClawHub token',
    status: token ? 'pass' : 'warn',
    detail: token ? 'Configured' : 'Missing, skill marketplace may be unavailable.',
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8_000)
  try {
    const response = await fetch('https://clawhub.ai/', {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      signal: controller.signal,
      redirect: 'follow',
    })

    return [
      tokenCheck,
      {
        id: 'data:clawhub-service',
        label: 'ClawHub reachability',
        status: response.ok ? 'pass' : 'warn',
        detail: response.ok ? 'Reachable' : `Request failed: HTTP ${response.status}`,
      },
    ]
  } catch (error) {
    return [
      tokenCheck,
      {
        id: 'data:clawhub-service',
        label: 'ClawHub reachability',
        status: 'warn',
        detail: `Request error: ${String(error)}`,
      },
    ]
  } finally {
    clearTimeout(timer)
  }
}

function buildDefaultEngineConfig(existing: Record<string, unknown> = {}): Record<string, unknown> {
  const llm = asRecord(existing.llm)
  const providers = asRecord(llm.providers)
  const channels = asRecord(existing.channels)
  const websocket = asRecord(channels.websocket)
  const agents = asRecord(existing.agents)
  const defaults = asRecord(agents.defaults)

  return {
    ...existing,
    llm: {
      ...llm,
      default_provider: asString(llm.default_provider) || 'openai',
      providers: {
        anthropic: {
          api_key: '',
          base_url: '',
          model: '',
          ...asRecord(providers.anthropic),
        },
        openai: {
          api_key: '',
          base_url: '',
          model: 'xopglm5',
          ...asRecord(providers.openai),
        },
        ...providers,
      },
      bifrost: {
        enabled: false,
        provider: '',
        model: '',
        api_key: '',
        base_url: '',
        ...asRecord(llm.bifrost),
      },
    },
    channels: {
      ...channels,
      websocket: {
        enabled: true,
        host: '0.0.0.0',
        port: 8081,
        path: '/ws',
        token: '',
        ...websocket,
      },
    },
    agents: {
      ...agents,
      defaults: {
        workspace: asString(defaults.workspace) || '~/.harnessclaw/workspace',
        provider: asString(defaults.provider) || 'openai',
        model: asString(defaults.model) || 'xopglm5',
        ...defaults,
      },
    },
    clawhub: {
      token: '',
      ...asRecord(existing.clawhub),
    },
    permission: {
      mode: 'default',
      ...asRecord(existing.permission),
    },
  }
}

function getModelChecks(config: Record<string, unknown>): DoctorCheck[] {
  const llm = asRecord(config.llm)
  const bifrost = asRecord(llm.bifrost)
  const providerName = asString(llm.default_provider)
  const providers = asRecord(llm.providers)
  const provider = providerName ? asRecord(providers[providerName]) : {}
  const bifrostEnabled = bifrost.enabled === true

  const activeMode = bifrostEnabled ? 'bifrost' : 'direct'
  const activeProvider = bifrostEnabled ? asString(bifrost.provider) : providerName
  const activeModel = bifrostEnabled ? asString(bifrost.model) : asString(provider.model)
  const activeApiKey = bifrostEnabled ? asString(bifrost.api_key) : asString(provider.api_key)
  const activeBaseUrl = bifrostEnabled ? asString(bifrost.base_url) : asString(provider.base_url)

  return [
    {
      id: 'model:mode',
      label: 'Model mode',
      status: activeProvider ? 'pass' : 'warn',
      detail: activeProvider ? `${activeMode} / ${activeProvider}` : 'No active provider',
      repairable: !activeProvider,
      repairAction: !activeProvider ? 'bootstrap_model_config' : undefined,
      repairLevel: !activeProvider ? 'default' : undefined,
    },
    {
      id: 'model:key',
      label: 'API key',
      status: activeApiKey ? 'pass' : 'fail',
      detail: activeApiKey ? 'Configured' : 'Missing',
    },
    {
      id: 'model:base-url',
      label: 'Base URL',
      status: activeBaseUrl ? 'pass' : 'warn',
      detail: activeBaseUrl || 'Missing',
      repairable: !activeBaseUrl,
      repairAction: !activeBaseUrl ? 'bootstrap_model_config' : undefined,
      repairLevel: !activeBaseUrl ? 'default' : undefined,
    },
    {
      id: 'model:model',
      label: 'Model name',
      status: activeModel ? 'pass' : 'fail',
      detail: activeModel || 'Missing',
      repairable: !activeModel,
      repairAction: !activeModel ? 'bootstrap_model_config' : undefined,
      repairLevel: !activeModel ? 'default' : undefined,
    },
  ]
}

export async function runDoctorChecks(options: DoctorRunOptions): Promise<DoctorReport> {
  const engineConfig = readEngineConfig({})
  const appConfig = readHarnessclawConfig({})
  const appConfigInit = ensureHarnessclawConfigInitialized()
  const workspace = getWorkspaceDirFromConfig(engineConfig)
  const skillsDir = getSkillsDirFromWorkspace(workspace)
  const transportOk = await options.probeTransport().catch(() => false)
  const modelSmokeCheck = await smokeTestModel(engineConfig)
  const clawhubChecks = await checkClawhub(asRecord(engineConfig.clawhub))

  const environmentChecks: DoctorCheck[] = [
    {
      id: 'environment:engine-binary',
      label: 'Engine binary',
      status: options.engineBinaryPath && existsSync(options.engineBinaryPath) ? 'pass' : 'fail',
      detail: options.engineBinaryPath && existsSync(options.engineBinaryPath)
        ? options.engineBinaryPath
        : 'No engine binary found (resources/bin or ~/.harnessclaw/bin).',
      repairable: !(options.engineBinaryPath && existsSync(options.engineBinaryPath)),
      repairAction: !(options.engineBinaryPath && existsSync(options.engineBinaryPath))
        ? 'download_engine_binary'
        : undefined,
      repairLevel: !(options.engineBinaryPath && existsSync(options.engineBinaryPath))
        ? 'manual'
        : undefined,
    },
    {
      id: 'environment:home',
      label: 'HarnessClaw home',
      status: existsSync(HARNESSCLAW_DIR) ? 'pass' : 'warn',
      detail: existsSync(HARNESSCLAW_DIR) ? HARNESSCLAW_DIR : 'Not initialized',
      repairable: !existsSync(HARNESSCLAW_DIR),
      repairAction: !existsSync(HARNESSCLAW_DIR) ? 'bootstrap_home' : undefined,
      repairLevel: !existsSync(HARNESSCLAW_DIR) ? 'default' : undefined,
    },
    {
      id: 'environment:engine-config',
      label: 'Engine config',
      status: existsSync(ENGINE_CONFIG_PATH) ? 'pass' : 'warn',
      detail: existsSync(ENGINE_CONFIG_PATH) ? ENGINE_CONFIG_PATH : 'harnessclaw-engine.yaml missing',
      repairable: !existsSync(ENGINE_CONFIG_PATH),
      repairAction: !existsSync(ENGINE_CONFIG_PATH) ? 'bootstrap_model_config' : undefined,
      repairLevel: !existsSync(ENGINE_CONFIG_PATH) ? 'default' : undefined,
    },
    {
      id: 'environment:app-config',
      label: 'App config',
      status: appConfigInit.ok ? 'pass' : 'fail',
      detail: appConfigInit.ok
        ? 'App config document initialized'
        : `App config init failed: ${appConfigInit.error || 'unknown error'}`,
      repairable: !appConfigInit.ok,
      repairAction: !appConfigInit.ok ? 'bootstrap_home' : undefined,
      repairLevel: !appConfigInit.ok ? 'default' : undefined,
    },
  ]

  if (options.engineBinaryPath && existsSync(options.engineBinaryPath)) {
    const format = getBinaryFormat(options.engineBinaryPath)
    const expected = expectedBinaryFormat()
    const compatible = format === expected
    environmentChecks.splice(1, 0, {
      id: 'environment:engine-binary-format',
      label: 'Engine binary format',
      status: compatible ? 'pass' : 'fail',
      detail: compatible
        ? `Detected ${format}, matches current platform`
        : `Detected ${format}, expected ${expected}`,
      repairable: !compatible,
      repairAction: !compatible ? 'download_engine_binary' : undefined,
      repairLevel: !compatible ? 'manual' : undefined,
    })
  }

  const engineDisconnected = options.harnessStatus.status !== 'connected'
  const engineChecks: DoctorCheck[] = [
    {
      id: 'engine:status',
      label: 'Engine connection status',
      status: options.harnessStatus.status === 'connected'
        ? 'pass'
        : options.harnessStatus.status === 'connecting'
          ? 'warn'
          : 'fail',
      detail: `Current status: ${options.harnessStatus.status}`,
      repairable: engineDisconnected,
      repairAction: engineDisconnected ? 'restart_engine' : undefined,
      repairLevel: engineDisconnected ? 'manual' : undefined,
    },
    {
      id: 'engine:probe',
      label: 'WebSocket probe',
      status: transportOk ? 'pass' : 'fail',
      detail: transportOk ? 'ws://127.0.0.1:8081/ws reachable' : 'Probe failed',
      repairable: !transportOk,
      repairAction: !transportOk ? 'restart_engine' : undefined,
      repairLevel: !transportOk ? 'manual' : undefined,
    },
    {
      id: 'engine:session',
      label: 'Session state',
      status: options.harnessStatus.sessionId ? 'pass' : 'warn',
      detail: options.harnessStatus.sessionId || 'No default session yet',
    },
  ]

  const dataChecks: DoctorCheck[] = [
    checkDirectory('data:db-dir', 'Database directory', DB_DIR, 'bootstrap_storage'),
    checkWritableDir('data:logs-dir', 'Logs directory writable', LOGS_DIR, 'bootstrap_storage'),
    checkDirectory('data:skills-dir', 'Skills directory', skillsDir, 'bootstrap_storage'),
    {
      id: 'data:db-file',
      label: 'SQLite file',
      status: existsSync(DB_PATH) ? 'pass' : 'warn',
      detail: existsSync(DB_PATH) ? DB_PATH : 'SQLite file is missing, it will be created on first write.',
      repairable: !existsSync(DB_PATH),
      repairAction: !existsSync(DB_PATH) ? 'bootstrap_storage' : undefined,
      repairLevel: !existsSync(DB_PATH) ? 'default' : undefined,
    },
    {
      id: 'data:db-open',
      label: 'SQLite access',
      status: (() => {
        try {
          getDb()
          return 'pass' as const
        } catch {
          return 'fail' as const
        }
      })(),
      detail: (() => {
        try {
          getDb()
          return 'SQLite available'
        } catch (error) {
          return `SQLite open failed: ${String(error)}`
        }
      })(),
    },
    ...clawhubChecks,
    {
      id: 'data:app-config-loaded',
      label: 'App config readable',
      status: appConfig._error ? 'fail' : 'pass',
      detail: appConfig._error ? String(appConfig._error) : 'harnessclaw app config readable',
    },
  ]

  for (const check of dataChecks) {
    if (check.repairAction && !check.repairLevel) {
      check.repairLevel = check.repairAction === 'restart_engine' ? 'manual' : 'default'
    }
  }

  const modelChecks = [...getModelChecks(engineConfig), modelSmokeCheck]
  const groups = [
    makeGroup('environment', 'Environment', environmentChecks),
    makeGroup('engine', 'Engine', engineChecks),
    makeGroup('model', 'Model', modelChecks),
    makeGroup('data', 'Data', dataChecks),
  ]

  return {
    generatedAt: Date.now(),
    overallStatus: deriveStatus(groups.flatMap((group) => group.checks)),
    groups,
  }
}

export function repairDoctorAction(action: DoctorRepairAction): { ok: boolean; error?: string } {
  try {
    switch (action) {
      case 'bootstrap_home':
        ensureDir(HARNESSCLAW_DIR)
        {
          const init = ensureHarnessclawConfigInitialized()
          if (!init.ok) return { ok: false, error: init.error || 'Unable to initialize app config' }
        }
        return { ok: true }
      case 'bootstrap_storage':
        {
          const engineConfig = readEngineConfig({})
          const workspace = getWorkspaceDirFromConfig(engineConfig)
          const skillsDir = getSkillsDirFromWorkspace(workspace)
          ensureDir(HARNESSCLAW_DIR)
          ensureDir(DB_DIR)
          ensureDir(LOGS_DIR)
          ensureDir(workspace)
          ensureDir(skillsDir)
        }
        return { ok: true }
      case 'bootstrap_model_config': {
        ensureDir(HARNESSCLAW_DIR)
        const existing = readEngineConfig({})
        const next = buildDefaultEngineConfig(existing)
        return saveEngineConfig(next)
      }
      case 'restart_engine':
        return { ok: true }
      case 'download_engine_binary':
        return { ok: true }
      default:
        return { ok: false, error: `Unknown repair action: ${String(action)}` }
    }
  } catch (error) {
    return { ok: false, error: String(error) }
  }
}

export function repairDoctorDefaults(): {
  ok: boolean
  actions: DoctorRepairAction[]
  error?: string
} {
  const executed: DoctorRepairAction[] = []
  for (const action of DEFAULT_REPAIR_ACTIONS) {
    const result = repairDoctorAction(action)
    if (!result.ok) {
      return {
        ok: false,
        actions: executed,
        error: result.error || `Failed on action: ${action}`,
      }
    }
    executed.push(action)
  }

  return {
    ok: true,
    actions: executed,
  }
}
