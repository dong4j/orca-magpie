/** Orca owns the native frame, identity, secrets, and transport. Magpie owns the Routing DOM. */
import { EventTrace } from './event-trace.js';
import { mountUsage } from './usage.js';
import { mountRequestHistory } from './stats.js';
import { GATEWAY_REQUIRED, WEB_NOT_CONFIGURED } from '../protocol.ts';
import { copy, panelLanguage } from './panel-language.ts';

const byId = (id) => document.getElementById(id);
const selector = byId('orca-instance');
const configure = byId('orca-configure');
const openBrowser = byId('orca-open-browser');
const form = byId('orca-instance-form');
const gatewayInput = form.elements.url;
const webInput = form.elements.webUrl;
const formFeedback = byId('orca-instance-feedback');
const removeDialog = byId('orca-remove-confirm');
const banner = byId('orca-route-status');
const lifetime = new AbortController();
let configuration, instance, operation = false, draftId;
const feed = new EventTrace();
let source, online = false;
const unavailable = copy('This gateway endpoint does not provide these data.', '当前网关接口未提供此数据。');
const unavailableAction = copy('Authorize this action on the official Magpie page.', '此操作需要在 Magpie 官方页面中授权执行。');

/** Only worker-authored messages are safe to show when opening a Web sign-in link fails. */
class PanelRequestError extends Error {}

function note(text, error = false) {
  banner.textContent = text;
  banner.dataset.error = String(error);
}

