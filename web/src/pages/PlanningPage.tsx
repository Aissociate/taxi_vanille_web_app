import { useEffect, useState, useMemo, useRef, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { ChevronLeft, ChevronRight, Plus, Copy, Printer, X, RefreshCw, FileEdit, Send, Shield, Download, Upload, UserCheck, Trash2, CheckSquare, ArrowLeftRight, Undo2 } from 'lucide-react';
import type { User } from '@supabase/supabase-js';
import { mDateStr, mInputStr, mParts, mHour, mDow, mSameDay, mMidnightISO, mInputToISO, mMondayStr, mNoon, mAddDaysStr, MAYOTTE_OFFSET, fmtHM, fmtMonthYear } from '../lib/mayotte';
import { MOTIFS_NON_REALISATION } from '../lib/motifNonRealisation';
import { compterTrajets, etatTrajet, estRemplacement } from '../lib/statutCourse';

type ViewMode = 'jour' | 'semaine' | 'mois' | 'liste';
type PeriodeFilter = 'all' | 'matin' | 'apres_midi' | 'astreinte';
type ListeSortField = 'heure' | 'fin' | 'chauffeur' | 'ligne' | 'trajet' | 'periode' | 'statut';

interface Course {
  id: string;
  date_heure: string;
  depart: string;
  arrivee: string;
  statut_planification: string;
  statut_realisation: string;
  statut?: string;
  montant: number;
  notes: string;
  chauffeur_id: string | null;
  client_id: string | null;
  ligne_id: string | null;
  coordinateur_id: string | null;
  periode: string;
  duree_minutes: number;
  is_astreinte: boolean;
  is_brouillon: boolean;
}

// Realisation reelle d'une course, remontee par l'appli chauffeur : heure de
// depart et heure d'arrivee reelles (table course_executions).
interface Execution {
  course_id: string;
  heure_debut: string | null;
  heure_fin: string | null;
}

interface Chauffeur {
  id: string;
  code: string;
  nom: string;
  prenom: string;
  ligne_id: string | null;
  is_coordinateur: boolean;
  statut: string;
}

interface Ligne {
  id: string;
  code: string;
  nom: string;
  depart: string;
  arrivee: string;
  couleur: string;
}

interface Client {
  id: string;
  nom: string;
}

interface Astreinte {
  id: string;
  chauffeur_id: string;
  ligne_id: string;
  coordinateur_id: string | null;
  date_debut: string;
  date_fin: string;
  is_brouillon: boolean;
  notes: string;
}

// Créneau de coordination : un coordinateur affecté à une ligne sur une plage
// horaire, indépendamment de tout chauffeur. Sert à filtrer la vue mobile du
// coordinateur (il ne voit que les courses de ses créneaux : ligne + horaire).
interface CoordCreneau {
  id: string;
  coordinateur_id: string;
  ligne_id: string;
  date_debut: string;
  date_fin: string;
  is_brouillon: boolean;
  notes: string;
}

interface PlanningPageProps {
  user: User;
}

const HOURS = Array.from({ length: 20 }, (_, i) => i + 4);
const TOTAL_HOURS = 20;
const START_HOUR = 4;

// ===== Tout est raisonne en HEURE DE MAYOTTE (module ../lib/mayotte) =====
// Les instants (courses, new Date()) sont absolus ; on lit TOUJOURS leurs
// composantes en heure de Mayotte -> le fuseau du PC du directeur n'a aucun effet.
const p2 = (n: number) => String(n).padStart(2, '0');
const toLocalDateStr = (d: Date | string) => mDateStr(d);          // "YYYY-MM-DD" Mayotte
const getTimezoneOffsetStr = (_d?: Date) => MAYOTTE_OFFSET;
const mayotteInputToISO = mInputToISO;
const isoToMayotteInput = (iso: string) => mInputStr(iso);
const toLocalDateTimeStrTz = (d: Date) => mInputToISO(mInputStr(d));

const FR_DAYS = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];
const FR_MONTHS = ['Jan', 'Fev', 'Mar', 'Avr', 'Mai', 'Juin', 'Juil', 'Aout', 'Sep', 'Oct', 'Nov', 'Dec'];
function formatDateFr(d: Date): string {
  const p = mParts(d);
  return `${FR_DAYS[p.dow]} ${p.d} ${FR_MONTHS[p.mo]} ${p.y}`;
}

// Lundi (ancre a MIDI heure de Mayotte, pour que getDate/getDay du navigateur au
// rendu tombent sur le bon jour) de la semaine contenant d.
function getMonday(d: Date): Date { return mNoon(mMondayStr(d)); }
const isSameDay = (a: Date | string, b: Date | string) => mSameDay(a, b);

// Chevauchement d'une plage (astreinte, creneau coordinateur) avec un JOUR de
// Mayotte, borne a borne (00:00 -> 24:00). Les vues semaine comparaient la fin
// de la plage a mNoon(jour), c'est-a-dire MIDI : tout ce qui se terminait avant
// midi etait invisible -> "le coordinateur D10 n'apparait pas le samedi matin"
// (creneau 06:00-08:00).
function overlapsMDay(debut: string, fin: string, jour: Date | string): boolean {
  const ds = mDateStr(jour);
  const start = new Date(mMidnightISO(ds)).getTime();
  const end = new Date(mMidnightISO(mAddDaysStr(ds, 1))).getTime();
  return new Date(debut).getTime() < end && new Date(fin).getTime() > start;
}

function parseCourseDate(dateStr: string): Date {
  if (dateStr.endsWith('Z') || dateStr.includes('+')) return new Date(dateStr);
  return new Date(dateStr.replace('T', ' '));
}

