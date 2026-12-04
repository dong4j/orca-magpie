/** Node worker for local instance settings, encrypted credentials, and read-only stats. */
import type { OrcaWorkerApi } from 'orca/worker'
import { DisplayError, fields, readRequests, readUsage } from './gateway'
import { readRouting } from './routing-data'
import { GATEWAY_REQUIRED, WEB_NOT_CONFIGURED, type Configuration, type Instance, type InstanceDraft, type RequestQuery, type Result } from './protocol'

const SETTINGS = 'instances-v1'
// Existing v1 records already carry their gateway URL and secret reference. Web settings are optional.
type StoredInstance = Omit<Instance, 'hasKey'> & { secretRef: string | null; webSecretRef?: string }
type StoredState = { instances: StoredInstance[]; selectedId: string | null }

function configuration(state: StoredState): Configuration {
  return {
    selectedId: state.selectedId,
    instances: state.instances.map(({ id, name, url, secretRef, webUrl }) => {
      // Older Web URLs may have inline credentials. Expose only the address for editing.
      const visible = webUrl ? httpURL(webUrl) : null
      if (visible) stripKeys(visible)
      return { id, name, url, hasKey: secretRef !== null, ...(visible ? { webUrl: visible.href } : {}) }
    })
  }
}

function httpURL(address: string): URL | null {
  const url = /^https?:\/\//i.test(address) ? URL.parse(address) : null
  return url && !url.username && !url.password ? url : null
}

function stripKeys(url: URL) {
  for (const key of ['k', 'gateway_key']) {
    if (url.searchParams.has(key)) url.searchParams.delete(key)
  }
}

/** A key belongs only to the address and field where the user entered it. */
function addressInput(value: unknown, field: 'Gateway URL' | 'Web URL') {
  const gateway = field === 'Gateway URL'
  const address = typeof value === 'string' && value.length <= 4096 ? value.trim() : ''
  const url = httpURL(address)
  if (!url || (gateway && address.includes('#'))) {
    throw gateway
      ? new DisplayError('请输入 HTTP 或 HTTPS 的 Gateway URL，地址不得含用户名、密码或片段。', 'Enter an HTTP or HTTPS Gateway URL without a username, password, or fragment.')
      : new DisplayError('请输入 HTTP 或 HTTPS 的 Web URL，地址不得含用户名或密码。', 'Enter an HTTP or HTTPS Web URL without a username or password.')
  }
  const keyName = gateway ? 'gateway_key' : 'k'
  const { searchParams } = url
  if (searchParams.has(gateway ? 'k' : 'gateway_key')) {
    throw gateway
      ? new DisplayError('Web Key（k）应填在 Web URL 中。', 'Put the Web Key (k) in Web URL.')
      : new DisplayError('Gateway Key（gateway_key）应填在 Gateway URL 中。', 'Put the Gateway Key (gateway_key) in Gateway URL.')
  }
  const keys = searchParams.getAll(keyName)
  if (searchParams.has('') || keys.length > 1) {
    throw new DisplayError(`${field} 中的 ${keyName} 只能出现一次，参数名不能为空。`, `Use ${keyName} at most once in ${field}. All URL parameters must have names.`)
  }
  const key = keys[0] ?? null
  if (gateway && key !== null && !/^[\x21-\x7e]{1,2048}$/.test(key)) {
    throw new DisplayError('请输入有效的 Gateway Key。', 'Enter a valid Gateway Key.')
  }
  if (!gateway && key !== null && !/^[A-Za-z0-9._~-]{16,2048}$/.test(key)) {
    throw new DisplayError('Web Key 需至少 16 个字符，只支持字母、数字和 - . _ ~。', 'The Web Key must have at least 16 characters and may contain only letters, digits, and - . _ ~.')
  }
  if (key !== null) searchParams.delete(keyName)
  return { url, key }
}

function webAddress(url: URL) {
  // A fragment only selects a view in the browser. Query parameters can select a different proxy destination.
  return `${url.origin}${url.pathname}?${url.searchParams}`
}

function instanceOf(state: StoredState, id: unknown): StoredInstance {
  const instance = state.instances.find((item) => item.id === id)
  if (!instance) throw new DisplayError('这台实例已移除或不存在。', 'This instance was removed or no longer exists.')
  return instance
}

