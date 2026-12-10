/** Read the public Magpie v0.1.4916 statistics endpoints and project their display fields. */
import { REQUEST_LIMIT, type RequestPage, type RequestQuery, type RequestRecord, type UsageAnswer } from './protocol'

/** Messages explicitly constructed for the panel are safe to pass over the bridge. */
export class DisplayError extends Error {
  constructor(message: string, readonly messageEn: string) {
    super(message)
  }
}

export type Gateway = { url: string; key: string | null }
type Fields = Record<string, unknown>

export function fields(value: unknown): Fields {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new DisplayError('数据格式与预期不符。', 'Unexpected data format.')
  }
  return value as Fields
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new DisplayError('Magpie 返回了无效的计数。', 'Magpie returned an invalid count.')
  }
  return value
}

function text(value: unknown, key: string | null): string {
  if (typeof value !== 'string') return ''
  return (key ? value.replaceAll(key, '…') : value).slice(0, 240)
}

/** Keep all gateway HTTP on the worker, with the configured URL and a bounded lifetime. */
export async function gatewayRead<T>(gateway: Gateway, path: string, signal: AbortSignal, accept: string,
  read: (response: Response) => Promise<T>, timeout = 12_000): Promise<T> {
  const deadline = AbortSignal.timeout(timeout)
  const requestSignal = AbortSignal.any([signal, deadline])
  try {
    const headers = new Headers({ Accept: accept })
    if (gateway.key) headers.set('Authorization', `Bearer ${gateway.key}`)
    const url = new URL(gateway.url)
    const [endpoint, query] = path.split('?', 2)
    url.pathname = url.pathname.replace(/\/+$/, '') + endpoint
    // Keep proxy parameters while giving the operation's filters precedence.
    if (query && !url.search) url.search = query
    else if (query) for (const [name, value] of new URLSearchParams(query)) url.searchParams.set(name, value)
    const response = await fetch(url, { headers, redirect: 'manual', signal: requestSignal })
    // Reads may handle an endpoint-specific status (for example an expired SSE cursor).
    return await read(response)
  } catch (error) {
    if (error instanceof DisplayError) throw error
    if (deadline.aborted) throw new DisplayError('网关响应超时。', 'The gateway request timed out.')
    if (signal.aborted) throw new DisplayError('请求已取消。', 'The request was canceled.')
    throw new DisplayError('无法连接网关。请检查地址、网络或 TLS 证书。', 'Could not connect to the gateway. Check its address, network, or TLS certificate.')
  }
}

export async function checkGatewayResponse(response: Response): Promise<void> {
  if (response.ok) return
  const status = response.status
  await response.body?.cancel()
  if (status >= 300 && status < 400) throw new DisplayError('网关返回了重定向，请填写实际网关地址。', 'The gateway returned a redirect. Enter its actual address.')
  if (status === 401) throw new DisplayError('网关认证失败（HTTP 401）。请检查 Gateway Key。', 'Gateway authentication failed (HTTP 401). Check the Gateway Key.')
  if (status === 403) throw new DisplayError('网关拒绝访问（HTTP 403）。请确认 Gateway URL 指向网关，并检查共享设置与密钥权限。', 'The gateway denied access (HTTP 403). Check that Gateway URL points to the gateway, then check its sharing settings and key permissions.')
  if (status === 503) throw new DisplayError('Magpie 网关暂时繁忙（HTTP 503），请稍后重试。', 'The Magpie gateway is busy (HTTP 503). Please try again shortly.')
  throw new DisplayError(`网关返回 HTTP ${status}。`, `The gateway returned HTTP ${status}.`)
}

export function readJSON(gateway: Gateway, path: string, signal: AbortSignal, timeout?: number): Promise<Fields> {
  return gatewayRead(gateway, path, signal, 'application/json', async (response) => {
    await checkGatewayResponse(response)
    try {
      return fields(await response.json())
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error
      throw new DisplayError('Magpie 返回了无效的 JSON。请检查网关地址。', 'Magpie returned invalid JSON. Check the gateway address.')
    }
  }, timeout)
}

