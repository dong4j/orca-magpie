/** Magpie v0.1.4916 menu-bar Usage, adapted for the Orca scroll area.
 * Keep the upstream renderer's structure and use its chart, ranking, menu,
 * formatting and translation helpers under the bundled MIT license.
 */
import { latestUsageRead } from './usage-read.ts';
import { copy } from './panel-language.ts';

let box, runRead, storage, usage = null, usageError = '', usageAt = 0;
let usagePeriod = 'today', usageProvider = '', usageMetric = 'tokens', usageComputer = '', usageDay = '', usageSplit = 'provider';

function loadUsage(quiet = false) {
  usageAt = performance.now();
  if (!quiet || !usage) box.classList.add('pu-loading');
  return runRead(quiet, (next) => {
    box.classList.remove('pu-loading');
    // The active filter menu must not lose its anchor on a background refresh.
    if (quiet && !usageError && (box.querySelector('.sess-pick.open') || JSON.stringify(next) === JSON.stringify(usage))) return;
    usage = next;
    usageError = '';
    renderUsage();
  }, (error) => {
    box.classList.remove('pu-loading');
    usageError = error.message || copy('Could not read usage.', '无法读取用量。');
    renderUsage();
  });
}

/** Draw what the last answer holds; called again whenever a pick changes. */
let chartLifetime;
function renderUsage() {
  const v = document.querySelector('#view-routing'), keep = v?.scrollTop;
  chartLifetime?.abort();
  chartLifetime = new AbortController();
  const focusDay = box.contains(document.activeElement) ? document.activeElement.dataset.day : '';
  const focusControl = box.contains(document.activeElement) ? document.activeElement.dataset.usageControl : '';
  const restore = () => {
    if (focusControl) box.querySelector(`[data-usage-control="${focusControl}"]`)?.focus({ preventScroll: true });
    if (v && v.scrollTop !== keep) v.scrollTop = keep;
  };
  const l = usage;
  box.hidden = false;
  const bar = el('div', 'pu-bar');
  const per = el('div', 'segs');
  for (const [id, name] of PANEL_USE_PERIODS) {
    const b = el('button', 'opt' + (id === usagePeriod ? ' on' : ''), t(name));
    b.type = 'button';
    b.dataset.usageControl = `period-${id}`;
    b.setAttribute('aria-pressed', String(id === usagePeriod));
    b.onclick = () => {
      if (id === usagePeriod) return;
      usagePeriod = id;
      usageDay = '';
      storage.setItem('magpie.panelUsePeriod', id);
      renderUsage();
      void loadUsage();
    };
    per.append(b);
  }
  const pick = el('button', 'sess-pick');
  pick.type = 'button';
  pick.dataset.usageControl = 'provider';
  const opts = (l?.providers || []).map((p) => ({ v: p.id, name: t(p.name), note: '' }));
  sessPick(pick, 'All providers', usageProvider, opts, 'Provider', (id) => { usageProvider = id; pick.focus({ preventScroll: true }); renderUsage(); void loadUsage(); });
  // The computers whose usage sync shares: none, and it isn't there.
  const comp = el('button', 'sess-pick');
  comp.type = 'button';
  comp.dataset.usageControl = 'computer';
  const copts = computerOpts(l?.computers);
  sessPick(comp, 'All computers', usageComputer, copts, 'Computer', (id) => { usageComputer = id; comp.focus({ preventScroll: true }); renderUsage(); void loadUsage(); });
  for (const button of [pick, comp]) button.setAttribute('aria-haspopup', 'menu');
  // As the window's Usage has it: what is shown read again now.
  const again = el('button', 'icon pu-again');
  again.type = 'button';
  again.dataset.usageControl = 'refresh';
  again.setAttribute('aria-label', t('Refresh now'));
  again.title = t('Refresh now');
  again.append(svg('M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3', 13));
  again.onclick = () => void loadUsage();
  const filters = el('div', 'pu-filters');
  filters.append(...(copts.length ? [comp] : []), pick, again);
  bar.append(per, filters);
  const out = [bar, el('p', 'usage-note', copy('Totals depend on the selected gateway and its access permissions. Locally rejected requests are excluded.', '汇总范围取决于所选网关与当前访问权限。本地拒绝的请求不计入汇总。'))];
  if (usageError) {
    const error = el('p', 'pu-none orca-usage-status', usageError);
    error.setAttribute('role', 'status');
    out.push(error);
  }
  if (!l && !usageError) {
    out.push(el('span', 'skeleton pu-sk'), el('span', 'skeleton pu-sk'));
  } else if (l && !l.total && !l.day) {
    const none = el('div', 'pu-none');
    none.append(el('b', '', t(usageProvider || usagePeriod !== 'today' ? 'No requests here' : 'No requests today')));
    out.push(none);
  } else if (l) {
    const hitRate = cacheHitOf(l);
    const tot = el('div', 'pu-tot');
    const blk = (label, value, sub, cls, subCls, full) => {
      const b = el('div', 'blk');
      if (full) b.title = full;
      // A value in parts (an array) keeps each whole, wrapping between them.
      const v = el('span', 'v' + (cls ? ' ' + cls : '') + (Array.isArray(value) ? ' parts' : ''), Array.isArray(value) ? undefined : value);
      if (Array.isArray(value)) value.forEach((x, i) => v.append(...(i && /^\s/.test(x) ? [' '] : []), el('span', '', x.trim())));
      b.append(el('span', 'k', t(label)), v);
      if (sub) b.append(el('span', 'sub' + (subCls ? ' ' + subCls : ''), sub));
      tot.append(b);
    };
    const cached = l.cache_read + l.cache_write;
    blk('Tokens', fmtN(allTokens(l)), t('{a} in · {b} out', { a: fmtN(l.input), b: fmtN(l.output) }) + (cached ? ' · ' + t('{n} cached', { n: fmtN(cached) }) : ''), '', '', ledNum(allTokens(l)));
    blk('Requests', fmtN(l.calls), [l.errors ? t('{n} failed', { n: fmtN(l.errors) }) : t('none failed'), l.retried ? t('{n} answered on a retry', { n: fmtN(l.retried) }) : ''].filter(Boolean).join(' · '), '', l.errors ? 'bad' : '', ledNum(l.calls));
    const c = fmtCost(l, l.provider);
    const u = l.unpriced, one = u === 1;
    blk('Cost', c || '—', u ? t(one ? '{n} call unpriced' : '{n} calls unpriced', { n: u }) : t('effective prices'), c ? 'cost' : '', '', u ? t(one ? '{n} call had no known price and is not counted' : '{n} calls had no known price and are not counted', { n: u }) : '');
    blk('Cache hit rate', hitRate === null ? '—' : hitPct(hitRate), cacheLeftOut(l) || t('of the prompt'), '', '', cacheHitTip(l));
    const card = el('div', 'pu-card');
    const head = el('div', 'led-bar');
    // A switch of the card's, kept for the next time the page opens.
    const seg = (cls, opts, cur, key, set) => {
      const s = el('div', cls);
      for (const [id, name] of opts) {
        const b = el('button', 'opt' + (id === cur ? ' on' : ''), t(name));
        b.type = 'button';
        b.dataset.usageControl = `${key}-${id}`;
        b.setAttribute('aria-pressed', String(id === cur));
        b.onclick = () => {
          if (id === cur) return;
          set(id);
          storage.setItem('magpie.' + key, id);
          renderUsage();
        };
        s.append(b);
      }
      return s;
    };
    const met = seg('segs', LED_METRICS, usageMetric, 'panelUseMetric', (id) => usageMetric = id);
    const by = seg('segs pu-split', [['provider', 'Provider'], ['model', 'Model']], usageSplit, 'panelUseSplit', (id) => usageSplit = id);
    head.append(met, ...(usageProvider ? [] : [el('span', 'grow'), by]));
    const split = usageProvider ? 'model' : usageSplit;
    const chart = el('div', 'led-chart'), rank = el('div', 'led-rank');
    card.append(head, chart, rank);
    out.push(tot, card);
    box.replaceChildren(...out);
    slide(per, 'puPeriod');
    slide(met, 'puMetric');
    if (!usageProvider) slide(by, 'puSplit');
    const chooseDay = (day) => {
      usageDay = usageDay === day ? '' : day;
      void loadUsage();
    };
    drawLedColumns(chart, l, split, usageMetric, true, chooseDay, focusDay);
    // Orca resizes the iframe when the user drags its sidebar divider.
    window.addEventListener('resize', () => drawLedColumns(chart, l, split, usageMetric, true, chooseDay), { signal: chartLifetime.signal });
    rank.chart = chart;
    drawLedRank(rank, l, split, usageMetric, '', (x) => {
      if (split !== 'provider') return; // a model is not a way in: the picker has the providers
      usageProvider = x.id;
      renderUsage();
      void loadUsage();
    }, true);
    restore();
    return;
  }
  box.replaceChildren(...out);
  slide(per, 'puPeriod');
  restore();
}

