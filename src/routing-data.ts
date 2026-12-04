/** The official gateway read endpoints used by the native Routing frame. */
import { checkGatewayResponse, DisplayError, fields, gatewayRead, readJSON, type Gateway } from './gateway'

const PREFIX = '/v1/magpie/'
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]']
const MAX_SSE_EVENT = 64 * 1024

/** The full trace is only for a directly configured loopback gateway. */
export function routingMode(gateway: Gateway): 'trace' | 'events' {
  const address = new URL(gateway.url)
  return LOCAL_HOSTS.includes(address.hostname) && address.pathname === '/' ? 'trace' : 'events'
}

/** Consume one bounded batch from a real Magpie SSE stream, using its opaque cursor. */
async function readEvents(gateway: Gateway, after: string, signal: AbortSignal) {
  return gatewayRead(gateway, `${PREFIX}route-events?${new URLSearchParams({ after })}`, signal, 'text/event-stream', async (response) => {
    if (response.status === 409) {
      await response.body?.cancel()
      return { reset: true, events: [] }
    }
    await checkGatewayResponse(response)
    if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
      await response.body?.cancel()
      throw new DisplayError('Magpie 未返回路由事件流。', 'Magpie did not return a routing event stream.')
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffered = ''
    const events: unknown[] = []
    try {
      for (;;) {
        const next = await reader.read()
        if (next.done) return { reset: !events.length, events }
        buffered += decoder.decode(next.value, { stream: true })
        for (let split = /\r?\n\r?\n/.exec(buffered); split; split = /\r?\n\r?\n/.exec(buffered)) {
          if (split.index > MAX_SSE_EVENT) throw new DisplayError('Magpie 路由事件超出大小限制。', 'A Magpie routing event exceeded the size limit.')
          const block = buffered.slice(0, split.index).split(/\r?\n/)
          buffered = buffered.slice(split.index + split[0].length)
          const type = block.find((line) => line.startsWith('event:'))?.slice(6).trim()
          if (type === 'reset') return { reset: true, events: [] }
          if (type === 'route') {
            const data = block.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n')
            try { events.push(fields(JSON.parse(data))) }
            catch { throw new DisplayError('Magpie 返回了无效的路由事件。', 'Magpie returned an invalid routing event.') }
          }
        }
        // A heartbeat is also a batch boundary, so quiet gateways keep the UI responsive.
        if (events.length || !buffered) return { reset: false, events }
        if (buffered.length > MAX_SSE_EVENT) throw new DisplayError('Magpie 路由事件超出大小限制。', 'A Magpie routing event exceeded the size limit.')
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }, 30_000)
}

/** Dispatch only named operations without accepting client-provided URLs or HTTP methods. */
export async function readRouting(gateway: Gateway, input: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  switch (input.kind) {
    case 'mode': return routingMode(gateway)
    case 'trace': {
      if (routingMode(gateway) !== 'trace') throw new DisplayError('完整路由仅限 Magpie 本机网关。', 'Full routing traces are available only from a local Magpie gateway.')
      const after = input.after
      if (typeof after !== 'number' || !Number.isSafeInteger(after) || after < 0) throw new DisplayError('无效的路由序号。', 'Invalid routing sequence number.')
      const wait = input.wait === true
      const trace = await readJSON(gateway, `${PREFIX}trace?after=${after}${wait ? '&wait=1' : ''}`, signal, 32_000)
      if (trace.object !== 'trace' || !Array.isArray(trace.routes) || typeof trace.seq !== 'number') {
        throw new DisplayError('Magpie 未返回完整路由记录。', 'Magpie did not return a complete routing trace.')
      }
      const { object, pid, serves, ...data } = trace
      return { ...data, by: { pid, serves }, mine: true }
    }
    case 'snapshot': return readJSON(gateway, `${PREFIX}route-events/snapshot`, signal)
    case 'events': {
      const cursor = input.cursor
      if (typeof cursor !== 'string' || cursor.length > 128 || !cursor) throw new DisplayError('无效的路由事件游标。', 'Invalid routing event cursor.')
      return readEvents(gateway, cursor, signal)
    }
    case 'quotas': return (await readJSON(gateway, `${PREFIX}quotas?kept=1`, signal)).data
    case 'quotaHistory': return (await readJSON(gateway, `${PREFIX}quotas/history?days=45`, signal)).data
    default: throw new DisplayError('未知的 Routing 读取操作。', 'Unknown routing read operation.')
  }
}
