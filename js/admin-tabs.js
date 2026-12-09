document.addEventListener('DOMContentLoaded', () => {
<<<<<<< HEAD
  const desktopNav = document.querySelector('.workspace-tabs-left');
  const mobileNav = document.getElementById('workspaceTabsMobile');
  const panels = [...document.querySelectorAll('[data-tab-panel]')];
  if (!desktopNav || !mobileNav || !panels.length) return;
=======
  const desktopButtons = [...document.querySelectorAll('.workspace-tabs [data-tab-target]')];
  const panels = [...document.querySelectorAll('[data-tab-panel]')];
  const mobileNav = document.getElementById('workspaceTabsMobile');
  if (!panels.length || !mobileNav) return;
>>>>>>> 7ff2e462f3b04f244b476c08c63c593905267fc8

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
<<<<<<< HEAD
    });
    document.documentElement.dataset.adminTab = name;
  }

  function bindButtons(container) {
    container.querySelectorAll('[data-tab-target]').forEach(button => {
      button.addEventListener('click', () => activateTab(button.dataset.tabTarget));
=======
>>>>>>> 7ff2e462f3b04f244b476c08c63c593905267fc8
    });
    document.documentElement.dataset.adminTab = name;
  }

<<<<<<< HEAD
  // Desktop navigation is authored in HTML; mobile navigation is generated here.
  bindButtons(desktopNav);
  mobileNav.innerHTML = '';
  tabs.forEach(([key, label, number]) => {
=======
  desktopButtons.forEach(button => {
    button.addEventListener('click', () => activateTab(button.dataset.tabTarget));
  });

  tabNames.forEach(([key, label], index) => {
>>>>>>> 7ff2e462f3b04f244b476c08c63c593905267fc8
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'workspace-tab';
    button.dataset.tabTarget = key;
<<<<<<< HEAD
=======
    button.innerHTML = `<span class="tab-copy"><strong>${label}</strong></span>`;
>>>>>>> 7ff2e462f3b04f244b476c08c63c593905267fc8
    button.setAttribute('aria-pressed', 'false');
    button.innerHTML = `<span class="mobile-tab-number">${number}</span><span>${label}</span>`;
    button.addEventListener('click', () => activateTab(key));
    mobileNav.appendChild(button);
  });

  activateTab('orders');
});
