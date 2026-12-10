/** Paginated request-history summaries from the public gateway ledger. */
import { destination, groupRoutes, terminalRecord } from '../routes.ts';
import { copy, panelLanguage } from './panel-language.ts';

/** Keep requested, sent and confirmed tiers distinct when Magpie recorded them. */
function serviceTiers({ tierAsked, tierSent, tierServed }) {
  const asked = tierAsked && copy(`Requested tier: ${tierAsked}`, `请求档位：${tierAsked}`);
  const sent = tierSent ? copy(`Sent tier: ${tierSent}`, `发送档位：${tierSent}`)
    : ['priority', 'ultrafast', 'fast'].includes(tierAsked) ? copy('Not sent in fast mode', '未以快速档发送') : '';
  const served = tierServed && copy(`Served tier: ${tierServed}`, `实际档位：${tierServed}`);
  return [asked, sent, served].filter(Boolean).join(' · ');
}

/** Preserve the trace above and keep history filters and paging independent of Usage. */
export function mountRequestHistory(parent, instance, request, noteAccounts, signal) {
  const formatDate = new Intl.DateTimeFormat(panelLanguage, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const ledger = el('details', 'orca-data-section'), rows = el('div', 'list');
  const status = el('p', 'note');
  status.setAttribute('role', 'status');
  const filter = el('button', 'sess-pick');
  filter.type = 'button';
  filter.setAttribute('aria-haspopup', 'menu');
  const options = [
    { v: 'failed', name: copy('Failed', '失败'), note: '' },
    { v: 'retried', name: copy('Succeeded on retry', '重试成功'), note: '' },
  ];
  const next = el('button', 'text', copy('Load older summaries', '加载更早的摘要'));
  const refresh = el('button', 'text', copy('Refresh summaries', '刷新摘要'));
  const title = el('summary', 'orca-ledger-title');
  const chevron = svg(CHEV_R, 14);
  chevron.setAttribute('aria-hidden', 'true');
  title.append(chevron, el('span', '', copy('Request history · Gateway usage summaries', '请求历史 · 网关用量摘要')));
  const toolbar = el('div', 'orca-ledger-toolbar');
  toolbar.append(filter, refresh);
  const body = el('div', 'orca-ledger-body');
  body.append(toolbar, el('p', 'note', copy('Magpie provides usage summaries here. Full daily history and replay are unavailable.', 'Magpie 未开放按日完整历史。下方为用量接口保留的摘要，不能用于原版回放。')), status, rows, next);
  ledger.append(title, body);
  parent.append(ledger);
  let offset = 0, records = [], reading, selectedFilter = '';

  function renderFilter() {
    const label = copy('Usage summary filter', '用量摘要筛选');
    const all = copy('All', '全部');
    sessPick(filter, all, selectedFilter, options, label, (value) => {
      if (selectedFilter === value) return;
      selectedFilter = value;
      // Rows from the previous filter cannot be paged under the new filter.
      offset = 0;
      records = [];
      rows.replaceChildren();
      next.hidden = true;
      renderFilter();
      filter.focus({ preventScroll: true });
      void load(true);
    });
    const selectedLabel = options.find(({ v }) => v === selectedFilter)?.name ?? all;
    filter.setAttribute('aria-label', `${label}${copy(': ', '：')}${selectedLabel}`);
  }

  async function load(reset) {
    reading?.abort();
    reading = new AbortController();
    const pending = AbortSignal.any([signal, reading.signal]);
    next.disabled = true;
    status.textContent = copy('Loading usage summaries…', '正在读取用量摘要…');
    try {
      const result = await request('gateway.requests', { id: instance.id, offset: reset ? 0 : offset, filter: selectedFilter || 'all' }, pending);
      if (pending.aborted) return;
      // Replace the current page only after a refresh succeeds.
      if (reset) records = [];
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
          el('b', '', observed.requestedName || observed.requested || observed.modelName || observed.model || copy('Model unrecorded', '未记录模型')),
          el('span', '', last?.outcome === 'answered' || last?.outcome === 'retried'
            ? destination(last, panelLanguage) : last ? `HTTP ${last.status || '—'}` : copy('Final outcome unrecorded', '终态未记录')));
        const attempts = el('div', 'orca-ledger-attempts');
        details.append(summary, attempts);
        const draw = (items) => attempts.replaceChildren(...items.map((row) => {
          const summary = `${destination(row, panelLanguage)} · HTTP ${row.status || '—'}${row.errorType ? ` · ${row.errorType}` : ''}`;
          const tiers = serviceTiers(row);
          return el('p', 'note', tiers ? `${summary} · ${tiers}` : summary);
        }));
        draw(group.records);
        if (group.routeId !== null) details.addEventListener('toggle', async () => {
          if (!details.open || !details.isConnected) return;
          try {
            const found = await request('gateway.requests', { id: instance.id, routeId: group.routeId, offset: 0, filter: 'all' }, signal);
            if (!signal.aborted && details.isConnected && details.open && found.rows.length) draw(found.rows);
          } catch (error) {
            if (!signal.aborted && details.isConnected && details.open) attempts.append(el('p', 'note', error.message));
          }
        });
        return details;
      }));
      status.textContent = groups.length ? copy(`Usage records loaded: ${offset}`, `已读取 ${offset} 条用量记录`) : copy('No matching usage records.', '没有匹配的用量记录。');
      next.hidden = offset >= result.total || !result.rows.length;
    } catch (error) {
      if (!pending.aborted) status.textContent = error.message;
    } finally {
      if (!pending.aborted) next.disabled = false;
    }
  }
  renderFilter();
  refresh.onclick = () => void load(true);
  next.onclick = () => void load(false);
  next.hidden = true;
  // Prime the route account hints even while the history panel is collapsed.
  void load(true);
}
