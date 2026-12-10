/** The real worker network boundary, exercised against independent Magpie-shaped HTTP servers. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { Result, UsageAnswer, UsageQuery } from './protocol'
import { gate, startGateway, wireRecord } from './test-gateways'
import { destination } from './routes'
import { latestUsageRead } from './routing/usage-read'
import * as main from './worker'

function value<T>(reply: Result<T>): T {
  if (!reply.ok) assert.fail(reply.message)
  return reply.value
}

test('reads both gateways with only their own credential and preserves Magpie history filters', async () => {
  const [studio, mbp] = await Promise.all([startGateway('studio', 'studio-demo-key'), startGateway('mbp', 'mbp-demo-key', '/magpie')])
  const worker = await mountWorker(main)
  try {
    const first = value(await worker.request('instances.save', { name: 'Studio', url: `${studio.url}/?gateway_key=studio-demo-key` }))
    const second = value(await worker.request('instances.save', { name: 'MBP', url: `${mbp.url}/?gateway_key=mbp-demo-key` }))
    const [a, b] = second.instances
    assert.equal(first.selectedId, a.id)
    assert.equal(b.url, mbp.url)
    assert.equal(value(await worker.request('instances.get')).selectedId, a.id)
    assert.equal((await worker.request('gateway.requests', { id: b.id, filter: 'all', offset: 0 })).ok, false)
    assert.equal(mbp.seen.length, 0)

    const all = value(await worker.request('gateway.requests', { id: a.id, filter: 'all', offset: 0 }))
    assert.deepEqual(all.rows.map(({ model, outcome }) => [model, outcome]), [
      ['studio-retried', 'retried'], ['studio-first', 'handedOn'], ['studio-failed', 'failed'],
      ['studio-canceled', 'canceled'], ['studio-normal', 'answered']
    ])
    assert.equal(all.rows[0].routeId, all.rows[1].routeId)
    assert.equal(all.rows[0].account, 'studio@test.invalid')
    assert.equal(all.rows[0].served, 'served-model')
    assert.equal(all.rows[0].upstream, 'test-upstream')
    assert.equal(all.rows[1].errorType, 'rate_limit_error')
    assert.equal(all.rows[2].account, 'old-account')
    const failed = value(await worker.request('gateway.requests', { id: a.id, filter: 'failed', offset: 1 }))
    assert.deepEqual([failed.offset, failed.total, ...failed.rows.map((item) => item.outcome)], [1, 3, 'handedOn', 'failed'])
    const retried = value(await worker.request('gateway.requests', { id: a.id, filter: 'retried', offset: 0 }))
    assert.deepEqual(retried.rows.map((item) => item.model), ['studio-retried'])
    const route = value(await worker.request('gateway.requests', { id: a.id, filter: 'all', offset: 0, routeId: all.rows[0].routeId! }))
    assert.deepEqual(route.rows.map(({ outcome }) => outcome), ['retried', 'handedOn'])
    assert.deepEqual(studio.seen.map(({ query }) => query.toString()), [
      'period=all&offset=0&limit=25&via=through', 'period=all&offset=1&limit=25&via=through&failed=1',
      'period=all&offset=0&limit=25&via=through&retried=1', 'period=all&offset=0&limit=100&via=through&route=1795532940000'
    ])

    value(await worker.request('instances.select', { id: b.id }))
    const pageB = value(await worker.request('gateway.requests', { id: b.id, filter: 'all', offset: 0 }))
    assert.equal(pageB.rows[0].model, 'mbp-retried')
    assert.equal(studio.seen.every((call) => call.auth === 'Bearer studio-demo-key'), true)
    assert.equal(mbp.seen.every((call) => call.auth === 'Bearer mbp-demo-key' && call.path.startsWith('/magpie/')), true)

    assert.doesNotMatch(JSON.stringify([all, pageB, second, worker.host.data().storage, worker.logs]), /studio-demo-key|mbp-demo-key/)
    assert.doesNotMatch(JSON.stringify(second), /secretRef/)
    assert.deepEqual(Object.values(worker.host.data().secrets).sort(), ['mbp-demo-key', 'studio-demo-key'])
    assert.deepEqual(worker.refusals, [])
  } finally {
    await Promise.all([worker.deactivate(), studio.stop(), mbp.stop()])
  }
})

test('shows newer ledger names and service tiers without changing older request summaries', async () => {
  const key = 'demo-gateway-secret'
  const gateway = await startGateway('studio', key, '', [
    wireRecord('gpt-5', { req: 'auto/group', req_name: 'Development', model_name: `GPT-5 ${key}`, served: 'gpt-5',
      tier_asked: 'ultrafast', tier_sent: 'priority', tier_served: 'default' }),
    wireRecord('older', { wire: 'legacy-model' }),
    wireRecord('router', { model_name: 'Router', served: 'selected-model' })
  ])
  const worker = await mountWorker(main)
  try {
    const { selectedId: id } = value(await worker.request('instances.save', { name: 'Studio', url: `${gateway.url}?gateway_key=${key}` }))
    assert.ok(id)
    const page = value(await worker.request('gateway.requests', { id, filter: 'all', offset: 0 }))
    const [current, older, routed] = page.rows
    assert.deepEqual([current.requestedName, current.tierAsked, current.tierSent, current.tierServed],
      ['Development', 'ultrafast', 'priority', 'default'])
    assert.equal(destination(current, 'en'), 'Sample Provider · GPT-5 …')
    assert.equal(destination(older, 'en'), 'Sample Provider · legacy-model')
    assert.equal(older.tierServed, '')
    assert.equal(destination(routed, 'en'), 'Sample Provider · selected-model')
    assert.doesNotMatch(JSON.stringify(page), /demo-gateway-secret/)
  } finally {
    await Promise.all([worker.deactivate(), gateway.stop()])
  }
})

test('returns a retryable message for a busy ledger and still reads the next page and usage afterwards', async () => {
  const gateway = await startGateway('studio', 'demo-gateway-secret')
  const worker = await mountWorker(main)
  try {
    const { selectedId: id } = value(await worker.request('instances.save', { name: 'Studio', url: `${gateway.url}?gateway_key=demo-gateway-secret` }))
    assert.ok(id)
    const page = { id, filter: 'all' as const, offset: 1 }
    const usage = { id, kind: 'usage', period: 'today' } as const
    gateway.modes.busy = true
    for (const reply of [await worker.request('gateway.requests', page), await worker.request('routing.read', usage)]) {
      assert.equal(reply.ok, false)
      assert.match(JSON.stringify(reply), /503.*try again/i)
      assert.doesNotMatch(JSON.stringify(reply), /demo-gateway-secret|diagnostic/)
    }
    gateway.modes.busy = false
    const next = value(await worker.request('gateway.requests', page))
    assert.equal(next.offset, 1)
    assert.equal(next.rows[0].model, 'studio-first')
    assert.equal(JSON.parse(value(await worker.request('routing.read', usage)).chunk).calls, 5)
  } finally {
    await Promise.all([worker.deactivate(), gateway.stop()])
  }
})

test('does not follow redirects, reveal auth failures, or forward a key after changing the base', async () => {
  const [studio, mbp] = await Promise.all([startGateway('studio', 'studio-demo-key'), startGateway('mbp', 'mbp-demo-key')])
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  try {
    const initial = value(await worker.request('instances.save', { name: 'Studio', url: `${studio.url}?gateway_key=studio-demo-key` }))
    const id = initial.selectedId!
    studio.modes.redirectTo = `${mbp.url}/v1/magpie/usage/requests`
    assert.match(JSON.stringify(await worker.request('gateway.requests', { id, filter: 'all', offset: 0 })), /重定向/)
    assert.equal(mbp.seen.length, 0)

    const moved = value(await worker.request('instances.save', { id, name: 'Moved', url: mbp.url }))
    assert.equal(moved.instances[0].hasKey, false)
    assert.deepEqual(host.data().secrets, {})
    const unauthorized = await worker.request('gateway.requests', { id, filter: 'all', offset: 0 })
    assert.match(JSON.stringify(unauthorized), /401/)
    assert.doesNotMatch(JSON.stringify(unauthorized), /mbp-demo-key|forbidden/)
    assert.equal(mbp.seen[0].auth, undefined)
    assert.equal((await worker.request('instances.save', { name: 'Invalid', url: 'https://demo:demo@example.invalid' })).ok, false)
    const https = value(await worker.request('instances.save', { id, name: 'HTTPS', url: 'https://example.invalid/base/?gateway_key=https-demo-key' }))
    assert.equal(https.instances[0].url, 'https://example.invalid/base')
    assert.deepEqual(value(await worker.request('instances.remove', { id })), { instances: [], selectedId: null })
    assert.deepEqual(host.data().secrets, {})

    const saved = value(await worker.request('instances.save', { name: 'Studio', url: `${studio.url}?gateway_key=studio-demo-key` }))
    host.respond('storage.set', () => { throw hostError('action_failed', 'simulated write failure') })
    const refused = await worker.request('instances.save', { id: saved.selectedId!, name: 'Moved', url: `${mbp.url}?gateway_key=new-demo-key` })
    assert.equal(refused.ok, false)
    assert.deepEqual(value(await worker.request('instances.get')), saved)
    assert.deepEqual(Object.values(host.data().secrets), ['studio-demo-key'])
  } finally {
    await Promise.all([worker.deactivate(), studio.stop(), mbp.stop()])
  }
})

test('serves original Usage aggregates with whitelisted filters and the selected instance credential', async () => {
  const [studio, mbp] = await Promise.all([startGateway('studio', 'studio-demo-key'), startGateway('mbp', 'mbp-demo-key', '/magpie')])
  const worker = await mountWorker(main)
  try {
    value(await worker.request('instances.save', { name: 'Studio', url: `${studio.url}/?gateway_key=studio-demo-key` }))
    value(await worker.request('instances.save', { name: 'MBP', url: `${mbp.url}/?gateway_key=mbp-demo-key` }))
    const saved = value(await worker.request('instances.get'))
    const [a, b] = saved.instances
    value(await worker.request('instances.select', { id: a.id }))
    const read = (query: UsageQuery) => worker.request('routing.read', { ...query, kind: 'usage' })
    const totals: UsageAnswer = JSON.parse(value(await read({ id: a.id, period: 'today', provider: 'sample', computer: 'this', day: '2026-12-01' })).chunk)
    assert.equal(totals.total, 5)
    assert.equal(totals.calls, 5)
    assert.ok(Array.isArray(totals.providers))
    assert.ok(Array.isArray(totals.series))
    assert.ok((totals.by as Record<string, unknown>).provider)
    assert.equal(totals.rows, undefined)
    const seen = studio.seen.at(-1)!
    assert.equal(seen.path, '/v1/magpie/usage/requests')
    assert.deepEqual([...seen.query.keys()].sort(), ['computer', 'day', 'limit', 'period', 'provider'])
    assert.equal(seen.query.get('limit'), '1')
    assert.equal(seen.auth, 'Bearer studio-demo-key')
    const seenByA = gate(), heldByA = gate()
    studio.modes.onRead = seenByA.release
    studio.modes.delay = heldByA.promise
    const pending = read({ id: a.id, period: '7d' })
    await seenByA.promise
    // Another instance's request carries only its own credential and params.
    value(await worker.request('instances.select', { id: b.id }))
    heldByA.release()
    studio.modes.delay = null
    assert.equal((await pending).ok, false)
    const scoped: UsageAnswer = JSON.parse(value(await read({ id: b.id, period: 'all' })).chunk)
    assert.equal(scoped.calls, 1)
    assert.equal(mbp.seen[0].auth, 'Bearer mbp-demo-key')
    // The first instance no longer serves reads after the switch.
    const stale = await read({ id: a.id, period: 'today' })
    assert.equal(stale.ok, false)
    assert.match(stale.message, /已切换/)
    value(await worker.request('instances.select', { id: a.id }))
    const again = JSON.parse(value(await read({ id: a.id, period: 'today' })).chunk)
    assert.equal(studio.seen.at(-1)!.query.get('period'), 'today')
    assert.equal(again.total, 5)
    // Only the original query names pass; anything else is refused.
    const bad = await worker.request('routing.read', { id: a.id, kind: 'usage', period: 'week' } as never)
    assert.equal(bad.ok, false)
    assert.doesNotMatch(JSON.stringify([totals, bad]), /studio-demo-key|mbp-demo-key/)
  } finally {
    await Promise.all([worker.deactivate(), studio.stop(), mbp.stop()])
  }
})

test('ignores late usage replies after repeated filters, refresh, and frame exit', async () => {
  const lifetime = new AbortController()
  let pick = 'today'
  const pending: { release: () => void }[] = []
  const load = latestUsageRead(async () => {
    const selected = pick
    const read = gate()
    pending.push(read)
    await read.promise
    return selected
  }, lifetime.signal)
  const displayed: string[] = []
  const refresh = () => load(false, (answer) => displayed.push(answer), (error) => { throw error })
  const first = refresh()
  pick = '7d'
  const second = refresh()
  pick = 'today'
  const third = refresh()
  const fourth = refresh()
  pending[3].release()
  await fourth
  const fifth = refresh()
  lifetime.abort()
  pending.forEach(({ release }) => release())
  await Promise.all([first, second, third, fifth])
  assert.deepEqual(displayed, ['today'])
})

test('sanitizes saved Web destinations, restoring only the selected instance Web Key', async () => {
  const host = mockHost({ storage: { 'instances-v1': { selectedId: 'legacy', instances: [
    { id: 'legacy', name: 'Web', url: null, secretRef: null, webUrl: 'http://127.0.0.1:34999/panel?gateway_key=one&k=inline&theme=dark&gateway_key=two#usage' },
    { id: 'encrypted', name: 'Encrypted', url: 'http://127.0.0.1:34998', secretRef: 'gateway', webSecretRef: 'web', webUrl: 'http://127.0.0.1:34999/web?a=1#tab' },
    { id: 'gateway-only', name: 'Gateway only', url: 'http://127.0.0.1:34998', secretRef: null },
  ] } }, secrets: { gateway: 'gateway-only-fixture', web: 'web-launch-fixture' } })
  const worker = await mountWorker(main, { host })
  try {
    const launch = (id: string) => worker.request('instances.webLaunch', { id })
    assert.equal(value(await worker.request('instances.get')).instances[0].webUrl, 'http://127.0.0.1:34999/panel?theme=dark#usage')
    assert.equal(value(await launch('legacy')), 'http://127.0.0.1:34999/panel?k=inline&theme=dark#usage')
    assert.equal((await launch('encrypted')).ok, false)
    assert.match(JSON.stringify(await worker.request('routing.read', { id: 'legacy', kind: 'mode' })), /Gateway URL/)
    const legacy = value(await worker.request('instances.get')).instances[0]
    const migrated = value(await worker.request('instances.save', { id: legacy.id, name: legacy.name, url: 'https://gateway.invalid/magpie', webUrl: legacy.webUrl }))
    assert.equal(migrated.selectedId, 'legacy')
    assert.equal(value(await launch('legacy')), 'http://127.0.0.1:34999/panel?theme=dark&k=inline#usage')
    assert.ok(Object.values(host.data().secrets).includes('inline'))
    assert.doesNotMatch(JSON.stringify([migrated, host.data().storage, worker.logs]), /inline|\bk=|gateway_key=/)
    value(await worker.request('instances.select', { id: 'encrypted' }))
    assert.equal(value(await launch('encrypted')), 'http://127.0.0.1:34999/web?a=1&k=web-launch-fixture#tab')
    assert.equal((await launch('legacy')).ok, false)
    value(await worker.request('instances.select', { id: 'gateway-only' }))
    assert.match(JSON.stringify(await launch('gateway-only')), /未配置/)
    assert.doesNotMatch(JSON.stringify(worker.logs), /gateway-only-fixture|web-launch-fixture/)
  } finally {
    await worker.deactivate()
  }
})

test('reads only the Gateway and launches only the Web address on distinct loopback listeners', async () => {
  const gatewayKey = 'fixture-route-key'
  const webKey = 'fixture-browser-key'
  const gateway = await startGateway('studio', gatewayKey, '/magpie')
  const webSeen: Array<[string | undefined, string | undefined, string | undefined]> = []
  const web = createServer((req, res) => {
    webSeen.push([req.method, req.url, req.headers.authorization])
    res.writeHead(req.url?.startsWith('/panel?') ? 200 : 403).end()
  })
  const listening = gate()
  web.listen(0, '127.0.0.1', listening.release)
  await listening.promise
  const webOrigin = `http://127.0.0.1:${(web.address() as AddressInfo).port}`
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  try {
    const name = 'Dual address fixture'
    const url = `${gateway.url}?tenant=fixture&tag=a&tag=b&period=unused`
    const webUrl = `${webOrigin}/panel?theme=dark&tag=one&tag=two#usage`
    const saved = value(await worker.request('instances.save', { name,
      url: `${url}&gateway_key=${gatewayKey}`,
      webUrl: `${webOrigin}/panel?k=${webKey}&theme=dark&tag=one&tag=two#usage`,
    }))
    const id = saved.selectedId!
    const read = () => worker.request('gateway.requests', { id, filter: 'all', offset: 0 })
    const launch = () => worker.request('instances.webLaunch', { id })
    assert.deepEqual(saved.instances, [{ id, name, url, webUrl, hasKey: true }])
    assert.deepEqual(value(await worker.request('instances.get')), saved)
    value(await read())
    value(await worker.request('routing.read', { id, kind: 'usage', period: 'today' }))
    assert.deepEqual(webSeen, [])
    const destination = value(await launch())
    assert.equal(destination, `${webOrigin}/panel?theme=dark&tag=one&tag=two&k=${webKey}#usage`)
    assert.equal((await fetch(destination)).status, 200)
    assert.deepEqual(webSeen, [['GET', `/panel?theme=dark&tag=one&tag=two&k=${webKey}`, undefined]])
    assert.deepEqual(gateway.seen.map(({ method, path, auth, query }) => [method, path, auth, query.toString()]), [
      ['GET', '/magpie/v1/magpie/usage/requests', `Bearer ${gatewayKey}`, 'tenant=fixture&tag=a&tag=b&period=all&offset=0&limit=25&via=through'],
      ['GET', '/magpie/v1/magpie/usage/requests', `Bearer ${gatewayKey}`, 'tenant=fixture&tag=a&tag=b&period=today&limit=1'],
    ])

    const save = (url: string, webUrl?: string) => worker.request('instances.save', { id, name, url, webUrl })
    assert.deepEqual(value(await save(url, webUrl)), saved)
    const originalSecrets = host.data().secrets
    host.respond('storage.set', () => { throw hostError('action_failed', 'simulated write failure') })
    assert.equal((await save(`${url}&gateway_key=new-route-fixture`, `${webOrigin}/different?k=new-browser-fixture`)).ok, false)
    assert.deepEqual(value(await worker.request('instances.get')), saved)
    assert.deepEqual(host.data().secrets, originalSecrets)
    assert.equal(value(await launch()), destination)
    assert.doesNotMatch(JSON.stringify([saved, host.data().storage, worker.logs]), /fixture-(route|browser)-key|\bk=|gateway_key=/)
    // A Web endpoint forwarding statistics may refuse them, even on loopback.
    const deniedWorker = await mountWorker(main)
    try {
      const wrong = value(await deniedWorker.request('instances.save', { name, url: webOrigin }))
      const denied = await deniedWorker.request('gateway.requests', { id: wrong.selectedId!, filter: 'all', offset: 0 })
      assert.match(JSON.stringify(denied), /HTTP 403.*Gateway URL/)
      assert.deepEqual(webSeen.at(-1), ['GET', '/v1/magpie/usage/requests?period=all&offset=0&limit=25&via=through', undefined])
    } finally {
      await deniedWorker.deactivate()
    }
  } finally {
    const closed = Promise.withResolvers<void>()
    web.close((error) => error ? closed.reject(error) : closed.resolve())
    web.closeAllConnections()
    await Promise.all([worker.deactivate(), gateway.stop(), closed.promise])
  }
})

test('keeps each key on its existing address and rejects credentials in the wrong field', async () => {
  const gatewayKey = 'fixture-gateway-alpha'
  const webKey = 'fixture-web-key-beta'
  const gateway = await startGateway('studio', gatewayKey)
  const id = 'legacy-studio'
  const webUrl = `${gateway.url}/?theme=dark`
  const host = mockHost({ storage: { 'instances-v1': {
    // The old form could save both destinations at the same origin.
    instances: [{ id, name: 'Studio', url: gateway.url, secretRef: 'old-gateway', webUrl, webSecretRef: 'old-web' }], selectedId: id
  } }, secrets: { 'old-gateway': gatewayKey, 'old-web': webKey } })
  const worker = await mountWorker(main, { host })
  try {
    const save = (url: string, webUrl?: string) => worker.request('instances.save', { id, name: 'Studio', url, webUrl })
    const read = () => worker.request('gateway.requests', { id, filter: 'all', offset: 0 })
    const launch = () => worker.request('instances.webLaunch', { id })
    const original = value(await worker.request('instances.get'))
    assert.deepEqual(original, { instances: [{ id, name: 'Studio', url: gateway.url, webUrl, hasKey: true }], selectedId: id })
    assert.deepEqual(value(await save(`${gateway.url}/`, webUrl)), original)
    value(await read())
    assert.equal(gateway.seen[0].auth, `Bearer ${gatewayKey}`)
    assert.doesNotMatch(gateway.seen[0].query.toString(), /gateway_key|(?:^|&)k=/)
    assert.equal(value(await launch()), `${webUrl}&k=${webKey}`)

    for (const [url, web, reason] of [
      ['', webUrl, /Gateway URL/],
      [`ftp://example.invalid/?gateway_key=${gatewayKey}`, webUrl, /HTTP/],
      [`https://user:${webKey}@example.invalid/`, webUrl, /用户名/],
      [`https://example.invalid/#${webKey}`, webUrl, /片段/],
      [`${gateway.url}?k=${webKey}&gateway_key=${gatewayKey}`, webUrl, /应填在 Web URL/],
      [gateway.url, `${webUrl}&gateway_key=${gatewayKey}`, /应填在 Gateway URL/],
      [gateway.url, `https://user:${webKey}@example.invalid/`, /Web URL.*用户名/],
      [gateway.url, `${webUrl}&k=${webKey}&k=${webKey}`, /只能出现一次/],
      [`${gateway.url}?gateway_key=${gatewayKey}&gateway_key=${gatewayKey}`, webUrl, /只能出现一次/],
      [gateway.url, `https://example.invalid/?=${webKey}`, /参数名不能为空/],
      [gateway.url, 'https://example.invalid/?k=too-short', /16 个字符/],
      [`${gateway.url}?gateway_key=bad%20key`, webUrl, /有效的 Gateway Key/],
    ] as const) {
      const reply = await save(url, web)
      assert.equal(reply.ok, false)
      if (!reply.ok) assert.match(reply.message, reason)
      assert.doesNotMatch(JSON.stringify(reply), /fixture-/)
    }
    assert.deepEqual(value(await worker.request('instances.get')), original)
    assert.deepEqual(host.data().secrets, { 'old-gateway': gatewayKey, 'old-web': webKey })

    const fragmentChange = `${webUrl}#usage`
    value(await save(gateway.url, fragmentChange))
    assert.equal(value(await launch()), `${webUrl}&k=${webKey}#usage`)
    const otherWeb = 'https://other.example.invalid/reverse?theme=light#usage'
    const movedWeb = value(await save(gateway.url, otherWeb))
    assert.equal(movedWeb.instances[0].hasKey, true)
    assert.equal(value(await launch()), otherWeb)
    assert.deepEqual(host.data().secrets, { 'old-gateway': gatewayKey })
    const authenticatedWeb = 'fixture-fresh-web-key'
    value(await save(gateway.url, otherWeb.replace('#', `&k=${authenticatedWeb}#`)))
    const movedGateway = value(await save(`${gateway.url}?tenant=other`))
    assert.equal(movedGateway.instances[0].hasKey, false)
    assert.equal(movedGateway.instances[0].webUrl, otherWeb)
    assert.match(JSON.stringify(await read()), /401/)
    assert.equal(gateway.seen.at(-1)!.auth, undefined)
    assert.equal(value(await launch()), otherWeb.replace('#', `&k=${authenticatedWeb}#`))
    assert.deepEqual(Object.values(host.data().secrets), [authenticatedWeb])

    value(await save(`${gateway.url}?gateway_key=${gatewayKey}`))
    const cleared = value(await save(gateway.url, ' '))
    assert.deepEqual(cleared, { selectedId: id, instances: [{ id, name: 'Studio', url: gateway.url, hasKey: true }] })
    assert.match(JSON.stringify(await launch()), /未配置/)
    assert.deepEqual(Object.values(host.data().secrets), [gatewayKey])
    assert.doesNotMatch(JSON.stringify([cleared, host.data().storage, worker.logs]), /fixture-|\bk=|gateway_key=/)
    value(await worker.request('instances.remove', { id }))
    assert.deepEqual(host.data().secrets, {})
  } finally {
    await Promise.all([worker.deactivate(), gateway.stop()])
  }
})
