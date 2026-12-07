/** TOURNEO V2 - Ajout individuel et cumul en temps réel des commandes. */

const STORAGE_KEY = 'tourneo_v2_data';
const $ = id => document.getElementById(id);

function nouvelEtat() {
  return { commandes: [], historique: [] };
}

function chargerEtat() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (data && Array.isArray(data.commandes) && Array.isArray(data.historique)) return data;
  } catch (error) {
    console.error('Lecture du stockage impossible :', error);
  }
  return nouvelEtat();
}

let state = chargerEtat();

function sauvegarder() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function money(value) {
  return new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(value || 0);
}

function number(value) {
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 3 }).format(value || 0);
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[char]);
}

function formatDate(value) {
  return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}

function calculerBilan(commandes = state.commandes) {
  const produits = new Map();
  let chiffreAffaires = 0;
  let reductions = 0;
  let livraison = 0;

  commandes.forEach(commande => {
    const totalCommande = Number(commande.total) || 0;
    chiffreAffaires += totalCommande;
    reductions += commande.reduction || 0;
    livraison += commande.livraison || 0;

    // Répartit le total encaissé entre les lignes au prorata de leur montant.
    // Les réductions et frais de livraison sont ainsi intégrés sans perdre
    // l'égalité entre la somme des parts produits et le total de la commande.
    const montantLignes = commande.produits.reduce(
      (somme, produit) => somme + Math.max(0, Number(produit.montant) || 0),
      0
    );
    let montantDejaAttribueEnCentimes = 0;

    commande.produits.forEach((produit, index) => {
      const cle = `${produit.nom.trim().toLocaleLowerCase('fr-FR')}|${produit.unite.toLowerCase()}`;

      if (!produits.has(cle)) {
        produits.set(cle, {
          nom: produit.nom,
          unite: produit.unite,
          quantite: 0,
          montant: 0,
          chiffreAffaires: 0,
          commandes: 0
        });
      }

      const ligne = produits.get(cle);
      ligne.quantite += produit.quantite;
      ligne.montant += Number(produit.montant) || 0;
      ligne.commandes += 1;

      const montantLigne = Math.max(0, Number(produit.montant) || 0);
      const totalCentimes = Math.round(totalCommande * 100);
      let partCentimes;

      if (index === commande.produits.length - 1) {
        partCentimes = totalCentimes - montantDejaAttribueEnCentimes;
      } else if (montantLignes > 0) {
        partCentimes = Math.round((totalCentimes * montantLigne) / montantLignes);
        montantDejaAttribueEnCentimes += partCentimes;
      } else {
        partCentimes = Math.round(totalCentimes / commande.produits.length);
        montantDejaAttribueEnCentimes += partCentimes;
      }

      ligne.chiffreAffaires += partCentimes / 100;
    });
  });

  return {
    nombreCommandes: commandes.length,
    nombreProduits: produits.size,
    chiffreAffaires,
    reductions,
    livraison,
    produits: [...produits.values()].sort((a, b) => a.nom.localeCompare(b.nom, 'fr'))
  };
}
function afficherErreur(message) {
  $('errorMessage').textContent = message;
  $('errorMessage').hidden = false;
  $('successMessage').hidden = true;
}

function afficherSucces(message) {
  $('successMessage').textContent = message;
  $('successMessage').hidden = false;
  $('errorMessage').hidden = true;
}

function viderSaisie() {
  $('ordersInput').value = '';
  $('charCount').textContent = '0 caractère';
  $('inputStatus').textContent = 'En attente';
  $('inputStatus').classList.remove('ready');
}

function ajouterCommande() {
  const texte = $('ordersInput').value.trim();
  $('errorMessage').hidden = true;
  $('successMessage').hidden = true;

  if (!texte) {
    afficherErreur('Colle une commande avant de l’ajouter.');
    return;
  }

  if (typeof window.analyserCommandes !== 'function') {
    afficherErreur('Le fichier js/parser.js ne s’est pas chargé. Vérifie son chemin dans index.html.');
    return;
  }

  const resultat = window.analyserCommandes(texte);
  if (!resultat.success) {
    afficherErreur(resultat.erreurs?.join(' ') || resultat.error || 'Commande non reconnue.');
    return;
  }

  if (resultat.commandes.length !== 1 || resultat.erreurs.length) {
    afficherErreur('Ajoute une seule commande à la fois. Efface le champ puis colle une seule commande complète.');
    return;
  }

  const commande = resultat.commandes[0];
  commande.numero = state.commandes.length + 1;
  state.commandes.push(commande);
  sauvegarder();
  afficherBilan();
  viderSaisie();
  afficherSucces(`Commande ajoutée. ${state.commandes.length} commande${state.commandes.length > 1 ? 's' : ''} dans la tournée.`);
}

function supprimerCommande(id) {
  const index = state.commandes.findIndex(commande => commande.id === id);
  if (index === -1) return;
  state.commandes.splice(index, 1);
  state.commandes.forEach((commande, i) => commande.numero = i + 1);
  sauvegarder();
  afficherBilan();
}

