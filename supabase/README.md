# Supabase TOURNEO V3

Ce dossier contient les migrations du projet Supabase indépendant `tourneo-v3`.

## Projet

- URL : `https://btrzviszmgqeirijyjaw.supabase.co`
- Clé navigateur : clé publishable stockée dans `js/config.js`
- La clé `service_role` et le mot de passe PostgreSQL ne doivent jamais être ajoutés au dépôt ni au frontend.

## Première migration

Appliquer `migrations/202612090001_initial_schema.sql` dans le SQL Editor du projet `tourneo-v3`.
Elle crée les tables métier, les contraintes initiales et la première couche RLS. Les livreurs
ont des droits de lecture limités à leurs données. Les mutations métier du livreur seront
ajoutées sous forme de RPC transactionnelles avant d'activer ces actions dans l'interface.
Désactiver l'inscription publique dans les réglages Auth; les comptes seront créés par
l'administrateur via le mécanisme serveur prévu à la phase Auth.

## Seconde migration métier

Après la migration initiale, appliquer `migrations/202612090002_secure_workflows.sql` une fois.
Elle convertit les montants en centimes entiers, ajoute l'historique des événements et les clés
d'idempotence, installe les RPC transactionnelles d'affectation, livraison, stock et clôture,
puis active les tables utiles dans Realtime. Les formulaires admin/livreur qui changent les données
ne doivent pas être utilisés avant son application.

## Premier administrateur

1. Créer un utilisateur dans **Authentication → Users** du projet `tourneo-v3`.
2. Dans le SQL Editor du même projet, remplacer l'UUID et le nom dans la requête ci-dessous,
   puis l'exécuter une seule fois :

```sql
insert into public.profiles (id, full_name, role, active)
values ('UUID_AUTH_USER', 'Nom administrateur', 'admin', true);
```

La table `profiles` ne crée pas de compte Auth et n'autorise pas un utilisateur à changer
son propre rôle. La création des livreurs sera réalisée par une Edge Function qui vérifie
le rôle de l'appelant avant de créer leur compte.

## Configuration des URL d'authentification

Dans **Authentication → URL Configuration**, définir l'URL de l'application comme **Site URL**.
Pour GitHub Pages, utiliser `https://2040production.github.io/TOURNEO/` et ajouter cette même
URL aux redirections autorisées. Le lien « Mot de passe oublié » revient à la racine du site, qui affiche le formulaire de création du mot de passe.
Pendant les essais locaux, ajouter aussi l'URL de ton serveur local, puis la retirer avant
la mise en production si elle n'est plus nécessaire.

## Accéder à l'administration

1. Créer l'utilisateur dans **Authentication → Users** avec son adresse e-mail et un mot de passe fort.
2. Copier son UUID depuis la fiche utilisateur.
3. Exécuter une seule fois la requête SQL de premier administrateur ci-dessus avec cet UUID.
4. Ouvrir l'application et se connecter avec cette adresse et ce mot de passe : le profil `admin`
   redirige automatiquement vers `admin.html`.

Si la création de l'utilisateur exige l'envoi d'un lien, terminer cette étape depuis le courriel
avant de créer le profil. Ne jamais coller une clé `service_role` dans les fichiers du site.

## État des fonctions

Le socle SQL, l'authentification, les écrans admin/livreur et les RPC de base sont fournis par
les deux migrations. La création d'utilisateurs livreurs directement depuis l'interface, le suivi
complet des stocks retournés dans les clôtures, le mode hors connexion et les tests multi-compte
restent à terminer. Le calculateur historique demeure local au navigateur.


## Création des comptes livreurs par pseudo (migration additionnelle)

Cette étape est indépendante des migrations métier précédentes et ne modifie pas les comptes déjà créés.

1. Appliquer `migrations/202612100001_driver_usernames.sql` dans le SQL Editor du projet `tourneo-v3`.
2. Déployer la fonction Edge `admin-create-driver` depuis le dossier `supabase/functions/admin-create-driver`.
3. Vérifier que les secrets standards `SUPABASE_URL`, `SUPABASE_ANON_KEY` et `SUPABASE_SERVICE_ROLE_KEY` sont configurés côté Edge Functions (Supabase les fournit normalement automatiquement).
4. Publier les fichiers frontend modifiés.
5. Depuis l'administration, ouvrir **Livreurs** et créer un compte avec pseudo, nom affiché et mot de passe provisoire (10 caractères minimum).

Le pseudo est converti en identifiant technique `pseudo@drivers.tourneo.invalid` pour utiliser Supabase Auth. Cette adresse n'est jamais affichée ni demandée au livreur. La connexion accepte désormais un pseudo ou une adresse e-mail : les comptes administrateurs existants continuent donc à se connecter avec leur e-mail.

La fonction vérifie le JWT de l'appelant puis son profil `admin` actif avant de créer l'utilisateur. La clé `service_role` reste exclusivement côté serveur. Si l'insertion du profil échoue, l'utilisateur Auth nouvellement créé est supprimé pour éviter un compte orphelin.


## Gestion avancée des livreurs

La fiche d'un livreur est accessible en cliquant sur **Ouvrir la fiche** dans l'onglet Livreurs. Elle affiche son stock, son solde théorique calculé à partir des écritures de caisse, ses commandes livrées et ses dernières clôtures. Le solde est fiable dans la mesure où tous les encaissements, remises, dépenses et ajustements sont saisis dans TOURNEO ; il ne constitue pas un comptage physique.

Pour activer les commandes de gestion du compte (modifier le nom, réinitialiser le mot de passe, activer/désactiver), déployer aussi la fonction Edge `admin-manage-driver` :

```powershell
npx supabase functions deploy admin-manage-driver
```

La fonction contrôle le JWT et le rôle administrateur côté serveur. La désactivation passe par `profiles.active = false` : l'accès est refusé par les contrôles d'accès de l'application et les politiques SQL. La réactivation remet `active = true`.
