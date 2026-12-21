document.addEventListener('DOMContentLoaded', () => {
  const desktopNav = document.querySelector('.workspace-tabs-left');
  const mobileNav = document.getElementById('workspaceTabsMobile');
  const panels = Array.from(document.querySelectorAll('[data-tab-panel]'));
  const orderViews = Array.from(document.querySelectorAll('[data-order-view]'));
  const orderViewButtons = Array.from(document.querySelectorAll('[data-order-view-target]'));
  const chatViews = Array.from(document.querySelectorAll('[data-chat-view]'));
  const chatViewButtons = Array.from(document.querySelectorAll('[data-chat-view-target]'));
  const subviewTabs = Array.from(document.querySelectorAll('[data-subview-tabs]'));

  function releasePanelFocus(panel, fallback) {
    if (!panel.contains(document.activeElement)) return;
    if (fallback && !panel.contains(fallback) && fallback.getClientRects().length) {
      fallback.focus({ preventScroll: true });
    }
    if (panel.contains(document.activeElement)) document.activeElement?.blur();
  }
  function activateSubview(group, view) {
    const key = `${group}:${view}`;
    const target = document.querySelector(`[data-subview="${key}"]`);
    if (!target) return;
    document.querySelectorAll(`[data-subview^="${group}:"]`).forEach(panel => {
      const active = panel === target;
      if (!active) releasePanelFocus(panel, document.querySelector(`[data-subview-target="${key}"]`));
      panel.hidden = !active;
      panel.setAttribute('aria-hidden', active ? 'false' : 'true');
    });
    const tablist = document.querySelector(`[data-subview-tabs="${group}"]`);
    tablist?.querySelectorAll('[data-subview-target]').forEach(button => {
      const active = button.dataset.subviewTarget === ((group==='collaborators'||group==='drivers')&&view==='detail'?group+':list':key);
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    });
    if (group === 'dashboard' && view === 'chart') {
      requestAnimationFrame(() => window.Chart?.getChart('salesChart')?.resize());
    }
    if (group === 'stock' && window.stockDistributionChart && typeof window.stockDistributionChart.resize === 'function') {
      requestAnimationFrame(() => window.stockDistributionChart.resize());
    }
  }

  subviewTabs.forEach(tablist => {
    tablist.addEventListener('click', event => {
      const button = event.target.closest('[data-subview-target]');
      if (!button || !tablist.contains(button)) return;
      const [group, view] = button.dataset.subviewTarget.split(':');
      activateSubview(group, view);
    });
  });
  document.addEventListener('admin:select-subview', event => {
    const { group, view } = event.detail || {};
    if (group && view) activateSubview(group, view);
  });
  activateSubview('dashboard', 'summary');
  activateSubview('catalogue', 'restock');
  activateSubview('tours', 'tracking');
  activateSubview('stock', 'overview');
  activateSubview('drivers', 'list');
  activateSubview('collaborators', 'list');

  if (!desktopNav || !mobileNav || !panels.length) {
    console.error('[TOURNEO] Navigation admin introuvable ou incomplète.', {
      desktopNav: Boolean(desktopNav),
      mobileNav: Boolean(mobileNav),
      panels: panels.length
    });
    return;
  }

  const primaryTabIds = ['overview', 'orders', 'tours', 'stock'];
  const icons = {
    overview: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    orders: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M8 12h8M8 16h6M8 8h.01"/>',
    tours: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-5a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
    stock: '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/>',
    catalogue: '<path d="M12 7v14"/><path d="M3 18V5a1 1 0 0 1 1-1h5a3 3 0 0 1 3 3 3 3 0 0 1 3-3h5a1 1 0 0 1 1 1v13"/><path d="M3 18a1 1 0 0 0 1 1h5a3 3 0 0 1 3 3 3 3 0 0 1 3-3h5a1 1 0 0 0 1-1"/>',
    chats: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    'cali29-orders': '<path d="M6 7h12l1 14H5L6 7Z"/><path d="M9 7a3 3 0 0 1 6 0"/>',
    closures: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3.5h6M8 12l2.5 2.5L16 9"/>',
    drivers: '<path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="10" cy="7" r="4"/><path d="M20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    collaborators: '<path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="10" cy="7" r="4"/><path d="M20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    route: '<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3Z M9 3v15 M15 6v15"/>',
    history: '<path d="M3 12a9 9 0 1 0 2.64-6.36L3 8"/><path d="M3 3v5h5M12 7v5l4 2"/>',
    more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'
  };
  const desktopTabButtons = Array.from(desktopNav.querySelectorAll('[data-tab-target]'));
  const secondaryTabButtons = desktopTabButtons.filter(button => !primaryTabIds.includes(button.dataset.tabTarget));

  function iconMarkup(tabId) {
    return `<svg class="workspace-tab-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[tabId] || icons.more}</svg>`;
  }

  function createMobileTab(sourceButton, { inMoreMenu = false } = {}) {
    const tabId = sourceButton.dataset.tabTarget;
    const label = sourceButton.querySelector('.tab-copy strong')?.textContent?.trim() || tabId;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'workspace-tab';
    button.dataset.tabTarget = tabId;
    button.setAttribute('aria-label', label);
    if (inMoreMenu) button.setAttribute('aria-current', 'false');
    else button.setAttribute('aria-pressed', 'false');
    button.innerHTML = `${iconMarkup(tabId)}<span class="workspace-tab-label"></span>`;
    button.querySelector('.workspace-tab-label').textContent = label.replace(/^Commandes /, '');

    const badge = sourceButton.querySelector('.tab-badge, .notification-badge, [data-notification-badge]');
    if (badge) {
      const copy=badge.cloneNode(true);
      copy.removeAttribute('id');
      button.append(copy);
      const sync=()=>{copy.hidden=badge.hidden;copy.textContent=badge.textContent;copy.setAttribute('aria-label',badge.getAttribute('aria-label')||'');};
      new MutationObserver(sync).observe(badge,{attributes:true,childList:true,characterData:true,subtree:true});
      sync();
    }
    button.addEventListener('click', () => {
      activateTab(tabId);
      if (inMoreMenu) moreToggle.focus({ preventScroll: true });
    });
    return button;
  }

  mobileNav.replaceChildren();
  const moreToggle = document.createElement('button');
  moreToggle.type = 'button';
  moreToggle.className = 'workspace-tab workspace-more-toggle';
  moreToggle.setAttribute('aria-label', 'Plus, ouvrir les autres sections');
  moreToggle.setAttribute('aria-haspopup', 'true');
  moreToggle.setAttribute('aria-expanded', 'false');
  moreToggle.setAttribute('aria-controls', 'workspaceMoreMenu');
  moreToggle.innerHTML = `${iconMarkup('more')}<span class="workspace-tab-label">Plus</span>`;

  const moreMenu = document.createElement('div');
  moreMenu.id = 'workspaceMoreMenu';
  moreMenu.className = 'workspace-more-menu';
  moreMenu.setAttribute('role', 'group');
  moreMenu.setAttribute('aria-label', 'Autres fonctionnalités');
  moreMenu.hidden = true;

  function setMoreOpen(open, restoreFocus = false) {
    moreMenu.hidden = !open;
    moreToggle.setAttribute('aria-expanded', String(open));
    moreToggle.classList.toggle('is-open', open);
    if (restoreFocus) moreToggle.focus({ preventScroll: true });
  }

  function activateTab(name) {
    const target = panels.find(panel => panel.dataset.tabPanel === name);
    if (!target) {
      console.error('[TOURNEO] Onglet introuvable :', name);
      return;
    }

    panels.forEach(panel => {
      const active = panel === target;

      if (!active) releasePanelFocus(panel, desktopTabButtons.find(button => button.dataset.tabTarget === name) || moreToggle);
      panel.hidden = !active;
      panel.classList.toggle('is-active', active);
      panel.setAttribute('aria-hidden', active ? 'false' : 'true');
    });

    document.querySelectorAll('[data-tab-target]').forEach(button => {
      const active = button.dataset.tabTarget === name;
      if (button.hasAttribute('aria-pressed')) {
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      } else {
        button.setAttribute('aria-current', active ? 'page' : 'false');
      }
    });

    const secondaryActive = !primaryTabIds.includes(name);
    moreToggle.dataset.current = String(secondaryActive);
    moreToggle.setAttribute('aria-label', secondaryActive ? 'Plus, une section secondaire est sélectionnée' : 'Plus, ouvrir les autres sections');
    setMoreOpen(false);

    document.documentElement.dataset.adminTab = name;

    // Resize visible charts only after their panel is displayed.
    requestAnimationFrame(() => {
      if (name === 'overview' && window.salesChart && typeof window.salesChart.resize === 'function') {
        window.salesChart.resize();
      }
      if (name === 'stock' && window.stockDistributionChart &&
          typeof window.stockDistributionChart.resize === 'function') {
        window.stockDistributionChart.resize();
      }
    });
  }

  function activateOrderView(name) {
    const target = orderViews.find(view => view.dataset.orderView === name);
    if (!target) return;
    orderViews.forEach(view => {
      const active = view === target;
      if (!active) releasePanelFocus(view, null);
      view.hidden = !active;
      view.setAttribute('aria-hidden', active ? 'false' : 'true');
    });
    orderViewButtons.forEach(button => {
      const active = button.dataset.orderViewTarget === name;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    });
  }

  orderViewButtons.forEach(button => {
    button.addEventListener('click', () => activateOrderView(button.dataset.orderViewTarget));
  });
  orderViewButtons.forEach((button,index) => {
    button.addEventListener('keydown', event => {
      const last = orderViewButtons.length - 1;
      const next = {ArrowRight:index===last?0:index+1,ArrowLeft:index===0?last:index-1,Home:0,End:last}[event.key];
      if (!Number.isInteger(next)) return;
      event.preventDefault();
      orderViewButtons[next].focus();
      orderViewButtons[next].click();
    });
  });
  activateOrderView('all');
  function activateChatView(name) {
    const target = chatViews.find(view => view.dataset.chatView === name);
    if (!target) return;
    chatViews.forEach(view => {
      const active = view === target;
      if (!active) releasePanelFocus(view, null);
      view.hidden = !active;
      view.setAttribute('aria-hidden', active ? 'false' : 'true');
    });
    chatViewButtons.forEach(button => {
      const active = button.dataset.chatViewTarget === name;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    });
  }

  chatViewButtons.forEach(button => {
    button.addEventListener('click', () => activateChatView(button.dataset.chatViewTarget));
  });
  activateChatView('customer');

  desktopTabButtons.forEach(button => {
    button.addEventListener('click', () => activateTab(button.dataset.tabTarget));
  });

  primaryTabIds.forEach(tabId => {
    const sourceButton = desktopTabButtons.find(button => button.dataset.tabTarget === tabId);
    if (sourceButton) mobileNav.appendChild(createMobileTab(sourceButton));
  });
  const moreBadge=document.createElement('span');
  moreBadge.className='tab-badge';moreBadge.hidden=true;moreToggle.append(moreBadge);
  function updateMoreBadge(){
    const badges=[...moreMenu.querySelectorAll('.tab-badge')].filter(b=>!b.hidden);
    const n=badges.reduce((sum,b)=>sum+(parseInt(b.textContent,10)||0),0);
    moreBadge.hidden=!n;moreBadge.textContent=n>99?'99+':String(n);
  }
  new MutationObserver(updateMoreBadge).observe(moreMenu,{subtree:true,attributes:true,childList:true,characterData:true});
  // Sur mobile, toutes les rubriques restent accessibles par défilement.
  secondaryTabButtons.forEach(button => {
    if (button.dataset.tabTarget !== 'history') mobileNav.appendChild(createMobileTab(button));
  });
  const shortcut = document.createElement('button');
  shortcut.type = 'button';
  shortcut.className = 'workspace-tab';
  shortcut.setAttribute('aria-label', 'Optimisateur de tournée');
  shortcut.innerHTML = `${iconMarkup('route')}<span class="workspace-tab-label">Optimisateur</span>`;
  shortcut.addEventListener('click', () => {
    activateTab('tours');
    document.querySelector('[data-subview-target="tours:route"]')?.click();
  });
  mobileNav.appendChild(shortcut);
  mobileNav.insertAdjacentElement('afterend', moreMenu);

  moreToggle.addEventListener('click', () => {
    const opening = moreMenu.hidden;
    setMoreOpen(opening);
    if (opening) moreMenu.querySelector('button')?.focus({ preventScroll: true });
  });
  document.addEventListener('pointerdown', event => {
    if (!mobileNav.contains(event.target) && !moreMenu.contains(event.target)) setMoreOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !moreMenu.hidden) setMoreOpen(false, true);
  });

  // La vue générale rassemble les indicateurs et le graphique des ventes.
  activateTab('overview');
});
