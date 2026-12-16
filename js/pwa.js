// TOURNEO PWA : enregistrement hors ligne et installation depuis le site.
(() => {
  'use strict';

  let deferredInstallPrompt = null;
  const installButtons = () => [
    document.getElementById('installAppBtnTop'),
    document.getElementById('installAppBtnMobile')
  ].filter(Boolean);

  const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  const isStandalone = () =>
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;

  function showInstallHelp() {
    const modal = document.getElementById('installHelpModal');
    if (!modal) return;

    const title = document.getElementById('installHelpTitle');
    const intro = modal.querySelector('.install-help-intro');
    const steps = modal.querySelector('.install-steps');

    if (!isIOS()) {
      title.textContent = 'Installer TOURNEO sur cet appareil';
      intro.textContent = 'Ce navigateur ne propose pas le bouton d’installation automatique. Ouvre le menu du navigateur et cherche « Installer l’application » ou « Ajouter à l’écran d’accueil ». ';
      steps.innerHTML = `
        <li><span>1</span><div><strong>Ouvre le menu du navigateur</strong><small>Généralement avec les trois points ou le bouton de partage.</small></div></li>
        <li><span>2</span><div><strong>Choisis « Installer l’application »</strong><small>Selon le navigateur, l’option peut s’appeler « Ajouter à l’écran d’accueil ».</small></div></li>
        <li><span>3</span><div><strong>Confirme l’installation</strong><small>L’icône TOURNEO sera ajoutée à ton appareil.</small></div></li>
      `;
    } else {
      title.textContent = 'Installer TOURNEO sur ton iPhone';
      intro.textContent = 'Sur iPhone, l’installation se fait directement depuis Safari. Aucun App Store n’est nécessaire.';
      steps.innerHTML = `
        <li><span>1</span><div><strong>Ouvre TOURNEO dans Safari</strong><small>Utilise Safari, pas un navigateur intégré à une autre application.</small></div></li>
        <li><span>2</span><div><strong>Appuie sur le bouton Partager</strong><small>Le carré avec la flèche vers le haut, en bas de l’écran.</small></div></li>
        <li><span>3</span><div><strong>Choisis « Sur l’écran d’accueil »</strong><small>Dans les options de partage, fais défiler si nécessaire.</small></div></li>
        <li><span>4</span><div><strong>Appuie sur « Ajouter »</strong><small>L’icône TOURNEO apparaîtra sur ton écran d’accueil.</small></div></li>
      `;
    }

    modal.hidden = false;
    document.getElementById('closeInstallHelp')?.focus();
  }

  function hideInstallHelp() {
    const modal = document.getElementById('installHelpModal');
    if (modal) modal.hidden = true;
  }

  function updateInstallButtons() {
    const installed = isStandalone();
    installButtons().forEach(button => {
      button.hidden = installed;
    });
  }

  async function installApp() {
    if (isStandalone()) return;

    // iOS ne déclenche pas beforeinstallprompt : afficher les étapes Safari.
    if (isIOS()) {
      showInstallHelp();
      return;
    }

    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      updateInstallButtons();
      return;
    }

    // Repli pour les navigateurs qui ne proposent pas l'installation automatique.
    showInstallHelp();
  }

  window.addEventListener('beforeinstallprompt', event => {
    // Le navigateur conserve son invitation native d’installation.
    deferredInstallPrompt = event;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    updateInstallButtons();
  });

  document.addEventListener('DOMContentLoaded', () => {
    installButtons().forEach(button => button.addEventListener('click', installApp));
    document.getElementById('closeInstallHelp')?.addEventListener('click', hideInstallHelp);
    document.getElementById('installHelpDone')?.addEventListener('click', hideInstallHelp);
    document.getElementById('installHelpModal')?.addEventListener('click', event => {
      if (event.target.id === 'installHelpModal') hideInstallHelp();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') hideInstallHelp();
    });
    updateInstallButtons();
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./service-worker.js?v=5', { updateViaCache: 'none' })
        .then(registration => {
          console.info('TOURNEO PWA prête.', registration.scope);
        })
        .catch(error => {
          console.error('Enregistrement PWA impossible :', error);
        });
    });
  }
})();
