/** Orca owns the native frame, identity, secrets, and transport. Magpie owns the Routing DOM. */
import { EventTrace } from './event-trace.js';
import { mountUsage } from './usage.js';
import { mountRequestHistory } from './stats.js';
import { WEB_KEY_ONLY } from '../protocol.ts';

const byId = (id) => document.getElementById(id);
const selector = byId('orca-instance');
const configure = byId('orca-configure');
const openBrowser = byId('orca-open-browser');
const form = byId('orca-instance-form');
const urlInput = form.elements.url;
const removeDialog = byId('orca-remove-confirm');
const banner = byId('orca-route-status');
const lifetime = new AbortController();
let configuration, instance, operation = false, draftId;
const feed = new EventTrace();
let source, online = false;
const unavailable = '当前网关接口未提供此数据。';

function note(text, error = false) {
  banner.textContent = text;
  banner.dataset.error = String(error);
}

async function request(name, input, signal = lifetime.signal) {
  const response = await window.orca.plugin.request(name, input, { signal, timeoutMs: 40_000 });
  if (!response.ok) throw new Error(response.message);
  if (signal.aborted) throw signal.reason;
  return response.value;
}

/** Reassemble one response before handing it to the page, including trace records larger than a bridge message. */
async function read(kind, input = {}, signal = lifetime.signal) {
  let reply = await request('routing.read', { kind, id: instance.id, ...input }, signal);
  const parts = [reply.chunk];
  while (reply.token) {
    reply = await request('routing.read', { kind: 'next', id: instance.id, token: reply.token }, signal);
    parts.push(reply.chunk);
  }
  return JSON.parse(parts.join(''));
}

function webPreference(id, url) { return `orca-magpie:web:${id}:${url}`; }

/** External navigation is a user gesture and uses only the explicitly supplied Web address. */
async function external(view, params = {}) {
  const base = instance && (instance.webUrl || window.localStorage.getItem(webPreference(instance.id, instance.url)));
  if (!base || !window.orca.shell) {
    note('请先在「管理实例」填写该实例的 Magpie Web 地址，再打开官方页面。');
    return false;
  }
  const url = new URL(base);
  for (const [key, value] of Object.entries({ view, ...params })) url.searchParams.set(key, value);
  try { return (await window.orca.shell.openExternal(url.href)).opened; }
  catch { note('Orca 无法打开 Magpie Web 页面。', true); return false; }
}

function renderConfig() {
  selector.replaceChildren(...configuration.instances.map(({ id, name }) => new Option(name, id, false, id === configuration.selectedId)));
  if (!configuration.instances.length) selector.append(new Option('未配置实例', ''));
  selector.disabled = configuration.instances.length < 2;
}

/** Read the launch URL in the click handler and keep it out of the DOM. */
async function launchWeb() {
  if (operation || !instance) return;
  if (!window.orca.shell) { note('当前 Orca 窗口无法打开系统浏览器。', true); return; }
  const id = instance.id;
  openBrowser.disabled = true;
  try {
    const url = await request('instances.webLaunch', { id });
    if (operation || selector.value !== id || lifetime.signal.aborted) return;
    const result = await window.orca.shell.openExternal(url);
    if (result.opened) note('已在默认浏览器打开 Magpie Web。');
    else if (result.reason !== 'cancelled') note('Orca 未能打开浏览器，请在可见窗口中重试。', true);
  } catch (error) {
    if (!lifetime.signal.aborted) note(/^该实例/.test(error.message)
      ? error.message : 'Orca 无法打开 Magpie Web，请重试。', true);
  } finally {
    if (!lifetime.signal.aborted) openBrowser.disabled = false;
  }
}

function edit(item) {
  draftId = item?.id;
  form.reset();
  form.elements.name.value = item?.name || '';
  urlInput.type = 'text';
  urlInput.value = item?.url || item?.webUrl || '';
  byId('orca-instance-actions').hidden = !item;
  form.hidden = false;
  configure.setAttribute('aria-expanded', 'true');
  form.elements.name.focus();
}

/** Reload the frame as a unit, so upstream global handlers, SVG flights and caches cannot cross instances. */
function restart() {
  lifetime.abort();
  document.getElementById('view-routing')?.setAttribute('hidden', '');
  location.reload();
}

async function update(action, after) {
  if (operation) return;
  operation = true;
  try {
    const next = await action();
    after?.(next);
    restart();
  } catch (error) {
    renderConfig();
    note(error.message, true);
  } finally { operation = false; }
}

