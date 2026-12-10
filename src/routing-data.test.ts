/** The native side rail's worker contract against Magpie-shaped loopback services. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mountWorker, test } from 'orca/testing'
import type { Result, RoutingRead, RoutingTransfer } from './protocol'
import * as main from './worker'

function result<T>(answer: unknown): T {
  const reply = answer as Result<T>
  if (!reply.ok) assert.fail(reply.message)
  return reply.value
}

test('keeps a complete loopback trace, and switches to authenticated remote events without reusing the old instance', async () => {
  const traceRoute = { id: 37, agent: 'codex', model: 'asked', order: [{ id: 'a' }, { id: 'b' }],
    tries: [{ id: 'a', status: 429 }, { id: 'b', status: 200 }], prompt: { tokens: 50 }, diagnosis: '字'.repeat(106_000),
    client: '192.0.2.1', clientName: 'Workstation', clientFwd: '192.0.2.2', agentHost: 't3code' }
  const activity = { id: '12', agent: 'omp', provider: 'test-b', model: 'served', time: '2026-12-03T11:00:00Z',
    attempt: 2, fallback: true, phase: 'attempt_done', status: 200 }
  const seen: Array<[string | undefined, string, string | undefined]> = []
  const server = createServer((req, res) => {
    const path = req.url || ''
    seen.push([req.method, path, req.headers.authorization])
    if (path.startsWith('/v1/magpie/trace?')) {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ object: 'trace', pid: 3425, serves: 'app', seq: 55, ids: [37], routes: [traceRoute] }))
    } else if (path === '/mock/v1/magpie/route-events/snapshot' && req.headers.authorization === 'Bearer remote-fixture') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ cursor: 'epoch:1', active: 1, routes: [activity] }))
    } else if (path.endsWith('after=epoch%3A1')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`id: epoch:2\r\nevent: ro`)
      res.end(`ute\r\ndata: ${JSON.stringify({ cursor: 'epoch:2', kind: 'attempt_finished', route: activity })}\r\n\r\n`)
    } else if (path.endsWith('after=epoch%3A2')) {
      res.writeHead(409).end()
    } else if (path === '/mock/v1/magpie/quotas?kept=1' || path === '/mock/v1/magpie/quotas/history?days=45') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ data: [path] }))
    } else res.writeHead(404).end()
  })
  const ready = Promise.withResolvers<void>()
  server.once('error', ready.reject)
  server.listen(0, '127.0.0.1', ready.resolve)
  await ready.promise
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const worker = await mountWorker(main)
  try {
    const config = result<{ instances: { id: string }[] }>(await worker.request('instances.save', { name: 'Studio', url: base }))
    const studio = config.instances[0].id
    const all = result<{ instances: { id: string }[] }>(await worker.request('instances.save', { name: 'MBP fixture', url: `${base}/mock?gateway_key=remote-fixture` }))
    const remote = all.instances[1].id
    const read = async (input: RoutingRead) => result<RoutingTransfer>(await worker.request('routing.read', input))
    const first = await read({ id: studio, kind: 'trace', after: 11, wait: true })
    assert.ok(first.token, 'large replies use an atomic transfer')
    const second = await read({ id: studio, kind: 'next', token: first.token })
    assert.deepEqual(JSON.parse(first.chunk + second.chunk).routes, [traceRoute])
    assert.equal(second.token, undefined)
    result(await worker.request('instances.select', { id: remote }))
    assert.equal((await worker.request('routing.read', { id: studio, kind: 'trace', after: 0 })).ok, false)
    assert.equal((await worker.request('routing.read', { id: remote, kind: 'trace', after: 0 })).ok, false)
    const snapshot = JSON.parse((await read({ id: remote, kind: 'snapshot' })).chunk)
    assert.deepEqual(snapshot.routes, [activity])
    const events = JSON.parse((await read({ id: remote, kind: 'events', cursor: snapshot.cursor })).chunk)
    assert.deepEqual(events, { reset: false, events: [{ cursor: 'epoch:2', kind: 'attempt_finished', route: activity }] })
    assert.deepEqual(JSON.parse((await read({ id: remote, kind: 'events', cursor: 'epoch:2' })).chunk), { reset: true, events: [] })
    assert.deepEqual(JSON.parse((await read({ id: remote, kind: 'quotas' })).chunk), ['/mock/v1/magpie/quotas?kept=1'])
    assert.deepEqual(JSON.parse((await read({ id: remote, kind: 'quotaHistory' })).chunk), ['/mock/v1/magpie/quotas/history?days=45'])
    assert.deepEqual(seen, [
      ['GET', '/v1/magpie/trace?after=11&wait=1', undefined],
      ['GET', '/mock/v1/magpie/route-events/snapshot', 'Bearer remote-fixture'],
      ['GET', '/mock/v1/magpie/route-events?after=epoch%3A1', 'Bearer remote-fixture'],
      ['GET', '/mock/v1/magpie/route-events?after=epoch%3A2', 'Bearer remote-fixture'],
      ['GET', '/mock/v1/magpie/quotas?kept=1', 'Bearer remote-fixture'],
      ['GET', '/mock/v1/magpie/quotas/history?days=45', 'Bearer remote-fixture'],
    ])
  } finally {
    await worker.deactivate()
    const closed = Promise.withResolvers<void>()
    server.close(() => closed.resolve())
    server.closeAllConnections()
    await closed.promise
  }
})
