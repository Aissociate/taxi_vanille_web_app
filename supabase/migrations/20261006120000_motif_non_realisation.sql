-- Motif d'un trajet non realise par le chauffeur prevu (remplace ou jamais
-- parti). Ticket du 05/10/2026 "causes des departs non realises" : aucun motif
-- n'etait enregistre, la carte du tableau de bord restait a 0.
-- Saisi dans la fenetre "Remplacer" du planning et de l'appli coordinateur.

alter table public.courses
  add column if not exists motif_non_realisation text;

alter table public.courses
  drop constraint if exists courses_motif_non_realisation_check;

alter table public.courses
  add constraint courses_motif_non_realisation_check
  check (motif_non_realisation is null or motif_non_realisation in
    ('absence_chauffeur', 'panne', 'accident', 'voie_bloquee', 'retard', 'autre'));

comment on column public.courses.motif_non_realisation is
  'Motif du remplacement / de la non realisation : absence_chauffeur, panne, accident, voie_bloquee, retard, autre.';
