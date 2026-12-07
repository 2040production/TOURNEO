# TOURNEO V3

Application web légère pour saisir les commandes d'une tournée, consulter l'historique et suivre le stock ainsi que la trésorerie du sac.

## Fichiers
- `index.html` : interface
- `css/style.css` : styles
- `js/auth.js` : écran de connexion de démonstration
- `js/parser.js` : analyse des commandes
- `js/app.js` : commandes, tournées, historique et copie des tournées
- `js/calculator.js` : calculateur global de stock et trésorerie

## Lancement
Ouvrir `index.html` avec Live Server dans VS Code.

## Connexion de démonstration
Mot de passe temporaire : `nemesis777`, défini dans `js/auth.js`.
Cette vérification est côté navigateur et ne constitue pas une authentification sécurisée.

## Calculateur global
Ouvrir **Stock & trésorerie** dans le menu.

### 1. Enregistrer le sac initial
```text
STOCK
Ice Cream Cake 100g
Diamond OG 50g
ARGENT 500€
```

### 2. Importer une tournée
Dans l'historique, cliquer sur **Copier pour le calculateur**, puis coller le texte dans le calculateur. Le bloc contient un identifiant unique, les quantités vendues agrégées par produit et le total encaissé.
Il est également possible de copier la tournée en cours depuis son tableau de bord.

### 3. Ajouter un rechargement
```text
RECHARGEMENT
Ice Cream Cake 50g
Purple Majesty 20g
ARGENT 200€
```

Cliquer sur **Analyser**, vérifier le récapitulatif, puis **Valider les mouvements**.

## Règles
- Le bloc `STOCK` initialise le sac une seule fois.
- `TOURNEE` déduit les quantités vendues et ajoute le montant encaissé.
- `RECHARGEMENT` ajoute les quantités et l'argent saisis.
- Une tournée copiée avec son identifiant ne peut pas être importée deux fois.
- Une tournée ne peut pas faire passer un produit en stock négatif.
- Les mouvements sont stockés dans le `localStorage` de ce navigateur. Ils ne sont pas synchronisés entre appareils.
- Une remise à zéro du stockage du navigateur peut supprimer les données.

## Format de saisie
Les unités doivent être explicites : `g`, `grammes`, `kg`, `ml`, `cl`, `l`, `unités`. Le parseur ignore volontairement le `u` isolé pour ne pas confondre les références produit comme `73-160u` avec une unité.
