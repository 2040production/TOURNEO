
/**
 * STOCKFLOW - MOTEUR D'ANALYSE
 * Compatible avec les commandes en texte brut et Markdown.
 */

function parseMontant(value) {
  return Number(
    String(value)
      .replace(/\s/g, '')
      .replace(',', '.')
  );
}

function analyserCommandes(texte) {
  if (!texte || !texte.trim()) {
    return {
      success: false,
      error: 'Aucune commande fournie.'
    };
  }

  // Séparation des commandes, avec ou sans Markdown.
  const blocs = texte
    .replace(/\r/g, '')
    .split(/(?=^\s*\*{0,2}\s*MA\s+COMMANDE\s*\*{0,2}\s*$)/im)
    .map(bloc => bloc.trim())
    .filter(bloc => bloc.length > 0);

  const produits = {};
  const commandes = [];
  const erreurs = [];

  let chiffreAffaires = 0;
  let totalReductions = 0;
  let totalLivraison = 0;

  blocs.forEach((bloc, index) => {
    const lignes = bloc.split('\n');

    const totalMatch = bloc.match(
      /TOTAL\s*:\s*([\d\s]+(?:[,.]\d{1,2})?)\s*€/i
    );

    const produitsCommande = [];

    let reductionCommande = 0;
    let livraisonCommande = 0;

    lignes.forEach(ligne => {
      const propre = ligne
        .replace(/\*\*/g, '')
        .trim();

      // Réductions : -10€, -10,00 €, etc.
      const reductionMatch = propre.match(
        /^-\s*([\d\s]+(?:[,.]\d{1,2})?)\s*€/
      );

      if (reductionMatch) {
        reductionCommande += parseMontant(reductionMatch[1]);
      }

      // Frais de livraison.
      const livraisonMatch = propre.match(
        /^Livraison\s*:\s*([\d\s]+(?:[,.]\d{1,2})?)\s*€/i
      );

      if (livraisonMatch) {
        livraisonCommande += parseMontant(livraisonMatch[1]);
      }

      // Lignes de produits.
      const produitMatch = propre.match(
        /^[•-]?\s*(.+?)\s*[—–-]\s*(\d+(?:[,.]\d+)?)\s*([a-zA-ZÀ-ÿ]+)\s*[×x]\s*(\d+)\s*:\s*([\d\s]+(?:[,.]\d{1,2})?)\s*€?\s*$/i
      );

      if (!produitMatch) return;

      const nom = produitMatch[1].trim();
      const quantiteUnitaire = parseMontant(produitMatch[2]);
      const unite = produitMatch[3].toLowerCase();
      const nombre = Number(produitMatch[4]);
      const montant = parseMontant(produitMatch[5]);

      const quantiteTotale = quantiteUnitaire * nombre;

      if (
        !nom ||
        !Number.isFinite(quantiteTotale) ||
        !Number.isFinite(montant) ||
        quantiteTotale <= 0 ||
        nombre <= 0 ||
        montant < 0
      ) {
        return;
      }

      produitsCommande.push({
        nom,
        unite,
        quantite: quantiteTotale,
        montant,
        nombre
      });
    });

    if (!totalMatch) {
      erreurs.push(
        `Commande ${index + 1} : total introuvable.`
      );
      return;
    }

    if (!produitsCommande.length) {
      erreurs.push(
        `Commande ${index + 1} : aucun produit reconnu.`
      );
      return;
    }

    const total = parseMontant(totalMatch[1]);

    if (!Number.isFinite(total) || total < 0) {
      erreurs.push(
        `Commande ${index + 1} : total invalide.`
      );
      return;
    }

    // Agrégation des produits.
    const produitsDejaComptes = new Set();

    produitsCommande.forEach(produit => {
      const cle = `${produit.nom.toLowerCase()}|${produit.unite}`;

      if (!produits[cle]) {
        produits[cle] = {
          nom: produit.nom,
          unite: produit.unite,
          quantite: 0,
          montant: 0,
          commandes: 0,
          occurrences: 0
        };
      }

      produits[cle].quantite += produit.quantite;
      produits[cle].montant += produit.montant;
      produits[cle].occurrences += produit.nombre;

      if (!produitsDejaComptes.has(cle)) {
        produits[cle].commandes++;
        produitsDejaComptes.add(cle);
      }
    });

    commandes.push({
      numero: index + 1,
      produits: produitsCommande,
      total,
      reduction: reductionCommande,
      livraison: livraisonCommande
    });

    chiffreAffaires += total;
    totalReductions += reductionCommande;
    totalLivraison += livraisonCommande;
  });

  const listeProduits = Object.values(produits);

  return {
    success: commandes.length > 0,
    nombreCommandes: commandes.length,
    nombreProduits: listeProduits.length,
    chiffreAffaires,
    totalReductions,
    totalLivraison,
    produits: listeProduits,
    commandes,
    erreurs
  };
}

window.analyserCommandes = analyserCommandes;
