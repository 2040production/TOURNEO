
/**
 * STOCKFLOW - APPLICATION
 * Interface d'analyse et historique des commandes.
 */

const HISTORY_KEY = 'stockflow_analyses';

const $ = id => document.getElementById(id);

let dernierResultat = null;

function lireHistorique() {
  try {
    const data = JSON.parse(localStorage.getItem(HISTORY_KEY));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function sauvegarderHistorique(data) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(data));
}

function money(value) {
  return new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'EUR'
  }).format(value);
}

function number(value) {
  return new Intl.NumberFormat('fr-FR', {
    maximumFractionDigits: 3
  }).format(value);
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  })[char]);
}

function formatDate(date) {
  return new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'short',
    timeStyle: 'short'
  }).format(new Date(date));
}

// DATE

$('currentDate').textContent =
  new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'full'
  }).format(new Date());

// NAVIGATION

function navigate(page) {
  document.querySelectorAll('.page').forEach(section => {
    section.classList.toggle(
      'active',
      section.id === page
    );
  });

  document.querySelectorAll('.nav-link').forEach(button => {
    button.classList.toggle(
      'active',
      button.dataset.page === page
    );
  });

  const titles = {
    dashboard: 'Analyse des commandes',
    history: 'Historique des analyses'
  };

  $('pageTitle').textContent = titles[page] || 'StockFlow';

  if (page === 'history') {
    afficherHistorique();
  }

  window.scrollTo({
    top: 0,
    behavior: 'smooth'
  });
}

document.querySelectorAll('[data-page]').forEach(button => {
  button.addEventListener('click', () => {
    navigate(button.dataset.page);
  });
});

// COMPTEUR DE CARACTÈRES

$('ordersInput').addEventListener('input', () => {
  const length = $('ordersInput').value.length;

  $('charCount').textContent =
    `${length} caractère${length > 1 ? 's' : ''}`;

  const status = $('inputStatus');

  if (length > 0) {
    status.textContent = 'Texte renseigné';
    status.classList.add('ready');
  } else {
    status.textContent = 'En attente';
    status.classList.remove('ready');
  }
});

// EFFACER LE TEXTE

$('clearInput').addEventListener('click', () => {
  $('ordersInput').value = '';
  $('charCount').textContent = '0 caractère';

  $('inputStatus').textContent = 'En attente';
  $('inputStatus').classList.remove('ready');

  $('errorMessage').hidden = true;
  $('results').hidden = true;

  dernierResultat = null;
});

// ANALYSER LES COMMANDES

$('analyzeBtn').addEventListener('click', analyser);

function analyser() {
  const texte = $('ordersInput').value.trim();

  const error = $('errorMessage');
  const results = $('results');

  error.hidden = true;
  results.hidden = true;

  if (!texte) {
    afficherErreur('Colle tes commandes avant de lancer l’analyse.');
    return;
  }

  if (typeof window.analyserCommandes !== 'function') {
    afficherErreur(
      'Le moteur parser.js est introuvable. Vérifie son emplacement et son chargement dans index.html.'
    );
    return;
  }

  try {
    const resultat = window.analyserCommandes(texte);

    if (!resultat || !resultat.success) {
      afficherErreur(
        resultat?.error || 'Aucune commande valide reconnue.'
      );

      if (resultat?.erreurs?.length) {
        afficherAvertissements(resultat.erreurs);
      }

      return;
    }

    dernierResultat = resultat;

    afficherResultats(resultat);

    results.hidden = false;

    if (resultat.erreurs.length) {
      afficherAvertissements(resultat.erreurs);
    } else {
      $('warningMessage').hidden = true;
    }

    results.scrollIntoView({
      behavior: 'smooth',
      block: 'start'
    });

  } catch (e) {
    console.error('Erreur analyse :', e);
    afficherErreur(
      'Une erreur est survenue pendant l’analyse. Consulte la console du navigateur.'
    );
  }
}

