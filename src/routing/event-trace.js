/** Adapt the official redacted SSE events for the original SVG player. */
import { copy } from './panel-language.ts';

export class EventTrace {
  routes = new Map();
  cursor = '';
  seq = 0;
  epoch = 0;

  /** Reset when the gateway reports a new stream epoch or lost cursor. */
  snapshot(data) {
    if (!Array.isArray(data.routes) || typeof data.cursor !== 'string' || !data.cursor) {
      throw new Error(copy('Magpie did not return a routing events snapshot.', 'Magpie 未返回路由事件快照。'));
    }
    this.routes.clear();
    this.cursor = data.cursor;
    this.epoch++;
    return this.frame(data.routes.map((route) => this.update(route)));
  }

  apply(events) {
    const changed = new Map();
    for (const event of events) {
      const route = this.update(event.route);
      if (event.cursor) this.cursor = event.cursor;
      if (route) changed.set(route.id, route);
      else changed.delete(Number.parseInt(event.route?.id, 36));
    }
    return this.frame([...changed.values()]);
  }

  /** Only put a seat on the diagram when a real attempt identified its provider. */
  update(event) {
    if (!event || !/^[a-z0-9]+$/.test(event.id)) return null;
    const id = Number.parseInt(event.id, 36);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    if (event.phase === 'dropped') { this.routes.delete(id); return null; }
    const previous = this.routes.get(id);
    const order = [...(previous?.order || [])];
    const tries = [...(previous?.tries || [])];
    if (event.provider && event.attempt > 0) {
      const index = tries.findIndex((attempt) => attempt.observed === event.attempt);
      const prior = tries[index];
      const model = prior?.model || event.model || '';
      const seat = prior?.id || `${event.provider}/${model}`;
      if (!order.some((member) => member.id === seat)) {
        order.push({ id: seat, kind: 'provider', provider: event.provider, model, name: event.provider });
      }
      const observed = {
        id: seat, model, observed: event.attempt, served: model !== event.model ? event.model : undefined,
        done: event.phase === 'attempt_done' || event.phase === 'done', status: event.status || 0,
        fail: event.failed ? 'unknown' : '', ms: event.ms, ttft: event.ttft_ms,
      };
      if (index < 0) tries.push(observed);
      else tries[index] = observed;
    }
    const route = { id, seq: ++this.seq, time: event.time, agent: event.agent || 'other',
      model: event.model || previous?.model || '', provider: event.provider || previous?.provider || '',
      phase: event.phase, done: event.phase === 'done', status: event.status || 0, ms: event.ms,
      ttft: event.ttft_ms, orcaObserved: true, orcaFailed: !!event.failed, orcaAttempt: event.attempt, order, tries, left: [] };
    this.routes.set(id, route);
    return route;
  }

  frame(changed) {
    for (const id of [...this.routes.keys()].sort((a, b) => b - a).slice(60)) this.routes.delete(id);
    return { mine: true, by: { pid: this.epoch }, seq: this.seq, now: new Date().toISOString(),
      routes: changed.filter((route) => route && this.routes.has(route.id)), ids: [...this.routes.keys()] };
  }
}
