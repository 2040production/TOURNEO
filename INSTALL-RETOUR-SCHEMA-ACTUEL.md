# TOURNEO — retour au schéma Supabase actuel

Ce paquet restaure les fichiers frontend et Edge Functions compatibles avec les tables historiques TOURNEO. Il ne contient aucune migration multi-boutique.

## 1. Remplacer les fichiers du projet

1. Fais une copie de sauvegarde du dossier TOURNEO actuel.
2. Décompresse ce ZIP dans ton dossier de travail.
3. Remplace les fichiers du projet par ceux du dossier `TOURNEO` extrait.
4. Si Windows demande s'il faut remplacer les fichiers existants, accepte.
5. Ne supprime pas le dossier `.git` de ton projet local : ce ZIP ne contient volontairement pas `.git`.

## 2. Ajouter la colonne pseudo dans Supabase

Dans Supabase → SQL Editor, exécute uniquement :

`supabase/migrations/202612100001_driver_usernames.sql`

Ne relance pas `202612090001_initial_schema.sql` ni `202612090002_secure_workflows.sql` sur la base existante. Les tables existent déjà et les montants sont déjà stockés en centimes.

## 3. Redéployer les fonctions Edge compatibles

Dans PowerShell, depuis le dossier racine TOURNEO :

```powershell
npx supabase functions deploy admin-create-driver
npx supabase functions deploy admin-manage-driver
```

Si la CLI demande de lier le projet, utilise le projet Supabase TOURNEO existant (ne crée pas un nouveau projet).

## 4. Publier le site

Publie les fichiers restaurés sur GitHub Pages comme d'habitude. Le nom du cache PWA a été changé pour forcer le navigateur à recharger les fichiers.

## 5. Tester dans cet ordre

1. Connexion administrateur avec l'adresse e-mail existante.
2. Ouverture de l'onglet Livreurs.
3. Création d'un compte livreur avec pseudo.
4. Déconnexion puis connexion avec le pseudo du livreur.
5. Création d'une tournée et affectation d'une commande.
6. Démarrage de la tournée et test d'une livraison.
7. Vérification du stock, de la caisse et de la clôture dans l'administration.

Si une étape échoue, arrête les tests et transmets le message d'erreur exact. Ne lance pas d'autres migrations au hasard.

## Important

Ce paquet est aligné sur le schéma historique identifié dans l'export des colonnes : `profiles`, `products`, `tours`, `orders`, `order_items`, `stock_balances`, `stock_movements`, `cash_entries`, `tour_closures`, `audit_log`, `order_events`, `sync_actions`.

Il ne doit pas être mélangé avec les fichiers multi-boutiques précédemment fournis (`shop_members`, `delivery_routes`, `delivery_stops`, `inventory`).
