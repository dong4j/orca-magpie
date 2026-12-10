/** Loopback Magpie v0.1.4916 wire fixtures shared by the worker and sidebar tests. */
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

const ROOT = '/v1/magpie'
const row = {
  t: '2026-11-24T15:06:18.424Z', agent: 'codex', agentName: 'Codex', icon: 'codex',
  provider: 'sample', providerName: 'Sample Provider', in: 20, out: 10, ms: 41,
  cache_read: 0, cache_write: 0, cost: 0, priced: false, status: 200
}

type WireRecord = Record<string, unknown>

export function wireRecord(model: string, overrides: WireRecord = {}): WireRecord {
  return { ...row, model, ...overrides }
}

function records(name: string, secret: string): WireRecord[] {
  return [
    { ...row, t: '2026-11-24T15:09:00Z', model: `${name}-retried`, providerAccount: `${name}@test.invalid`, req: 'auto/group', served: name === 'mbp' ? 'mbp-served' : 'served-model', upstream: 'test-upstream', tries: 2, route_id: 1795532940000 },
    { ...row, t: '2026-11-24T15:08:59Z', model: `${name}-first`, providerAccount: 'first-account', status: 429, err_type: 'rate_limit_error', err: `diagnostic ${secret}`, handed_on: true, route_id: 1795532940000 },
    { ...row, model: `${name}-failed`, host: 'example.invalid as old-account', status: 499, err_type: 'upstream_timeout', err: 'magpie stopped waiting' },
    { ...row, t: '2026-11-24T15:06:12Z', model: `${name}-canceled`, status: 499, canceled: true, err_type: 'agent_canceled', err: 'the agent canceled the request' },
    { ...row, t: '2026-11-24T15:06:10Z', model: `${name}-normal`, providerName: `Provider returned ${secret}` }
  ]
}

function respond(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

export function gate() {
  const { promise, resolve } = Promise.withResolvers<void>()
  return { promise, release: resolve }
}

/** Start an independent HTTP service with its own key and deterministic response controls. */
export async function startGateway(name: string, key: string, prefix = '', rows = records(name, key)) {
  const seen: { method: string | undefined; path: string; auth: string | undefined; query: URLSearchParams }[] = []
  const modes = { redirectTo: '', delay: null as Promise<void> | null, onRead: () => {}, ignoreRouteFilter: false, busy: false }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '', 'http://127.0.0.1')
    seen.push({ method: req.method, path: url.pathname, auth: req.headers.authorization, query: url.searchParams })
    const path = url.pathname.slice(prefix.length)
    if (req.method !== 'GET' || !url.pathname.startsWith(prefix) || path !== `${ROOT}/usage/requests`) {
      respond(res, 404, { error: { message: 'wrong endpoint' } })
      return
    }
    modes.onRead()
    if (modes.delay) await modes.delay
    if (modes.redirectTo) {
      res.writeHead(307, { location: modes.redirectTo })
      res.end()
      return
    }
    if (req.headers.authorization !== `Bearer ${key}`) {
      respond(res, 401, { error: { message: `forbidden ${req.headers.authorization} ${key}` } })
      return
    }
    if (modes.busy) {
      res.setHeader('Retry-After', '1')
      respond(res, 503, { error: { message: `diagnostic ${key}` } })
      return
    }
    const route = url.searchParams.get('route')
    const all = route && !modes.ignoreRouteFilter ? rows.filter((item) => item.route_id === Number(route)) : rows
    const filtered = all.filter((item) => {
      const canceled = item.canceled === true || item.err_type === 'agent_canceled'
      const failed = !canceled && (Number(item.status) >= 400 || Boolean(item.err))
      const retried = !canceled && !failed && !item.handed_on && Number(item.tries) > 1
      if (url.searchParams.has('retried')) return retried
      if (url.searchParams.has('failed')) return failed || retried
      return true
    })
    const offset = Math.min(filtered.length, Number(url.searchParams.get('offset')))
    const limit = Number(url.searchParams.get('limit'))
    const totals = name === 'mbp' ? 1 : filtered.length
    const share = { id: 'sample', name, calls: totals, input: 20, output: 10, cache_read: 0, cache_write: 0 }
    const aggregate = limit === 1 ? { ...share, providers: [{ id: 'sample', name }],
      by: { provider: [share] }, series: [{ ...share, time: '2026-12-01T00:00:00Z' }], bucket: 'day' } : {}
    respond(res, 200, { period: url.searchParams.get('period'), offset, total: filtered.length, ...aggregate, rows: filtered.slice(offset, offset + limit) })
  })
  const ready = Promise.withResolvers<void>()
  server.once('error', ready.reject)
  server.listen(0, '127.0.0.1', ready.resolve)
  await ready.promise
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${prefix}`
  return {
    url, seen, modes,
    stop: () => {
      const closed = Promise.withResolvers<void>()
      server.close((error) => error ? closed.reject(error) : closed.resolve())
      server.closeAllConnections()
      return closed.promise
    }
  }
}
