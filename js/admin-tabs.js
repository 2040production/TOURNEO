document.addEventListener('DOMContentLoaded', () => {
  const desktopButtons = [...document.querySelectorAll('[data-tab-target]')];
  const panels = [...document.querySelectorAll('[data-tab-panel]')];
  const mobileNav = document.getElementById('workspaceTabsMobile');
  if (!desktopButtons.length || !panels.length || !mobileNav) return;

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
    });
    document.querySelectorAll('[data-tab-target]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.tabTarget === name));
    });
  }

  desktopButtons.forEach(button => {
    button.addEventListener('click', () => activateTab(button.dataset.tabTarget));
  });

  tabNames.forEach(([key, label]) => {
    const button = document.createElement('button');
    button.className = 'workspace-tab';
    button.type = 'button';
    button.dataset.tabTarget = key;
    button.textContent = label;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => activateTab(key));
    mobileNav.appendChild(button);
  });

  activateTab('orders');
});
