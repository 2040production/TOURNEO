(() => {
  const shell = document.querySelector('.driver-shell');
  const nav = document.querySelector('.driver-mobile-nav');
  if (!shell || !nav) return;

  const makeDisclosure = (panel, id, key, heading) => {
    if (!panel) return null;
    const sourceHeading = panel.querySelector(':scope > .panel-heading');
    const disclosure = document.createElement('details');
    disclosure.className = `driver-module driver-module-${key}`;
    disclosure.id = id;
    disclosure.dataset.driverView = key;
    const summary = document.createElement('summary');
    summary.className = 'panel-heading driver-module-summary';
    if (sourceHeading) {
      summary.innerHTML = sourceHeading.innerHTML;
      sourceHeading.remove();
    } else {
      summary.innerHTML = `<div><h2>${heading}</h2></div>`;
    }
    const parent = panel.parentNode;
    parent.insertBefore(disclosure, panel);
    disclosure.append(summary, panel);
    return disclosure;
  };

  const welcome = shell.querySelector('.admin-welcome');
  const stats = shell.querySelector('.driver-stats');
  const overview = document.createElement('section');
  overview.className = 'driver-module driver-module-overview';
  overview.id = 'driver-overview';
  overview.dataset.driverView = 'overview';
  overview.innerHTML = '<div class="driver-overview-charts"><article class="driver-overview-card driver-pay-progress-card"><div><span class="driver-overview-kicker">RÉMUNÉRATION</span><h3 id="driverPayrollProgressPeriod">Période en cours</h3></div><div class="driver-progress-legend"><span><i class="is-paid"></i>Déjà payé <strong id="driverPayrollPaidValue">—</strong></span><span><i class="is-due"></i>À percevoir <strong id="driverPayrollDueValue">—</strong></span></div><div class="driver-progress-track" id="driverPayrollProgressTrack" role="img" aria-label="Progression de la rémunération"><span class="is-paid" style="width:0%"></span><span class="is-due" style="width:100%"></span></div><p class="driver-overview-caption" id="driverPayrollProgressCaption">Chargement du suivi de rémunération…</p></article><article class="driver-overview-card driver-tour-progress-card"><div><span class="driver-overview-kicker">TOURNÉE</span><h3 id="driverTourProgressTitle">Aucune tournée en cours</h3></div><div class="driver-tour-progress-value" id="driverTourProgressValue">—</div><div class="driver-progress-track" id="driverTourProgressTrack" role="img" aria-label="Avancement de la tournée"><span class="is-tour" style="width:0%"></span></div><p class="driver-overview-caption" id="driverTourProgressCaption">L’avancement apparaîtra au démarrage d’une tournée.</p></article></div>';
  if (welcome && stats) {
    const parent = welcome.parentNode;
    parent.insertBefore(overview, welcome);
    overview.append(welcome, stats);
    const charts = overview.querySelector('.driver-overview-charts');
    overview.insertBefore(welcome, charts);
    overview.insertBefore(stats, charts);
  }

  const payroll = makeDisclosure(shell.querySelector('.driver-payroll-panel'), 'driver-payroll', 'payroll', 'Ma rémunération');
  const internal = shell.querySelector('.driver-internal-chat');
  const orderChats = shell.querySelector('.driver-order-chats');
  let messages = null;
  if (internal && orderChats) {
    messages = document.createElement('details');
    messages.className = 'driver-module driver-module-messages';
    messages.id = 'driver-messages';
    messages.dataset.driverView = 'messages';
    const summary = document.createElement('summary');
    summary.className = 'panel-heading driver-module-summary';
    summary.innerHTML = '<div><h2>Messagerie</h2><p>Choisis un espace pour retrouver les bonnes conversations.</p></div><span class="driver-module-chevron" aria-hidden="true"></span>';
    const tabs = document.createElement('div');
    tabs.className = 'orders-workflow-tabs driver-message-tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Choisir une messagerie');
    const makeMessageTab = (id, label, detail, tone) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'orders-workflow-tab driver-message-tab ' + tone;
      button.id = `${id}-tab`;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', id);
      button.textContent = label;
      button.addEventListener('click', () => {
        const activeClient = button === clientTab;
        clientTab.setAttribute('aria-selected', String(activeClient));
        clientTab.classList.toggle('is-active', activeClient);
        clientTab.tabIndex = activeClient ? 0 : -1;
        orderChats.hidden = !activeClient;
        teamTab.setAttribute('aria-selected', String(!activeClient));
        teamTab.classList.toggle('is-active', !activeClient);
        teamTab.tabIndex = activeClient ? -1 : 0;
        internal.hidden = activeClient;
      });
      return button;
    };
    const clientTab = makeMessageTab('driver-client-discussions', 'Discussions clients', 'Échanges liés aux commandes', 'is-client');
    const teamTab = makeMessageTab('driver-team-discussions', 'Discussions collaborateurs', 'Messagerie interne TOURNEO', 'is-team');
    clientTab.setAttribute('aria-selected', 'true');
    clientTab.classList.add('is-active');
    clientTab.tabIndex = 0;
    teamTab.setAttribute('aria-selected', 'false');
    teamTab.tabIndex = -1;
    tabs.append(clientTab, teamTab);
    orderChats.id = 'driver-client-discussions';
    orderChats.setAttribute('role', 'tabpanel');
    orderChats.setAttribute('aria-labelledby', clientTab.id);
    internal.id = 'driver-team-discussions';
    internal.setAttribute('role', 'tabpanel');
    internal.setAttribute('aria-labelledby', teamTab.id);
    internal.hidden = true;
    orderChats.hidden = false;
    const parent = internal.parentNode;
    parent.insertBefore(messages, internal);
    messages.append(summary, tabs, orderChats, internal);
  }
  const toursPanel = shell.querySelector('#driverTours')?.closest('.panel');
  const ordersPanel = shell.querySelector('#driverOrders')?.closest('.panel');
  const stockPanel = shell.querySelector('#driverStock')?.closest('.panel');
  const tours = makeDisclosure(toursPanel, 'driver-tours', 'tours', 'Mes tournées');
  const orders = makeDisclosure(ordersPanel, 'driver-orders', 'orders', 'Mes commandes');
  const stock = makeDisclosure(stockPanel, 'driver-stock', 'stock', 'Mon stock');
  const route = makeDisclosure(shell.querySelector('#driverRoutePanel'), 'driver-route', 'route', 'Planificateur');
  const modules = [overview, payroll, messages, tours, orders, stock, route].filter(Boolean);
  const commandTabs = [...shell.querySelectorAll('.driver-command-tab')];
  const commandBody = shell.querySelector('#driverOrders');
  let selectedCommandBucket = 'current';
  const applyCommandBucket = bucket => {
    selectedCommandBucket = bucket;
    for (const row of commandBody?.querySelectorAll('[data-command-bucket]') || []) row.hidden = row.dataset.commandBucket !== bucket;
    for (const tab of commandTabs) {
      const active = tab.dataset.commandBucket === bucket;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
  };
  commandTabs.forEach(tab => tab.addEventListener('click', () => applyCommandBucket(tab.dataset.commandBucket)));
  window.addEventListener('driver:orders-rendered', event => {
    const counts = event.detail || {};
    const currentCount = shell.querySelector('#driverCurrentOrderTabCount');
    const historyCount = shell.querySelector('#driverHistoryOrderTabCount');
    if (currentCount) currentCount.textContent = counts.current ?? 0;
    if (historyCount) historyCount.textContent = counts.history ?? 0;
    applyCommandBucket(selectedCommandBucket);
  });

  const links = [...nav.querySelectorAll('[data-driver-nav]')];
  let selected = 'overview';
  const mobile = () => matchMedia('(max-width: 700px)').matches;

  const activate = (key, scroll = false) => {
    const target = modules.find(module => module.dataset.driverView === key);
    if (!target) return;
    selected = key;
    const isMobile = mobile();
    for (const module of modules) {
      module.hidden = isMobile ? module !== target : (module === route && key !== 'route');
      if (module.tagName === 'DETAILS') module.open = isMobile ? module === target : true;
    }
    for (const link of links) {
      const active = link.dataset.driverNav === key;
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (scroll) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  nav.addEventListener('click', event => {
    const link = event.target.closest('[data-driver-nav]');
    if (!link) return;
    event.preventDefault();
    history.replaceState(null, '', link.getAttribute('href'));
    activate(link.dataset.driverNav, true);
  });
  shell.querySelector('[data-driver-route-tab]')?.addEventListener('click', event => {
    event.preventDefault(); history.replaceState(null, '', '#driver-route'); activate('route', true);
  });
  window.addEventListener('resize', () => activate(selected));
  applyCommandBucket('current');
  activate(location.hash.slice(1).replace('driver-', '') || 'overview');
})();
