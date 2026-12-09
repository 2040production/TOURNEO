-- TOURNEO V3: identifiant pseudo pour les comptes livreurs.
-- Migration additive : ne modifie ni les comptes existants ni les rôles.
alter table public.profiles
  add column if not exists username text;

create unique index if not exists profiles_username_lower_uidx
  on public.profiles (lower(username))
  where username is not null;

alter table public.profiles
  add constraint profiles_username_format_check
  check (username is null or username ~ '^[a-z0-9._-]{3,30}$');

comment on column public.profiles.username is
  'Pseudo de connexion des livreurs; unique sans distinction de casse.';
