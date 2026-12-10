# TOURNEO V3

Application web légère pour saisir les commandes d'une tournée, consulter l'historique et suivre le stock ainsi que la trésorerie du sac.

## Fichiers
- `index.html` : interface
- `css/style.css` : styles
- `js/auth.js` : connexion Supabase et création du mot de passe après récupération
- `admin.html` : espace administrateur Supabase
- `driver.html` : espace livreur
- `js/parser.js` : analyse des commandes
- `js/app.js` : commandes, tournées, historique et copie des tournées
- `js/calculator.js` : calculateur global de stock et trésorerie

## Lancement
Ouvrir `index.html` avec Live Server dans VS Code.

## Connexion Supabase
- Ouvrir le site et se connecter avec l’adresse e-mail et le mot de passe du compte Supabase.
- `public.profiles` contient l’identité (`pseudo`, prénom, nom) et `public.shop_members` détermine les rôles actifs par boutique (`owner`, `admin`, `manager`, `driver`). Les responsables ouvrent `admin.html`, les livreurs ouvrent `driver.html`.
- Le lien « Mot de passe oublié ? » revient à l’URL du site et permet de choisir puis confirmer un nouveau mot de passe.
- Les comptes livreurs sont créés par une Edge Function depuis l’espace de gestion dédié. Les inscriptions publiques restent désactivées.
- La configuration publique Supabase se trouve dans `js/config.js`. Ne jamais y ajouter une clé `service_role`.
- Voir `supabase/README.md` pour les migrations, les URL Auth et l’accès administrateur.

## Calculateur global
Ouvrir **Stock & trésorerie** dans le menu et coller le relevé reçu. Le calculateur comprend les blocs `STOCK`, `RECHARGE` / `RECHARGEMENT` et `TOURNEE`.

### Format reconnu
```text
STOCK - 05/12/26

Argent

Reste : 1380€
Argent tournée : 520€
Argent donné par le livreur : 1160€
-240€ (paie livreur)

Produits

2x5g de RMF
4x5g de Ice cream
0,5 de Surriname
10x10g de mousse

RECHARGE 06/12/26

1x10g de 180u
1x5g de 180u
5x10g de ice cream
10x5g de ice cream
3x1g de Surriname
6x0,5 de Surriname

Adresse : 3 rue Gounod, Brest

TOURNEE

20g de Ice Cream 73u
1,5g de Surriname
10g de Salade
100g de mousse

Total : 80+30+40+70+40+70+190+40=560€
```

### Règles de calcul
- `STOCK` initialise les quantités et la trésorerie. La ligne `TOTAL` peut contenir une opération complète, par exemple `1380+520-1160-240=500€` ; le résultat après `=` est le solde de départ.
- `RECHARGE` / `RECHARGEMENT` ajoute uniquement les quantités de produits. Cela ne modifie jamais la trésorerie.
- `TOURNEE` retire les quantités vendues et ajoute le total encaissé à la trésorerie.
- Les références finales de type `73u` sont ignorées pour rapprocher `Ice Cream 73u` de `Ice cream`, sans supprimer un nom de produit autonome comme `180u`.
- `0,5 de Surriname` est interprété comme `0,5 g`.
- Le stock généré est daté au lendemain de la date du bloc `STOCK`.
- Le même relevé `STOCK` daté ne peut pas être importé deux fois.
- Les stocks négatifs sont autorisés et affichés comme tels : ils signalent une quantité vendue ou sortie qui n'était pas présente dans le stock déclaré. Les quantités négatives sont conservées si le stock J+1 est réimporté.

Après **Analyser**, vérifier les mouvements et le stock J+1 proposé. Cliquer sur **Valider les mouvements**, puis sur **Copier le stock J+1** pour récupérer le prochain relevé.

## Stockage
Les commandes, produits, affectations, stocks et clôtures de l’espace admin/livreur sont stockés dans Supabase et synchronisés entre appareils. L’ancienne vue de calcul et son historique local utilisent encore le `localStorage` du navigateur.


## Installation sur iPhone (PWA)

Le projet contient maintenant un manifeste, des icônes iOS/PWA et un Service Worker.
Après avoir publié les fichiers sur GitHub Pages :

1. Ouvrir l'adresse HTTPS du site dans Safari sur l'iPhone.
2. Appuyer sur **Partager**.
3. Choisir **Sur l'écran d'accueil**.
4. Si l'option est proposée, activer **Ouvrir comme app web**, puis appuyer sur **Ajouter**.

Le Service Worker met en cache l'interface et les fichiers locaux pour permettre le chargement de l'application hors connexion après une première visite en ligne.

Une connexion internet est nécessaire pour la connexion Supabase et la synchronisation des données admin/livreur. La vue historique locale ne se synchronise pas entre le PC et l’iPhone.


## Mise à jour mobile

- Navigation mobile par menu hamburger avec accès aux trois pages.
- Logo TOURNEO cliquable pour revenir à la tournée en cours.
- Bouton Retour masqué au défilement.
- Bouton d’installation disponible après connexion, dans le menu mobile.
- Cache PWA renouvelé (`tourneo-pwa-v3-mobile-fix`) pour forcer la mise à jour des appareils.
- Le titre Stock & trésorerie est rétabli dans la page du calculateur.

Après publication, ouvrir le site sur mobile avec une connexion Internet et recharger la page. Si une ancienne version de l'application est déjà installée, fermer complètement l'application puis la rouvrir en ligne pour laisser le nouveau Service Worker s'activer.

## Gestion livreurs — schéma multi-boutique

L'administration des livreurs est accessible depuis **Administration → Livreurs → Ouvrir la gestion des livreurs**. La page dédiée `drivers.html` utilise `profiles` et `shop_members`, les tournées `delivery_routes` et les arrêts `delivery_stops`.

La migration additive et les déploiements Edge requis sont décrits dans `supabase/README.md`. Attention : le stock confié est suivi séparément du stock boutique ; sa déduction automatique à la livraison reste à terminer tant que les lignes `order_items` ne sont pas reliées à `products` par un identifiant produit confirmé.
