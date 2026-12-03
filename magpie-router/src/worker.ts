/** Node worker for local instance settings, encrypted credentials, and read-only stats. */
import type { OrcaWorkerApi } from 'orca/worker'
import { DisplayError, fields, readRequests, readUsage } from './gateway'
import { readRouting } from './routing-data'
import { WEB_KEY_ONLY, type Configuration, type Instance, type InstanceDraft, type RequestQuery, type Result } from './protocol'

const SETTINGS = 'instances-v1'
// Existing v1 records already carry their gateway URL and secret reference. Web settings are optional.
type StoredInstance = Omit<Instance, 'hasKey'> & { secretRef: string | null; webSecretRef?: string }
type StoredState = { instances: StoredInstance[]; selectedId: string | null }

function configuration(state: StoredState): Configuration {
  return {
    selectedId: state.selectedId,
    instances: state.instances.map(({ id, name, url, secretRef, webUrl }) => {
      // Older Web URLs may still have inline credentials. The launch handler
      // reads the stored address, while the configuration bridge only shows a safe copy.
      const visible = webUrl ? URL.parse(webUrl) : null
      if (visible && (visible.searchParams.has('k') || visible.searchParams.has('gateway_key'))) {
        visible.searchParams.delete('k')
        visible.searchParams.delete('gateway_key')
        webUrl = visible.href
      }
      return { id, name, url, hasKey: secretRef !== null, ...(webUrl ? { webUrl } : {}) }
    })
  }
}

/** Magpie reserves k for Web sign-in. The plugin-only gateway_key parameter identifies a bearer explicitly. */
function instanceURL(value: unknown) {
  const address = typeof value === 'string' && value.length <= 4096 ? value.trim() : ''
  const url = /^https?:\/\//i.test(address) && !address.includes('#') ? URL.parse(address) : null
  if (!url || !url.hostname || url.username || url.password) {
    throw new DisplayError('请输入 HTTP 或 HTTPS URL，地址不得包含用户名、密码或片段。')
  }
  const { searchParams } = url
  const webKeys = searchParams.getAll('k')
  const gatewayKeys = searchParams.getAll('gateway_key')
  if (searchParams.has('') || webKeys.length > 1 || gatewayKeys.length > 1) {
    throw new DisplayError('URL 中的 k 和 gateway_key 各只能出现一次，参数名不能为空。')
  }
  const webKey = webKeys[0] ?? null
  const gatewayKey = gatewayKeys[0] ?? null
  if (webKey !== null && !/^[A-Za-z0-9._~-]{16,2048}$/.test(webKey)) {
    throw new DisplayError('Web Key 需至少 16 个字符，只支持字母、数字和 - . _ ~。')
  }
  if (gatewayKey !== null && !/^[\x21-\x7e]{1,2048}$/.test(gatewayKey)) {
    throw new DisplayError('请输入有效的 Gateway Key。')
  }
  const base = url.origin + url.pathname.replace(/\/+$/, '')
  if (base.length > 512) throw new DisplayError('URL 地址最多为 512 个字符。')
  if (webKey !== null) searchParams.delete('k')
  if (gatewayKey !== null) searchParams.delete('gateway_key')
  // Retain the Web path and ordinary query only for the browser destination.
  const webUrl = webKey !== null || url.search ? url.href : undefined
  return { base, webUrl, webKey, gatewayKey }
}

function instanceOf(state: StoredState, id: unknown): StoredInstance {
  const instance = state.instances.find((item) => item.id === id)
  if (!instance) throw new DisplayError('这台实例已移除或不存在。')
  return instance
}

async function result<T>(action: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await action() }
  } catch (error) {
    // Host errors are not shown verbatim: secret store failures may include request details.
    return { ok: false, message: error instanceof DisplayError ? error.message : '插件操作失败，请重试。' }
  }
}