/** Mount once for the selected instance. Preferences use its isolated namespace. */
export function mountUsage(parent, read, preferences, signal) {
  storage = preferences;
  const period = storage.getItem('magpie.panelUsePeriod');
  const metric = storage.getItem('magpie.panelUseMetric');
  if (PANEL_USE_PERIODS.some(([id]) => id === period)) usagePeriod = period;
  if (LED_METRICS.some(([id]) => id === metric)) usageMetric = metric;
  if (storage.getItem('magpie.panelUseSplit') === 'model') usageSplit = 'model';
  box = el('section', 'panel-usage orca-usage-section');
  box.setAttribute('aria-label', t('Usage'));
  parent.append(box);
  runRead = latestUsageRead((pending) => read({ period: usagePeriod,
    ...(usageProvider ? { provider: usageProvider } : {}),
    ...(usageComputer ? { computer: usageComputer } : {}),
    ...(usageDay ? { day: usageDay } : {}),
  }, pending), signal);
  const visible = () => !document.hidden && !!box.getClientRects().length;
  const timer = setInterval(() => { if (visible()) void loadUsage(true); }, 10e3);
  const again = () => { if (visible() && performance.now() - usageAt > 2e3) void loadUsage(true); };
  window.addEventListener('focus', again, { signal });
  document.addEventListener('visibilitychange', again, { signal });
  signal.addEventListener('abort', () => { clearInterval(timer); chartLifetime?.abort(); }, { once: true });
  renderUsage();
  void loadUsage();
}
