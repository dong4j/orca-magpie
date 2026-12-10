/** Typed messages shared by the sidebar and Node worker. Credentials are write-only. */
export type Instance = { id: string; name: string; url: string | null; hasKey: boolean; webUrl?: string }
export type LocalizedText = { en: string; zh: string }
export type Configuration = { instances: Instance[]; selectedId: string | null; warning?: LocalizedText }
export type InstanceDraft = { id?: string; name: string; url: string; webUrl?: string }
export const GATEWAY_REQUIRED: LocalizedText = {
  en: 'Enter a Gateway URL under Manage instances to read routing and usage.',
  zh: '请在「管理实例」填写 Gateway URL，以读取路由和用量。',
}
export const WEB_NOT_CONFIGURED: LocalizedText = {
  en: 'Web URL is not configured. Enter it to open Magpie Web.',
  zh: 'Web URL 未配置。填写后可在浏览器打开 Magpie Web。',
}

export type RequestFilter = 'all' | 'failed' | 'retried'
export type RequestQuery = { id: string; filter: RequestFilter; offset: number; routeId?: number }
export type UsagePeriod = 'today' | '7d' | '30d' | 'all'
/** 只读用量查询。字段是原版面板查询的白名单子集；凭据永不经此传递。 */
export type UsageQuery = { id: string; period: UsagePeriod; provider?: string; computer?: string; day?: string }
/** 公共 /v1/magpie/usage/requests 的裁剪回应：数值与字符串已由 worker 校验、脱敏。 */
export type UsageAnswer = Record<string, unknown>

export type RequestRecord = {
  time: string
  model: string
  requested: string
  served: string
  wire: string
  modelName: string
  requestedName: string
  tierAsked: string
  tierSent: string
  tierServed: string
  provider: string
  account: string
  upstream: string
  agent: string
  source: string
  status: number
  duration: number
  tries: number
  routeId: number | null
  errorType: string
  outcome: 'failed' | 'retried' | 'handedOn' | 'canceled' | 'answered' | 'unknown'
}
export type RequestPage = { rows: RequestRecord[]; offset: number; total: number }
export const REQUEST_LIMIT = 25

export type Result<T> = { ok: true; value: T } | { ok: false; message: string; messageEn: string }

export type RoutingRead = { id: string } & (
  { kind: 'mode' | 'snapshot' | 'quotas' | 'quotaHistory' } |
  (Omit<UsageQuery, 'id'> & { kind: 'usage' }) |
  { kind: 'trace'; after: number; wait?: boolean } |
  { kind: 'events'; cursor: string } |
  { kind: 'next'; token: string }
)
export type RoutingTransfer = { chunk: string; token?: string }

declare module 'orca' {
  interface PluginRequests {
    'instances.get': { output: Result<Configuration> }
    'instances.save': { input: InstanceDraft; output: Result<Configuration> }
    'instances.webLaunch': { input: { id: string }; output: Result<string> }
    'instances.select': { input: { id: string }; output: Result<Configuration> }
    'instances.remove': { input: { id: string }; output: Result<Configuration> }
    'gateway.requests': { input: RequestQuery; output: Result<RequestPage> }
    'routing.read': { input: RoutingRead; output: Result<RoutingTransfer> }
  }
}
