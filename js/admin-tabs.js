document.addEventListener('DOMContentLoaded', () => {
  const desktopButtons = [...document.querySelectorAll('.workspace-tabs [data-tab-target]')];
  const panels = [...document.querySelectorAll('[data-tab-panel]')];
  const mobileNav = document.getElementById('workspaceTabsMobile');
  if (!panels.length || !mobileNav) return;

  const tabNames = [
    ['orders', 'Commandes'],
    ['catalogue', 'Catalogue'],
    ['tours', 'Tournées'],
    ['stock', 'Stocks'],
    ['closures', 'Clôtures'],
    ['drivers', 'Livreurs'],
    ['history', 'Historique']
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

  desktopButtons.forEach(button => {
    button.addEventListener('click', () => activateTab(button.dataset.tabTarget));
  });

  tabNames.forEach(([key, label], index) => {
    const button = document.createElement('button');
    button.className = 'workspace-tab';
    button.type = 'button';
    button.dataset.tabTarget = key;
    button.innerHTML = `<span class="tab-copy"><strong>${label}</strong></span>`;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => activateTab(key));
    mobileNav.appendChild(button);
  });

  activateTab('orders');
});
