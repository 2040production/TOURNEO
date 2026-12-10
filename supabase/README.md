# TOURNEO V3 — Supabase (schéma actuel)

Cette version conserve le schéma historique de TOURNEO : `profiles`, `products`, `tours`, `orders`, `order_items`, `stock_balances`, `stock_movements`, `cash_entries`, `tour_closures`, `audit_log`, `order_events` et `sync_actions`.

Les montants des tables métier sont stockés en centimes (`bigint`). Le frontend les convertit en euros pour l'affichage.

## Important : base existante

La base de données actuelle contient déjà les tables métier et les colonnes de montant en centimes. **Ne relance pas** les migrations suivantes sur cette base :

- `202612090001_initial_schema.sql` — crée les tables initiales ;
- `202612090002_secure_workflows.sql` — contient notamment les conversions des montants en centimes ;
- `202612090003_central_stock_receipts.sql` — à ne lancer que si la fonction `receive_central_stock` manque réellement.

Ne lance pas non plus de migration fondée sur `shop_members`, `delivery_routes`, `delivery_stops` ou `inventory` : ces tables ne font pas partie du schéma TOURNEO actuel.

## Réception séparée des commandes CALI29

La migration `migrations/202612100006_cali29_inbox.sql` crée une file d'administration distincte. Les commandes reçues depuis CALI29 ne sont pas créées dans `orders` et n'entrent donc pas dans les tournées, les stocks ou les mouvements financiers. Depuis l'onglet « Commandes CALI29 », l'administrateur peut copier le récapitulatif puis marquer la commande après l'avoir ressaisie dans TOURNEO.

Sur la base existante, applique uniquement cette nouvelle migration dans Supabase → SQL Editor → New query, en copiant son contenu complet. La fonction Edge `import-cali29-order` existante continue d'appeler `receive_cali29_order`; après migration, elle alimente la file dédiée. Garde le secret `CALI29_WEBHOOK_TOKEN` configuré sur TOURNEO et `TOURNEO_WEBHOOK_TOKEN` configuré sur CALI29 identiques.

## Suivi de la rémunération livreur

Applique une seule fois `migrations/202612100007_driver_payroll_ledger.sql` dans le SQL Editor. Chaque période suit le cycle du livreur ; la période du 22/11/2026 au 22/12/2026 est déjà inscrite pour le pseudo `green` : 2 000 € dus et 1 040 € déjà versés, soit 960 € restants. La période suivante s'ouvre le 23/12. Pour les autres livreurs, configure le salaire et la date de début depuis leur fiche d'administration.

L'administrateur peut ajouter une prime au dû ou enregistrer un paiement. Un paiement réduit le dû et le solde de caisse du livreur ; il est refusé si l'un des deux soldes est insuffisant. Le livreur ne dispose que de la consultation de son propre récapitulatif et de ses mouvements de rémunération.

Les périodes se succèdent à partir de la date d'ancrage : 22/11–22/12, puis 23/12–23/01. Les nouveaux profils livreurs reçoivent le salaire par période de 2 000 € par défaut ; règle la date exacte depuis la fiche admin si la date de démarrage réelle diffère. Pour les livreurs déjà présents, définis leur salaire et leur date de cycle dans leur fiche avant d'enregistrer un paiement ou une prime.

## Ajouter les pseudos livreurs

Le schéma actuel de `profiles` ne contient pas encore la colonne `username`. C'est le seul ajout SQL requis pour la connexion par pseudo :

1. Ouvre Supabase → SQL Editor → New query.
2. Copie le contenu de `migrations/202612100001_driver_usernames.sql`.
3. Exécute-le une seule fois.

Cette migration ajoute une colonne nullable, un index unique insensible à la casse et une contrainte de format. Les comptes existants ne sont pas modifiés.

## Déployer les fonctions Edge

Depuis le dossier racine du dépôt TOURNEO, déploie les deux fonctions fournies dans ce projet :

```powershell
npx supabase functions deploy admin-create-driver
npx supabase functions deploy admin-manage-driver
```

Elles sont prévues pour le schéma actuel : `profiles(id, full_name, role, active, username)` et `audit_log`. Elles vérifient le JWT et le rôle `admin` côté serveur. La clé `service_role` reste côté serveur et ne doit jamais être ajoutée au frontend.

## Comptes

- Les administrateurs continuent à se connecter avec leur adresse e-mail.
- Les livreurs se connectent avec leur pseudo et leur mot de passe.
- Le pseudo est converti en adresse technique `pseudo@drivers.tourneo.invalid` pour Supabase Auth.
- La création d'un livreur se fait depuis l'onglet Livreurs de l'administration.

Désactive l'inscription publique dans Supabase Auth. Crée le premier compte administrateur dans Authentication → Users, puis ajoute son profil `admin` dans `public.profiles` si ce n'est pas déjà fait.

## Contrôles avant utilisation

Vérifie que les fonctions RPC suivantes existent dans Supabase : `create_tour`, `start_tour`, `create_order_with_items`, `assign_order`, `cancel_order`, `record_order_outcome`, `restock_driver`, `return_driver_stock`, `submit_tour_closure` et `review_tour_closure`.

Elles sont définies dans `202612090002_secure_workflows.sql`. Ne réexécute pas ce fichier sur la base existante sans audit préalable, car il contient des `ALTER COLUMN ... TYPE bigint` qui ne sont pas destinés à être rejoués sur les colonnes déjà en `bigint`.
