/** Paginated request-history summaries from the public gateway ledger. */
import { destination, groupRoutes, terminalRecord } from '../routes.ts';

/** Preserve the trace above and keep history filters and paging independent of Usage. */
export function mountRequestHistory(parent, instance, request, noteAccounts, signal) {
  const formatDate = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const ledger = el('section', 'orca-data-section'), rows = el('div', 'list');
  const status = el('p', 'note');
  status.setAttribute('role', 'status');
  const filter = el('select');
  filter.setAttribute('aria-label', '用量摘要筛选');
  for (const [id, name] of [['all', '全部'], ['failed', '失败'], ['retried', '重试成功']]) filter.append(new Option(name, id));
  const next = el('button', 'text', '加载更早的摘要');
  const refresh = el('button', 'text', '刷新摘要');
  const head = el('div', 'row-head');
  head.append(el('span', 'label', '请求历史 · 网关用量摘要'), el('span', 'grow'), filter, refresh);
  ledger.append(head, el('p', 'note', 'Magpie 未开放按日完整历史。下方为用量接口保留的摘要，不能用于原版回放。'), status, rows, next);
  parent.append(ledger);
  let offset = 0, records = [], reading;

  async function load(reset) {
    reading?.abort();
    reading = new AbortController();
    const pending = AbortSignal.any([signal, reading.signal]);
    if (reset) {
      offset = 0;
      records = [];
      rows.replaceChildren();
    }
    next.disabled = true;
    status.textContent = '正在读取用量摘要…';
    try {
      const result = await request('gateway.requests', { id: instance.id, offset, filter: filter.value }, pending);
      if (pending.aborted) return;
      records.push(...result.rows);
      offset = result.offset + result.rows.length;
      noteAccounts(records);
      const groups = groupRoutes(records);
      rows.replaceChildren(...groups.map((group) => {
        const last = terminalRecord(group.records);
        const observed = last || group.records[0];
        const time = Date.parse(observed.time);
        const details = el('details', 'orca-ledger-row');
        const summary = el('summary');
        summary.append(el('span', 'note', Number.isFinite(time) ? formatDate.format(time) : '—'),
          el('b', '', observed.requested || observed.model || '未记录模型'),
          el('span', '', last?.outcome === 'answered' || last?.outcome === 'retried' ? destination(last) : last ? `HTTP ${last.status || '—'}` : '终态未记录'));
        const attempts = el('div', 'orca-ledger-attempts');
        details.append(summary, attempts);
        const draw = (items) => attempts.replaceChildren(...items.map((row) =>
          el('p', 'note', `${destination(row)} · HTTP ${row.status || '—'}${row.errorType ? ` · ${row.errorType}` : ''}`)));
        draw(group.records);
        if (group.routeId !== null) details.addEventListener('toggle', async () => {
          if (!details.open) return;
          try {
            const found = await request('gateway.requests', { id: instance.id, routeId: group.routeId, offset: 0, filter: 'all' }, pending);
            if (!pending.aborted && details.open && found.rows.length) draw(found.rows);
          } catch (error) { if (!pending.aborted) attempts.append(el('p', 'note', error.message)); }
        });
        return details;
      }));
      status.textContent = groups.length ? `已读取 ${offset} 条用量记录` : '没有匹配的用量记录。';
      next.hidden = offset >= result.total || !result.rows.length;
      next.disabled = false;
    } catch (error) { if (!pending.aborted) status.textContent = error.message; }
  }
  filter.onchange = () => void load(true);
  refresh.onclick = () => void load(true);
  next.onclick = () => void load(false);
  next.hidden = true;
  void load(true);
}
