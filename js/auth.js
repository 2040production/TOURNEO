
const AUTH_RETURN_PATH = './?mode=recovery';

document.addEventListener('DOMContentLoaded', () => {
  const client = window.tourneoSupabase;
  const form = document.getElementById('loginForm');
  if (!form) return;

  const error = document.getElementById('loginError');
  const submit = form.querySelector('button[type="submit"]');
  const recoveryForm = document.getElementById('recoveryForm');
  const recoveryError = document.getElementById('recoveryError');
  const resetButton = document.getElementById('resetPasswordBtn');

  // Détection du retour depuis le lien de récupération Supabase.
  const recoveryRequested =
    new URLSearchParams(location.hash.slice(1)).get('type') === 'recovery' ||
    new URLSearchParams(location.search).get('mode') === 'recovery';

  let recoveryMode = recoveryRequested;

  document.body.classList.add('login-active');

  const showError = message => {
    if (!error) return;
    error.textContent = message;
    error.hidden = false;
  };

  const routeFor = profile =>
    profile.role === 'admin' ? 'admin.html' : profile.role === 'collaborator' ? 'collaborator.html' : 'driver.html';

  const redirectForSession = async session => {
    if (!session?.user) return false;

    const { data: profile, error: profileError } = await client
      .from('profiles')
      .select('id, full_name, role, active')
      .eq('id', session.user.id)
      .maybeSingle();

    if (profileError) { showError('Vérification du compte momentanément indisponible. Réessaie sans te déconnecter.'); return false; }
    if (
      profileError ||
      !profile ||
      !profile.active ||
      !['admin', 'driver', 'collaborator'].includes(profile.role)
    ) {
      await window.tourneoPush?.disable().catch(()=>{});await client.auth.signOut({scope:'local'});

      showError(
        profileError
          ? 'Impossible de vérifier le profil. Réessaie dans un instant.'
          : 'Compte inactif ou profil TOURNEO manquant. Contacte l’administrateur.'
      );

      return false;
    }

    if (
      profile.role === 'admin' &&
      new URLSearchParams(location.search).get('outil') === 'historique'
    ) {
      document.getElementById('loginScreen').hidden = true;
      document.getElementById('tourneoApp').hidden = false;
      document.body.classList.remove('login-active');

      document.getElementById('logoutBtn')?.addEventListener('click', async () => {
        await window.tourneoPush?.disable().catch(()=>{});await client.auth.signOut({scope:'local'});
        location.replace('index.html');
      });

      return true;
    }

    window.location.replace(routeFor(profile));
    return true;
  };

  if (!client) {
    showError(
      window.tourneoStorageBlocked?'Autorise le stockage de ce site dans le navigateur, puis recharge la page.':'Connexion indisponible. Recharge la page ou essaie un autre réseau.'
    );

    if (submit) submit.disabled = true;
    return;
  }

  const showRecoveryForm = () => {
    recoveryMode = true;

    const title = document.querySelector('.login-card h1');
    const description = document.querySelector('.login-description');

    if (title) title.textContent = 'Créer ton mot de passe';

    if (description) {
      description.textContent =
        'Choisis un mot de passe pour accéder à ton espace administrateur.';
    }

    form.hidden = true;

    if (resetButton) resetButton.hidden = true;
    if (recoveryForm) recoveryForm.hidden = false;
  };

  if (recoveryRequested) {
    showRecoveryForm();
  }

  client.auth.onAuthStateChange(event => {
    if (event === 'PASSWORD_RECOVERY') {
      showRecoveryForm();
    }
  });

  client.auth.getSession().then(({ data, error: sessionError }) => {
    if (sessionError) {
      showError('La session n’a pas pu être vérifiée. Recharge la page.');
    } else if (recoveryMode) {
      showRecoveryForm();
    } else {
      return redirectForSession(data.session);
    }
  }).catch(()=>showError('Impossible de reprendre la session. Réessaie de te connecter.'));

  // CONNEXION
  form.addEventListener('submit', async event => {
    event.preventDefault();

    if (error) error.hidden = true;

    submit.disabled = true;
    submit.textContent = 'Connexion…';

    const loginValue = document.getElementById('loginEmail').value.trim();
    const email = loginValue.includes('@') ? loginValue : `${loginValue.toLowerCase()}@drivers.tourneo.invalid`;
    const password = document.getElementById('loginPassword').value;

    try {
    const { data, error: signInError } =
      await client.auth.signInWithPassword({ email, password });

    if(signInError){
      if(signInError.status===429)return showError('Trop de tentatives. Patiente quelques minutes avant de réessayer.');
      if(!signInError.status||signInError.status>=500)return showError('Serveur inaccessible. Vérifie ta connexion puis réessaie.');
      return showError('Connexion impossible. Vérifie ton pseudo ou ton e-mail et ton mot de passe.');
    }
    if(!data.session)return showError('Session non créée. Réessaie.');
    await redirectForSession(data.session);
    }catch{
      showError('Connexion interrompue. Vérifie le réseau et le stockage du navigateur puis réessaie.');
    }finally{
      submit.disabled=false;
      submit.innerHTML='Accéder à TOURNEO <span>→</span>';
    }
  });

  // MOT DE PASSE OUBLIÉ
  resetButton?.addEventListener('click', async () => {
    if (error) error.hidden = true;

    const email = document.getElementById('loginEmail').value.trim();

    if (!email) {
      return showError(
        'Saisis ton adresse e-mail, puis clique sur « Mot de passe oublié ? ».'
      );
    }

    const { error: resetError } =
      await client.auth.resetPasswordForEmail(email, {
        redirectTo: new URL(AUTH_RETURN_PATH, window.location.href).href
      });

    if (resetError) {
      showError(
        'L’envoi du lien a échoué. Vérifie les réglages e-mail Supabase.'
      );
    } else {
      showError(
        'Si cette adresse possède un compte, un lien de réinitialisation vient d’être envoyé.'
      );
    }
  });

  // NOUVEAU MOT DE PASSE
  recoveryForm?.addEventListener('submit', async event => {
    event.preventDefault();

    recoveryError.hidden = true;

    const newPassword =
      document.getElementById('newPassword').value;

    const confirmPassword =
      document.getElementById('confirmPassword').value;

    const recoverySubmit =
      recoveryForm.querySelector('button[type="submit"]');

    if (newPassword.length < 8) {
      recoveryError.textContent =
        'Le mot de passe doit contenir au moins 8 caractères.';

      recoveryError.hidden = false;
      return;
    }

    if (newPassword !== confirmPassword) {
      recoveryError.textContent =
        'Les deux mots de passe ne correspondent pas.';

      recoveryError.hidden = false;
      return;
    }

    recoverySubmit.disabled = true;
    recoverySubmit.textContent = 'Enregistrement…';

    const { error: updateError } =
      await client.auth.updateUser({ password: newPassword });

    if (updateError) {
      recoveryError.textContent =
        'Impossible d’enregistrer ce mot de passe. Le lien a peut-être expiré ; demande un nouveau lien.';

      recoveryError.hidden = false;
      recoverySubmit.disabled = false;
      recoverySubmit.innerHTML =
        'Enregistrer le mot de passe <span>→</span>';

      return;
    }

    recoveryError.textContent =
      'Mot de passe enregistré. Ouverture de ton espace…';

    recoveryError.hidden = false;

    const { data } = await client.auth.getSession();

    await redirectForSession(data.session);
  });
});
