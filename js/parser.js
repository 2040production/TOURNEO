/**
 * TOURNEO - Parseur souple de commandes.
 * L'objectif est de reconnaître une commande écrite naturellement, même si
 * l'ordre produit / quantité / prix varie.
 */

function normaliserTexte(texte) {
  return String(texte || '')
    .replace(/\r/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(parseInt(code, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/[\u00A0\u202F]/g, ' ')
    .replace(/\*\*/g, '')
    .replace(/[‐‑‒–—]/g, '-')
    .replace(/[×✕]/g, 'x')
    .replace(/[＊]/g, '*')
    .replace(/[€]/g, ' € ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function parseNombre(value) {
  let valeur = String(value ?? '').replace(/[\s\u00A0\u202F]/g, '');
  if (!valeur) return NaN;

  const derniereVirgule = valeur.lastIndexOf(',');
  const dernierPoint = valeur.lastIndexOf('.');
  if (derniereVirgule !== -1 && dernierPoint !== -1) {
    const decimal = derniereVirgule > dernierPoint ? ',' : '.';
    valeur = valeur.replace(decimal === ',' ? /\./g : /,/g, '').replace(decimal, '.');
  } else if (derniereVirgule !== -1) {
    valeur = valeur.replace(',', '.');
  }
  return Number(valeur);
}

function separerCommandes(texte) {
  const normalise = normaliserTexte(texte);
  if (!normalise) return [];
  const marqueurs = [...normalise.matchAll(/^\s*(?:\*{1,2}\s*)?MA\s+COMMANDE\s*(?:\*{1,2})?\s*$/gim)];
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

const REGEX_NOMBRE = '\\d+(?:[.,]\\d+)?';
const REGEX_UNITE = '(?:grammes?|gr|g|kilos?|kg|ml|cl|litres?|l|unités?|unites?)';

function extraireAdresse(texte) {
  const lignes = texte.split('\n');
  let adresse = '';

  for (let i = 0; i < lignes.length; i++) {
    const etiquette = lignes[i].match(/^\s*(?:adresse|lieu de livraison|livrer à|livraison à)\s*:?\s*(.+)$/i);
    if (etiquette) {
      adresse = etiquette[1].trim();
      lignes[i] = '';
      return { adresse, lignes };
    }
  }

  // Adresse écrite à la suite du produit : "4g farine 5 rue de Joffre 40€".
  const motifAdresse = /\b\d{1,5}\s+(?:(?:bis|ter|quater)\s+)?(?:rue|r\.|avenue|av\.?|boulevard|bd\.?|boul\.?|impasse|imp\.?|place|pl\.?|chemin|ch\.?|route|rte\.?|allée|allee|passage|quai|square|résidence|residence|cours)\b.*?(?=\s+\d+(?:[,.]\d+)?\s*(?:€|EUR|EUROS?)\s*$|$)/i;

  for (let i = 0; i < lignes.length; i++) {
    const match = lignes[i].match(motifAdresse);
    if (match) {
      adresse = match[0].trim().replace(/\s+/g, ' ');
      lignes[i] = (lignes[i].slice(0, match.index) + ' ' + lignes[i].slice(match.index + match[0].length)).trim();
      break;
    }
  }
  return { adresse, lignes };
}

function extraireMontant(texte) {
  // Prix en fin de ligne : 40€, 40 €, 40 euros, 40 EUR ou 40€.
  let match = texte.match(new RegExp('(?:€\\s*)(' + REGEX_NOMBRE + ')\\s*$|(' + REGEX_NOMBRE + ')\\s*(?:€|EUR|EUROS?)\\s*$', 'i'));
  if (match) {
    const brut = match[1] || match[2];
    return { montant: parseNombre(brut), reste: texte.slice(0, match.index).trim(), explicite: true };
  }

  // Prix sans symbole accepté uniquement après un séparateur explicite.
  match = texte.match(new RegExp('(?:[:=]|\\bà)\\s*(' + REGEX_NOMBRE + ')\\s*$', 'i'));
  if (match) {
    return { montant: parseNombre(match[1]), reste: texte.slice(0, match.index).trim(), explicite: false };
  }

  return null;
}

function nettoyerNomProduit(texte) {
  return texte
    .replace(/^[\s•*,:;|/-]+|[\s•*,:;|/-]+$/g, '')
    // Corrige les articles collés au nom : "deMetal" devient "Metal".
    .replace(/^de(?=[A-ZÀ-ÖØ-Þ])/u, '')
    .replace(/(?:^|\s)à(?:\s|$)/gi, ' ')
    .replace(/\b(?:de|du|des|d['’]|au|aux|pour|prix|produit|article)\b/gi, ' ')
    .replace(/\b(?:quantité|qte|qté|nombre|x)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function analyserLigneProduit(ligne) {
  let travail = ligne.replace(/^[•*]\s*/, '').replace(/\*\*/g, '').trim();
  if (!travail) return null;

  const prix = extraireMontant(travail);
  if (!prix || !Number.isFinite(prix.montant) || prix.montant < 0) return null;
  travail = prix.reste.replace(/[,:;]+$/g, '').trim();

  // Nombre d'articles : x2, *2, 2x, 2 fois, 2 unités.
  let nombre = 1;
  const multiplicateurs = [
    new RegExp('(?:^|\\s)[x*]\\s*(\\d+)\\s*$', 'i'),
    new RegExp('(?:^|\\s)(\\d+)\\s*(?:x|fois|unités?|unites?|articles?|pcs?)\\s*$', 'i')
  ];
  for (const motif of multiplicateurs) {
    const m = travail.match(motif);
    if (m) {
      nombre = Number(m[1]);
      travail = travail.slice(0, m.index).trim();
      break;
    }
  }

  // Quantité + unité.
  // Priorité aux unités physiques explicites. On refuse un nombre collé à
  // une référence alphanumérique ou précédé d'un tiret (ex. 73-160u).
  // Le "u" seul n'est volontairement pas une unité reconnue : trop ambigu
  // dans les références produit (180U, 73-160u, etc.).
  const motifQuantite = new RegExp(
    '(?<![\\p{L}\\p{N}-])(' + REGEX_NOMBRE + ')\\s*(' + REGEX_UNITE + ')(?![\\p{L}\\p{N}])',
    'iu'
  );
  const quantiteMatch = travail.match(motifQuantite);
  if (!quantiteMatch) return null;

  const quantiteUnitaire = parseNombre(quantiteMatch[1]);
  const uniteBrute = quantiteMatch[2].toLowerCase();
  const unite = /^(?:gr|gramme|grammes)$/.test(uniteBrute) ? 'g'
    : /^(?:kilo|kilos)$/.test(uniteBrute) ? 'kg'
    : /^(?:unité|unités|unites)$/.test(uniteBrute) ? 'u'
    : uniteBrute;

  travail = (travail.slice(0, quantiteMatch.index) +
    ' ' + travail.slice(quantiteMatch.index + quantiteMatch[0].length)).trim();

  const nom = nettoyerNomProduit(travail);
  if (!nom || !Number.isFinite(quantiteUnitaire) || quantiteUnitaire <= 0 ||
      !Number.isInteger(nombre) || nombre <= 0) return null;

  return {
    nom,
    quantiteUnitaire,
    unite,
    nombre,
    quantite: quantiteUnitaire * nombre,
    montant: prix.montant,
    prixAvecSymbole: prix.explicite
  };
}

function analyserBlocCommande(bloc, numero = 1) {
  const extrait = extraireAdresse(bloc);
  const lignes = extrait.lignes;
  const produits = [];
  const avertissements = [];
  const lignesProduitEnAttente = [];
  let reduction = 0;
  let livraison = 0;
  let total = null;
  let totalTrouve = false;

  const montantSeul = ligne => {
    const match = ligne.match(/^([\d\s.,]+)\s*(?:€|EUR|EUROS?)\s*$/i);
    return match ? parseNombre(match[1]) : null;
  };

  const sembleLigneProduitSansPrix = ligne =>
    new RegExp('\\d+(?:[.,]\\d+)?\\s*' + REGEX_UNITE + '\\b', 'i').test(ligne);

  for (const ligneBrute of lignes) {
    const propre = ligneBrute.replace(/\*\*/g, '').trim();
    if (!propre || /^MA\s+COMMANDE$/i.test(propre)) continue;

    const totalMatch = propre.match(/^TOTAL(?:\s+(?:PAYE|À\s+PAYER|COMMANDE))?\s*:?\s*([\d\s.,]+)\s*(?:€|EUR|EUROS?)?\s*$/i);
    if (totalMatch) {
      total = parseNombre(totalMatch[1]);
      totalTrouve = true;
      continue;
    }

    const livraisonMatch = propre.match(/^(?:(?:FRAIS\s+DE\s+)?LIVRAISON)\s*:?\s*([+\-]?\s*[\d\s.,]+)\s*(?:€|EUR|EUROS?)?\s*$/i);
    if (livraisonMatch) {
      livraison += Math.abs(parseNombre(livraisonMatch[1]));
      continue;
    }

    const reductionMatch = propre.match(/^(?:(?:REDUCTION|RÉDUCTION|REMISE|DISCOUNT)\s*:?\s*)?[-−]\s*([\d\s.,]+)\s*(?:€|EUR|EUROS?)\s*$/i)
      || propre.match(/^(?:REDUCTION|RÉDUCTION|REMISE|DISCOUNT)\s*:?\s*([\d\s.,]+)\s*(?:€|EUR|EUROS?)\s*$/i);
    if (reductionMatch) {
      reduction += Math.abs(parseNombre(reductionMatch[1]));
      continue;
    }

    // Prix isolé sur sa propre ligne : on le rattache à la ligne produit
    // précédente, même si une adresse ou des lignes vides se trouvent entre les deux.
    const montant = montantSeul(propre);
    if (montant !== null && Number.isFinite(montant)) {
      if (lignesProduitEnAttente.length === 1) {
        const ligneProduit = analyserLigneProduit(`${lignesProduitEnAttente.shift()} ${propre}`);
        if (ligneProduit) {
          produits.push(ligneProduit);
          continue;
        }
      } else if (lignesProduitEnAttente.length > 1) {
        avertissements.push(`Le montant ${money(montant)} est séparé des produits et plusieurs lignes peuvent lui correspondre. Vérifie l'association.`);
        const candidate = lignesProduitEnAttente.shift();
        const ligneProduit = analyserLigneProduit(`${candidate} ${propre}`);
        if (ligneProduit) {
          produits.push(ligneProduit);
          continue;
        }
      } else if (produits.length === 1 && !totalTrouve) {
        // Si un seul produit est déjà reconnu, ce montant isolé peut être son total.
        total = montant;
        totalTrouve = true;
        continue;
      }

      avertissements.push(`Montant isolé non associé à un produit : « ${propre} »`);
      continue;
    }

    const produit = analyserLigneProduit(propre);
    if (produit) {
      produits.push(produit);
      if (!produit.prixAvecSymbole) {
        avertissements.push(`Le prix de « ${produit.nom} » n'a pas de symbole monétaire. Vérifie qu'il s'agit bien d'un montant en euros.`);
      }
      continue;
    }

    if (sembleLigneProduitSansPrix(propre)) {
      lignesProduitEnAttente.push(propre);
      continue;
    }

    if (/\d+\s*(?:g|gr|kg|ml|cl|l|u)\b/i.test(propre) || /(?:€|EUR|EUROS?)/i.test(propre)) {
      if (!/^(?:client|nom|telephone|téléphone|date|livreur)\s*:/i.test(propre)) {
        avertissements.push(`Ligne non reconnue : « ${propre} »`);
      }
    }
  }

  if (lignesProduitEnAttente.length) {
    lignesProduitEnAttente.forEach(ligne => {
      avertissements.push(`Prix manquant pour la ligne produit : « ${ligne} »`);
    });
  }

  if (!produits.length) {
    return { success: false, error: `Commande ${numero} : aucun produit reconnu.`, avertissements };
  }

  const sousTotalProduits = produits.reduce((somme, produit) => somme + produit.montant, 0);
  const totalCalcule = sousTotalProduits - reduction + livraison;

  if (!totalTrouve) {
    total = Math.round(totalCalcule * 100) / 100;
    avertissements.push(`Aucun total général fourni : TOURNEO reprend ${total.toFixed(2)} € à partir des lignes de produits, réductions et livraison.`);
  }

  if (!Number.isFinite(total) || total < 0) {
    return { success: false, error: `Commande ${numero} : total invalide.`, avertissements };
  }

  const ecart = Math.round((total - totalCalcule) * 100) / 100;
  const coherence = Math.abs(ecart) <= 0.01;
  if (!coherence) {
    avertissements.push(`Écart de calcul : lignes produits (${sousTotalProduits.toFixed(2)} €) - réductions (${reduction.toFixed(2)} €) + livraison (${livraison.toFixed(2)} €) = ${totalCalcule.toFixed(2)} €, alors que le total indiqué est ${total.toFixed(2)} € (écart : ${ecart > 0 ? '+' : ''}${ecart.toFixed(2)} €).`);
  }

  return {
    success: true,
    coherence,
    avertissements,
    commande: {
      id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
      numero,
      produits,
      adresse: extrait.adresse,
      total,
      totalAuto: !totalTrouve,
      reduction,
      livraison,
      sousTotalProduits,
      totalCalcule,
      ajouteeLe: new Date().toISOString()
    }
  };
}

function analyserCommandes(texte) {
  const blocs = separerCommandes(texte);
  if (!blocs.length) return { success: false, error: 'Aucun texte fourni.', commandes: [], erreurs: [], avertissements: [] };

  const commandes = [];
  const erreurs = [];
  const avertissements = [];

  blocs.forEach((bloc, index) => {
    const resultat = analyserBlocCommande(bloc, index + 1);
    if (resultat.success) commandes.push(resultat.commande);
    else erreurs.push(resultat.error);
    if (resultat.avertissements?.length) avertissements.push(...resultat.avertissements);
  });

  return {
    success: commandes.length > 0 && erreurs.length === 0,
    commandes,
    erreurs,
    avertissements,
    coherence: commandes.length > 0 && erreurs.length === 0 && commandes.every(commande => commande.coherence !== false)
  };
}

window.analyserCommandes = analyserCommandes;
