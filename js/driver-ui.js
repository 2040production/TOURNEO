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
    summary.innerHTML = '<div><h2>Discussions</h2><p>Messagerie interne et échanges liés aux commandes.</p></div><span class="driver-module-chevron" aria-hidden="true"></span>';
    const parent = internal.parentNode;
    parent.insertBefore(messages, internal);
    messages.append(summary, internal, orderChats);
  }
  const toursPanel = shell.querySelector('#driverTours')?.closest('.panel');
  const ordersPanel = shell.querySelector('#driverOrders')?.closest('.panel');
  const stockPanel = shell.querySelector('#driverStock')?.closest('.panel');
  const tours = makeDisclosure(toursPanel, 'driver-tours', 'tours', 'Mes tournées');
  const orders = makeDisclosure(ordersPanel, 'driver-orders', 'orders', 'Mes commandes');
  const stock = makeDisclosure(stockPanel, 'driver-stock', 'stock', 'Mon stock');
  const modules = [payroll, messages, tours, orders, stock].filter(Boolean);
  const links = [...nav.querySelectorAll('[data-driver-nav]')];
  let selected = 'orders';
  const mobile = () => matchMedia('(max-width: 700px)').matches;

  const activate = (key, scroll = false) => {
    const target = modules.find(module => module.dataset.driverView === key);
    if (!target) return;
    selected = key;
    const isMobile = mobile();
    for (const module of modules) {
      module.hidden = isMobile && module !== target;
      module.open = isMobile ? module === target : true;
    }
    const welcome = shell.querySelector('.admin-welcome');
    const stats = shell.querySelector('.driver-stats');
    if (welcome) welcome.hidden = isMobile && key !== 'orders';
    if (stats) stats.hidden = isMobile && key !== 'orders';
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
  window.addEventListener('resize', () => activate(selected));
  activate(location.hash.slice(1).replace('driver-', '') || 'orders');
})();
