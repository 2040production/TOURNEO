document.addEventListener('DOMContentLoaded', () => {
  const desktopNav = document.querySelector('.workspace-tabs-left');
  const mobileNav = document.getElementById('workspaceTabsMobile');
  const panels = Array.from(document.querySelectorAll('[data-tab-panel]'));

  if (!desktopNav || !mobileNav || !panels.length) {
    console.error('[TOURNEO] Navigation admin introuvable ou incomplète.', {
      desktopNav: Boolean(desktopNav),
      mobileNav: Boolean(mobileNav),
      panels: panels.length
    });
    return;
  }

  const tabs = [
    ['orders', 'Commandes', '01'],
    ['chats', 'Discussions', '08'],
    ['cali29-orders', 'CALI29', '09'],
    ['catalogue', 'Catalogue', '02'],
    ['tours', 'Tournées', '03'],
    ['stock', 'Stocks', '04'],
    ['closures', 'Clôtures', '05'],
    ['drivers', 'Livreurs', '06'],
    ['history', 'Historique', '07']
  ];

  function activateTab(name) {
    const target = panels.find(panel => panel.dataset.tabPanel === name);
    if (!target) {
      console.error('[TOURNEO] Onglet introuvable :', name);
      return;
    }

    panels.forEach(panel => {
      const active = panel === target;
      panel.hidden = !active;
      panel.classList.toggle('is-active', active);
      panel.setAttribute('aria-hidden', active ? 'false' : 'true');
    });

    document.querySelectorAll('[data-tab-target]').forEach(button => {
      const active = button.dataset.tabTarget === name;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    document.documentElement.dataset.adminTab = name;

    // Resize visible charts only after their panel is displayed.
    requestAnimationFrame(() => {
      if (name === 'orders' && window.salesChart && typeof window.salesChart.resize === 'function') {
        window.salesChart.resize();
      }
      if (name === 'stock' && window.stockDistributionChart &&
          typeof window.stockDistributionChart.resize === 'function') {
        window.stockDistributionChart.resize();
      }
    });
  }

  desktopNav.querySelectorAll('[data-tab-target]').forEach(button => {
    button.addEventListener('click', () => activateTab(button.dataset.tabTarget));
  });

  mobileNav.innerHTML = '';
  tabs.forEach(([key, label, number]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'workspace-tab';
    button.dataset.tabTarget = key;
    button.setAttribute('aria-pressed', 'false');
    button.innerHTML = `<span class="mobile-tab-number">${number}</span><span>${label}</span>`;
    button.addEventListener('click', () => activateTab(key));
    mobileNav.appendChild(button);
  });

  // Default tab: orders, so the sales chart is visible at first load.
  activateTab('orders');
});