const CHART_COLORS = [
  '#9272f5', '#39c99a', '#f0ad65', '#5b9de8',
  '#e879a8', '#8cabb8', '#c4a7ff', '#b6c66b'
];

function afficherGraphiqueRevenus(bilan) {
  const svgSegments = $('revenueDonutSegments');
  const legend = $('revenueLegend');
  const empty = $('chartEmpty');
  const donnees = [...bilan.produits]
    .filter(produit => produit.chiffreAffaires > 0)
    .sort((a, b) => b.chiffreAffaires - a.chiffreAffaires);

  $('donutTotal').textContent = money(bilan.chiffreAffaires);
  $('donutProductCount').textContent =
    `${donnees.length} produit${donnees.length > 1 ? 's' : ''}`;

  if (!donnees.length || bilan.chiffreAffaires <= 0) {
    svgSegments.innerHTML = '';
    legend.innerHTML = '';
    $('chartSelection').textContent = 'Aucune vente à détailler pour le moment.';
    empty.hidden = false;
    return;
  }

  empty.hidden = true;

  const rayon = 72;
  const circonference = 2 * Math.PI * rayon;
  const totalCentimes = Math.round(bilan.chiffreAffaires * 100);
  let decalage = 0;

  svgSegments.innerHTML = donnees.map((produit, index) => {
    const partCentimes = Math.round(produit.chiffreAffaires * 100);
    const part = totalCentimes > 0 ? partCentimes / totalCentimes : 0;
    const longueur = circonference * part;
    const espace = Math.max(0, circonference - longueur);
    const couleur = CHART_COLORS[index % CHART_COLORS.length];
    const segment = `
      <circle class="donut-segment" data-chart-index="${index}"
        cx="110" cy="110" r="${rayon}" fill="none" stroke="${couleur}"
        stroke-width="21" stroke-dasharray="${longueur} ${espace}"
        stroke-dashoffset="${-decalage}" transform="rotate(-90 110 110)"
        tabindex="0" role="button"
        aria-label="${escapeHTML(produit.nom)} : ${money(produit.chiffreAffaires)}, ${number(part * 100)} %">
        <title>${escapeHTML(produit.nom)} — ${money(produit.chiffreAffaires)} (${number(part * 100)} %)</title>
      </circle>`;
    decalage += longueur;
    return segment;
  }).join('');

  legend.innerHTML = donnees.map((produit, index) => {
    const pourcentage = totalCentimes > 0
      ? (Math.round(produit.chiffreAffaires * 100) / totalCentimes) * 100
      : 0;
    const couleur = CHART_COLORS[index % CHART_COLORS.length];

    return `
      <button class="chart-legend-item" type="button" data-chart-index="${index}" aria-pressed="false">
        <span class="legend-dot" style="--legend-color:${couleur}"></span>
        <span class="legend-product">${escapeHTML(produit.nom)}</span>
        <span class="legend-percent">${number(pourcentage)}%</span>
      </button>`;
  }).join('');

  $('chartSelection').textContent = 'Sélectionne un produit pour voir son chiffre d’affaires.';

  const selectionnerProduit = index => {
    const produit = donnees[index];
    if (!produit) return;

    const pourcentage = totalCentimes > 0
      ? (Math.round(produit.chiffreAffaires * 100) / totalCentimes) * 100
      : 0;

    $('chartSelection').textContent =
      `${produit.nom} · ${money(produit.chiffreAffaires)} · ${number(pourcentage)} % du CA`;

    legend.querySelectorAll('.chart-legend-item').forEach((button, buttonIndex) => {
      const active = buttonIndex === index;
      button.classList.toggle('selected', active);
      button.setAttribute('aria-pressed', String(active));
    });

    svgSegments.querySelectorAll('.donut-segment').forEach((segment, segmentIndex) => {
      segment.classList.toggle('selected', segmentIndex === index);
    });
  };

  legend.querySelectorAll('[data-chart-index]').forEach(button => {
    button.addEventListener('click', () => selectionnerProduit(Number(button.dataset.chartIndex)));
  });

  svgSegments.querySelectorAll('[data-chart-index]').forEach(segment => {
    segment.addEventListener('click', () => selectionnerProduit(Number(segment.dataset.chartIndex)));
    segment.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectionnerProduit(Number(segment.dataset.chartIndex));
      }
    });
  });
}