function requestRecord(value: unknown, key: string | null): RequestRecord {
  const row = fields(value)
  const status = count(row.status ?? 0)
  const tries = count(row.tries ?? 0)
  const failed = status >= 400 || (typeof row.err === 'string' && row.err !== '')
  const errorType = text(row.err_type, key)
  const host = typeof row.host === 'string' ? row.host : ''
  // Match Magpie Record.Account for older records that kept the account in host.
  const accountAt = host.lastIndexOf(' as ')
  const oldAccount = accountAt < 0 ? '' : host.slice(accountAt + 4)
  // A handed-on row describes one attempt. The later result is its own ledger row.
  let outcome: RequestRecord['outcome'] = 'unknown'
  if (row.handed_on === true) outcome = 'handedOn'
  else if (row.canceled === true || (status === 499 && (row.err_type === 'agent_canceled' || row.err === 'the agent canceled the request'))) outcome = 'canceled'
  else if (failed || row.rejected === true) outcome = 'failed'
  else if (status >= 200) outcome = tries > 1 ? 'retried' : 'answered'

  return {
    time: text(row.t, key), model: text(row.model, key), requested: text(row.req, key),
    modelName: text(row.model_name, key), requestedName: text(row.req_name, key),
    tierAsked: text(row.tier_asked, key), tierSent: text(row.tier_sent, key), tierServed: text(row.tier_served, key),
    served: text(row.served, key), wire: text(row.wire, key), provider: text(row.providerName, key) || text(row.provider, key),
    account: text(row.providerAccount || oldAccount, key), upstream: text(row.upstream, key),
    agent: text(row.agentName, key) || text(row.agent, key), source: text(row.source, key),
    status, duration: count(row.ms ?? 0), tries,
    routeId: typeof row.route_id === 'number' && Number.isSafeInteger(row.route_id) && row.route_id > 0 ? row.route_id : null,
    errorType: /^[a-z0-9_.-]{1,100}$/i.test(errorType) ? errorType : '', outcome
  }
}

/** Preserve Magpie's newest-first order and use its server-side filter semantics. */
export async function readRequests(gateway: Gateway, query: RequestQuery, signal: AbortSignal): Promise<RequestPage> {
  const search = new URLSearchParams({ period: 'all', offset: String(query.offset), limit: String(query.routeId ? 100 : REQUEST_LIMIT), via: 'through' })
  // The same public ledger can look up a route without the history's failed/retried filter.
  if (query.routeId) search.set('route', String(query.routeId))
  else if (query.filter !== 'all') search.set(query.filter, '1')
  const page = await readJSON(gateway, `/v1/magpie/usage/requests?${search}`, signal)
  if (!Array.isArray(page.rows)) throw new DisplayError('Magpie 未返回请求列表。', 'Magpie did not return a request list.')
  const rows = page.rows.map((row) => requestRecord(row, gateway.key))
  // A gateway predating the route filter may ignore it. Its unrelated rows cannot become attempts.
  return { rows: query.routeId ? rows.filter((row) => row.routeId === query.routeId) : rows, offset: count(page.offset), total: count(page.total) }
}

// Only aggregate dimensions used by the menu-bar renderer cross the bridge.
const usageGroups = ['provider', 'model', 'modelAt']
function usageDimensions(value: unknown) {
  if (value == null) return {}
  const data = fields(value)
  return Object.fromEntries(usageGroups.filter((name) => Object.hasOwn(data, name)).map((name) => [name, data[name]]))
}

/** Keep upstream aggregates, including day-chart context, without the request row. */
export async function readUsage(gateway: Gateway, search: URLSearchParams, signal: AbortSignal): Promise<UsageAnswer> {
  const answer = await readJSON(gateway, `/v1/magpie/usage/requests?${search}`, signal)
  const data: UsageAnswer = { total: count(answer.total) }
  for (const name of ['input', 'output', 'cache_read', 'cache_write', 'cache_unknown', 'cache_unknown_calls', 'calls', 'errors', 'retried', 'unpriced', 'cost']) {
    const value = answer[name] ?? 0
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new DisplayError('Magpie 返回了无效的用量数值。', 'Magpie returned an invalid usage value.')
    data[name] = value
  }
  for (const name of ['period', 'bucket', 'day', 'provider', 'computer']) {
    if (typeof answer[name] === 'string') data[name] = answer[name]
  }
  for (const name of ['providers', 'computers']) {
    if (Array.isArray(answer[name])) data[name] = answer[name].map((item) => {
      const { id, name: label } = fields(item)
      return { id, name: label }
    })
  }
  data.by = usageDimensions(answer.by)
  if (answer.chartBy) data.chartBy = usageDimensions(answer.chartBy)
  if (Array.isArray(answer.series)) data.series = answer.series.map((item) => {
    const point = fields(item)
    return { ...point, by: usageDimensions(point.by) }
  })
  return data
}
