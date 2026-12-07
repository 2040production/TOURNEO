# TOURNEO V2

Application web légère pour ajouter les commandes une par une et suivre les totaux d'une tournée en temps réel.

## Fichiers
- `index.html` : interface
- `css/style.css` : styles, popup de confirmation et adaptation mobile
- `js/auth.js` : écran de connexion temporaire
- `js/parser.js` : lecture des commandes
- `js/app.js` : cumul, suppression, archivage et export CSV

## Lancement
Ouvrir `index.html` avec Live Server dans VS Code.

Les données sont enregistrées dans le `localStorage` du navigateur utilisé. Elles ne sont pas synchronisées entre appareils.

## Connexion de démonstration
Mot de passe temporaire : `nemesis777`.
Il est défini dans `js/auth.js` dans la constante `TOURNEO_DEMO_PASSWORD`.
Cette vérification est côté navigateur et ne constitue pas une authentification sécurisée.