function afficherBilan() {
  const bilan = calculerBilan();
  $('resultOrders').textContent = bilan.nombreCommandes;
  $('resultProducts').textContent = bilan.nombreProduits;
  $('resultRevenue').textContent = money(bilan.chiffreAffaires);
  $('resultDiscounts').textContent = money(bilan.reductions);
  $('orderCountLabel').textContent = `${bilan.nombreCommandes} commande${bilan.nombreCommandes > 1 ? 's' : ''}`;

  $('resultTable').innerHTML = bilan.produits.length
    ? bilan.produits.map(produit => `
      <tr>
        <td>${escapeHTML(produit.nom)}</td>
        <td><strong>${number(produit.quantite)} ${escapeHTML(produit.unite)}</strong></td>
        <td>${produit.commandes}</td>
        <td>${money(produit.chiffreAffaires)}</td>
      </tr>
    `).join('')
    : '<tr><td colspan="4">Aucune commande ajoutée pour le moment.</td></tr>';

  afficherGraphiqueRevenus(bilan);

  $('orderDetails').innerHTML = state.commandes.length
    ? state.commandes.map(commande => {
      const resume = commande.produits.map(p => `${escapeHTML(p.nom)} : ${number(p.quantite)} ${escapeHTML(p.unite)}`).join(' · ');
      return `
        <article class="order-detail order-card">
          <div class="order-main">
            <strong>Commande ${commande.numero}</strong>
            <small>${resume}</small>
            <small>Ajoutée à ${new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(new Date(commande.ajouteeLe))}</small>
          </div>
          <div class="order-actions">
            <strong>${money(commande.total)}</strong>
            <button class="remove-order-btn" type="button" data-remove-order="${escapeHTML(commande.id)}" aria-label="Supprimer la commande ${commande.numero}">Supprimer</button>
          </div>
        </article>
      `;
    }).join('')
    : '<div class="empty-state">Aucune commande dans cette tournée. Colle ta première commande ci-dessus.</div>';
}

function terminerTournee() {
  if (!state.commandes.length) {
    afficherErreur('La tournée est vide : ajoute au moins une commande avant de la terminer.');
    return;
  }
  if (!confirm('Terminer cette tournée et l’archiver ? Les commandes seront conservées dans l’historique.')) return;

  const bilan = calculerBilan();
  state.historique.unshift({
    id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()),
    date: new Date().toISOString(),
    commandes: state.commandes,
    bilan
  });
  state.commandes = [];
  sauvegarder();
  afficherBilan();
  afficherHistorique();
  afficherSucces('Tournée archivée. Tu peux commencer une nouvelle tournée.');
  navigate('dashboard');
}

function afficherHistorique() {
  const tbody = $('historyTable');
  if (!state.historique.length) {
    tbody.innerHTML = '<tr><td colspan="4">Aucune tournée terminée.</td></tr>';
    return;
  }
  tbody.innerHTML = state.historique.map(tournee => `
    <tr>
      <td>${formatDate(tournee.date)}</td>
      <td>${tournee.bilan.nombreCommandes}</td>
      <td>${tournee.bilan.nombreProduits}</td>
      <td><strong>${money(tournee.bilan.chiffreAffaires)}</strong></td>
    </tr>
  `).join('');
}

function exporterHistorique() {
  if (!state.historique.length) {
    alert('Aucune tournée terminée à exporter.');
    return;
  }
  const rows = [['Date', 'Commandes', 'Références', 'Total encaissé', 'Réductions']];
  state.historique.forEach(tournee => rows.push([
    formatDate(tournee.date),
    tournee.bilan.nombreCommandes,
    tournee.bilan.nombreProduits,
    tournee.bilan.chiffreAffaires.toFixed(2),
    tournee.bilan.reductions.toFixed(2)
  ]));
  const csv = '\uFEFF' + rows.map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(';')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'historique-tourneo.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function navigate(page) {
  document.querySelectorAll('.page').forEach(section => section.classList.toggle('active', section.id === page));
  document.querySelectorAll('.nav-link').forEach(button => button.classList.toggle('active', button.dataset.page === page));
  $('pageTitle').textContent = page === 'history' ? 'Historique des tournées' : 'Tournée en cours';
  if (page === 'history') afficherHistorique();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// Événements
$('ordersInput').addEventListener('input', () => {
  const length = $('ordersInput').value.length;
  $('charCount').textContent = `${length} caractère${length > 1 ? 's' : ''}`;
  $('inputStatus').textContent = length ? 'Texte renseigné' : 'En attente';
  $('inputStatus').classList.toggle('ready', length > 0);
  $('errorMessage').hidden = true;
  $('successMessage').hidden = true;
});
$('clearInput').addEventListener('click', () => {
  viderSaisie();
  $('errorMessage').hidden = true;
  $('successMessage').hidden = true;
});
$('addOrderBtn').addEventListener('click', ajouterCommande);
$('finishTourBtn').addEventListener('click', terminerTournee);
$('exportHistory').addEventListener('click', exporterHistorique);
document.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.page)));
$('orderDetails').addEventListener('click', event => {
  const button = event.target.closest('[data-remove-order]');
  if (!button) return;
  const id = button.dataset.removeOrder;
  if (confirm('Supprimer cette commande de la tournée ?')) supprimerCommande(id);
});

$('currentDate').textContent = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'full' }).format(new Date());
afficherBilan();
afficherHistorique();
