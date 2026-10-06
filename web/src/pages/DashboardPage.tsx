import { useEffect, useState, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import { downloadSpreadsheet, type CellValue } from '../lib/spreadsheetExport';
import { StatsGraphiques } from '../components/StatsGraphiques';
import { ControleDepartsGPS } from '../components/ControleDepartsGPS';
import { compterTrajets, etatTrajet } from '../lib/statutCourse';
import { MOTIF_COULEURS, MOTIF_NON_RENSEIGNE, libelleMotif, motifDepuisIncident } from '../lib/motifNonRealisation';
import { chargerTout, chargerCorrections, appliquerCorrections, dureeExecution, dureeValide, type ExecutionTrajet } from '../lib/dashboardData';
import { AlertTriangle, Volume2, RefreshCw, X, Download, TrendingUp, TrendingDown, ChevronLeft, ChevronRight } from 'lucide-react';

type PeriodMode = 'jour' | 'semaine' | 'mois';

interface CourseRow {
  id: string;
  date_heure: string;
  statut_realisation: string;
  statut: string;
  statut_planification: string | null;
  chauffeur_id: string | null;
  montant: number;
  duree_minutes: number | null;
  notes: string;
  ligne_id: string | null;
  // Colonnes utilisees par les graphiques CADEMA (sens du trajet, usagers).
  depart?: string | null;
  passagers_depart?: number | null;
  passagers_arrivee?: number | null;
  motif_non_realisation?: string | null;
}

interface ChauffeurRow {
  id: string;
  code: string;
  nom: string;
  prenom: string;
  ligne_id: string | null;
}

interface LigneRow {
  id: string;
  nom: string;
  code: string;
}

interface Incident {
  id: string;
  date_heure: string;
  chauffeur_id: string;
  notes: string;
}

export function DashboardPage() {
  const [period, setPeriod] = useState<PeriodMode>('semaine');
  // Date d'ancrage : le tableau de bord n'etait figé que sur la periode EN COURS.
  // On peut desormais reculer d'un jour / d'une semaine / d'un mois pour
  // comparer deux periodes passees.
  const [anchor, setAnchor] = useState<Date>(new Date());
  const [courses, setCourses] = useState<CourseRow[]>([]);
  const [prevCourses, setPrevCourses] = useState<CourseRow[]>([]);
  const [chauffeurs, setChauffeurs] = useState<ChauffeurRow[]>([]);
  const [lignes, setLignes] = useState<LigneRow[]>([]);
  const [selectedLigne, setSelectedLigne] = useState<string>('all');
  const [incidents, setIncidents] = useState<Incident[]>([]);
  // Type de l'incident declare par le chauffeur, par course (repli du motif).
  const [incidentParCourse, setIncidentParCourse] = useState<Map<string, string>>(new Map());
  // Executions de l'appli chauffeur, corrections "Stats par ligne" appliquees.
  const [executions, setExecutions] = useState<ExecutionTrajet[]>([]);
  const [exclus, setExclus] = useState<Set<string>>(new Set());
  const [tarifPlages, setTarifPlages] = useState<Array<{ type_jour: string; heure_debut: string; heure_fin: string; tarif: number; ligne_id: string | null }>>([]);
  const [showBanner, setShowBanner] = useState(true);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const now = new Date();

  const { periodStart, periodEnd, prevStart, prevEnd, periodLabel } = useMemo(() => {
    const today = anchor;
    let ps: Date, pe: Date, prvS: Date, prvE: Date, label: string;

    if (period === 'jour') {
      ps = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      pe = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59);
      prvS = new Date(ps.getTime() - 86400000);
      prvE = new Date(pe.getTime() - 86400000);
      label = today.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Indian/Mayotte' });
    } else if (period === 'semaine') {
      const day = today.getDay() || 7;
      ps = new Date(today.getFullYear(), today.getMonth(), today.getDate() - day + 1);
      pe = new Date(ps.getFullYear(), ps.getMonth(), ps.getDate() + 6, 23, 59, 59);
      prvS = new Date(ps.getTime() - 7 * 86400000);
      prvE = new Date(pe.getTime() - 7 * 86400000);
      const weekNum = Math.ceil(((today.getTime() - new Date(today.getFullYear(), 0, 1).getTime()) / 86400000 + new Date(today.getFullYear(), 0, 1).getDay() + 1) / 7);
      label = `Semaine ${weekNum}`;
    } else {
      ps = new Date(today.getFullYear(), today.getMonth(), 1);
      pe = new Date(today.getFullYear(), today.getMonth() + 1, 0, 23, 59, 59);
      prvS = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      prvE = new Date(today.getFullYear(), today.getMonth(), 0, 23, 59, 59);
      label = today.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'Indian/Mayotte' });
    }
    return { periodStart: ps, periodEnd: pe, prevStart: prvS, prevEnd: prvE, periodLabel: label };
  }, [period, anchor]);

  // Deplacement de la periode : un jour, une semaine ou un mois a la fois.
  function decalerPeriode(sens: number) {
    setAnchor(prev => {
      const d = new Date(prev);
      if (period === 'jour') d.setDate(d.getDate() + sens);
      else if (period === 'semaine') d.setDate(d.getDate() + sens * 7);
      else d.setMonth(d.getMonth() + sens);
      return d;
    });
  }
  const estPeriodeCourante = (() => {
    const n = new Date();
    if (period === 'jour') return anchor.toDateString() === n.toDateString();
    if (period === 'mois') return anchor.getFullYear() === n.getFullYear() && anchor.getMonth() === n.getMonth();
    return periodStart <= n && n <= periodEnd;
  })();

  useEffect(() => {
    loadData();
  }, [periodStart, periodEnd]);

  async function loadData() {
    setLoading(true);
    setFetchError(null);
    try {
      const cols = 'id, date_heure, statut_realisation, statut, statut_planification, chauffeur_id, montant, duree_minutes, notes, ligne_id, depart, passagers_depart, passagers_arrivee, motif_non_realisation';
      // Tout est pagine : une semaine toutes lignes depasse les 1000 lignes que
      // Supabase renvoie au maximum, et la coupe se faisait sans aucune erreur.
      const [coursesData, prevData, chRes, lRes, incRes, execData, tpRes, corrections, incCoursesRes] = await Promise.all([
        chargerTout<CourseRow>((from, to) => supabase.from('courses').select(cols)
          .gte('date_heure', periodStart.toISOString())
          .lte('date_heure', periodEnd.toISOString())
          .order('date_heure').order('id')
          .range(from, to)),
        chargerTout<CourseRow>((from, to) => supabase.from('courses').select(cols)
          .gte('date_heure', prevStart.toISOString())
          .lte('date_heure', prevEnd.toISOString())
          .order('date_heure').order('id')
          .range(from, to)),
        supabase.from('chauffeurs').select('id, code, nom, prenom, ligne_id').eq('statut', 'actif'),
        supabase.from('lignes').select('id, nom, code, depart').eq('active', true),
        supabase.from('courses')
          .select('id, date_heure, chauffeur_id, notes')
          .eq('statut_realisation', 'incident')
          .gte('date_heure', new Date(now.getTime() - 30 * 86400000).toISOString())
          .order('date_heure', { ascending: false }),
        chargerTout<ExecutionTrajet>((from, to) => supabase.from('course_executions')
          .select('course_id, heure_debut, heure_fin')
          .gte('heure_debut', periodStart.toISOString())
          .lte('heure_debut', periodEnd.toISOString())
          .order('heure_debut').order('id')
          .range(from, to)),
        supabase.from('tarif_plages').select('type_jour, heure_debut, heure_fin, tarif, ligne_id'),
        chargerCorrections(periodStart.toISOString(), periodEnd.toISOString()),
        // Incidents declares dans l'appli chauffeur sur les courses de la periode
        // (un jour de marge : l'incident peut etre declare avant le depart).
        supabase.from('incidents').select('course_id, type')
          .not('course_id', 'is', null)
          .gte('created_at', new Date(periodStart.getTime() - 86400000).toISOString())
          .lte('created_at', new Date(periodEnd.getTime() + 86400000).toISOString()),
      ]);

      if ([chRes, lRes, incRes, tpRes].some(r => r.error)) {
        setFetchError('Erreur de chargement des donnees depuis le serveur.');
      }

      const corr = appliquerCorrections(coursesData, execData, corrections);
      setCourses(corr.courses);
      setPrevCourses(prevData);
      setChauffeurs(chRes.data || []);
      setLignes(lRes.data || []);
      setIncidents(incRes.data || []);
      setExecutions(corr.executions);
      setExclus(corr.exclus);
      setTarifPlages(tpRes.data || []);
      const parCourse = new Map<string, string>();
      ((incCoursesRes.data as { course_id: string; type: string }[] | null) || [])
        .forEach(i => { if (!parCourse.has(i.course_id)) parCourse.set(i.course_id, i.type); });
      setIncidentParCourse(parCourse);
    } catch (err) {
      console.error('Dashboard load error:', err);
      setFetchError('Impossible de charger les donnees. Verifiez votre connexion.');
    } finally {
      setLoading(false);
    }
  }

  const filteredCourses = useMemo(() => {
    if (selectedLigne === 'all') return courses;
    return courses.filter(c => c.ligne_id === selectedLigne);
  }, [courses, selectedLigne]);

  const filteredPrevCourses = useMemo(() => {
    if (selectedLigne === 'all') return prevCourses;
    return prevCourses.filter(c => c.ligne_id === selectedLigne);
  }, [prevCourses, selectedLigne]);

  // CA d'une course = montant saisi si > 0, sinon le tarif de la plage horaire
  // correspondante (regle metier, alignee sur ChauffeurDetail). Sans ce repli, la
  // plupart des courses (tarifees par plage, montant=0) donnaient un CA quasi nul.
  const tarifForCourse = useMemo(() => {
    const toMin = (hhmm: string) => { const [h, mi] = (hhmm || '00:00').split(':').map(Number); return (h || 0) * 60 + (mi || 0); };
    return (c: CourseRow): number => {
      if (c.montant && c.montant > 0) return c.montant;
      const d = new Date(c.date_heure);
      if (isNaN(d.getTime())) return 0;
      const dow = d.getDay();
      const typeJour = dow === 6 ? 'samedi' : dow === 0 ? 'dimanche' : 'lun_ven';
      const minutes = d.getHours() * 60 + d.getMinutes();
      const matches = (p: { type_jour: string; heure_debut: string; heure_fin: string }) => {
        if (p.type_jour !== typeJour) return false;
        const start = toMin(p.heure_debut), end = toMin(p.heure_fin);
        return start <= end ? (minutes >= start && minutes < end) : (minutes >= start || minutes < end);
      };
      const plage = tarifPlages.find(p => matches(p) && p.ligne_id === c.ligne_id)
        || tarifPlages.find(p => matches(p) && !p.ligne_id);
      return parseFloat(String(plage?.tarif ?? 0)) || 0;
    };
  }, [tarifPlages]);

  const coursesRealisees = filteredCourses.filter(c => c.statut_realisation === 'termine');
  const prevCoursesRealisees = filteredPrevCourses.filter(c => c.statut_realisation === 'termine');
  // Definitions communes a toute l'application (lib/statutCourse) : un trajet
  // REMPLACE a bien ete assure par le remplacant, il n'est pas "non effectue".
  // Compter les remplaces ici affichait 19 trajets manquants sur la L4 le 04/09
  // alors qu'il n'y en avait qu'un seul.
  const comptes = compterTrajets(filteredCourses);

  const ca = coursesRealisees.reduce((s, c) => s + tarifForCourse(c), 0);
  const prevCa = prevCoursesRealisees.reduce((s, c) => s + tarifForCourse(c), 0);
  const caVariation = prevCa > 0 ? ((ca - prevCa) / prevCa * 100) : 0;

  const nbCoursesRealisees = coursesRealisees.length;
  const prevNbCourses = prevCoursesRealisees.length;

  // Ponctualite = retard REEL au depart (heure_debut d'execution vs heure planifiee),
  // et non la duree du trajet (duree_minutes) qui donnait ~0% en permanence.
  const SEUIL_RETARD = 10;
  // Executions des seuls trajets affiches : la ligne choisie s'applique aussi
  // aux durees et a la ponctualite (elles portaient sur toutes les lignes).
  const executionsFiltrees = useMemo(() => {
    const ids = new Set(filteredCourses.map(c => c.id));
    return executions.filter(e => ids.has(e.course_id));
  }, [executions, filteredCourses]);
  const execByCourse = useMemo(() => {
    const m = new Map<string, string>();
    executionsFiltrees.forEach(e => { if (e.heure_debut && !m.has(e.course_id)) m.set(e.course_id, e.heure_debut); });
    return m;
  }, [executionsFiltrees]);
  const coursesAvecDepart = coursesRealisees.filter(c => execByCourse.has(c.id));
  const retards = coursesAvecDepart.filter(c => {
    const debut = new Date(execByCourse.get(c.id)!).getTime();
    const prevu = new Date(c.date_heure).getTime();
    return (debut - prevu) / 60000 > SEUIL_RETARD;
  });
  const ponctualite = coursesAvecDepart.length > 0 ? ((coursesAvecDepart.length - retards.length) / coursesAvecDepart.length * 100) : -1;

  const incidentsOuverts = incidents.filter(c => {
    const d = new Date(c.date_heure);
    return d >= periodStart && d <= periodEnd;
  });

  const caParJour = useMemo(() => {
    const days = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
    const map: Record<string, number> = {};
    days.forEach(d => { map[d] = 0; });
    coursesRealisees.forEach(c => {
      const dt = new Date(c.date_heure);
      const dayIdx = (dt.getDay() + 6) % 7;
      map[days[dayIdx]] += tarifForCourse(c);
    });
    return days.map(d => ({ jour: d, montant: map[d] }));
  }, [coursesRealisees, tarifForCourse]);

  // Donnees du graphique CA. En mode "Jour" on decoupe par heure (le titre
  // annoncait deja "Heures" mais l'agregation restait par jour de semaine).
  const chartData = useMemo<{ label: string; montant: number }[]>(() => {
    if (period === 'jour') {
      const map: Record<number, number> = {};
      coursesRealisees.forEach(c => {
        const h = new Date(c.date_heure).getHours();
        map[h] = (map[h] || 0) + tarifForCourse(c);
      });
      const heures = Object.keys(map).map(Number);
      let startH = 6;
      let endH = 20;
      if (heures.length > 0) {
        startH = Math.min(startH, ...heures);
        endH = Math.max(endH, ...heures);
      }
      const arr: { label: string; montant: number }[] = [];
      for (let h = startH; h <= endH; h++) arr.push({ label: `${h}h`, montant: map[h] || 0 });
      return arr;
    }
    if (period === 'mois') {
      // Sur un mois, un point par date (les lundis du mois etaient cumules).
      const map = new Map<number, number>();
      coursesRealisees.forEach(c => {
        const j = new Date(c.date_heure).getDate();
        map.set(j, (map.get(j) || 0) + tarifForCourse(c));
      });
      const nbJours = new Date(periodStart.getFullYear(), periodStart.getMonth() + 1, 0).getDate();
      return Array.from({ length: nbJours }, (_, i) => ({ label: String(i + 1), montant: map.get(i + 1) || 0 }));
    }
    return caParJour.map(d => ({ label: d.jour, montant: d.montant }));
  }, [period, coursesRealisees, caParJour, tarifForCourse, periodStart]);

  const maxCa = Math.max(...chartData.map(d => d.montant), 1);

  // Trajets non realises par le chauffeur prevu (jamais partis ou remplaces)
  // sur la periode et la ligne affichees, avec leur motif : celui saisi au
  // remplacement, sinon le type d'incident declare sur la course. La carte ne
  // lisait que les courses au statut "incident", qui n'existe pas : toujours 0.
  const motifDe = useMemo(() => (c: CourseRow): string =>
    c.motif_non_realisation || motifDepuisIncident(incidentParCourse.get(c.id)) || MOTIF_NON_RENSEIGNE,
  [incidentParCourse]);
  const coursesNonRealisees = useMemo(() => filteredCourses.filter(c => {
    const e = etatTrajet(c);
    return e === 'non_effectue' || e === 'remplace';
  }), [filteredCourses]);
  const causesNonRealises = useMemo(() => {
    const m = new Map<string, number>();
    coursesNonRealisees.forEach(c => { const k = motifDe(c); m.set(k, (m.get(k) || 0) + 1); });
    return [...m.entries()].sort((a, b) =>
      (Number(a[0] === MOTIF_NON_RENSEIGNE) - Number(b[0] === MOTIF_NON_RENSEIGNE)) || (b[1] - a[1]));
  }, [coursesNonRealisees, motifDe]);
  const totalNonEff = coursesNonRealisees.length;
  const causeMax = causesNonRealises.find(([k]) => k !== MOTIF_NON_RENSEIGNE);

  // Tableau par chauffeur (ticket du 05/10 "faire un tableau des trajets non
  // effectues par chauffeur") : memes compteurs que le planning et le recap,
  // tous les chauffeurs de la periode, y compris ceux qui n'ont fait que des
  // remplacements.
  const tableauChauffeurs = useMemo(() => {
    const parCh = new Map<string, CourseRow[]>();
    filteredCourses.forEach(c => {
      if (!c.chauffeur_id) return;
      const l = parCh.get(c.chauffeur_id) || [];
      l.push(c);
      parCh.set(c.chauffeur_id, l);
    });
    return [...parCh.entries()].map(([id, cs]) => {
      const st = compterTrajets(cs);
      const motifs = new Map<string, number>();
      cs.forEach(c => {
        const e = etatTrajet(c);
        if (e !== 'non_effectue' && e !== 'remplace') return;
        const k = motifDe(c);
        if (k !== MOTIF_NON_RENSEIGNE) motifs.set(k, (motifs.get(k) || 0) + 1);
      });
      const motifPrincipal = [...motifs.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
      return { id, chauffeur: chauffeurs.find(ch => ch.id === id), st, motifPrincipal };
    })
      .filter(r => r.st.planifies > 0 || r.st.remplacements > 0)
      .sort((a, b) => (b.st.nonEffectuesOuRemplaces - a.st.nonEffectuesOuRemplaces) || (b.st.planifies - a.st.planifies));
  }, [filteredCourses, chauffeurs, motifDe]);

  const trajetsTheoriques = filteredCourses.length;
  const tauxRealisation = trajetsTheoriques > 0 ? (nbCoursesRealisees / trajetsTheoriques * 100) : 0;
  const nbJoursPeriode = Math.max(1, Math.ceil((periodEnd.getTime() - periodStart.getTime()) / 86400000));
  const voyMoyenParJour = nbJoursPeriode > 0 ? nbCoursesRealisees / nbJoursPeriode : 0;

  // Passagers saisis dans l'appli chauffeur (cumul des arrets, porte par la
  // course), sur la ligne affichee et corrections comprises.
  const coursesPassagers = filteredCourses.filter(c => !exclus.has(c.id));
  const totalMontants = coursesPassagers.reduce((s, c) => s + (c.passagers_depart || 0), 0);
  const totalDescendants = coursesPassagers.reduce((s, c) => s + (c.passagers_arrivee || 0), 0);
  // Duree moyenne : les executions aberrantes (demarrage et cloture d'un meme
  // geste, ou trajet jamais cloture pendant des heures) sont ecartees.
  const durees = executionsFiltrees.map(dureeExecution).filter((d): d is number => d !== null);
  const dureesValides = durees.filter(dureeValide);
  const avgRealDuration = dureesValides.length > 0
    ? dureesValides.reduce((s, d) => s + d, 0) / dureesValides.length
    : -1;
  const nbDureesEcartees = durees.length - dureesValides.length;

  // Export du tableau de bord : le bouton "Exporter" n'avait aucune action.
  // On sort ce qui est affiche a l'ecran, pour la periode affichee.
  function exporterTableauDeBord() {
    const nf = (n: number) => Math.round(n * 100) / 100;
    const synthese: CellValue[][] = [
      ['Tableau de bord', periodLabel],
      ['Periode', `${periodStart.toLocaleDateString('fr-FR')} au ${periodEnd.toLocaleDateString('fr-FR')}`],
      ['Ligne', selectedLigne === 'all' ? 'Toutes' : (lignes.find(l => l.id === selectedLigne)?.nom || selectedLigne)],
      [],
      ['Indicateur', 'Valeur'],
      ['Chiffre d affaires (EUR)', nf(ca)],
      ['Courses realisees', nbCoursesRealisees],
      ['Trajets theoriques', trajetsTheoriques],
      ['Taux de realisation (%)', nf(tauxRealisation)],
      ['Ponctualite (%)', ponctualite >= 0 ? nf(ponctualite) : ''],
      [`Retards de plus de ${SEUIL_RETARD} min`, retards.length],
      ['Incidents ouverts', incidentsOuverts.length],
      ['Courses par jour', nf(voyMoyenParJour)],
      ['Duree moyenne reelle (min)', avgRealDuration >= 0 ? nf(avgRealDuration) : ''],
      ['Passagers montes', totalMontants],
      ['Passagers descendus', totalDescendants],
    ];
    const evolution: CellValue[][] = [
      [period === 'jour' ? 'Heure' : 'Jour', 'Chiffre d affaires (EUR)'],
      ...chartData.map(d => [d.label, nf(d.montant)] as CellValue[]),
    ];
    const parChauffeur: CellValue[][] = [
      ['Chauffeur', 'Planifies', 'Non effectues', 'Remplaces', '% non effectues ou remplaces', 'Remplacements', 'Effectues', 'Motif principal'],
      ...tableauChauffeurs.map(t => [
        t.chauffeur ? `${t.chauffeur.code} ${t.chauffeur.nom} ${t.chauffeur.prenom}`.trim() : 'Chauffeur inactif',
        t.st.planifies, t.st.nonEffectues, t.st.remplaces,
        t.st.planifies > 0 ? nf(t.st.tauxNonEffectues) : '',
        t.st.remplacements, t.st.effectues,
        t.st.nonEffectuesOuRemplaces > 0 ? libelleMotif(t.motifPrincipal) : '',
      ] as CellValue[]),
    ];
    const causes: CellValue[][] = [
      ['Motif', 'Trajets non effectues ou remplaces'],
      ...causesNonRealises.map(([m, n]) => [libelleMotif(m), n] as CellValue[]),
    ];
    downloadSpreadsheet(`Tableau_de_bord_${periodLabel.replace(/[^\w-]+/g, '_')}`, [
      { name: 'Synthese', rows: synthese },
      { name: 'Evolution', rows: evolution },
      { name: 'Par chauffeur', rows: parChauffeur },
      { name: 'Causes', rows: causes },
    ]);
  }

  const latestIncident = incidents[0];
  const latestIncidentChauffeur = latestIncident ? chauffeurs.find(c => c.id === latestIncident.chauffeur_id) : null;

  const periodSuffix = period === 'jour' ? 'J-1' : period === 'semaine' ? 'S-1' : 'M-1';
  const ligneLabel = selectedLigne === 'all' ? 'Toutes lignes' : lignes.find(l => l.id === selectedLigne)?.code || '';

  return (
    <div className="space-y-6 max-w-[1400px]">
      {/* Incident Banner */}
      {showBanner && latestIncident && (
        <div className="animate-slide-up bg-white border border-red-100 rounded-xl px-5 py-3.5 flex items-center gap-4 shadow-card">
          <div className="flex items-center gap-2.5">
            <span className="flex items-center gap-1.5 bg-red-50 text-red-600 text-[10px] font-bold px-2.5 py-1 rounded-md uppercase tracking-wide">
              <AlertTriangle className="w-3 h-3" />
              Incident
            </span>
            <span className="text-sm font-semibold text-gray-900">
              {latestIncidentChauffeur ? `${latestIncidentChauffeur.code} - ${latestIncidentChauffeur.nom} ${latestIncidentChauffeur.prenom}` : 'Chauffeur inconnu'}
            </span>
            <span className="text-xs text-gray-400">
              {new Date(latestIncident.date_heure).toLocaleString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Mayotte' })}
            </span>
          </div>
          <p className="text-sm text-gray-500 flex-1 truncate">{latestIncident.notes || 'Incident signale'}</p>
          <div className="flex items-center gap-2 shrink-0">
            <button className="btn-secondary !py-1.5 !px-3 !text-xs flex items-center gap-1.5">
              <Volume2 className="w-3.5 h-3.5" /> Ecouter
            </button>
            <button className="flex items-center gap-1.5 px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-medium transition-all duration-200">
              <RefreshCw className="w-3.5 h-3.5" /> Remplacer
            </button>
            <button onClick={() => setShowBanner(false)} className="p-1.5 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition-colors">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex items-end justify-between">
        <div>
          <p className="section-label">{periodLabel}</p>
          <h1 className="page-title mt-1">Tableau de bord</h1>
        </div>
        <div className="flex items-center gap-2">
          {/* Navigation dans le temps : comparer une semaine a la precedente,
              ou revenir sur un mois clos. */}
          <div className="flex items-center bg-white rounded-lg border border-gray-200">
            <button onClick={() => decalerPeriode(-1)} title="Periode precedente" className="px-2 py-1.5 text-gray-500 hover:text-gray-900 hover:bg-gray-50 rounded-l-lg transition-colors">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <input
              type="date"
              value={`${anchor.getFullYear()}-${String(anchor.getMonth() + 1).padStart(2, '0')}-${String(anchor.getDate()).padStart(2, '0')}`}
              onChange={(e) => { if (e.target.value) { const [y, m, d] = e.target.value.split('-').map(Number); setAnchor(new Date(y, m - 1, d)); } }}
              title="Aller a une date"
              className="px-2 py-1.5 text-xs text-gray-700 outline-none border-x border-gray-200"
            />
            <button onClick={() => decalerPeriode(1)} disabled={estPeriodeCourante} title="Periode suivante" className="px-2 py-1.5 text-gray-500 hover:text-gray-900 hover:bg-gray-50 disabled:text-gray-200 disabled:hover:bg-transparent rounded-r-lg transition-colors">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          {!estPeriodeCourante && (
            <button onClick={() => setAnchor(new Date())} className="px-3 py-1.5 text-xs font-medium bg-white border border-gray-200 rounded-lg text-gray-600 hover:text-gray-900 transition-colors">
              Aujourd'hui
            </button>
          )}
          <div className="flex items-center bg-white rounded-lg border border-gray-200 p-0.5">
            {(['jour', 'semaine', 'mois'] as PeriodMode[]).map(p => (
              <button
                key={p}
                onClick={() => setPeriod(p)}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-all duration-200 ${
                  period === p
                    ? 'bg-gray-900 text-white shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                {p.charAt(0).toUpperCase() + p.slice(1)}
              </button>
            ))}
          </div>
          <button onClick={exporterTableauDeBord} title="Telecharger la synthese, l'evolution et le detail par chauffeur au format Excel" className="btn-secondary !py-2 flex items-center gap-1.5">
            <Download className="w-3.5 h-3.5" /> Exporter
          </button>
        </div>
      </div>

      {/* Ligne filter */}
      <div className="flex items-center gap-1.5">
        <button
          onClick={() => setSelectedLigne('all')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all duration-200 ${
            selectedLigne === 'all'
              ? 'bg-gray-900 text-white'
              : 'bg-white text-gray-600 border border-gray-200 hover:border-gray-300'
          }`}
        >
          Toutes lignes
        </button>
        {lignes.map(l => (
          <button
            key={l.id}
            onClick={() => setSelectedLigne(l.id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all duration-200 ${
              selectedLigne === l.id
                ? 'bg-gray-900 text-white'
                : 'bg-white text-gray-600 border border-gray-200 hover:border-gray-300'
            }`}
          >
            {l.code}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-24">
          <div className="flex flex-col items-center gap-3">
            <span className="w-7 h-7 border-[2.5px] border-gray-900 border-t-transparent rounded-full animate-spin" />
            <span className="text-xs text-gray-400 font-medium">Chargement des donnees...</span>
          </div>
        </div>
      ) : fetchError ? (
        <div className="flex flex-col items-center justify-center py-24 gap-4">
          <AlertTriangle className="w-10 h-10 text-amber-500" />
          <p className="text-sm text-gray-600 font-medium">{fetchError}</p>
          <button onClick={loadData} className="px-4 py-2 bg-gray-900 text-white text-sm font-medium rounded-lg hover:bg-gray-800 transition-colors flex items-center gap-2">
            <RefreshCw className="w-4 h-4" /> Reessayer
          </button>
        </div>
      ) : (
        <div className="space-y-5 animate-fade-in">
          {/* Top 4 KPIs */}
          <div className="grid grid-cols-4 gap-4">
            <KpiCard
              label={`CA ${period === 'jour' ? 'Jour' : period === 'semaine' ? 'Semaine' : 'Mois'}`}
              value={`${ca.toLocaleString('fr-FR')} \u20AC`}
              variation={caVariation}
              suffix={periodSuffix}
            />
            <KpiCard
              label="Courses realisees"
              value={`${nbCoursesRealisees} / ${trajetsTheoriques}`}
              variation={prevNbCourses > 0 ? ((nbCoursesRealisees - prevNbCourses) / prevNbCourses * 100) : 0}
              suffix={periodSuffix}
            />
            <KpiCard
              label="Ponctualite"
              value={ponctualite >= 0 ? `${ponctualite.toFixed(1)}%` : '-'}
              sub={ponctualite >= 0 ? `${retards.length} retard${retards.length > 1 ? 's' : ''} >${SEUIL_RETARD}mn` : 'Aucune donnee'}
            />
            <KpiCard
              label="Incidents ouverts"
              value={String(incidentsOuverts.length)}
              sub={latestIncident && latestIncidentChauffeur ? `${latestIncidentChauffeur.code} - ${(latestIncident.notes || '').slice(0, 25)}` : 'Aucun'}
              alert={incidentsOuverts.length > 0}
            />
          </div>

          {/* Middle row: Chart + Non effectues */}
          <div className="grid grid-cols-5 gap-4">
            {/* CA Chart */}
            <div className="col-span-3 card p-5">
              <h3 className="section-label mb-5">
                Chiffre d'affaire - {period === 'jour' ? 'Heures' : period === 'semaine' ? 'Semaine' : 'Mois'}
              </h3>
              <div className="h-48 flex items-end gap-1 relative pl-14">
                {/* Echelle (EUR) : le graphique n'en avait pas. */}
                {[1, 0.5, 0].map(f => (
                  <span
                    key={f}
                    className="absolute left-0 w-12 text-right text-[10px] text-gray-400 tabular-nums -translate-y-1/2"
                    style={{ top: `${((180 - f * 160) / 180) * 100}%` }}
                  >
                    {Math.round(maxCa * f).toLocaleString('fr-FR')} €
                  </span>
                ))}
                <svg className="w-full h-full" viewBox="0 0 700 180" preserveAspectRatio="none">
                  {[1, 0.5, 0].map(f => (
                    <line key={f} x1="0" x2="700" y1={180 - f * 160} y2={180 - f * 160} stroke="#f3f4f6" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                  ))}
                  <defs>
                    <linearGradient id="caGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.12" />
                      <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
                    </linearGradient>
                  </defs>
                  {chartData.length > 0 && (() => {
                    const xAt = (i: number) => chartData.length > 1 ? 50 + (i / (chartData.length - 1)) * 600 : 350;
                    const yAt = (m: number) => 180 - (m / maxCa) * 160;
                    const pts = chartData.map((d, i) => `${xAt(i)},${yAt(d.montant)}`);
                    return (
                      <>
                        <path
                          d={`M ${pts.join(' L ')} L ${xAt(chartData.length - 1)},180 L ${xAt(0)},180 Z`}
                          fill="url(#caGradient)"
                        />
                        <polyline
                          points={pts.join(' ')}
                          fill="none"
                          stroke="#d97706"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        {chartData.map((d, i) => (
                          <circle key={i} cx={xAt(i)} cy={yAt(d.montant)} r="3.5" fill="white" stroke="#d97706" strokeWidth="2" />
                        ))}
                      </>
                    );
                  })()}
                </svg>
              </div>
              <div className="flex justify-between mt-3 pl-14 pr-2">
                {chartData.map((d, i) => (
                  <span key={i} className="text-[11px] text-gray-400 font-medium">{chartData.length > 16 && i % 2 ? '' : d.label}</span>
                ))}
              </div>
            </div>

            {/* Non effectues ou remplaces, par motif */}
            <div className="col-span-2 card p-5">
              <h3 className="section-label mb-4">Trajets non effectues ou remplaces - {ligneLabel} - {periodLabel}</h3>
              <div className="flex items-baseline gap-3 mb-1">
                <span className="text-4xl font-black text-gray-900 tracking-tight">{totalNonEff}</span>
                {causeMax && <span className="text-xs text-gray-500">{libelleMotif(causeMax[0]).toLowerCase()} = #1</span>}
              </div>
              {totalNonEff === 0 ? (
                <p className="text-xs text-gray-400 mt-5">Aucun trajet non effectue ni remplace sur la periode.</p>
              ) : (
                <div className="space-y-3.5 mt-5">
                  {causesNonRealises.map(([motif, count]) => (
                    <div key={motif} className="flex items-center gap-3">
                      <span className="text-xs text-gray-600 w-36 shrink-0 truncate">{libelleMotif(motif)}</span>
                      <div className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${MOTIF_COULEURS[motif] || 'bg-gray-400'} transition-all duration-500`}
                          style={{ width: `${(count / totalNonEff) * 100}%` }}
                        />
                      </div>
                      <span className="text-xs font-semibold text-gray-700 w-8 text-right tabular-nums">{count}</span>
                    </div>
                  ))}
                </div>
              )}
              <p className="text-[10px] text-gray-400 mt-4 leading-relaxed">
                Motif saisi lors du remplacement (planning ou appli coordinateur), a defaut l'incident declare par le chauffeur sur ce trajet.
              </p>
            </div>
          </div>

          {/* Trajets non effectues par chauffeur */}
          <div className="card p-5">
            <h3 className="section-label mb-4">
              Trajets par chauffeur - {ligneLabel} - {periodLabel}
            </h3>
            {tableauChauffeurs.length === 0 ? (
              <p className="text-sm text-gray-400 py-6 text-center">Aucun trajet pour cette periode</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-200 text-[10px] uppercase text-gray-500">
                      <th className="text-left px-3 py-2 font-semibold">Chauffeur</th>
                      <th className="text-center px-3 py-2 font-semibold" title="Trajets du planning, hors courses creees pour un remplacant">Planifies</th>
                      <th className="text-center px-3 py-2 font-semibold" title="Programmes, jamais partis, non remplaces">Non effectues</th>
                      <th className="text-center px-3 py-2 font-semibold" title="Repris par un remplacant">Remplaces</th>
                      <th className="text-center px-3 py-2 font-semibold" title="(Non effectues + remplaces) / planifies">%</th>
                      <th className="text-center px-3 py-2 font-semibold" title="Trajets assures a la place d'un autre chauffeur">Remplacements</th>
                      <th className="text-center px-3 py-2 font-semibold" title="Termines, ou demarres sans avoir ete clotures">Effectues</th>
                      <th className="text-left px-3 py-2 font-semibold">Motif principal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {tableauChauffeurs.map(({ id, chauffeur, st, motifPrincipal }) => (
                      <tr key={id} className="hover:bg-gray-50">
                        <td className="px-3 py-1.5 whitespace-nowrap">
                          <span className="inline-flex items-center justify-center min-w-6 h-5 px-1 rounded bg-gray-100 text-[10px] font-bold text-gray-600 mr-2">{chauffeur?.code || '?'}</span>
                          <span className="text-xs text-gray-800">{chauffeur ? `${chauffeur.nom} ${chauffeur.prenom}` : 'Chauffeur inactif'}</span>
                        </td>
                        <td className="px-3 py-1.5 text-center font-semibold text-gray-900">{st.planifies}</td>
                        <td className={`px-3 py-1.5 text-center ${st.nonEffectues > 0 ? 'text-red-600 font-medium' : 'text-gray-300'}`}>{st.nonEffectues}</td>
                        <td className={`px-3 py-1.5 text-center ${st.remplaces > 0 ? 'text-orange-600 font-medium' : 'text-gray-300'}`}>{st.remplaces}</td>
                        <td className={`px-3 py-1.5 text-center ${st.tauxNonEffectues > 10 ? 'text-red-600 font-medium' : 'text-gray-500'}`}>{st.planifies > 0 ? `${st.tauxNonEffectues.toFixed(1)} %` : '-'}</td>
                        <td className={`px-3 py-1.5 text-center ${st.remplacements > 0 ? 'text-amber-600 font-medium' : 'text-gray-300'}`}>{st.remplacements}</td>
                        <td className="px-3 py-1.5 text-center font-semibold text-emerald-700">{st.effectues}</td>
                        <td className="px-3 py-1.5 text-xs text-gray-600">{st.nonEffectuesOuRemplaces > 0 ? libelleMotif(motifPrincipal) : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Bottom stats row */}
          <div className="grid grid-cols-3 lg:grid-cols-6 gap-4">
            <StatCard label="Trajets planifies" value={String(comptes.planifies)} sub={`${comptes.nonEffectues} non effectue(s) · ${comptes.remplaces} remplace(s)`} />
            <StatCard label="Taux realisation" value={`${tauxRealisation.toFixed(1)}%`} sub="objectif 95%" highlight={tauxRealisation >= 95} />
            <StatCard
              label="Duree moy. reelle"
              value={avgRealDuration > 0 ? `${Math.max(1, Math.round(avgRealDuration))} mn` : '-'}
              sub={`${dureesValides.length} trajets${nbDureesEcartees > 0 ? ` · ${nbDureesEcartees} anomalie(s) ecartee(s)` : ''}`}
            />
            <StatCard label="Courses / jour" value={voyMoyenParJour.toFixed(1)} sub={`${nbJoursPeriode} jours`} />
            <StatCard label="Passagers montes" value={String(totalMontants)} sub="via app chauffeur" highlight={totalMontants > 0} />
            <StatCard label="Passagers descendus" value={String(totalDescendants)} sub="total arrets" />
          </div>

          <ControleDepartsGPS
            debut={periodStart}
            fin={periodEnd}
            ligneId={selectedLigne}
            lignes={lignes}
            chauffeurs={chauffeurs}
            libelle={`${ligneLabel} - ${periodLabel}`}
          />

          {/* Graphiques demandes par la CADEMA : ils suivent la periode et la
              ligne selectionnees en haut de page. */}
          <StatsGraphiques
            courses={filteredCourses}
            executions={executionsFiltrees}
            exclus={exclus}
            periode={period}
            libelle={`${ligneLabel} - ${periodLabel}`}
            lignes={lignes}
            seuilMinutes={SEUIL_RETARD}
          />
        </div>
      )}
    </div>
  );
}

function KpiCard({ label, value, variation, suffix, sub, alert }: {
  label: string;
  value: string;
  variation?: number;
  suffix?: string;
  sub?: string;
  alert?: boolean;
}) {
  const isPositive = (variation ?? 0) >= 0;
  return (
    <div className={`card p-5 relative overflow-hidden ${alert ? '!border-red-200' : ''}`}>
      {alert && (
        <span className="absolute top-4 right-4 w-2.5 h-2.5 bg-red-500 rounded-full animate-pulse-soft" />
      )}
      <h3 className={`section-label mb-3 ${alert ? '!text-red-600' : ''}`}>{label}</h3>
      <p className="text-3xl font-black text-gray-900 tracking-tight">{value}</p>
      {variation !== undefined && (
        <div className={`flex items-center gap-1 mt-2 text-xs font-medium ${isPositive ? 'text-emerald-600' : 'text-red-600'}`}>
          {isPositive ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
          {Math.abs(variation).toFixed(0)}% vs {suffix}
        </div>
      )}
      {sub && <p className="text-xs text-gray-500 mt-2">{sub}</p>}
    </div>
  );
}

function StatCard({ label, value, sub, highlight }: { label: string; value: string; sub: string; highlight?: boolean }) {
  return (
    <div className="card p-5">
      <h3 className="section-label mb-2">{label}</h3>
      <p className={`text-3xl font-black tracking-tight ${highlight ? 'text-emerald-600' : 'text-gray-900'}`}>{value}</p>
      <p className="text-xs text-gray-500 mt-1.5">{sub}</p>
    </div>
  );
}
