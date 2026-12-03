/** The real worker network boundary, exercised against independent Magpie-shaped HTTP servers. */
import assert from 'node:assert/strict'
import { hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { Result, UsageAnswer, UsageQuery } from './protocol'
import { gate, startGateway } from './test-gateways'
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

test('uses both keys from one saved URL and keeps their destinations separate', async () => {
  const gatewayKey = 'fixture-route-key'
  const webKey = 'fixture-browser-key'
  const gateway = await startGateway('studio', gatewayKey, '/magpie')
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  try {
    const name = 'Both keys'
    const url = `${gateway.url}/?k=${webKey}&theme=dark&gateway_key=${gatewayKey}&tag=one&tag=two`
    const saved = value(await worker.request('instances.save', { name, url }))
    const id = saved.selectedId!
    assert.deepEqual(saved.instances, [{ id, name, url: gateway.url, hasKey: true, webUrl: `${gateway.url}/?theme=dark&tag=one&tag=two` }])
    assert.equal(value(await worker.request('instances.webLaunch', { id })), `${gateway.url}/?theme=dark&tag=one&tag=two&k=${webKey}`)
    value(await worker.request('gateway.requests', { id, filter: 'all', offset: 0 }))
    assert.deepEqual(gateway.seen.map(({ path, auth, query }) => [path, auth, query.toString()]), [
      ['/magpie/v1/magpie/usage/requests', `Bearer ${gatewayKey}`, 'period=all&offset=0&limit=25&via=through']
    ])

    host.respond('storage.set', () => { throw hostError('action_failed', 'simulated write failure') })
    const update = await worker.request('instances.save', { id, name, url: `${gateway.url}/?gateway_key=fixture-new-route-key&k=fixture-new-browser-key` })
    assert.equal(update.ok, false)
    assert.deepEqual(value(await worker.request('instances.get')), saved)
    assert.deepEqual(Object.values(host.data().secrets).sort(), [webKey, gatewayKey].sort())
    assert.doesNotMatch(JSON.stringify([saved, host.data().storage, worker.logs]), /fixture-(route|browser)-key/)
  } finally {
    await Promise.all([worker.deactivate(), gateway.stop()])
  }
})

test('preserves v1 instances and never treats a Web sign-in link as a gateway credential', async () => {
  const gatewayKey = 'fixture-gateway-alpha'
  // A Web administrator can choose this value too. The parameter determines its use.
  const webKey = `sk-magpie-key-${'a'.repeat(48)}`
  const replacement = 'fixture-web-key-beta'
  const gateway = await startGateway('studio', gatewayKey)
  const id = 'legacy-studio'
  const host = mockHost({ storage: { 'instances-v1': {
    instances: [{ id, name: 'Studio', url: gateway.url, secretRef: 'old-ref' }], selectedId: id
  } }, secrets: { 'old-ref': gatewayKey } })
  const worker = await mountWorker(main, { host })
  try {
    const original = value(await worker.request('instances.get'))
    assert.deepEqual(original, { instances: [{ id, name: 'Studio', url: gateway.url, hasKey: true }], selectedId: id })
    const web = value(await worker.request('instances.save', { name: 'Web', url: `${gateway.url}/?k=${webKey}` }))
    const webId = web.instances[1].id
    assert.deepEqual(web.instances[1], { id: webId, name: 'Web', url: null, webUrl: `${gateway.url}/`, hasKey: false })
    assert.equal(web.selectedId, id)
    value(await worker.request('instances.select', { id: webId }))
    assert.deepEqual(await worker.request('gateway.requests', { id: webId, filter: 'all', offset: 0 }), { ok: false, message: 'Web Key 已加密保存，仅用于 Magpie 网页登录。跨机读取路由需要网关地址和 Gateway Key。' })
    assert.equal((await worker.request('routing.read', { id: webId, kind: 'mode' })).ok, false)
    assert.equal(gateway.seen.length, 0)

    const renamed = value(await worker.request('instances.save', { id: webId, name: 'Web renamed', url: gateway.url }))
    assert.equal(renamed.instances[1].url, null)
    assert.deepEqual(Object.values(host.data().secrets).sort(), [gatewayKey, webKey].sort())
    value(await worker.request('instances.save', { id: webId, name: 'Web renamed', url: `${gateway.url}/web/?k=${replacement}` }))
    assert.deepEqual(Object.values(host.data().secrets).sort(), [gatewayKey, replacement].sort())

    value(await worker.request('instances.select', { id }))
    const both = value(await worker.request('instances.save', { id, name: 'Studio', url: `${gateway.url}/?k=${webKey}` }))
    assert.equal(both.instances[0].url, gateway.url)
    assert.equal(both.instances[0].webUrl, `${gateway.url}/`)
    value(await worker.request('gateway.requests', { id, filter: 'all', offset: 0 }))
    assert.equal(gateway.seen[0].auth, `Bearer ${gatewayKey}`)
    assert.doesNotMatch(gateway.seen[0].query.toString(), /gateway_key|fixture|(?:^|&)k=/)
    for (const [invalid, reason] of [
      [`ftp://example.invalid/?k=${replacement}`, /HTTP/],
      [`https://user:${replacement}@example.invalid/`, /用户名/],
      [`https://example.invalid/#${replacement}`, /片段/],
      [`https://example.invalid/?k=${replacement}&k=${webKey}`, /各只能出现一次/],
      [`https://example.invalid/?gateway_key=${gatewayKey}&gateway_key=${gatewayKey}`, /各只能出现一次/],
      [`https://example.invalid/?=${replacement}`, /参数名不能为空/],
      ['https://example.invalid/?k=too-short', /16 个字符/],
      ['https://example.invalid/?gateway_key=bad%20key', /有效的 Gateway Key/],
    ] as const) {
      const reply = await worker.request('instances.save', { id, name: 'Rejected', url: invalid })
      assert.equal(reply.ok, false)
      if (!reply.ok) assert.match(reply.message, reason)
      assert.doesNotMatch(JSON.stringify(reply), /fixture-|sk-magpie-key-/)
    }
    assert.deepEqual(value(await worker.request('instances.get')), both)
    assert.doesNotMatch(JSON.stringify([both, host.data().storage, worker.logs]), /fixture-|sk-magpie-key-|\?k=/)
    value(await worker.request('instances.remove', { id: webId }))
    assert.deepEqual(Object.values(host.data().secrets).sort(), [gatewayKey, webKey].sort())
    const moved = value(await worker.request('instances.save', { id, name: 'Other Web', url: `https://other.example.invalid/?k=${replacement}` }))
    assert.equal(moved.instances[0].url, null)
    assert.equal(moved.instances[0].webUrl, 'https://other.example.invalid/')
    assert.equal((await worker.request('gateway.requests', { id, filter: 'all', offset: 0 })).ok, false)
    assert.equal(gateway.seen.length, 1)
    assert.deepEqual(Object.values(host.data().secrets), [replacement])
    value(await worker.request('instances.remove', { id }))
    assert.deepEqual(host.data().secrets, {})
  } finally {
    await Promise.all([worker.deactivate(), gateway.stop()])
  }
})
