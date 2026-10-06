// Motif d'un trajet non realise par le chauffeur prevu (non effectue ou
// remplace). Ticket du 05/10/2026 "Comment alimenter le tableau en haut du
// Dashboard : causes des departs non realises" : la carte ne lisait que les
// courses au statut "incident", qui n'existe pas en base -> toujours 0. Sur
// 30 jours il y avait pourtant 17 trajets jamais partis et 834 remplaces, sans
// aucun motif enregistre nulle part.
//
// Le motif est desormais saisi au moment du remplacement (planning et appli
// coordinateur) dans courses.motif_non_realisation. A defaut, on reprend le
// type de l'incident declare par le chauffeur sur cette course.

export const MOTIFS_NON_REALISATION = [
  { value: 'absence_chauffeur', label: 'Absence chauffeur' },
  { value: 'panne', label: 'Vehicule en panne' },
  { value: 'accident', label: 'Accident' },
  { value: 'voie_bloquee', label: 'Voie bloquee / meteo' },
  { value: 'retard', label: 'Retard' },
  { value: 'autre', label: 'Autre' },
] as const;

export type MotifNonRealisation = typeof MOTIFS_NON_REALISATION[number]['value'];

export const MOTIF_NON_RENSEIGNE = 'non_renseigne';

export const MOTIF_COULEURS: Record<string, string> = {
  absence_chauffeur: 'bg-amber-500',
  panne: 'bg-red-500',
  accident: 'bg-rose-700',
  voie_bloquee: 'bg-sky-500',
  retard: 'bg-violet-500',
  autre: 'bg-gray-500',
  [MOTIF_NON_RENSEIGNE]: 'bg-gray-300',
};

export function libelleMotif(m: string | null | undefined): string {
  if (!m || m === MOTIF_NON_RENSEIGNE) return 'Motif non renseigne';
  return MOTIFS_NON_REALISATION.find(x => x.value === m)?.label || m;
}

/** Type d'incident declare par le chauffeur (table incidents) -> motif. */
export function motifDepuisIncident(type: string | null | undefined): MotifNonRealisation | null {
  switch (type) {
    case 'panne': return 'panne';
    case 'accident': return 'accident';
    case 'voie_bloquee':
    case 'meteo': return 'voie_bloquee';
    case 'retard': return 'retard';
    case null:
    case undefined:
    case '': return null;
    default: return 'autre';
  }
}
