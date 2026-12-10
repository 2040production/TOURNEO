# Supabase TOURNEO V3 — notes de compatibilité

Projet cible : `tourneo-v3` (`btrzviszmgqeirijyjaw`). Le frontend utilise la clé publishable dans `js/config.js`. La clé `service_role` reste exclusivement côté Edge Functions.

## IMPORTANT — schéma réel déjà en place

Le schéma existant est multi-boutique. Les comptes sont dans `profiles` (`pseudo`, `first_name`, `last_name`, `phone`), les rôles et activations sont dans `shop_members` (`shop_id`, `user_id`, `role`, `is_active`), et les livraisons utilisent `delivery_routes`, `delivery_stops`, `delivery_events`, `orders`, `order_items` et `inventory`.

**Ne pas appliquer** les migrations historiques suivantes à ce projet existant :
- `202612090001_initial_schema.sql`
- `202612090002_secure_workflows.sql`
- `202612100001_driver_usernames.sql`

Elles décrivent un ancien modèle avec `profiles.role`, `profiles.active`, `tours`, `stock_balances` et `username`, qui ne correspond pas à la base actuelle. Ne lance pas `supabase db push` depuis ce dossier sans avoir d'abord réconcilié l'historique des migrations distantes.

## Migration de gestion des livreurs

Appliquer manuellement, une seule fois, le fichier :

`migrations/202612100002_driver_management_actual_schema.sql`

Dans Supabase Dashboard → projet `tourneo-v3` → SQL Editor → New query, coller le contenu du fichier et exécuter. Cette migration est additive : elle ne remplace pas les tables métier existantes. Elle ajoute le stock individuel, les mouvements de stock, la caisse et les clôtures, ainsi que les RPC sécurisées pour les mouvements, les livraisons encaissées, les clôtures et la publication d'une tournée.

La migration remplace `perform_delivery_action` en conservant sa signature et ses contrôles, avec en plus l'activation du prochain arrêt après un arrêt livré ou signalé en problème.

## Déploiement des fonctions Edge

Depuis la racine du projet, après avoir vérifié le lien vers `tourneo-v3` :

```powershell
npx supabase functions deploy admin-create-driver
npx supabase functions deploy admin-manage-driver
```

Les fonctions utilisent les secrets Supabase standards `SUPABASE_URL`, `SUPABASE_ANON_KEY` et `SUPABASE_SERVICE_ROLE_KEY`. Ne jamais mettre la clé service_role dans le frontend.

## Création et gestion des livreurs

1. Un administrateur actif (`owner`, `admin` ou `manager`) ouvre `drivers.html` depuis le tableau de bord.
2. Il crée un livreur avec pseudo, nom et mot de passe provisoire.
3. L'Edge Function crée l'utilisateur Auth, met à jour `profiles` et ajoute une appartenance `shop_members` avec le rôle `driver` pour la boutique de l'administrateur.
4. Le livreur se connecte avec son pseudo et son mot de passe. Le pseudo est converti en adresse technique `pseudo@drivers.tourneo.invalid` pour Supabase Auth.
5. L'administrateur peut modifier le nom, réinitialiser le mot de passe et désactiver/réactiver l'appartenance du livreur à sa boutique.

Un compte administrateur rattaché à plusieurs boutiques est volontairement bloqué dans l'écran dédié : la sélection multi-boutique n'est pas encore implémentée dans cet écran.

## Tournées et livraisons

L'écran dédié appelle le RPC existant `create_delivery_route`, puis publie la tournée avec `admin_publish_delivery_route`. Les livraisons du livreur utilisent `perform_delivery_action`. La confirmation d'une livraison passe par `complete_driver_delivery`, qui exécute le changement de statut et l'écriture d'encaissement dans la même transaction.

Le livreur doit traiter les arrêts dans l'ordre. Après chaque arrêt livré ou signalé en problème, le prochain arrêt est activé automatiquement.

## Stock et limites connues

`inventory` reste le stock de la boutique. Les transferts vers le livreur et les retours à la boutique sont enregistrés dans `driver_stock_balances` et `driver_stock_movements`.

**Le stock confié n'est pas encore déduit automatiquement à la livraison.** Le modèle actuel des articles transmis dans `delivery_stops.address_snapshot` ne fournit pas de lien `product_id` confirmé vers `products`. Les transferts et retours sont suivis, mais l'automatisation de la consommation nécessite de relier les lignes de commande aux produits du catalogue. Ne pas considérer le stock affiché comme un inventaire automatiquement réconcilié avec les ventes.

## Caisse et clôtures

Les montants sont enregistrés en euros (comme `orders.total`). Une livraison confirmée demande au livreur le montant encaissé et l'enregistre dans `driver_cash_entries`. L'administrateur peut saisir une remise, une dépense, un remboursement ou un ajustement. Le solde théorique est la somme des écritures. Une clôture est possible une fois la tournée terminée ; l'administrateur peut ensuite l'approuver ou la renvoyer.

Le solde théorique ne remplace pas un comptage physique. Toute écriture oubliée rend le solde incomplet.

## Realtime

La migration ajoute les quatre nouvelles tables de stock et de caisse à `supabase_realtime`. Les pages admin/livreur s'abonnent aussi aux tables de tournées et d'étapes existantes. Realtime dépend toujours des autorisations RLS de l'utilisateur.

## Ordre de déploiement recommandé

1. Sauvegarder le projet local et vérifier le projet Supabase lié (`npx supabase projects list`).
2. Appliquer uniquement `202612100002_driver_management_actual_schema.sql` dans le SQL Editor de `tourneo-v3`.
3. Déployer les deux Edge Functions.
4. Publier les fichiers frontend sur GitHub Pages.
5. Tester avec un livreur de test : création, connexion pseudo, création/affectation de tournée, démarrage, livraison, encaissement, clôture, validation, désactivation/réactivation.

Aucun test réel n'est exécuté sur la base distante par la génération de ce paquet. Ne pas considérer le déploiement comme validé avant les tests ci-dessus.