async function request(name, input, signal = lifetime.signal) {
  const response = await window.orca.plugin.request(name, input, { signal, timeoutMs: 40_000 });
  if (!response.ok) throw new PanelRequestError(copy(response.messageEn, response.message));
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

function renderConfig() {
  selector.replaceChildren(...configuration.instances.map(({ id, name }) => new Option(name, id, false, id === configuration.selectedId)));
  if (!configuration.instances.length) selector.append(new Option(copy('No instances configured', '未配置实例'), ''));
  selector.disabled = configuration.instances.length < 2;
}

/** Read the launch URL in the click handler and keep it out of the DOM. */
async function launchWeb() {
  if (operation || !instance) return;
  if (!instance.webUrl) {
    if (form.hidden || draftId !== instance.id) edit(instance, webInput);
    else webInput.focus();
    formFeedback.textContent = WEB_NOT_CONFIGURED[panelLanguage];
    return;
  }
  if (!window.orca.shell) { note(copy('This Orca window cannot open the default browser.', '当前 Orca 窗口无法打开系统浏览器。'), true); return; }
  const id = instance.id;
  openBrowser.disabled = true;
  try {
    const url = await request('instances.webLaunch', { id });
    if (operation || selector.value !== id || lifetime.signal.aborted) return;
    const result = await window.orca.shell.openExternal(url);
    if (result.opened) note(copy('Opened Magpie Web in the default browser.', '已在默认浏览器打开 Magpie Web。'));
    else if (result.reason !== 'cancelled') note(copy('Orca could not open the browser. Try again in a visible window.', 'Orca 未能打开浏览器，请在可见窗口中重试。'), true);
  } catch (error) {
    if (!lifetime.signal.aborted) note(error instanceof PanelRequestError
      ? error.message : copy('Orca could not open Magpie Web. Try again.', 'Orca 无法打开 Magpie Web，请重试。'), true);
  } finally {
    if (!lifetime.signal.aborted) openBrowser.disabled = false;
  }
}

function edit(item, focus = form.elements.name) {
  draftId = item?.id;
  form.reset();
  form.elements.name.value = item?.name || '';
  gatewayInput.value = item?.url || '';
  webInput.value = item?.webUrl || '';
  formFeedback.textContent = '';
  byId('orca-instance-actions').hidden = !item;
  form.hidden = false;
  configure.setAttribute('aria-expanded', 'true');
  focus.focus();
}

/** Reload the frame as a unit, so upstream global handlers, SVG flights and caches cannot cross instances. */
function restart() {
  lifetime.abort();
  document.getElementById('view-routing')?.setAttribute('hidden', '');
  location.reload();
}

async function update(action, after, onError = (error) => note(error.message, true)) {
  if (operation) return;
  operation = true;
  try {
    const next = await action();
    after?.(next);
    restart();
  } catch (error) {
    renderConfig();
    onError(error);
  } finally { operation = false; }
}

function finishInstanceEdit(next) {
  // Older frames cached a Web preference outside the worker. Retire it only after a successful edit.
  const former = configuration.instances.find(({ id }) => id === draftId);
  if (former) {
    const current = next.instances.find(({ id }) => id === draftId);
    if (!current || current.url !== former.url || current.webUrl !== former.webUrl) {
      window.localStorage.removeItem(`orca-magpie:web:${former.id}:${former.url}`);
    }
  }
  if (next.warning) sessionStorage.setItem('orca-magpie:warning', next.warning[panelLanguage]);
}

function connectControls() {
  configure.onclick = () => edit(instance);
  openBrowser.onclick = () => void launchWeb();
  byId('orca-new').onclick = () => edit();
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
    void update(() => request('instances.remove', { id: draftId }), finishInstanceEdit);
  };
  selector.onchange = () => void update(() => request('instances.select', { id: selector.value }));
  form.onsubmit = (event) => {
    event.preventDefault();
    if (operation) return;
    const { name } = form.elements;
    const draft = { ...(draftId ? { id: draftId } : {}), name: name.value, url: gatewayInput.value, webUrl: webInput.value };
    formFeedback.textContent = '';
    // Cancel only discards an unsent draft. A save already sent to the worker must settle.
    for (const control of form.elements) control.disabled = true;
    void update(() => request('instances.save', draft), finishInstanceEdit, (error) => {
      formFeedback.textContent = error instanceof PanelRequestError ? error.message
        : copy('Could not save the instance. Try again.', '无法保存实例，请重试。');
    }).finally(() => {
      for (const control of form.elements) control.disabled = false;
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
      if (!online) note(source === 'trace' ? copy('Local live routing', '本机实时路由') :
        copy('Remote live events · Observed providers and models only', '远程实时事件 · 仅显示已观察到的供应商和模型'));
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
    if (method !== 'GET') return Promise.resolve(response({ error: unavailableAction }, 403));
    return routingFetch(url).catch((error) => {
      if (url.pathname === '/api/gateway/trace' && !lifetime.signal.aborted) {
        online = false;
        note(error.message || copy('Could not read live routing.', '无法读取实时路由。'), true);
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
    instance, source, note, unavailable, unavailableAction,
    storage: {
      getItem: (key) => saved.getItem(prefix + key),
      setItem: (key, value) => saved.setItem(prefix + key, value),
      removeItem: (key) => saved.removeItem(prefix + key),
    },
  };
  if (window.routingHost.storage.getItem('magpie.maskEmails') === null) window.routingHost.storage.setItem('magpie.maskEmails', '1');
  window.bootPrefs = { web: true, lang: panelLanguage, version: '0.1.4916' };
}

function script(path) {
  return new Promise((resolve, reject) => {
    const element = document.createElement('script');
    element.src = new URL(path, document.baseURI).href;
    element.onload = resolve;
    element.onerror = () => reject(new Error(copy(`Could not load routing asset ${path}`, `无法加载路由资产 ${path}`)));
    document.head.append(element);
  });
}

async function start() {
  const root = document.documentElement;
  if (panelLanguage === 'zh') {
    root.lang = 'zh-CN';
    for (const element of document.querySelectorAll('[data-orca-zh]')) element.textContent = element.dataset.orcaZh;
    for (const element of document.querySelectorAll('[data-orca-aria-zh]')) element.setAttribute('aria-label', element.dataset.orcaAriaZh);
  }
  const syncTheme = (scheme) => { root.dataset.theme = scheme; };
  syncTheme(root.classList.contains('light') ? 'light' : 'dark');
  window.orca.on('theme', ({ colorScheme }) => syncTheme(colorScheme));
  configuration = await request('instances.get');
  renderConfig();
  connectControls();
  instance = configuration.instances.find(({ id }) => id === configuration.selectedId);
  openBrowser.hidden = !instance;
  if (!instance) { note(copy('Add a Magpie gateway to view routing.', '添加 Magpie 网关后即可查看路由。')); edit(); return; }
  const warning = sessionStorage.getItem('orca-magpie:warning');
  if (warning) sessionStorage.removeItem('orca-magpie:warning');
  if (!instance.url) { note(warning || GATEWAY_REQUIRED[panelLanguage], true); return; }
  note(warning || copy('Connecting to the gateway…', '正在连接网关…'));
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
