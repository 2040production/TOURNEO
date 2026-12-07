/**
 * TOURNEO - PARSEUR DE COMMANDES
 * Accepte les commandes en texte brut ou avec du Markdown.
 */

function parseMontant(value) {
  return Number(String(value).replace(/\s/g, '').replace(',', '.'));
}

function separerCommandes(texte) {
  const normalise = String(texte || '').replace(/\r/g, '').trim();
  if (!normalise) return [];

  const marqueurs = [...normalise.matchAll(/^\s*\*{0,2}\s*MA\s+COMMANDE\s*\*{0,2}\s*$/gim)];
  if (marqueurs.length <= 1) return [normalise];

  const blocs = [];
  for (let i = 0; i < marqueurs.length; i++) {
    const debut = marqueurs[i].index;
    const fin = i + 1 < marqueurs.length ? marqueurs[i + 1].index : normalise.length;
    const bloc = normalise.slice(debut, fin).trim();
    if (bloc) blocs.push(bloc);
  }
  return blocs;
}

function analyserBlocCommande(bloc, numero = 1) {
  const lignes = bloc.split('\n');
  const produits = [];
  let reduction = 0;
  let livraison = 0;

  const totalMatch = bloc.match(/TOTAL\s*:\s*([\d\s]+(?:[,.]\d{1,2})?)\s*€?/i);

  for (const ligne of lignes) {
    const propre = ligne.replace(/\*\*/g, '').trim();
    if (!propre) continue;

    const reductionMatch = propre.match(/^[-−]\s*([\d\s]+(?:[,.]\d{1,2})?)\s*€/);
    if (reductionMatch) reduction += parseMontant(reductionMatch[1]);

    const livraisonMatch = propre.match(/^Livraison\s*:\s*([\d\s]+(?:[,.]\d{1,2})?)\s*€/i);
    if (livraisonMatch) livraison += parseMontant(livraisonMatch[1]);

    const produitMatch = propre.match(/^[•*-]?\s*(.+?)\s*[—–-]\s*(\d+(?:[,.]\d+)?)\s*([a-zA-ZÀ-ÿ]+)\s*[×x]\s*(\d+)\s*:\s*([\d\s]+(?:[,.]\d{1,2})?)\s*€?\s*$/i);
    if (!produitMatch) continue;

    const nom = produitMatch[1].trim();
    const quantiteUnitaire = parseMontant(produitMatch[2]);
    const unite = produitMatch[3].toLowerCase();
    const nombre = Number(produitMatch[4]);
    const montant = parseMontant(produitMatch[5]);
    const quantite = quantiteUnitaire * nombre;

    if (!nom || !Number.isFinite(quantite) || quantite <= 0 || !Number.isFinite(montant) || montant < 0 || nombre <= 0) {
      continue;
    }

    produits.push({ nom, unite, quantite, montant, nombre });
  }

  if (!produits.length) {
    return { success: false, error: `Commande ${numero} : aucun produit reconnu.` };
  }

  if (!totalMatch) {
    return { success: false, error: `Commande ${numero} : total introuvable.` };
  }

  const total = parseMontant(totalMatch[1]);
  if (!Number.isFinite(total) || total < 0) {
    return { success: false, error: `Commande ${numero} : total invalide.` };
  }

  return {
    success: true,
    commande: {
      id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
      numero,
      produits,
      total,
      reduction,
      livraison,
      ajouteeLe: new Date().toISOString()
    }
  };
}

function analyserCommandes(texte) {
  const blocs = separerCommandes(texte);
  if (!blocs.length) return { success: false, error: 'Aucun texte fourni.' };

  const commandes = [];
  const erreurs = [];
  blocs.forEach((bloc, index) => {
    const resultat = analyserBlocCommande(bloc, index + 1);
    if (resultat.success) commandes.push(resultat.commande);
    else erreurs.push(resultat.error);
  });

  return {
    success: commandes.length > 0,
    commandes,
    erreurs
  };
}

window.analyserCommandes = analyserCommandes;
