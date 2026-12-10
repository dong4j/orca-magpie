/** Assemble request routes from the public usage ledger in gateway page order. */
import type { RequestRecord } from './protocol'

export type RequestRoute = { key: string; routeId: number | null; records: RequestRecord[] }

/** A history belongs to one instance. Older rows without a route ID stay independent. */
export function groupRoutes(rows: RequestRecord[]): RequestRoute[] {
  const groups = new Map<number, RequestRoute>()
  const routes: RequestRoute[] = []
  for (const [position, row] of rows.entries()) {
    if (row.source === 'log' || row.source === 'reported') continue
    const routeId = row.routeId
    const group = routeId === null ? undefined : groups.get(routeId)
    if (group) {
      // Live offset pages can overlap when new rows arrive between reads.
      if (!group.records.some((previous) => previous.time === row.time && previous.model === row.model &&
          previous.provider === row.provider && previous.account === row.account && previous.outcome === row.outcome &&
          previous.status === row.status && previous.duration === row.duration)) group.records.push(row)
    } else {
      const route = { key: routeId === null ? `row:${position}` : `route:${routeId}`, routeId, records: [row] }
      if (routeId !== null) groups.set(routeId, route)
      routes.push(route)
    }
  }
  return routes
}

/** The terminal row carries the request start time, so it may sort after newer handoffs. */
export function terminalRecord(records: RequestRecord[]): RequestRecord | undefined {
  const candidates = records.filter(({ outcome }) => outcome !== 'handedOn')
  if (candidates.length <= 1) return candidates[0]
  // Old ledgers may leave earlier failures unmarked. A reply, cancellation or total try count identifies the end.
  return candidates.find(({ outcome }) => outcome === 'answered' || outcome === 'retried' || outcome === 'canceled') ??
    candidates.find(({ tries }) => tries > 1)
}

/** Keep the observed provider and reply model together, with the vendor behind an aggregator when named. */
export function destination(record: RequestRecord, language: 'en' | 'zh'): string {
  const { provider, upstream, served, wire, model, modelName } = record
  const chinese = language === 'zh'
  const vendor = upstream && provider && upstream !== provider
    ? (chinese ? `${upstream}（经 ${provider}）` : `${upstream} (via ${provider})`)
    : upstream || provider
  const replyModel = served || wire || model
  const visibleModel = (replyModel === model && modelName) || replyModel
  return `${vendor || (chinese ? '供应商未记录' : 'Provider unrecorded')} · ${visibleModel || (chinese ? '模型未记录' : 'Model unrecorded')}`
}
