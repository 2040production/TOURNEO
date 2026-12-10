const AUTH_RETURN_PATH = './?mode=recovery';

const displayName = profile => [profile?.first_name, profile?.last_name].filter(Boolean).join(' ').trim() || profile?.pseudo || 'Compte TOURNEO';

async function getActiveMemberships(client, userId) {
  const { data, error } = await client.from('shop_members')
    .select('shop_id,role,is_active')
    .eq('user_id', userId)
    .eq('is_active', true);
  if (error) throw error;
  return data || [];
}

document.addEventListener('DOMContentLoaded', () => {
  const client = window.tourneoSupabase;
  const form = document.getElementById('loginForm');
  if (!form) return;
  const error = document.getElementById('loginError');
  const submit = form.querySelector('button[type="submit"]');
  const recoveryForm = document.getElementById('recoveryForm');
  const resetButton = document.getElementById('resetPasswordBtn');
  const recoveryRequested = new URLSearchParams(location.hash.slice(1)).get('type') === 'recovery' || new URLSearchParams(location.search).get('mode') === 'recovery';
  let recoveryMode = recoveryRequested;
  document.body.classList.add('login-active');

  const showError = message => { if (!error) return; error.textContent = message; error.hidden = false; };
  const showRecoveryForm = () => {
    recoveryMode = true;
    const title = document.querySelector('.login-card h1');
    const description = document.querySelector('.login-description');
    if (title) title.textContent = 'Créer ton mot de passe';
    if (description) description.textContent = 'Choisis un nouveau mot de passe pour ton compte.';
    form.hidden = true;
    if (resetButton) resetButton.hidden = true;
    if (recoveryForm) recoveryForm.hidden = false;
  };
  const redirectForSession = async session => {
    if (!session?.user) return false;
    try {
      const [{ data: profile, error: profileError }, memberships] = await Promise.all([
        client.from('profiles').select('id,pseudo,first_name,last_name').eq('id', session.user.id).maybeSingle(),
        getActiveMemberships(client, session.user.id),
      ]);
      if (profileError || !profile || !memberships.length) {
        await client.auth.signOut();
        showError(profileError ? 'Impossible de vérifier le profil. Réessaie.' : 'Compte inactif ou non rattaché à une boutique. Contacte l’administrateur.');
        return false;
      }
      const privileged = memberships.find(m => ['owner','admin','manager'].includes(m.role));
      const driver = memberships.find(m => m.role === 'driver');
      if (privileged) {
        if (new URLSearchParams(location.search).get('outil') === 'historique') {
          const loginScreen = document.getElementById('loginScreen');
          const app = document.getElementById('tourneoApp');
          if (loginScreen) loginScreen.hidden = true;
          if (app) app.hidden = false;
          document.body.classList.remove('login-active');
          document.getElementById('logoutBtn')?.addEventListener('click', async () => { await client.auth.signOut(); location.replace('index.html'); });
          return true;
        }
        location.replace('admin.html');
      } else if (driver) {
        location.replace('driver.html');
      } else {
        await client.auth.signOut();
        showError('Aucun rôle TOURNEO actif pour ce compte. Contacte l’administrateur.');
      }
      return true;
    } catch (e) {
      console.error('Vérification du profil:', e);
      showError('Impossible de vérifier les accès à la boutique. Réessaie.');
      return false;
    }
  };

  if (!client) { showError('Connexion Supabase indisponible. Vérifie la configuration.'); if (submit) submit.disabled = true; return; }
  if (recoveryRequested) showRecoveryForm();
  client.auth.onAuthStateChange(event => { if (event === 'PASSWORD_RECOVERY') showRecoveryForm(); });
  client.auth.getSession().then(({ data, error: sessionError }) => {
    if (sessionError) showError('La session n’a pas pu être vérifiée. Recharge la page.');
    else if (recoveryMode) showRecoveryForm();
    else redirectForSession(data.session);
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (error) error.hidden = true;
    submit.disabled = true; submit.textContent = 'Connexion…';
    const loginValue = document.getElementById('loginEmail').value.trim();
    const email = loginValue.includes('@') ? loginValue : `${loginValue.toLowerCase()}@drivers.tourneo.invalid`;
    const password = document.getElementById('loginPassword').value;
    const { data, error: signInError } = await client.auth.signInWithPassword({ email, password });
    if (signInError) {
      showError('Connexion impossible. Vérifie ton pseudo ou ton e-mail et ton mot de passe.');
      submit.disabled = false; submit.innerHTML = 'Accéder à TOURNEO <span>→</span>'; return;
    }
    await redirectForSession(data.session);
    submit.disabled = false; submit.innerHTML = 'Accéder à TOURNEO <span>→</span>';
  });

  resetButton?.addEventListener('click', async () => {
    if (error) error.hidden = true;
    const loginValue = document.getElementById('loginEmail').value.trim();
    if (!loginValue) return showError('Saisis ton adresse e-mail.');
    if (!loginValue.includes('@')) return showError('Les comptes livreurs par pseudo ne peuvent pas réinitialiser seuls leur mot de passe. Demande à un administrateur de le réinitialiser.');
    const { error: resetError } = await client.auth.resetPasswordForEmail(loginValue, { redirectTo: new URL(AUTH_RETURN_PATH, location.href).href });
    if (resetError) return showError('Impossible d’envoyer le lien de récupération. Vérifie ton adresse e-mail.');
    showError('Si cette adresse est associée à un compte, un lien de récupération a été envoyé.');
  });

  recoveryForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const password = document.getElementById('newPassword').value;
    const confirmation = document.getElementById('confirmPassword').value;
    if (password.length < 10 || password.length > 72) return showError('Le mot de passe doit contenir entre 10 et 72 caractères.');
    if (password !== confirmation) return showError('Les deux mots de passe ne correspondent pas.');
    const button = recoveryForm.querySelector('button[type="submit"]');
    button.disabled = true;
    const { error: updateError } = await client.auth.updateUser({ password });
    if (updateError) { button.disabled = false; return showError('Le nouveau mot de passe n’a pas pu être enregistré.'); }
    await client.auth.signOut();
    location.replace('index.html?password=updated');
  });
});
