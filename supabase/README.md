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
