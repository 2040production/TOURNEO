# Synchronisation CALI29 → TOURNEO

## Secrets de la fonction TOURNEO `sync-cali29-status`

- `CALI29_STATUS_SYNC_URL`: URL publique de `tourneo-status-sync` sur le projet Supabase CALI29.
- `CALI29_STATUS_SYNC_TOKEN`: secret aléatoire partagé. Le même secret doit être défini sur CALI29 sous `TOURNEO_STATUS_SYNC_TOKEN`.
- `CALI29_STATUS_SYNC_API_KEY`: clé publishable/anon du projet CALI29, utilisée uniquement comme clé d’accès à la passerelle Edge.

La clé service role de CALI29 ne doit jamais être copiée dans TOURNEO ni dans le navigateur. Les statuts sont livrés par une file outbox idempotente et conservés jusqu’à l’accusé de réception.

## Ordre de déploiement

1. Appliquer la migration `202612110003_tourneo_order_authority.sql` sur CALI29.
2. Déployer la fonction CALI29 `tourneo-status-sync` avec la vérification JWT désactivée (la fonction vérifie le secret partagé dédié).
3. Appliquer `202612110004_cali29_dispatch_workflow.sql` sur TOURNEO après les migrations précédentes.
4. Déployer `sync-cali29-status` sur TOURNEO avec la vérification JWT activée.
5. Régler les trois secrets TOURNEO ci-dessus. L’admin TOURNEO reprend les événements non acquittés à l’ouverture puis périodiquement tant que l’admin est connecté.

Les anciennes lignes CALI29 déjà reliées à une commande TOURNEO sont conservées et réutilisées. Les nouvelles commandes créent leur commande opérationnelle à la première affectation.