/** Serialize configuration writes and take a consistent URL/key snapshot before network I/O. */
export default function activate(orca: OrcaWorkerApi): void {
  let pending: Promise<unknown> = Promise.resolve()
  let configurationVersion = 0
  // Orca caps a panel answer at 1 MiB. Pending large replies are collected by
  // token and consumed by the requesting panel, one complete snapshot at a time.
  const deliveries = new Map<string, { panel: string; id: unknown; text: string; pos: number; expires: number }>()
  const chunkSize = 100_000

  function serialized<T>(action: () => Promise<T>): Promise<T> {
    const next = pending.then(action)
    pending = next.catch(() => {})
    return next
  }

  async function load(): Promise<StoredState> {
    const saved = await orca.storage.get(SETTINGS)
    if (saved === null) return { instances: [], selectedId: null }
    return saved as StoredState
  }

  async function replaceState(state: StoredState, retired: readonly string[] = [], created: readonly string[] = []): Promise<Configuration> {
    try {
      await orca.storage.set(SETTINGS, state)
    } catch (error) {
      await Promise.allSettled(created.map((ref) => orca.secrets.delete(ref)))
      throw error
    }
    const output = configuration(state)
    configurationVersion++
    deliveries.clear()
    const removed = await Promise.allSettled(retired.map((ref) => orca.secrets.delete(ref)))
    if (removed.some(({ status }) => status === 'rejected')) {
      return { ...output, warning: '配置已保存，但 Orca 未能清除旧密钥。旧密钥已停止使用。' }
    }
    return output
  }

  async function save(input: InstanceDraft): Promise<Configuration> {
    const draft = fields(input)
    const { base, webUrl: webDestination, webKey, gatewayKey } = instanceURL(draft.url)
    const name = typeof draft.name === 'string' ? draft.name.trim() : ''
    if (!name || name.length > 80) throw new DisplayError('请输入 1–80 个字符的实例名称。')
    const state = await load()
    const prior = draft.id === undefined ? null : instanceOf(state, draft.id)
    const id = prior?.id ?? crypto.randomUUID()
    const priorWebUrl = prior?.webUrl ? URL.parse(prior.webUrl) : null
    const sameWebBase = priorWebUrl !== null && priorWebUrl.origin + priorWebUrl.pathname.replace(/\/+$/, '') === base
    // Credentials stay bound to their host, port and proxy mount. A Web-only URL does not add a gateway.
    const knownAddress = base === prior?.url || sameWebBase
    const webOnly = gatewayKey === null && (webKey !== null || (prior?.url === null && sameWebBase))
    const url = webOnly ? (knownAddress ? prior?.url ?? null : null) : base
    const instance: StoredInstance = { id, name, url, secretRef: prior?.url === url ? prior.secretRef : null }
    const webUrl = webDestination ?? (knownAddress ? prior?.webUrl : undefined)
    if (webUrl) {
      instance.webUrl = webUrl
      if ((webDestination ? sameWebBase : knownAddress) && prior?.webSecretRef) {
        instance.webSecretRef = prior.webSecretRef
      }
    }
    const created: string[] = []
    // Publish both new references together so a partial save cannot replace either original key.
    try {
      for (const [field, prefix, key] of [
        ['secretRef', 'gateway', gatewayKey], ['webSecretRef', 'web', webKey]
      ] as const) {
        if (key === null) continue
        const ref = `${prefix}-key:${crypto.randomUUID()}`
        created.push(ref)
        await orca.secrets.set(ref, key)
        instance[field] = ref
      }
    } catch {
      await Promise.allSettled(created.map((ref) => orca.secrets.delete(ref)))
      throw new DisplayError('无法加密保存密钥。请检查 Orca 的系统密钥存储。')
    }
    const retired = [prior?.secretRef, prior?.webSecretRef].filter((ref): ref is string =>
      !!ref && ref !== instance.secretRef && ref !== instance.webSecretRef)
    const instances = prior ? state.instances.map((item) => item.id === id ? instance : item) : [...state.instances, instance]
    return replaceState({ instances, selectedId: state.selectedId ?? id }, retired, created)
  }

  function selectedGateway(id: unknown) {
    return serialized(async () => {
      const state = await load()
      const instance = instanceOf(state, id)
      if (instance.id !== state.selectedId) throw new DisplayError('当前实例已切换，请刷新面板。')
      if (!instance.url) throw new DisplayError(WEB_KEY_ONLY)
      const key = instance.secretRef ? await orca.secrets.get(instance.secretRef) : null
      if (instance.secretRef && !key) throw new DisplayError('无法读取 Gateway Key。请重新保存该实例的密钥。')
      return { url: instance.url, key, version: configurationVersion }
    })
  }

  orca.panels.handle('instances.get', () => result(() => serialized(async () => configuration(await load()))))
  orca.panels.handle('instances.webLaunch', (input) => result(() => serialized(async () => {
    const state = await load()
    const instance = instanceOf(state, fields(input).id)
    if (instance.id !== state.selectedId) throw new DisplayError('当前实例已切换，请刷新面板。')
    const url = instance.webUrl ? URL.parse(instance.webUrl) : null
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new DisplayError('该实例未配置可打开的 Magpie Web 地址，请在「管理实例」填写 Web 登录链接。')
    }
    // URLSearchParams removes every occurrence, including from old stored Web URLs.
    if (url.searchParams.has('gateway_key')) url.searchParams.delete('gateway_key')
    if (instance.webSecretRef) {
      const key = await orca.secrets.get(instance.webSecretRef)
      if (!key) throw new DisplayError('该实例的 Web Key 无法读取，请重新保存 Web 登录链接。')
      url.searchParams.set('k', key)
    }
    return url.href
  })))
  orca.panels.handle('instances.save', (input) => result(() => serialized(() => save(input))))
  orca.panels.handle('instances.select', (input) => result(() => serialized(async () => {
    const state = await load()
    const { id } = instanceOf(state, fields(input).id)
    if (state.selectedId === id) return configuration(state)
    return replaceState({ ...state, selectedId: id })
  })))
  orca.panels.handle('instances.remove', (input) => result(() => serialized(async () => {
    const state = await load()
    const { id, secretRef, webSecretRef } = instanceOf(state, fields(input).id)
    const instances = state.instances.filter((item) => item.id !== id)
    const selectedId = state.selectedId === id ? instances[0]?.id ?? null : state.selectedId
    return replaceState({ instances, selectedId }, [secretRef, webSecretRef].filter((ref): ref is string => !!ref))
  })))
  orca.panels.handle('gateway.requests', (query, { signal }) => result(async () => {
    const { id, offset, filter, routeId } = fields(query) as RequestQuery
    if (!Number.isSafeInteger(offset) || offset < 0 || !['all', 'failed', 'retried'].includes(filter) ||
        (routeId !== undefined && (!Number.isSafeInteger(routeId) || routeId <= 0))) {
      throw new DisplayError('请求列表筛选条件无效。')
    }
    return readRequests(await selectedGateway(id), { id, offset, filter, routeId }, signal)
  }))
  // Use the existing panel-scoped chunk transfer for long periods and rankings.
  function usageSearch(query: Record<string, unknown>) {
    const { period } = query
    if (typeof period !== 'string' || !['today', '7d', '30d', 'all'].includes(period)) {
      throw new DisplayError('用量时间范围无效。')
    }
    const search = new URLSearchParams({ period, limit: '1' })
    for (const name of ['provider', 'computer', 'day']) {
      const value = query[name]
      if (value === undefined) continue
      if (typeof value !== 'string' || value.length > 300 || (name === 'day' && !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
        throw new DisplayError('用量筛选条件无效。')
      }
      if (value) search.set(name, value)
    }
    return search
  }
  orca.panels.handle('routing.read', (raw, { panel, signal }) => result(async () => {
    const input = fields(raw)
    const gateway = await selectedGateway(input.id)
    if (signal.aborted) throw new DisplayError('请求已取消。')
    const now = Date.now()
    for (const [token, transfer] of deliveries) if (transfer.expires <= now) deliveries.delete(token)
    let token = typeof input.token === 'string' ? input.token : ''
    let delivery
    if (input.kind === 'next') {
      delivery = deliveries.get(token)
      if (!delivery || delivery.id !== input.id || delivery.panel !== panel.id) {
        throw new DisplayError('该路由快照已过期，请重新读取。')
      }
    } else {
      const data = input.kind === 'usage'
        ? await readUsage(gateway, usageSearch(input), signal)
        : await readRouting(gateway, input, signal)
      if (input.kind === 'usage' && configurationVersion !== gateway.version) throw new DisplayError('当前实例已切换，请刷新面板。')
      if (signal.aborted) throw new DisplayError('请求已取消。')
      const key = gateway.key
      const text = key ? JSON.stringify(data ?? null, (_name, value) =>
        typeof value === 'string' ? value.replaceAll(key, '…') : value) : JSON.stringify(data ?? null)
      if (text.length <= chunkSize) return { chunk: text }
      token = crypto.randomUUID()
      delivery = { panel: panel.id, id: input.id, text, pos: 0, expires: now + 90_000 }
      deliveries.set(token, delivery)
    }
    const chunk = delivery.text.slice(delivery.pos, delivery.pos + chunkSize)
    delivery.pos += chunk.length
    if (delivery.pos === delivery.text.length) {
      deliveries.delete(token)
      return { chunk }
    }
    return { chunk, token }
  }))
}