function afficherErreur(message) {
  const element = $('errorMessage');

  element.textContent = message;
  element.hidden = false;
}

function afficherAvertissements(erreurs) {
  const element = $('warningMessage');

  element.innerHTML =
    '<strong>Attention : certaines commandes nécessitent une vérification.</strong>' +
    '<ul>' +
    erreurs.map(e => `<li>${escapeHTML(e)}</li>`).join('') +
    '</ul>';

  element.hidden = false;
}

// AFFICHAGE DES RÉSULTATS

function afficherResultats(resultat) {
  $('resultOrders').textContent = resultat.nombreCommandes;

  $('resultProducts').textContent = resultat.nombreProduits;

  $('resultRevenue').textContent =
    money(resultat.chiffreAffaires);

  afficherProduits(resultat.produits);
  afficherCommandes(resultat.commandes);
}

function afficherProduits(produits) {
  const tbody = $('resultTable');

  if (!produits.length) {
    tbody.innerHTML =
      '<tr><td colspan="4">Aucun produit.</td></tr>';
    return;
  }

  tbody.innerHTML = produits.map(p => `
    <tr>
      <td>${escapeHTML(p.nom)}</td>
      <td>
        <strong>${number(p.quantite)} ${escapeHTML(p.unite)}</strong>
      </td>
      <td>${p.commandes}</td>
      <td>${money(p.montant)}</td>
    </tr>
  `).join('');
}

function afficherCommandes(commandes) {
  const container = $('orderDetails');

  container.innerHTML = commandes.map(c => `
    <div class="order-detail">
      <div>
        <strong>Commande ${c.numero}</strong>
        <small>
          ${c.produits.length} ligne${c.produits.length > 1 ? 's' : ''}
          de produits
        </small>
      </div>

      <strong>${money(c.total)}</strong>
    </div>
  `).join('');
}

// ENREGISTRER UNE ANALYSE

$('saveAnalysis').addEventListener('click', () => {
  if (!dernierResultat) {
    alert('Aucune analyse à enregistrer.');
    return;
  }

  const history = lireHistorique();

  const entry = {
    id: crypto.randomUUID(),
    date: new Date().toISOString(),
    nombreCommandes: dernierResultat.nombreCommandes,
    nombreProduits: dernierResultat.nombreProduits,
    chiffreAffaires: dernierResultat.chiffreAffaires,
    produits: dernierResultat.produits,
    commandes: dernierResultat.commandes
  };

  history.unshift(entry);

  sauvegarderHistorique(history);

  afficherHistorique();

  alert('Analyse enregistrée dans l’historique.');
});

// HISTORIQUE

function afficherHistorique() {
  const history = lireHistorique();
  const tbody = $('historyTable');

  if (!history.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="4">Aucune analyse enregistrée.</td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = history.map(item => `
    <tr>
      <td>${formatDate(item.date)}</td>
      <td>${item.nombreCommandes}</td>
      <td>${item.nombreProduits}</td>
      <td><strong>${money(item.chiffreAffaires)}</strong></td>
    </tr>
  `).join('');
}

// EXPORT CSV

$('exportHistory').addEventListener('click', () => {
  const history = lireHistorique();

  if (!history.length) {
    alert('Aucun historique à exporter.');
    return;
  }

  const rows = [
    [
      'Date',
      'Commandes',
      'Références',
      'Total encaissé'
    ]
  ];

  history.forEach(item => {
    rows.push([
      formatDate(item.date),
      item.nombreCommandes,
      item.nombreProduits,
      item.chiffreAffaires
    ]);
  });

  const csv = '\uFEFF' + rows.map(row =>
    row.map(value =>
      `"${String(value).replace(/"/g, '""')}"`
    ).join(';')
  ).join('\n');

  const blob = new Blob([csv], {
    type: 'text/csv;charset=utf-8;'
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = 'historique-stockflow.csv';

  document.body.appendChild(link);
  link.click();
  link.remove();

  URL.revokeObjectURL(url);
});

// INITIALISATION

afficherHistorique();
