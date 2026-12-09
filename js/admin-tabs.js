document.addEventListener('DOMContentLoaded', () => {
  const desktopNav = document.querySelector('.workspace-tabs-left');
  const mobileNav = document.getElementById('workspaceTabsMobile');
  const panels = [...document.querySelectorAll('[data-tab-panel]')];
  if (!desktopNav || !mobileNav || !panels.length) return;

  const tabs = [
    ['orders', 'Commandes', '01'],
    ['catalogue', 'Catalogue', '02'],
    ['tours', 'Tournées', '03'],
    ['stock', 'Stocks', '04'],
    ['closures', 'Clôtures', '05'],
    ['drivers', 'Livreurs', '06'],
    ['history', 'Historique', '07']
  ];

  function activateTab(name) {
    panels.forEach(panel => {
      const active = panel.dataset.tabPanel === name;
      panel.classList.toggle('is-active', active);
      panel.hidden = !active;
      panel.setAttribute('aria-hidden', String(!active));
    });
    document.querySelectorAll('[data-tab-target]').forEach(button => {
      const active = button.dataset.tabTarget === name;
      button.setAttribute('aria-pressed', String(active));
    });
    document.documentElement.dataset.adminTab = name;
  }

  function bindButtons(container) {
    container.querySelectorAll('[data-tab-target]').forEach(button => {
      button.addEventListener('click', () => activateTab(button.dataset.tabTarget));
    });
  }

  // Desktop navigation is authored in HTML; mobile navigation is generated here.
  bindButtons(desktopNav);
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

  activateTab('orders');
});