export function PlanningPage({ user }: PlanningPageProps) {
  const [view, setView] = useState<ViewMode>('jour');
  // Etendue de la vue Liste : journee (defaut), semaine ou mois.
  const [listePeriode, setListePeriode] = useState<'jour' | 'semaine' | 'mois'>('jour');
  const [currentDate, setCurrentDate] = useState(new Date());
  const [courses, setCourses] = useState<Course[]>([]);
  const [chauffeurs, setChauffeurs] = useState<Chauffeur[]>([]);
  const [lignes, setLignes] = useState<Ligne[]>([]);
  const [ligneArrets, setLigneArrets] = useState<{ ligne_id: string; nom: string; ordre: number }[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [astreintes, setAstreintes] = useState<Astreinte[]>([]);
  const [lineFilter, setLineFilter] = useState<string>('all');
  const [chauffeurFilter, setChauffeurFilter] = useState<string>('all');
  const [periodeFilter, setPeriodeFilter] = useState<PeriodeFilter>('all');
  // Tri de la vue "liste" : colonne + sens. Cliquer un en-tete change la colonne
  // (ou inverse le sens si deja active). "fin" = heure de depart + duree.
  const [listeSort, setListeSort] = useState<{ field: ListeSortField; dir: 'asc' | 'desc' }>({ field: 'heure', dir: 'asc' });
  const [showForm, setShowForm] = useState(false);
  const [editingCourse, setEditingCourse] = useState<Course | null>(null);
  const [form, setForm] = useState({
    date_heure: '',
    depart: '',
    arrivee: '',
    statut_planification: 'planifie',
    statut_realisation: 'programme',
    montant: 0,
    notes: '',
    chauffeur_id: '',
    client_id: '',
    ligne_id: '',
    coordinateur_id: '',
    periode: 'matin',
    duree_minutes: 60,
    is_astreinte: false,
    is_brouillon: false,
  });

  // Draft mode
  const [draftMode, setDraftMode] = useState(false);

  // Astreinte period
  const [showAstreinte, setShowAstreinte] = useState(false);
  const [astreinteForm, setAstreinteForm] = useState({
    chauffeur_id: '',
    ligne_id: '',
    coordinateur_id: '',
    date_debut: '',
    date_fin: '',
    is_brouillon: false,
    notes: '',
  });

  // Créneaux de coordination (planning coordinateur indépendant)
  const [coordCreneaux, setCoordCreneaux] = useState<CoordCreneau[]>([]);
  const [executions, setExecutions] = useState<Map<string, Execution>>(new Map());
  const [showCoord, setShowCoord] = useState(false);
  const [editingCoord, setEditingCoord] = useState<CoordCreneau | null>(null);
  const [coordForm, setCoordForm] = useState({
    coordinateur_id: '',
    ligne_id: '',
    date_debut: '',
    date_fin: '',
    is_brouillon: false,
    notes: '',
  });

  // Replacement state
  const [showReplace, setShowReplace] = useState(false);
  const [replaceChauffeurId, setReplaceChauffeurId] = useState('');
  // Motif du remplacement (alimente les causes du tableau de bord).
  const [replaceMotif, setReplaceMotif] = useState('');

  // Selection en lot (suppression par cases a cocher)
  const [selectMode, setSelectMode] = useState(false);
  const [selectedCourseIds, setSelectedCourseIds] = useState<Set<string>>(new Set());
  const [reassignTargetId, setReassignTargetId] = useState('');

  // Resize state
  const [resizingId, setResizingId] = useState<string | null>(null);
  const resizeRef = useRef<{ startX: number; startWidth: number; courseId: string; containerWidth: number } | null>(null);

  useEffect(() => {
    loadRefs();
    const savedFilter = sessionStorage.getItem('planning_chauffeur_filter');
    if (savedFilter) {
      setChauffeurFilter(savedFilter);
      sessionStorage.removeItem('planning_chauffeur_filter');
    }
  }, []);
  useEffect(() => { loadCourses(); loadAstreintes(); loadCoordCreneaux(); loadExecutions(); }, [currentDate, view, listePeriode]);
  // Changer de date ou de vue vide la selection : sinon des courses cochees puis
  // devenues INVISIBLES (autre periode) resteraient supprimables/reaffectables
  // en lot sans que l'utilisateur les voie.
  useEffect(() => { setSelectedCourseIds(new Set()); }, [currentDate, view, listePeriode]);

  // Rafraichissement temps reel : tous les directeurs voient l'etat des courses
  // a jour (statut_realisation mis a jour par les chauffeurs) sans recharger la
  // page. On garde une ref vers le rechargement pour ne PAS re-souscrire a chaque
  // navigation de date/vue, et on debounce pour absorber les rafales.
  const reloadAllRef = useRef<() => void>(() => {});
  reloadAllRef.current = () => { loadCourses(); loadAstreintes(); loadCoordCreneaux(); loadExecutions(); };
  useEffect(() => {
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => reloadAllRef.current(), 600);
    };
    // Filet de securite si un evenement realtime est manque (reseau instable).
    const poll = setInterval(() => reloadAllRef.current(), 180000);
    const channel = supabase
      .channel('web_planning')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'courses' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'astreintes' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'coordinateur_creneaux' }, scheduleRefresh)
      .subscribe();
    return () => {
      clearInterval(poll);
      if (refreshTimer) clearTimeout(refreshTimer);
      supabase.removeChannel(channel);
    };
  }, []);

  async function loadRefs() {
    const [ch, li, cl, ar] = await Promise.all([
      supabase.from('chauffeurs').select('id, code, nom, prenom, ligne_id, is_coordinateur, statut').order('code, nom'),
      supabase.from('lignes').select('id, code, nom, depart, arrivee, couleur').eq('active', true).order('code'),
      supabase.from('clients').select('id, nom'),
      supabase.from('ligne_arrets').select('ligne_id, nom, ordre').order('ordre', { ascending: true }),
    ]);
    if (ch.data) setChauffeurs(ch.data);
    if (li.data) setLignes(li.data);
    if (cl.data) setClients(cl.data);
    if (ar.data) setLigneArrets(ar.data);
  }

  function getDateRange(): { from: string; to: string } {
    // Bornes en MINUIT de Mayotte (instants absolus), independantes du fuseau du
    // navigateur -> memes fenetres de journee que l'appli chauffeur/coordinateur.
    const p = mParts(currentDate);
    let fromStr: string, toStr: string;
    // La vue Liste couvre la journee, la semaine ou le mois au choix : la
    // direction cherchait le planning MENSUEL d'un chauffeur en liste.
    if (view === 'liste') {
      if (listePeriode === 'semaine') {
        fromStr = mMondayStr(currentDate);
        toStr = mAddDaysStr(fromStr, 7);
      } else if (listePeriode === 'mois') {
        fromStr = `${p.y}-${p2(p.mo + 1)}-01`;
        const ny = p.mo === 11 ? p.y + 1 : p.y;
        const nmo = p.mo === 11 ? 0 : p.mo + 1;
        toStr = `${ny}-${p2(nmo + 1)}-01`;
      } else {
        fromStr = mDateStr(currentDate);
        toStr = mAddDaysStr(fromStr, 1);
      }
    } else if (view === 'jour') {
      fromStr = mDateStr(currentDate);
      toStr = mAddDaysStr(fromStr, 1);
    } else if (view === 'semaine') {
      fromStr = mMondayStr(currentDate);
      toStr = mAddDaysStr(fromStr, 7);
    } else {
      fromStr = `${p.y}-${p2(p.mo + 1)}-01`;
      const ny = p.mo === 11 ? p.y + 1 : p.y;
      const nmo = p.mo === 11 ? 0 : p.mo + 1;
      toStr = `${ny}-${p2(nmo + 1)}-01`;
    }
    return { from: mMidnightISO(fromStr), to: mMidnightISO(toStr) };
  }

  async function loadCourses() {
    const { from, to } = getDateRange();
    // Supabase plafonne une requete a 1000 lignes. Une semaine peut depasser
    // (ex. ~1400 courses) -> sans pagination, les derniers jours DISPARAISSENT
    // du planning. On boucle par pages de 1000 jusqu'a tout charger.
    const pageSize = 1000;
    const all: Course[] = [];
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabase
        .from('courses')
        .select('*')
        .gte('date_heure', from)
        .lt('date_heure', to)
        .order('date_heure')
        .range(offset, offset + pageSize - 1);
      if (error || !data) break;
      all.push(...(data as Course[]));
      if (data.length < pageSize) break;
    }
    setCourses(all);
  }

  // Heures reelles (course_executions) de la periode affichee. On filtre sur
  // heure_debut : une execution commence toujours le jour de la course.
  async function loadExecutions() {
    const { from, to } = getDateRange();
    const pageSize = 1000;
    const all: Execution[] = [];
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabase
        .from('course_executions')
        .select('course_id, heure_debut, heure_fin')
        .gte('heure_debut', from)
        .lt('heure_debut', to)
        .order('heure_debut')
        .range(offset, offset + pageSize - 1);
      if (error || !data) break;
      all.push(...(data as Execution[]));
      if (data.length < pageSize) break;
    }
    const map = new Map<string, Execution>();
    // Une course peut avoir plusieurs executions (redemarrage) : on garde la
    // premiere heure de depart et la derniere heure d'arrivee connues.
    all.forEach(e => {
      const prev = map.get(e.course_id);
      map.set(e.course_id, {
        course_id: e.course_id,
        heure_debut: prev?.heure_debut || e.heure_debut,
        heure_fin: e.heure_fin || prev?.heure_fin || null,
      });
    });
    setExecutions(map);
  }

  async function loadAstreintes() {
    const { from, to } = getDateRange();
    const { data } = await supabase
      .from('astreintes')
      .select('id, chauffeur_id, ligne_id, coordinateur_id, date_debut, date_fin, is_brouillon, notes')
      .lte('date_debut', to)
      .gte('date_fin', from);
    if (data) setAstreintes(data);
  }

  async function loadCoordCreneaux() {
    const { from, to } = getDateRange();
    const { data } = await supabase
      .from('coordinateur_creneaux')
      .select('id, coordinateur_id, ligne_id, date_debut, date_fin, is_brouillon, notes')
      .lte('date_debut', to)
      .gte('date_fin', from);
    if (data) setCoordCreneaux(data);
  }

  async function logAction(action: string, entite: string, entiteId: string | null, details: string, oldData?: Record<string, unknown> | null, newData?: Record<string, unknown> | null) {
    await supabase.from('logs').insert({
      action,
      entite,
      entite_id: entiteId,
      details,
      user_id: user.id,
      user_email: user.email || '',
      old_data: oldData || null,
      new_data: newData || null,
    });
  }

  function navigate(dir: number) {
    // currentDate est ancre a MIDI d'un jour de Mayotte ; on navigue en jours de
    // Mayotte (independant du fuseau du navigateur).
    const dayStr = mDateStr(currentDate);
    if (view === 'jour' || view === 'liste') setCurrentDate(mNoon(mAddDaysStr(dayStr, dir)));
    else if (view === 'semaine') setCurrentDate(mNoon(mAddDaysStr(dayStr, dir * 7)));
    else {
      const p = mParts(currentDate);
      let y = p.y, mo = p.mo + dir;
      if (mo < 0) { mo = 11; y--; }
      if (mo > 11) { mo = 0; y++; }
      setCurrentDate(mNoon(`${y}-${p2(mo + 1)}-01`));
    }
  }

  function goToday() { setCurrentDate(new Date()); }

  // Duplication modal state
  const [showDuplicate, setShowDuplicate] = useState(false);
  const [dupDays, setDupDays] = useState({ lun: true, mar: true, mer: true, jeu: true, ven: true, sam: false, dim: false, ferie: false });
  const [dupWeeks, setDupWeeks] = useState(1);
  const [dupLoading, setDupLoading] = useState(false);
  const [joursFeries, setJoursFeries] = useState<string[]>([]);
  const [dupSelectedIds, setDupSelectedIds] = useState<Set<string>>(new Set());
  const [dupChauffeurFilter, setDupChauffeurFilter] = useState('');
  const [dupLigneFilter, setDupLigneFilter] = useState('');
  const [dupTargetDates, setDupTargetDates] = useState<string[]>([]);
  const [dupCalMonth, setDupCalMonth] = useState(new Date());
  // Astreintes et creneaux coordinateur : selection UNITAIRE (comme les courses).
  // Avant, deux cases "tout ou rien" : impossible de ne dupliquer qu'un seul
  // coordinateur, donc toute modification obligeait a refaire tous les jours.
  const [dupSelectedAstrIds, setDupSelectedAstrIds] = useState<Set<string>>(new Set());
  const [dupSelectedCrenIds, setDupSelectedCrenIds] = useState<Set<string>>(new Set());

  async function loadJoursFeries() {
    const { data } = await supabase.from('jours_feries').select('date, recurrent');
    if (data) {
      const dates: string[] = [];
      data.forEach(jf => {
        if (jf.recurrent) {
          const base = jf.date as string;
          const yNow = new Date().getFullYear();
          for (let y = yNow - 1; y <= yNow + 5; y++) {
            dates.push(`${y}-${base.slice(5)}`);
          }
        } else {
          dates.push(jf.date as string);
        }
      });
      setJoursFeries(dates);
    }
  }

  function openDuplicate() {
    loadJoursFeries();
    setDupDays({ lun: true, mar: true, mer: true, jeu: true, ven: true, sam: false, dim: false, ferie: false });
    setDupWeeks(1);
    setDupChauffeurFilter('');
    setDupLigneFilter('');
    setDupTargetDates([]);
    // Ancre a MIDI : le titre du mois est lu en heure de Mayotte. A minuit local,
    // un PC a l'est de Mayotte (La Reunion, UTC+4) affichait le mois precedent.
    const cur = mParts(currentDate);
    setDupCalMonth(new Date(cur.y, cur.mo, 1, 12));
    setDupSelectedAstrIds(new Set());
    setDupSelectedCrenIds(new Set());
    // Pre-select all duplicable courses in current view
    const duplicable = getDuplicableCourses();
    setDupSelectedIds(new Set(duplicable.map(c => c.id)));
    setShowDuplicate(true);
  }

  function getDuplicableCourses(): Course[] {
    // Comparaison par JOUR (ou SEMAINE) de Mayotte, sans bornes d'instants.
    if (view === 'jour') {
      return courses.filter(c => isDuplicable(c) && mSameDay(c.date_heure, currentDate));
    }
    const wk = mMondayStr(currentDate);
    return courses.filter(c => isDuplicable(c) && mMondayStr(c.date_heure) === wk);
  }

  function isDayAllowed(date: Date, feries: string[]): boolean {
    const dow = date.getDay();
    const dateStr = toLocalDateStr(date);
    const isFerie = feries.includes(dateStr);

    if (isFerie && !dupDays.ferie) return false;
    if (isFerie && dupDays.ferie) return true;

    if (dow === 1 && dupDays.lun) return true;
    if (dow === 2 && dupDays.mar) return true;
    if (dow === 3 && dupDays.mer) return true;
    if (dow === 4 && dupDays.jeu) return true;
    if (dow === 5 && dupDays.ven) return true;
    if (dow === 6 && dupDays.sam) return true;
    if (dow === 0 && dupDays.dim) return true;
    return false;
  }

  // Replaced/cancelled courses must not be duplicated: they would resurrect
  // ghost copies (the replaced original AND its replacement) on every target day.
  function isDuplicable(c: Course): boolean {
    return !['remplace', 'annule', 'incident'].includes(c.statut_realisation || '');
  }

  // Astreintes / creneaux coordinateur de la vue courante (jour ou semaine),
  // filtres sur leur date de debut, pour duplication en meme temps que les courses.
  function inCurrentView(dateStr: string): boolean {
    if (view === 'jour') return mSameDay(dateStr, currentDate);
    return mMondayStr(dateStr) === mMondayStr(currentDate);
  }

  // Le filtre ligne de la modale s'applique aussi aux astreintes / creneaux :
  // "dupliquer la L3" ne doit pas embarquer les astreintes des autres lignes.
  function getDuplicableAstreintes(): Astreinte[] {
    return astreintes.filter(a => inCurrentView(a.date_debut) && (!dupLigneFilter || a.ligne_id === dupLigneFilter));
  }

  function getDuplicableCreneaux(): CoordCreneau[] {
    return coordCreneaux.filter(cc => inCurrentView(cc.date_debut) && (!dupLigneFilter || cc.ligne_id === dupLigneFilter));
  }

  // Decale un instant de nDays jours en CONSERVANT l'heure de Mayotte (mur).
  // On manipule la date via les champs Mayotte pour rester invariant au fuseau
  // du navigateur (Mayotte n'a pas de changement d'heure -> pas d'ambiguite).
  function shiftDaysMayotte(iso: string, nDays: number): string {
    const m = isoToMayotteInput(iso); // "YYYY-MM-DDTHH:MM" en heure de Mayotte
    const base = new Date(m + ':00Z');
    base.setUTCDate(base.getUTCDate() + nDays);
    const p = (n: number) => String(n).padStart(2, '0');
    return mayotteInputToISO(`${base.getUTCFullYear()}-${p(base.getUTCMonth() + 1)}-${p(base.getUTCDate())}T${m.slice(11, 16)}`);
  }
  function shiftRange(debutStr: string, finStr: string, nDays: number): { date_debut: string; date_fin: string } {
    return { date_debut: shiftDaysMayotte(debutStr, nDays), date_fin: shiftDaysMayotte(finStr, nDays) };
  }

  // Nombre de jours (entier) entre le jour de Mayotte de la source et un jour cible "YYYY-MM-DD".
  function daysToTargetStr(sourceDebutStr: string, targetDateStr: string): number {
    return Math.round((mNoon(targetDateStr).getTime() - mNoon(mDateStr(sourceDebutStr)).getTime()) / 86400000);
  }

  async function handleDuplicate() {
    if (dupSelectedIds.size === 0 && dupSelectedAstrIds.size === 0 && dupSelectedCrenIds.size === 0) {
      alert('Selectionnez au moins une course, une astreinte ou un creneau coordinateur a dupliquer');
      return;
    }
    setDupLoading(true);
    let skippedDup = 0;
    try {
      // On respecte les filtres chauffeur ET ligne de la modale : sans ca, des
      // courses cochees mais masquees (autres chauffeurs/lignes) etaient
      // dupliquees a l'insu.
      const sourceCourses = getDuplicableCourses().filter(c =>
        dupSelectedIds.has(c.id)
        && (!dupChauffeurFilter || c.chauffeur_id === dupChauffeurFilter)
        && (!dupLigneFilter || c.ligne_id === dupLigneFilter)
      );
      const sourceAstreintes = getDuplicableAstreintes().filter(a => dupSelectedAstrIds.has(a.id));
      const sourceCreneaux = getDuplicableCreneaux().filter(cc => dupSelectedCrenIds.has(cc.id));

      const newCourses: Array<Record<string, unknown>> = [];
      const newAstreintes: Array<Record<string, unknown>> = [];
      const newCreneaux: Array<Record<string, unknown>> = [];

      const buildAstreinte = (a: Astreinte, nDays: number) => {
        const { date_debut, date_fin } = shiftRange(a.date_debut, a.date_fin, nDays);
        newAstreintes.push({
          chauffeur_id: a.chauffeur_id, ligne_id: a.ligne_id, coordinateur_id: a.coordinateur_id,
          date_debut, date_fin, notes: a.notes, is_brouillon: true, user_id: user.id,
        });
      };
      const buildCreneau = (cc: CoordCreneau, nDays: number) => {
        const { date_debut, date_fin } = shiftRange(cc.date_debut, cc.date_fin, nDays);
        newCreneaux.push({
          coordinateur_id: cc.coordinateur_id, ligne_id: cc.ligne_id,
          date_debut, date_fin, notes: cc.notes, is_brouillon: true, user_id: user.id,
        });
      };

      if (dupTargetDates.length > 0) {
        // En vue Semaine, un jour cible ne recoit que les elements du MEME jour
        // de semaine (lundi->lundi...) : cocher plusieurs jours reconstitue la
        // semaine sans tout ecraser sur une seule date. En vue Jour, tout le
        // jour source est copie sur chaque jour coche (quel que soit le jour).
        const sameDow = (srcStr: string, targetStr: string) => mDow(srcStr) === mDow(mNoon(targetStr));
        dupTargetDates.forEach(targetDateStr => {
          const courseSrc = view !== 'jour' ? sourceCourses.filter(c => sameDow(c.date_heure, targetDateStr)) : sourceCourses;
          const astrSrc = view !== 'jour' ? sourceAstreintes.filter(a => sameDow(a.date_debut, targetDateStr)) : sourceAstreintes;
          const crenSrc = view !== 'jour' ? sourceCreneaux.filter(cc => sameDow(cc.date_debut, targetDateStr)) : sourceCreneaux;
          courseSrc.forEach(c => {
            // On copie l'heure de MAYOTTE de la source sur le jour cible.
            const srcHHMM = isoToMayotteInput(c.date_heure).slice(11, 16);
            newCourses.push({
              date_heure: mayotteInputToISO(`${targetDateStr}T${srcHHMM}`),
              depart: c.depart, arrivee: c.arrivee,
              statut_planification: 'planifie', statut_realisation: 'programme',
              montant: c.montant, notes: c.notes, chauffeur_id: c.chauffeur_id,
              coordinateur_id: null, // gere par creneau coordinateur, non recopie a la duplication
              client_id: c.client_id, ligne_id: c.ligne_id, user_id: user.id,
              periode: c.periode, duree_minutes: c.duree_minutes,
              is_astreinte: c.is_astreinte || false,
              is_brouillon: true,
            });
          });
          astrSrc.forEach(a => buildAstreinte(a, daysToTargetStr(a.date_debut, targetDateStr)));
          crenSrc.forEach(cc => buildCreneau(cc, daysToTargetStr(cc.date_debut, targetDateStr)));
        });
      } else {
        const startDate = new Date(currentDate);
        startDate.setHours(0, 0, 0, 0);

        if (view === 'jour') {
          for (let dayOffset = 1; dayOffset <= dupWeeks * 7; dayOffset++) {
            const targetDate = new Date(startDate);
            targetDate.setDate(targetDate.getDate() + dayOffset);
            if (!isDayAllowed(targetDate, joursFeries)) continue;
            sourceCourses.forEach(c => {
              const srcDate = parseCourseDate(c.date_heure);
              const dupDate = new Date(targetDate);
              dupDate.setHours(srcDate.getHours(), srcDate.getMinutes(), 0, 0);
              newCourses.push({
                date_heure: toLocalDateTimeStrTz(dupDate),
                depart: c.depart, arrivee: c.arrivee,
                statut_planification: 'planifie', statut_realisation: 'programme',
                montant: c.montant, notes: c.notes, chauffeur_id: c.chauffeur_id,
                coordinateur_id: null, // gere par creneau coordinateur, non recopie a la duplication
                client_id: c.client_id, ligne_id: c.ligne_id, user_id: user.id,
                periode: c.periode, duree_minutes: c.duree_minutes,
                is_astreinte: c.is_astreinte || false,
                is_brouillon: true,
              });
            });
            sourceAstreintes.forEach(a => buildAstreinte(a, daysToTargetStr(a.date_debut, mDateStr(targetDate))));
            sourceCreneaux.forEach(cc => buildCreneau(cc, daysToTargetStr(cc.date_debut, mDateStr(targetDate))));
          }
        } else {
          for (let weekOffset = 1; weekOffset <= dupWeeks; weekOffset++) {
            sourceCourses.forEach(c => {
              const sourceDate = parseCourseDate(c.date_heure);
              const targetDate = new Date(sourceDate);
              targetDate.setDate(targetDate.getDate() + (weekOffset * 7));
              if (!isDayAllowed(targetDate, joursFeries)) return;
              newCourses.push({
                date_heure: toLocalDateTimeStrTz(targetDate),
                depart: c.depart, arrivee: c.arrivee,
                statut_planification: 'planifie', statut_realisation: 'programme',
                montant: c.montant, notes: c.notes, chauffeur_id: c.chauffeur_id,
                coordinateur_id: null, // gere par creneau coordinateur, non recopie a la duplication
                client_id: c.client_id, ligne_id: c.ligne_id, user_id: user.id,
                periode: c.periode, duree_minutes: c.duree_minutes,
                is_astreinte: c.is_astreinte || false,
                is_brouillon: true,
              });
            });
            const nDays = weekOffset * 7;
            sourceAstreintes.forEach(a => {
              const td = new Date(a.date_debut); td.setDate(td.getDate() + nDays);
              if (!isDayAllowed(td, joursFeries)) return;
              buildAstreinte(a, nDays);
            });
            sourceCreneaux.forEach(cc => {
              const td = new Date(cc.date_debut); td.setDate(td.getDate() + nDays);
              if (!isDayAllowed(td, joursFeries)) return;
              buildCreneau(cc, nDays);
            });
          }
        }
      }

      // Garde anti-doublon : ne pas recreer une course identique (meme chauffeur,
      // meme instant, meme trajet) si elle existe deja pour la periode cible, ni
      // en creer deux fois dans le meme lot. Evite les "2 fois le meme trajet".
      if (newCourses.length > 0) {
        const times = newCourses.map(c => new Date(c.date_heure as string).getTime());
        const minT = new Date(Math.min(...times));
        const maxT = new Date(Math.max(...times) + 60000);
        const { data: existing } = await supabase
          .from('courses')
          .select('chauffeur_id, date_heure, depart, arrivee')
          .gte('date_heure', minT.toISOString())
          .lt('date_heure', maxT.toISOString());
        const keyOf = (chId: unknown, dh: string, dep: unknown, arr: unknown) =>
          `${chId || ''}|${new Date(dh).getTime()}|${dep || ''}|${arr || ''}`;
        const seen = new Set((existing || []).map(e => keyOf(e.chauffeur_id, e.date_heure as string, e.depart, e.arrivee)));
        const deduped: Array<Record<string, unknown>> = [];
        for (const c of newCourses) {
          const k = keyOf(c.chauffeur_id, c.date_heure as string, c.depart, c.arrivee);
          if (seen.has(k)) continue; // existe deja en base ou deja ajoute dans ce lot
          seen.add(k);
          deduped.push(c);
        }
        skippedDup = newCourses.length - deduped.length;
        newCourses.length = 0;
        newCourses.push(...deduped);
      }

      const totalNew = newCourses.length + newAstreintes.length + newCreneaux.length;
      if (totalNew === 0) {
        alert(skippedDup > 0
          ? `Rien a dupliquer : les ${skippedDup} course(s) existent deja pour la periode cible (aucun doublon cree).`
          : 'Aucun jour cible ne correspond aux criteres');
        setDupLoading(false);
        return;
      }

      const parts: string[] = [];
      if (newCourses.length) parts.push(`${newCourses.length} course(s)`);
      if (newAstreintes.length) parts.push(`${newAstreintes.length} astreinte(s)`);
      if (newCreneaux.length) parts.push(`${newCreneaux.length} creneau(x) coordinateur`);
      const skipNote = skippedDup > 0 ? `\n(${skippedDup} course(s) deja existante(s) ignoree(s))` : '';
      if (!confirm(`${parts.join(', ')} vont etre crees en brouillon.${skipNote} Continuer ?`)) {
        setDupLoading(false);
        return;
      }

      // Helper d'insertion par lots ; renvoie le nombre insere, stoppe et alerte en cas d'erreur.
      const insertBatched = async (table: string, rows: Array<Record<string, unknown>>, label: string) => {
        let done = 0;
        for (let i = 0; i < rows.length; i += 50) {
          const batch = rows.slice(i, i + 50);
          const { error } = await supabase.from(table).insert(batch);
          if (error) {
            alert(`Erreur lors de la duplication des ${label} : ${done} cree(s) sur ${rows.length} avant l'echec.\n${error.message}`);
            return { done, ok: false };
          }
          done += batch.length;
        }
        return { done, ok: true };
      };

      const resCourses = await insertBatched('courses', newCourses, 'courses');
      const insAstreintes = resCourses.ok ? await insertBatched('astreintes', newAstreintes, 'astreintes') : { done: 0, ok: false };
      const insCreneaux = (resCourses.ok && insAstreintes.ok) ? await insertBatched('coordinateur_creneaux', newCreneaux, 'creneaux coordinateur') : { done: 0, ok: false };

      const resume: string[] = [];
      if (resCourses.done) resume.push(`${resCourses.done} course(s)`);
      if (insAstreintes.done) resume.push(`${insAstreintes.done} astreinte(s)`);
      if (insCreneaux.done) resume.push(`${insCreneaux.done} creneau(x)`);
      if (resume.length) {
        alert(`Duplique en brouillon avec succes : ${resume.join(', ')}.${skippedDup > 0 ? `\n${skippedDup} doublon(s) ignore(s).` : ''}`);
        await logAction('duplicate', 'courses', null, `Duplication: ${resume.join(', ')} crees en brouillon`, null, { courses: resCourses.done, astreintes: insAstreintes.done, creneaux: insCreneaux.done });
      }
      setShowDuplicate(false);
      loadCourses();
      loadAstreintes();
      loadCoordCreneaux();
    } finally {
      setDupLoading(false);
    }
  }

  function handleExportCSV() {
    const rows: string[][] = [['Date', 'Heure', 'Chauffeur', 'Ligne', 'Depart', 'Arrivee', 'Periode', 'Duree (min)', 'Statut planif.', 'Statut real.', 'Montant', 'Notes']];
    const sorted = [...filteredCourses].sort((a, b) => a.date_heure.localeCompare(b.date_heure));
    sorted.forEach(c => {
      const d = parseCourseDate(c.date_heure);
      const ch = chauffeurs.find(x => x.id === c.chauffeur_id);
      const li = lignes.find(x => x.id === c.ligne_id);
      rows.push([
        toLocalDateStr(d),
        fmtHM(c.date_heure),
        ch ? `${ch.code} ${ch.prenom} ${ch.nom}` : '',
        li ? li.code : '',
        c.depart,
        c.arrivee,
        c.periode || '',
        String(c.duree_minutes || ''),
        c.statut_planification || '',
        c.statut_realisation || '',
        String(c.montant || 0),
        (c.notes || '').replace(/"/g, '""'),
      ]);
    });
    const csv = rows.map(r => r.map(cell => `"${cell}"`).join(';')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `planning_${toLocalDateStr(currentDate)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const importInputRef = useRef<HTMLInputElement>(null);

  async function handleImportCSV(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const lines = text.split('\n').filter(l => l.trim());
    if (lines.length < 2) { alert('Fichier vide ou invalide'); return; }

    const rows = lines.slice(1).map(line => {
      const cols = line.split(';').map(c => c.replace(/^"|"$/g, '').trim());
      return cols;
    });

    const newCourses: Array<Record<string, unknown>> = [];
    for (const cols of rows) {
      if (cols.length < 6) continue;
      const [date, heure, chauffeurStr, ligneCode, depart, arrivee, periode, duree] = cols;
      if (!date || !heure) continue;

      const dateHeure = `${date}T${heure}:00${getTimezoneOffsetStr(new Date())}`;
      const ch = chauffeurs.find(c => chauffeurStr && (c.code === chauffeurStr.trim() || `${c.code} ${c.prenom} ${c.nom}` === chauffeurStr.trim()));
      const li = lignes.find(l => ligneCode && l.code === ligneCode.trim());

      newCourses.push({
        date_heure: dateHeure,
        depart: depart || li?.depart || '',
        arrivee: arrivee || li?.arrivee || '',
        chauffeur_id: ch?.id || null,
        ligne_id: li?.id || null,
        statut_planification: 'planifie',
        statut_realisation: 'programme',
        periode: periode || 'matin',
        duree_minutes: parseInt(duree) || 60,
        montant: 0,
        notes: '',
        user_id: user.id,
        is_brouillon: true,
      });
    }

    if (newCourses.length === 0) { alert('Aucune course valide trouvee dans le fichier'); return; }
    if (!confirm(`Importer ${newCourses.length} course(s) en mode brouillon ?`)) return;

    const { error } = await supabase.from('courses').insert(newCourses);
    if (error) { alert('Erreur import: ' + error.message); return; }
    alert(`${newCourses.length} course(s) importee(s) en brouillon`);
    loadCourses();
    if (importInputRef.current) importInputRef.current.value = '';
  }

  function openCreate(chauffeurId?: string, hour?: number) {
    // Heure par defaut construite en heure de MAYOTTE (jour affiche + heure H).
    const defaultHour = hour !== undefined ? hour : 8;
    const dateHeureDefault = `${mDateStr(currentDate)}T${p2(defaultHour)}:00`;
    const chauffeur = chauffeurId ? chauffeurs.find(c => c.id === chauffeurId) : null;
    const ligne = chauffeur?.ligne_id ? lignes.find(l => l.id === chauffeur.ligne_id) : null;

    const saved = localStorage.getItem('planning_last_course');
    const last = saved ? JSON.parse(saved) : null;

    setForm({
      date_heure: dateHeureDefault,
      depart: ligne?.depart || '',
      arrivee: ligne?.arrivee || '',
      statut_planification: 'planifie',
      statut_realisation: 'programme',
      montant: 0,
      notes: '',
      chauffeur_id: chauffeurId || (last?.chauffeur_id || ''),
      client_id: last?.client_id || '',
      ligne_id: chauffeur?.ligne_id || (last?.ligne_id || ''),
      coordinateur_id: last?.coordinateur_id || '',
      periode: (hour !== undefined && hour >= 12) ? 'apres_midi' : (last?.periode || 'matin'),
      duree_minutes: last?.duree_minutes || 60,
      is_astreinte: false,
      is_brouillon: draftMode,
    });
    setEditingCourse(null);
    setShowForm(true);
  }

  function openEdit(course: Course) {
    setForm({
      // On remplit l'input avec l'heure de MAYOTTE de l'instant stocke (pas
      // l'heure du navigateur), pour qu'un enregistrement sans changement ne
      // decale pas l'horaire.
      date_heure: isoToMayotteInput(course.date_heure),
      depart: course.depart,
      arrivee: course.arrivee,
      statut_planification: course.statut_planification || 'planifie',
      statut_realisation: course.statut_realisation || 'en_cours',
      montant: course.montant,
      notes: course.notes,
      chauffeur_id: course.chauffeur_id || '',
      client_id: course.client_id || '',
      ligne_id: course.ligne_id || '',
      coordinateur_id: course.coordinateur_id || '',
      periode: course.periode || 'matin',
      duree_minutes: course.duree_minutes || 60,
      is_astreinte: course.is_astreinte || false,
      is_brouillon: course.is_brouillon || false,
    });
    setEditingCourse(course);
    setShowForm(true);
  }

  // Points selectionnables (arrets + terminus) de la ligne choisie dans le formulaire
  const arretOptions = useMemo(() => {
    const points: string[] = [];
    const ligne = lignes.find(l => l.id === form.ligne_id);
    if (ligne) {
      if (ligne.depart) points.push(ligne.depart);
      if (ligne.arrivee) points.push(ligne.arrivee);
    }
    ligneArrets
      .filter(a => a.ligne_id === form.ligne_id && a.nom)
      .forEach(a => points.push(a.nom));
    return Array.from(new Set(points));
  }, [form.ligne_id, ligneArrets, lignes]);

  // Publie une SELECTION de brouillons (avant : tous les brouillons charges) :
  //  - si des courses sont cochees (mode selection), on ne publie que celles-la ;
  //  - sinon on publie les brouillons filtres a l'ecran (ligne + chauffeur +
  //    periode + periode de vue), ce qui permet de publier "par ligne / chauffeur".
  // Les ASTREINTES et les CRENEAUX COORDINATEUR en brouillon sont publies avec
  // les courses (avant : uniquement un par un via leur formulaire).
  async function publishDrafts() {
    const usingSelection = selectMode && selectedCourseIds.size > 0;
    const targets = (usingSelection
      ? filteredCourses.filter(c => selectedCourseIds.has(c.id))
      : filteredCourses
    ).filter(c => c.is_brouillon);
    const draftIds = targets.map(c => c.id);
    // Le mode selection (cases a cocher) ne porte que sur les courses : on ne
    // publie alors ni astreinte ni creneau coordinateur.
    const astreinteIds = usingSelection ? [] : publishableAstreintes.map(a => a.id);
    const creneauIds = usingSelection ? [] : publishableCreneaux.map(cc => cc.id);
    const total = draftIds.length + astreinteIds.length + creneauIds.length;
    if (total === 0) { alert('Aucun brouillon a publier dans la selection.'); return; }
    const scope: string[] = [];
    if (usingSelection) scope.push('courses selectionnees');
    if (lineFilter !== 'all') scope.push(`ligne ${lignes.find(l => l.id === lineFilter)?.code || ''}`);
    if (chauffeurFilter !== 'all') scope.push(`chauffeur ${chauffeurs.find(c => c.id === chauffeurFilter)?.code || ''}`);
    if (periodeFilter !== 'all') scope.push(periodeLabels[periodeFilter] || periodeFilter);
    const scopeStr = scope.length ? ` (${scope.join(' · ')})` : '';
    const detail: string[] = [];
    if (draftIds.length) detail.push(`${draftIds.length} course(s)`);
    if (astreinteIds.length) detail.push(`${astreinteIds.length} astreinte(s)`);
    if (creneauIds.length) detail.push(`${creneauIds.length} creneau(x) coordinateur`);
    const detailStr = detail.join(', ');
    if (!confirm(`Publier ${detailStr}${scopeStr} ?`)) return;
    if (draftIds.length) await supabase.from('courses').update({ is_brouillon: false }).in('id', draftIds);
    if (astreinteIds.length) await supabase.from('astreintes').update({ is_brouillon: false }).in('id', astreinteIds);
    if (creneauIds.length) await supabase.from('coordinateur_creneaux').update({ is_brouillon: false }).in('id', creneauIds);
    await logAction('publish', 'courses', null, `Publication de ${detailStr}${scopeStr}`, null, { courses: draftIds, astreintes: astreinteIds, creneaux: creneauIds });
    loadCourses();
    if (astreinteIds.length) loadAstreintes();
    if (creneauIds.length) loadCoordCreneaux();
  }

  // Operation INVERSE de publishDrafts : repasse en brouillon ce qui est publie
  // dans le perimetre affiche (courses cochees, sinon filtres ligne/chauffeur).
  // Une course deja demarree ou terminee n'est jamais depubliee : le chauffeur
  // l'a commencee, la masquer ferait disparaitre son travail.
  async function unpublishSelection() {
    const usingSelection = selectMode && selectedCourseIds.size > 0;
    const targets = (usingSelection
      ? filteredCourses.filter(c => selectedCourseIds.has(c.id))
      : filteredCourses
    ).filter(c => !c.is_brouillon && !['en_cours', 'termine', 'terminee'].includes(c.statut_realisation || ''));
    const courseIds = targets.map(c => c.id);
    const astreinteIds = usingSelection ? [] : unpublishableAstreintes.map(a => a.id);
    const creneauIds = usingSelection ? [] : unpublishableCreneaux.map(cc => cc.id);
    const total = courseIds.length + astreinteIds.length + creneauIds.length;
    if (total === 0) { alert('Rien a repasser en brouillon dans la selection (les courses demarrees ou terminees sont exclues).'); return; }
    const scope: string[] = [];
    if (usingSelection) scope.push('courses selectionnees');
    if (lineFilter !== 'all') scope.push(`ligne ${lignes.find(l => l.id === lineFilter)?.code || ''}`);
    if (chauffeurFilter !== 'all') scope.push(`chauffeur ${chauffeurs.find(c => c.id === chauffeurFilter)?.code || ''}`);
    if (periodeFilter !== 'all') scope.push(periodeLabels[periodeFilter] || periodeFilter);
    const scopeStr = scope.length ? ` (${scope.join(' · ')})` : '';
    const detail: string[] = [];
    if (courseIds.length) detail.push(`${courseIds.length} course(s)`);
    if (astreinteIds.length) detail.push(`${astreinteIds.length} astreinte(s)`);
    if (creneauIds.length) detail.push(`${creneauIds.length} creneau(x) coordinateur`);
    const detailStr = detail.join(', ');
    if (!confirm(`Repasser ${detailStr}${scopeStr} en brouillon ?\nCes elements ne seront plus visibles par les chauffeurs.`)) return;
    if (courseIds.length) await supabase.from('courses').update({ is_brouillon: true }).in('id', courseIds);
    if (astreinteIds.length) await supabase.from('astreintes').update({ is_brouillon: true }).in('id', astreinteIds);
    if (creneauIds.length) await supabase.from('coordinateur_creneaux').update({ is_brouillon: true }).in('id', creneauIds);
    await logAction('unpublish', 'courses', null, `Retour en brouillon de ${detailStr}${scopeStr}`, null, { courses: courseIds, astreintes: astreinteIds, creneaux: creneauIds });
    loadCourses();
    if (astreinteIds.length) loadAstreintes();
    if (creneauIds.length) loadCoordCreneaux();
  }

  const [editingAstreinte, setEditingAstreinte] = useState<Astreinte | null>(null);

  function openAstreinteForm() {
    const dateStr = toLocalDateStr(currentDate);
    setAstreinteForm({
      chauffeur_id: '',
      ligne_id: '',
      coordinateur_id: '',
      date_debut: `${dateStr}T18:00`,
      date_fin: `${dateStr}T23:59`,
      is_brouillon: draftMode,
      notes: '',
    });
    setEditingAstreinte(null);
    setShowAstreinte(true);
  }

  function openAstreinteEdit(astreinte: Astreinte) {
    setAstreinteForm({
      chauffeur_id: astreinte.chauffeur_id,
      ligne_id: astreinte.ligne_id,
      coordinateur_id: astreinte.coordinateur_id || '',
      date_debut: isoToMayotteInput(astreinte.date_debut),
      date_fin: isoToMayotteInput(astreinte.date_fin),
      is_brouillon: astreinte.is_brouillon,
      notes: astreinte.notes || '',
    });
    setEditingAstreinte(astreinte);
    setShowAstreinte(true);
  }

  async function handleAstreinteSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!astreinteForm.chauffeur_id || !astreinteForm.ligne_id) return;
    const payload = {
      chauffeur_id: astreinteForm.chauffeur_id,
      ligne_id: astreinteForm.ligne_id,
      coordinateur_id: astreinteForm.coordinateur_id || null,
      date_debut: mayotteInputToISO(astreinteForm.date_debut),
      date_fin: mayotteInputToISO(astreinteForm.date_fin),
      is_brouillon: astreinteForm.is_brouillon,
      notes: astreinteForm.notes,
      user_id: user.id,
    };
    if (editingAstreinte) {
      await supabase.from('astreintes').update(payload).eq('id', editingAstreinte.id);
    } else {
      await supabase.from('astreintes').insert(payload);
    }
    setShowAstreinte(false);
    setEditingAstreinte(null);
    loadAstreintes();
  }

  async function handleDeleteAstreinte() {
    if (!editingAstreinte) return;
    if (!confirm('Supprimer cette astreinte ?')) return;
    await supabase.from('astreintes').delete().eq('id', editingAstreinte.id);
    setShowAstreinte(false);
    setEditingAstreinte(null);
    loadAstreintes();
  }

  function openCoordForm() {
    const dateStr = toLocalDateStr(currentDate);
    setCoordForm({
      coordinateur_id: '',
      ligne_id: '',
      date_debut: `${dateStr}T06:00`,
      date_fin: `${dateStr}T12:00`,
      is_brouillon: draftMode,
      notes: '',
    });
    setEditingCoord(null);
    setShowCoord(true);
  }

  function openCoordEdit(creneau: CoordCreneau) {
    setCoordForm({
      coordinateur_id: creneau.coordinateur_id,
      ligne_id: creneau.ligne_id,
      date_debut: isoToMayotteInput(creneau.date_debut),
      date_fin: isoToMayotteInput(creneau.date_fin),
      is_brouillon: creneau.is_brouillon,
      notes: creneau.notes || '',
    });
    setEditingCoord(creneau);
    setShowCoord(true);
  }

  async function handleCoordSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!coordForm.coordinateur_id || !coordForm.ligne_id) return;
    const payload = {
      coordinateur_id: coordForm.coordinateur_id,
      ligne_id: coordForm.ligne_id,
      date_debut: mayotteInputToISO(coordForm.date_debut),
      date_fin: mayotteInputToISO(coordForm.date_fin),
      is_brouillon: coordForm.is_brouillon,
      notes: coordForm.notes,
      user_id: user.id,
    };
    if (editingCoord) {
      await supabase.from('coordinateur_creneaux').update(payload).eq('id', editingCoord.id);
    } else {
      await supabase.from('coordinateur_creneaux').insert(payload);
    }
    setShowCoord(false);
    setEditingCoord(null);
    loadCoordCreneaux();
  }

  async function handleDeleteCoord() {
    if (!editingCoord) return;
    if (!confirm('Supprimer ce creneau de coordination ?')) return;
    await supabase.from('coordinateur_creneaux').delete().eq('id', editingCoord.id);
    setShowCoord(false);
    setEditingCoord(null);
    loadCoordCreneaux();
  }

  // Cloture d'un trajet depuis le planning. La direction n'avait que le
  // selecteur "Realisation" au fond du formulaire d'edition : un enregistrement
  // sans y toucher ne changeait rien, d'ou le "on n'arrive pas a cloturer la
  // course". Un bouton par ligne fait le travail en un clic.
  const [terminatingId, setTerminatingId] = useState<string | null>(null);
  async function terminerCourse(course: Course) {
    setTerminatingId(course.id);
    try {
      const { error, count } = await supabase
        .from('courses')
        .update({ statut_realisation: 'termine', statut: 'terminee' }, { count: 'exact' })
        .eq('id', course.id);
      if (error) { alert(`Cloture impossible : ${error.message}`); return; }
      if (!count) { alert('Cloture impossible : course introuvable ou droits insuffisants.'); return; }
      const ch = chauffeurs.find(c => c.id === course.chauffeur_id);
      await logAction('update', 'courses', course.id,
        `Course cloturee depuis le planning: ${course.depart} → ${course.arrivee}${ch ? ` (${ch.code})` : ''}`,
        { statut_realisation: course.statut_realisation } as unknown as Record<string, unknown>,
        { statut_realisation: 'termine' });
      loadCourses();
    } finally {
      setTerminatingId(null);
    }
  }

  // Un trajet est cloturable tant qu'il n'est pas deja termine, remplace,
  // annule, ni en brouillon.
  const estCloturable = (c: Course) => !c.is_brouillon
    && !['termine', 'terminee', 'remplace', 'annule', 'annulee', 'incident'].includes(c.statut_realisation || '');

  // Courses de remplacement rattachees a un trajet (meme horaire, trajet, ligne).
  const remplacantsDe = (c: Course) => courses.filter(r =>
    r.id !== c.id && estRemplacement(r)
    && r.date_heure === c.date_heure && r.depart === c.depart && r.arrivee === c.arrivee
    && (r.ligne_id || '') === (c.ligne_id || ''));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // Un trajet REMPLACE que l'on remet en service : la course du remplacant
    // doit disparaitre, sinon elle reste seule au planning, marquee
    // "remplacement" sans savoir de qui, et compte comme non effectuee (ligne
    // D13 du 10/09 16:50 : remplacement saisi a 16:37 par l'appli coordinateur,
    // trajet d'origine remis "programme" a 18:28 et fait par D9).
    let remplacantsASupprimer: Course[] = [];
    if (editingCourse && (editingCourse.statut_realisation || '') === 'remplace' && form.statut_realisation !== 'remplace') {
      const lies = remplacantsDe(editingCourse);
      const partis = lies.filter(r => ['en_cours', 'termine', 'terminee'].includes(r.statut_realisation || ''));
      if (partis.length > 0) {
        if (!confirm(`Attention : ${partis.map(r => libelleChauffeur(r.chauffeur_id) || 'le remplacant').join(', ')} a deja demarre ou termine ce trajet en remplacement. Le remettre en service le comptera deux fois. Continuer quand meme ?`)) return;
      }
      remplacantsASupprimer = lies.filter(r => !partis.includes(r));
      if (remplacantsASupprimer.length > 0
        && !confirm(`Ce trajet etait remplace par ${remplacantsASupprimer.map(r => libelleChauffeur(r.chauffeur_id) || 'un chauffeur').join(', ')}. Le remplacement va etre supprime. Continuer ?`)) return;
    }
    const payload = {
      ...form,
      // L'heure saisie est une heure de Mayotte (offset fixe), pas l'heure du
      // navigateur du planificateur (qui peut etre en metropole/Reunion).
      date_heure: mayotteInputToISO(form.date_heure),
      chauffeur_id: form.chauffeur_id || null,
      client_id: form.client_id || null,
      ligne_id: form.ligne_id || null,
      coordinateur_id: form.coordinateur_id || null,
      user_id: user.id,
    };
    if (editingCourse) {
      const { error, count } = await supabase.from('courses').update(payload, { count: 'exact' }).eq('id', editingCourse.id);
      if (error) { alert(`Enregistrement impossible : ${error.message}`); return; }
      if (!count) { alert('Enregistrement impossible : course introuvable ou droits insuffisants.'); return; }
      for (const r of remplacantsASupprimer) {
        const { error: delErr } = await supabase.from('courses').delete().eq('id', r.id);
        if (delErr) { alert(`Le remplacement de ${libelleChauffeur(r.chauffeur_id)} n'a pas pu etre supprime : ${delErr.message}`); continue; }
        await logAction('delete', 'courses', r.id, `Remplacement annule (trajet d'origine remis en service) : ${libelleChauffeur(r.chauffeur_id)} (${r.depart} → ${r.arrivee})`, r as unknown as Record<string, unknown>, null);
      }
      const chauffeur = chauffeurs.find(c => c.id === form.chauffeur_id);
      await logAction('update', 'courses', editingCourse.id, `Course modifiee: ${form.depart} → ${form.arrivee}${chauffeur ? ` (${chauffeur.prenom} ${chauffeur.nom})` : ''}`, editingCourse as unknown as Record<string, unknown>, payload);
    } else {
      const { data, error } = await supabase.from('courses').insert(payload).select('id').maybeSingle();
      if (error) { alert(`Creation impossible : ${error.message}`); return; }
      const chauffeur = chauffeurs.find(c => c.id === form.chauffeur_id);
      await logAction('create', 'courses', data?.id || null, `Course creee: ${form.depart} → ${form.arrivee}${chauffeur ? ` (${chauffeur.prenom} ${chauffeur.nom})` : ''}`, null, payload);
      localStorage.setItem('planning_last_course', JSON.stringify({
        chauffeur_id: form.chauffeur_id,
        client_id: form.client_id,
        ligne_id: form.ligne_id,
        coordinateur_id: form.coordinateur_id,
        periode: form.periode,
        duree_minutes: form.duree_minutes,
      }));
    }
    setShowForm(false);
    loadCourses();
  }

  async function handleDeleteCourse() {
    if (!editingCourse) return;
    // Supprimer la course d'un remplacant : le trajet d'origine, reste
    // "remplace", n'aurait plus personne pour l'assurer.
    const origines = estRemplacement(editingCourse)
      ? courses.filter(o => o.id !== editingCourse.id && (o.statut_realisation || '') === 'remplace'
        && o.date_heure === editingCourse.date_heure && o.depart === editingCourse.depart
        && o.arrivee === editingCourse.arrivee && (o.ligne_id || '') === (editingCourse.ligne_id || '')
        && remplacantsDe(o).length === 1)
      : [];
    if (origines.length > 0) {
      if (!confirm(`Supprimer ce remplacement ? Le trajet de ${origines.map(o => libelleChauffeur(o.chauffeur_id)).join(', ')} sera remis en "programme".`)) return;
    } else if (!confirm('Supprimer cette course ?')) return;
    // On controle le resultat: sans ca, un echec RLS (course appartenant a un
    // autre compte) renvoyait un succes avec 0 ligne supprimee, la modale se
    // fermait et la course reapparaissait sans aucun message.
    const { error, count } = await supabase
      .from('courses')
      .delete({ count: 'exact' })
      .eq('id', editingCourse.id);
    if (error) { alert(`Suppression impossible : ${error.message}`); return; }
    if (!count) { alert('Suppression impossible : course introuvable ou droits insuffisants.'); return; }
    for (const o of origines) {
      await supabase.from('courses').update({ statut_realisation: 'programme' }).eq('id', o.id).eq('statut_realisation', 'remplace');
      await logAction('update', 'courses', o.id, `Remplacement supprime : trajet remis en service (${libelleChauffeur(o.chauffeur_id)})`, o as unknown as Record<string, unknown>, { statut_realisation: 'programme' });
    }
    const chauffeur = chauffeurs.find(c => c.id === editingCourse.chauffeur_id);
    await logAction('delete', 'courses', editingCourse.id, `Course supprimee: ${editingCourse.depart} → ${editingCourse.arrivee}${chauffeur ? ` (${chauffeur.prenom} ${chauffeur.nom})` : ''}`, editingCourse as unknown as Record<string, unknown>, null);
    setShowForm(false);
    loadCourses();
  }

  function toggleCourseSelection(id: string) {
    setSelectedCourseIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  // Clic sur une course : en mode selection on coche/decoche, sinon on edite.
  function onCourseClick(c: Course) {
    if (selectMode) toggleCourseSelection(c.id);
    else openEdit(c);
  }

  async function handleBatchDelete() {
    if (selectedCourseIds.size === 0) return;
    // Ceinture et bretelles : on ne supprime que des courses de la periode
    // AFFICHEE (chargees a l'ecran), jamais un id residuel d'une autre vue.
    const ids = Array.from(selectedCourseIds).filter(id => courses.some(c => c.id === id));
    if (ids.length === 0) { setSelectedCourseIds(new Set()); return; }
    if (!confirm(`Supprimer definitivement ${ids.length} course(s) de la periode affichee ?`)) return;
    const { error, count } = await supabase.from('courses').delete({ count: 'exact' }).in('id', ids);
    if (error) { alert('Suppression impossible : ' + error.message); return; }
    if (!count) { alert('Aucune course supprimee (droits insuffisants ?).'); return; }
    await logAction('delete', 'courses', null, `Suppression en lot: ${count} course(s)`, null, { ids });
    setSelectedCourseIds(new Set());
    setSelectMode(false);
    loadCourses();
  }

  // Une course est "reaffectable" tant qu'elle n'est pas demarree/terminee ni
  // deja remplacee/annulee/incident : on ne bascule que du PLANIFIE non realise.
  function isReassignable(c: Course): boolean {
    return !['en_cours', 'termine', 'terminee', 'remplace', 'annule', 'incident'].includes(c.statut_realisation || '');
  }

  // Coche toutes les courses reaffectables d'un chauffeur, dans la vue courante
  // (jour / semaine / mois de Mayotte) — pour basculer un chauffeur absent en un clic.
  function selectAllForChauffeur(chId: string) {
    if (!chId) return;
    const inView = courses.filter(c => {
      if (view === 'jour') return mSameDay(c.date_heure, currentDate);
      if (view === 'semaine') return mMondayStr(c.date_heure) === mMondayStr(currentDate);
      const p = mParts(c.date_heure), cur = mParts(currentDate);
      return p.y === cur.y && p.mo === cur.mo; // mois / liste
    });
    const ids = inView.filter(c => c.chauffeur_id === chId && isReassignable(c)).map(c => c.id);
    if (ids.length === 0) { alert('Aucune course planifiee non realisee pour ce chauffeur dans la vue affichee.'); return; }
    setSelectedCourseIds(new Set(ids));
  }

  // Detecte les chevauchements d'horaire entre les courses a deplacer et le
  // planning DEJA existant du chauffeur cible (intervalle [debut, debut+duree]).
  function findReassignConflicts(moving: Course[], targetId: string): { moving: Course; existing: Course }[] {
    const targetExisting = courses.filter(c =>
      c.chauffeur_id === targetId &&
      !selectedCourseIds.has(c.id) && // pas une course qu'on est en train de deplacer
      !['remplace', 'annule', 'incident'].includes(c.statut_realisation || '')
    );
    const res: { moving: Course; existing: Course }[] = [];
    for (const m of moving) {
      const mStart = new Date(m.date_heure).getTime();
      const mEnd = mStart + (m.duree_minutes || 60) * 60000;
      const hit = targetExisting.find(t => {
        const tStart = new Date(t.date_heure).getTime();
        const tEnd = tStart + (t.duree_minutes || 60) * 60000;
        return mStart < tEnd && tStart < mEnd; // chevauchement
      });
      if (hit) res.push({ moving: m, existing: hit });
    }
    return res;
  }

  // Bascule les courses cochees (PLANIFIEES non realisees) vers un autre chauffeur.
  async function handleBatchReassign() {
    if (selectedCourseIds.size === 0 || !reassignTargetId) return;
    const selected = courses.filter(c => selectedCourseIds.has(c.id));
    const movingCourses = selected.filter(isReassignable);
    const okIds = movingCourses.map(c => c.id);
    const blocked = selected.length - okIds.length;
    if (okIds.length === 0) { alert('Aucune course reaffectable dans la selection (deja demarrees / terminees).'); return; }
    const target = chauffeurs.find(c => c.id === reassignTargetId);
    const nom = target ? `${target.code} ${target.prenom} ${target.nom}`.trim() : 'ce chauffeur';
    const conflicts = findReassignConflicts(movingCourses, reassignTargetId);
    let msg = `Reaffecter ${okIds.length} course(s) a ${nom} ?`;
    if (blocked > 0) msg += `\n${blocked} course(s) deja realisee(s) ignoree(s).`;
    if (conflicts.length > 0) {
      const sample = conflicts.slice(0, 5)
        .map(c => `- ${fmtHM(c.moving.date_heure)} ${c.moving.depart || '?'} -> ${c.moving.arrivee || '?'}`)
        .join('\n');
      msg += `\n\n/!\\ ${conflicts.length} chevauchement(s) d'horaire avec le planning de ${nom} :\n${sample}${conflicts.length > 5 ? `\n... (+${conflicts.length - 5} autre(s))` : ''}\n\nReaffecter quand meme ?`;
    }
    if (!confirm(msg)) return;
    const { error, count } = await supabase.from('courses').update({ chauffeur_id: reassignTargetId }, { count: 'exact' }).in('id', okIds);
    if (error) { alert('Reaffectation impossible : ' + error.message); return; }
    if (!count) { alert('Aucune course reaffectee (droits insuffisants ?).'); return; }
    await logAction('update', 'courses', null, `Reaffectation en lot: ${count} course(s) -> ${nom}`, null, { ids: okIds, chauffeur_id: reassignTargetId });
    setSelectedCourseIds(new Set());
    setSelectMode(false);
    setReassignTargetId('');
    loadCourses();
  }

  async function handleReplace() {
    if (!editingCourse || !replaceChauffeurId || !replaceMotif) return;
    const oldChauffeur = chauffeurs.find(c => c.id === editingCourse.chauffeur_id);
    const newChauffeur = chauffeurs.find(c => c.id === replaceChauffeurId);
    // Garde-fou : une course demarree ou terminee ne doit pas etre "remplacee"
    // (cela effacerait sa realisation et fausserait la facturation).
    if (['en_cours', 'termine', 'terminee'].includes(editingCourse.statut_realisation || '')) {
      alert('Remplacement impossible : la course est deja demarree ou terminee. Creez plutot une nouvelle course pour le remplacant.');
      return;
    }
    // On marque l'originale remplacee de facon CONDITIONNELLE et controlee : si
    // l'update echoue (0 ligne / RLS), on n'insere PAS le remplacant (sinon deux
    // courses actives au meme horaire, les deux chauffeurs se presentent).
    // `or(is.null, neq)` et non `neq` seul : en SQL `colonne <> 'remplace'` est
    // NULL (donc faux) quand la colonne est NULL -> la course serait injustement
    // consideree comme non modifiable.
    const { error: updErr, count: updCount } = await supabase
      .from('courses')
      .update({ statut_realisation: 'remplace', motif_non_realisation: replaceMotif }, { count: 'exact' })
      .eq('id', editingCourse.id)
      .or('statut_realisation.is.null,statut_realisation.neq.remplace');
    if (updErr) {
      console.error('[Planning] remplacement, update originale:', updErr);
      alert(`Remplacement impossible : ${updErr.message}${updErr.code ? ` (code ${updErr.code})` : ''}`);
      return;
    }
    if (!updCount) {
      // Cas le plus frequent : la course vient d'etre remplacee ailleurs (appli
      // coordinateur) et l'ecran affiche encore l'ancien etat -> on recharge.
      alert("Remplacement impossible : cette course a deja ete remplacee (peut-etre depuis l'appli coordinateur). Le planning est recharge, verifiez l'etat a jour.");
      setShowReplace(false);
      setShowForm(false);
      loadCourses();
      return;
    }
    // Duplicate course onto the new chauffeur ; on recopie is_brouillon / is_astreinte
    // (remplacer un brouillon ne doit pas publier immediatement une course).
    const { error: insErr } = await supabase.from('courses').insert({
      date_heure: editingCourse.date_heure,
      depart: editingCourse.depart,
      arrivee: editingCourse.arrivee,
      statut_planification: 'non_planifie',
      statut_realisation: 'programme',
      montant: editingCourse.montant,
      notes: editingCourse.notes ? `[Remplacement] ${editingCourse.notes}` : '[Remplacement]',
      chauffeur_id: replaceChauffeurId,
      client_id: editingCourse.client_id,
      ligne_id: editingCourse.ligne_id,
      periode: editingCourse.periode,
      duree_minutes: editingCourse.duree_minutes,
      is_brouillon: editingCourse.is_brouillon || false,
      is_astreinte: editingCourse.is_astreinte || false,
      user_id: user.id,
    });
    if (insErr) {
      // On tente de revenir en arriere pour ne pas laisser une course "fantome".
      await supabase.from('courses').update({ statut_realisation: 'programme', motif_non_realisation: null }).eq('id', editingCourse.id);
      console.error('[Planning] remplacement, creation du remplacant:', insErr);
      alert(`Remplacement impossible (creation du remplacant) : ${insErr.message}${insErr.code ? ` (code ${insErr.code})` : ''}`);
      return;
    }
    await logAction('replace', 'courses', editingCourse.id, `Remplacement: ${oldChauffeur ? `${oldChauffeur.prenom} ${oldChauffeur.nom}` : '?'} → ${newChauffeur ? `${newChauffeur.prenom} ${newChauffeur.nom}` : '?'} (${editingCourse.depart} → ${editingCourse.arrivee})`, editingCourse as unknown as Record<string, unknown>, { chauffeur_id: replaceChauffeurId, statut_planification: 'non_planifie' });
    setShowReplace(false);
    setShowForm(false);
    setReplaceChauffeurId('');
    setReplaceMotif('');
    loadCourses();
  }

  // Resize handlers
  const handleResizeStart = useCallback((e: React.MouseEvent, courseId: string, containerEl: HTMLElement) => {
    e.stopPropagation();
    e.preventDefault();
    const courseEl = e.currentTarget.parentElement;
    if (!courseEl) return;
    resizeRef.current = {
      startX: e.clientX,
      startWidth: courseEl.offsetWidth,
      courseId,
      containerWidth: containerEl.offsetWidth,
    };
    setResizingId(courseId);

    const handleMouseMove = (ev: MouseEvent) => {
      if (!resizeRef.current) return;
      const delta = ev.clientX - resizeRef.current.startX;
      const newWidth = Math.max(80, resizeRef.current.startWidth + delta);
      const el = document.querySelector(`[data-course-id="${resizeRef.current.courseId}"]`) as HTMLElement;
      if (el) el.style.width = `${newWidth}px`;
    };

    const handleMouseUp = async (ev: MouseEvent) => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      if (!resizeRef.current) return;
      const delta = ev.clientX - resizeRef.current.startX;
      const newWidth = Math.max(80, resizeRef.current.startWidth + delta);
      const pxPerHour = resizeRef.current.containerWidth / TOTAL_HOURS;
      const newDurationHours = newWidth / pxPerHour;
      const newDurationMinutes = Math.max(15, Math.round(newDurationHours * 60 / 15) * 15);

      await supabase.from('courses').update({ duree_minutes: newDurationMinutes }).eq('id', resizeRef.current.courseId);
      resizeRef.current = null;
      setResizingId(null);
      loadCourses();
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
  }, []);

  // Filtering
  const filteredChauffeurs = useMemo(() => {
    // Les chauffeurs desactives ne doivent plus apparaitre dans le planning.
    let result = chauffeurs.filter(c => c.statut === 'actif');
    if (lineFilter !== 'all') {
      // Tri par la ligne DE LA COURSE (pas seulement la ligne par defaut du
      // chauffeur) : un chauffeur permute temporairement sur une autre ligne
      // apparait des qu'il a une course sur la ligne filtree.
      const chauffeurIdsOnLine = new Set(
        courses.filter(c => c.ligne_id === lineFilter && c.chauffeur_id).map(c => c.chauffeur_id as string)
      );
      // Un coordinateur n'a pas de course a lui : sans ces deux lignes, D10
      // (ligne par defaut L3) disparaissait du planning des qu'on filtrait sur
      // la L4 qu'il coordonne le samedi matin. Idem pour une astreinte prise
      // sur une autre ligne que sa ligne d'affectation.
      astreintes.forEach(a => { if (a.ligne_id === lineFilter && a.chauffeur_id) chauffeurIdsOnLine.add(a.chauffeur_id); });
      coordCreneaux.forEach(cc => { if (cc.ligne_id === lineFilter && cc.coordinateur_id) chauffeurIdsOnLine.add(cc.coordinateur_id); });
      result = result.filter(c => c.ligne_id === lineFilter || chauffeurIdsOnLine.has(c.id));
    }
    if (chauffeurFilter !== 'all') {
      result = result.filter(c => c.id === chauffeurFilter);
    }
    return result;
  }, [chauffeurs, courses, astreintes, coordCreneaux, lineFilter, chauffeurFilter]);

  const filteredCourses = useMemo(() => {
    let result = courses;
    if (lineFilter !== 'all') {
      result = result.filter(c => c.ligne_id === lineFilter);
    }
    if (chauffeurFilter !== 'all') {
      result = result.filter(c => c.chauffeur_id === chauffeurFilter);
    }
    if (periodeFilter !== 'all') {
      result = result.filter(c => c.periode === periodeFilter);
    }
    return result;
  }, [courses, lineFilter, chauffeurFilter, periodeFilter]);

  // Astreintes / creneaux coordinateur en BROUILLON publiables selon les filtres
  // a l'ecran (memes regles que les courses : ligne + chauffeur). Le filtre de
  // periode AM/PM ne s'applique pas a ces objets : ils ne portent pas de periode
  // -> on ne les publie qu'en filtre "tout" ou "Astr." (astreintes uniquement).
  const publishableAstreintes = useMemo(() => {
    if (periodeFilter === 'matin' || periodeFilter === 'apres_midi') return [];
    return astreintes.filter(a =>
      a.is_brouillon
      && (lineFilter === 'all' || a.ligne_id === lineFilter)
      && (chauffeurFilter === 'all' || a.chauffeur_id === chauffeurFilter)
    );
  }, [astreintes, lineFilter, chauffeurFilter, periodeFilter]);

  const publishableCreneaux = useMemo(() => {
    if (periodeFilter !== 'all') return [];
    return coordCreneaux.filter(cc =>
      cc.is_brouillon
      && (lineFilter === 'all' || cc.ligne_id === lineFilter)
      && (chauffeurFilter === 'all' || cc.coordinateur_id === chauffeurFilter)
    );
  }, [coordCreneaux, lineFilter, chauffeurFilter, periodeFilter]);

  // Memes regles, en sens inverse : ce qui est PUBLIE et peut redevenir brouillon.
  const unpublishableAstreintes = useMemo(() => {
    if (periodeFilter === 'matin' || periodeFilter === 'apres_midi') return [];
    return astreintes.filter(a =>
      !a.is_brouillon
      && (lineFilter === 'all' || a.ligne_id === lineFilter)
      && (chauffeurFilter === 'all' || a.chauffeur_id === chauffeurFilter)
    );
  }, [astreintes, lineFilter, chauffeurFilter, periodeFilter]);

  const unpublishableCreneaux = useMemo(() => {
    if (periodeFilter !== 'all') return [];
    return coordCreneaux.filter(cc =>
      !cc.is_brouillon
      && (lineFilter === 'all' || cc.ligne_id === lineFilter)
      && (chauffeurFilter === 'all' || cc.coordinateur_id === chauffeurFilter)
    );
  }, [coordCreneaux, lineFilter, chauffeurFilter, periodeFilter]);

  const chauffeursByLigne = useMemo(() => {
    const groups: Map<string | null, Chauffeur[]> = new Map();
    filteredChauffeurs.forEach(c => {
      // Quand une ligne est filtree, on regroupe tout le monde sous cette ligne
      // (la ligne de la course), pas sous la ligne par defaut de chaque chauffeur.
      const key = lineFilter !== 'all' ? lineFilter : c.ligne_id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(c);
    });
    return groups;
  }, [filteredChauffeurs, lineFilter]);

  // Appariement course remplacee <-> course de remplacement. Le remplacement ne
  // stocke aucun lien en base : il cree une seconde course au MEME horaire, sur
  // le meme trajet, avec la note "[Remplacement]". On rapproche donc les deux
  // par (horaire + trajet + ligne), ce qui suffit pour afficher "remplace par
  // X" et "remplacement de Y" (demande de la direction).
  const liensRemplacement = useMemo(() => {
    const cle = (c: Course) => `${c.date_heure}|${c.depart}|${c.arrivee}|${c.ligne_id || ''}`;
    const remplacantsParCle = new Map<string, Course[]>();
    courses.forEach(c => {
      if ((c.notes || '').startsWith('[Remplacement]')) {
        const k = cle(c);
        remplacantsParCle.set(k, [...(remplacantsParCle.get(k) || []), c]);
      }
    });
    const remplacePar = new Map<string, string>();  // course remplacee -> chauffeur remplacant
    const remplaceDe = new Map<string, string>();   // course de remplacement -> chauffeur remplace
    courses.forEach(c => {
      if ((c.statut_realisation || c.statut) !== 'remplace') return;
      const candidats = remplacantsParCle.get(cle(c)) || [];
      const rempl = candidats.find(r => r.chauffeur_id && r.chauffeur_id !== c.chauffeur_id);
      if (rempl?.chauffeur_id) {
        remplacePar.set(c.id, rempl.chauffeur_id);
        if (c.chauffeur_id) remplaceDe.set(rempl.id, c.chauffeur_id);
      }
    });
    return { remplacePar, remplaceDe };
  }, [courses]);

  const libelleChauffeur = (id: string | null | undefined) => {
    const c = chauffeurs.find(x => x.id === id);
    return c ? `${c.code} ${c.nom} ${c.prenom}`.trim() : '';
  };

  function getCourseForChauffeur(chauffeurId: string, date?: Date): Course[] {
    return filteredCourses.filter(c => {
      if (c.chauffeur_id !== chauffeurId) return false;
      if (date) return isSameDay(parseCourseDate(c.date_heure), date);
      return true;
    });
  }

  // Courses sans chauffeur affecte: elles n'apparaissent dans aucune colonne
  // chauffeur (donc invisibles/non supprimables). On applique ligne + periode
  // mais PAS le filtre chauffeur, pour les garder atteignables et cliquables.
  const unassignedCoursesBase = useMemo(() => {
    let result = courses.filter(c => !c.chauffeur_id);
    if (lineFilter !== 'all') result = result.filter(c => c.ligne_id === lineFilter);
    if (periodeFilter !== 'all') result = result.filter(c => c.periode === periodeFilter);
    return result;
  }, [courses, lineFilter, periodeFilter]);

  function getUnassignedCourses(date?: Date): Course[] {
    return unassignedCoursesBase.filter(c => {
      if (date) return isSameDay(parseCourseDate(c.date_heure), date);
      return true;
    });
  }

  function getCoursePosition(course: Course): { left: string; width: string } {
    // Position sur la grille selon l'heure de MAYOTTE (pas l'heure du navigateur).
    const h = mHour(course.date_heure);
    const startOffset = h - START_HOUR;
    const duration = (course.duree_minutes || 60) / 60;
    return {
      left: `${(Math.max(0, startOffset) / TOTAL_HOURS) * 100}%`,
      width: `${(duration / TOTAL_HOURS) * 100}%`,
    };
  }

  // Jours (ancres a midi Mayotte) : getDay()/getDate() au rendu tombent sur le bon jour.
  const weekDays = useMemo(() => {
    const monday = mMondayStr(currentDate);
    return Array.from({ length: 7 }, (_, i) => mNoon(mAddDaysStr(monday, i)));
  }, [currentDate]);

  const monthDays = useMemo(() => {
    const p = mParts(currentDate);
    const days: Date[] = [];
    let ds = `${p.y}-${p2(p.mo + 1)}-01`;
    while (mParts(mNoon(ds)).mo === p.mo) { days.push(mNoon(ds)); ds = mAddDaysStr(ds, 1); }
    return days;
  }, [currentDate]);

  const headerTitle = (view === 'jour' || view === 'liste')
    ? formatDateFr(currentDate)
    : view === 'semaine'
      ? `Sem. du ${formatDateFr(getMonday(currentDate))}`
      : `${['Janvier','Fevrier','Mars','Avril','Mai','Juin','Juillet','Aout','Septembre','Octobre','Novembre','Decembre'][currentDate.getMonth()]} ${currentDate.getFullYear()}`;

  const nonPlanifieCount = courses.filter(c => c.statut_planification === 'non_planifie').length;
  // Brouillons de la periode affichee, TOUS types confondus (courses, astreintes,
  // creneaux coordinateur) -> conditionne l'affichage du bouton Publier.
  const brouillonCount = courses.filter(c => c.is_brouillon).length
    + astreintes.filter(a => a.is_brouillon).length
    + coordCreneaux.filter(cc => cc.is_brouillon).length;
  // Nombre de brouillons reellement publiables selon la selection courante
  // (courses cochees, sinon filtres ligne/chauffeur/periode) -> compteur du bouton.
  const usingCourseSelection = selectMode && selectedCourseIds.size > 0;
  const publishableCount = (usingCourseSelection
    ? filteredCourses.filter(c => selectedCourseIds.has(c.id))
    : filteredCourses).filter(c => c.is_brouillon).length
    + (usingCourseSelection ? 0 : publishableAstreintes.length + publishableCreneaux.length);
  const publishScoped = publishableCount !== brouillonCount || usingCourseSelection;
  // Elements publies (donc depubliables) du perimetre courant. Les courses
  // demarrees/terminees sont exclues : on ne masque pas un travail deja fait.
  const unpublishableCount = (usingCourseSelection
    ? filteredCourses.filter(c => selectedCourseIds.has(c.id))
    : filteredCourses).filter(c => !c.is_brouillon && !['en_cours', 'termine', 'terminee'].includes(c.statut_realisation || '')).length
    + (usingCourseSelection ? 0 : unpublishableAstreintes.length + unpublishableCreneaux.length);

  const periodeLabels: Record<string, string> = {
    matin: 'AM',
    apres_midi: 'PM',
    astreinte: 'Astr.',
  };

  return (
    <div className="space-y-4 -m-8 p-0">
      {/* Draft mode banner */}
      {draftMode && (
        <div className="mx-6 mt-4 px-4 py-2.5 bg-blue-50 border border-blue-200 rounded-lg flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileEdit className="w-4 h-4 text-blue-600" />
            <span className="text-sm font-medium text-blue-800">Mode brouillon actif</span>
            <span className="text-xs text-blue-600">Les courses creees ne seront pas visibles par les chauffeurs</span>
          </div>
          <button onClick={() => setDraftMode(false)} className="text-xs text-blue-600 hover:text-blue-800 font-medium underline">Quitter</button>
        </div>
      )}
      {/* Header */}
      <div className="px-6 pt-6 pb-4 bg-white border-b border-gray-100">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-1">
              <button onClick={() => navigate(-1)} className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors"><ChevronLeft className="w-4 h-4" /></button>
              <button onClick={goToday} className="px-3 py-1.5 text-xs font-medium border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors">Aujourd'hui</button>
              <button onClick={() => navigate(1)} className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors"><ChevronRight className="w-4 h-4" /></button>
              {/* Choix direct d'une date dans le calendrier du navigateur : aller
                  au 12 du mois prochain ne demande plus 40 clics sur la fleche. */}
              <input
                type="date"
                value={mDateStr(currentDate)}
                onChange={(e) => { if (e.target.value) setCurrentDate(mNoon(e.target.value)); }}
                title="Aller a une date"
                className="ml-1 px-2 py-1.5 text-xs border border-gray-200 rounded-lg text-gray-700 focus:ring-2 focus:ring-amber-500 outline-none"
              />
            </div>
            <div>
              <p className="text-[10px] text-gray-500 uppercase tracking-wide font-semibold">Planning {view === 'jour' ? 'Journee' : view === 'semaine' ? 'Semaine' : view === 'mois' ? 'Mois' : 'Liste'}</p>
              <h1 className="text-lg font-bold text-gray-900">{headerTitle}</h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex border border-gray-200 rounded-lg overflow-hidden">
              {(['jour', 'semaine', 'mois', 'liste'] as ViewMode[]).map(v => (
                <button key={v} onClick={() => setView(v)} className={`px-3 py-1.5 text-xs font-medium transition-colors ${view === v ? 'bg-gray-900 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}>
                  {v === 'jour' ? 'Jour' : v === 'semaine' ? 'Semaine' : v === 'mois' ? 'Mois' : 'Liste'}
                </button>
              ))}
            </div>
            <button onClick={openDuplicate} className="px-3 py-1.5 text-xs font-medium border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors flex items-center gap-1.5">
              <Copy className="w-3.5 h-3.5" /> Dupliquer
            </button>
            <button onClick={() => window.print()} className="px-3 py-1.5 text-xs font-medium border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors flex items-center gap-1.5">
              <Printer className="w-3.5 h-3.5" /> Imprimer
            </button>
            <button onClick={handleExportCSV} className="px-3 py-1.5 text-xs font-medium border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors flex items-center gap-1.5">
              <Download className="w-3.5 h-3.5" /> Exporter
            </button>
            <button onClick={() => importInputRef.current?.click()} className="px-3 py-1.5 text-xs font-medium border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors flex items-center gap-1.5">
              <Upload className="w-3.5 h-3.5" /> Importer
            </button>
            <input ref={importInputRef} type="file" accept=".csv" onChange={handleImportCSV} className="hidden" />
            <button
              onClick={() => setDraftMode(!draftMode)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 border ${draftMode ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'}`}
            >
              <FileEdit className="w-3.5 h-3.5" /> {draftMode ? 'Mode brouillon' : 'Brouillon'}
            </button>
            {brouillonCount > 0 && (
              <button
                onClick={publishDrafts}
                title={publishScoped ? `Publie ${publishableCount} brouillon(s) de la selection courante (sur ${brouillonCount})` : 'Publie tous les brouillons de la periode'}
                className="px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition-colors flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" /> {publishScoped ? `Publier selection (${publishableCount})` : `Publier (${brouillonCount})`}
              </button>
            )}
            {unpublishableCount > 0 && (
              <button
                onClick={unpublishSelection}
                title={`Repasse ${unpublishableCount} element(s) publie(s) en brouillon (perimetre affiche). Les courses demarrees ou terminees sont exclues.`}
                className="px-3 py-1.5 text-xs font-medium border border-amber-300 text-amber-700 bg-amber-50 hover:bg-amber-100 rounded-lg transition-colors flex items-center gap-1.5"
              >
                <Undo2 className="w-3.5 h-3.5" /> Depublier ({unpublishableCount})
              </button>
            )}
            <button onClick={openAstreinteForm} className="px-3 py-1.5 text-xs font-medium bg-gray-800 hover:bg-gray-900 text-white rounded-lg transition-colors flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5" /> Astreinte
            </button>
            <button onClick={openCoordForm} className="px-3 py-1.5 text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors flex items-center gap-1.5">
              <UserCheck className="w-3.5 h-3.5" /> Coordinateur
            </button>
            <button onClick={() => openCreate()} className="px-4 py-1.5 text-xs font-medium bg-amber-600 hover:bg-amber-700 text-white rounded-lg transition-colors flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5" /> Course
            </button>
            <button onClick={() => { setSelectMode(!selectMode); setSelectedCourseIds(new Set()); }} className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 border ${selectMode ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'}`}>
              <CheckSquare className="w-3.5 h-3.5" /> {selectMode ? 'Quitter' : 'Selection'}
            </button>
            {selectMode && (
              <select
                value=""
                onChange={(e) => selectAllForChauffeur(e.target.value)}
                title="Cocher toutes les courses non realisees d'un chauffeur (vue affichee)"
                className="px-2 py-1.5 text-xs font-medium bg-white text-gray-700 border border-gray-200 rounded-lg outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">Tout sélectionner pour…</option>
                {chauffeurs.map(c => <option key={c.id} value={c.id}>{c.code} — {c.prenom} {c.nom}</option>)}
              </select>
            )}
            {selectMode && selectedCourseIds.size > 0 && (
              <>
                <select
                  value={reassignTargetId}
                  onChange={(e) => setReassignTargetId(e.target.value)}
                  className="px-2 py-1.5 text-xs font-medium bg-white text-gray-700 border border-gray-200 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="">Réaffecter à…</option>
                  {chauffeurs.map(c => <option key={c.id} value={c.id}>{c.code} — {c.prenom} {c.nom}</option>)}
                </select>
                <button onClick={handleBatchReassign} disabled={!reassignTargetId} className="px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-lg transition-colors flex items-center gap-1.5">
                  <ArrowLeftRight className="w-3.5 h-3.5" /> Réaffecter ({selectedCourseIds.size})
                </button>
                <button onClick={handleBatchDelete} className="px-3 py-1.5 text-xs font-medium bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors flex items-center gap-1.5">
                  <Trash2 className="w-3.5 h-3.5" /> Supprimer ({selectedCourseIds.size})
                </button>
              </>
            )}
          </div>
        </div>

        {/* Filters row */}
        <div className="flex items-center gap-3 mt-3">
          {/* Line filters */}
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] text-gray-500 uppercase font-semibold">Ligne</span>
            <button onClick={() => setLineFilter('all')} className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${lineFilter === 'all' ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
              Tous
            </button>
            {lignes.map(l => (
              <button key={l.id} onClick={() => setLineFilter(l.id)} className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${lineFilter === l.id ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                {l.code}
              </button>
            ))}
          </div>

          <div className="w-px h-5 bg-gray-200" />

          {/* Periode filters */}
          <div className="flex items-center gap-1.5">
            <button onClick={() => setPeriodeFilter('all')} className={`px-2 py-1 rounded text-[10px] font-bold transition-colors ${periodeFilter === 'all' ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>■</button>
            <button onClick={() => setPeriodeFilter('matin')} className={`px-2 py-1 rounded text-[10px] font-medium transition-colors ${periodeFilter === 'matin' ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>AM</button>
            <button onClick={() => setPeriodeFilter('apres_midi')} className={`px-2 py-1 rounded text-[10px] font-medium transition-colors ${periodeFilter === 'apres_midi' ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>PM</button>
            <button onClick={() => setPeriodeFilter('astreinte')} className={`px-2 py-1 rounded text-[10px] font-medium transition-colors ${periodeFilter === 'astreinte' ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>Astr.</button>
          </div>

          <div className="w-px h-5 bg-gray-200" />

          {/* Chauffeur filter */}
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] text-gray-500 uppercase font-semibold">Chauffeur</span>
            <select
              value={chauffeurFilter}
              onChange={(e) => setChauffeurFilter(e.target.value)}
              className="text-xs border border-gray-200 rounded-lg px-2 py-1 bg-white focus:outline-none focus:border-amber-500"
            >
              <option value="all">Tous</option>
              {chauffeurs.filter(c => c.statut === 'actif').map(c => (
                <option key={c.id} value={c.id}>{c.code} - {c.prenom} {c.nom}</option>
              ))}
            </select>
          </div>

          {/* Brouillon badge */}
          {brouillonCount > 0 && (
            <span className="ml-2 text-[10px] px-2 py-0.5 border border-blue-300 bg-blue-50 text-blue-700 rounded font-medium">
              Brouillons ({brouillonCount})
            </span>
          )}

          {/* Non planifie badge */}
          {nonPlanifieCount > 0 && (
            <span className="ml-2 text-[10px] px-2 py-0.5 border border-amber-300 text-amber-700 rounded font-medium">
              Non planifie ({nonPlanifieCount})
            </span>
          )}
        </div>
      </div>

      {/* Day View - Timeline */}
      {view === 'jour' && (
        <div className="px-6 pb-6">
          <div className="flex border-b border-gray-200 bg-gray-50 rounded-t-lg overflow-hidden">
            <div className="w-60 flex-shrink-0 px-3 py-2 border-r border-gray-200">
              <span className="text-[10px] text-gray-500 uppercase font-semibold">{formatDateFr(currentDate)}</span>
            </div>
            <div className="flex-1 flex">
              {HOURS.map(h => (
                <div key={h} className="flex-1 text-center border-r border-gray-100 py-2">
                  <span className="text-[10px] text-gray-500 font-medium">{h.toString().padStart(2, '0')}h</span>
                </div>
              ))}
            </div>
            <div className="w-16 flex-shrink-0" />
          </div>

          <div className="border border-t-0 border-gray-200 rounded-b-lg overflow-hidden">
            {Array.from(chauffeursByLigne.entries()).map(([ligneId, chauffs]) => {
              const ligne = ligneId ? lignes.find(l => l.id === ligneId) : null;
              return (
                <div key={ligneId || 'none'}>
                  <div className="flex items-center gap-2 px-3 py-1.5 bg-gray-50 border-b border-gray-100">
                    {ligne && <span className="w-2 h-2 rounded-full" style={{ backgroundColor: ligne.couleur }} />}
                    <span className="text-[10px] font-semibold text-gray-600 uppercase tracking-wide">
                      {ligne ? `${ligne.code}  ${ligne.depart} ↔ ${ligne.arrivee}` : 'Sans ligne'}
                    </span>
                    <span className="text-[10px] text-gray-400 ml-auto">{chauffs.length} chauffeur{chauffs.length > 1 ? 's' : ''}</span>
                  </div>

                  {chauffs.map(ch => {
                    const chCourses = getCourseForChauffeur(ch.id, currentDate);
                    return (
                      <div key={ch.id} className="flex border-b border-gray-50 hover:bg-amber-50/30 transition-colors group">
                        <div className="w-60 flex-shrink-0 px-3 py-2.5 border-r border-gray-100">
                          <div className="flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-amber-500" />
                            <span className="inline-flex items-center justify-center px-1.5 py-0.5 rounded text-[9px] font-bold border" style={{ borderColor: ligne?.couleur || '#ccc', color: ligne?.couleur || '#666' }}>
                              {ch.code || '?'}
                            </span>
                            <span className="text-sm font-semibold text-gray-900">{ch.nom} {ch.prenom}</span>
                          </div>
                          <div className="flex items-center gap-1.5 mt-0.5 ml-4">
                            {ligne && <span className="text-[10px] px-1.5 py-0.5 rounded border" style={{ borderColor: ligne.couleur, color: ligne.couleur }}>{ligne.code}</span>}
                            <span className="text-[10px] text-gray-400">{ligne ? `${ligne.depart}→${ligne.arrivee}` : ''}</span>
                          </div>
                        </div>
                        <div
                          className="flex-1 relative min-h-[52px] cursor-pointer"
                          onClick={() => { if (!selectMode) openCreate(ch.id); }}
                          data-timeline-container={ch.id}
                        >
                          <div className="absolute inset-0 flex pointer-events-none">
                            {HOURS.map(h => (
                              <div key={h} className="flex-1 border-r border-gray-50" />
                            ))}
                          </div>
                          {chCourses.map(course => {
                            const pos = getCoursePosition(course);
                            const time = fmtHM(course.date_heure);
                            const isNonPlanifie = course.statut_planification === 'non_planifie';
                            const isRemplacee = course.statut_realisation === 'remplace';
                            const isBrouillon = course.is_brouillon;
                            const isTerminee = course.statut_realisation === 'termine';
                            const isEnRetard = course.statut === 'en_retard';
                            const isEnCours = !isTerminee && !isRemplacee && (isEnRetard || course.statut === 'en_cours' || course.statut_realisation === 'en_cours');
                            const bgColor = isBrouillon ? '#3b82f6' : isRemplacee ? '#f87171' : isNonPlanifie ? '#9ca3af' : (ligne?.couleur || '#d97706');
                            // Vue jour : "Rempl." restait seul, sans dire par qui
                            // (ticket du 17/09). Code du remplacant / du remplace
                            // sur le bloc, nom complet dans l'infobulle.
                            const remplacantId = liensRemplacement.remplacePar.get(course.id);
                            const remplaceId = liensRemplacement.remplaceDe.get(course.id);
                            const codeChauffeur = (id?: string) => chauffeurs.find(x => x.id === id)?.code || '';
                            return (
                              <div
                                key={course.id}
                                data-course-id={course.id}
                                title={[
                                  `${time} ${course.depart} → ${course.arrivee}`,
                                  remplacantId ? `Remplace par ${libelleChauffeur(remplacantId)}` : '',
                                  remplaceId ? `Remplace ${libelleChauffeur(remplaceId)}` : '',
                                ].filter(Boolean).join(' — ')}
                                onClick={(e) => { e.stopPropagation(); onCourseClick(course); }}
                                className={`absolute top-1 bottom-1 rounded cursor-pointer flex items-center px-2 gap-1 text-white text-[10px] font-medium overflow-hidden shadow-sm hover:shadow-md transition-shadow select-none ${isNonPlanifie ? 'border-2 border-dashed border-gray-500' : ''} ${isBrouillon ? 'border-2 border-dashed border-blue-300 opacity-75' : ''} ${isRemplacee ? 'opacity-60' : ''} ${isTerminee ? 'opacity-80 ring-2 ring-emerald-300 ring-inset' : ''} ${isEnCours ? 'ring-2 ring-emerald-400 ring-inset' : ''} ${selectMode && selectedCourseIds.has(course.id) ? 'ring-2 ring-blue-700 ring-offset-1' : ''}`}
                                style={{ left: pos.left, width: pos.width, minWidth: '80px', backgroundColor: bgColor }}
                              >
                                <span className={`truncate flex-1 ${isRemplacee ? 'line-through' : ''}`}>
                                  {isBrouillon ? '✎' : isRemplacee ? '⟳' : isTerminee ? '✓' : isEnCours ? '●' : '▶'} {course.depart} → {course.arrivee} · {time}
                                </span>
                                <span className="bg-white/20 px-1 rounded text-[9px] flex-shrink-0">{course.duree_minutes}m</span>
                                {isBrouillon && (
                                  <span className="bg-white/30 px-1 rounded text-[9px] flex-shrink-0">Brouillon</span>
                                )}
                                {isRemplacee && (
                                  <span className="bg-white/30 px-1 rounded text-[9px] flex-shrink-0">Rempl.{remplacantId ? ` → ${codeChauffeur(remplacantId)}` : ''}</span>
                                )}
                                {remplaceId && (
                                  <span className="bg-white/30 px-1 rounded text-[9px] flex-shrink-0">a la place de {codeChauffeur(remplaceId)}</span>
                                )}
                                {isTerminee && (
                                  <span className="bg-white/90 text-emerald-700 px-1 rounded text-[9px] font-semibold flex-shrink-0">✓ Fait</span>
                                )}
                                {isEnCours && (
                                  <span className={`bg-white/90 px-1 rounded text-[9px] font-semibold flex-shrink-0 ${isEnRetard ? 'text-red-700' : 'text-emerald-700'}`}>{isEnRetard ? '● Retard' : '● En cours'}</span>
                                )}
                                {!isRemplacee && course.periode && (
                                  <span className="bg-white/20 px-1 rounded text-[9px] flex-shrink-0">{periodeLabels[course.periode] || ''}</span>
                                )}
                                {/* Resize handle */}
                                <div
                                  className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-white/30 transition-colors"
                                  onMouseDown={(e) => {
                                    const container = document.querySelector(`[data-timeline-container="${ch.id}"]`) as HTMLElement;
                                    if (container) handleResizeStart(e, course.id, container);
                                  }}
                                  onClick={(e) => e.stopPropagation()}
                                />
                              </div>
                            );
                          })}
                          {/* Astreinte periods */}
                          {astreintes
                            .filter(a => a.chauffeur_id === ch.id)
                            .map(a => {
                              const aStart = new Date(a.date_debut);
                              const aEnd = new Date(a.date_fin);
                              const dayStart = new Date(new Date(mMidnightISO(mDateStr(currentDate))).getTime() + START_HOUR * 3600000);
                              const startH = Math.max(0, (aStart.getTime() - dayStart.getTime()) / 3600000);
                              const endH = Math.min(TOTAL_HOURS, (aEnd.getTime() - dayStart.getTime()) / 3600000);
                              if (endH <= 0 || startH >= TOTAL_HOURS) return null;
                              const left = `${(Math.max(0, startH) / TOTAL_HOURS) * 100}%`;
                              const width = `${((Math.min(TOTAL_HOURS, endH) - Math.max(0, startH)) / TOTAL_HOURS) * 100}%`;
                              const aLigne = lignes.find(l => l.id === a.ligne_id);
                              return (
                                <div
                                  key={`astr-${a.id}`}
                                  onClick={(e) => { e.stopPropagation(); openAstreinteEdit(a); }}
                                  className={`absolute top-0 bottom-0 rounded cursor-pointer flex items-center px-2 gap-1 hover:ring-2 hover:ring-gray-400 transition-shadow ${a.is_brouillon ? 'border-2 border-dashed border-gray-400' : ''}`}
                                  style={{ left, width, minWidth: '60px', backgroundColor: 'rgba(31, 41, 55, 0.12)' }}
                                >
                                  <span className="text-[9px] font-bold text-gray-700 truncate">
                                    Astreinte {aLigne ? aLigne.code : ''}
                                  </span>
                                  {a.is_brouillon && <span className="text-[8px] text-gray-500 bg-white/70 px-1 rounded">Brouillon</span>}
                                  {a.notes && <span className="text-[8px] text-gray-500 truncate">{a.notes}</span>}
                                </div>
                              );
                            })}
                          {/* Creneaux de coordination (bande indigo en haut de la ligne) */}
                          {coordCreneaux
                            .filter(cc => cc.coordinateur_id === ch.id)
                            .map(cc => {
                              const cStart = new Date(cc.date_debut);
                              const cEnd = new Date(cc.date_fin);
                              const dayStart = new Date(new Date(mMidnightISO(mDateStr(currentDate))).getTime() + START_HOUR * 3600000);
                              const startH = Math.max(0, (cStart.getTime() - dayStart.getTime()) / 3600000);
                              const endH = Math.min(TOTAL_HOURS, (cEnd.getTime() - dayStart.getTime()) / 3600000);
                              if (endH <= 0 || startH >= TOTAL_HOURS) return null;
                              const left = `${(Math.max(0, startH) / TOTAL_HOURS) * 100}%`;
                              const width = `${((Math.min(TOTAL_HOURS, endH) - Math.max(0, startH)) / TOTAL_HOURS) * 100}%`;
                              const ccLigne = lignes.find(l => l.id === cc.ligne_id);
                              return (
                                <div
                                  key={`coord-${cc.id}`}
                                  onClick={(e) => { e.stopPropagation(); openCoordEdit(cc); }}
                                  title={`Coordination ${ccLigne ? ccLigne.code : ''}`}
                                  className={`absolute top-0 h-[14px] rounded-b cursor-pointer flex items-center px-1.5 gap-1 z-10 hover:ring-2 hover:ring-indigo-400 transition-shadow ${cc.is_brouillon ? 'border border-dashed border-indigo-300 opacity-80' : ''}`}
                                  style={{ left, width, minWidth: '50px', backgroundColor: 'rgba(79, 70, 229, 0.9)' }}
                                >
                                  <UserCheck className="w-2.5 h-2.5 text-white flex-shrink-0" />
                                  <span className="text-[8px] font-bold text-white truncate">
                                    {ccLigne ? ccLigne.code : 'Coord.'}
                                  </span>
                                </div>
                              );
                            })}
                        </div>
                        <div className="w-16 flex-shrink-0 flex items-center justify-center">
                          {chCourses.some(c => c.statut_planification === 'non_planifie') && (
                            <span className="text-[9px] text-amber-600 font-medium">⚠</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {filteredChauffeurs.length === 0 && (
              <div className="p-8 text-center text-gray-400 text-sm">Aucun chauffeur pour ce filtre</div>
            )}

            {/* Courses non affectees (sans chauffeur) */}
            {(() => {
              const unassigned = getUnassignedCourses(currentDate);
              if (unassigned.length === 0) return null;
              return (
                <div className="border-t-2 border-amber-200">
                  <div className="flex items-center gap-2 px-3 py-1.5 bg-amber-50 border-b border-amber-100">
                    <span className="w-2 h-2 rounded-full bg-amber-500" />
                    <span className="text-[10px] font-semibold text-amber-700 uppercase tracking-wide">Non affectees</span>
                    <span className="text-[10px] text-amber-600 ml-auto">{unassigned.length} a assigner</span>
                  </div>
                  <div className="flex border-b border-gray-50">
                    <div className="w-60 flex-shrink-0 px-3 py-2.5 border-r border-gray-100">
                      <div className="flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-amber-500" />
                        <span className="text-sm font-semibold text-amber-700">Sans chauffeur</span>
                      </div>
                      <p className="text-[10px] text-gray-400 mt-0.5 ml-4">Cliquer pour affecter / editer / supprimer</p>
                    </div>
                    <div className="flex-1 p-2 flex flex-wrap gap-1.5 content-start">
                      {unassigned.map(course => {
                        const ligne = course.ligne_id ? lignes.find(l => l.id === course.ligne_id) : null;
                        const time = fmtHM(course.date_heure);
                        const isNonPlanifie = course.statut_planification === 'non_planifie';
                        const isBrouillon = course.is_brouillon;
                        return (
                          <button
                            key={course.id}
                            type="button"
                            data-course-id={course.id}
                            onClick={() => onCourseClick(course)}
                            className={`flex items-center gap-1.5 px-2 py-1 rounded text-[10px] font-medium text-white cursor-pointer shadow-sm hover:shadow-md transition-shadow border-2 border-dashed ${isBrouillon ? 'border-blue-300' : 'border-amber-300'} ${selectMode && selectedCourseIds.has(course.id) ? 'ring-2 ring-blue-700 ring-offset-1' : ''}`}
                            style={{ backgroundColor: isBrouillon ? '#3b82f6' : '#f59e0b' }}
                          >
                            <span>{time}</span>
                            <span className="truncate max-w-[180px]">{course.depart} → {course.arrivee}</span>
                            {ligne && <span className="bg-white/20 px-1 rounded">{ligne.code}</span>}
                            <span className="bg-white/20 px-1 rounded">{course.duree_minutes}m</span>
                            {isNonPlanifie && <span className="bg-white/30 px-1 rounded">Non planifie</span>}
                            {isBrouillon && <span className="bg-white/30 px-1 rounded">Brouillon</span>}
                          </button>
                        );
                      })}
                    </div>
                    <div className="w-16 flex-shrink-0 flex items-center justify-center">
                      <span className="text-[9px] text-amber-600 font-medium">⚠</span>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Week View */}
      {view === 'semaine' && (
        <div className="px-6 pb-6">
          <div className="border border-gray-200 rounded-lg overflow-hidden">
            <div className="flex bg-gray-50 border-b border-gray-200">
              <div className="w-52 flex-shrink-0 px-3 py-2 border-r border-gray-200">
                <span className="text-[10px] text-gray-500 uppercase font-semibold">Chauffeur</span>
              </div>
              {weekDays.map(d => {
                const nJour = filteredCourses.filter(c => isSameDay(parseCourseDate(c.date_heure), d)).length;
                // (le detail effectues / non effectues est dans la ligne TOTAL en bas)
                return (
                  <div key={d.toISOString()} className={`flex-1 text-center py-2 border-r border-gray-100 ${isSameDay(d, new Date()) ? 'bg-amber-50' : ''}`}>
                    <p className="text-[10px] text-gray-500 uppercase">{['Dim','Lun','Mar','Mer','Jeu','Ven','Sam'][d.getDay()]}</p>
                    <p className={`text-sm font-bold ${isSameDay(d, new Date()) ? 'text-amber-600' : 'text-gray-900'}`}>{d.getDate()}</p>
                    <p className="text-[9px] text-gray-400" title="Trajets planifies ce jour (filtres compris)">{nJour} planifie{nJour > 1 ? 's' : ''}</p>
                  </div>
                );
              })}
            </div>

            {filteredChauffeurs.map(ch => {
              const ligne = ch.ligne_id ? lignes.find(l => l.id === ch.ligne_id) : null;
              // Les courses chargees couvrent exactement la semaine affichee.
              const semaine = compterTrajets(getCourseForChauffeur(ch.id));
              return (
                <div key={ch.id} className="flex border-b border-gray-50 hover:bg-gray-50/50">
                  <div className="w-52 flex-shrink-0 px-3 py-2 border-r border-gray-100">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[9px] px-1 py-0.5 rounded border font-bold" style={{ borderColor: ligne?.couleur || '#ccc', color: ligne?.couleur || '#666' }}>{ch.code}</span>
                      <span className="text-xs font-medium text-gray-900">{ch.nom} {ch.prenom}</span>
                    </div>
                    {/* Vocabulaire impose par la direction : planifies, non
                        effectues ou remplaces, remplacements, effectues. */}
                    <p className="text-[9px] mt-0.5 flex items-center gap-1.5 flex-wrap">
                      <span className={semaine.planifies > 0 ? 'text-gray-600 font-semibold' : 'text-gray-300'} title="Trajets planifies sur la semaine">
                        {semaine.planifies} planifie{semaine.planifies > 1 ? 's' : ''}
                      </span>
                      {semaine.effectues > 0 && (
                        <span className="text-emerald-600" title="Trajets qui ont eu lieu (termines, ou demarres et non clotures)">{semaine.effectues} effectue{semaine.effectues > 1 ? 's' : ''}</span>
                      )}
                      {semaine.nonEffectuesOuRemplaces > 0 && (
                        <span className="text-red-500" title={`Non effectues ou remplaces : ${semaine.nonEffectues} jamais parti(s), ${semaine.remplaces} repris par un remplacant`}>
                          {semaine.nonEffectuesOuRemplaces} non eff./rempl.
                        </span>
                      )}
                      {semaine.remplacements > 0 && (
                        <span className="text-amber-600" title="Trajets assures a la place d'un autre chauffeur">{semaine.remplacements} remplacement{semaine.remplacements > 1 ? 's' : ''}</span>
                      )}
                      {semaine.demarres > 0 && (
                        <span className="text-orange-600 font-medium" title="Trajets demarres et jamais clotures : comptes comme effectues, mais NON factures tant qu'ils ne sont pas clotures">
                          {semaine.demarres} a cloturer
                        </span>
                      )}
                    </p>
                  </div>
                  {weekDays.map(d => {
                    const dayCourses = getCourseForChauffeur(ch.id, d);
                    const dayAstreintes = astreintes.filter(a =>
                      a.chauffeur_id === ch.id && overlapsMDay(a.date_debut, a.date_fin, d));
                    return (
                      <div key={d.toISOString()} className={`flex-1 p-1 border-r border-gray-50 min-h-[40px] cursor-pointer ${isSameDay(d, new Date()) ? 'bg-amber-50/50' : ''}`} onClick={() => { if (!selectMode) { setCurrentDate(d); openCreate(ch.id); } }}>
                        {dayAstreintes.map(a => {
                          const aLigne = lignes.find(l => l.id === a.ligne_id);
                          return (
                            <div key={`astr-${a.id}`} className={`text-[8px] px-1 py-0.5 rounded mb-0.5 bg-gray-800 text-white truncate ${a.is_brouillon ? 'border border-dashed border-gray-400 opacity-60' : ''}`}>
                              Astr. {aLigne?.code || ''}
                            </div>
                          );
                        })}
                        {coordCreneaux
                          .filter(cc => cc.coordinateur_id === ch.id && overlapsMDay(cc.date_debut, cc.date_fin, d))
                          .map(cc => {
                            const ccLigne = lignes.find(l => l.id === cc.ligne_id);
                            return (
                              <div key={`coord-${cc.id}`} onClick={(e) => { e.stopPropagation(); openCoordEdit(cc); }} title={`Coordination ${ccLigne?.code || ''} ${fmtHM(cc.date_debut)} - ${fmtHM(cc.date_fin)}`} className={`text-[8px] px-1 py-0.5 rounded mb-0.5 bg-indigo-600 text-white truncate cursor-pointer ${cc.is_brouillon ? 'border border-dashed border-indigo-300 opacity-70' : ''}`}>
                                Coord. {ccLigne?.code || ''} {fmtHM(cc.date_debut)}
                              </div>
                            );
                          })}
                        {dayCourses.map(c => {
                          const isNonPlanifie = c.statut_planification === 'non_planifie';
                          const isRemplacee = c.statut_realisation === 'remplace';
                          const isBrouillon = c.is_brouillon;
                          const isTerminee = c.statut_realisation === 'termine';
                          const isEnCours = !isTerminee && !isRemplacee && (c.statut === 'en_cours' || c.statut === 'en_retard' || c.statut_realisation === 'en_cours');
                          return (
                            <div key={c.id} onClick={(e) => { e.stopPropagation(); onCourseClick(c); }}
                              // En vue semaine, le nom du remplacant n'apparaissait nulle part :
                              // il est desormais dans l'infobulle, comme le chauffeur remplace.
                              title={[
                                `${fmtHM(c.date_heure)} ${c.depart} → ${c.arrivee}`,
                                liensRemplacement.remplacePar.has(c.id) ? `Remplace par ${libelleChauffeur(liensRemplacement.remplacePar.get(c.id))}` : '',
                                liensRemplacement.remplaceDe.has(c.id) ? `Remplace ${libelleChauffeur(liensRemplacement.remplaceDe.get(c.id))}` : '',
                              ].filter(Boolean).join(' — ')}
                              className={`text-[9px] px-1 py-0.5 rounded mb-0.5 text-white truncate cursor-pointer ${isNonPlanifie ? 'border border-dashed border-gray-400' : ''} ${isBrouillon ? 'border border-dashed border-blue-300 opacity-75' : ''} ${isRemplacee ? 'opacity-50 line-through' : ''} ${isTerminee ? 'opacity-80 ring-1 ring-emerald-300 ring-inset' : ''} ${isEnCours ? 'ring-1 ring-emerald-400 ring-inset' : ''} ${selectMode && selectedCourseIds.has(c.id) ? 'ring-2 ring-blue-700' : ''}`} style={{ backgroundColor: isBrouillon ? '#3b82f6' : isRemplacee ? '#f87171' : isNonPlanifie ? '#9ca3af' : (ligne?.couleur || '#d97706') }}>
                              {isBrouillon ? '✎ ' : isRemplacee ? '⟳ ' : isTerminee ? '✓ ' : isEnCours ? '● ' : ''}{fmtHM(c.date_heure)} {c.depart} → {c.arrivee}
                              {liensRemplacement.remplacePar.has(c.id) && (
                                <span className="block opacity-90">↳ {(() => { const r = chauffeurs.find(x => x.id === liensRemplacement.remplacePar.get(c.id)); return r ? r.code : ''; })()}</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {/* Ligne courses non affectees (sans chauffeur) */}
            {(() => {
              const weekUnassigned = unassignedCoursesBase.filter(c => {
                const d = parseCourseDate(c.date_heure);
                return weekDays.some(wd => isSameDay(d, wd));
              });
              if (weekUnassigned.length === 0) return null;
              return (
                <div className="flex border-b border-gray-50 bg-amber-50/30">
                  <div className="w-52 flex-shrink-0 px-3 py-2 border-r border-gray-100">
                    <div className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-amber-500" />
                      <span className="text-xs font-semibold text-amber-700">Non affectees</span>
                    </div>
                    <p className="text-[9px] text-gray-400 mt-0.5">Sans chauffeur</p>
                  </div>
                  {weekDays.map(d => {
                    const dayUnassigned = getUnassignedCourses(d);
                    return (
                      <div key={d.toISOString()} className="flex-1 p-1 border-r border-gray-50 min-h-[40px]">
                        {dayUnassigned.map(c => {
                          const isNonPlanifie = c.statut_planification === 'non_planifie';
                          const isBrouillon = c.is_brouillon;
                          return (
                            <div
                              key={c.id}
                              onClick={(e) => { e.stopPropagation(); onCourseClick(c); }}
                              title={isNonPlanifie ? 'Non planifie - sans chauffeur' : 'Sans chauffeur'}
                              className={`text-[9px] px-1 py-0.5 rounded mb-0.5 text-white truncate cursor-pointer border-2 border-dashed ${isBrouillon ? 'border-blue-300' : 'border-amber-300'} ${selectMode && selectedCourseIds.has(c.id) ? 'ring-2 ring-blue-700' : ''}`}
                              style={{ backgroundColor: isBrouillon ? '#3b82f6' : '#f59e0b' }}
                            >
                              ⚠ {fmtHM(c.date_heure)} {c.depart} → {c.arrivee}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              );
            })()}

            {/* Ligne TOTAL : controle rapide demande par la direction (nombre de
                trajets par jour et sur la semaine, remplacements distingues). */}
            {(() => {
              const semaine = compterTrajets(filteredCourses.filter(c => weekDays.some(wd => isSameDay(parseCourseDate(c.date_heure), wd))));
              return (
                <div className="flex bg-gray-50 border-t-2 border-gray-200">
                  <div className="w-52 flex-shrink-0 px-3 py-2 border-r border-gray-200">
                    <p className="text-[11px] font-bold text-gray-800 uppercase">Total semaine</p>
                    <p className="text-[9px] text-gray-500 mt-0.5 leading-relaxed">
                      <span title="Tous les trajets de la semaine, filtres compris">{semaine.planifies} planifies</span>
                      <span className="text-emerald-600" title="Trajets qui ont eu lieu"> · {semaine.effectues} effectues</span>
                      <span className="text-red-500" title={`${semaine.nonEffectues} jamais parti(s) + ${semaine.remplaces} repris par un remplacant`}> · {semaine.nonEffectuesOuRemplaces} non eff./rempl.</span>
                      <span className="text-gray-500"> ({semaine.tauxNonEffectues.toFixed(1)} %)</span>
                      {semaine.remplacements > 0 && <span className="text-amber-600" title="Trajets assures a la place d'un autre chauffeur"> · {semaine.remplacements} remplacements</span>}
                    </p>
                  </div>
                  {weekDays.map(d => {
                    const j = compterTrajets(filteredCourses.filter(c => isSameDay(parseCourseDate(c.date_heure), d)));
                    return (
                      <div key={d.toISOString()} className={`flex-1 text-center py-2 border-r border-gray-100 ${isSameDay(d, new Date()) ? 'bg-amber-50' : ''}`}>
                        <p className={`text-sm font-bold ${j.planifies > 0 ? 'text-gray-900' : 'text-gray-300'}`} title="Trajets planifies ce jour">{j.planifies}</p>
                        {j.effectues > 0 && <p className="text-[9px] text-emerald-600" title="Trajets qui ont eu lieu">{j.effectues} eff.</p>}
                        {j.nonEffectuesOuRemplaces > 0 && (
                          <p className="text-[9px] text-red-500" title={`${j.nonEffectues} jamais parti(s) + ${j.remplaces} repris par un remplacant`}>
                            {j.nonEffectuesOuRemplaces} non eff./rempl.
                          </p>
                        )}
                        {j.remplacements > 0 && <p className="text-[9px] text-amber-600" title="Trajets assures a la place d'un autre chauffeur">{j.remplacements} rempl.</p>}
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
          <p className="text-[10px] text-gray-400 mt-2">
            Les compteurs suivent les filtres a l'ecran (ligne, chauffeur, periode).
            « Remplacement » = trajet assure a la place d'un autre chauffeur ; « remplace » = trajet repris par un remplacant.
          </p>
        </div>
      )}

      {/* Month View */}
      {view === 'mois' && (
        <div className="px-6 pb-6">
          <div className="border border-gray-200 rounded-lg overflow-hidden">
            <div className="grid grid-cols-7 bg-gray-50 border-b border-gray-200">
              {['Lun','Mar','Mer','Jeu','Ven','Sam','Dim'].map(d => (
                <div key={d} className="text-center py-2 text-[10px] font-semibold text-gray-500 uppercase">{d}</div>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {Array.from({ length: (monthDays[0]?.getDay() || 7) - 1 }, (_, i) => (
                <div key={`empty-${i}`} className="border-r border-b border-gray-50 min-h-[80px]" />
              ))}
              {monthDays.map(d => {
                const dayCourses = filteredCourses.filter(c => isSameDay(parseCourseDate(c.date_heure), d));
                return (
                  <div key={d.toISOString()} className={`border-r border-b border-gray-50 min-h-[80px] p-1 cursor-pointer hover:bg-gray-50 ${isSameDay(d, new Date()) ? 'bg-amber-50' : ''}`} onClick={() => { setCurrentDate(d); setView('jour'); }}>
                    <div className="flex items-baseline justify-between mb-0.5">
                      <span className={`text-xs font-medium ${isSameDay(d, new Date()) ? 'text-amber-600' : 'text-gray-700'}`}>{d.getDate()}</span>
                      {dayCourses.length > 0 && (
                        <span className="text-[9px] font-semibold text-gray-500" title={`${dayCourses.length} trajet(s) ce jour`}>{dayCourses.length}</span>
                      )}
                    </div>
                    {dayCourses.slice(0, 3).map(c => {
                      const ligne = c.ligne_id ? lignes.find(l => l.id === c.ligne_id) : null;
                      const isTerminee = c.statut_realisation === 'termine';
                      const isEnCours = !isTerminee && c.statut_realisation !== 'remplace' && (c.statut === 'en_cours' || c.statut === 'en_retard' || c.statut_realisation === 'en_cours');
                      return (
                        <div key={c.id} className={`text-[8px] px-1 py-0.5 rounded mb-0.5 text-white truncate ${isTerminee ? 'opacity-80 ring-1 ring-emerald-300 ring-inset' : ''} ${isEnCours ? 'ring-1 ring-emerald-400 ring-inset' : ''}`} style={{ backgroundColor: c.statut_planification === 'non_planifie' ? '#9ca3af' : (ligne?.couleur || '#d97706') }}>
                          {isTerminee ? '✓ ' : isEnCours ? '● ' : ''}{fmtHM(c.date_heure)}
                        </div>
                      );
                    })}
                    {dayCourses.length > 3 && <p className="text-[8px] text-gray-400">+{dayCourses.length - 3}</p>}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Recap du mois par chauffeur. Colonnes imposees par la direction
              (ticket "les donnees presentees ici ne sont pas comprehensibles") :
              planifies, non effectues ou remplaces, % de ceux-ci sur les
              planifies, remplacements, effectues. */}
          {(() => {
            const moisCourses = filteredCourses.filter(c => monthDays.some(md => isSameDay(parseCourseDate(c.date_heure), md)));
            // Un chauffeur sans trajet planifie mais ayant fait des remplacements
            // figure aussi au tableau (ticket du 05/10 : D16, 0 planifie et 259
            // remplacements en septembre, n'apparaissait pas alors que le total
            // comptait ses remplacements).
            const lignes_ = filteredChauffeurs
              .map(ch => ({ ch, st: compterTrajets(moisCourses.filter(c => c.chauffeur_id === ch.id)) }))
              .filter(r => r.st.planifies > 0 || r.st.remplacements > 0)
              .sort((a, b) => (b.st.planifies - a.st.planifies) || (b.st.remplacements - a.st.remplacements));
            const nonAffectees = compterTrajets(moisCourses.filter(c => !c.chauffeur_id));
            const tot = compterTrajets(moisCourses);
            if (tot.planifies === 0 && tot.remplacements === 0) return null;
            const cellules = (st: typeof tot, couleur: string) => (
              <>
                <td className={`px-3 py-1.5 text-center font-semibold ${couleur}`}>{st.planifies}</td>
                <td className={`px-3 py-1.5 text-center ${st.nonEffectuesOuRemplaces > 0 ? 'text-red-600 font-medium' : 'text-gray-300'}`}
                    title={`${st.nonEffectues} jamais parti(s) + ${st.remplaces} repris par un remplacant`}>
                  {st.nonEffectuesOuRemplaces}
                </td>
                <td className={`px-3 py-1.5 text-center ${st.tauxNonEffectues > 10 ? 'text-red-600 font-medium' : 'text-gray-500'}`}>
                  {st.tauxNonEffectues.toFixed(1)} %
                </td>
                <td className={`px-3 py-1.5 text-center ${st.remplacements > 0 ? 'text-amber-600 font-medium' : 'text-gray-300'}`}>{st.remplacements}</td>
                <td className="px-3 py-1.5 text-center font-semibold text-emerald-700">
                  {st.effectues}
                  {st.demarres > 0 && (
                    <span className="text-[9px] text-orange-600 ml-1" title="Dont trajets demarres et jamais clotures : non factures tant qu'ils ne le sont pas">
                      (dont {st.demarres} a cloturer)
                    </span>
                  )}
                </td>
              </>
            );
            return (
              <div className="mt-4 border border-gray-200 rounded-lg overflow-hidden">
                <div className="px-3 py-2 bg-gray-800 text-white text-[10px] uppercase font-semibold">
                  Trajets du mois par chauffeur ({fmtMonthYear(currentDate)})
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-gray-50 border-b border-gray-200 text-[10px] uppercase text-gray-500">
                        <th className="text-left px-3 py-2 font-semibold">Chauffeur</th>
                        <th className="text-center px-3 py-2 font-semibold" title="Tous les trajets qui lui sont affectes sur le mois">Trajets planifies</th>
                        <th className="text-center px-3 py-2 font-semibold" title="Trajets jamais partis (ni annules) + trajets repris par un remplacant">Non effectues ou remplaces</th>
                        <th className="text-center px-3 py-2 font-semibold" title="Part des trajets non effectues ou remplaces sur les trajets planifies">%</th>
                        <th className="text-center px-3 py-2 font-semibold" title="Trajets assures a la place d'un autre chauffeur">Remplacements</th>
                        <th className="text-center px-3 py-2 font-semibold" title="Trajets qui ont eu lieu : termines, ou demarres sans avoir ete clotures">Trajets effectues</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-50">
                      {lignes_.map(({ ch, st }) => {
                        const li = ch.ligne_id ? lignes.find(l => l.id === ch.ligne_id) : null;
                        return (
                          <tr key={ch.id} className="hover:bg-gray-50">
                            <td className="px-3 py-1.5 whitespace-nowrap">
                              <span className="text-[9px] px-1 py-0.5 rounded border font-bold mr-1.5" style={{ borderColor: li?.couleur || '#ccc', color: li?.couleur || '#666' }}>{ch.code}</span>
                              <span className="text-xs text-gray-800">{ch.nom} {ch.prenom}</span>
                            </td>
                            {cellules(st, 'text-gray-900')}
                          </tr>
                        );
                      })}
                      {nonAffectees.planifies > 0 && (
                        <tr className="bg-amber-50/40">
                          <td className="px-3 py-1.5 text-xs font-medium text-amber-700">Non affectees (sans chauffeur)</td>
                          {cellules(nonAffectees, 'text-amber-700')}
                        </tr>
                      )}
                    </tbody>
                    <tfoot>
                      <tr className="bg-gray-100 font-bold text-gray-900 border-t border-gray-200">
                        <td className="px-3 py-2 text-xs uppercase">Total ({lignes_.length} chauffeur{lignes_.length > 1 ? 's' : ''})</td>
                        <td className="px-3 py-2 text-center">{tot.planifies}</td>
                        <td className="px-3 py-2 text-center text-red-600">{tot.nonEffectuesOuRemplaces}</td>
                        <td className="px-3 py-2 text-center">{tot.tauxNonEffectues.toFixed(1)} %</td>
                        <td className="px-3 py-2 text-center text-amber-700">{tot.remplacements}</td>
                        <td className="px-3 py-2 text-center text-emerald-700">{tot.effectues}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                <p className="text-[10px] text-gray-400 px-3 py-2 bg-gray-50 border-t border-gray-100 leading-relaxed">
                  Les compteurs suivent les filtres a l'ecran (ligne, chauffeur, periode). Trajets planifies = non effectues ou remplaces + effectues.
                  Un trajet <b>remplace</b> a bien ete assure, par le remplacant : il n'est pas compte comme non effectue, mais il ne l'a pas ete par ce chauffeur-la.
                  Un trajet <b>demarre et jamais cloture</b> compte comme effectue, mais il n'est pas facture tant qu'il n'est pas cloture (bouton « Terminer » en vue Liste).
                </p>
              </div>
            );
          })()}
        </div>
      )}

      {/* List View */}
      {view === 'liste' && (() => {
        const statutRank: Record<string, number> = {
          brouillon: 0, programme: 1, en_cours: 2, en_retard: 3, termine: 4, terminee: 4, remplace: 5, annule: 6,
        };
        // Cle de tri par course selon la colonne active. Chaine (localeCompare) ou
        // nombre (heure/fin/statut) selon le champ.
        const sortVal = (c: Course): string | number => {
          switch (listeSort.field) {
            case 'fin': return new Date(c.date_heure).getTime() + (c.duree_minutes || 0) * 60000;
            case 'chauffeur': {
              const ch = chauffeurs.find(x => x.id === c.chauffeur_id);
              return ch ? `${ch.code} ${ch.nom} ${ch.prenom}` : '￿'; // non affecte en dernier
            }
            case 'ligne': return c.ligne_id ? (lignes.find(x => x.id === c.ligne_id)?.code || '') : '￿';
            case 'trajet': return `${c.depart} → ${c.arrivee}`.toLowerCase();
            case 'periode': return c.periode || '';
            case 'statut': return statutRank[c.is_brouillon ? 'brouillon' : (c.statut_realisation || 'programme')] ?? 99;
            case 'heure':
            default: return new Date(c.date_heure).getTime();
          }
        };
        // Les courses chargees couvrent deja l'etendue choisie (jour / semaine /
        // mois) : inutile de refiltrer par journee.
        const jour = [...filteredCourses]
          .sort((a, b) => {
            const va = sortVal(a), vb = sortVal(b);
            let cmp = typeof va === 'number' && typeof vb === 'number'
              ? va - vb
              : String(va).localeCompare(String(vb));
            if (cmp === 0) cmp = a.date_heure.localeCompare(b.date_heure); // tri secondaire stable
            return listeSort.dir === 'asc' ? cmp : -cmp;
          });
        const toggleSort = (field: ListeSortField) => setListeSort(prev =>
          prev.field === field ? { field, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { field, dir: 'asc' });
        const SortTh = ({ field, label }: { field: ListeSortField; label: string }) => (
          <th className="text-left px-3 py-2 font-semibold">
            <button type="button" onClick={() => toggleSort(field)} className="inline-flex items-center gap-1 uppercase hover:text-amber-600 transition-colors">
              {label}
              <span className={listeSort.field === field ? 'text-amber-600' : 'text-gray-300'}>
                {listeSort.field === field ? (listeSort.dir === 'asc' ? '↑' : '↓') : '↕'}
              </span>
            </button>
          </th>
        );
        // Le badge dit l'ETAT REEL du trajet, pas le champ brut : un trajet
        // programme dont l'heure est passee et qui n'est jamais parti est
        // "Non effectue", et un trajet demarre jamais cloture est "A cloturer"
        // (il a eu lieu, mais il n'est pas facture).
        const statutBadge = (c: Course) => {
          const pastille = (lab: string, cls: string, titre: string) => (
            <span title={titre} className={`text-[10px] font-semibold px-2 py-0.5 rounded ${cls}`}>{lab}</span>
          );
          if (c.is_brouillon) return pastille('Brouillon', 'bg-blue-100 text-blue-700', 'Non publie : invisible pour le chauffeur');
          const brut = c.statut_realisation || '';
          if (brut === 'annule' || brut === 'annulee') return pastille('Annule', 'bg-red-100 text-red-700', 'Trajet annule');
          if (brut === 'incident') return pastille('Incident', 'bg-orange-100 text-orange-700', 'Trajet interrompu par un incident');
          switch (etatTrajet(c)) {
            case 'effectue': return pastille('Effectue', 'bg-green-100 text-green-700', 'Termine par le chauffeur');
            case 'demarre': return pastille('A cloturer', 'bg-orange-100 text-orange-700', "Demarre par le chauffeur mais jamais cloture : le trajet a eu lieu, mais il n'est pas facture tant qu'il n'est pas cloture");
            case 'remplace': return pastille('Remplace', 'bg-red-100 text-red-700', 'Repris par un remplacant : assure, mais pas par ce chauffeur');
            case 'non_effectue': return pastille('Non effectue', 'bg-red-100 text-red-700', "L'heure est passee et le trajet n'est jamais parti");
            default: return pastille('Programme', 'bg-gray-100 text-gray-600', "L'heure n'est pas encore passee");
          }
        };
        return (
          <div className="px-6 pb-6">
            {/* Etendue de la liste : la direction cherchait le planning MENSUEL
                d'un chauffeur en liste (filtre chauffeur + etendue Mois). */}
            <div className="flex items-center gap-2 mb-3">
              <span className="text-[10px] text-gray-500 uppercase font-semibold">Afficher</span>
              <div className="flex border border-gray-200 rounded-lg overflow-hidden">
                {([['jour', 'La journee'], ['semaine', 'La semaine'], ['mois', 'Le mois']] as const).map(([cle, lib]) => (
                  <button
                    key={cle}
                    type="button"
                    onClick={() => setListePeriode(cle)}
                    className={`px-3 py-1.5 text-xs font-medium transition-colors ${listePeriode === cle ? 'bg-gray-900 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
                  >
                    {lib}
                  </button>
                ))}
              </div>
              {chauffeurFilter !== 'all' && (
                <span className="text-[11px] text-gray-500">
                  {(() => { const c = chauffeurs.find(x => x.id === chauffeurFilter); return c ? `${c.code} ${c.nom} ${c.prenom}` : ''; })()}
                </span>
              )}
            </div>
            <div className="border border-gray-200 rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b border-gray-200 text-[10px] uppercase text-gray-500">
                  <tr>
                    {listePeriode !== 'jour' && <th className="text-left px-3 py-2 font-semibold uppercase">Date</th>}
                    <SortTh field="heure" label="Heure" />
                    <SortTh field="fin" label="Fin" />
                    <th className="text-left px-3 py-2 font-semibold uppercase" title="Heure a laquelle le chauffeur a reellement demarre (appli chauffeur)">Depart reel</th>
                    <th className="text-left px-3 py-2 font-semibold uppercase" title="Heure a laquelle le chauffeur a reellement termine (appli chauffeur)">Arrivee reelle</th>
                    <SortTh field="chauffeur" label="Chauffeur" />
                    <SortTh field="ligne" label="Ligne" />
                    <SortTh field="trajet" label="Trajet" />
                    <SortTh field="periode" label="Periode" />
                    <SortTh field="statut" label="Statut" />
                    <th className="text-right px-3 py-2 font-semibold uppercase">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {jour.map(course => {
                    const ch = chauffeurs.find(x => x.id === course.chauffeur_id);
                    const li = course.ligne_id ? lignes.find(x => x.id === course.ligne_id) : null;
                    const selected = selectMode && selectedCourseIds.has(course.id);
                    return (
                      <tr key={course.id} onClick={() => onCourseClick(course)} className={`cursor-pointer transition-colors ${selected ? 'bg-blue-50' : 'hover:bg-amber-50/40'}`}>
                        {listePeriode !== 'jour' && (
                          <td className="px-3 py-2 text-gray-600 whitespace-nowrap">
                            {(() => { const p = mParts(course.date_heure); return `${FR_DAYS[p.dow].slice(0, 3)} ${p2(p.d)}/${p2(p.mo + 1)}`; })()}
                          </td>
                        )}
                        <td className="px-3 py-2 font-medium text-gray-900 whitespace-nowrap">{fmtHM(course.date_heure)}</td>
                        <td className="px-3 py-2 text-gray-500 whitespace-nowrap">{fmtHM(new Date(new Date(course.date_heure).getTime() + (course.duree_minutes || 0) * 60000).toISOString())}</td>
                        {(() => {
                          // Heures REELLES remontees par l'appli chauffeur. Le
                          // depart est colore en orange s'il a plus de 10 min de
                          // retard sur l'horaire prevu.
                          const ex = executions.get(course.id);
                          const retardMin = ex?.heure_debut
                            ? Math.round((new Date(ex.heure_debut).getTime() - new Date(course.date_heure).getTime()) / 60000)
                            : null;
                          return (
                            <>
                              <td className={`px-3 py-2 whitespace-nowrap ${retardMin !== null && retardMin > 10 ? 'text-amber-600 font-medium' : 'text-gray-700'}`}
                                  title={retardMin !== null ? `${retardMin >= 0 ? '+' : ''}${retardMin} min par rapport a l'horaire prevu` : ''}>
                                {ex?.heure_debut ? fmtHM(ex.heure_debut) : <span className="text-gray-300">—</span>}
                              </td>
                              <td className="px-3 py-2 text-gray-700 whitespace-nowrap">
                                {ex?.heure_fin ? fmtHM(ex.heure_fin) : <span className="text-gray-300">—</span>}
                              </td>
                            </>
                          );
                        })()}
                        <td className="px-3 py-2 whitespace-nowrap">
                          {ch ? `${ch.code} ${ch.nom} ${ch.prenom}` : <span className="text-amber-600 font-medium">Non affecte</span>}
                          {/* Qui remplace qui : demande de la direction. */}
                          {liensRemplacement.remplacePar.has(course.id) && (
                            <span className="block text-[10px] text-red-500" title="Ce trajet a ete repris par un remplacant">
                              remplace par {libelleChauffeur(liensRemplacement.remplacePar.get(course.id))}
                            </span>
                          )}
                          {liensRemplacement.remplaceDe.has(course.id) && (
                            <span className="block text-[10px] text-amber-600" title="Trajet assure a la place d'un autre chauffeur">
                              remplace {libelleChauffeur(liensRemplacement.remplaceDe.get(course.id))}
                            </span>
                          )}
                          {!liensRemplacement.remplaceDe.has(course.id) && estRemplacement(course) && (
                            <span className="block text-[10px] text-red-600 font-medium" title="Aucun trajet 'remplace' ne correspond : le trajet d'origine a ete remis en service apres le remplacement. Supprimez ce remplacement s'il n'a pas eu lieu.">
                              remplacement sans trajet d'origine (doublon ?)
                            </span>
                          )}
                          {estRemplacement(course) && (
                            <span className="block text-[10px] text-gray-400">
                              {course.coordinateur_id
                                ? `saisi par le coordinateur ${libelleChauffeur(course.coordinateur_id) || ''} (appli)`
                                : 'saisi depuis le planning'}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2">{li && <span className="text-[10px] px-1.5 py-0.5 rounded text-white font-medium" style={{ backgroundColor: li.couleur || '#6b7280' }}>{li.code}</span>}</td>
                        <td className="px-3 py-2 text-gray-700">{course.depart} → {course.arrivee}</td>
                        <td className="px-3 py-2 text-gray-500">{periodeLabels[course.periode] || course.periode}</td>
                        <td className="px-3 py-2">
                          {statutBadge(course)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {estCloturable(course) && (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); terminerCourse(course); }}
                              disabled={terminatingId === course.id}
                              title="Passer ce trajet en termine (il entre alors dans la facturation)"
                              className="px-2 py-1 rounded-lg border border-emerald-200 text-emerald-700 text-[11px] font-medium hover:bg-emerald-50 disabled:opacity-50 transition-colors whitespace-nowrap"
                            >
                              {terminatingId === course.id ? '...' : '✓ Terminer'}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {jour.length === 0 && (
                <div className="p-8 text-center text-gray-400 text-sm">
                  Aucune course sur {listePeriode === 'jour' ? 'cette journee' : listePeriode === 'semaine' ? 'cette semaine' : 'ce mois'}
                </div>
              )}
            </div>
            {/* Compteurs de la periode affichee, avec le vocabulaire de la
                direction : planifies / non effectues ou remplaces / % /
                remplacements / effectues. */}
            {(() => {
              const st = compterTrajets(jour);
              return (
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
                  <span className="text-gray-500">
                    {listePeriode === 'jour' ? formatDateFr(currentDate)
                      : listePeriode === 'semaine' ? `Semaine du ${formatDateFr(getMonday(currentDate))}`
                      : fmtMonthYear(currentDate)}
                  </span>
                  <span className="text-gray-800 font-semibold" title="Tous les trajets de la periode, filtres compris">{st.planifies} planifie{st.planifies > 1 ? 's' : ''}</span>
                  <span className="text-red-500" title={`${st.nonEffectues} jamais parti(s) + ${st.remplaces} repris par un remplacant`}>
                    {st.nonEffectuesOuRemplaces} non effectue{st.nonEffectuesOuRemplaces > 1 ? 's' : ''} ou remplace{st.nonEffectuesOuRemplaces > 1 ? 's' : ''} ({st.tauxNonEffectues.toFixed(1)} %)
                  </span>
                  <span className="text-amber-600" title="Trajets assures a la place d'un autre chauffeur">{st.remplacements} remplacement{st.remplacements > 1 ? 's' : ''}</span>
                  <span className="text-emerald-600" title="Trajets qui ont eu lieu : termines, ou demarres sans avoir ete clotures">{st.effectues} effectue{st.effectues > 1 ? 's' : ''}</span>
                  {st.demarres > 0 && (
                    <span className="text-orange-600 font-medium" title="Trajets demarres et jamais clotures : ils comptent comme effectues mais ne sont PAS factures tant qu'ils ne sont pas clotures (bouton Terminer)">
                      dont {st.demarres} a cloturer
                    </span>
                  )}
                  {st.aVenir > 0 && <span className="text-gray-400" title="Trajets dont l'heure n'est pas encore passee">{st.aVenir} a venir</span>}
                </div>
              );
            })()}

            {/* Astreintes et creneaux coordinateur du jour : ils n'apparaissaient
                que dans les vues Jour/Semaine/Mois, jamais en vue Liste. */}
            {(() => {
              const { from, to } = getDateRange();
              const overlapsDay = (debut: string, fin: string) =>
                new Date(debut).getTime() < new Date(to).getTime()
                && new Date(fin).getTime() > new Date(from).getTime();
              const astrJour = astreintes.filter(a =>
                overlapsDay(a.date_debut, a.date_fin)
                && (lineFilter === 'all' || a.ligne_id === lineFilter)
                && (chauffeurFilter === 'all' || a.chauffeur_id === chauffeurFilter)
                && (periodeFilter === 'all' || periodeFilter === 'astreinte')
              );
              const coordJour = coordCreneaux.filter(cc =>
                overlapsDay(cc.date_debut, cc.date_fin)
                && (lineFilter === 'all' || cc.ligne_id === lineFilter)
                && (chauffeurFilter === 'all' || cc.coordinateur_id === chauffeurFilter)
                && periodeFilter === 'all'
              );
              if (astrJour.length === 0 && coordJour.length === 0) return null;
              const chLabel = (id: string | null) => {
                const c = chauffeurs.find(x => x.id === id);
                return c ? `${c.code} ${c.nom} ${c.prenom}` : '—';
              };
              const ligneBadge = (id: string | null) => {
                const l = id ? lignes.find(x => x.id === id) : null;
                return l ? <span className="text-[10px] px-1.5 py-0.5 rounded text-white font-medium" style={{ backgroundColor: l.couleur || '#6b7280' }}>{l.code}</span> : null;
              };
              return (
                <div className="mt-6 grid grid-cols-1 xl:grid-cols-2 gap-4">
                  {astrJour.length > 0 && (
                    <div className="border border-gray-200 rounded-lg overflow-hidden">
                      <div className="px-3 py-2 bg-gray-800 text-white text-[10px] uppercase font-semibold flex items-center gap-1.5">
                        <Shield className="w-3 h-3" /> Astreintes ({astrJour.length})
                      </div>
                      <table className="w-full text-sm">
                        <tbody className="divide-y divide-gray-50">
                          {astrJour.map(a => (
                            <tr key={a.id} onClick={() => openAstreinteEdit(a)} className="cursor-pointer hover:bg-gray-50 transition-colors">
                              <td className="px-3 py-2 font-medium text-gray-900 whitespace-nowrap">{fmtHM(a.date_debut)} → {fmtHM(a.date_fin)}</td>
                              <td className="px-3 py-2 whitespace-nowrap">{chLabel(a.chauffeur_id)}</td>
                              <td className="px-3 py-2">{ligneBadge(a.ligne_id)}</td>
                              <td className="px-3 py-2 text-right">
                                {a.is_brouillon && <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-blue-100 text-blue-700">Brouillon</span>}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {coordJour.length > 0 && (
                    <div className="border border-gray-200 rounded-lg overflow-hidden">
                      <div className="px-3 py-2 bg-indigo-600 text-white text-[10px] uppercase font-semibold flex items-center gap-1.5">
                        <UserCheck className="w-3 h-3" /> Creneaux coordinateur ({coordJour.length})
                      </div>
                      <table className="w-full text-sm">
                        <tbody className="divide-y divide-gray-50">
                          {coordJour.map(cc => (
                            <tr key={cc.id} onClick={() => openCoordEdit(cc)} className="cursor-pointer hover:bg-indigo-50/40 transition-colors">
                              <td className="px-3 py-2 font-medium text-gray-900 whitespace-nowrap">{fmtHM(cc.date_debut)} → {fmtHM(cc.date_fin)}</td>
                              <td className="px-3 py-2 whitespace-nowrap">{chLabel(cc.coordinateur_id)}</td>
                              <td className="px-3 py-2">{ligneBadge(cc.ligne_id)}</td>
                              <td className="px-3 py-2 text-right">
                                {cc.is_brouillon && <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-blue-100 text-blue-700">Brouillon</span>}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        );
      })()}

      {/* Duplication Modal */}
      {showDuplicate && (() => {
        const duplicable = getDuplicableCourses();
        const dupAstreintes = getDuplicableAstreintes();
        const dupCreneaux = getDuplicableCreneaux();
        const filteredDup = duplicable.filter(c =>
          (!dupChauffeurFilter || c.chauffeur_id === dupChauffeurFilter)
          && (!dupLigneFilter || c.ligne_id === dupLigneFilter)
        );
        const chauffeurIdsInView = [...new Set(duplicable.map(c => c.chauffeur_id).filter(Boolean))];
        const ligneIdsInView = [...new Set(duplicable.map(c => c.ligne_id).filter(Boolean))];

        // Calendrier jour-par-jour (cible de duplication). Les jours cochés
        // alimentent dupTargetDates ('YYYY-MM-DD'), gérés par handleDuplicate.
        // Ancre a MIDI : la cle du jour (toLocalDateStr = jour de Mayotte) tombe alors
        // sur le meme jour que celui AFFICHE (d.getDate()), quel que soit le fuseau du
        // navigateur. Sans ca, sur un PC hors Mayotte, cocher "le 1er" dupliquait vers
        // le 30 du mois precedent (calendrier decale d'un jour).
        const calFirst = new Date(dupCalMonth.getFullYear(), dupCalMonth.getMonth(), 1, 12);
        const calDays: Date[] = [];
        for (let d = new Date(calFirst); d.getMonth() === calFirst.getMonth(); d.setDate(d.getDate() + 1)) calDays.push(new Date(d));
        const leadBlanks = (calFirst.getDay() || 7) - 1; // lundi = 0
        // Jour(s) source (a NE PAS cocher) : meme jour, ou meme semaine de Mayotte.
        const isSourceDay = (d: Date) => view === 'jour' ? isSameDay(d, currentDate) : mMondayStr(d) === mMondayStr(currentDate);
        const toggleDay = (d: Date) => {
          const key = toLocalDateStr(d);
          setDupTargetDates(prev => prev.includes(key) ? prev.filter(x => x !== key) : [...prev, key].sort());
        };
        const selectMonthWeekdays = () => {
          const keys = calDays.filter(d => !isSourceDay(d) && d.getDay() >= 1 && d.getDay() <= 5).map(toLocalDateStr);
          setDupTargetDates(prev => Array.from(new Set([...prev, ...keys])).sort());
        };

        return (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl w-full max-w-lg shadow-2xl max-h-[90vh] flex flex-col">
            <div className="p-5 border-b border-gray-100 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 bg-amber-50 rounded-lg flex items-center justify-center">
                  <Copy className="w-4 h-4 text-amber-600" />
                </div>
                <div>
                  <h3 className="font-bold text-gray-900">Dupliquer le planning</h3>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {view === 'jour' ? `Journee du ${formatDateFr(currentDate)}` : `Semaine du ${formatDateFr(getMonday(currentDate))}`}
                  </p>
                </div>
              </div>
              <button onClick={() => setShowDuplicate(false)} className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {/* Step 1: Select courses */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-semibold text-gray-500 uppercase">1. Selectionner les courses</label>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setDupSelectedIds(new Set(filteredDup.map(c => c.id)))} className="text-[10px] text-amber-600 font-medium hover:underline">Tout</button>
                    <button type="button" onClick={() => setDupSelectedIds(new Set())} className="text-[10px] text-gray-500 font-medium hover:underline">Aucun</button>
                  </div>
                </div>
                {ligneIdsInView.length > 1 && (
                  <select value={dupLigneFilter} onChange={(e) => setDupLigneFilter(e.target.value)} className="w-full mb-2 px-3 py-1.5 border border-gray-200 rounded-lg text-xs focus:ring-2 focus:ring-amber-500 outline-none">
                    <option value="">Toutes les lignes</option>
                    {ligneIdsInView.map(lid => {
                      const li = lignes.find(x => x.id === lid);
                      return <option key={lid} value={lid!}>{li ? `${li.code} - ${li.depart} ↔ ${li.arrivee}` : lid}</option>;
                    })}
                  </select>
                )}
                {chauffeurIdsInView.length > 1 && (
                  <select value={dupChauffeurFilter} onChange={(e) => setDupChauffeurFilter(e.target.value)} className="w-full mb-2 px-3 py-1.5 border border-gray-200 rounded-lg text-xs focus:ring-2 focus:ring-amber-500 outline-none">
                    <option value="">Tous les chauffeurs</option>
                    {chauffeurIdsInView.map(cid => {
                      const ch = chauffeurs.find(x => x.id === cid);
                      return <option key={cid} value={cid!}>{ch ? `${ch.code} - ${ch.nom} ${ch.prenom}` : cid}</option>;
                    })}
                  </select>
                )}
                <div className="border border-gray-200 rounded-lg max-h-48 overflow-y-auto divide-y divide-gray-100">
                  {filteredDup.length === 0 && <p className="p-3 text-xs text-gray-400 text-center">Aucune course duplicable</p>}
                  {filteredDup.map(c => {
                    const ch = chauffeurs.find(x => x.id === c.chauffeur_id);
                    const li = lignes.find(x => x.id === c.ligne_id);
                    const checked = dupSelectedIds.has(c.id);
                    return (
                      <label key={c.id} className="flex items-center gap-3 px-3 py-2 hover:bg-gray-50 cursor-pointer">
                        <input type="checkbox" checked={checked} onChange={() => {
                          const next = new Set(dupSelectedIds);
                          checked ? next.delete(c.id) : next.add(c.id);
                          setDupSelectedIds(next);
                        }} className="w-4 h-4 rounded border-gray-300 text-amber-600 focus:ring-amber-500" />
                        <div className="flex-1 min-w-0">
                          <span className="text-xs font-medium text-gray-800">{view === 'semaine' ? <span className="text-amber-600 capitalize mr-1">{FR_DAYS[mDow(c.date_heure)]}</span> : null}{fmtHM(c.date_heure)}</span>
                          <span className="text-xs text-gray-500 ml-2">{c.depart} → {c.arrivee}</span>
                        </div>
                        <span className="text-[10px] text-gray-400">{ch?.code || ''}</span>
                        {li && <span className="text-[10px] px-1.5 py-0.5 rounded text-white" style={{ backgroundColor: li.couleur || '#6b7280' }}>{li.code}</span>}
                      </label>
                    );
                  })}
                </div>
                <p className="text-[10px] text-gray-400 mt-1">{dupSelectedIds.size} course(s) selectionnee(s)</p>
              </div>

              {/* Autres elements a inclure : astreintes et creneaux coordinateur se
                  cochent UN PAR UN, comme les courses. Avant c'etait deux cases
                  "tout ou rien" : on ne pouvait pas dupliquer un seul coordinateur,
                  donc le moindre changement obligeait a refaire tous les jours. */}
              {(dupAstreintes.length > 0 || dupCreneaux.length > 0) && (
                <div className="space-y-3">
                  {dupAstreintes.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <label className="text-xs font-semibold text-gray-500 uppercase">Astreintes de la {view === 'jour' ? 'journee' : 'semaine'}</label>
                        <div className="flex gap-2">
                          <button type="button" onClick={() => setDupSelectedAstrIds(new Set(dupAstreintes.map(a => a.id)))} className="text-[10px] text-amber-600 font-medium hover:underline">Tout</button>
                          <button type="button" onClick={() => setDupSelectedAstrIds(new Set())} className="text-[10px] text-gray-500 font-medium hover:underline">Aucun</button>
                        </div>
                      </div>
                      <div className="border border-gray-200 rounded-lg max-h-32 overflow-y-auto divide-y divide-gray-100">
                        {dupAstreintes.map(a => {
                          const ch = chauffeurs.find(x => x.id === a.chauffeur_id);
                          const li = lignes.find(x => x.id === a.ligne_id);
                          const checked = dupSelectedAstrIds.has(a.id);
                          return (
                            <label key={a.id} className="flex items-center gap-3 px-3 py-2 hover:bg-gray-50 cursor-pointer">
                              <input type="checkbox" checked={checked} onChange={() => {
                                const next = new Set(dupSelectedAstrIds);
                                checked ? next.delete(a.id) : next.add(a.id);
                                setDupSelectedAstrIds(next);
                              }} className="w-4 h-4 rounded border-gray-300 text-amber-600 focus:ring-amber-500" />
                              <div className="flex-1 min-w-0">
                                <span className="text-xs font-medium text-gray-800">{view === 'semaine' ? <span className="text-amber-600 capitalize mr-1">{FR_DAYS[mDow(a.date_debut)]}</span> : null}{fmtHM(a.date_debut)} → {fmtHM(a.date_fin)}</span>
                                <span className="text-xs text-gray-500 ml-2">{ch ? `${ch.code} ${ch.nom}` : 'Non affecte'}</span>
                              </div>
                              {li && <span className="text-[10px] px-1.5 py-0.5 rounded text-white" style={{ backgroundColor: li.couleur || '#6b7280' }}>{li.code}</span>}
                            </label>
                          );
                        })}
                      </div>
                      <p className="text-[10px] text-gray-400 mt-1">{dupSelectedAstrIds.size} astreinte(s) selectionnee(s)</p>
                    </div>
                  )}
                  {dupCreneaux.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <label className="text-xs font-semibold text-gray-500 uppercase">Creneaux coordinateur de la {view === 'jour' ? 'journee' : 'semaine'}</label>
                        <div className="flex gap-2">
                          <button type="button" onClick={() => setDupSelectedCrenIds(new Set(dupCreneaux.map(cc => cc.id)))} className="text-[10px] text-indigo-600 font-medium hover:underline">Tout</button>
                          <button type="button" onClick={() => setDupSelectedCrenIds(new Set())} className="text-[10px] text-gray-500 font-medium hover:underline">Aucun</button>
                        </div>
                      </div>
                      <div className="border border-gray-200 rounded-lg max-h-32 overflow-y-auto divide-y divide-gray-100">
                        {dupCreneaux.map(cc => {
                          const co = chauffeurs.find(x => x.id === cc.coordinateur_id);
                          const li = lignes.find(x => x.id === cc.ligne_id);
                          const checked = dupSelectedCrenIds.has(cc.id);
                          return (
                            <label key={cc.id} className="flex items-center gap-3 px-3 py-2 hover:bg-indigo-50/40 cursor-pointer">
                              <input type="checkbox" checked={checked} onChange={() => {
                                const next = new Set(dupSelectedCrenIds);
                                checked ? next.delete(cc.id) : next.add(cc.id);
                                setDupSelectedCrenIds(next);
                              }} className="w-4 h-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500" />
                              <div className="flex-1 min-w-0">
                                <span className="text-xs font-medium text-gray-800">{view === 'semaine' ? <span className="text-indigo-600 capitalize mr-1">{FR_DAYS[mDow(cc.date_debut)]}</span> : null}{fmtHM(cc.date_debut)} → {fmtHM(cc.date_fin)}</span>
                                <span className="text-xs text-gray-500 ml-2">{co ? `${co.code} ${co.nom} ${co.prenom}` : 'Coordinateur'}</span>
                              </div>
                              {li && <span className="text-[10px] px-1.5 py-0.5 rounded text-white" style={{ backgroundColor: li.couleur || '#6b7280' }}>{li.code}</span>}
                            </label>
                          );
                        })}
                      </div>
                      <p className="text-[10px] text-gray-400 mt-1">{dupSelectedCrenIds.size} creneau(x) selectionne(s) · chaque creneau peut etre duplique seul, sur les jours de son choix</p>
                    </div>
                  )}
                </div>
              )}

              {/* Step 2: Target - calendrier jour par jour a cocher */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-semibold text-gray-500 uppercase">2. Dupliquer vers quels jours ?</label>
                  <span className="text-[10px] text-gray-400">{dupTargetDates.length} jour(s) coche(s)</span>
                </div>
                <div className="border border-gray-200 rounded-lg p-3">
                  {/* Navigation mois */}
                  <div className="flex items-center justify-between mb-2">
                    <button type="button" onClick={() => setDupCalMonth(new Date(dupCalMonth.getFullYear(), dupCalMonth.getMonth() - 1, 1, 12))} className="p-1 rounded hover:bg-gray-100 text-gray-500"><ChevronLeft className="w-4 h-4" /></button>
                    <span className="text-xs font-semibold text-gray-700 capitalize">{fmtMonthYear(dupCalMonth)}</span>
                    <button type="button" onClick={() => setDupCalMonth(new Date(dupCalMonth.getFullYear(), dupCalMonth.getMonth() + 1, 1, 12))} className="p-1 rounded hover:bg-gray-100 text-gray-500"><ChevronRight className="w-4 h-4" /></button>
                  </div>
                  {/* Entetes jours */}
                  <div className="grid grid-cols-7 gap-1 mb-1">
                    {['Lu', 'Ma', 'Me', 'Je', 'Ve', 'Sa', 'Di'].map(w => (
                      <div key={w} className="text-center text-[9px] font-semibold text-gray-400 uppercase">{w}</div>
                    ))}
                  </div>
                  {/* Grille des jours */}
                  <div className="grid grid-cols-7 gap-1">
                    {Array.from({ length: leadBlanks }).map((_, i) => <div key={`b${i}`} />)}
                    {calDays.map(d => {
                      const key = toLocalDateStr(d);
                      const checked = dupTargetDates.includes(key);
                      const source = isSourceDay(d);
                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={source}
                          onClick={() => toggleDay(d)}
                          title={source ? 'Jour source (non duplicable sur lui-meme)' : ''}
                          className={`relative h-8 rounded text-[11px] font-medium border transition-colors flex items-center justify-center ${
                            source
                              ? 'bg-gray-100 text-gray-300 border-gray-100 cursor-not-allowed'
                              : checked
                                ? 'bg-amber-600 text-white border-amber-600'
                                : 'bg-white text-gray-700 border-gray-200 hover:border-amber-300'
                          }`}
                        >
                          {d.getDate()}
                          {checked && <span className="absolute top-0.5 right-0.5 w-1.5 h-1.5 bg-white rounded-full" />}
                        </button>
                      );
                    })}
                  </div>
                  {/* Actions rapides */}
                  <div className="flex items-center gap-3 mt-2 pt-2 border-t border-gray-100">
                    <button type="button" onClick={selectMonthWeekdays} className="text-[10px] text-amber-600 font-medium hover:underline">Lun–Ven du mois</button>
                    <button type="button" onClick={() => setDupTargetDates([])} className="text-[10px] text-gray-500 font-medium hover:underline">Tout decocher</button>
                  </div>
                </div>
                {/* Recap des jours coches */}
                {dupTargetDates.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-2">
                    {dupTargetDates.map(d => (
                      <span key={d} className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-50 text-amber-700 rounded text-[10px] font-medium">
                        {(() => { const p = mParts(mNoon(d)); return `${FR_DAYS[p.dow]} ${p2(p.d)} ${FR_MONTHS[p.mo]}`; })()}
                        <button type="button" onClick={() => setDupTargetDates(prev => prev.filter(x => x !== d))} className="text-amber-400 hover:text-red-500">
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Summary */}
              <div className="bg-amber-50 rounded-lg p-3 border border-amber-100">
                <p className="text-xs font-medium text-amber-800">
                  {dupSelectedIds.size} course(s){dupSelectedAstrIds.size ? ` + ${dupSelectedAstrIds.size} astreinte(s)` : ''}{dupSelectedCrenIds.size ? ` + ${dupSelectedCrenIds.size} creneau(x) coordinateur` : ''} × {dupTargetDates.length} jour(s) coche(s)
                  {' '}→ crees en <span className="font-bold">brouillon</span>
                </p>
              </div>
            </div>

            <div className="p-5 border-t border-gray-100 flex gap-3">
              <button type="button" onClick={() => setShowDuplicate(false)} className="flex-1 px-3 py-2.5 border border-gray-200 text-gray-700 rounded-xl text-sm font-medium hover:bg-gray-50 transition-colors">
                Annuler
              </button>
              <button type="button" onClick={handleDuplicate}
                disabled={dupLoading || (dupSelectedIds.size === 0 && dupSelectedAstrIds.size === 0 && dupSelectedCrenIds.size === 0) || dupTargetDates.length === 0}
                className="flex-1 px-3 py-2.5 bg-amber-600 hover:bg-amber-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white rounded-xl text-sm font-medium transition-colors flex items-center justify-center gap-2">
                {dupLoading ? <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" /> : <><Copy className="w-3.5 h-3.5" /> Dupliquer</>}
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Replacement Modal */}
      {showReplace && editingCourse && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[60] p-4">
          <div className="bg-white rounded-2xl w-full max-w-sm shadow-2xl">
            <div className="p-5 border-b border-gray-100">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 bg-blue-50 rounded-lg flex items-center justify-center">
                  <RefreshCw className="w-4 h-4 text-blue-600" />
                </div>
                <div>
                  <h3 className="font-bold text-gray-900">Remplacer la course</h3>
                  <p className="text-xs text-gray-500 mt-0.5">
                    L'ancienne affectation sera marquee comme remplacee
                  </p>
                </div>
              </div>
            </div>
            <div className="p-5 space-y-4">
              <div className="bg-gray-50 rounded-lg p-3">
                <p className="text-xs text-gray-500 mb-1">Course actuelle</p>
                <p className="text-sm font-medium text-gray-900">
                  {editingCourse.depart} → {editingCourse.arrivee}
                </p>
                <p className="text-xs text-gray-400 mt-0.5">
                  {(() => { const p = mParts(editingCourse.date_heure); return `${p.d} ${FR_MONTHS[p.mo]} ${fmtHM(editingCourse.date_heure)}`; })()}
                  {editingCourse.chauffeur_id && ` — ${chauffeurs.find(c => c.id === editingCourse.chauffeur_id)?.prenom || ''} ${chauffeurs.find(c => c.id === editingCourse.chauffeur_id)?.nom || ''}`}
                </p>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1.5">Nouveau chauffeur</label>
                <select
                  value={replaceChauffeurId}
                  onChange={(e) => setReplaceChauffeurId(e.target.value)}
                  className="w-full px-3 py-2.5 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                >
                  <option value="">Selectionner un chauffeur...</option>
                  {(() => {
                    // Chauffeurs ACTIFS uniquement, et on signale ceux qui ont
                    // deja une course chevauchant le creneau a remplacer.
                    const slotStart = new Date(editingCourse.date_heure).getTime();
                    const slotEnd = slotStart + (editingCourse.duree_minutes || 60) * 60000;
                    const busy = new Set(
                      courses
                        .filter(c => c.id !== editingCourse.id && c.chauffeur_id
                          && !['remplace', 'annule', 'incident'].includes(c.statut_realisation || ''))
                        .filter(c => {
                          const s = new Date(c.date_heure).getTime();
                          return s < slotEnd && s + (c.duree_minutes || 60) * 60000 > slotStart;
                        })
                        .map(c => c.chauffeur_id as string)
                    );
                    return chauffeurs
                      .filter(c => c.id !== editingCourse.chauffeur_id && c.statut === 'actif')
                      .map(c => (
                        <option key={c.id} value={c.id}>
                          {c.code} — {c.prenom} {c.nom}{busy.has(c.id) ? ' (deja sur ce creneau)' : ''}
                        </option>
                      ));
                  })()}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1.5">Motif</label>
                <select
                  value={replaceMotif}
                  onChange={(e) => setReplaceMotif(e.target.value)}
                  className="w-full px-3 py-2.5 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                >
                  <option value="">Pourquoi le chauffeur prevu ne fait pas ce trajet ?</option>
                  {MOTIFS_NON_REALISATION.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
              </div>
              <div className="flex gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setShowReplace(false)}
                  className="flex-1 px-3 py-2.5 border border-gray-200 text-gray-700 rounded-xl text-sm font-medium hover:bg-gray-50 transition-colors"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  onClick={handleReplace}
                  disabled={!replaceChauffeurId || !replaceMotif}
                  className="flex-1 px-3 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white rounded-xl text-sm font-medium transition-colors"
                >
                  Confirmer
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Course Form Modal */}
      {showForm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="p-5 border-b border-gray-100 flex items-center justify-between">
              <div>
                <p className="text-xs text-gray-500 uppercase tracking-wide">Planning</p>
                <h2 className="font-bold text-gray-900">{editingCourse ? 'Modifier la course' : 'Nouvelle course'}</h2>
              </div>
              <button onClick={() => setShowForm(false)} className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleSubmit} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Date et heure</label>
                <input type="datetime-local" value={form.date_heure} onChange={(e) => setForm({ ...form, date_heure: e.target.value })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none" required />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Chauffeur</label>
                  <select value={form.chauffeur_id} onChange={(e) => setForm({ ...form, chauffeur_id: e.target.value })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none">
                    <option value="">--</option>
                    {chauffeurs.map(c => <option key={c.id} value={c.id}>{c.code} {c.nom} {c.prenom}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Client</label>
                  <select value={form.client_id} onChange={(e) => setForm({ ...form, client_id: e.target.value })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none">
                    <option value="">--</option>
                    {clients.map(c => <option key={c.id} value={c.id}>{c.nom}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Coordinateur</label>
                <select value={form.coordinateur_id} onChange={(e) => setForm({ ...form, coordinateur_id: e.target.value })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none">
                  <option value="">--</option>
                  {chauffeurs.filter(c => c.is_coordinateur).map(c => <option key={c.id} value={c.id}>{c.code} {c.prenom} {c.nom}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Periode</label>
                  <select value={form.periode} onChange={(e) => setForm({ ...form, periode: e.target.value })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none">
                    <option value="matin">Matin (AM)</option>
                    <option value="apres_midi">Apres-midi (PM)</option>
                    <option value="astreinte">Astreinte</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Duree (min)</label>
                  <input type="number" min={15} step={15} value={form.duree_minutes} onChange={(e) => setForm({ ...form, duree_minutes: parseInt(e.target.value) || 60 })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none" />
                </div>
              </div>
              {/* Astreinte toggle */}
              <div className="flex items-center justify-between py-2 px-1">
                <div>
                  <label className="text-xs font-semibold text-gray-500 uppercase">Astreinte</label>
                  <p className="text-[10px] text-gray-400 mt-0.5">Course d'astreinte (hors planning regulier)</p>
                </div>
                <button
                  type="button"
                  onClick={() => setForm({ ...form, is_astreinte: !form.is_astreinte })}
                  className={`relative w-11 h-6 rounded-full transition-colors ${form.is_astreinte ? 'bg-amber-600' : 'bg-gray-200'}`}
                >
                  <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${form.is_astreinte ? 'translate-x-5' : ''}`} />
                </button>
              </div>
              {/* Brouillon toggle */}
              <div className="flex items-center justify-between py-2 px-1">
                <div>
                  <label className="text-xs font-semibold text-gray-500 uppercase">Brouillon</label>
                  <p className="text-[10px] text-gray-400 mt-0.5">Non publie, invisible pour les chauffeurs</p>
                </div>
                <button
                  type="button"
                  onClick={() => setForm({ ...form, is_brouillon: !form.is_brouillon })}
                  className={`relative w-11 h-6 rounded-full transition-colors ${form.is_brouillon ? 'bg-blue-600' : 'bg-gray-200'}`}
                >
                  <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${form.is_brouillon ? 'translate-x-5' : ''}`} />
                </button>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Ligne</label>
                <select value={form.ligne_id} onChange={(e) => { const l = lignes.find(x => x.id === e.target.value); setForm({ ...form, ligne_id: e.target.value, depart: l?.depart || form.depart, arrivee: l?.arrivee || form.arrivee }); }} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none">
                  <option value="">--</option>
                  {lignes.map(l => <option key={l.id} value={l.id}>{l.code} - {l.depart} ↔ {l.arrivee}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Depart</label>
                  <select value={form.depart} onChange={(e) => setForm({ ...form, depart: e.target.value })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none bg-white" required>
                    <option value="">{arretOptions.length ? '-- Arret de depart --' : '(choisir une ligne)'}</option>
                    {[...new Set([form.depart, ...arretOptions].filter(Boolean))].map(p => <option key={p} value={p}>{p}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Arrivee</label>
                  <select value={form.arrivee} onChange={(e) => setForm({ ...form, arrivee: e.target.value })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none bg-white" required>
                    <option value="">{arretOptions.length ? '-- Arret d arrivee --' : '(choisir une ligne)'}</option>
                    {[...new Set([form.arrivee, ...arretOptions].filter(Boolean))].map(p => <option key={p} value={p}>{p}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Planification</label>
                  <select value={form.statut_planification} onChange={(e) => setForm({ ...form, statut_planification: e.target.value })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none">
                    <option value="planifie">Planifie</option>
                    <option value="non_planifie">Non planifie</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Realisation</label>
                  <select value={form.statut_realisation} onChange={(e) => setForm({ ...form, statut_realisation: e.target.value })} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none">
                    <option value="programme">Programme</option>
                    <option value="en_cours">En cours</option>
                    <option value="en_retard">En retard</option>
                    <option value="termine">Termine</option>
                    <option value="annule">Annule</option>
                    <option value="remplace">Remplace</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Notes</label>
                <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none resize-none" />
              </div>
              <div className="flex gap-3 pt-2">
                {editingCourse && editingCourse.statut_realisation !== 'remplace' && (
                  <button type="button" onClick={() => { setReplaceChauffeurId(''); setReplaceMotif(''); setShowReplace(true); }} className="px-3 py-2 text-blue-600 border border-blue-200 rounded-xl text-sm font-medium hover:bg-blue-50 transition-colors flex items-center gap-1.5">
                    <RefreshCw className="w-3.5 h-3.5" /> Remplacer
                  </button>
                )}
                {editingCourse && (
                  <button type="button" onClick={handleDeleteCourse} className="px-3 py-2 text-red-600 border border-red-200 rounded-xl text-sm font-medium hover:bg-red-50 transition-colors">
                    Supprimer
                  </button>
                )}
                <button type="button" onClick={() => setShowForm(false)} className="flex-1 px-3 py-2 border border-gray-200 text-gray-700 rounded-xl text-sm font-medium hover:bg-gray-50 transition-colors">
                  Annuler
                </button>
                <button type="submit" className="flex-1 px-3 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-sm font-medium transition-colors">
                  {editingCourse ? 'Modifier' : 'Creer'} →
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Astreinte Period Modal */}
      {showAstreinte && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl">
            <div className="p-5 border-b border-gray-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Shield className="w-5 h-5 text-gray-700" />
                <h3 className="font-semibold text-gray-900">{editingAstreinte ? 'Modifier l\'astreinte' : 'Periode d\'astreinte'}</h3>
              </div>
              <button onClick={() => setShowAstreinte(false)} className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleAstreinteSubmit} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Chauffeur</label>
                <select
                  value={astreinteForm.chauffeur_id}
                  onChange={(e) => setAstreinteForm({ ...astreinteForm, chauffeur_id: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none"
                  required
                >
                  <option value="">-- Selectionner --</option>
                  {chauffeurs.map(c => (
                    <option key={c.id} value={c.id}>{c.code} - {c.nom} {c.prenom}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Ligne</label>
                <select
                  value={astreinteForm.ligne_id}
                  onChange={(e) => setAstreinteForm({ ...astreinteForm, ligne_id: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none"
                  required
                >
                  <option value="">-- Selectionner --</option>
                  {lignes.map(l => (
                    <option key={l.id} value={l.id}>{l.code} - {l.nom}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Coordinateur</label>
                <select
                  value={astreinteForm.coordinateur_id}
                  onChange={(e) => setAstreinteForm({ ...astreinteForm, coordinateur_id: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none"
                >
                  <option value="">-- Aucun --</option>
                  {chauffeurs.filter(c => c.is_coordinateur).map(c => (
                    <option key={c.id} value={c.id}>{c.code} - {c.nom} {c.prenom}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Debut</label>
                  <input
                    type="datetime-local"
                    value={astreinteForm.date_debut}
                    onChange={(e) => setAstreinteForm({ ...astreinteForm, date_debut: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Fin</label>
                  <input
                    type="datetime-local"
                    value={astreinteForm.date_fin}
                    onChange={(e) => setAstreinteForm({ ...astreinteForm, date_fin: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none"
                    required
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Notes</label>
                <textarea
                  value={astreinteForm.notes}
                  onChange={(e) => setAstreinteForm({ ...astreinteForm, notes: e.target.value })}
                  rows={3}
                  placeholder="Ex: Couverture soiree + nuit pour ligne Nord..."
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 outline-none resize-none"
                />
              </div>
              <div className="flex items-center justify-between py-2 px-1">
                <div>
                  <label className="text-xs font-semibold text-gray-500 uppercase">Brouillon</label>
                  <p className="text-[10px] text-gray-400 mt-0.5">Non publie, invisible pour les chauffeurs</p>
                </div>
                <button
                  type="button"
                  onClick={() => setAstreinteForm({ ...astreinteForm, is_brouillon: !astreinteForm.is_brouillon })}
                  className={`relative w-11 h-6 rounded-full transition-colors ${astreinteForm.is_brouillon ? 'bg-blue-600' : 'bg-gray-200'}`}
                >
                  <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${astreinteForm.is_brouillon ? 'translate-x-5' : ''}`} />
                </button>
              </div>
              <div className="flex gap-3 pt-2">
                {editingAstreinte && (
                  <button type="button" onClick={handleDeleteAstreinte} className="px-3 py-2.5 text-red-600 border border-red-200 rounded-xl text-sm font-medium hover:bg-red-50 transition-colors">
                    Supprimer
                  </button>
                )}
                <button type="button" onClick={() => { setShowAstreinte(false); setEditingAstreinte(null); }} className="flex-1 px-3 py-2.5 border border-gray-200 text-gray-700 rounded-xl text-sm font-medium hover:bg-gray-50 transition-colors">
                  Annuler
                </button>
                <button type="submit" className="flex-1 px-3 py-2.5 bg-gray-800 hover:bg-gray-900 text-white rounded-xl text-sm font-medium transition-colors">
                  {editingAstreinte ? 'Modifier' : 'Definir l\'astreinte'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Coordinateur Creneau Modal */}
      {showCoord && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl">
            <div className="p-5 border-b border-gray-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserCheck className="w-5 h-5 text-indigo-600" />
                <h3 className="font-semibold text-gray-900">{editingCoord ? 'Modifier le creneau' : 'Creneau de coordination'}</h3>
              </div>
              <button onClick={() => { setShowCoord(false); setEditingCoord(null); }} className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleCoordSubmit} className="p-5 space-y-4">
              <p className="text-[11px] text-gray-500 bg-indigo-50 border border-indigo-100 rounded-lg px-3 py-2">
                Le coordinateur verra sur son mobile <span className="font-semibold">uniquement les courses de cette ligne</span> qui tombent dans cette plage horaire.
              </p>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Coordinateur</label>
                <select
                  value={coordForm.coordinateur_id}
                  onChange={(e) => setCoordForm({ ...coordForm, coordinateur_id: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                  required
                >
                  <option value="">-- Selectionner --</option>
                  {chauffeurs.filter(c => c.is_coordinateur).map(c => (
                    <option key={c.id} value={c.id}>{c.code} - {c.nom} {c.prenom}</option>
                  ))}
                </select>
                {chauffeurs.filter(c => c.is_coordinateur).length === 0 && (
                  <p className="text-[10px] text-amber-600 mt-1">Aucun chauffeur marque comme coordinateur (fiche chauffeur).</p>
                )}
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Ligne supervisee</label>
                <select
                  value={coordForm.ligne_id}
                  onChange={(e) => setCoordForm({ ...coordForm, ligne_id: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                  required
                >
                  <option value="">-- Selectionner --</option>
                  {lignes.map(l => (
                    <option key={l.id} value={l.id}>{l.code} - {l.nom}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Debut</label>
                  <input
                    type="datetime-local"
                    value={coordForm.date_debut}
                    onChange={(e) => setCoordForm({ ...coordForm, date_debut: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Fin</label>
                  <input
                    type="datetime-local"
                    value={coordForm.date_fin}
                    onChange={(e) => setCoordForm({ ...coordForm, date_fin: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                    required
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Notes</label>
                <textarea
                  value={coordForm.notes}
                  onChange={(e) => setCoordForm({ ...coordForm, notes: e.target.value })}
                  rows={2}
                  placeholder="Ex: Coordination matin ligne 3..."
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none resize-none"
                />
              </div>
              <div className="flex items-center justify-between py-2 px-1">
                <div>
                  <label className="text-xs font-semibold text-gray-500 uppercase">Brouillon</label>
                  <p className="text-[10px] text-gray-400 mt-0.5">Non publie, invisible pour le coordinateur</p>
                </div>
                <button
                  type="button"
                  onClick={() => setCoordForm({ ...coordForm, is_brouillon: !coordForm.is_brouillon })}
                  className={`relative w-11 h-6 rounded-full transition-colors ${coordForm.is_brouillon ? 'bg-blue-600' : 'bg-gray-200'}`}
                >
                  <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${coordForm.is_brouillon ? 'translate-x-5' : ''}`} />
                </button>
              </div>
              <div className="flex gap-3 pt-2">
                {editingCoord && (
                  <button type="button" onClick={handleDeleteCoord} className="px-3 py-2.5 text-red-600 border border-red-200 rounded-xl text-sm font-medium hover:bg-red-50 transition-colors">
                    Supprimer
                  </button>
                )}
                <button type="button" onClick={() => { setShowCoord(false); setEditingCoord(null); }} className="flex-1 px-3 py-2.5 border border-gray-200 text-gray-700 rounded-xl text-sm font-medium hover:bg-gray-50 transition-colors">
                  Annuler
                </button>
                <button type="submit" className="flex-1 px-3 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-medium transition-colors">
                  {editingCoord ? 'Modifier' : 'Definir le creneau'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
