// Start the original Routing contribution alone. Its original app shell stays off-screen.
(() => {
  const { instance, external, note, unavailableAction } = window.routingHost;
  const page = $('#view-routing');
  const address = new URL(instance.url);
  // Gateway metadata is limited to the configured address. Candidate seats, models
  // and the trace producer's process identity come from the gateway itself.
  providers = { providers: [], presets: [], gateway: { url: address.origin + address.pathname } };
  state = { ...state, clients: [], agents: [] };
  view = 'routing';
  const upstreamShow = window.show;
  window.show = (name) => name === 'routing' ? upstreamShow(name) : external(name).then(() => false);
  openSettingsAt = (_event, tab) => external('settings', { tab });
  openProvider = (id) => external('providers', { edit: id });
  const openCrossPage = (event) => {
    const link = event.target.closest('.mask-badge, .rt-go[data-go]');
    if (!link) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (link.matches('.mask-badge')) void external('redact');
    else if (link.dataset.go?.startsWith('pool:')) void external('groups');
    else if (link.dataset.go?.startsWith('group:')) void external('groups', { group: link.dataset.go.slice(6) });
    else void external('groups');
  };
  page.addEventListener('click', openCrossPage, { capture: true });
  page.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      if (event.target.matches('.rt-go[data-go]')) openCrossPage(event);
    }
  }, { capture: true });
  // Keep the shell's navigation out of the sidebar. Magpie owns everything in this view.
  document.body.classList.add('orca-routing');
  page.hidden = false;
  magpie.start();
  // Kept quota reads are supported even when the upstream page's refresh action is unavailable.
  void loadQuotas(false);
  translateStatic();
  // On a narrow side rail the original candidate tree can be several screens tall.
  const jumps = $('#orca-routing-jumps');
  jumps.hidden = false;
  for (const jump of jumps.querySelectorAll('[data-routing-jump]')) jump.onclick = () => {
    const target = page.querySelector(jump.dataset.routingJump);
    if (!target) return;
    if (target instanceof HTMLDetailsElement) target.open = true;
    readerScrolls(1000);
    page.scrollTop += target.getBoundingClientRect().top - page.getBoundingClientRect().top;
    readerLeaves(page);
  };
  window.addEventListener('unhandledrejection', (event) => {
    if (event.reason?.message?.includes(unavailableAction)) note(event.reason.message);
  });
})();
