-- TOURNEO V3 - Ajout des pseudos de connexion des livreurs.
-- Migration additive compatible avec le schéma historique TOURNEO.
-- Ne modifie aucune donnée existante et peut être rejouée sans erreur.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username text;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_lower_uidx
  ON public.profiles (lower(username))
  WHERE username IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'profiles_username_format_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_username_format_check
      CHECK (username IS NULL OR username ~ '^[a-z0-9._-]{3,30}$');
  END IF;
END $$;

COMMENT ON COLUMN public.profiles.username IS
  'Pseudo de connexion des livreurs; unique sans distinction de casse.';