function connectControls() {
  configure.onclick = () => edit(instance);
  openBrowser.onclick = () => void launchWeb();
  byId('orca-new').onclick = () => edit();
  // Saved addresses are safe to show. Mask a pasted credential as soon as it enters the field.
  urlInput.oninput = () => { urlInput.type = /[?@#]/.test(urlInput.value) ? 'password' : 'text'; };
  byId('orca-cancel').onclick = () => {
    form.hidden = true;
    form.reset();
    configure.setAttribute('aria-expanded', 'false');
    configure.focus();
  };
  byId('orca-remove').onclick = () => {
    // Keep confirmation in the plugin frame, where window.confirm may be blocked by the host.
    removeDialog.returnValue = '';
    removeDialog.showModal();
  };
  removeDialog.onclose = () => {
    if (removeDialog.returnValue !== 'remove' || !draftId) return;
    const former = configuration.instances.find(({ id }) => id === draftId);
    void update(() => request('instances.remove', { id: draftId }), () => {
      window.localStorage.removeItem(webPreference(former.id, former.url));
    });
  };
  selector.onchange = () => void update(() => request('instances.select', { id: selector.value }));
  form.onsubmit = (event) => {
    event.preventDefault();
    const name = form.elements.name.value;
    const url = urlInput.value;
    const former = configuration.instances.find(({ id }) => id === draftId);
    void update(() => request('instances.save', { ...(draftId ? { id: draftId } : {}), name, url }), (next) => {
      const item = next.instances.find(({ id }) => id === draftId);
      if (former?.url && former.url !== item?.url) window.localStorage.removeItem(webPreference(former.id, former.url));
      if (next.warning) sessionStorage.setItem('orca-magpie:warning', next.warning);
    });
  };
}

function response(data, status = 200) {
  // These are responses to the vendored GUI's own fetch callers. No browser request is sent.
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Serve only explicit mappings to gateway reads. Web `/api` is never proxied. */
async function routingFetch(url) {
  switch (url.pathname) {
    case '/api/gateway/trace': {
      const after = Number(url.searchParams.get('after') || 0);
      let trace;
      if (source === 'trace') trace = await read('trace', { after, wait: url.searchParams.has('wait') });
      else if (!feed.cursor) trace = feed.snapshot(await read('snapshot'));
      else if (!url.searchParams.has('wait')) trace = feed.frame([...feed.routes.values()]);
      else {
        const batch = await read('events', { cursor: feed.cursor });
        trace = batch.reset ? feed.snapshot(await read('snapshot')) : feed.apply(batch.events);
      }
      if (!online) note(source === 'trace' ? '本机实时路由' : '远程实时事件 · 仅显示已观察到的供应商和模型');
      online = true;
      return response(trace);
    }
    case '/api/usage/quotas':
      return response(await read('quotas'));
    case '/api/usage/quotas/history':
      return response(await read('quotaHistory'));
    default:
      return response({ error: unavailable }, 501);
  }
}

function mountHost() {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, options) => {
    if (typeof input !== 'string' || !input.startsWith('/api/')) return nativeFetch(input, options);
    const url = new URL(input, location.href);
    const method = options?.method || 'GET';
    if (method !== 'GET') return Promise.resolve(response({ error: '此操作需要在 Magpie 官方页面中授权执行。' }, 403));
    return routingFetch(url).catch((error) => {
      if (url.pathname === '/api/gateway/trace' && !lifetime.signal.aborted) {
        online = false;
        note(error.message || '无法读取实时路由。', true);
      }
      return response({ error: error.message }, 502);
    });
  };
  document.addEventListener('pagehide', () => lifetime.abort(), { once: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) configure.blur();
  });
  const saved = window.localStorage;
  const prefix = `orca-magpie:${instance.id}:${instance.url}:`;
  // The original scripts' localStorage calls all share this frame-local binding.
  window.routingHost = {
    instance, source, external, note, unavailable,
    storage: {
      getItem: (key) => saved.getItem(prefix + key),
      setItem: (key, value) => saved.setItem(prefix + key, value),
      removeItem: (key) => saved.removeItem(prefix + key),
    },
  };
  if (window.routingHost.storage.getItem('magpie.maskEmails') === null) window.routingHost.storage.setItem('magpie.maskEmails', '1');
  window.bootPrefs = { web: true, lang: window.orca.locale, version: '0.1.4916' };
}

function script(path) {
  return new Promise((resolve, reject) => {
    const element = document.createElement('script');
    element.src = new URL(path, document.baseURI).href;
    element.onload = resolve;
    element.onerror = () => reject(new Error(`无法加载路由资产 ${path}`));
    document.head.append(element);
  });
}

async function start() {
  const root = document.documentElement;
  const syncTheme = (scheme) => { root.dataset.theme = scheme; };
  syncTheme(root.classList.contains('light') ? 'light' : 'dark');
  window.orca.on('theme', ({ colorScheme }) => syncTheme(colorScheme));
  configuration = await request('instances.get');
  renderConfig();
  connectControls();
  instance = configuration.instances.find(({ id }) => id === configuration.selectedId);
  openBrowser.hidden = !instance;
  if (!instance) { note('添加 Magpie 网关后即可查看路由。'); edit(); return; }
  const warning = sessionStorage.getItem('orca-magpie:warning');
  if (warning) sessionStorage.removeItem('orca-magpie:warning');
  if (!instance.url) { note(warning || WEB_KEY_ONLY, true); return; }
  note(warning || '正在连接网关…');
  source = await read('mode');
  mountHost();
  // The original index's dependency order, without the original app's multi-page bootstrap.
  for (const asset of ['../host-bindings.js', 'theme.js', 'compat.js', 'layout.js', 'fonts.js', 'i18n.js', 'kernel.js',
    'plugins/routing/i18n.js', 'plugins/routing/client.js', 'plugins/usage/i18n.js', 'plugins/usage/client.js', 'purposes.js', 'app.js',
    'context.js', 'plugins/usage/page.js', '../host-start.js']) await script(asset);
  const parent = byId('rtMore');
  mountRequestHistory(parent, instance, request, window.noteAccounts, lifetime.signal);
  mountUsage(parent, (query, signal) => read('usage', query, signal), window.routingHost.storage, lifetime.signal);
}

start().catch((error) => note(error.message, true));