async function result<T>(action: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await action() }
  } catch (error) {
    // Host errors are not shown verbatim: secret store failures may include request details.
    if (error instanceof DisplayError) return { ok: false, message: error.message, messageEn: error.messageEn }
    return { ok: false, message: '插件操作失败，请重试。', messageEn: 'The plugin operation failed. Try again.' }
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
      return { ...output, warning: {
        en: 'Settings were saved. Orca could not delete an old key, which is no longer in use.',
        zh: '配置已保存，但 Orca 未能清除旧密钥。旧密钥已停止使用。',
      } }
    }
    return output
  }

  async function save(input: InstanceDraft): Promise<Configuration> {
    const draft = fields(input)
    const { url: gateway, key: gatewayKey } = addressInput(draft.url, 'Gateway URL')
    const base = gateway.origin + gateway.pathname.replace(/\/+$/, '')
    if (base.length > 512) throw new DisplayError('Gateway URL 的地址最多为 512 个字符。', 'The gateway address must be at most 512 characters.')
    const query = gateway.searchParams.toString()
    const url = query ? `${base}?${query}` : base
    const name = typeof draft.name === 'string' ? draft.name.trim() : ''
    if (!name || name.length > 80) throw new DisplayError('请输入 1–80 个字符的实例名称。', 'Enter an instance name of 1–80 characters.')
    const state = await load()
    const prior = draft.id === undefined ? null : instanceOf(state, draft.id)
    const id = prior?.id ?? crypto.randomUUID()
    const priorWeb = prior?.webUrl ? httpURL(prior.webUrl) : null
    const inlineWebKey = priorWeb?.searchParams.get('k') || null
    if (priorWeb) stripKeys(priorWeb)
    const web = draft.webUrl === undefined ? { url: priorWeb, key: null }
      : typeof draft.webUrl === 'string' && !draft.webUrl.trim() ? { url: null, key: null }
      : addressInput(draft.webUrl, 'Web URL')
    const instance: StoredInstance = { id, name, url, secretRef: prior?.url === url ? prior.secretRef : null }
    let webKey = web.key
    if (web.url) {
      instance.webUrl = web.url.href
      if (priorWeb && webAddress(priorWeb) === webAddress(web.url)) {
        if (prior?.webSecretRef) instance.webSecretRef = prior.webSecretRef
        else webKey ??= inlineWebKey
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
      throw new DisplayError('无法加密保存密钥。请检查 Orca 的系统密钥存储。', 'Could not save the encrypted key. Check Orca’s system key store.')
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
      if (instance.id !== state.selectedId) throw new DisplayError('当前实例已切换，请刷新面板。', 'The selected instance changed. Refresh the panel.')
      if (!instance.url) throw new DisplayError(GATEWAY_REQUIRED.zh, GATEWAY_REQUIRED.en)
      const key = instance.secretRef ? await orca.secrets.get(instance.secretRef) : null
      if (instance.secretRef && !key) throw new DisplayError('无法读取 Gateway Key。请重新保存该实例的密钥。', 'Could not read the Gateway Key. Save the key for this instance again.')
      return { url: instance.url, key, version: configurationVersion }
    })
  }

  orca.panels.handle('instances.get', () => result(() => serialized(async () => configuration(await load()))))
  orca.panels.handle('instances.webLaunch', (input) => result(() => serialized(async () => {
    const state = await load()
    const instance = instanceOf(state, fields(input).id)
    if (instance.id !== state.selectedId) throw new DisplayError('当前实例已切换，请刷新面板。', 'The selected instance changed. Refresh the panel.')
    const url = instance.webUrl ? httpURL(instance.webUrl) : null
    if (!url) {
      throw new DisplayError(WEB_NOT_CONFIGURED.zh, WEB_NOT_CONFIGURED.en)
    }
    // URLSearchParams removes every occurrence, including from old stored Web URLs.
    if (url.searchParams.has('gateway_key')) url.searchParams.delete('gateway_key')
    if (instance.webSecretRef) {
      const key = await orca.secrets.get(instance.webSecretRef)
      if (!key) throw new DisplayError('该实例的 Web Key 无法读取，请重新保存 Web 登录链接。', 'Could not read this instance’s Web Key. Save its Web sign-in link again.')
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
      throw new DisplayError('请求列表筛选条件无效。', 'Invalid request history filter.')
    }
    return readRequests(await selectedGateway(id), { id, offset, filter, routeId }, signal)
  }))
  // Use the existing panel-scoped chunk transfer for long periods and rankings.
  function usageSearch(query: Record<string, unknown>) {
    const { period } = query
    if (typeof period !== 'string' || !['today', '7d', '30d', 'all'].includes(period)) {
      throw new DisplayError('用量时间范围无效。', 'Invalid usage period.')
    }
    const search = new URLSearchParams({ period, limit: '1' })
    for (const name of ['provider', 'computer', 'day']) {
      const value = query[name]
      if (value === undefined) continue
      if (typeof value !== 'string' || value.length > 300 || (name === 'day' && !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
        throw new DisplayError('用量筛选条件无效。', 'Invalid usage filter.')
      }
      if (value) search.set(name, value)
    }
    return search
  }
  orca.panels.handle('routing.read', (raw, { panel, signal }) => result(async () => {
    const input = fields(raw)
    const gateway = await selectedGateway(input.id)
    if (signal.aborted) throw new DisplayError('请求已取消。', 'The request was canceled.')
    const now = Date.now()
    for (const [token, transfer] of deliveries) if (transfer.expires <= now) deliveries.delete(token)
    let token = typeof input.token === 'string' ? input.token : ''
    let delivery
    if (input.kind === 'next') {
      delivery = deliveries.get(token)
      if (!delivery || delivery.id !== input.id || delivery.panel !== panel.id) {
        throw new DisplayError('该路由快照已过期，请重新读取。', 'This routing snapshot expired. Reload it.')
      }
    } else {
      const data = input.kind === 'usage'
        ? await readUsage(gateway, usageSearch(input), signal)
        : await readRouting(gateway, input, signal)
      if (input.kind === 'usage' && configurationVersion !== gateway.version) throw new DisplayError('当前实例已切换，请刷新面板。', 'The selected instance changed. Refresh the panel.')
      if (signal.aborted) throw new DisplayError('请求已取消。', 'The request was canceled.')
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
