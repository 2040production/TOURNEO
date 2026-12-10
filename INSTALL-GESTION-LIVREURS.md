# Installation — gestion des livreurs TOURNEO V3

## Avant toute chose

1. Fais une copie complète de ton dossier TOURNEO actuel.
2. Vérifie que le projet lié est `tourneo-v3` (`btrzviszmgqeirijyjaw`).
3. N'exécute pas `supabase db push` depuis ce dépôt : les anciennes migrations présentes dans le dossier ne correspondent pas au schéma multi-boutique déjà installé.

## 1. Migration SQL

Dans Supabase Dashboard → projet `tourneo-v3` → SQL Editor :

- Ouvre le fichier `supabase/migrations/202612100002_driver_management_actual_schema.sql`.
- Copie tout son contenu dans une nouvelle requête SQL.
- Exécute-le une seule fois.

Ne lance pas les migrations `202612090001_initial_schema.sql`, `202612090002_secure_workflows.sql` ou `202612100001_driver_usernames.sql` : elles appartiennent à l'ancien modèle de données.

## 2. Déployer les deux Edge Functions

Dans PowerShell, depuis le dossier racine de TOURNEO :

```powershell
npx supabase projects list
npx supabase link --project-ref btrzviszmgqeirijyjaw
npx supabase functions deploy admin-create-driver
npx supabase functions deploy admin-manage-driver
```

Si le lien est déjà sur `tourneo-v3`, la commande `link` le confirme. Vérifie la cible affichée avant chaque déploiement.

## 3. Publier le site

Copie les fichiers du paquet dans ton dossier de projet sans supprimer le dossier `.git`, puis publie les modifications sur GitHub Pages comme d'habitude.

Le Service Worker passe à `tourneo-pwa-v20-driver-schema-aligned`. Après publication, ouvre le site en ligne et fais un rechargement forcé (`Ctrl + F5`). Sur iPhone, ferme complètement la PWA puis rouvre-la avec une connexion internet.

## 4. Test fonctionnel obligatoire

1. Connecte-toi avec le compte responsable existant.
2. Ouvre **Administration → Livreurs → Ouvrir la gestion des livreurs**.
3. Crée un compte de test avec un pseudo inédit.
4. Déconnecte-toi et connecte-toi avec le pseudo du livreur.
5. Depuis l'administration, prépare une tournée avec une ou plusieurs commandes disponibles et affecte-la au livreur.
6. Depuis le compte livreur, démarre la tournée, confirme une livraison avec le montant encaissé, puis traite les autres arrêts.
7. Termine la tournée et soumets la clôture.
8. Depuis l'administration, vérifie la caisse et valide ou renvoie la clôture.
9. Teste le transfert de stock, le retour de stock, la modification du nom, la réinitialisation du mot de passe et la désactivation/réactivation.

## Limites à connaître

- La page de gestion dédiée et l'espace livreur utilisent le schéma multi-boutique transmis (`profiles`, `shop_members`, `delivery_routes`, `delivery_stops`, `inventory`).
- Le stock confié est transféré depuis `inventory` et peut être retourné. Il n'est pas encore déduit automatiquement à chaque livraison : les données de `order_items` présentes dans les instantanés de tournée n'exposent pas de lien `product_id` confirmé vers `products`.
- Le solde de caisse est la somme des écritures enregistrées. Il n'est fiable que si les encaissements, remises, dépenses et ajustements sont saisis.
- L'écran dédié suppose une seule boutique active pour le compte responsable et une seule boutique active pour le compte livreur. La sélection multi-boutique n'est pas incluse.
- Les autres anciens onglets du tableau de bord d'administration (catalogue, historique/calculateur et certains formulaires historiques) ne sont pas refactorisés dans ce paquet. La gestion des livreurs et des tournées est accessible via la page dédiée `drivers.html`.

Le paquet a passé les contrôles de syntaxe JavaScript et de présence des identifiants HTML. Les Edge Functions n'ont pas pu être compilées localement (Deno n'est pas installé dans l'environnement) et la migration n'a pas été exécutée sur la base distante. Les tests réels Supabase restent donc à effectuer après installation.
