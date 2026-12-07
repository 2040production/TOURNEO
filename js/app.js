/** TOURNEO V3 - Ajout individuel et cumul en temps réel des commandes. */

const STORAGE_KEY = 'tourneo_v2_data';
const $ = id => document.getElementById(id);

function nouvelEtat() {
  return { commandes: [], historique: [], tourneeId: null };
}

function chargerEtat() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (data && Array.isArray(data.commandes) && Array.isArray(data.historique)) return { ...nouvelEtat(), ...data, tourneeId: data.tourneeId || null };
  } catch (error) {
    console.error('Lecture du stockage impossible :', error);
  }
  return nouvelEtat();
}

let state = chargerEtat();
let commandeEnAttente = null;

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


function ouvrirConfirmationAjoutCommande(commande) {
  const modal = $('orderSuccessModal');
  if (!modal) {
    console.error('Popup de confirmation introuvable : #orderSuccessModal');
    afficherSucces(`Commande ajoutée. ${state.commandes.length} commande${state.commandes.length > 1 ? 's' : ''} dans la tournée.`);
    return;
  }

  // Le popup est déplacé directement sous <body> pour éviter qu'un parent
  // (main/app) ne perturbe son positionnement fixed ou son affichage.
  if (modal.parentElement !== document.body) {
    document.body.appendChild(modal);
  }

  const message = $('orderSuccessMessage');
  const details = $('orderSuccessDetails');
  if (message) {
    message.textContent =
      `La commande ${commande.numero} a bien été enregistrée dans ta tournée.`;
  }
  if (details) {
    details.innerHTML = `
      <span>${state.commandes.length} commande${state.commandes.length > 1 ? 's' : ''} dans la tournée</span>
      <span>${money(commande.total)} encaissés</span>
    `;
  }

  modal.hidden = false;
  modal.style.display = 'grid';
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');

  const closeButton = $('closeOrderSuccessBtn');
  if (closeButton) closeButton.focus();
}

function fermerConfirmationAjoutCommande() {
  const modal = $('orderSuccessModal');
  if (!modal || modal.hidden) return;

  modal.hidden = true;
  modal.style.display = 'none';
  modal.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');

  const addButton = $('addOrderBtn');
  if (addButton) addButton.focus();
}

function masquerPrevisualisation() {
  const preview = $('analysisPreview');
  if (preview) preview.hidden = true;
  commandeEnAttente = null;
}

function viderSaisie() {
  $('ordersInput').value = '';
  $('charCount').textContent = '0 caractère';
  $('inputStatus').textContent = 'En attente';
  $('inputStatus').classList.remove('ready');
  masquerPrevisualisation();
}

