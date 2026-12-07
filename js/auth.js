/**
 * CONNEXION TEMPORAIRE TOURNEO
 * Mot de passe de démonstration modifiable ici :
 * const TOURNEO_DEMO_PASSWORD = '...';
 *
 * ATTENTION : cette vérification est faite dans le navigateur.
 * Elle ne protège pas réellement les données et ne remplace pas
 * une authentification côté serveur.
 */
const TOURNEO_DEMO_PASSWORD = 'nemesis777';
const TOURNEO_SESSION_KEY = 'tourneo_demo_session';

document.addEventListener('DOMContentLoaded', () => {
  const loginScreen = document.getElementById('loginScreen');
  const app = document.getElementById('tourneoApp');
  const form = document.getElementById('loginForm');
  const passwordInput = document.getElementById('loginPassword');
  const error = document.getElementById('loginError');
  const logoutButton = document.getElementById('logoutBtn');

  const afficherApplication = () => {
    loginScreen.hidden = true;
    app.hidden = false;
    document.body.classList.remove('login-active');
  };

  const afficherConnexion = () => {
    app.hidden = true;
    loginScreen.hidden = false;
    document.body.classList.add('login-active');
    passwordInput.value = '';
    error.hidden = true;
    passwordInput.focus();
  };

  if (sessionStorage.getItem(TOURNEO_SESSION_KEY) === 'ok') {
    afficherApplication();
  } else {
    afficherConnexion();
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (passwordInput.value === TOURNEO_DEMO_PASSWORD) {
      sessionStorage.setItem(TOURNEO_SESSION_KEY, 'ok');
      error.hidden = true;
      afficherApplication();
    } else {
      error.hidden = false;
      passwordInput.select();
    }
  });

  logoutButton.addEventListener('click', () => {
    sessionStorage.removeItem(TOURNEO_SESSION_KEY);
    afficherConnexion();
  });
});