function afficherPrevisualisation(resultat) {
  commandeEnAttente = resultat.commandes[0];
  const commande = commandeEnAttente;
  const preview = $('analysisPreview');
  const warnings = resultat.avertissements || [];

  $('previewState').textContent = warnings.length || !resultat.coherence ? 'À vérifier' : 'Reconnu';
  $('previewState').classList.toggle('is-warning', warnings.length > 0 || !resultat.coherence);

  $('previewContent').innerHTML = `
    <div class="preview-row preview-row-head"><span>Produit</span><span>Quantité</span><span>Montant</span></div>
    ${commande.produits.map(produit => `
      <div class="preview-row">
        <strong>${escapeHTML(produit.nom)}</strong>
        <span>${number(produit.quantite)} ${escapeHTML(produit.unite)}${produit.nombre > 1 ? ` (${produit.nombre} unités)` : ''}</span>
        <strong>${money(produit.montant)}</strong>
      </div>
    `).join('')}
    ${commande.adresse ? `<div class="preview-meta"><span>Adresse détectée</span><strong>${escapeHTML(commande.adresse)}</strong></div>` : ''}
    ${commande.reduction ? `<div class="preview-meta"><span>Réduction</span><strong>-${money(commande.reduction)}</strong></div>` : ''}
    ${commande.livraison ? `<div class="preview-meta"><span>Livraison</span><strong>${money(commande.livraison)}</strong></div>` : ''}
    <div class="preview-total"><span>Total retenu</span><strong>${money(commande.total)}</strong></div>
  `;

  $('previewWarnings').innerHTML = warnings.length
    ? `<strong>Points à vérifier</strong><ul>${warnings.map(warning => `<li>${escapeHTML(warning)}</li>`).join('')}</ul>`
    : '<span>Aucune anomalie détectée dans les informations reconnues.</span>';
  $('previewWarnings').hidden = false;
  $('confirmAddBtn').textContent = warnings.length || !resultat.coherence
    ? 'Confirmer malgré les avertissements'
    : 'Confirmer et ajouter';
  preview.hidden = false;
  preview.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function ajouterCommande() {
  const texte = $('ordersInput').value.trim();
  $('errorMessage').hidden = true;
  $('successMessage').hidden = true;
  masquerPrevisualisation();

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

  afficherPrevisualisation(resultat);
}

function confirmerAjoutCommande() {
  if (!commandeEnAttente) return;

  const commande = commandeEnAttente;
  if (!state.tourneeId) {
    state.tourneeId = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : `tour-${Date.now()}`;
  }
  commande.numero = state.commandes.length + 1;
  state.commandes.push(commande);
  sauvegarder();
  viderSaisie();

  // Affiche la confirmation dès que la commande est enregistrée.
  ouvrirConfirmationAjoutCommande(commande);

  // Le rafraîchissement du tableau de bord ne doit jamais bloquer le popup.
  try {
    afficherBilan();
  } catch (error) {
    console.error('Commande enregistrée, mais actualisation du bilan impossible :', error);
  }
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
}

let commandeEnEditionId = null;

function afficherRecapitulatif() {
  const contenu = $('recapContent');
  const bilan = calculerBilan();
  $('recapSubtitle').textContent =
    `${bilan.nombreCommandes} commande${bilan.nombreCommandes > 1 ? 's' : ''} · ${money(bilan.chiffreAffaires)} encaissés`;

  if (!state.commandes.length) {
    contenu.innerHTML = '<div class="recap-empty">Aucune commande dans la tournée en cours.</div>';
    return;
  }

  contenu.innerHTML = `
    <div class="recap-list">
      ${state.commandes.map(commande => `
        <article class="managed-order">
          <div class="managed-order-main">
            <div class="managed-order-title">
              <strong>Commande ${commande.numero}</strong>
              <strong class="managed-order-total">${money(commande.total)}</strong>
            </div>
            <p>${commande.produits.map(produit =>
              `${escapeHTML(produit.nom)} · ${number(produit.quantite)} ${escapeHTML(produit.unite)}`
            ).join('<br>')}</p>
            ${commande.adresse ? `<small class="managed-order-address">${escapeHTML(commande.adresse)}</small>` : ''}
            <small class="managed-order-time">${commande.ajouteeLe ? `Ajoutée à ${new Intl.DateTimeFormat('fr-FR', {hour:'2-digit', minute:'2-digit'}).format(new Date(commande.ajouteeLe))}` : ''}</small>
          </div>
          <div class="managed-order-actions">
            <button type="button" class="secondary-btn edit-order-btn" data-edit-order="${escapeHTML(commande.id)}">Modifier</button>
            <button type="button" class="remove-order-btn" data-delete-order="${escapeHTML(commande.id)}">Supprimer</button>
          </div>
        </article>
      `).join('')}
    </div>
    <div id="editOrderPanel" class="edit-order-panel" hidden></div>
  `;
}

function ouvrirRecapitulatif() {
  commandeEnEditionId = null;
  afficherRecapitulatif();
  $('recapModal').hidden = false;
  document.body.classList.add('modal-open');
  $('closeRecapBtn').focus();
}

function fermerRecapitulatif() {
  $('recapModal').hidden = true;
  document.body.classList.remove('modal-open');
  commandeEnEditionId = null;
  $('ordersStatCard').focus();
}

function afficherFormulaireModification(id) {
  const commande = state.commandes.find(item => item.id === id);
  if (!commande) return;
  commandeEnEditionId = id;
  const panel = $('editOrderPanel');
  panel.hidden = false;
  panel.innerHTML = `
    <div class="edit-panel-heading">
      <div><span class="eyebrow">MODIFICATION</span><h3>Commande ${commande.numero}</h3></div>
      <button type="button" class="modal-close-btn edit-cancel-icon" aria-label="Annuler la modification">×</button>
    </div>
    <div class="edit-product-list">
      ${commande.produits.map((produit, index) => `
        <div class="edit-product-row" data-edit-product="${index}">
          <label>Produit<input type="text" data-field="nom" value="${escapeHTML(produit.nom)}" required></label>
          <label>Quantité<input type="number" data-field="quantite" min="0.001" step="any" value="${Number(produit.quantite)}" required></label>
          <label>Unité<input type="text" data-field="unite" value="${escapeHTML(produit.unite)}" required></label>
          <label>Montant (€)<input type="number" data-field="montant" min="0" step="0.01" value="${Number(produit.montant)}" required></label>
          <button type="button" class="remove-edit-product" data-remove-edit-product="${index}" aria-label="Retirer ce produit">×</button>
        </div>
      `).join('')}
    </div>
    <div class="edit-order-fields">
      <label>Adresse<input type="text" id="editOrderAddress" value="${escapeHTML(commande.adresse || '')}"></label>
      <label>Réduction (€)<input type="number" id="editOrderDiscount" min="0" step="0.01" value="${Number(commande.reduction || 0)}"></label>
      <label>Livraison (€)<input type="number" id="editOrderDelivery" min="0" step="0.01" value="${Number(commande.livraison || 0)}"></label>
      <label>Total encaissé (€)<input type="number" id="editOrderTotal" min="0" step="0.01" value="${Number(commande.total)}" required></label>
    </div>
    <div class="edit-order-footer">
      <button type="button" class="secondary-btn edit-cancel-btn">Annuler</button>
      <button type="button" class="primary-btn" id="saveEditedOrderBtn">Enregistrer les modifications</button>
    </div>
    <p class="edit-order-hint">Les quantités et montants saisis remplacent les valeurs de cette commande. Le total encaissé reste modifiable séparément.</p>
  `;
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function enregistrerModificationCommande() {
  if (!commandeEnEditionId) return;
  const commande = state.commandes.find(item => item.id === commandeEnEditionId);
  const panel = $('editOrderPanel');
  if (!commande || !panel) return;

  const produits = [...panel.querySelectorAll('.edit-product-row')].map(row => {
    const lire = field => row.querySelector(`[data-field="${field}"]`).value.trim();
    return {
      nom: lire('nom'),
      quantite: Number(lire('quantite')),
      unite: lire('unite'),
      nombre: 1,
      quantiteUnitaire: Number(lire('quantite')),
      montant: Number(lire('montant')),
      prixAvecSymbole: true
    };
  });

  if (!produits.length || produits.some(p =>
    !p.nom || !p.unite || !Number.isFinite(p.quantite) || p.quantite <= 0 ||
    !Number.isFinite(p.montant) || p.montant < 0
  )) {
    alert('Vérifie les produits : nom, quantité, unité et montant doivent être valides.');
    return;
  }

  const reduction = Number($('editOrderDiscount').value);
  const livraison = Number($('editOrderDelivery').value);
  const total = Number($('editOrderTotal').value);
  if (![reduction, livraison, total].every(Number.isFinite) || reduction < 0 || livraison < 0 || total < 0) {
    alert('Vérifie la réduction, la livraison et le total encaissé.');
    return;
  }

  commande.produits = produits;
  commande.adresse = $('editOrderAddress').value.trim();
  commande.reduction = reduction;
  commande.livraison = livraison;
  commande.total = total;
  commande.sousTotalProduits = produits.reduce((sum, p) => sum + p.montant, 0);
  commande.totalCalcule = commande.sousTotalProduits - reduction + livraison;
  commande.totalAuto = false;
  commande.coherence = Math.abs(commande.total - commande.totalCalcule) <= 0.01;

  sauvegarder();
  afficherBilan();
  afficherRecapitulatif();
  afficherFormulaireModification(commande.id);
  $('recapSubtitle').textContent = `${state.commandes.length} commande${state.commandes.length > 1 ? 's' : ''} · ${money(calculerBilan().chiffreAffaires)} encaissés`;
  afficherSucces('Commande modifiée et sauvegardée.');
}

function supprimerCommandeDepuisPopup(id) {
  const commande = state.commandes.find(item => item.id === id);
  if (!commande || !confirm(`Supprimer définitivement la commande ${commande.numero} ?`)) return;
  supprimerCommande(id);
  commandeEnEditionId = null;
  afficherRecapitulatif();
}

function ouvrirConfirmationCloture() {
  if (!state.commandes.length) {
    afficherErreur('La tournée est vide : ajoute au moins une commande avant de la terminer.');
    return;
  }
  const bilan = calculerBilan();
  $('closeTourSummary').innerHTML = `
    <div><span>Commandes</span><strong>${bilan.nombreCommandes}</strong></div>
    <div><span>Produits</span><strong>${bilan.nombreProduits}</strong></div>
    <div><span>Total encaissé</span><strong>${money(bilan.chiffreAffaires)}</strong></div>
  `;
  $('closeTourModal').hidden = false;
  document.body.classList.add('modal-open');
  $('cancelCloseTourBtn').focus();
}

function fermerConfirmationCloture() {
  $('closeTourModal').hidden = true;
  document.body.classList.remove('modal-open');
  $('finishTourBtn').focus();
}

function terminerTournee() {
  if (!state.commandes.length) {
    fermerConfirmationCloture();
    afficherErreur('La tournée est vide : ajoute au moins une commande avant de la terminer.');
    return;
  }

  const bilan = calculerBilan();
  state.historique.unshift({
    id: state.tourneeId || ((typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now())),
    date: new Date().toISOString(),
    commandes: state.commandes,
    bilan
  });
  state.commandes = [];
  state.tourneeId = null;
  sauvegarder();
  fermerConfirmationCloture();
  afficherBilan();
  afficherHistorique();
  afficherSucces('Tournée archivée. Tu peux commencer une nouvelle tournée.');
  navigate('dashboard');
}

function creerBlocTourneeCalculateur(tournee, idOverride = null) {
  const id = idOverride || tournee.id;
  const produits = new Map();

  (tournee.commandes || []).forEach(commande => {
    (commande.produits || []).forEach(produit => {
      const nom = String(produit.nom || '').trim();
      const unite = String(produit.unite || 'g').toLowerCase();
      const cle = `${nom.toLocaleLowerCase('fr-FR')}|${unite}`;
      if (!produits.has(cle)) produits.set(cle, { nom, unite, quantite: 0 });
      produits.get(cle).quantite += Number(produit.quantite) || 0;
    });
  });

  const lignes = [...produits.values()].map(produit =>
    `${produit.nom} ${String(Number(produit.quantite.toFixed(3))).replace('.', ',')} ${produit.unite}`
  );

  return [
    `TOURNEE ID: ${id}`,
    ...lignes,
    `ENCAISSE ${Number(tournee.bilan?.chiffreAffaires || 0).toFixed(2).replace('.', ',')} €`
  ].join('\n');
}

async function copierBlocTournee(id) {
  const tournee = state.historique.find(item => String(item.id) === String(id));
  if (!tournee) return;

  const bloc = creerBlocTourneeCalculateur(tournee);
  try {
    await navigator.clipboard.writeText(bloc);
    alert('Tournée copiée. Ouvre Stock & trésorerie puis colle le bloc dans la zone de saisie.');
  } catch (error) {
    const textarea = document.createElement('textarea');
    textarea.value = bloc;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    textarea.remove();
    if (copied) {
      alert('Tournée copiée. Ouvre Stock & trésorerie puis colle le bloc dans la zone de saisie.');
    } else {
      prompt('Copie ce bloc pour le calculateur :', bloc);
    }
  }
}

async function copierTourneeEnCours() {
  if (!state.commandes.length) {
    alert('Aucune commande dans la tournée en cours.');
    return;
  }
  const bilan = calculerBilan();
  if (!state.tourneeId) {
    state.tourneeId = `tour-${state.commandes[0].id}`;
    sauvegarder();
  }
  const tournee = {
    id: state.tourneeId,
    commandes: state.commandes,
    bilan
  };
  const bloc = creerBlocTourneeCalculateur(tournee);
  try {
    await navigator.clipboard.writeText(bloc);
    alert('Tournée en cours copiée. Colle-la dans Stock & trésorerie.');
  } catch (error) {
    prompt('Copie ce bloc pour le calculateur :', bloc);
  }
}

function afficherHistorique() {
  const tbody = $('historyTable');
  if (!state.historique.length) {
    tbody.innerHTML = '<tr><td colspan="5">Aucune tournée terminée.</td></tr>';
    return;
  }
  tbody.innerHTML = state.historique.map(tournee => `
    <tr>
      <td>${formatDate(tournee.date)}</td>
      <td>${tournee.bilan.nombreCommandes}</td>
      <td>${tournee.bilan.nombreProduits}</td>
      <td><strong>${money(tournee.bilan.chiffreAffaires)}</strong></td>
      <td><button type="button" class="secondary-btn compact-btn" data-copy-tour="${escapeHTML(tournee.id)}">Copier pour le calculateur</button></td>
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

let currentPage = 'dashboard';
let previousPage = 'dashboard';

function fermerMenuMobile() {
  const backdrop = $('mobileDrawerBackdrop');
  const menuButton = $('mobileMenuBtn');
  if (backdrop) backdrop.hidden = true;
  if (menuButton) menuButton.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('mobile-menu-open');
}

function navigate(page) {
  if (!['dashboard', 'history', 'calculator'].includes(page)) return;

  if (page !== currentPage) {
    previousPage = currentPage;
    currentPage = page;
  }

  document.querySelectorAll('.page').forEach(section => section.classList.toggle('active', section.id === page));
  document.querySelectorAll('.nav-link').forEach(button => button.classList.toggle('active', button.dataset.page === page));
  $('pageTitle').textContent = page === 'history'
    ? 'Historique des tournées'
    : page === 'calculator' ? 'Stock & trésorerie' : 'Tournée en cours';

  const backButton = $('mobileBackBtn');
  if (backButton) backButton.hidden = page === 'dashboard';

  fermerMenuMobile();
  if (page === 'history') afficherHistorique();
  if (page === 'calculator' && typeof window.afficherCalculateur === 'function') window.afficherCalculateur();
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
  masquerPrevisualisation();
});
$('clearInput').addEventListener('click', () => {
  viderSaisie();
  $('errorMessage').hidden = true;
  $('successMessage').hidden = true;
});
$('addOrderBtn').addEventListener('click', ajouterCommande);
const closeOrderSuccessBtn = $('closeOrderSuccessBtn');
const orderSuccessModal = $('orderSuccessModal');

if (closeOrderSuccessBtn) {
  closeOrderSuccessBtn.addEventListener('click', fermerConfirmationAjoutCommande);
}
if (orderSuccessModal) {
  orderSuccessModal.addEventListener('click', event => {
    if (event.target === orderSuccessModal) fermerConfirmationAjoutCommande();
  });
}

$('confirmAddBtn').addEventListener('click', confirmerAjoutCommande);
$('cancelPreviewBtn').addEventListener('click', () => masquerPrevisualisation());
$('ordersStatCard').addEventListener('click', ouvrirRecapitulatif);
$('ordersStatCard').addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    ouvrirRecapitulatif();
  }
});
$('closeRecapBtn').addEventListener('click', fermerRecapitulatif);
$('recapDoneBtn').addEventListener('click', fermerRecapitulatif);
$('recapModal').addEventListener('click', event => {
  if (event.target === $('recapModal')) fermerRecapitulatif();
});
$('recapContent').addEventListener('click', event => {
  const edit = event.target.closest('[data-edit-order]');
  const remove = event.target.closest('[data-delete-order]');
  const removeProduct = event.target.closest('[data-remove-edit-product]');
  if (edit) afficherFormulaireModification(edit.dataset.editOrder);
  if (remove) supprimerCommandeDepuisPopup(remove.dataset.deleteOrder);
  if (removeProduct) {
    const row = removeProduct.closest('.edit-product-row');
    if (row) row.remove();
  }
  if (event.target.closest('.edit-cancel-btn, .edit-cancel-icon')) {
    commandeEnEditionId = null;
    $('editOrderPanel').hidden = true;
  }
  if (event.target.closest('#saveEditedOrderBtn')) enregistrerModificationCommande();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('recapModal').hidden) fermerRecapitulatif();
  if (event.key === 'Escape' && !$('closeTourModal').hidden) fermerConfirmationCloture();
  if (event.key === 'Escape' && $('orderSuccessModal') && !$('orderSuccessModal').hidden) fermerConfirmationAjoutCommande();
});
$('finishTourBtn').addEventListener('click', ouvrirConfirmationCloture);
$('cancelCloseTourBtn').addEventListener('click', fermerConfirmationCloture);
$('cancelCloseTourIcon').addEventListener('click', fermerConfirmationCloture);
$('confirmCloseTourBtn').addEventListener('click', terminerTournee);
$('closeTourModal').addEventListener('click', event => {
  if (event.target === $('closeTourModal')) fermerConfirmationCloture();
});
$('exportHistory').addEventListener('click', exporterHistorique);
$('historyTable').addEventListener('click', event => {
  const button = event.target.closest('[data-copy-tour]');
  if (button) copierBlocTournee(button.dataset.copyTour);
});
$('copyActiveTourBtn').addEventListener('click', copierTourneeEnCours);
document.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.page)));

// Navigation mobile : menu latéral, logo d'accueil et bouton retour.
$('mobileMenuBtn')?.addEventListener('click', () => {
  const backdrop = $('mobileDrawerBackdrop');
  if (!backdrop) return;
  backdrop.hidden = false;
  $('mobileMenuBtn').setAttribute('aria-expanded', 'true');
  document.body.classList.add('mobile-menu-open');
  $('mobileDrawerClose')?.focus();
});
$('mobileDrawerClose')?.addEventListener('click', fermerMenuMobile);
$('mobileDrawerBackdrop')?.addEventListener('click', event => {
  if (event.target === $('mobileDrawerBackdrop')) fermerMenuMobile();
});
$('mobileHomeLink')?.addEventListener('click', event => {
  event.preventDefault();
  navigate('dashboard');
});
$('mobileBackBtn')?.addEventListener('click', () => {
  navigate(previousPage !== currentPage ? previousPage : 'dashboard');
});
$('mobileLogoutBtn')?.addEventListener('click', () => {
  fermerMenuMobile();
  $('logoutBtn')?.click();
});

// Le bouton Retour se masque dès que l'utilisateur commence à défiler.
let mobileScrollTicking = false;
window.addEventListener('scroll', () => {
  if (mobileScrollTicking) return;
  mobileScrollTicking = true;
  window.requestAnimationFrame(() => {
    const header = $('mobileHeader');
    if (header) header.classList.toggle('is-scrolled', window.scrollY > 28);
    mobileScrollTicking = false;
  });
}, { passive: true });

$('currentDate').textContent = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'full' }).format(new Date());
afficherBilan();
afficherHistorique();
