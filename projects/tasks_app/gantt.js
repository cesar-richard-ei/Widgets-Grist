
// ═══════════════════════════════════════════════════════════════════════
// STATE
// ═══════════════════════════════════════════════════════════════════════
let gristReady = false;
// Handshake abouti : Grist est là, même si les tables tardent à revenir. Distinct de
// gristReady, posé en fin de chargement, qui autorise les écritures.
let gristPresent = false;
let tasks = [], team = [], projects = [];
let TASK_COLS = new Set(); // colonnes reelles de Tasks (sweet spot : charges/dateCloture n'existent que si le widget Plan a ete ouvert)
function pruneTaskRecord(rec) {
    // Le code manipule le rattachement sous le nom « chantier » : le traduire vers la colonne réelle
    // avant l'élagage, sinon l'écriture partirait sans son rattachement, et sans le dire.
    const colonne = colonneChantier();
    if (colonne && colonne !== 'chantier' && Object.prototype.hasOwnProperty.call(rec, 'chantier')) {
        rec[colonne] = rec.chantier;
        delete rec.chantier;
    }
    if (TASK_COLS.size) { for (const k in rec) if (!TASK_COLS.has(k)) delete rec[k]; }
    // TASK_COLS vient de la lecture, qui rend aussi les colonnes calculées : une colonne passée en
    // formule côté document est lisible mais refuse l'écriture, et emporte le lot avec elle.
    const ecrivables = colonnesEcrivables('Tasks');
    if (ecrivables) { for (const k in rec) if (!ecrivables.has(k)) delete rec[k]; }
    // Le parent affiché est recalculé à la lecture : l'identifiant décalé d'un chantier ne désigne
    // aucun enregistrement et ne doit jamais partir en base. Un parent qui désigne une tâche réelle
    // reste légitime, sans quoi on ne pourrait plus créer de sous-tâche.
    if (rec.parentTask >= ID_CHANTIER) delete rec.parentTask;
    return rec;
}
let statusCfg = TF.buildStatusConfig(TF.DEFAULT_STATUSES, 'default'); // #1 : statuts dynamiques, alimente par TF.loadStatusConfig
let schemaMeta = null; // métadonnées Grist (_grist_Tables[_column]) lues une fois par ouverture, partagées entre helpers
let currentView = 'semester';
let viewStartDate = new Date();
let ganttNowAligned = false;
// Les tâches sont lues après le premier rendu : tant qu'elles manquent, la plage dessinée n'est pas
// celle du document, et le calage posé dessus ne vaut pas.
let tachesLues = false;
// La plage dessinée recule jusqu'à la tâche la plus ancienne : déplacer la fenêtre ne change donc
// pas ce que la grille couvre, et seul le défilement montre la période demandée. Armé par navigate,
// consommé au rendu, quand la grille a ses dimensions définitives.
let calerSurFenetre = false;
let selectedTaskId = null;
let largeurRendue = null;
let sortMode = 'date';
let colorMode = 'responsable';
let categoriesProjet = [];
// Bandeaux replies, par identifiant de projet. Persiste comme le repli des taches.
let groupesReplies = new Set();
try { groupesReplies = new Set(JSON.parse(localStorage.getItem('taskflow_gantt_groupes_replies') || '[]').map(Number).filter(n => !isNaN(n))); } catch (e) {}
// WBS-02: état expand/collapse par tâche parente
let expandedTasks = new Set();
try { expandedTasks = new Set(JSON.parse(localStorage.getItem('taskflow_gantt_expanded') || '[]').map(Number).filter(n => !isNaN(n))); } catch (e) {}
let sortableInstance = null;
let filters = { project: [], domaine: [], responsable: [], contributeur: [], tag: [] };  // GEN-02: Arrays pour compatibilité inter-widgets
// Un dropdown par facette dans la barre : le descripteur tient l'ordre et les cibles DOM, pour que
// menus, compteurs et pastilles se construisent au même endroit.
const FACETTES = [
    { cle: 'project', dropdown: 'filtreProjet', menu: 'menuProjet' },
    { cle: 'domaine', dropdown: 'filtreDomaine', menu: 'menuDomaine' },
    { cle: 'responsable', dropdown: 'filtreResponsable', menu: 'menuResponsable' },
    { cle: 'contributeur', dropdown: 'filtreContributeur', menu: 'menuContributeur' },
    { cle: 'tag', dropdown: 'filtreTag', menu: 'menuTag' }
];
const filtresVides = () => ({ project: [], domaine: [], responsable: [], contributeur: [], tag: [] });
const filtresPoses = () => ({ project: filters.project, domaine: filters.domaine, responsable: filters.responsable, contributeur: filters.contributeur, tag: filters.tag });
// Filtres cross-page : persistés en localStorage, cloisonnés par document (setOption reste par-section).
let filterDocId = 'local';
function filterStorageKey() { return 'taskflow_gantt_filters:' + filterDocId; }
// Les liens de dépendance se tracent par défaut ; le choix de les masquer se garde par document.
let afficherLiens = true;
function cleDependances() { return 'taskflow_gantt_dependances:' + filterDocId; }
function majBoutonDependances() {
    const b = document.getElementById('btnDependances');
    if (!b) return;
    b.setAttribute('aria-pressed', String(afficherLiens));
    b.classList.toggle('active', afficherLiens);
}
function hydraterDependances() {
    try { afficherLiens = localStorage.getItem(cleDependances()) !== 'false'; } catch (e) {}
    majBoutonDependances();
}
function basculerDependances() {
    afficherLiens = !afficherLiens;
    try { localStorage.setItem(cleDependances(), String(afficherLiens)); } catch (e) {}
    majBoutonDependances();
    render();
}
function persistFilters() {
    try { localStorage.setItem(filterStorageKey(), JSON.stringify(filtresPoses())); } catch (e) {}
}
function hydrateFilters() {
    try {
        const s = JSON.parse(localStorage.getItem(filterStorageKey()) || 'null');
        if (!s) return;
        filters.project = Array.isArray(s.project) ? s.project : [];
        filters.domaine = Array.isArray(s.domaine) ? s.domaine : [];
        filters.responsable = Array.isArray(s.responsable) ? s.responsable : [];
        filters.contributeur = Array.isArray(s.contributeur) ? s.contributeur : [];
        filters.tag = Array.isArray(s.tag) ? s.tag : [];
    } catch (e) {}
}
// Vue appliquée : on retire les valeurs absentes des données courantes (ex. autre page/table).
function effectiveFilters() {
    return {
        project: filters.project.filter(id => projects.some(p => p.id === id)),
        domaine: filters.domaine.filter(d => domainesConnus().includes(d)),
        responsable: filters.responsable.filter(id => team.some(m => m.id === id)),
        contributeur: filters.contributeur.filter(id => team.some(m => m.id === id)),
        tag: filters.tag.filter(t => tagsConnus().includes(t))
    };
}

// Le domaine d'une personne, c'est son équipe : la colonne `Team.Domaine`, facultative comme celles
// du Plan. Sans elle, il n'y a pas de domaine à proposer et le groupe de filtre disparaît.
function domainesConnus() {
    const vus = [];
    for (const m of team) if (m.Domaine && !vus.includes(m.Domaine)) vus.push(m.Domaine);
    return vus.sort(parOrdreAlphabetique);
}
// Les domaines sont désignés par leur rang, pour n'avoir rien à échapper dans un attribut onclick.
const couleurDeDomaine = (d) => TF.couleurDeDomaine(team, d);

// Domaine du responsable d'un chantier, affiché en bandeau sur sa ligne et sa piste.
function domaineDeChantier(t) {
    if (!estChantier(t) || !t.Responsable) return null;
    const m = team.find(x => x.id === t.Responsable);
    return m && m.Domaine ? m.Domaine : null;
}
// Filtré par domaine, le liseret passe du chantier au bandeau de son projet.
function domaineAffiche(t) {
    return effectiveFilters().domaine.length ? null : domaineDeChantier(t);
}
// Reprennent --row-height et --bandeau-domaine de gantt.html.
const HAUTEUR_LIGNE = 44;
const HAUTEUR_BANDEAU_DOMAINE = 24;

function geometrieDesLignes() {
    const hauteurs = currentVisible.map(v => HAUTEUR_LIGNE + HAUTEUR_BANDEAU_DOMAINE *
        (v.groupe ? v.groupe.domaines.length : (v.task && domaineAffiche(v.task) ? 1 : 0)));
    const g = TF.geometrieDesLignes(hauteurs);
    g.hauteurs = hauteurs;
    g.hautContenu = (i) => g.hauts[i] + hauteurs[i] - HAUTEUR_LIGNE;
    return g;
}

// Seules les lignes proches de l'écran sont construites : tout déplié, le document du métier
// comptait 24 600 éléments, reconstruits à chaque rendu. Des cales tiennent la hauteur du reste.
// Le tri manuel garde toutes ses lignes, Sortable travaillant sur leur rang dans la liste.
const MARGE_FENETRE = 800;
let exportComplet = false;
let geometrieRendue = null;
let fenetreRendue = null;

function fenetreVisee(lignes) {
    const n = currentVisible.length;
    if (sortMode === 'manual' || !n || exportComplet) return { debut: 0, fin: n - 1 };
    const sc = document.getElementById('timelineScroll');
    const haut = sc.scrollTop - MARGE_FENETRE;
    const bas = sc.scrollTop + (sc.clientHeight || window.innerHeight) + MARGE_FENETRE;
    let debut = 0;
    while (debut < n - 1 && lignes.hauts[debut + 1] <= haut) debut++;
    let fin = debut;
    while (fin < n - 1 && lignes.hauts[fin + 1] < bas) fin++;
    return { debut: debut, fin: fin };
}

// La fenêtre, précédée du bandeau de projet qui la coiffe, pour qu'il reste collé en haut.
function rangsConstruits(fenetre) {
    const rangs = [];
    let g = fenetre.debut;
    while (g > 0 && !currentVisible[g].groupe) g--;
    if (g < fenetre.debut && currentVisible[g] && currentVisible[g].groupe) rangs.push(g);
    for (let i = fenetre.debut; i <= fenetre.fin; i++) rangs.push(i);
    return rangs;
}

function avecCales(rangs, lignes, ligne, cale) {
    let html = '', bas = 0;
    for (const i of rangs) {
        if (lignes.hauts[i] > bas) html += cale(lignes.hauts[i] - bas);
        html += ligne(i);
        bas = lignes.hauts[i] + lignes.hauteurs[i];
    }
    if (lignes.total > bas) html += cale(lignes.total - bas);
    return html;
}

function fenetreDepassee() {
    if (!geometrieRendue || !fenetreRendue || !currentVisible.length) return false;
    const sc = document.getElementById('timelineScroll');
    const l = geometrieRendue, f = fenetreRendue;
    const hautRendu = l.hauts[f.debut], basRendu = l.hauts[f.fin] + l.hauteurs[f.fin];
    return (sc.scrollTop < hautRendu && f.debut > 0)
        || (sc.scrollTop + sc.clientHeight > basRendu && f.fin < currentVisible.length - 1);
}

const bandeauDomaine = (domaine, rang = 0) => '<span class="bandeau-domaine" style="background-color:' +
    escapeAttr(couleurDeDomaine(domaine)) + (rang ? ';top:' + rang * HAUTEUR_BANDEAU_DOMAINE + 'px' : '') + '">' + escapeHtml(domaine) + '</span>';

function basculerDomaine(rang) {
    const d = domainesConnus()[rang];
    if (d) toggleFilter('domaine', d);
}

function tagsConnus() {
    const vus = new Set();
    for (const t of tasks) for (const tag of getTagsArray(t)) vus.add(tag);
    return Array.from(vus).sort(parOrdreAlphabetique);
}
// Un seul niveau : le tag d'un chantier vaut pour ses tâches, celui d'une tâche pour ses sous-tâches.
// Même règle que la colonne Tasks.tagsEffectifs du document.
function tagsDeLigne(t) {
    const tags = new Set(getTagsArray(t));
    const parent = t && t.parentTask ? tasks.find(x => x.id === t.parentTask) : null;
    for (const tag of getTagsArray(parent)) tags.add(tag);
    return tags;
}
// Tags reçus du parent direct, avec le titre de la ligne qui les porte.
function tagsHerites(data) {
    let parent = data.parentTask ? tasks.find(x => x.id === data.parentTask) : null;
    if (!parent && data.chantier) parent = tasks.find(x => estChantier(x) && x.idChantier === data.chantier);
    const herites = new Map();
    for (const tag of getTagsArray(parent)) if (!data.tags.includes(tag)) herites.set(tag, parent.titre || '');
    return herites;
}
function basculerTag(rang) {
    const t = tagsConnus()[rang];
    if (t) toggleFilter('tag', t);
}
let dragState = { active: false, type: null, taskId: null, startX: 0, originalLeft: 0, originalWidth: 0, originalStart: null, originalEnd: null, deplace: false };
let panelState = { open: false, isNew: false, taskId: null, taskIndex: -1, taskList: [], editData: null, dirty: false };
let effectiveStart = new Date();    // Plage effective calculée à chaque render()
let effectiveDays = 30;             // = période vue + extension pour tâches qui chevauchent
let effectiveCellWidth = 60;        // Largeur cellule adaptée (min = cfg.cellWidth, max = remplir widget)
let effectivePxPerDay = 34;         // pxPerDay réel (utilisé aussi dans drag/drop)
let saveTimeout = null;
// Geste souris en cours (mousedown -> mouseup, plus un court sursis apres le
// relachement) : tant qu'il dure, render() ne doit pas reconstruire #taskList ni
// #timelineGrid, sinon la ligne ou la barre visee est arrachee du DOM avant que le
// navigateur emette 'click'.
let gesteSourisEnCours = false;
let renduEnAttente = false;
let timeoutDesarmement = null; // id du setTimeout de desarmement du mouseup, pour pouvoir l'annuler

// ═══════════════════════════════════════════════════════════════════════
// UTILITIES
// ═══════════════════════════════════════════════════════════════════════
const escapeHtml = (t) => { if (!t) return ''; const d = document.createElement('div'); d.textContent = t; return d.innerHTML; };
// textContent puis innerHTML ne touche pas aux guillemets : une valeur du document placée dans un
// attribut peut en sortir et poser son propre gestionnaire d'événement.
const escapeAttr = (t) => escapeHtml(t).replace(/"/g, '&quot;');
// Les couleurs viennent aussi du document, et partent dans un attribut style.
const couleurSure = (c) => (typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c)) ? c : '#6366f1';
const gristToDate = (ts) => { if (ts == null || ts === '') return null; const n = Number(ts); return isNaN(n) ? null : new Date(n * 1000); };
const dateToGrist = (d) => d ? Math.floor(d.getTime() / 1000) : null;
const FORMAT_DATE_COURTE = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'short' });
const formatDateShort = (d) => d ? FORMAT_DATE_COURTE.format(d) : '-';
const formatDateISO = (d) => d ? d.toISOString().split('T')[0] : '';
const isWeekend = (d) => d.getDay() === 0 || d.getDay() === 6;
const isSameDay = (a, b) => a && b && a.toDateString() === b.toDateString();
const getDaysDiff = (a, b) => Math.round((b - a) / 86400000);
const addDays = (d, n) => { const r = new Date(d); r.setDate(r.getDate() + n); return r; };
const getTaskPriority = (t) => (t?.priorite >= 1 && t?.priorite <= 4) ? parseInt(t.priorite) : 3;
const isJalon = (t) => t?.type === 'jalon';

function showToast(msg, type = 'info') { const c = document.getElementById('toastContainer'); const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = msg; c.appendChild(t); setTimeout(() => t.remove(), 3000); }

// Un refus d'écriture porte la raison, la perdre laisse l'utilisateur devant un échec muet et
// personne ne sait quelle colonne pose problème. Tronqué : le toast n'a pas la place d'une trace.
function messageErreur(e) {
    const brut = (e && (e.message || e.error)) || String(e || '');
    return brut.length > 120 ? brut.slice(0, 120) + '…' : brut;
}

function showSaveIndicator() { const el = document.getElementById('saveIndicator'); el.classList.add('visible'); clearTimeout(saveTimeout); saveTimeout = setTimeout(() => el.classList.remove('visible'), 1500); }

// RefList/ChoiceList helpers
function getRefListArray(val) { if (!val) return []; if (Array.isArray(val)) return val[0] === 'L' ? val.slice(1).map(Number).filter(n => !isNaN(n)) : val.map(Number).filter(n => !isNaN(n)); return []; }
function toGristRefList(arr) { return arr && arr.length ? ['L', ...arr] : null; }
function getChoiceListArray(val) { if (!val) return []; if (Array.isArray(val)) return val[0] === 'L' ? val.slice(1) : val; return []; }
function toGristChoiceList(arr) { return arr && arr.length ? ['L', ...arr] : null; }
const getAssigneesArray = (t) => getRefListArray(t?.assignees);
const getDependsOnArray = (t) => getRefListArray(t?.dependDe);
// Un lien début→début se lit dans sa propre colonne : Grist tient une RefList par type de lien,
// plutôt qu'un type porté à côté d'une liste unique, qui ne se relirait pas dans le document. La
// colonne appartient à la structure du document, elle est donc facultative : sans elle, les liens
// début→début disparaissent du volet comme du tracé.
const COL_DEP_DEBUT = 'dependDebutDe';
const getStartDependsOnArray = (t) => getRefListArray(t?.[COL_DEP_DEBUT]);
const depDebutDisponible = () => TASK_COLS.has(COL_DEP_DEBUT);
function tagsDisponibles() {
    const colonnes = colonnesEcrivables(panelState.estChantier ? 'Chantiers' : 'Tasks');
    return colonnes ? colonnes.has('tags') : !panelState.estChantier && TASK_COLS.has('tags');
}
const getTagsArray = (t) => getChoiceListArray(t?.tags);

// Project/Team helpers
const getProjectName = (id) => { const p = projects.find(x => x.id === id); return p?.nom || ''; };
const getProjectColor = (id) => { const p = projects.find(x => x.id === id); return p?.couleur || '#64748b'; };
const getTeamMemberName = (id) => { const m = team.find(x => x.id === id); return m?.nom || ''; };
const getTeamMemberColor = (id) => { const m = team.find(x => x.id === id); return m?.couleur || '#3e5de7'; };
const getInitials = (n) => n ? n.split(' ').map(x => x[0]).join('').toUpperCase().slice(0, 2) : '?';

// Couleur d'une tâche selon le mode courant, avec override individuel (task.couleur)
function getTaskColor(t) {
    if (t?.couleur && /^#[0-9a-f]{3,8}$/i.test(t.couleur)) return t.couleur;
    switch (colorMode) {
        case 'project': return t?.projet ? getProjectColor(t.projet) : '#94a3b8';
        case 'responsable': return t?.Responsable ? getTeamMemberColor(t.Responsable) : '#94a3b8';
        case 'assignee': { const a = getAssigneesArray(t); return a.length ? getTeamMemberColor(a[0]) : '#94a3b8'; }
        case 'status': return TF.getStatus(statusCfg, t?.statut || statusCfg.firstValue).fillColor;
        case 'priority':
        default: return PRIORITY_COLORS[getTaskPriority(t)];
    }
}
function getTaskBarGradient(t) {
    const c = getTaskColor(t);
    return 'linear-gradient(135deg, ' + c + ', color-mix(in srgb, ' + c + ' 70%, white))';
}

// ═══════════════════════════════════════════════════════════════════════
// WBS (hiérarchie sous-tâches) — API commune
// ═══════════════════════════════════════════════════════════════════════
// Hiérarchie des tâches, reconstruite à chaque loadAllData. La logique vit dans le cœur, quatre
// widgets en ayant chacun leur copie.
let arbre = TF.construireArbre([]);
function rebuildChildrenCache() {
    arbre = TF.construireArbre(tasks);
    if (arbre.cycles.size) console.warn('WBS: cycles detectes sur les taches', [...arbre.cycles]);
}
// Type d'une colonne d'après les métadonnées Grist, null si la table ou la colonne manque.
function typeColonne(tableId, colId) {
    if (!schemaMeta) return null;
    const t = (schemaMeta.tables || []).find(x => x.tableId === tableId);
    if (!t) return null;
    const c = (schemaMeta.cols || []).find(x => x.parentId === t.id && x.colId === colId);
    return c ? c.type : null;
}

// Les dates d'un chantier ne portent pas le même nom partout : le document du métier les appelle
// Debut et Fin. On retient la première qui existe et qui est bien une date, sans quoi
// pruneChantierRecord les élague et aucune date de chantier ne part en base.
const NOMS_DATE_CHANTIER = { debut: ['Date_debut', 'Debut'], fin: ['Date_fin', 'Fin'] };
function colonneDateChantier(borne) {
    const noms = NOMS_DATE_CHANTIER[borne];
    if (!schemaMeta) return noms[0];
    return noms.find(n => typeColonne('Chantiers', n) === 'Date') || noms[0];
}

// Le rattachement d'une tâche à son chantier est porté par Tasks.chantier. Sur les documents où
// parentTask a été repointé vers Chantiers sans que la colonne existe encore, c'est parentTask qui
// le porte : on se fie au type déclaré, jamais à la valeur.
function colonneChantier() {
    if (typeColonne('Tasks', 'chantier') === 'Ref:Chantiers') return 'chantier';
    if (typeColonne('Tasks', 'parentTask') === 'Ref:Chantiers') return 'parentTask';
    // Le document du métier nomme la colonne « Chantiers ». Le lien se reconnaît à son type, le nom
    // appartenant à la personne qui tient la structure du document.
    const t = schemaMeta && (schemaMeta.tables || []).find(x => x.tableId === 'Tasks');
    if (!t) return null;
    const c = (schemaMeta.cols || []).find(x => x.parentId === t.id && x.type === 'Ref:Chantiers');
    return c ? c.colId : null;
}
// Colonnes d'une table dans lesquelles une écriture a une chance d'aboutir : celles qui existent, et
// qui ne sont pas calculées. Rend null quand les métadonnées manquent, auquel cas rien n'est élagué.
function colonnesEcrivables(tableId) {
    if (!schemaMeta) return null;
    const t = (schemaMeta.tables || []).find(x => x.tableId === tableId);
    if (!t) return null;
    return new Set((schemaMeta.cols || []).filter(c => c.parentId === t.id && !TF.estCalculee(c)).map(c => c.colId));
}

// Grist rejette le lot entier dès qu'une action vise une colonne absente ou calculée : une seule
// colonne en trop et rien n'est enregistré. Les tâches passent par pruneTaskRecord ; les chantiers
// vivent dans une table que le widget ne crée pas, dont la structure appartient au document, d'où le
// même élagage avant chaque écriture. La création posait Projets sans ce filet, ce que la
// modification ne fait pas : elle seule échouait sur un document où la colonne est calculée.
function pruneChantierRecord(rec) {
    const colonnes = colonnesEcrivables('Chantiers');
    if (colonnes) { for (const k in rec) if (!colonnes.has(k)) delete rec[k]; }
    return rec;
}

// parentTask ne désigne une sous-tâche que lorsqu'il pointe Tasks. Sans ce garde-fou, un parentTask
// qui désigne un chantier rattache les tâches entre elles, les identifiants des deux tables se
// recouvrant.
const parentTaskEstHierarchie = () => typeColonne('Tasks', 'parentTask') === 'Ref:Tasks';

const ID_CHANTIER = TF.ID_CHANTIER;
const estChantier = (t) => !!t && t.estChantier === true;

function chantierEnLigne(c) {
    const projets = getRefListArray(c.Projets);
    return {
        id: ID_CHANTIER + c.id, idChantier: c.id, estChantier: true,
        titre: c.Nom_du_chantier || '', description: c.Description || '',
        dateDebut: c[colonneDateChantier('debut')] || null, dateEcheance: c[colonneDateChantier('fin')] || null,
        projet: projets.length ? projets[0] : 0, projets: projets,
        assignees: c.Contributeurs || null, Responsable: c.Responsable || null, tags: c.tags || null,
        type: 'tache', statut: '', priorite: null, parentTask: null
    };
}

// Insère les chantiers comme lignes de niveau 0 et réécrit le parent de chaque tâche : sa tâche
// parente si elle en a une, sinon son chantier.
function fusionnerChantiers(brut) {
    const colonne = colonneChantier();
    if (!colonne || !brut) return;
    const chantiers = convert(brut).map(chantierEnLigne);
    const parProjet = new Map(chantiers.map(c => [c.idChantier, c.projet]));
    const hierarchie = parentTaskEstHierarchie();
    for (const t of tasks) {
        const idChantier = t[colonne];
        t.chantier = idChantier || null;
        t.parentTask = TF.parentAvecChantier(t, colonne, hierarchie);
        if (!t.projet && idChantier && parProjet.has(idChantier)) t.projet = parProjet.get(idChantier);
    }
    tasks = chantiers.concat(tasks);
}

// Données du volet pour un chantier. Les dates absentes sont préremplies depuis ses tâches, tout en
// restant modifiables ; les assignés et les charges sont des remontées de ses tâches, pas des
// valeurs propres au chantier.
function donneesChantier(c) {
    const taches = getAllDescendants(c.id).filter(t => !estChantier(t));
    const bornes = aggregateDates(c);
    const assignes = [];
    for (const t of taches) for (const id of getAssigneesArray(t)) if (!assignes.includes(id)) assignes.push(id);
    const cumul = new Map();
    for (const t of taches) {
        for (const ch of TF.parseCharges(t.charges)) cumul.set(ch.teamId, (cumul.get(ch.teamId) || 0) + (Number(ch.heures) || 0));
    }
    return {
        titre: c.titre, description: c.description || '', type: 'chantier',
        dateDebut: c.dateDebut || bornes.start || null,
        dateEcheance: c.dateEcheance || bornes.end || null,
        projet: c.projet || null, projets: (c.projets || []).slice(),
        Responsable: c.Responsable || null,
        assignees: assignes,
        charges: Array.from(cumul, ([teamId, heures]) => ({ teamId: teamId, heures: heures })),
        dependDe: [], dependDebutDe: [], tags: getTagsArray(c), subtasks: [], progression: 0, priorite: null,
        estimationH: null, tempsPasse: null, couleur: null, parentTask: null
    };
}

const getChildren = (id) => arbre.enfants(id);
const hasChildren = (t) => arbre.aDesEnfants(t);
const getAllDescendants = (id) => arbre.descendants(id);
const canSetParent = (id, nouveauParent) => arbre.peutAvoirPourParent(id, nouveauParent);
// Agrégations calculées à la demande, jamais persistées.
const aggregateProgress = (t) => arbre.progression(t);
const aggregateDates = (t) => arbre.bornes(t);
// Anti-cycle : true si newParent peut être affecté à taskId sans créer de boucle
// Agrégations — calculées à la demande, JAMAIS persistées côté Grist
// Date sur laquelle une ligne se trie : la sienne, sinon celle que sa barre affiche, agrégée de ses
// enfants. Le document du métier ne saisit pas les dates d'un chantier : les lire brutes les rendait
// toutes vides, donc égales, et le tri par date laissait l'ordre d'insertion en place.
function dateDeTri(t) {
    if (t.dateDebut != null) return t.dateDebut;
    const agrege = aggregateDates(t).start;
    return agrege != null ? agrege : 0;
}
// WBS-02: toggle expand/collapse d'une branche
function toggleExpand(id) {
    if (expandedTasks.has(id)) expandedTasks.delete(id); else expandedTasks.add(id);
    localStorage.setItem('taskflow_gantt_expanded', JSON.stringify([...expandedTasks]));
    render();
}
// Un filtre retient souvent des tâches rangées sous un chantier replié : on déplie le chemin qui y
// mène, sans quoi seul le chantier grisé paraîtrait. L'utilisateur peut ensuite replier à la main.
function deplierVersLesResultats() {
    const f = effectiveFilters();
    if (!FACETTES.some(facette => f[facette.cle].length)) return;
    for (const t of getFilteredTasks()) {
        let parent = t.parentTask ? tasks.find(x => x.id === t.parentTask) : null, guard = 0;
        while (parent && guard++ < 64) {
            expandedTasks.add(parent.id);
            parent = parent.parentTask ? tasks.find(x => x.id === parent.parentTask) : null;
        }
    }
    localStorage.setItem('taskflow_gantt_expanded', JSON.stringify([...expandedTasks]));
}
// WBS-02: replie toutes les branches d'un coup (fermeture seule, pas d'ouverture)
function collapseAll() {
    if (!expandedTasks.size) return;
    expandedTasks.clear();
    localStorage.setItem('taskflow_gantt_expanded', JSON.stringify([]));
    render();
}
// Tri au sein d'une fratrie selon sortMode
function sortFratrie(arr) {
    if (sortMode === 'priority') {
        return arr.slice().sort((a, b) => { const pa = getTaskPriority(a), pb = getTaskPriority(b); return pa !== pb ? pa - pb : dateDeTri(a) - dateDeTri(b); });
    }
    if (sortMode === 'date') {
        return arr.slice().sort((a, b) => dateDeTri(a) - dateDeTri(b));
    }
    return arr.slice(); // 'manual' — respecte l'ordre dans tasks[]
}
// Les chantiers d'un même projet restent affichés ensemble : le tri courant s'applique
// à l'intérieur de chaque projet, et les projets se suivent dans l'ordre de leur premier
// chantier. Sans cela, un tri par date entrelace les projets ligne à ligne.
function grouperParProjet(racines) {
    const groupes = new Map();
    for (const t of racines) {
        const cle = t.projet || 0;
        if (!groupes.has(cle)) groupes.set(cle, []);
        groupes.get(cle).push(t);
    }
    const out = [];
    for (const groupe of groupes.values()) out.push(...groupe);
    return out;
}

// Construit la liste aplatie des tâches visibles (DFS) avec respect filtres + expand/collapse
// Renvoie [{task, depth, dimmed}]
function buildVisibleTasks() {
    const filtered = getFilteredTasks();
    const directMatches = new Set(filtered.map(t => t.id));
    // branches = tâches dont elles-mêmes OU un ancêtre OU un descendant match
    const branchTasks = new Set();
    for (const t of filtered) {
        let cur = t, guard = 0;
        while (cur && guard++ < 64) {
            branchTasks.add(cur.id);
            cur = cur.parentTask ? tasks.find(x => x.id === cur.parentTask) : null;
        }
        for (const d of getAllDescendants(t.id)) branchTasks.add(d.id);
    }
    // Racines (tâches sans parent existant)
    const rootsAll = tasks.filter(t => !t.parentTask || !tasks.find(x => x.id === t.parentTask));
    const roots = grouperParProjet(sortFratrie(rootsAll.filter(t => branchTasks.has(t.id))));
    const visible = [];
    const walk = (node, depth) => {
        const dimmed = !directMatches.has(node.id);
        visible.push({ task: node, depth, dimmed });
        if (hasChildren(node) && expandedTasks.has(node.id)) {
            const kids = sortFratrie(getChildren(node.id).filter(k => branchTasks.has(k.id)));
            for (const k of kids) walk(k, depth + 1);
        }
    };
    for (const r of roots) walk(r, 0);
    return avecBandeauxDeProjet(visible, domainesFiltresParProjet(filtered));
}

// Domaines du filtre que touchent les lignes retenues, rangés sous le projet de leur racine.
function domainesFiltresParProjet(retenues) {
    const voulus = effectiveFilters().domaine;
    const parProjet = new Map();
    if (!voulus.length) return parProjet;
    for (const t of retenues) {
        let racine = t, guard = 0;
        while (racine.parentTask && guard++ < 64) {
            const parent = tasks.find(x => x.id === racine.parentTask);
            if (!parent) break;
            racine = parent;
        }
        const cle = racine.projet || 0;
        if (!parProjet.has(cle)) parProjet.set(cle, new Set());
        for (const d of domainesDeLigne(t)) if (voulus.includes(d)) parProjet.get(cle).add(d);
    }
    return parProjet;
}

// Tasks et Chantiers portent chacune leur colonne Responsable, indépendamment : sur un chantier,
// c'est celle de sa table qui décide, sinon la saisie n'aurait pas de destination.
function responsableDisponible() {
    if (!panelState.estChantier) return TASK_COLS.has('Responsable');
    const colonnes = colonnesEcrivables('Chantiers');
    return !colonnes || colonnes.has('Responsable');
}

// Le responsable reprend la présentation des contributeurs, mais n'accepte qu'une personne : c'est
// lui qui porte la couleur de la ligne. La colonne étant facultative, la ligne disparaît avec elle.
function ligneResponsable(data, options, recherche, sansResultat) {
    if (!responsableDisponible()) return '';
    const choisi = data.Responsable
        ? '<div class="asg-list"><div class="asg resp-choisi"><span class="asg-ava" style="background:' + getTeamMemberColor(data.Responsable) + '">' + getInitials(getTeamMemberName(data.Responsable)) + '</span>' +
          '<span class="an">' + escapeHtml(getTeamMemberName(data.Responsable)) + '</span>' +
          '<button class="asg-x" title="Retirer" onclick="choisirResponsable(null)">×</button></div></div>'
        : '';
    return '<div class="prop-row"><span class="prop-label">Responsable</span><div class="prop-value">' + choisi +
        '<div class="multi-select" id="responsableSelect"><button class="addbtn" onclick="toggleMultiSelect(\'responsableSelect\')"><span style="font-size:1rem;line-height:1">+</span> ' +
        (data.Responsable ? 'Changer de responsable' : 'Choisir un responsable') + '</button>' +
        '<div class="multi-select-dropdown">' + recherche + (options || '<div class="multi-select-empty">Aucun membre</div>') + sansResultat + '</div></div>' +
    '</div></div>';
}

// Le domaine d'un projet est celui de son responsable. Sans responsable, ou si celui-ci n'en porte
// pas, le projet ferme la liste sous « Sans domaine ».
function domaineDeProjet(p) {
    const m = p.responsable ? team.find(x => x.id === p.responsable) : null;
    return m && m.Domaine ? m.Domaine : SANS_DOMAINE;
}
function projetsParDomaine(liste) {
    const noms = domainesConnus().concat(SANS_DOMAINE);
    return noms.map(domaine => ({
        domaine: domaine,
        projets: liste.filter(p => domaineDeProjet(p) === domaine).sort((a, b) => parOrdreAlphabetique(a.nom, b.nom))
    })).filter(g => g.projets.length);
}

// Le premier projet d'un chantier donne sa couleur et son groupe, les suivants ne font que le rattacher.
function ligneProjetsChantier(data, recherche, sansResultat) {
    const choisis = data.projets.map(id => {
        const p = projects.find(x => x.id === id);
        return '<div class="asg projet-choisi"><span class="project-color-dot" style="background:' + couleurSure((p && p.couleur) || '#94a3b8') + '"></span>' +
            '<span class="an">' + escapeHtml(p ? p.nom : '?') + '</span>' +
            '<button class="asg-x" title="Retirer" onclick="retirerProjetChantier(' + id + ')">×</button></div>';
    }).join('');
    const optionDeProjet = (p) => {
        const coche = data.projets.includes(p.id);
        return '<div class="multi-select-option ' + (coche ? 'selected' : '') + '" onclick="basculerProjetChantier(' + p.id + ')">' +
            '<input type="checkbox" ' + (coche ? 'checked' : '') + ' onclick="event.stopPropagation();basculerProjetChantier(' + p.id + ')">' +
            '<span class="member-color-dot" style="background:' + couleurSure(p.couleur || '#94a3b8') + '"></span>' + escapeHtml(p.nom) + '</div>';
    };
    const options = projetsParDomaine(projects.filter(p => p.actif !== false || data.projets.includes(p.id)))
        .map((g, rang) => '<div class="fm-group-label' + (rang === 0 ? ' first' : '') + '">' + escapeHtml(g.domaine) + '</div>' + g.projets.map(optionDeProjet).join('')).join('');
    return '<div class="prop-row"><span class="prop-label">Projets</span><div class="prop-value">' +
        (choisis ? '<div class="asg-list">' + choisis + '</div>' : '') +
        '<div class="multi-select" id="projetsSelect"><button class="addbtn" onclick="toggleMultiSelect(\'projetsSelect\')"><span style="font-size:1rem;line-height:1">+</span> Ajouter un projet</button>' +
        '<div class="multi-select-dropdown">' + recherche + (options || '<div class="multi-select-empty">Aucun projet</div>') + sansResultat + '</div></div>' +
    '</div></div>';
}

function basculerProjetChantier(id) {
    const projets = panelState.editData.projets;
    updateField('projets', projets.includes(id) ? projets.filter(x => x !== id) : projets.concat(id));
}

function retirerProjetChantier(id) {
    updateField('projets', panelState.editData.projets.filter(x => x !== id));
}

function choisirResponsable(id) {
    updateField('Responsable', id || null);
    const menu = document.getElementById('responsableSelect');
    if (menu) menu.classList.remove('open');
}

// Les blocs de propriétés sont posés par paquets, dans l'ordre du cadrage : un paquet dont toutes
// les lignes sont masquées ne doit pas laisser de cadre vide.
function groupeDeProps(...blocs) {
    const corps = blocs.join('');
    return corps ? '<div class="props-list">' + corps + '</div>' : '';
}

// Version servie, posée à la construction du site : le tag pour la racine, « dev » pour la version
// nightly. Le marqueur reste tel quel sur une copie locale, qui n'est passée par aucun déploiement.
const VERSION_SERVIE = '__VERSION_TASKFLOW__';

// Repère de déploiement, réservé à qui l'active : localStorage taskflow_show_version = "true".
function afficherVersion() {
    const badge = document.getElementById('badgeVersion');
    if (!badge) return;
    let actif;
    try { actif = localStorage.getItem('taskflow_show_version') === 'true'; } catch (e) { actif = false; }
    if (!actif) return;
    badge.textContent = VERSION_SERVIE.indexOf('__') === 0 ? 'local' : VERSION_SERVIE;
    badge.hidden = false;
}

// Une tâche appartient toujours à un chantier : le rattachement s'édite dans sa propre section, sur
// un document qui porte la table. Le nom réel de la colonne est résolu à l'écriture.
function sectionChantier(data, recherche, sansResultat) {
    if (!colonneChantier()) return '';
    const chantiers = tasks.filter(estChantier);
    if (!chantiers.length) return '';
    // Ordre alphabétique et champ de recherche, comme les autres sélecteurs du volet : la liste
    // suivait l'ordre d'affichage du Gantt, où retrouver un chantier parmi des dizaines se fait à
    // l'oeil.
    const tries = chantiers.slice().sort((a, b) => (a.titre || '').localeCompare(b.titre || '', 'fr'));
    const options = tries.map(c => '<div class="multi-select-option ' + (data.chantier === c.idChantier ? 'selected' : '') + '" onclick="choisirChantier(' + c.idChantier + ')">' + escapeHtml(c.titre || 'Sans titre') + '</div>').join('');
    const courant = chantiers.find(c => c.idChantier === data.chantier);
    const choisi = courant
        ? '<span class="multi-select-chip">' + escapeHtml(courant.titre || 'Sans titre') + '<span class="remove" onclick="event.stopPropagation();choisirChantier(null)">×</span></span>'
        : '';
    return '<div class="panel-section"><div class="panel-section-header"><span class="panel-section-title">Chantier</span></div>' +
        '<div class="form-group">' + choisi +
        '<div class="multi-select" id="chantierSelect"><button class="addbtn" onclick="toggleMultiSelect(\'chantierSelect\')"><span style="font-size:1rem;line-height:1">+</span> ' +
        (courant ? 'Changer de chantier' : 'Choisir un chantier') + '</button>' +
        '<div class="multi-select-dropdown">' + recherche + options + sansResultat + '</div></div>' +
    '</div></div>';
}

function choisirChantier(id) {
    const data = panelState.editData;
    if (data && data.parentTask && data.parentTask < ID_CHANTIER) {
        const parent = tasks.find(t => t.id === data.parentTask);
        if (parent && (parent.chantier || null) !== (id || null)) data.parentTask = null;
    }
    updateField('chantier', id || null);
    const menu = document.getElementById('chantierSelect');
    if (menu) menu.classList.remove('open');
}

// Deux têtes par ligne, le responsable puis un contributeur, le reste de l'équipe passe dans le
// compteur. Sans responsable renseigné, les deux premiers contributeurs tiennent la place.
function pastillesDeLigne(t, assignees) {
    const responsable = t.Responsable || null;
    const montres = [];
    if (responsable) montres.push(responsable);
    for (const id of assignees) {
        if (montres.length >= 2) break;
        if (!montres.includes(id)) montres.push(id);
    }
    if (!montres.length) return '';
    const autres = assignees.filter(id => !montres.includes(id)).length;
    const pastille = (id) => '<div class="task-avatar" style="background:' + getTeamMemberColor(id) + '" title="' + escapeHtml(getTeamMemberName(id)) + '">' + getInitials(getTeamMemberName(id)) + '</div>';
    return '<div class="task-avatars">' + montres.map(pastille).join('') +
        (autres > 0 ? '<div class="task-avatar more" title="' + autres + ' autre' + (autres > 1 ? 's' : '') + '">+' + autres + '</div>' : '') +
    '</div>';
}

// Nom de la catégorie d'un projet (Projet / Produit / Offre de service), vide si le document ne
// porte pas la table ou si le projet n'en a pas.
function categorieDuProjet(projet) {
    if (!projet || !projet.Categorie) return '';
    const c = categoriesProjet.find(x => x.id === projet.Categorie);
    return c ? (c.Categorie || '') : '';
}

// Insère un bandeau devant chaque groupe de projet. Le bandeau occupe une ligne à part entière :
// la timeline pose ses barres à l'index de la ligne, un bandeau sans ligne décalerait tout.
// Teinte du bandeau : celle du responsable du projet, à défaut celle du projet. Posée en fond
// translucide pour rester lisible sous le texte, en clair comme en sombre.
function couleurDeGroupe(projet) {
    if (!projet) return '#94a3b8';
    // Couleur du responsable seulement s'il en porte une : sans ce test, un responsable sans
    // couleur renverrait le bleu par défaut et tous les bandeaux se ressembleraient.
    const resp = projet.responsable ? team.find(m => m.id === projet.responsable) : null;
    if (resp && resp.couleur) return resp.couleur;
    return projet.couleur || '#94a3b8';
}

function fondTranslucide(couleur, part) {
    const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(couleur || '');
    if (!m) return 'transparent';
    return 'rgba(' + parseInt(m[1], 16) + ', ' + parseInt(m[2], 16) + ', ' + parseInt(m[3], 16) + ', ' + part + ')';
}

// La teinte est posée en aplat par-dessus le fond opaque de la ligne, et non en fond translucide :
// deux bandeaux collés en haut se recouvrent au défilement, et on lirait sinon les deux titres
// superposés.
function aplatDeTeinte(couleur, part) {
    const teinte = fondTranslucide(couleur, part);
    return 'linear-gradient(' + teinte + ', ' + teinte + ')';
}

function avecBandeauxDeProjet(visible, domainesParProjet) {
    const out = [];
    let projetPrecedent = null;
    for (const entree of visible) {
        if (entree.depth === 0) {
            const idProjet = entree.task.projet || 0;
            if (out.length === 0 || idProjet !== projetPrecedent) {
                const projet = projects.find(p => p.id === idProjet);
                out.push({
                    groupe: {
                        id: idProjet,
                        nom: projet ? projet.nom : 'Sans projet',
                        categorie: categorieDuProjet(projet),
                        couleur: couleurDeGroupe(projet),
                        domaines: domainesConnus().filter(d => (domainesParProjet.get(idProjet) || new Set()).has(d)),
                        replie: groupesReplies.has(idProjet)
                    },
                    depth: 0
                });
                projetPrecedent = idProjet;
            }
            if (groupesReplies.has(idProjet)) continue;
        } else if (groupesReplies.has(projetPrecedent)) {
            continue;
        }
        out.push(entree);
    }
    return out;
}

function toggleGroupeProjet(idProjet) {
    if (groupesReplies.has(idProjet)) groupesReplies.delete(idProjet); else groupesReplies.add(idProjet);
    localStorage.setItem('taskflow_gantt_groupes_replies', JSON.stringify([...groupesReplies]));
    render();
}

// Prédécesseurs d'une tâche, tous types de lien confondus : un cycle se forme aussi bien par des
// fin→début que par des début→début, ou en mélangeant les deux.
const getAllPredecessors = (t) => getDependsOnArray(t).concat(getStartDependsOnArray(t));

// Dependency cycle detection
function wouldCreateCycle(taskId, depId, visited = new Set()) {
    if (taskId === depId) return true;
    if (visited.has(depId)) return false;
    visited.add(depId);
    const depTask = tasks.find(t => t.id === depId);
    if (!depTask) return false;
    return getAllPredecessors(depTask).some(d => wouldCreateCycle(taskId, d, visited));
}
function getAvailableDependencies(taskId) { return tasks.filter(t => t.id !== taskId && !wouldCreateCycle(taskId, t.id)); }
function getBlockedTasks(taskId) { return tasks.filter(t => getDependsOnArray(t).includes(taskId)); }
function getStartBlockedTasks(taskId) { return tasks.filter(t => getStartDependsOnArray(t).includes(taskId)); }

// GANTT-06: Propagation des dates aux tâches dépendantes
function propagateDependencyDates(changedTaskId, visited = new Set()) {
    if (visited.has(changedTaskId)) return []; // Protection contre les cycles
    visited.add(changedTaskId);

    const changedTask = tasks.find(t => t.id === changedTaskId);
    if (!changedTask) return [];

    const changedEnd = gristToDate(changedTask.dateEcheance);
    const changedStart = gristToDate(changedTask.dateDebut);
    if (!changedEnd) return [];

    const updates = [];
    // Les deux types de lien contraignent le début du successeur, à des dates différentes : le
    // lendemain de la fin du prédécesseur pour un fin→début, son début même pour un début→début.
    const contraintes = getBlockedTasks(changedTaskId).map(t => ({ tache: t, minimum: addDays(changedEnd, 1) }));
    if (changedStart) {
        for (const t of getStartBlockedTasks(changedTaskId)) contraintes.push({ tache: t, minimum: changedStart });
    }

    contraintes.forEach(({ tache: depTask, minimum: requiredStart }) => {
        const depStart = gristToDate(depTask.dateDebut);
        const depEnd = gristToDate(depTask.dateEcheance);

        if (!depStart || !depEnd) return;

        if (depStart < requiredStart) {
            const duration = getDaysDiff(depStart, depEnd);
            const newStart = requiredStart;
            const newEnd = addDays(newStart, duration);

            // Mettre à jour en mémoire
            depTask.dateDebut = dateToGrist(newStart);
            depTask.dateEcheance = dateToGrist(newEnd);

            updates.push({
                id: depTask.id,
                dateDebut: depTask.dateDebut,
                dateEcheance: depTask.dateEcheance
            });

            // Propager récursivement
            const cascadeUpdates = propagateDependencyDates(depTask.id, visited);
            updates.push(...cascadeUpdates);
        }
    });

    // Une tâche liée deux fois au même prédécesseur, en fin→début et en début→début, est décalée
    // deux fois : ne garder que le dernier report évite de la compter deux fois dans le message.
    const parTache = new Map();
    for (const u of updates) parTache.set(u.id, u);
    return Array.from(parTache.values());
}

// ═══════════════════════════════════════════════════════════════════════
// DATE CALCULATIONS
// ═══════════════════════════════════════════════════════════════════════
function getStartOfWeek(d) { const r = new Date(d); const day = r.getDay(); r.setDate(r.getDate() - day + (day === 0 ? -6 : 1)); r.setHours(0, 0, 0, 0); return r; }
function getStartOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
function getStartOfYear(d) { return new Date(d.getFullYear(), 0, 1); }
function getWeekNumber(d) { const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day); const year = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return Math.ceil((((t - year) / 86400000) + 1) / 7); }
// Trimestre et semestre sont des fenêtres glissantes ancrées sur le mois courant, pas sur
// le trimestre ou le semestre calendaire : sur un écran large la plage entière tient sans
// défilement, et seule la date de début peut alors amener la ligne du jour près du bord.
function getViewStartDate() {
    switch (currentView) {
        case 'week': return getStartOfWeek(viewStartDate);
        case 'year': return getStartOfYear(viewStartDate);
        default: return getStartOfMonth(viewStartDate);
    }
}
function getTotalDays() { 
    const cfg = VIEW_CONFIG[currentView]; 
    if (cfg.unit === 'day') return cfg.days; 
    if (cfg.unit === 'week') return cfg.weeks * 7; 
    if (cfg.unit === 'month') return cfg.months * 30; // Approximation pour vue année
    return cfg.days; 
}

// ═══════════════════════════════════════════════════════════════════════
// VIEW & NAVIGATION
// ═══════════════════════════════════════════════════════════════════════
function setView(view) {
    currentView = view;
    document.querySelectorAll('.view-controls .btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    document.documentElement.style.setProperty('--cell-width', VIEW_CONFIG[view].cellWidth + 'px');
    ganttNowAligned = false;
    render();
}
function navigate(dir) {
    const cfg = VIEW_CONFIG[currentView];
    if (typeof cfg.navStep === 'number') viewStartDate = addDays(viewStartDate, dir * cfg.navStep);
    // Mois, trimestre et semestre glissent d'un mois : la fenêtre étant ancrée sur un mois,
    // sauter sa largeur entière ferait perdre le contexte affiché.
    else if (cfg.navStep === 'month' || cfg.navStep === 'quarter' || cfg.navStep === 'semester') viewStartDate = new Date(viewStartDate.getFullYear(), viewStartDate.getMonth() + dir, 1);
    else if (cfg.navStep === 'year') viewStartDate = new Date(viewStartDate.getFullYear() + dir, 0, 1);
    // Le calage sur aujourd'hui n'est pas réarmé : il ramènerait le défilement sur la sur-colonne du
    // jour et annulerait le déplacement demandé. Le réalignement attendu porte sur le changement de
    // vue temporelle, que setView couvre.
    calerSurFenetre = true;
    render();
}
function goToToday() { viewStartDate = new Date(); ganttNowAligned = false; render(); }

function updatePeriodLabel() {
    const start = getViewStartDate();
    let text = '';
    switch (currentView) {
        case 'week': text = 'S' + getWeekNumber(start) + ' · ' + formatDateShort(start) + ' - ' + formatDateShort(addDays(start, 6)); break;
        case 'month': text = MONTHS[start.getMonth()] + ' ' + start.getFullYear(); break;
        case 'quarter':
        case 'semester': {
            // Fenêtre glissante : le libellé donne la plage couverte, pas un rang calendaire.
            const fin = new Date(start.getFullYear(), start.getMonth() + VIEW_CONFIG[currentView].glissante - 1, 1);
            text = MONTHS_SHORT[start.getMonth()] + ' ' + start.getFullYear() + ' - ' + MONTHS_SHORT[fin.getMonth()] + ' ' + fin.getFullYear();
            break;
        }
        case 'year': text = start.getFullYear().toString(); break;
    }
    document.getElementById('currentPeriod').textContent = text;
}

// ═══════════════════════════════════════════════════════════════════════
// SORTING & FILTERING
// ═══════════════════════════════════════════════════════════════════════
// Le tri n'a plus de sélecteur dans la barre d'outils, épurée en septembre : il reste une capacité
// du moteur, pilotable par cette fonction, que les tests exercent. Sort à trancher avec le métier,
// comme la checklist.
function changeSortMode(mode) {
    sortMode = mode;
    sortTasks(); render();
}
function changeColorMode(mode) {
    colorMode = mode;
    render();
}

// Demande métier : une ligne peut prendre la couleur de son responsable, lue sur son enregistrement
// dans les effectifs. Le mode n'a rien à colorer sur un document sans cette colonne, il n'y est donc
// pas proposé.
// Le défaut reste le projet : sur le document du métier, le responsable n'est renseigné que sur une
// poignée de lignes, et colorer par responsable rendrait le Gantt presque entièrement gris. Basculer
// le défaut quand la colonne sera remplie.
function entretenirOptionResponsable() {
    const disponible = TASK_COLS.has('Responsable');
    const select = document.getElementById('colorSelect');
    const option = select && select.querySelector('option[value="responsable"]');
    if (!disponible) {
        if (option) option.remove();
        if (colorMode === 'responsable') colorMode = 'project';
        if (select) select.value = colorMode;
    }
}
// Édite la couleur d'un projet (lue par tous les widgets TaskFlow via getProjectColor)
async function setProjectColor(projectId, color) {
    const p = projects.find(x => x.id === projectId);
    if (!p) return;
    p.couleur = color;
    if (gristReady) {
        try { await grist.docApi.applyUserActions([['UpdateRecord', 'Projects', projectId, { couleur: color }]]); showSaveIndicator(); }
        catch (e) { showToast('Erreur couleur projet', 'error'); }
    }
    renderPanel(); render();
}
// Édite la couleur d'un membre Team (pattern Kanban A15)
async function setMemberColor(memberId, color) {
    const m = team.find(x => x.id === memberId);
    if (!m) return;
    m.couleur = color;
    if (gristReady) {
        try { await grist.docApi.applyUserActions([['UpdateRecord', 'Team', memberId, { couleur: color }]]); showSaveIndicator(); }
        catch (e) { showToast('Erreur couleur membre', 'error'); }
    }
    renderPanel(); render();
}
function sortTasks() {
    if (sortMode === 'priority') tasks.sort((a, b) => { const pa = getTaskPriority(a), pb = getTaskPriority(b); return pa !== pb ? pa - pb : dateDeTri(a) - dateDeTri(b); });
    else if (sortMode === 'date') tasks.sort((a, b) => dateDeTri(a) - dateDeTri(b));
}
function toggleFilterMenu(id) {
    const m = document.querySelector('#' + id + ' .filter-menu');
    const open = m.classList.contains('open');
    document.querySelectorAll('.filter-menu').forEach(x => x.classList.remove('open'));
    if (open) return;
    m.classList.add('open');
    const champ = m.querySelector('.fm-search');
    if (champ) { champ.value = ''; filtrerOptionsDeMenu(champ); champ.focus(); }
}

// Filtre les options sans redessiner le menu : la recherche en cours doit survivre au choix,
// sinon on ne peut pas en cocher deux d'affilee.
function filtrerOptionsDeMenu(champ) {
    const menu = champ.closest('.filter-menu');
    if (!menu) return;
    const q = sansAccents(champ.value.trim());
    let visibles = 0;
    menu.querySelectorAll('.filter-option[data-filtre]').forEach(opt => {
        const garde = !q || sansAccents(opt.textContent).indexOf(q) !== -1;
        opt.style.display = garde ? '' : 'none';
        if (garde) visibles++;
    });
    // Un separateur de domaine ne reste que s'il coiffe encore une ligne.
    menu.querySelectorAll('.fm-group-label').forEach(label => {
        let suivant = label.nextElementSibling, coiffe = false;
        while (suivant && !suivant.classList.contains('fm-group-label')) {
            if (suivant.classList.contains('filter-option') && suivant.style.display !== 'none') { coiffe = true; break; }
            suivant = suivant.nextElementSibling;
        }
        label.style.display = coiffe ? '' : 'none';
    });
    const vide = menu.querySelector('.fm-vide');
    if (vide) vide.style.display = visibles ? 'none' : '';
}

function toucheDansMenuDeFiltre(evenement, champ) {
    const menu = champ.closest('.filter-menu');
    if (evenement.key === 'Escape') { if (menu) menu.classList.remove('open'); return; }
    if (evenement.key !== 'Enter' || !menu) return;
    evenement.preventDefault();
    const premiere = Array.from(menu.querySelectorAll('.filter-option[data-filtre]'))
        .find(opt => opt.style.display !== 'none');
    if (premiere) premiere.click();
}
// GEN-02: Gestion des filtres avec arrays et synchronisation
// Le menu est redessine a chaque bascule : l'etat des cases venait sinon du seul clic natif sur la
// case, et cliquer le libelle posait le filtre sans cocher.
function toggleFilter(key, val) { 
    const arr = filters[key]; 
    const idx = arr.indexOf(val);
    if (idx === -1) arr.push(val);
    else arr.splice(idx, 1);
    synchroniserCochesFiltres();
    updateFilterUI();
    broadcastFilters();
    persistFilters();
    deplierVersLesResultats();
    render();
}
function broadcastFilters() {
    if (gristReady && typeof grist !== 'undefined' && grist.setOption) {
        try { grist.setOption('filters', filtresPoses()); } 
        catch (e) { console.log('setOption not available'); }
    }
}
const parOrdreAlphabetique = (a, b) => String(a || '').localeCompare(String(b || ''), 'fr', { sensitivity: 'base' });
const SANS_DOMAINE = 'Sans domaine';

const optionDeFiltre = (cle, valeur, appel, coche, couleur, libelle) =>
    `<div class="filter-option" data-filtre="${cle}" data-valeur="${valeur}" onclick="${appel}">`
    + `<input type="checkbox" ${coche ? 'checked' : ''}>`
    + (couleur ? `<span class="dot" style="background:${couleurSure(couleur)}"></span>` : '') + `${libelle}</div>`;

// Les personnes se cherchent par equipe : chaque domaine annonce le sien, et ceux qui n'en ont pas
// ferment la liste plutot que de s'y melanger.
function optionsDePersonnes(cle) {
    const membres = team.filter(m => m.actif !== false);
    if (!membres.length) return '<div class="filter-option muted">Aucun membre</div>';
    const groupes = domainesConnus().concat(membres.some(m => !m.Domaine) ? [SANS_DOMAINE] : []);
    return groupes.map((domaine, rang) => {
        const dedans = membres
            .filter(m => (m.Domaine || SANS_DOMAINE) === domaine)
            .sort((a, b) => parOrdreAlphabetique(a.nom, b.nom));
        if (!dedans.length) return '';
        return `<div class="fm-group-label${rang === 0 ? ' first' : ''}">${escapeHtml(domaine)}</div>`
            + dedans.map(m => optionDeFiltre(cle, m.id, `toggleFilter('${cle}', ${m.id})`,
                filters[cle].includes(m.id), getTeamMemberColor(m.id), escapeHtml(m.nom))).join('');
    }).join('');
}

function updateFilterMenus() {
    const domaines = domainesConnus();
    const tags = tagsConnus();
    const contenus = {
        project: projects.length
            ? projects.slice().sort((a, b) => parOrdreAlphabetique(a.nom, b.nom))
                .map(p => optionDeFiltre('project', p.id, `toggleFilter('project', ${p.id})`,
                    filters.project.includes(p.id), null, escapeHtml(p.nom))).join('')
            : '<div class="filter-option muted">Aucun projet</div>',
        domaine: domaines.map((d, rang) => optionDeFiltre('domaine', escapeAttr(d), `basculerDomaine(${rang})`,
            filters.domaine.includes(d), couleurDeDomaine(d), escapeHtml(d))).join(''),
        responsable: optionsDePersonnes('responsable'),
        contributeur: optionsDePersonnes('contributeur'),
        tag: tags.map((t, rang) => optionDeFiltre('tag', escapeAttr(t), `basculerTag(${rang})`,
            filters.tag.includes(t), null, escapeHtml(t))).join('')
    };
    const recherche = '<div class="fm-search-zone"><input class="fm-search" type="text" placeholder="Rechercher"'
        + ' oninput="filtrerOptionsDeMenu(this)" onkeydown="toucheDansMenuDeFiltre(event, this)"></div>';
    for (const facette of FACETTES) {
        const menu = document.getElementById(facette.menu);
        if (menu) menu.innerHTML = recherche + contenus[facette.cle]
            + '<div class="fm-vide" style="display:none">Aucun résultat</div>'
            + `<div class="fm-foot"><span class="fm-clear" onclick="effacerFiltre('${facette.cle}')">Effacer</span></div>`;
    }
    // Sans colonne de domaine sur les effectifs, il n'y a rien à proposer : le filtre s'efface de la
    // barre plutôt que d'ouvrir un menu vide.
    const dropdownDomaine = document.getElementById('filtreDomaine');
    if (dropdownDomaine) dropdownDomaine.hidden = !domaines.length;
    const dropdownTag = document.getElementById('filtreTag');
    if (dropdownTag) dropdownTag.hidden = !tags.length;
    synchroniserCochesFiltres();
    updateFilterUI();
}

// Reconstruire le menu pendant la propagation du clic detache l'element vise, et le listener qui
// ferme les menus ne le retrouve plus dans un .filter-dropdown : il referme tout. On remet donc
// seulement les cases et le pied en phase avec les filtres.
function synchroniserCochesFiltres() {
    document.querySelectorAll('.filter-menu .filter-option[data-filtre]').forEach(opt => {
        const cle = opt.dataset.filtre;
        const valeur = cle === 'domaine' || cle === 'tag' ? opt.dataset.valeur : Number(opt.dataset.valeur);
        const coche = opt.querySelector('input[type="checkbox"]');
        if (coche) coche.checked = filters[cle].includes(valeur);
    });
    for (const facette of FACETTES) {
        const pied = document.querySelector('#' + facette.menu + ' .fm-foot');
        if (pied) pied.style.display = filters[facette.cle].length ? '' : 'none';
    }
}

// Filtres de second niveau : Contributeur n'est dans la barre qu'après « + Filtres », ou tant qu'il
// retient quelqu'un, pour qu'un filtre actif ne reste jamais caché.
let filtresSecondairesOuverts = false;
function entretenirFiltresSecondaires(eff) {
    const actif = (eff || effectiveFilters()).contributeur.length > 0;
    const visible = filtresSecondairesOuverts || actif;
    const zone = document.getElementById('filtreContributeur');
    if (zone) zone.hidden = !visible;
    const bouton = document.getElementById('btnPlusFiltres');
    if (bouton) bouton.setAttribute('aria-expanded', String(visible));
}
function basculerFiltresSecondaires() {
    const visible = !document.getElementById('filtreContributeur').hidden;
    filtresSecondairesOuverts = !visible;
    entretenirFiltresSecondaires();
}

function updateFilterUI() {
    const eff = effectiveFilters();
    entretenirFiltresSecondaires(eff);
    for (const facette of FACETTES) {
        const n = eff[facette.cle].length;
        const cnt = document.querySelector('#' + facette.dropdown + ' .filter-count');
        if (cnt) { cnt.textContent = n ? String(n) : ''; cnt.style.display = n ? 'inline-flex' : 'none'; }
        const bouton = document.querySelector('#' + facette.dropdown + ' .filter-btn');
        if (bouton) bouton.classList.toggle('has-filter', n > 0);
    }
    renderFilterChips();
}
function renderFilterChips() {
    const bar = document.getElementById('filterChips'); if (!bar) return;
    const X = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    const chip = (key, val, label, color) => { const dot = color ? `<span class="fc-dot" style="background:${couleurSure(color)}"></span>` : ''; return `<span class="fc-chip">${dot}${label}<span class="fc-x" title="Retirer" onclick="toggleFilter('${key}', ${val})">${X}</span></span>`; };
    const eff = effectiveFilters();
    const chips = [];
    eff.project.forEach(id => { const p = projects.find(x=>x.id===id); chips.push(chip('project', id, p?escapeHtml(p.nom):'Projet', null)); });
    eff.domaine.forEach(d => { const rang = domainesConnus().indexOf(d); chips.push(`<span class="fc-chip">${escapeHtml(d)}<span class="fc-x" title="Retirer" onclick="basculerDomaine(${rang})">${X}</span></span>`); });
    eff.responsable.forEach(id => { const m = team.find(x=>x.id===id); chips.push(chip('responsable', id, m?escapeHtml(m.nom):'Membre', m&&getTeamMemberColor(id))); });
    eff.contributeur.forEach(id => { const m = team.find(x=>x.id===id); chips.push(chip('contributeur', id, m?escapeHtml(m.nom):'Membre', m&&getTeamMemberColor(id))); });
    eff.tag.forEach(t => { const rang = tagsConnus().indexOf(t); chips.push(`<span class="fc-chip">${escapeHtml(t)}<span class="fc-x" title="Retirer" onclick="basculerTag(${rang})">${X}</span></span>`); });
    if (!chips.length) { bar.style.display = 'none'; bar.innerHTML = ''; return; }
    bar.style.display = 'flex';
    bar.innerHTML = '<span class="fc-label">Filtres actifs</span>' + chips.join('') + '<span class="fc-clear-all" onclick="clearAllGanttFilters()">Tout effacer</span>';
}
        function taskMatchesFilters(t, f) {
    f = f || effectiveFilters();
    if (f.project.length && !f.project.includes(t.projet)) return false;
    if (f.domaine.length && !domainesDeLigne(t).some(d => f.domaine.includes(d))) return false;
    // Le pilote de la ligne, pas ses participants : être assigné à une tâche ne la fait pas entrer.
    if (f.responsable.length && !f.responsable.includes(t.Responsable)) return false;
    if (f.contributeur.length && !personnesDeLigne(t).some(id => f.contributeur.includes(id))) return false;
    if (f.tag.length) { const tags = tagsDeLigne(t); if (!f.tag.some(x => tags.has(x))) return false; }
    return true;
}

// Les colonnes qui désignent une personne ne sont pas connues d'avance : la structure appartient au
// métier, qui pose les siennes (sponsor, contributeurs clés). On les reconnaît à leur type, comme le
// rattachement au chantier, plutôt que d'en figer la liste.
function colonnesVersTeam(tableId) {
    const t = schemaMeta && (schemaMeta.tables || []).find(x => x.tableId === tableId);
    if (!t) return [];
    return (schemaMeta.cols || [])
        .filter(c => c.parentId === t.id && (c.type === 'Ref:Team' || c.type === 'RefList:Team'))
        .map(c => c.colId);
}
function personnesDe(rec, tableId) {
    const ids = [];
    if (!rec) return ids;
    for (const col of colonnesVersTeam(tableId)) {
        const v = rec[col];
        if (Array.isArray(v)) ids.push(...getRefListArray(v));
        else if (v) ids.push(v);
    }
    return ids;
}
// Une ligne chantier a été remise à plat par chantierEnLigne : ses colonnes de personnes y sont
// arrivées sous les noms du volet.
// Un chantier ne tient pas sa propre liste de contributeurs : elle remonte de ses tâches, comme
// dans son volet. La colonne Chantiers.Contributeurs existe dans la structure du document, mais le
// widget ne l'écrit pas, et la lire ici montrait des pastilles en face d'un volet vide.
function personnesDeChantier(c) {
    if (!c) return [];
    const ids = c.Responsable ? [c.Responsable] : [];
    for (const t of getAllDescendants(c.id)) {
        if (estChantier(t)) continue;
        for (const id of getAssigneesArray(t)) if (!ids.includes(id)) ids.push(id);
    }
    return ids;
}

// Une ligne appartient à tous les domaines qui la touchent : les siens, ceux de son chantier, ceux
// de son projet. Un directeur de domaine veut voir ce qui occupe son équipe, pas seulement ce
// qu'elle pilote.
function personnesDeLigne(t) {
    const ids = estChantier(t) ? personnesDeChantier(t) : personnesDe(t, 'Tasks');
    if (!estChantier(t) && t.chantier) {
        const c = tasks.find(x => estChantier(x) && x.idChantier === t.chantier);
        if (c) ids.push(...personnesDeChantier(c));
    }
    return ids;
}
function domainesDeLigne(t) {
    const domaines = [];
    for (const id of personnesDeLigne(t)) {
        const m = team.find(x => x.id === id);
        if (m && m.Domaine && !domaines.includes(m.Domaine)) domaines.push(m.Domaine);
    }
    return domaines;
}
function getFilteredTasks() { const f = effectiveFilters(); return tasks.filter(t => taskMatchesFilters(t, f)); }

// ═══════════════════════════════════════════════════════════════════════
// RENDER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════
function render() {
    // Un rendu demande pendant un clic ou un glisser en cours est reporte au
    // relachement (voir les ecouteurs mousedown/mouseup plus bas).
    if (gesteSourisEnCours) { renduEnAttente = true; return; }
    updatePeriodLabel();
    ancrerDefilement();
    computeEffectiveRange();
    renderTimelineHeader();
    renderTaskList();
    renderTimeline();
    syncScroll();
    updateGanttOverlay();
    largeurRendue = document.getElementById('timelineScroll').clientWidth;
}

// La sélection ne change que des classes : la reconstruire entière coûtait un rendu complet par clic.
function marquerSelection() {
    const choisie = (el) => Number(el.dataset.id) === selectedTaskId;
    document.querySelectorAll('#taskList .task-row').forEach(l => l.classList.toggle('selected', choisie(l)));
    document.querySelectorAll('#timelineGrid .gantt-bar, #timelineGrid .gantt-milestone').forEach(b => b.classList.toggle('selected', choisie(b)));
    document.querySelectorAll('.dependencies-layer [data-de]').forEach(d => d.classList.toggle('highlight',
        selectedTaskId !== null && (Number(d.dataset.de) === selectedTaskId || Number(d.dataset.vers) === selectedTaskId)));
}

function renderGanttSkeleton() {
    const ov = document.getElementById("ganttOverlay"); if (!ov) return;
    const sk = (w,h) => '<span class="tf-sk" style="display:block;width:'+w+';height:'+h+'px"></span>';
    const bars = [["30%",8],["42%",30],["26%",20],["18%",46],["34%",6],["24%",16]];
    let rows = "";
    for (let i=0;i<6;i++){ const w=bars[i][0], left=bars[i][1];
        rows += '<div class="tf-grow"><div class="lbl">'+sk("70%",10)+sk("45%",8)+'</div><div class="track"><span class="tf-sk" style="display:block;height:18px;border-radius:9px;margin-left:'+left+'%;width:'+w+'"></span></div></div>'; }
    ov.innerHTML = '<div class="tf-gskel">'+rows+'</div>';
    ov.style.display = "flex";
}
function clearAllGanttFilters() { filters = filtresVides(); appliquerFiltres(); }
function effacerFiltre(cle) { filters[cle] = []; appliquerFiltres(); }
function appliquerFiltres() { synchroniserCochesFiltres(); updateFilterUI(); broadcastFilters(); persistFilters(); deplierVersLesResultats(); render(); }
function updateGanttOverlay() {
    const ov = document.getElementById("ganttOverlay"); if (!ov) return;
    if (currentVisible && currentVisible.length > 0) { ov.style.display = "none"; ov.innerHTML = ""; return; }
    const eff = effectiveFilters();
    const hasFilters = FACETTES.some(facette => eff[facette.cle].length);
    const gicon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>';
    const search = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
    let html;
    if (hasFilters) {
        html = '<div class="tf-empty"><span class="tf-empty-glyph">'+search+'</span><div class="tf-empty-title">Aucune tâche ne correspond</div><div class="tf-empty-sub">Aucune tâche planifiée ne passe les filtres actifs.</div><button class="tf-empty-btn" onclick="clearAllGanttFilters()">Effacer les filtres</button></div>';
    } else {
        html = '<div class="tf-empty"><span class="tf-empty-glyph">'+gicon+'</span><div class="tf-empty-title">Aucune tâche à planifier</div><div class="tf-empty-sub">Créez une première tâche avec des dates pour la voir apparaître sur la timeline.</div><button class="tf-empty-btn primary" onclick="openCreatePanel()"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Nouvelle tâche</button></div>';
    }
    ov.innerHTML = html; ov.style.display = "flex";
}

// Date qui touche le bord gauche de la timeline, relevée avant que la plage ne soit recalculée.
// Le défilement se mesure en pixels : un filtre qui fait entrer une tâche ancienne recule la borne
// gauche de plusieurs années, et les mêmes pixels désignent alors 2020. On note donc la date, pour
// la remettre au même endroit une fois la nouvelle plage connue. La fraction de jour est gardée à
// part : addDays la tronque, et chaque rendu reculait le défilement jusqu'au début du jour.
let ancrageDefilement = null;

// L'ancrage vaut aussi quand le défilement est à zéro : c'est même le cas qui a été remonté quatre
// fois. Un filtre étroit tient dans la largeur, l'utilisateur est collé à gauche sur le mois
// courant, et le filtre suivant ramène une tâche de 2020 juste devant lui.
function ancrerDefilement() {
    const sc = document.getElementById('timelineScroll');
    if (!sc || !tachesLues || !(effectivePxPerDay > 0)) {
        ancrageDefilement = null;
        return;
    }
    const jours = sc.scrollLeft / effectivePxPerDay;
    ancrageDefilement = { jour: addDays(effectiveStart, Math.floor(jours)), fraction: jours - Math.floor(jours) };
}

function rendreLAncrage(start, pxPerDay) {
    const sc = document.getElementById('timelineScroll');
    if (!sc || !ancrageDefilement || !(pxPerDay > 0)) return;
    const vise = (getDaysDiff(start, ancrageDefilement.jour) + ancrageDefilement.fraction) * pxPerDay;
    sc.scrollLeft = Math.min(Math.max(Math.round(vise), 0), Math.max(sc.scrollWidth - sc.clientWidth, 0));
}

// Calcule la plage effective = période vue étendue uniquement pour les tâches qui la chevauchent.
// Le calcul pur est dans TF.computeTimelineScale (partagé avec le Gantt de fiche) ; ici on applique état + DOM.
function computeEffectiveRange() {
    const cfg = VIEW_CONFIG[currentView];
    const timelineEl = document.getElementById('timelineScroll');
    const availableWidth = (timelineEl && timelineEl.clientWidth > 10) ? timelineEl.clientWidth : 600;
    const scale = TF.computeTimelineScale({
        tasks: getFilteredTasks().map(t => ({ start: gristToDate(t.dateDebut), end: gristToDate(t.dateEcheance) })),
        unit: cfg.unit, cellWidth: cfg.cellWidth,
        viewStart: getViewStartDate(), viewDays: getTotalDays(),
        availableWidth: availableWidth,
        extendLeft: !cfg.glissante
    });
    effectiveStart = scale.effectiveStart;
    effectiveDays = scale.effectiveDays;
    effectiveCellWidth = scale.cellWidth;
    effectivePxPerDay = scale.pxPerDay;
    document.documentElement.style.setProperty('--cell-width', effectiveCellWidth + 'px');
}

// Le mois s'écrit en toutes lettres quand sa case peut l'accueillir, et s'abrège sinon. Sept
// pixels par caractère à la taille de l'en-tête, plus une marge pour les bordures.
function libelleDeMois(mois, largeur) {
    const complet = MONTHS[mois];
    return largeur >= complet.length * 7 + 12 ? complet : MONTHS_SHORT[mois];
}

// Abscisse du début de la sur-colonne d'en-tête qui contient aujourd'hui. Elle ne suit le
// calendrier qu'en vues Semaine, Mois et Année ; en Trimestre et Semestre l'en-tête regroupe des
// blocs de sept jours comptés depuis le début de la plage et rattache chaque bloc au mois de son
// premier jour. Viser le 1er du mois y calait au milieu d'une sur-colonne dès que ce jour-là
// tombait en cours de semaine.
function debutSurColonneDuJour(start, todayOffset, pxPerDay) {
    const today = addDays(start, todayOffset);
    const unit = VIEW_CONFIG[currentView].unit;
    if (unit === 'month') return getDaysDiff(start, new Date(today.getFullYear(), 0, 1)) * pxPerDay;
    if (unit !== 'week') return getDaysDiff(start, new Date(today.getFullYear(), today.getMonth(), 1)) * pxPerDay;
    // L'en-tête empile une cellule de largeur fixe par bloc : compter en jours dérive de sa
    // position, la plage ne comptant pas un nombre entier de semaines.
    const moisDuBloc = (i) => { const d = addDays(start, i * 7); return d.getFullYear() * 100 + d.getMonth(); };
    let bloc = Math.floor(todayOffset / 7);
    const mois = moisDuBloc(bloc);
    while (bloc > 0 && moisDuBloc(bloc - 1) === mois) bloc--;
    return bloc * effectiveCellWidth;
}

function renderTimelineHeader() {
    const start = effectiveStart;
    const totalDays = effectiveDays;
    const cfg = VIEW_CONFIG[currentView];
    let monthsHtml = '', daysHtml = '';

    if (cfg.unit === 'month') {
        // Vue Année : itérer sur les mois réels de la plage effective
        const effEnd = addDays(start, totalDays);
        let cur = new Date(start.getFullYear(), start.getMonth(), 1);
        let idx = 0;
        while (cur < effEnd) {
            const m = cur.getMonth();
            const y = cur.getFullYear();
            const isCurrentMonth = (new Date().getMonth() === m && new Date().getFullYear() === y);
            monthsHtml += '<div class="month-cell" style="width:' + effectiveCellWidth + 'px">' + (m === 0 || idx === 0 ? y : '') + '</div>';
            daysHtml += '<div class="day-cell ' + (isCurrentMonth ? 'today' : '') + '" style="width:' + effectiveCellWidth + 'px">' + MONTHS_SHORT[m] + '</div>';
            cur = new Date(y, m + 1, 1);
            idx++;
        }

    } else if (cfg.unit === 'week') {
        // Vues Trimestre/Semestre : regrouper les cellules-semaine par mois
        // → largeur header mois = nb_cellules × effectiveCellWidth (alignement parfait)
        const weekGroups = [];
        let curGroup = null;
        for (let i = 0; i < totalDays; i += 7) {
            const d = addDays(start, i);
            const monthKey = d.getFullYear() * 100 + d.getMonth();
            if (!curGroup || curGroup.key !== monthKey) {
                curGroup = { key: monthKey, month: d.getMonth(), year: d.getFullYear(), cells: 0 };
                weekGroups.push(curGroup);
            }
            curGroup.cells++;
        }
        weekGroups.forEach((g, gi) => {
            const w = g.cells * effectiveCellWidth;
            const nom = libelleDeMois(g.month, w - (g.month === 0 || gi === 0 ? 44 : 0));
            const label = (g.month === 0 || gi === 0) ? g.year + ' · ' + nom : nom;
            monthsHtml += '<div class="month-cell" style="width:' + w + 'px">' + label + '</div>';
        });
        // Une cellule-jour par bloc de 7 jours, centrée sur le lundi ISO
        for (let i = 0; i < totalDays; i += 7) {
            let labelDate = null;
            for (let j = 0; j < 7; j++) {
                const d = addDays(start, i + j);
                if (d.getDay() === 1) { labelDate = d; break; }
            }
            if (!labelDate) labelDate = addDays(start, i);
            const isCurrentWeek = new Date() >= addDays(start, i) && new Date() < addDays(start, i + 7);
            daysHtml += '<div class="day-cell ' + (isCurrentWeek ? 'today' : '') + '" style="width:' + effectiveCellWidth + 'px">S' + getWeekNumber(labelDate) + '</div>';
        }

    } else {
        // Vues Semaine/Mois : une cellule par jour — largeur explicite alignée sur les cellules-mois
        let currentMonth = -1, monthStartIdx = 0;
        for (let i = 0; i < totalDays; i++) {
            const d = addDays(start, i);
            const m = d.getMonth();
            if (m !== currentMonth) {
                if (currentMonth !== -1) {
                    monthsHtml += '<div class="month-cell" style="width:' + ((i - monthStartIdx) * effectiveCellWidth) + 'px">' + MONTHS_SHORT[currentMonth] + '</div>';
                }
                currentMonth = m;
                monthStartIdx = i;
            }
            const isWe = isWeekend(d);
            const isT = isSameDay(d, new Date());
            const isMonthStart = d.getDate() === 1;
            daysHtml += '<div class="day-cell ' + (isWe ? 'weekend ' : '') + (isT ? 'today ' : '') + (isMonthStart ? 'month-start' : '') + '" style="width:' + effectiveCellWidth + 'px">' + d.getDate() + '</div>';
        }
        monthsHtml += '<div class="month-cell" style="width:' + ((totalDays - monthStartIdx) * effectiveCellWidth) + 'px">' + MONTHS_SHORT[currentMonth] + '</div>';
    }

    document.getElementById('monthsHeader').innerHTML = monthsHtml;
    document.getElementById('daysHeader').innerHTML = daysHtml;
}

// WBS-02: liste aplatie visible, partagée entre renderTaskList et renderTimeline
let currentVisible = [];
function ligneDeListe({ task: t, depth, dimmed, groupe }) {
    let html = '';
    if (groupe) {
        const liserets = groupe.domaines.length * HAUTEUR_BANDEAU_DOMAINE;
        html += '<div class="groupe-projet' + (groupe.replie ? ' replie' : '') + '" data-projet="' + groupe.id + '"' +
            ' style="background-image:' + aplatDeTeinte(groupe.couleur, 0.2) +
            (liserets ? ';height:' + (HAUTEUR_LIGNE + liserets) + 'px;padding-top:' + liserets + 'px' : '') + '">' +
            groupe.domaines.map(bandeauDomaine).join('') +
            '<span class="groupe-chevron" onclick="event.stopPropagation();toggleGroupeProjet(' + groupe.id + ')" title="' + (groupe.replie ? 'Déplier' : 'Replier') + '">▼</span>' +
            (groupe.categorie ? '<span class="groupe-badge">' + escapeHtml(groupe.categorie) + '</span>' : '') +
            '<span class="groupe-nom">' + escapeHtml(groupe.nom) + '</span>' +
        '</div>';
        return html;
    }
    const p = getTaskPriority(t);
    const isParent = hasChildren(t);
    // Dates affichées : agrégées si parent sans dates propres, sinon dates du parent
    let start = gristToDate(t.dateDebut), end = gristToDate(t.dateEcheance);
    if (isParent && !start && !end) { const agg = aggregateDates(t); start = gristToDate(agg.start); end = gristToDate(agg.end); }
    const jalon = isJalon(t);
    const progress = isParent ? aggregateProgress(t) : (t.progression || 0);
    const selected = t.id === selectedTaskId;
    const assignees = estChantier(t) ? personnesDeChantier(t).filter(id => id !== t.Responsable) : getAssigneesArray(t);
    const avatarsHtml = pastillesDeLigne(t, assignees);
    const subs = getSubtasks(t);
    const subsDone = subs.filter(s => s.done).length;
    const subBadge = subs.length ? '<span class="task-subtask-badge' + (subsDone === subs.length ? ' complete' : '') + '" title="Sous-tâches">◎ ' + subsDone + '/' + subs.length + '</span>' : '';
    const nChildren = getChildren(t.id).length;
    const childBadge = nChildren ? '<span class="task-subtask-badge" title="Sous-tâches structurelles">↳ ' + nChildren + '</span>' : '';

    const chevron = isParent
        ? '<span class="tree-chevron' + (expandedTasks.has(t.id) ? ' expanded' : '') + '" onclick="event.stopPropagation();toggleExpand(' + t.id + ')" title="' + (expandedTasks.has(t.id) ? 'Replier' : 'Déplier') + '">▶</span>'
        : '<span class="tree-chevron-placeholder"></span>';
    const indent = depth * 18;
    const domaine = domaineAffiche(t);
    const classes =['task-row', selected ? 'selected' : '', dimmed ? 'dimmed' : '', isParent ? 'parent' : '', domaine ? 'avec-domaine' : ''].filter(Boolean).join(' ');

    html += '<div class="' + classes + '" data-id="' + t.id + '" data-projet="' + (t.projet || 0) + '" data-depth="' + depth + '" onclick="openTaskPanel(' + t.id + ')" style="padding-left:' + (12 + indent) + 'px' +
        (domaine ? ';background-image:' + aplatDeTeinte(couleurDeDomaine(domaine), 0.12) : '') + '">' +
        (domaine ? bandeauDomaine(domaine) : '') +
        (sortMode === 'manual' ? '<span class="drag-handle">☰</span>' : '') +
        chevron +
        '<div class="task-info">' +
            '<div class="task-name">' + (jalon ? '◆ ' : '') + (escapeHtml(t.titre) || 'Sans titre') + '</div>' +
            '<div class="task-meta">' +
                '<span class="task-dates">' + formatDateShort(start) + ' → ' + formatDateShort(end) + '</span>' +
                (!jalon && estChantier(t) ? '<span class="task-progress-badge">' + progress + '%</span>' : '') +
                (estChantier(t) ? subBadge + childBadge : '') +
                avatarsHtml +
            '</div>' +
        '</div>' +
    '</div>';
    return html;
}

function rendreListe() {
    geometrieRendue = geometrieDesLignes();
    fenetreRendue = fenetreVisee(geometrieRendue);
    document.getElementById('taskList').innerHTML = avecCales(rangsConstruits(fenetreRendue), geometrieRendue,
        i => ligneDeListe(currentVisible[i]), h => '<div class="cale" style="height:' + h + 'px"></div>');
}

function renderTaskList() {
    currentVisible = buildVisibleTasks();
    panelState.taskList = currentVisible.filter(v => v.task).map(v => v.task);
    const collapseBtn = document.getElementById('collapseAllBtn');
    if (collapseBtn) collapseBtn.style.display = tasks.some(t => hasChildren(t) && expandedTasks.has(t.id)) ? 'inline-flex' : 'none';

    rendreListe();

    // Sortable en mode manuel : autorisé uniquement au sein d'une fratrie (limite via check dans onEnd)
    if (sortMode === 'manual') {
        if (sortableInstance) sortableInstance.destroy();
        sortableInstance = new Sortable(document.getElementById('taskList'), {
            animation: 150, handle: '.drag-handle', ghostClass: 'sortable-ghost', chosenClass: 'sortable-chosen',
            onEnd: (evt) => {
                const id = parseInt(evt.item.dataset.id);
                const movedTask = tasks.find(t => t.id === id);
                if (!movedTask) return;
                // Vérifier que le voisin visuel est dans la même fratrie, sinon annuler
                const newSiblingId = parseInt(evt.item.nextElementSibling?.dataset.id || evt.item.previousElementSibling?.dataset.id);
                const sibling = tasks.find(t => t.id === newSiblingId);
                if (sibling && (sibling.parentTask || null) !== (movedTask.parentTask || null)) {
                    showToast('Le drag manuel est limité à la même fratrie', 'info');
                    render();
                    return;
                }
                const newIndex = evt.newIndex, oldIndex = evt.oldIndex;
                if (newIndex !== oldIndex) {
                    const [moved] = tasks.splice(tasks.findIndex(t => t.id === id), 1);
                    tasks.splice(newIndex, 0, moved);
                    render();
                }
            }
        });
    }
}

// Quadrillage, week-ends, colonne du jour et debuts de mois sont peints en fond de la grille et
// non en elements : une cellule par croisement ligne x colonne faisait plus de 800 000 noeuds sur
// le document du metier, reconstruits a chaque rendu.
function peindreFondGrille(grid, unite, start, totalDays, numCells, cw) {
    // Les couches se peignent de la premiere a la derniere : le quadrillage passe donc au-dessus
    // des week-ends et de la colonne du jour, comme la bordure des cellules le faisait.
    const couches = ['linear-gradient(to right, transparent 0 ' + (cw - 1) + 'px, #f1f5f9 ' + (cw - 1) + 'px ' + cw + 'px)'];
    const tailles = [cw + 'px 100%'];
    const positions = ['0 0'];
    const repetitions = ['repeat'];
    if (unite === 'day') {
        // Les week-ends reviennent tous les sept jours : une seule bande decalee sur le premier
        // samedi de la plage suffit a les peindre tous.
        couches.push('linear-gradient(to right, #fef2f2 0 ' + (2 * cw) + 'px, transparent ' + (2 * cw) + 'px ' + (7 * cw) + 'px)');
        tailles.push((7 * cw) + 'px 100%');
        positions.push((((6 - start.getDay() + 7) % 7) * cw) + 'px 0');
        repetitions.push('repeat');
    }

    const aujourdhui = new Date();
    aujourdhui.setHours(0, 0, 0, 0);
    let colonne;
    if (unite === 'month') colonne = (aujourdhui.getFullYear() - start.getFullYear()) * 12 + (aujourdhui.getMonth() - start.getMonth());
    else if (unite === 'week') colonne = Math.floor(getDaysDiff(start, aujourdhui) / 7);
    else colonne = getDaysDiff(start, aujourdhui);
    if (colonne >= 0 && colonne < numCells) {
        couches.push('linear-gradient(rgba(79, 70, 229, 0.08), rgba(79, 70, 229, 0.08))');
        tailles.push(cw + 'px 100%');
        positions.push((colonne * cw) + 'px 0');
        repetitions.push('no-repeat');
    }

    grid.style.backgroundImage = couches.join(', ');
    grid.style.backgroundSize = tailles.join(', ');
    grid.style.backgroundPosition = positions.join(', ');
    grid.style.backgroundRepeat = repetitions.join(', ');

    // Les mois n'ont pas tous la meme longueur : leurs separateurs restent des elements, un par
    // mois de la plage, la ou les cellules en posaient un par jour et par ligne.
    if (unite === 'day') {
        for (let i = 0; i < totalDays; i++) {
            if (addDays(start, i).getDate() !== 1) continue;
            const sep = document.createElement('div');
            sep.className = 'month-sep';
            sep.style.left = (i * cw) + 'px';
            grid.appendChild(sep);
        }
    }
}

function pisteDeLigne(iLigne, ft, totalWidth) {
    let gridHtml = '';
    const groupe = currentVisible[iLigne] && currentVisible[iLigne].groupe;
    if (groupe) {
        const bandes = groupe.domaines.map(d => { const c = escapeAttr(couleurDeDomaine(d)); return 'linear-gradient(' + c + ', ' + c + ')'; });
        gridHtml += '<div class="grid-row piste-groupe" style="width:' + totalWidth + 'px;background-image:' +
            bandes.concat(aplatDeTeinte(groupe.couleur, 0.2)).join(', ') +
            (bandes.length
                ? ';height:' + (HAUTEUR_LIGNE + bandes.length * HAUTEUR_BANDEAU_DOMAINE) + 'px;background-repeat:no-repeat' +
                  ';background-size:' + bandes.map(() => '100% ' + HAUTEUR_BANDEAU_DOMAINE + 'px').concat('100% 100%').join(', ') +
                  ';background-position:' + bandes.map((_, i) => '0 ' + i * HAUTEUR_BANDEAU_DOMAINE + 'px').concat('0 0').join(', ')
                : '') + '"></div>';
        return gridHtml;
    }
    // Bande et teinte en fond : la grille ne porte aucun élément dans ses rangs.
    const domaine = domaineAffiche(ft[iLigne]);
    const couleur = domaine ? escapeAttr(couleurDeDomaine(domaine)) : '';
    gridHtml += domaine
        ? '<div class="grid-row avec-domaine" data-id="' + ft[iLigne].id + '" style="background-image:linear-gradient(' +
            couleur + ', ' + couleur + '), ' + aplatDeTeinte(couleurDeDomaine(domaine), 0.12) + '"></div>'
        : '<div class="grid-row"></div>';
    return gridHtml;
}

function renderTimeline() {
    // WBS-02: utiliser currentVisible (ordre DFS) au lieu d'une liste plate filtrée
    const ft = currentVisible.map(v => v.task);
    const lignes = geometrieRendue;
    const rangs = rangsConstruits(fenetreRendue);
    const construits = new Set(rangs);
    const dimmedSet = new Set(currentVisible.filter(v => v.dimmed).map(v => v.task.id));
    const start = effectiveStart;
    const totalDays = effectiveDays;
    const cfg = VIEW_CONFIG[currentView];

    // Largeur totale depuis effectiveCellWidth (calculé dans computeEffectiveRange)
    let numCells, totalWidth;
    if (cfg.unit === 'month') {
        const effEnd = addDays(start, totalDays);
        numCells = Math.max(1, (effEnd.getFullYear() - start.getFullYear()) * 12 + (effEnd.getMonth() - start.getMonth()));
        totalWidth = numCells * effectiveCellWidth;
    } else if (cfg.unit === 'week') {
        numCells = Math.ceil(totalDays / 7);
        totalWidth = numCells * effectiveCellWidth;
    } else {
        numCells = totalDays;
        totalWidth = numCells * effectiveCellWidth;
    }
    // pxPerDay = effectivePxPerDay (déjà calculé depuis effectiveCellWidth)
    const pxPerDay = effectivePxPerDay;

    const gridHtml = avecCales(rangs, lignes, i => pisteDeLigne(i, ft, totalWidth),
        h => '<div class="grid-row cale" style="height:' + h + 'px"></div>');

    const grid = document.getElementById('timelineGrid');
    grid.innerHTML = gridHtml;
    grid.style.width = totalWidth + 'px';
    grid.style.height = lignes.total + 'px';
    peindreFondGrille(grid, cfg.unit, start, totalDays, numCells, effectiveCellWidth);

    rendreLAncrage(start, pxPerDay);

    if (calerSurFenetre) {
        const sc = document.getElementById('timelineScroll');
        if (sc) {
            const vise = getDaysDiff(start, getViewStartDate()) * pxPerDay;
            sc.scrollLeft = Math.min(Math.max(Math.round(vise), 0), sc.scrollWidth - sc.clientWidth);
        }
        calerSurFenetre = false;
    }

    // Ligne aujourd'hui. Ramenée à minuit : getDaysDiff arrondit, donc l'heure courante
    // décalait le trait d'un jour à partir de la mi-journée.
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayOffset = getDaysDiff(start, today);
    if (todayOffset >= 0 && todayOffset <= totalDays) {
        const todayLine = document.createElement('div');
        todayLine.className = 'today-line';
        todayLine.style.left = Math.round(todayOffset * pxPerDay) + 'px';
        grid.appendChild(todayLine);

        // Caler le début de la colonne d'en-tête du dessus contenant aujourd'hui (le mois, ou
        // l'année en vue Année) près du bord gauche, avec un léger écart. Réarmé à chaque navigation.
        if (!ganttNowAligned) {
            const sc = document.getElementById('timelineScroll');
            if (sc && sc.scrollWidth > sc.clientWidth) {
                sc.scrollLeft = TF.computeTodayScroll({
                    colPx: debutSurColonneDuJour(start, todayOffset, pxPerDay),
                    todayPx: todayOffset * pxPerDay,
                    visibleWidth: sc.clientWidth
                });
                // La plage recule jusqu'à la tâche la plus ancienne : acquérir le calage avant que
                // les tâches soient lues le fige sur une plage qui s'étend ensuite vers la gauche,
                // et le défilement retenu désigne alors la première année du document.
                ganttNowAligned = tachesLues;
            }
        }
    }

    // Barres et jalons — ordre Y = currentVisible (DFS avec expand/collapse)
    const barresTracees = new Set();
    ft.forEach((t, idx) => {
        if (!t) return;   // ligne de bandeau : elle occupe sa hauteur, sans barre
        const isParent = hasChildren(t);
        // Dates effectives : agrégées si parent sans dates propres, sinon dates du parent
        let tStart = gristToDate(t.dateDebut), tEnd = gristToDate(t.dateEcheance);
        if (isParent && (!tStart || !tEnd)) { const agg = aggregateDates(t); if (!tStart) tStart = gristToDate(agg.start); if (!tEnd) tEnd = gristToDate(agg.end); }
        if (!tStart || !tEnd) return;
        // Entièrement hors de la fenêtre : la barre serait réduite à son plancher de
        // largeur et collée au bord, ce qui la ferait lire comme une tâche du jour.
        if (tEnd < start || tStart > addDays(start, totalDays)) return;
        barresTracees.add(t.id);
        if (!construits.has(idx)) return;

        const p = getTaskPriority(t);
        const jalon = isJalon(t);
        const top = lignes.hautContenu(idx) + 10;
        const geo = TF.computeBarGeometry({ start: start, tStart: tStart, tEnd: tEnd, pxPerDay: pxPerDay });
        const left = geo.left, width = geo.width;
        const selected = t.id === selectedTaskId;
        const dimmed = dimmedSet.has(t.id);

        if (left + width < -50 || left > totalWidth + 50) return;

        if (jalon) {
            const m = document.createElement('div');
            m.className = 'gantt-milestone p' + p + (selected ? ' selected' : '') + (dimmed ? ' dimmed' : '');
            m.dataset.id = t.id;
            m.style.left = geo.diamondLeft + 'px';
            m.style.top = top + 'px';
            const jColor = getTaskColor(t);
            m.innerHTML = '<div class="milestone-diamond" style="background:' + jColor + '"></div><span class="milestone-label">' + escapeHtml(t.titre) + '</span>';
            m.onclick = () => openTaskPanel(t.id);
            m.onmousedown = (e) => startDrag(e, m, 'move');
            grid.appendChild(m);
        } else {
            const bar = document.createElement('div');
            const barLeft = geo.barLeft, barWidth = geo.barWidth, isNarrow = geo.isNarrow;
            const progVal = isParent ? aggregateProgress(t) : (t.progression || 0);
            bar.className = 'gantt-bar p' + p + (selected ? ' selected' : '') + (isNarrow ? ' narrow-bar' : '') + (isParent ? ' parent' : '') + (dimmed ? ' dimmed' : '');
            bar.dataset.id = t.id;
            bar.style.left = barLeft + 'px';
            bar.style.top = top + 'px';
            bar.style.width = barWidth + 'px';
            bar.style.background = getTaskBarGradient(t);
            bar.style.borderColor = getTaskColor(t);
            bar.innerHTML = '<div class="gantt-bar-progress" style="width:' + progVal + '%"></div>' +
                (isParent ? '' : '<div class="resize-handle left" onmousedown="startDrag(event, this.parentElement, \'resize-left\')"></div>') +
                '<span class="gantt-bar-label" style="position:relative;z-index:1;">' + escapeHtml(t.titre) + '</span>' +
                (isParent ? '' : '<div class="resize-handle right" onmousedown="startDrag(event, this.parentElement, \'resize-right\')"></div>') +
                '<span class="gantt-bar-external-label">' + escapeHtml(t.titre) + '</span>';
            // Les deux poignees de 8px couvrent toute une barre courte : ignorer le clic
            // des qu'il porte sur une poignee rendrait ces barres impossibles a ouvrir.
            bar.onclick = (e) => { if (!e.target.classList.contains('resize-handle') || !dragState.deplace) openTaskPanel(t.id); };
            bar.onmousedown = (e) => { if (!e.target.classList.contains('resize-handle')) startDrag(e, bar, 'move'); };
            grid.appendChild(bar);
        }
    });

    sortirLesTitresQuiDebordent(grid);
    renderDependencies(ft, start, pxPerDay, barresTracees, lignes);
}

// Un titre plus long que sa barre est reporté à côté d'elle plutôt que tronqué. La largeur de la
// barre ne suffit pas à en décider : c'est le texte qu'il faut mesurer, une fois posé. Une seule
// passe de lecture après l'écriture du DOM, pour ne provoquer qu'un recalcul de mise en page.
function sortirLesTitresQuiDebordent(grid) {
    const largeurGrille = grid.scrollWidth;
    const aSortir = [];
    for (const bar of grid.querySelectorAll('.gantt-bar:not(.parent):not(.narrow-bar)')) {
        const dedans = bar.querySelector('.gantt-bar-label');
        if (!dedans) continue;
        // 16px : les marges intérieures de la barre, que le texte ne peut pas occuper.
        if (dedans.scrollWidth <= bar.clientWidth - 16) continue;
        aSortir.push({ bar: bar, largeur: dedans.scrollWidth, fin: bar.offsetLeft + bar.offsetWidth });
    }
    for (const item of aSortir) {
        item.bar.classList.add('narrow-bar');
        // Le titre déborderait de la plage dessinée : il passe à gauche de la barre.
        if (item.fin + 6 + item.largeur > largeurGrille) item.bar.classList.add('titre-a-gauche');
    }
}

function renderDependencies(ft, start, pxPerDay, barresTracees, lignes) {
    const existing = document.querySelector('.dependencies-layer');
    if (existing) existing.remove();
    if (!afficherLiens) return;

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('dependencies-layer');
    svg.style.width = '100%';
    svg.style.height = '100%';

    const taskIndexMap = {};
    ft.forEach((t, i) => { if (t) taskIndexMap[t.id] = i; });

    ft.forEach(t => {
        if (!t) return;   // ligne de bandeau : pas de dependance a tracer
        const liens = getDependsOnArray(t).map(id => ({ id: id, lien: 'fin' }))
            .concat(getStartDependsOnArray(t).map(id => ({ id: id, lien: 'debut' })));
        liens.forEach(({ id: depId, lien }) => {
            const depTask = tasks.find(x => x.id === depId);
            if (!depTask || taskIndexMap[depId] === undefined) return;
            // Une flèche vers une barre non tracée partirait dans le vide.
            if (barresTracees && (!barresTracees.has(t.id) || !barresTracees.has(depId))) return;

            const depEnd = gristToDate(depTask.dateEcheance);
            const depStart = gristToDate(depTask.dateDebut);
            const tStart = gristToDate(t.dateDebut);
            if (!tStart) return;
            if (lien === 'debut' ? !depStart : !depEnd) return;

            const depIdx = taskIndexMap[depId];
            const tIdx = taskIndexMap[t.id];

            const dep = TF.computeDependencyPath({ start: start, depEnd: depEnd, depStart: depStart, tStart: tStart, depIdx: depIdx, tIdx: tIdx, pxPerDay: pxPerDay, lien: lien,
                y1: lignes.hautContenu(depIdx) + HAUTEUR_LIGNE / 2, y2: lignes.hautContenu(tIdx) + HAUTEUR_LIGNE / 2 });
            const highlight = selectedTaskId === t.id || selectedTaskId === depId;

            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', dep.pathD);
            path.classList.add('dependency-line');
            path.dataset.de = depId;
            path.dataset.vers = t.id;
            if (lien === 'debut') path.classList.add('depart-debut');
            if (highlight) path.classList.add('highlight');
            svg.appendChild(path);

            const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
            arrow.setAttribute('points', dep.arrowPoints);
            arrow.classList.add('dependency-arrow');
            arrow.dataset.de = depId;
            arrow.dataset.vers = t.id;
            if (highlight) arrow.classList.add('highlight');
            svg.appendChild(arrow);
        });
    });

    document.getElementById('timelineGrid').appendChild(svg);
}

// Une bulle par conteneur, posée une fois : quatre écouteurs par ligne et par barre, reposés à
// chaque rendu, pesaient sur le Gantt déplié. La colonne de gauche tronque les libellés, c'est
// souvent là qu'on cherche le détail ; les bandeaux de projet n'en portent pas.
function brancherBulles(conteneur, selecteur) {
    const tooltip = document.getElementById('tooltip');
    const cibleDe = (e) => (e.target.closest ? e.target.closest(selecteur) : null);
    conteneur.addEventListener('mouseover', (e) => {
        const cible = cibleDe(e);
        if (!cible || cible.contains(e.relatedTarget)) return;
        const task = tasks.find(t => t.id === Number(cible.dataset.id));
        if (!task) return;
        let html = '<div class="tooltip-title">' + escapeHtml(task.titre) + '</div>';
        TOOLTIP_FIELDS.forEach(field => {
            const value = field.format(task);
            if (value) html += '<div class="tooltip-row"><span>' + field.label + '</span><span>' + escapeHtml(String(value)) + '</span></div>';
        });
        tooltip.innerHTML = html;
        tooltip.classList.add('visible');
    });
    conteneur.addEventListener('mousemove', (e) => {
        if (!cibleDe(e)) return;
        tooltip.style.left = (e.clientX + 15) + 'px'; tooltip.style.top = (e.clientY + 15) + 'px';
    });
    conteneur.addEventListener('mouseout', (e) => {
        const cible = cibleDe(e);
        if (cible && !cible.contains(e.relatedTarget)) tooltip.classList.remove('visible');
    });
    conteneur.addEventListener('click', (e) => { if (cibleDe(e)) tooltip.classList.remove('visible'); });
}

function syncScroll() {
    const taskList = document.getElementById('taskList');
    const timeline = document.getElementById('timelineScroll');
    const monthsHeader = document.getElementById('monthsHeader');
    const daysHeader = document.getElementById('daysHeader');

    // Appliquer immédiatement la position de scroll courante (après chaque render)
    const initX = timeline.scrollLeft;
    monthsHeader.style.transform = 'translateX(-' + initX + 'px)';
    daysHeader.style.transform = 'translateX(-' + initX + 'px)';
    taskList.scrollTop = timeline.scrollTop;

    // Sync vertical scroll between task list and timeline
    taskList.onscroll = () => timeline.scrollTop = taskList.scrollTop;

    // Sync both vertical and horizontal scroll
    timeline.onscroll = () => {
        taskList.scrollTop = timeline.scrollTop;
        // Sync horizontal scroll with headers using transform
        const scrollX = timeline.scrollLeft;
        monthsHeader.style.transform = 'translateX(-' + scrollX + 'px)';
        daysHeader.style.transform = 'translateX(-' + scrollX + 'px)';
    };
}

// ═══════════════════════════════════════════════════════════════════════
// PANEL SLIDE-IN
// ═══════════════════════════════════════════════════════════════════════
function openPanel() {
    panelState.open = true;
    const _tt = document.getElementById('tooltip'); if (_tt) _tt.classList.remove('visible'); // masque le tooltip survol quand le panel s'ouvre
    poserLargeurVolet();
    document.getElementById('panel').classList.add('open');
    document.getElementById('ganttWrapper').classList.add('panel-open');
}

// Largeurs ajustables de la colonne de gauche et du volet. Elles vivent dans des variables CSS,
// que la souris déplace et que le stockage local retient d'une ouverture à l'autre.
const LARGEURS = {
    taskList: { variable: '--task-list-width', cle: 'taskflow_gantt_largeur_liste', min: 140, partMax: 0.7 },
    panel: { variable: '--panel-width', cle: 'taskflow_gantt_largeur_volet', min: 320, partMax: 0.8 }
};

// Référence stable pour borner les largeurs. Surtout pas celle du wrapper : le volet ouvert lui
// prend une marge à droite, donc s'en servir ferait rétrécir la borne à mesure qu'on élargit.
function largeurDeLaVue() {
    return document.documentElement.clientWidth || window.innerWidth;
}

function poserLargeur(nom, px) {
    const reglage = LARGEURS[nom];
    const borne = Math.max(reglage.min, Math.min(px, largeurDeLaVue() * reglage.partMax));
    document.documentElement.style.setProperty(reglage.variable, Math.round(borne) + 'px');
    return borne;
}

// Le volet s'ouvre sur la moitié de la place restante, sauf largeur déjà choisie à la souris.
function poserLargeurVolet() {
    const retenue = parseFloat(localStorage.getItem(LARGEURS.panel.cle));
    if (retenue > 0) { poserLargeur('panel', retenue); return; }
    const liste = document.getElementById('taskList');
    const dispo = largeurDeLaVue() - (liste ? liste.getBoundingClientRect().width : 0);
    poserLargeur('panel', dispo / 2);
}

function restaurerLargeurs() {
    const retenue = parseFloat(localStorage.getItem(LARGEURS.taskList.cle));
    if (retenue > 0) poserLargeur('taskList', retenue);
}

// La poignée déplace la largeur pendant le glisser, et ne la retient qu'au relâchement. Le sens
// est inversé pour le volet, ancré à droite : tirer vers la gauche l'élargit.
function brancherPoignee(idPoignee, nom, sens) {
    const poignee = document.getElementById(idPoignee);
    if (!poignee) return;
    poignee.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const departX = e.clientX;
        const cible = nom === 'taskList' ? document.getElementById('taskList') : document.getElementById('panel');
        const departLargeur = cible.getBoundingClientRect().width;
        poignee.classList.add('active');
        let derniere = departLargeur;

        const suivre = (ev) => { derniere = poserLargeur(nom, departLargeur + sens * (ev.clientX - departX)); };
        const relacher = () => {
            document.removeEventListener('mousemove', suivre);
            document.removeEventListener('mouseup', relacher);
            poignee.classList.remove('active');
            localStorage.setItem(LARGEURS[nom].cle, String(Math.round(derniere)));
            render();
        };
        document.addEventListener('mousemove', suivre);
        document.addEventListener('mouseup', relacher);
    });
}

function closePanel() {
    // Ecrit la saisie en cours du titre ou de la description, que rien d'autre ne persiste.
    if (panelState.dirty && !panelState.isNew && gristReady) saveTaskToGrist();
    panelState.open = false;
    document.getElementById('panel').classList.remove('open');
    document.getElementById('ganttWrapper').classList.remove('panel-open');
    panelState = { open: false, isNew: false, taskId: null, taskIndex: -1, taskList: panelState.taskList, editData: null, dirty: false };
    selectedTaskId = null;
    marquerSelection();
}
async function confirmClosePanel() {
    if (panelState.isNew && panelState.editData?.titre?.trim()) {
        const choix = await demanderChoix(
            'Fermer sans créer ?',
            'La fiche n’a pas encore été créée : ce qui a été saisi sera perdu.',
            [{ libelle: 'Continuer la saisie', valeur: null }, { libelle: 'Fermer sans créer', valeur: 'fermer', danger: true }]);
        if (choix === 'fermer') closePanel();
    } else { closePanel(); }
}

function openTaskPanel(taskId) {
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;

    // Ecrit la saisie en cours avant de basculer sur une autre tache, meme condition que closePanel.
    if (panelState.dirty && !panelState.isNew && gristReady) saveTaskToGrist();
    // L'indicateur doit repartir a faux : editData va etre remplace par celui de la nouvelle tache.
    panelState.dirty = false;

    selectedTaskId = taskId;
    const idx = panelState.taskList.findIndex(t => t.id === taskId);

    panelState.isNew = false;
    panelState.estChantier = estChantier(task);
    panelState.taskId = taskId;
    panelState.taskIndex = idx >= 0 ? idx : 0;
    panelState.editData = panelState.estChantier ? donneesChantier(task) : cloneTaskData(task);
    panelState.reference = referenceDuVolet();

    renderPanel();
    openPanel();
    if (gristReady) grist.setSelectedRows([taskId]);
    marquerSelection();
}

function openCreatePanel() { openCreateTaskWithParent(null); }

// Créer un chantier n'a de sens que sur un document qui a leur table : sans elle, le bouton
// n'ouvre aucun choix et crée une tâche.
function ouvrirMenuAjout(e) {
    const menu = document.getElementById('menuAjout');
    if (!menu) return;
    if (!colonneChantier()) { openCreatePanel(); return; }
    if (e) e.stopPropagation();
    menu.hidden = !menu.hidden;
}

function fermerMenuAjout() {
    const menu = document.getElementById('menuAjout');
    if (menu) menu.hidden = true;
}

document.addEventListener('click', (e) => {
    const menu = document.getElementById('menuAjout');
    if (menu && !menu.hidden && !menu.contains(e.target)) fermerMenuAjout();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') fermerMenuAjout(); });

// Tant que la fiche n'est pas enregistrée, le type reste ouvert : une tâche peut devenir chantier
// et l'inverse. Une fois enregistrée, la ligne vit dans sa table et la bascule reviendrait à la
// déplacer d'une table à l'autre, ce qui n'est pas proposé.
function pastillesDeType(data, chantier) {
    const neuve = panelState.isNew;
    const pastille = (libelle, actif, action, raison) => {
        if (actif) return '<span class="type-pill selected">' + libelle + '</span>';
        if (!neuve) return '<span class="type-pill fige" title="' + raison + '">' + libelle + '</span>';
        return '<span class="type-pill" onclick="' + action + '">' + libelle + '</span>';
    };
    const fige = 'Le type se choisit à la création';
    return pastille('Tâche', !chantier && data.type !== 'jalon', "changerTypeFiche('tache')", fige) +
        pastille('Chantier', !!chantier, "changerTypeFiche('chantier')", fige) +
        pastille('◆ Jalon', !chantier && data.type === 'jalon', "changerTypeFiche('jalon')", fige);
}

// La bascule change la table cible : on repart d'une fiche vierge du bon type, en gardant ce qui a
// déjà été saisi et qui a un sens des deux côtés.
function changerTypeFiche(cible) {
    if (!panelState.isNew) return;
    const garde = panelState.editData || {};
    const repris = { titre: garde.titre || '', description: garde.description || '', dateDebut: garde.dateDebut || null, dateEcheance: garde.dateEcheance || null, projet: garde.projet || null };
    const versChantier = cible === 'chantier';
    if (versChantier === !!panelState.estChantier) {
        if (!versChantier) updateField('type', cible);
        return;
    }
    if (versChantier) openCreateChantierPanel(); else openCreateTaskWithParent(null);
    Object.assign(panelState.editData, repris);
    if (versChantier) panelState.editData.projets = repris.projet ? [repris.projet] : [];
    if (!versChantier) panelState.editData.type = cible;
    renderPanel();
}

function choisirAjout(quoi) {
    fermerMenuAjout();
    if (quoi === 'chantier') { openCreateChantierPanel(); return; }
    openCreatePanel();
    if (quoi === 'jalon') updateField('type', 'jalon');
}

// Création d'un chantier : même volet, en mode chantier, avec les champs que le cadrage laisse.
function openCreateChantierPanel() {
    const today = new Date();
    if (panelState.dirty && !panelState.isNew && gristReady) saveTaskToGrist();
    panelState = {
        open: true, isNew: true, estChantier: true, taskId: null, taskIndex: -1,
        taskList: panelState.taskList, dirty: false,
        editData: {
            titre: '', description: '', type: 'chantier', statut: '', progression: 0, priorite: null,
            dateDebut: dateToGrist(today), dateEcheance: dateToGrist(addDays(today, 30)),
            projet: projects.length > 0 ? projects[0].id : null,
            projets: projects.length > 0 ? [projects[0].id] : [],
            Responsable: null,
            assignees: [], dependDe: [], dependDebutDe: [], tags: [], subtasks: [], charges: [],
            estimationH: null, tempsPasse: null, couleur: null, parentTask: null
        }
    };
    renderPanel();
    openPanel();
}

async function createChantier() {
    const data = panelState.editData;
    if (!data || !data.titre || !data.titre.trim()) { showToast('Titre requis', 'error'); return; }
    if (data.dateDebut && data.dateEcheance && data.dateDebut > data.dateEcheance) {
        showToast('La date de début ne peut pas dépasser la date de fin', 'error');
        return;
    }
    const record = {
        Nom_du_chantier: data.titre, Description: data.description || '',
        Projets: toGristRefList(data.projets),
        Responsable: data.Responsable || null, tags: toGristChoiceList(data.tags)
    };
    record[colonneDateChantier('debut')] = data.dateDebut || null;
    record[colonneDateChantier('fin')] = data.dateEcheance || null;
    try {
        await grist.docApi.applyUserActions([['AddRecord', 'Chantiers', null, pruneChantierRecord(record)]]);
        closePanel();
        await loadAllData();
    } catch (e) {
        console.error('Création du chantier refusée', e, record);
        showToast('Erreur création du chantier : ' + messageErreur(e), 'error');
    }
}
// WBS-02: création d'une sous-tâche (ou tâche racine si parentId === null)
function openCreateTaskWithParent(parentId) {
    const today = new Date();
    const parent = parentId ? tasks.find(t => t.id === parentId) : null;
    // Une tache est toujours rattachee a un chantier : si le parent en est un, c'est le
    // rattachement, pas une sous-tache.
    const chantierParent = estChantier(parent) ? parent.idChantier : (parent ? parent.chantier || null : null);
    // Ecrit la saisie en cours avant de passer en creation, meme condition que closePanel et openTaskPanel.
    if (panelState.dirty && !panelState.isNew && gristReady) saveTaskToGrist();
    panelState = {
        open: true, isNew: true, taskId: null, taskIndex: -1, taskList: panelState.taskList, dirty: false,
        editData: {
            titre: '', description: '', type: 'tache', priorite: '3', statut: 'todo', progression: 0,
            dateDebut: dateToGrist(today), dateEcheance: dateToGrist(addDays(today, 7)),
            projet: parent?.projet || (projects.length > 0 ? projects[0].id : null),
            assignees: [], dependDe: [], dependDebutDe: [], tags: [], estimationH: null, tempsPasse: null, subtasks: [],
            couleur: null, Responsable: null, parentTask: estChantier(parent) ? null : (parentId || null),
            chantier: chantierParent, charges: []
        }
    };
    renderPanel();
    openPanel();
    render();
    setTimeout(() => { const el = document.getElementById('taskTitle'); if (el) el.focus(); }, 100);
}
// WBS-02: détacher la tâche courante de son parent (devient racine)
function detachFromParent() { updateField('parentTask', null); }
// WBS-05: ajuste les dates du parent aux bornes (min/max) de ses descendants
async function adjustParentDatesToChildren() {
    const t = tasks.find(x => x.id === panelState.taskId);
    if (!t || !hasChildren(t)) return;
    const kids = getAllDescendants(t.id);
    let minS = null, maxE = null;
    for (const k of kids) {
        if (k.dateDebut != null && (minS == null || k.dateDebut < minS)) minS = k.dateDebut;
        if (k.dateEcheance != null && (maxE == null || k.dateEcheance > maxE)) maxE = k.dateEcheance;
    }
    if (minS == null || maxE == null) { showToast('Aucun descendant avec dates', 'info'); return; }
    t.dateDebut = minS; t.dateEcheance = maxE;
    if (panelState.editData) { panelState.editData.dateDebut = minS; panelState.editData.dateEcheance = maxE; }
    if (gristReady) {
        try { await grist.docApi.applyUserActions([['UpdateRecord', 'Tasks', t.id, { dateDebut: minS, dateEcheance: maxE }]]); showSaveIndicator(); }
        catch (e) { showToast('Erreur ajustement', 'error'); }
    }
    renderPanel(); render();
}
// WBS-02: changer le parent (via dropdown de sélection)
function setParent(newParentId) {
    if (panelState.taskId && !canSetParent(panelState.taskId, newParentId)) {
        showToast('Cycle détecté — choix impossible', 'error');
        return;
    }
    // Une sous-tâche appartient au chantier de sa tâche. Un chantier choisi comme parent est un
    // rattachement : son identifiant décalé ne partirait pas en base.
    const parent = tasks.find(t => t.id === newParentId);
    const data = panelState.editData;
    if (estChantier(parent)) {
        data.parentTask = null;
        updateField('chantier', parent.idChantier);
        return;
    }
    if (parent && data && colonneChantier()) data.chantier = parent.chantier || null;
    updateField('parentTask', newParentId);
}

function cloneTaskData(task) {
    return {
        titre: task.titre || '', description: task.description || '', type: task.type || 'tache',
        priorite: String(task.priorite || '3'), statut: task.statut || 'todo', progression: task.progression || 0,
        dateDebut: task.dateDebut, dateEcheance: task.dateEcheance, projet: task.projet || null,
        assignees: getAssigneesArray(task), dependDe: getDependsOnArray(task),
        dependDebutDe: getStartDependsOnArray(task), tags: getTagsArray(task),
        estimationH: task.estimationH || null, tempsPasse: task.tempsPasse || null, subtasks: getSubtasks(task),
        couleur: task.couleur || null, parentTask: task.parentTask || null, chantier: task.chantier || null,
        Responsable: task.Responsable || null,
        charges: TF.parseCharges(task.charges), dateCloture: task.dateCloture || null
    };
}

// FIX: Synchroniser editData vers le task local dans tasks[]
function syncLocalTask() {
    if (panelState.isNew || !panelState.taskId) return;
    const task = tasks.find(t => t.id === panelState.taskId);
    const data = panelState.editData;
    if (!task || !data) return;
    task.titre = data.titre;
    task.description = data.description;
    task.type = data.type;
    task.priorite = data.priorite;
    task.statut = data.statut;
    task.progression = data.progression;
    task.dateDebut = data.dateDebut;
    task.dateEcheance = data.dateEcheance;
    task.projet = data.projet;
    task.assignees = ['L', ...data.assignees];
    task.Responsable = data.Responsable || null;
    task.dependDe = ['L', ...data.dependDe];
    task.dependDebutDe = ['L', ...data.dependDebutDe];
    task.tags = ['L', ...data.tags];
    task.estimationH = data.estimationH;
    task.tempsPasse = data.tempsPasse;
    task.couleur = data.couleur || null;
    task.parentTask = data.parentTask || null;
    task.charges = TF.chargesToJson((data.charges || []).filter(c => data.assignees.includes(c.teamId)));
}

function navigatePanelTask(dir) {
    if (panelState.isNew || panelState.taskList.length < 2) return;
    let newIdx = panelState.taskIndex + dir;
    if (newIdx < 0) newIdx = panelState.taskList.length - 1;
    if (newIdx >= panelState.taskList.length) newIdx = 0;
    const t = panelState.taskList[newIdx];
    if (t) openTaskPanel(t.id);
}

// Le cadrage masque plusieurs champs sur un chantier, remplace les sous-tâches par un bouton
// d'ajout, et fait remonter assignés et charges depuis les tâches. Adapter le volet après rendu
// évite de dupliquer sa construction, commune aux tâches et aux chantiers.
// Les prérequis sont retirés faute de dépendances exploitables côté Chantiers : le cadrage ne les
// mentionne pas, et les laisser ouvrirait une écriture sans destination.
function adapterVoletChantier(racine) {
    const champsMasques = ['Priorité', 'Progression', 'Parent', 'Couleur'];
    for (const row of racine.querySelectorAll('.prop-row')) {
        const label = row.querySelector('.prop-label');
        if (label && champsMasques.includes(label.textContent.trim())) row.remove();
    }

    const sectionsMasquees = ['Planning', 'Checklist', 'Prérequis'];
    for (const section of racine.querySelectorAll('.panel-section')) {
        const titre = section.querySelector('.panel-section-title');
        if (!titre) continue;
        const nom = titre.textContent.trim();
        if (sectionsMasquees.includes(nom)) { section.remove(); continue; }
        if (nom.startsWith('Sous-tâches')) titre.textContent = 'Tâches';
    }

    for (const bouton of racine.querySelectorAll('button')) {
        if (bouton.textContent.trim() === '+ Sous-tâche') bouton.textContent = '+ Ajouter une tâche';
        if (bouton.textContent.trim() === 'Supprimer la tâche') bouton.textContent = 'Supprimer le chantier';
    }

    // Assignés et charges sont des remontées des tâches : rien ne s'édite ici. Sans la mention, un
    // chantier dont les tâches n'ont personne montre un bloc vide qui passe pour une panne.
    const selecteur = racine.querySelector('#assigneesSelect');
    if (selecteur) {
        const valeur = selecteur.parentNode;
        selecteur.remove();
        const mention = document.createElement('div');
        mention.className = 'prop-hint';
        mention.textContent = 'Remontée automatique des contributeurs aux tâches';
        valeur.appendChild(mention);
    }
    racine.querySelectorAll('.asg:not(.projet-choisi) .asg-x').forEach(x => x.remove());
    racine.querySelectorAll('.charge-row input').forEach(i => { i.disabled = true; });
}

// Le titre s'écrit sur autant de lignes qu'il en faut : un long libellé se relit mal quand il
// file en longueur. La hauteur est remise à zéro avant mesure, sinon elle ne fait que croître.
function ajusterHauteurTitre(champ) {
    if (!champ) return;
    champ.style.height = 'auto';
    champ.style.height = champ.scrollHeight + 'px';
}

function renderPanel() {
    const header = document.getElementById('panelHeader');
    const content = document.getElementById('panelContent');
    const footer = document.getElementById('panelFooter');
    const data = panelState.editData;
    if (!data) { closePanel(); return; }
    // Volet chantier : type non modifiable, et les champs que le cadrage masque restent absents.
    const chantier = !!panelState.estChantier;

    const canNavigate = panelState.taskList.length > 1 && !panelState.isNew;
    const navLabel = !panelState.isNew && panelState.taskList.length > 1 ? (panelState.taskIndex + 1) + '/' + panelState.taskList.length : '';
    header.innerHTML = '<div class="panel-nav">' +
        '<button class="panel-nav-btn" onclick="navigatePanelTask(-1)" ' + (!canNavigate ? 'disabled' : '') + '>◀</button>' +
        (navLabel ? '<span class="panel-title">' + navLabel + '</span>' : '') +
        '<button class="panel-nav-btn" onclick="navigatePanelTask(1)" ' + (!canNavigate ? 'disabled' : '') + '>▶</button>' +
    '</div><button class="panel-close" onclick="confirmClosePanel()">×</button>';

    const s = gristToDate(data.dateDebut);
    const e = gristToDate(data.dateEcheance);
    const priorityColor = PRIORITY_COLORS[getTaskPriority(data)] || '#94a3b8';
    const currentProject = projects.find(p => p.id === data.projet);
    const projectColor = currentProject?.couleur || '#94a3b8';
    const projectOptions = projects.filter(p => p.actif !== false).map(p =>
        '<option value="' + p.id + '" ' + (data.projet === p.id ? 'selected' : '') + '>' + escapeHtml(p.nom) + '</option>'
    ).join('');
    const subtasksDone = (data.subtasks || []).filter(st => st.done).length;
    const subtasksTotal = (data.subtasks || []).length;
    const descLabel = data.type === 'reunion' ? 'Ordre du jour' : data.type === 'jalon' ? "Critères d'acceptation" : 'Description';
    const assignLabel = data.type === 'reunion' ? 'Participants' : 'Contributeurs';
    const titlePlaceholder = data.type === 'jalon' ? 'Nom du jalon...' : data.type === 'reunion' ? 'Sujet de la réunion...' : 'Titre de la tâche...';

    // Champ de recherche partagé par les sélecteurs recherchables.
    const msSearch = '<input type="text" class="multi-select-search" placeholder="Rechercher…" oninput="filterMultiSelectOptions(this)" onclick="event.stopPropagation()">';
    const msNoResult = '<div class="multi-select-noresult">Aucun résultat</div>';
    const parentOptions = tasks.filter(t => t.id !== panelState.taskId && (t.projet || null) === (data.projet || null) && canSetParent(panelState.taskId, t.id))
        .map(t => '<div class="multi-select-option" onclick="setParent(' + t.id + ')">' + escapeHtml(t.titre) + '</div>').join('');

    const assigneesChips = data.assignees.map(id =>
        '<span class="multi-select-chip">' + escapeHtml(getTeamMemberName(id)) + '<span class="remove" onclick="event.stopPropagation();removeAssignee(' + id + ')">×</span></span>'
    ).join('');
    const responsableOptions = team.filter(m => m.actif !== false).map(m =>
        '<div class="multi-select-option ' + (data.Responsable === m.id ? 'selected' : '') + '" onclick="choisirResponsable(' + m.id + ')">' +
            '<span class="member-color-dot" style="background:' + getTeamMemberColor(m.id) + '"></span>' +
            '<span>' + escapeHtml(m.nom) + '</span>' +
        '</div>').join('');
    const assigneesOptions = team.filter(m => m.actif !== false).map(m => {
        const swatches = COLOR_PRESETS.map(c => '<span class="color-swatch" style="background:' + c + '" onclick="event.stopPropagation();setMemberColor(' + m.id + ',\'' + c + '\')"></span>').join('');
        return '<div class="multi-select-option ' + (data.assignees.includes(m.id) ? 'selected' : '') + '" onclick="toggleAssignee(' + m.id + ')">' +
            '<div class="member-color-wrap">' +
                '<span class="member-color-dot" style="background:' + getTeamMemberColor(m.id) + '" title="Changer la couleur du membre" onclick="event.stopPropagation();this.nextElementSibling.classList.toggle(\'open\')"></span>' +
                '<div class="member-color-picker">' + swatches + '</div>' +
            '</div>' +
            '<input type="checkbox" ' + (data.assignees.includes(m.id) ? 'checked' : '') + ' onclick="event.stopPropagation();toggleAssignee(' + m.id + ')">' +
            escapeHtml(m.nom) +
        '</div>';
    }).join('');

    // #3 : charge par personne (heures par assigné)
    const chargeOf = (mid) => { const c = (data.charges || []).find(x => x.teamId === mid); return c ? c.heures : 0; };
    const chargeTotalH = (data.charges || []).reduce((sum, c) => (data.assignees.includes(c.teamId) ? sum + (Number(c.heures) || 0) : sum), 0);
    const chargeDescs = (!panelState.isNew && panelState.taskId) ? getAllDescendants(panelState.taskId) : [];
    const chargeConsol = chargeDescs.length ? TF.chargeByMember([{ charges: TF.chargesToJson(data.charges) }].concat(chargeDescs)) : null;
    const chargeConsolHtml = (chargeConsol && Object.keys(chargeConsol).length) ? ('<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border)"><div class="prop-label" style="margin-bottom:6px">Consolidé (avec sous-tâches)</div>' + Object.keys(chargeConsol).map(function(tid){ return '<div class="charge-row"><span class="an">' + escapeHtml(getTeamMemberName(Number(tid))) + '</span><span style="font-weight:600;font-size:0.82rem">' + chargeConsol[tid] + ' h</span></div>'; }).join('') + '<div style="margin-top:6px;font-size:0.78rem;color:var(--text-muted)">Total consolidé : <strong>' + Object.values(chargeConsol).reduce(function(s,h){ return s + h; }, 0) + '</strong> h</div></div>') : '';
    const chargeRows = data.assignees.map(id => '<div style="display:flex;align-items:center;gap:8px"><span style="flex:1;font-size:0.8rem">' + escapeHtml(getTeamMemberName(id)) + '</span><input type="number" min="0" step="0.5" value="' + chargeOf(id) + '" onchange="updateCharge(' + id + ', this.value)" style="width:64px;padding:4px 6px;border:1px solid var(--border);border-radius:6px"><span style="font-size:0.75rem;color:var(--text-muted)">h</span></div>').join('');

    const availableDeps = panelState.isNew ? tasks : getAvailableDependencies(panelState.taskId);
    const pastillesDeLien = (champ) => data[champ].map(id => {
        const d = tasks.find(t => t.id === id);
        return d ? '<span class="multi-select-chip">' + escapeHtml(d.titre) + '<span class="remove" onclick="event.stopPropagation();removeDependency(' + id + ', \'' + champ + '\')">×</span></span>' : '';
    }).join('');
    const optionsDeLien = (champ) => availableDeps.map(t =>
        '<div class="multi-select-option ' + (data[champ].includes(t.id) ? 'selected' : '') + '" onclick="toggleDependency(' + t.id + ', \'' + champ + '\')"><input type="checkbox" ' + (data[champ].includes(t.id) ? 'checked' : '') + ' onclick="event.stopPropagation();toggleDependency(' + t.id + ', \'' + champ + '\')">' + escapeHtml(t.titre) + '</div>'
    ).join('');
    const listeDeLien = (id, champ, etiquette, place) =>
        '<div class="dep-lien"><div class="prop-label">' + etiquette + '</div>' +
        '<div class="multi-select" id="' + id + '"><div class="multi-select-trigger" onclick="toggleMultiSelect(\'' + id + '\')"><div class="multi-select-values">' + (pastillesDeLien(champ) || '<span class="multi-select-placeholder">' + place + '</span>') + '</div><span class="multi-select-arrow">▾</span></div>' +
        '<div class="multi-select-dropdown">' + msSearch + (optionsDeLien(champ) || '<div class="multi-select-empty">Aucune</div>') + msNoResult + '</div></div></div>';

    const nbLiens = data.dependDe.length + (depDebutDisponible() ? data[COL_DEP_DEBUT].length : 0);
    let blockedHtml = '';
    if (!panelState.isNew) {
        const blocked = getBlockedTasks(panelState.taskId);
        const blockedDebut = getStartBlockedTasks(panelState.taskId);
        const groupe = (titre, liste) => liste.length
            ? '<div class="deps-group"><div class="deps-group-label">' + titre + '</div><div class="deps-list">' +
              liste.map(t => '<div class="dep-item" onclick="openTaskPanel(' + t.id + ')">→ ' + escapeHtml(t.titre) + '</div>').join('') +
              '</div></div>'
            : '';
        const groupes = groupe('→ Bloque :', blocked) + groupe('→ Démarre avec :', blockedDebut);
        if (groupes) blockedHtml = '<div class="deps-display">' + groupes + '</div>';
    }

    const tagsHeritesChips = panelState.estChantier ? '' : Array.from(tagsHerites(data), ([tag, source]) =>
        '<span class="tag-chip herite" title="Hérité de ' + escapeAttr(source) + '">#' + escapeHtml(tag) + '</span>').join('');
    const tagsChips = tagsHeritesChips + data.tags.map(tag =>
        '<span class="tag-chip">#' + escapeHtml(tag) + '<span class="remove" onclick="removeTag(\'' + escapeHtml(tag) + '\')">×</span></span>'
    ).join('');
    const estim = data.estimationH || 0;
    const passe = data.tempsPasse || 0;
    const timePercent = estim > 0 ? Math.min((passe / estim) * 100, 100) : 0;
    const timeOver = passe > estim && estim > 0;

    // Prérequis jalon (auto depuis dependDe)
    const doneCount = data.dependDe.filter(id => { const t = tasks.find(x => x.id === id); return TF.isTerminal(statusCfg, t?.statut); }).length;
    const prereqHtml = data.dependDe.map(id => {
        const t = tasks.find(x => x.id === id);
        if (!t) return '';
        const st = t.statut || 'todo';
        return '<div class="prereq-item ' + (TF.isTerminal(statusCfg, st) ? 'done' : '') + '" onclick="openTaskPanel(' + id + ')"><span class="prereq-item-icon">' + (TF.isTerminal(statusCfg, st) ? '✓' : '○') + '</span><span class="prereq-item-title">' + escapeHtml(t.titre) + '</span><span class="prereq-badge" style="background:' + TF.getStatus(statusCfg, st).fillColor + ';color:' + TF.getStatus(statusCfg, st).textColor + '">' + escapeHtml(TF.getStatus(statusCfg, st).label) + '</span></div>';
    }).join('');

    content.innerHTML =
        '<div class="panel-type-row">' + pastillesDeType(data, chantier) + '</div>' +

        '<textarea rows="1" class="panel-title-edit" id="taskTitle" placeholder="' + titlePlaceholder + '" oninput="ajusterHauteurTitre(this);updateField(\'titre\', this.value, true)" onchange="updateField(\'titre\', this.value)">' + escapeHtml(data.titre) + '</textarea>' +

        '<div class="panel-section"><div class="panel-section-header"><span class="panel-section-title">' + descLabel + '</span></div>' +
        '<div class="form-group"><textarea class="form-textarea" id="taskDescription" placeholder="' + descLabel + '..." oninput="updateField(\'description\', this.value, true)" onchange="updateField(\'description\', this.value)">' + escapeHtml(data.description) + '</textarea></div></div>' +

        groupeDeProps(
            '<div class="prop-row"><span class="prop-label">Date' + (data.type === 'jalon' ? '' : 's') + '</span><div class="prop-value">' +
                (data.type === 'jalon' ?
                    '<div class="dates-inline"><input type="date" value="' + formatDateISO(s) + '" onchange="updateField(\'dateDebut\', this.value); updateField(\'dateEcheance\', this.value)"><button class="today-btn" onclick="setTodayDate()">Auj.</button></div>' :
                    '<div class="dates-inline"><input type="date" value="' + formatDateISO(s) + '" onchange="updateField(\'dateDebut\', this.value)"><span class="dates-arrow">→</span><input type="date" value="' + formatDateISO(e) + '" onchange="updateField(\'dateEcheance\', this.value)"><button class="today-btn" onclick="setTodayDate()">Auj.</button></div>') +
            '</div></div>' +
            '<div class="prop-row pr-status"><span class="prop-label">Statut</span><div class="prop-value"><div class="status-selector">' +
                (data.type !== 'jalon' ? statusCfg.list : statusCfg.list.filter(s => s.value === statusCfg.firstValue || s.value === statusCfg.terminalValue)).map(s => '<div class="status-pill ' + (data.statut === s.value ? 'selected' : '') + '" data-status="' + escapeAttr(s.value) + '" onclick="updateField(\'statut\', this.dataset.status)"><span class="panel-pill-dot" style="background:' + couleurSure(s.fillColor) + '"></span>' + escapeHtml(s.label) + '</div>').join('') +
            '</div></div></div>' +
            (data.type === 'tache' ?
                '<div class="prop-row pr-prog"><span class="prop-label">Progression</span><div class="prop-value">' +
                    '<div class="progress-inline-wrap"><div class="progress-bar-mini"><div class="progress-bar-mini-fill" id="progressBarFill" style="width:' + data.progression + '%"></div></div><span class="progress-pct-label" id="progressValue">' + data.progression + '%</span></div>' +
                    '<div class="progress-presets">' +
                        '<div class="progress-preset ' + (data.progression === 0 ? 'active' : '') + '" onclick="setProgressPreset(0)">0%</div>' +
                        '<div class="progress-preset ' + (data.progression === 25 ? 'active' : '') + '" onclick="setProgressPreset(25)">25%</div>' +
                        '<div class="progress-preset ' + (data.progression === 50 ? 'active' : '') + '" onclick="setProgressPreset(50)">50%</div>' +
                        '<div class="progress-preset ' + (data.progression === 75 ? 'active' : '') + '" onclick="setProgressPreset(75)">75%</div>' +
                        '<div class="progress-preset ' + (data.progression === 100 ? 'active' : '') + '" onclick="setProgressPreset(100)">100%</div>' +
                    '</div>' +
                '</div></div>' : '')
        ) +

        groupeDeProps(
            ligneResponsable(data, responsableOptions, msSearch, msNoResult),
            '<div class="prop-row"><span class="prop-label">' + assignLabel + '</span><div class="prop-value">' +
                (data.assignees.length ? '<div class="asg-list">' + data.assignees.map(function(id){ var nm=getTeamMemberName(id)||'?'; var initials=nm.split(' ').filter(Boolean).map(function(w){return w[0];}).slice(0,2).join('').toUpperCase(); var mem=team.find(function(x){return x.id===id;}); return '<div class="asg"><span class="asg-ava" style="background:'+getTeamMemberColor(id)+'">'+escapeHtml(initials)+'</span><span class="an">'+escapeHtml(nm)+'</span>'+(mem&&mem.role?'<span class="ar">'+escapeHtml(mem.role)+'</span>':'')+'<button class="asg-x" title="Retirer" onclick="removeAssignee('+id+')">×</button></div>'; }).join('') + '</div>' : '') +
                '<div class="multi-select" id="assigneesSelect"><button class="addbtn" onclick="toggleMultiSelect(\'assigneesSelect\')"><span style="font-size:1rem;line-height:1">+</span> ' + (data.type === 'reunion' ? 'Ajouter un participant' : 'Ajouter un contributeur') + '</button><div class="multi-select-dropdown">' + msSearch + (assigneesOptions || '<div class="multi-select-empty">Aucun membre</div>') + msNoResult + '</div></div>' +
            '</div></div>' +
            (chantier ? ligneProjetsChantier(data, msSearch, msNoResult) : '<div class="prop-row"><span class="prop-label">Projet</span><div class="prop-value"><div class="project-select-wrap">' +
                (currentProject
                    ? '<span class="project-color-dot" style="background:' + projectColor + '" title="Changer la couleur du projet" onclick="event.stopPropagation();this.nextElementSibling.classList.toggle(\'open\')"></span>' +
                      '<div class="color-picker-pop">' + COLOR_PRESETS.map(c => '<span class="color-swatch" style="background:' + c + '" onclick="event.stopPropagation();setProjectColor(' + currentProject.id + ',\'' + c + '\')"></span>').join('') + '</div>'
                    : '<span class="project-color-dot" style="background:' + projectColor + '"></span>') +
                '<select class="form-select" onchange="updateField(\'projet\', parseInt(this.value) || null)"><option value="">Aucun projet</option>' + projectOptions + '</select>' +
            '</div></div></div>')
        ) +

        (data.type !== 'jalon' && !chantier ? sectionChantier(data, msSearch, msNoResult) : '') +

        groupeDeProps(
            (data.type !== 'reunion' && !chantier ?
                '<div class="prop-row"><span class="prop-label">Priorité</span><div class="prop-value"><div class="priority-selector">' +
                    '<div class="priority-pill p1 ' + (data.priorite == '1' ? 'selected' : '') + '" onclick="updateField(\'priorite\',\'1\')"><span class="panel-pill-dot" style="background:' + PRIORITY_COLORS[1] + '"></span>Critique</div>' +
                    '<div class="priority-pill p2 ' + (data.priorite == '2' ? 'selected' : '') + '" onclick="updateField(\'priorite\',\'2\')"><span class="panel-pill-dot" style="background:' + PRIORITY_COLORS[2] + '"></span>Haute</div>' +
                    '<div class="priority-pill p3 ' + (data.priorite == '3' ? 'selected' : '') + '" onclick="updateField(\'priorite\',\'3\')"><span class="panel-pill-dot" style="background:' + PRIORITY_COLORS[3] + '"></span>Moyenne</div>' +
                    '<div class="priority-pill p4 ' + (data.priorite == '4' ? 'selected' : '') + '" onclick="updateField(\'priorite\',\'4\')"><span class="panel-pill-dot" style="background:' + PRIORITY_COLORS[4] + '"></span>Basse</div>' +
                '</div></div></div>' : '')
        ) +

        // WBS-02: Section "Sous-tâches (enfants)" — structurelles, vraies tâches Grist
        (!panelState.isNew ? (function() {
            const kids = getChildren(panelState.taskId);
            const _par = data.parentTask ? tasks.find(x => x.id === data.parentTask) : null;
            const parentLink = _par ? '<div class="prereq-item" onclick="openTaskPanel(' + _par.id + ')" title="Ouvrir la tâche parent"><span style="flex-shrink:0;font-weight:700;color:var(--primary)">↑</span><span class="prereq-item-title">Parent : ' + escapeHtml(_par.titre) + '</span></div>' : '';
            const kidsList = kids.map(k => {
                const kp = getTaskPriority(k);
                const kprog = hasChildren(k) ? aggregateProgress(k) : (k.progression || 0);
                return '<div class="prereq-item" onclick="openTaskPanel(' + k.id + ')">' +
                    '<span class="task-priority-bar p' + kp + '" style="width:3px;height:16px;border-radius:2px;flex-shrink:0"></span>' +
                    '<span class="prereq-item-title">' + escapeHtml(k.titre) + '</span>' +
                    '<span class="prereq-badge ' + (k.statut || 'todo') + '">' + kprog + '%</span>' +
                '</div>';
            }).join('');
            const addBtn = '<button class="panel-btn" style="width:auto;padding:6px 12px;font-size:0.78rem;margin-top:6px;margin-right:6px" onclick="openCreateTaskWithParent(' + panelState.taskId + ')">+ Sous-tâche</button>';
            const adjustBtn = kids.length ? '<button class="btn" style="padding:6px 12px;font-size:0.78rem;margin-top:6px" onclick="adjustParentDatesToChildren()" title="Aligner les dates du parent sur min/max des descendants">↔ Ajuster dates</button>' : '';
            return '<div class="panel-section"><div class="panel-section-header"><span class="panel-section-title">Sous-tâches (hiérarchie)</span>' + (kids.length ? '<span class="panel-section-badge">' + kids.length + '</span>' : '') + '</div>' +
                parentLink +
                (kids.length ? '<div class="prereq-list">' + kidsList + '</div>' : '<div class="prereq-empty">Aucune sous-tâche. Décomposez cette tâche en étapes planifiables.</div>') +
                addBtn + adjustBtn + '</div>';
        })() : '') +

        groupeDeProps(
            // WBS-02: prop-row "Parent" — toujours affichée (création comprise), candidats filtrés par projet
            '<div class="prop-row"><span class="prop-label">Parent</span><div class="prop-value">' +
                (data.parentTask
                    ? '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
                        '<span class="multi-select-chip" ' + (panelState.isNew ? '' : 'onclick="openTaskPanel(' + data.parentTask + ')"') + ' style="' + (panelState.isNew ? '' : 'cursor:pointer;') + 'background:var(--primary-light);color:var(--primary)">↑ ' + escapeHtml((tasks.find(t => t.id === data.parentTask) || {}).titre || '(inconnu)') + '</span>' +
                        '<button class="btn" style="padding:4px 10px;font-size:0.72rem" onclick="detachFromParent()">Détacher</button>' +
                      '</div>'
                    : '<div class="multi-select" id="parentSelect"><button class="addbtn" onclick="toggleMultiSelect(\'parentSelect\')"><span style="font-size:1rem;line-height:1">+</span> Choisir une tâche parent</button><div class="multi-select-dropdown">' + msSearch + (parentOptions || '<div class="multi-select-empty">Aucune tâche dans ce projet</div>') + msNoResult + '</div></div>') +
            '</div></div>'
        ) +

        (data.type !== 'jalon' ? (data.type !== 'reunion' ?
                '<div class="panel-section"><div class="panel-section-header"><span class="panel-section-title">Dépendances</span>' + (nbLiens ? '<span class="panel-section-badge">' + nbLiens + '</span>' : '') + '</div>' +
                '<div class="form-group">' +
                listeDeLien('depsSelect', 'dependDe', 'Commence après la fin de', 'Dépendances...') +
                // Pas sur un chantier : sa table ne porte pas de dépendances, la liste n'aurait pas
                // où écrire, comme celle des prérequis que le volet chantier retire déjà.
                (depDebutDisponible() && !chantier ? listeDeLien('depsDebutSelect', COL_DEP_DEBUT, 'Commence en même temps que', 'Aucune...') : '') +
                blockedHtml + '</div></div>' : '') : '') +

        (data.type !== 'jalon' && tagsDisponibles() ?
            '<div class="panel-section"><div class="panel-section-header"><span class="panel-section-title">Tags</span>' + (data.tags.length ? '<span class="panel-section-badge">' + data.tags.length + '</span>' : '') + '</div>' +
            '<div class="form-group"><div class="tags-input" onclick="document.getElementById(\'tagInput\').focus()">' + tagsChips + '<input type="text" id="tagInput" placeholder="' + (data.tags.length ? '' : 'Ajouter un tag...') + '" onkeydown="handleTagKeydown(event)"></div></div>'
            : '') +

        (data.type === 'jalon' ?
            '<div class="panel-section"><div class="panel-section-header"><span class="panel-section-title">Prérequis</span>' + (data.dependDe.length ? '<span class="panel-section-badge">' + doneCount + '/' + data.dependDe.length + '</span>' : '') + '</div>' +
            '<div class="prereq-list">' + (prereqHtml || '<div class="prereq-empty">Aucune dépendance — liez des tâches amont via le panneau d\'une tâche.</div>') + '</div></div>' : '') +

        groupeDeProps(
            (data.type === 'tache' ?
                '<div class="prop-row"><span class="prop-label">Temps &amp; charge</span><div class="prop-value">' +
                    '<div class="tc-grid">' +
                        '<div class="tc-box"><div class="tcl">Estimé</div><div class="tcv"><input type="number" min="0" step="0.5" value="' + (estim || '') + '" placeholder="0" onchange="updateField(\'estimationH\', parseFloat(this.value) || null)"><small>h</small></div></div>' +
                        '<div class="tc-box"><div class="tcl">Passé</div><div class="tcv"><input type="number" min="0" step="0.5" value="' + (passe || '') + '" placeholder="0" onchange="updateField(\'tempsPasse\', parseFloat(this.value) || null)"><small>h</small></div></div>' +
                    '</div>' +
                    (estim > 0 ? '<div class="tc-bar"><i class="' + (timeOver ? 'over' : '') + '" style="width:' + timePercent + '%"></i></div><div class="tc-foot"><span>' + Math.round((passe/estim)*100) + '% consommé</span><span>reste ' + Math.max(estim-passe,0) + ' h</span></div>' : '') +
                    ((data.assignees.length && TASK_COLS.has('charges')) ? '<div style="margin-top:13px"><div class="prop-label" style="margin-bottom:6px">Charge par personne</div>' + data.assignees.map(function(id){ return '<div class="charge-row"><span class="an">'+escapeHtml(getTeamMemberName(id))+'</span><input type="number" min="0" step="0.5" value="'+chargeOf(id)+'" onchange="updateCharge('+id+', this.value)"><span style="font-size:0.75rem;color:var(--text-muted)">h</span></div>'; }).join('') + '<div style="margin-top:6px;font-size:0.78rem;color:var(--text-muted)">Total : <strong>' + chargeTotalH + '</strong> h</div></div>' : '') + chargeConsolHtml +
                '</div></div>' : '')
        ) +

        (!panelState.isNew ?
            '<div class="panel-footer-left">' + (chantier ? '' : '<button class="panel-btn" onclick="dupliquerTache()" style="width:auto;padding:10px 14px;margin-right:8px;background:transparent;color:var(--text-muted);border:1px solid var(--border)">Dupliquer</button>') + '<button class="panel-btn danger" onclick="showDeleteConfirm()" style="width:auto;padding:10px 18px">Supprimer la tâche</button></div><div class="delete-confirm" id="deleteConfirm"><div class="delete-confirm-text">Supprimer ?</div><div class="delete-confirm-actions"><button class="delete-confirm-btn cancel" onclick="hideDeleteConfirm()">Annuler</button><button class="delete-confirm-btn confirm" onclick="confirmDelete()">Supprimer</button></div></div>' : '');

    if (chantier) adapterVoletChantier(content);
    ajusterHauteurTitre(document.getElementById('taskTitle'));

    if (panelState.isNew) {
        const canCreate = data.titre && data.titre.trim().length > 0;
        footer.innerHTML = '<div style="display:flex;gap:8px;width:100%"><button class="panel-btn" style="flex:0 0 auto;width:auto;padding:10px 16px;background:transparent;color:var(--text-muted);border:1px solid var(--border)" onclick="closePanel()">Annuler</button><button class="panel-btn success" onclick="' + (chantier ? 'createChantier()' : 'createTask()') + '" ' + (!canCreate ? 'disabled' : '') + ' style="flex:1;width:auto">Créer ' + (chantier ? 'le chantier' : 'la tâche') + '</button></div>';
    } else {
        footer.innerHTML = '';
    }
    if (!panelState.isNew) alignMiniGanttToday();
}

// Cale le défilement du mini Gantt du panneau sur la ligne « aujourd'hui » (près du bord gauche),
// comme le Gantt principal. Sans effet si aujourd'hui est hors de la plage du sous-arbre.
function alignMiniGanttToday() {
    const right = document.querySelector('#panelContent .mg-right');
    if (!right) return;
    const today = right.querySelector('.mg-today');
    if (!today) return;
    const todayLeft = parseInt(today.style.left, 10) || 0;
    right.scrollLeft = Math.max(0, todayLeft - 16);
}

// ═══════════════════════════════════════════════════════════════════════
// FIELD HANDLERS
// ═══════════════════════════════════════════════════════════════════════
function updateCharge(memberId, value) {
    const data = panelState.editData; if (!data) return;
    if (!Array.isArray(data.charges)) data.charges = [];
    const h = Math.max(0, Number(value) || 0);
    const existing = data.charges.find(c => c.teamId === memberId);
    if (existing) existing.heures = h; else data.charges.push({ teamId: memberId, heures: h });
    syncLocalTask(); if (!panelState.isNew && gristReady) saveTaskToGrist(); renderPanel();
}
function updateField(field, value, noSave) {
    const data = panelState.editData;
    if (!data) return;

    if (field === 'dateDebut' || field === 'dateEcheance') {
        if (!value) value = null;
        else {
            const saisie = new Date(value);
            // Annee en cours de frappe : on attend la saisie complete
            if (!TF.isPlausibleDate(saisie)) return;
            value = dateToGrist(saisie);
        }
    }
    // dateCloture auto : posee au statut terminal, effacee si reouverture
    if (field === 'statut') { const _wasT = TF.isTerminal(statusCfg, data.statut), _nowT = TF.isTerminal(statusCfg, value); if (_nowT && !_wasT) data.dateCloture = Math.floor(Date.now() / 1000); else if (!_nowT && _wasT) data.dateCloture = null; }

    data[field] = value;
    if (field === 'projets') data.projet = value.length ? value[0] : null;

    if (field === 'type' && value === 'jalon' && data.dateDebut) {
        data.dateEcheance = data.dateDebut;
    }

    // FIX: Synchroniser le task local pour affichage immédiat
    syncLocalTask();

    // Responsable en fait partie : il porte la couleur de la ligne et la tête affichée, et sa
    // sélection doit se voir dans la fiche sans attendre un rechargement. Le chantier aussi : il
    // décide de la branche où la tâche se range, et son absence d'ici laissait le volet afficher
    // l'ancien rattachement derrière le toast d'enregistrement.
    const visualFields = ['type', 'priorite', 'statut', 'projet', 'projets', 'progression', 'dateDebut', 'dateEcheance', 'couleur', 'parentTask', 'Responsable', 'chantier'];
    if (visualFields.includes(field)) {
        renderPanel();
        if (!panelState.isNew) render();
    }

    if (field === 'titre' && panelState.isNew) {
        const btn = document.querySelector('.panel-footer .panel-btn.success');
        if (btn) btn.disabled = !value || !value.trim();
    }

    if (noSave) panelState.dirty = true;
    if (!panelState.isNew && !noSave && gristReady) { panelState.dirty = false; saveTaskToGrist(); }
}

function setProgressPreset(value) {
    const data = panelState.editData;
    if (!data) return;
    data.progression = value;
    syncLocalTask();

    const slider = document.querySelector('.progress-slider');
    const valueSpan = document.getElementById('progressValue');
    const barFill = document.getElementById('progressBarFill');
    if (slider) slider.value = value;
    if (valueSpan) valueSpan.textContent = value + '%';
    if (barFill) barFill.style.width = value + '%';
    document.querySelectorAll('.progress-preset').forEach(btn => {
        btn.classList.toggle('active', parseInt(btn.textContent) === value);
    });
    if (!panelState.isNew && gristReady) saveTaskToGrist();
    render();
}

function setTodayDate() {
    const data = panelState.editData;
    if (!data) return;
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    data.dateDebut = dateToGrist(today);
    if (data.type === 'jalon') data.dateEcheance = data.dateDebut;
    syncLocalTask();
    if (!panelState.isNew && gristReady) saveTaskToGrist();
    renderPanel();
    render();
}

// Subtasks/Checklist
function getSubtasks(task) {
    if (!task?.subtasks) return [];
    try { return JSON.parse(task.subtasks); } catch (e) { return []; }
}
function subtasksToJson(subtasks) {
    return JSON.stringify(subtasks || []);
}
function addSubtask() {
    const input = document.getElementById('newSubtaskInput');
    const text = input?.value?.trim();
    if (!text) return;
    const data = panelState.editData;
    if (!data.subtasks) data.subtasks = [];
    data.subtasks.push({ id: Date.now(), text: text, done: false });
    input.value = '';
    updateSubtaskProgress();
    if (!panelState.isNew && gristReady) saveTaskToGrist();
    renderPanel();
    render();
}
function toggleSubtask(id) {
    const data = panelState.editData;
    if (!data.subtasks) return;
    const st = data.subtasks.find(s => s.id === id);
    if (st) {
        st.done = !st.done;
        updateSubtaskProgress();
        if (!panelState.isNew && gristReady) saveTaskToGrist();
        renderPanel();
        render();
    }
}
function removeSubtask(id) {
    const data = panelState.editData;
    if (!data.subtasks) return;
    const idx = data.subtasks.findIndex(s => s.id === id);
    if (idx !== -1) {
        data.subtasks.splice(idx, 1);
        updateSubtaskProgress();
        if (!panelState.isNew && gristReady) saveTaskToGrist();
        renderPanel();
        render();
    }
}
// Édite le texte d'un item de checklist (pas de renderPanel -> garde le focus dans l'input)
function editSubtask(id, value) {
    const data = panelState.editData;
    if (!data || !data.subtasks) return;
    const st = data.subtasks.find(s => s.id === id);
    if (!st) return;
    const t = (value || '').trim();
    if (!t || t === st.text) return;
    st.text = t;
    if (!panelState.isNew && gristReady) saveTaskToGrist();
    render();
}
function updateSubtaskProgress() {
    const data = panelState.editData;
    if (!data.subtasks || data.subtasks.length === 0) return;
    const done = data.subtasks.filter(s => s.done).length;
    const total = data.subtasks.length;
    data.progression = Math.round((done / total) * 100);
    syncLocalTask();
}
function handleSubtaskKeydown(e) {
    if (e.key === 'Enter') { e.preventDefault(); addSubtask(); }
}

function toggleMultiSelect(id) {
    const el = document.getElementById(id);
    document.querySelectorAll('.multi-select').forEach(s => { if (s.id !== id) s.classList.remove('open'); });
    el.classList.toggle('open');
    if (el.classList.contains('open')) {
        const search = el.querySelector('.multi-select-search');
        if (search) { search.value = ''; filterMultiSelectOptions(search); search.focus(); }
    }
}

// Les noms saisis dans le document portent leurs accents, pas toujours la recherche : on compare
// de part et d'autre une forme sans diacritiques.
const sansAccents = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Filtre les options sans re-render, pour garder le focus dans le champ.
function filterMultiSelectOptions(input) {
    const dd = input.closest('.multi-select-dropdown');
    if (!dd) return;
    const q = sansAccents(input.value.trim());
    let shown = 0;
    dd.querySelectorAll('.multi-select-option').forEach(opt => {
        const match = !q || sansAccents(opt.textContent).indexOf(q) !== -1;
        opt.style.display = match ? '' : 'none';
        if (match) shown++;
    });
    // Un domaine ne reste affiché que s'il coiffe encore une option.
    dd.querySelectorAll('.fm-group-label').forEach(label => {
        let suivant = label.nextElementSibling, coiffe = false;
        while (suivant && !suivant.classList.contains('fm-group-label')) {
            if (suivant.classList.contains('multi-select-option') && suivant.style.display !== 'none') { coiffe = true; break; }
            suivant = suivant.nextElementSibling;
        }
        label.style.display = coiffe ? '' : 'none';
    });
    const nr = dd.querySelector('.multi-select-noresult');
    if (nr) nr.style.display = (q && shown === 0) ? 'block' : 'none';
}

function toggleAssignee(id) {
    const data = panelState.editData;
    const idx = data.assignees.indexOf(id);
    if (idx === -1) data.assignees.push(id);
    else data.assignees.splice(idx, 1);
    syncLocalTask();  // FIX
    if (!panelState.isNew && gristReady) saveTaskToGrist();
    renderPanel();
    render();
}

function removeAssignee(id) {
    const data = panelState.editData;
    const idx = data.assignees.indexOf(id);
    if (idx !== -1) {
        data.assignees.splice(idx, 1);
        syncLocalTask();  // FIX
        if (!panelState.isNew && gristReady) saveTaskToGrist();
        renderPanel();
        render();
    }
}

// `champ` désigne la liste visée : dependDe pour un lien fin→début, dependDebutDe pour un
// début→début. Les deux listes se manipulent à l'identique, seule la contrainte de dates diffère.
function toggleDependency(id, champ = 'dependDe') {
    const data = panelState.editData;
    const liste = data[champ];
    const idx = liste.indexOf(id);
    if (idx === -1) liste.push(id);
    else liste.splice(idx, 1);
    syncLocalTask();  // FIX
    if (!panelState.isNew && gristReady) saveTaskToGrist();
    renderPanel();
    render();
}

function removeDependency(id, champ = 'dependDe') {
    const data = panelState.editData;
    const liste = data[champ];
    const idx = liste.indexOf(id);
    if (idx !== -1) {
        liste.splice(idx, 1);
        syncLocalTask();  // FIX
        if (!panelState.isNew && gristReady) saveTaskToGrist();
        renderPanel();
        render();
    }
}

function handleTagKeydown(e) {
    const data = panelState.editData;
    if (e.key === 'Enter' || e.key === ',') {
        e.preventDefault();
        const tag = e.target.value.trim().replace(/^#/, '');
        if (tag && !data.tags.includes(tag)) {
            data.tags.push(tag);
            e.target.value = '';
            syncLocalTask();  // FIX
            if (!panelState.isNew && gristReady) saveTaskToGrist();
            renderPanel();
        }
    } else if (e.key === 'Backspace' && !e.target.value && data.tags.length) {
        data.tags.pop();
        syncLocalTask();  // FIX
        if (!panelState.isNew && gristReady) saveTaskToGrist();
        renderPanel();
    }
}

function removeTag(tag) {
    const data = panelState.editData;
    const idx = data.tags.indexOf(tag);
    if (idx !== -1) {
        data.tags.splice(idx, 1);
        syncLocalTask();  // FIX
        if (!panelState.isNew && gristReady) saveTaskToGrist();
        renderPanel();
    }
}

/**
 * Demande un choix dans une modale du widget. Un dialogue du navigateur s'ouvre au nom du domaine
 * qui sert le widget, au milieu d'une page qui n'est pas la sienne, et n'offre que deux réponses,
 * dont un « Annuler » auquel il fallait accrocher une action. Chaque bouton nomme ici son effet.
 * `choix` : [{ libelle, valeur, danger }]. Rend la valeur choisie, null si la modale est abandonnée.
 */
function demanderChoix(titre, message, choix) {
    return new Promise((resolve) => {
        const modale = document.getElementById('modaleChoix');
        modale.querySelector('.modale-titre').textContent = titre;
        modale.querySelector('.modale-texte').textContent = message;
        const actions = modale.querySelector('.modale-actions');
        actions.innerHTML = '';
        const fermer = (valeur) => {
            modale.classList.remove('visible');
            document.removeEventListener('keydown', surTouche, true);
            modale.onclick = null;
            resolve(valeur);
        };
        const surTouche = (e) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();   // sans quoi la touche fermerait aussi le volet derrière
            fermer(null);
        };
        for (const c of choix) {
            const bouton = document.createElement('button');
            bouton.className = 'modale-btn' + (c.danger ? ' danger' : '');
            bouton.textContent = c.libelle;
            bouton.onclick = () => fermer(c.valeur);
            actions.appendChild(bouton);
        }
        modale.onclick = (e) => { if (e.target === modale) fermer(null); };
        modale.classList.add('visible');
        document.addEventListener('keydown', surTouche, true);
        const premier = actions.querySelector('button');
        if (premier) premier.focus();
    });
}

function showDeleteConfirm() { document.getElementById('deleteConfirm').classList.add('visible'); }
function hideDeleteConfirm() { document.getElementById('deleteConfirm').classList.remove('visible'); }

// ═══════════════════════════════════════════════════════════════════════
// SAVE OPERATIONS
// ═══════════════════════════════════════════════════════════════════════
async function saveTaskToGrist() {
    const data = panelState.editData;
    if (!data || panelState.isNew || !gristReady) return;
    if (data.dateDebut && data.dateEcheance && data.dateDebut > data.dateEcheance) {
        showToast('La date de début ne peut pas dépasser la date de fin', 'error');
        return;
    }
    if (panelState.estChantier) { await saveChantierToGrist(data); return; }

    const record = seulementModifies(recordDeTache(data));
    if (!Object.keys(record).length) return;
    const actions = [['UpdateRecord', 'Tasks', panelState.taskId, pruneTaskRecord(Object.assign({}, record))]];
    const suiveuses = 'chantier' in record
        ? getAllDescendants(panelState.taskId).filter(t => !estChantier(t) && (t.chantier || null) !== (record.chantier || null))
        : [];
    for (const t of suiveuses) actions.push(['UpdateRecord', 'Tasks', t.id, pruneTaskRecord({ chantier: record.chantier || null })]);
    try {
        await grist.docApi.applyUserActions(actions);
        retenirEcrit(record);
        showSaveIndicator();
        const idx = tasks.findIndex(t => t.id === panelState.taskId);
        if (idx !== -1) tasks[idx] = { ...tasks[idx], ...record };
        for (const t of suiveuses) t.chantier = record.chantier || null;
    } catch (e) {
        console.error(e);
        showToast('Erreur sauvegarde', 'error');
    }
}

// Ce que le volet a lu à l'ouverture : seuls les champs qui s'en écartent partent en base, pour ne
// pas écraser ce qu'une autre personne a saisi entre-temps sur la même ligne.
function referenceDuVolet() {
    const data = panelState.editData;
    if (!data) return null;
    return panelState.estChantier ? brutDeChantier(data) : recordDeTache(data);
}
function seulementModifies(record) {
    const reference = panelState.reference;
    if (!reference) return record;
    const modifies = {};
    for (const cle of Object.keys(record)) {
        if (JSON.stringify(record[cle]) !== JSON.stringify(reference[cle])) modifies[cle] = record[cle];
    }
    return modifies;
}
function retenirEcrit(record) {
    if (panelState.reference) Object.assign(panelState.reference, record);
}

function recordDeTache(data) {
    return {
        titre: data.titre, description: data.description, type: data.type, priorite: data.priorite,
        statut: data.statut, progression: data.progression, dateDebut: data.dateDebut, dateEcheance: data.dateEcheance,
        projet: data.projet, assignees: toGristRefList(data.assignees), dependDe: toGristRefList(data.dependDe),
        dependDebutDe: toGristRefList(data.dependDebutDe),
        tags: toGristChoiceList(data.tags), estimationH: data.estimationH, tempsPasse: data.tempsPasse,
        subtasks: subtasksToJson(data.subtasks), couleur: data.couleur || null,
        parentTask: data.parentTask || null, chantier: data.chantier || null, Responsable: data.Responsable || null,
        charges: TF.chargesToJson((data.charges || []).filter(c => data.assignees.includes(c.teamId))), dateCloture: data.dateCloture || null
    };
}

// Enregistre un chantier dans sa propre table. L'identifiant affiché est décalé de ID_CHANTIER :
// seul l'identifiant réel part dans l'écriture. Les contributeurs remontent des tâches et ne sont
// pas écrits : le volet réécrirait la colonne avec la remontée à chaque enregistrement.
async function saveChantierToGrist(data) {
    const idChantier = panelState.taskId - ID_CHANTIER;
    if (idChantier <= 0) return;
    const colDebut = colonneDateChantier('debut');
    const colFin = colonneDateChantier('fin');
    const modifies = seulementModifies(brutDeChantier(data));
    const record = pruneChantierRecord(Object.assign({}, modifies));
    if (!Object.keys(record).length) return;
    // La ligne locale ne reprend que ce qui est réellement parti : une colonne élaguée n'a pas été
    // enregistrée, l'afficher comme telle ferait mentir le graphique jusqu'au rechargement.
    const local = {};
    if ('Nom_du_chantier' in record) local.titre = record.Nom_du_chantier;
    if ('Description' in record) local.description = record.Description;
    if ('Responsable' in record) local.Responsable = record.Responsable;
    if ('tags' in record) local.tags = record.tags;
    if ('Projets' in record) {
        local.projets = getRefListArray(record.Projets);
        local.projet = local.projets.length ? local.projets[0] : 0;
    }
    if (colDebut in record) local.dateDebut = record[colDebut];
    if (colFin in record) local.dateEcheance = record[colFin];
    try {
        await grist.docApi.applyUserActions([['UpdateRecord', 'Chantiers', idChantier, record]]);
        retenirEcrit(modifies);
        showSaveIndicator();
        const idx = tasks.findIndex(t => t.id === panelState.taskId);
        if (idx !== -1) tasks[idx] = Object.assign({}, tasks[idx], local);
    } catch (e) {
        console.error('Enregistrement du chantier refusé', e, record);
        showToast('Erreur sauvegarde : ' + messageErreur(e), 'error');
    }
}

function brutDeChantier(data) {
    const brut = { Nom_du_chantier: data.titre, Description: data.description, Responsable: data.Responsable || null };
    brut[colonneDateChantier('debut')] = data.dateDebut || null;
    brut[colonneDateChantier('fin')] = data.dateEcheance || null;
    brut.Projets = toGristRefList(data.projets);
    brut.tags = toGristChoiceList(data.tags);
    return brut;
}

// Plusieurs tâches se ressemblent souvent : la copie reprend tout le contenu de l'originale, y
// compris son rattachement, et s'ouvre aussitôt pour être renommée. Les sous-tâches ne suivent
// pas : dupliquer une branche entière serait rarement l'intention.
async function dupliquerTache() {
    const source = tasks.find(t => t.id === panelState.taskId);
    if (!source || estChantier(source) || !gristReady) return;
    if (panelState.dirty) await saveTaskToGrist();

    const record = pruneTaskRecord({
        titre: (source.titre || '') + ' (copie)', description: source.description || '',
        type: source.type || 'tache', priorite: source.priorite, statut: source.statut,
        progression: source.progression || 0, dateDebut: source.dateDebut, dateEcheance: source.dateEcheance,
        projet: source.projet || null, assignees: toGristRefList(getAssigneesArray(source)),
        dependDe: toGristRefList(getRefListArray(source.dependDe)), dependDebutDe: toGristRefList(getStartDependsOnArray(source)), tags: source.tags || null,
        estimationH: source.estimationH, tempsPasse: source.tempsPasse,
        subtasks: source.subtasks || '', couleur: source.couleur || null,
        parentTask: source.parentTask, chantier: source.chantier || null,
        charges: source.charges || '', dateCloture: null
    });

    try {
        const res = await grist.docApi.applyUserActions([['AddRecord', 'Tasks', null, record]]);
        const nouvelId = Array.isArray(res && res.retValues) ? res.retValues[0] : null;
        await loadAllData();
        if (nouvelId) openTaskPanel(nouvelId);
        showToast('Tâche dupliquée', 'success');
    } catch (e) {
        console.error(e);
        showToast('Erreur duplication', 'error');
    }
}

async function createTask() {
    const data = panelState.editData;
    if (!data || !data.titre || !data.titre.trim()) {
        showToast('Titre requis', 'error');
        return;
    }
    if (data.dateDebut && data.dateEcheance && data.dateDebut > data.dateEcheance) {
        showToast('La date de début ne peut pas dépasser la date de fin', 'error');
        return;
    }

    const record = {
        titre: data.titre, description: data.description || '', type: data.type || 'tache',
        priorite: data.priorite || '3', statut: data.statut || 'todo', progression: data.progression || 0,
        dateDebut: data.dateDebut, dateEcheance: data.dateEcheance, projet: data.projet,
        assignees: toGristRefList(data.assignees), dependDe: toGristRefList(data.dependDe),
        dependDebutDe: toGristRefList(data.dependDebutDe),
        tags: toGristChoiceList(data.tags), estimationH: data.estimationH, tempsPasse: data.tempsPasse,
        subtasks: subtasksToJson(data.subtasks), couleur: data.couleur || null,
        parentTask: data.parentTask || null, chantier: data.chantier || null,
        Responsable: data.Responsable || null,
        charges: TF.chargesToJson((data.charges || []).filter(c => data.assignees.includes(c.teamId))), dateCloture: data.dateCloture || null
    };

    if (gristReady) {
        try {
            await grist.docApi.applyUserActions([['AddRecord', 'Tasks', null, pruneTaskRecord(record)]]);
            showToast('Tâche créée', 'success');
            closePanel();
            await loadAllData();
        } catch (e) {
            console.error(e);
            showToast('Erreur création', 'error');
        }
    } else {
        record.id = Date.now();
        tasks.push(record);
        sortTasks();
        showToast('Tâche créée', 'success');
        closePanel();
        render();
    }
}

// Un chantier vit dans sa propre table, sous son identifiant réel : le volet en affiche un décalé
// de ID_CHANTIER. Ses tâches lui survivent et perdent seulement leur rattachement.
async function supprimerChantier() {
    const idChantier = panelState.taskId - ID_CHANTIER;
    if (idChantier <= 0) return;
    const rattachees = tasks.filter(t => !estChantier(t) && t.chantier === idChantier);
    if (!gristReady) {
        for (const t of rattachees) { t.chantier = null; t.parentTask = null; }
        tasks = tasks.filter(t => t.id !== panelState.taskId);
        showToast('Chantier supprimé', 'success');
        closePanel(); render();
        return;
    }
    const detachements = rattachees
        .map(t => ['UpdateRecord', 'Tasks', t.id, pruneTaskRecord({ chantier: null })])
        .filter(a => Object.keys(a[3]).length);
    try {
        await grist.docApi.applyUserActions(detachements.concat([['RemoveRecord', 'Chantiers', idChantier]]));
        showToast('Chantier supprimé', 'success');
        closePanel();
        await loadAllData();
    } catch (e) {
        console.error('Suppression du chantier refusée', e);
        showToast('Erreur suppression : ' + messageErreur(e), 'error');
    }
}

async function confirmDelete() {
    if (panelState.isNew || !panelState.taskId) return;
    if (panelState.estChantier) { await supprimerChantier(); return; }

    // WBS-05: si la tâche a des descendants, demander cascade ou détachement
    const descendants = getAllDescendants(panelState.taskId);
    let ids = [panelState.taskId];
    if (descendants.length) {
        const pluriel = descendants.length > 1;
        const choix = await demanderChoix(
            'Cette tâche contient ' + descendants.length + ' sous-tâche' + (pluriel ? 's' : ''),
            'Supprimer la tâche seule laisse ' + (pluriel ? 'ses sous-tâches' : 'sa sous-tâche') + ' dans le document, sans parent.',
            [
                { libelle: 'Annuler', valeur: null },
                { libelle: pluriel ? 'Détacher les sous-tâches' : 'Détacher la sous-tâche', valeur: 'detacher' },
                { libelle: 'Tout supprimer', valeur: 'cascade', danger: true }
            ]);
        if (!choix) { hideDeleteConfirm(); return; }
        if (choix === 'cascade') ids = [panelState.taskId, ...descendants.map(d => d.id)];
        else {
            // Détacher : mettre parentTask=null sur les enfants directs, puis delete le parent
            const directKids = getChildren(panelState.taskId);
            if (gristReady) {
                try {
                    const detachActions = directKids.map(k => ['UpdateRecord', 'Tasks', k.id, { parentTask: null }]);
                    await grist.docApi.applyUserActions([...detachActions, ['RemoveRecord', 'Tasks', panelState.taskId]]);
                    showToast('Supprimée (enfants détachés)', 'success');
                    closePanel(); await loadAllData();
                } catch (e) { showToast('Erreur suppression', 'error'); }
            }
            return;
        }
    }

    if (gristReady) {
        try {
            const actions = ids.map(id => ['RemoveRecord', 'Tasks', id]);
            await grist.docApi.applyUserActions(actions);
            showToast(ids.length > 1 ? `${ids.length} tâches supprimées` : 'Supprimée', 'success');
            closePanel();
            await loadAllData();
        } catch (e) {
            console.error(e);
            showToast('Erreur suppression', 'error');
        }
    } else {
        tasks = tasks.filter(t => !ids.includes(t.id));
        showToast('Supprimée', 'success');
        closePanel();
        render();
    }
}

// ═══════════════════════════════════════════════════════════════════════
// DRAG & DROP
// ═══════════════════════════════════════════════════════════════════════
function startDrag(e, bar, type) {
    const id = parseInt(bar.dataset.id);
    const task = tasks.find(t => t.id === id);
    if (!task || estChantier(task)) return;
    if (isJalon(task) && type !== 'move') return;

    // WBS-02: parent autorisé uniquement pour 'move' (resize bloqué car ajusté auto)
    const isParent = hasChildren(task);
    if (isParent && type !== 'move') return;

    e.preventDefault();
    e.stopPropagation();

    // Capturer les descendants pour drag en bloc du parent
    const descendants = isParent ? getAllDescendants(id).map(d => ({
        id: d.id,
        originalStart: gristToDate(d.dateDebut),
        originalEnd: gristToDate(d.dateEcheance)
    })).filter(d => d.originalStart && d.originalEnd) : [];

    dragState = {
        active: true, type: type, taskId: id, startX: e.clientX,
        originalLeft: parseFloat(bar.style.left), originalWidth: parseFloat(bar.style.width),
        originalStart: gristToDate(task.dateDebut), originalEnd: gristToDate(task.dateEcheance),
        descendants: descendants, deplace: false
    };

    bar.style.zIndex = '100';
    bar.style.opacity = '0.8';

    document.addEventListener('mousemove', onDrag);
    document.addEventListener('mouseup', endDrag);
}

function onDrag(e) {
    if (!dragState.active) return;

    const pxPerDay = effectivePxPerDay;
    const dx = e.clientX - dragState.startX;
    const daysDelta = Math.round(dx / pxPerDay);
    const bar = document.querySelector('.gantt-bar[data-id="' + dragState.taskId + '"], .gantt-milestone[data-id="' + dragState.taskId + '"]');
    if (!bar) return;

    if (dragState.type === 'move') {
        bar.style.left = (dragState.originalLeft + daysDelta * pxPerDay) + 'px';
    } else if (dragState.type === 'resize-right') {
        const newWidth = Math.max(dragState.originalWidth + daysDelta * pxPerDay, pxPerDay);
        bar.style.width = newWidth + 'px';
    } else if (dragState.type === 'resize-left') {
        const newLeft = dragState.originalLeft + daysDelta * pxPerDay;
        const newWidth = dragState.originalWidth - daysDelta * pxPerDay;
        if (newWidth >= pxPerDay) {
            bar.style.left = newLeft + 'px';
            bar.style.width = newWidth + 'px';
        }
    }
}

async function endDrag(e) {
    document.removeEventListener('mousemove', onDrag);
    document.removeEventListener('mouseup', endDrag);

    if (!dragState.active) return;

    const bar = document.querySelector('.gantt-bar[data-id="' + dragState.taskId + '"], .gantt-milestone[data-id="' + dragState.taskId + '"]');
    if (bar) { bar.style.zIndex = ''; bar.style.opacity = ''; }

    const task = tasks.find(t => t.id === dragState.taskId);
    if (!task) { dragState.active = false; return; }

    const pxPerDay = effectivePxPerDay;
    const dx = e.clientX - dragState.startX;
    const daysDelta = Math.round(dx / pxPerDay);

    // Renseigne avant tout await : le 'click' que le navigateur emet juste apres ce
    // 'mouseup' consulte ce drapeau pour distinguer un geste de redimensionnement
    // d'un simple clic sur la poignee.
    dragState.deplace = daysDelta !== 0;

    let newStart = dragState.originalStart, newEnd = dragState.originalEnd;
    if (dragState.type === 'move') { newStart = addDays(dragState.originalStart, daysDelta); newEnd = addDays(dragState.originalEnd, daysDelta); }
    else if (dragState.type === 'resize-right') newEnd = addDays(dragState.originalEnd, daysDelta);
    else if (dragState.type === 'resize-left') newStart = addDays(dragState.originalStart, daysDelta);

    task.dateDebut = dateToGrist(newStart);
    task.dateEcheance = dateToGrist(newEnd);

    // WBS-02: drag parent en bloc — décaler les descendants du même daysDelta (move uniquement)
    const childUpdates = [];
    if (dragState.type === 'move' && dragState.descendants && dragState.descendants.length) {
        for (const d of dragState.descendants) {
            const newS = addDays(d.originalStart, daysDelta);
            const newE = addDays(d.originalEnd, daysDelta);
            const child = tasks.find(x => x.id === d.id);
            if (child) { child.dateDebut = dateToGrist(newS); child.dateEcheance = dateToGrist(newE); }
            childUpdates.push({ id: d.id, dateDebut: dateToGrist(newS), dateEcheance: dateToGrist(newE) });
        }
    }

    // GANTT-06: Propager les changements aux tâches dépendantes
    const cascadeUpdates = propagateDependencyDates(task.id);

    if (gristReady) {
        try {
            const actions = [['UpdateRecord', 'Tasks', task.id, { dateDebut: task.dateDebut, dateEcheance: task.dateEcheance }]];
            childUpdates.forEach(u => actions.push(['UpdateRecord', 'Tasks', u.id, { dateDebut: u.dateDebut, dateEcheance: u.dateEcheance }]));
            cascadeUpdates.forEach(u => actions.push(['UpdateRecord', 'Tasks', u.id, { dateDebut: u.dateDebut, dateEcheance: u.dateEcheance }]));
            await grist.docApi.applyUserActions(actions);

            const extras = childUpdates.length + cascadeUpdates.length;
            showToast(extras > 0 ? `Dates mises à jour (+${extras} tâches liées)` : 'Dates mises à jour', 'success');
        } catch (err) { showToast('Erreur de mise à jour', 'error'); }
    }

    dragState.active = false;
    render();
}

// ═══════════════════════════════════════════════════════════════════════
// GRIST INTEGRATION
// ═══════════════════════════════════════════════════════════════════════
function convert(data) {
    if (!data || Array.isArray(data)) return data || [];
    const cols = Object.keys(data);
    if (!cols.length) return [];
    const n = data[cols[0]]?.length || 0;
    const r = [];
    for (let i = 0; i < n; i++) { const rec = {}; cols.forEach(c => rec[c] = data[c][i]); r.push(rec); }
    return r;
}

const TASKFLOW_SCHEMA = {
    Team: [{ id: 'nom', type: 'Text' }, { id: 'email', type: 'Text' }, { id: 'avatar', type: 'Text' }, { id: 'role', type: 'Choice' }, { id: 'actif', type: 'Bool' }, { id: 'couleur', type: 'Text' }],  // TEAM-01 (capaciteHebdo/indispos creees a la demande par le widget Plan)
    Projects: [{ id: 'nom', type: 'Text' }, { id: 'couleur', type: 'Text' }, { id: 'dateDebut', type: 'Date' }, { id: 'dateFin', type: 'Date' }, { id: 'responsable', type: 'Ref:Team' }, { id: 'actif', type: 'Bool' }],
    Tasks: [{ id: 'titre', type: 'Text' }, { id: 'description', type: 'Text' }, { id: 'dateDebut', type: 'Date' }, { id: 'dateEcheance', type: 'Date' }, { id: 'priorite', type: 'Choice' }, { id: 'statut', type: 'Choice' }, { id: 'progression', type: 'Numeric' }, { id: 'projet', type: 'Ref:Projects' }, { id: 'assignees', type: 'RefList:Team' }, { id: 'type', type: 'Choice' }, { id: 'dependDe', type: 'RefList:Tasks' }, { id: 'tags', type: 'ChoiceList' }, { id: 'estimationH', type: 'Numeric' }, { id: 'tempsPasse', type: 'Numeric' }, { id: 'couleur', type: 'Text' }, { id: 'subtasks', type: 'Text' }, { id: 'parentTask', type: 'Ref:Tasks' }]
};

async function ensureSchema() {
    let created = 0, added = 0;
    const tablesCreated = [];
    const prefetched = {};  // données lues ici pour la vérif, réutilisables par loadAllData si le schéma n'a pas bougé

    const tables = Object.entries(TASKFLOW_SCHEMA);
    const metaInitiale = TF.fetchSchemaMeta(grist).catch(() => null);
    const lues = await Promise.all(tables.map(([tableName]) =>
        grist.docApi.fetchTable(tableName).then(raw => ({ raw: raw }), () => null)));
    for (const [rang, [tableName, columns]] of tables.entries()) {
        const raw = lues[rang] && lues[rang].raw;
        const tableExists = !!lues[rang];
        if (!tableExists) { try { await grist.docApi.applyUserActions([['AddTable', tableName, columns.map(c => ({ id: c.id, type: c.type }))]]); tablesCreated.push(tableName); created++; continue; } catch (e2) { continue; } }
        if (tableExists) { prefetched[tableName] = raw; const existingCols = Object.keys(raw).filter(c => c !== 'id' && c !== 'manualSort'); const missing = columns.filter(c => !existingCols.includes(c.id)); for (const col of missing) { try { await grist.docApi.applyUserActions([['AddColumn', tableName, col.id, { type: col.type }]]); added++; } catch (e) {} } }
    }
    if (tablesCreated.includes('Tasks')) await seedData();
    // Métadonnées lues avec les tables, relues seulement si le schéma vient de changer.
    schemaMeta = (created || added) ? await TF.fetchSchemaMeta(grist) : (await metaInitiale) || await TF.fetchSchemaMeta(grist);
    await TF.seedStatusChoices(grist, 'Tasks', 'statut', TF.DEFAULT_STATUSES, schemaMeta);
    await TF.ensureUntiedLabels(grist, Object.fromEntries(Object.entries(TASKFLOW_SCHEMA).map(([t, cols]) => [t, cols.map(c => c.id)])), schemaMeta);
    await TF.setRefDisplayColumns(grist, [
        { table: 'Tasks', column: 'projet', visibleColId: 'nom' },
        { table: 'Tasks', column: 'assignees', visibleColId: 'nom' },
        { table: 'Tasks', column: 'dependDe', visibleColId: 'titre' },
        // parentTask ne prend 'titre' que s'il désigne bien une tâche : sur un document où il pointe
        // Chantiers, ce serait une colonne d'affichage inexistante.
        ...(parentTaskEstHierarchie() ? [{ table: 'Tasks', column: 'parentTask', visibleColId: 'titre' }] : []),
        { table: 'Projects', column: 'responsable', visibleColId: 'nom' }
    ], schemaMeta);
    if (created > 0 || added > 0) showToast('Schema initialisé (' + created + ' tables, ' + added + ' colonnes)', 'success');
    // Réutilisable seulement si le schéma n'a rien changé (sinon les données lues sont périmées).
    return (created === 0 && added === 0) ? prefetched : null;
}

async function seedData() {
    const today = new Date();
    const day = (d) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + d).getTime() / 1000;
    try {
        await grist.docApi.applyUserActions([
            ['AddRecord', 'Team', null, { nom: 'Alice Martin', email: 'alice@cerema.fr', role: 'Chef de projet', actif: true }],
            ['AddRecord', 'Team', null, { nom: 'Bob Durant', email: 'bob@cerema.fr', role: 'Développeur', actif: true }],
            ['AddRecord', 'Team', null, { nom: 'Claire Bernard', email: 'claire@cerema.fr', role: 'Designer', actif: true }]
        ]);
        await grist.docApi.applyUserActions([
            ['AddRecord', 'Projects', null, { nom: 'Refonte Portail', couleur: '#4f46e5', dateDebut: day(-15), dateFin: day(45), responsable: 1, actif: true }],
            ['AddRecord', 'Projects', null, { nom: 'App Mobile', couleur: '#10b981', dateDebut: day(-5), dateFin: day(60), responsable: 2, actif: true }]
        ]);
        const res = await grist.docApi.applyUserActions([
            ['AddRecord', 'Tasks', null, { titre: 'Cahier des charges', dateDebut: day(-15), dateEcheance: day(-8), priorite: '1', statut: 'done', progression: 100, projet: 1, type: 'tache', assignees: ['L', 1] }],
            ['AddRecord', 'Tasks', null, { titre: 'Maquettes UI/UX', dateDebut: day(-10), dateEcheance: day(-2), priorite: '2', statut: 'done', progression: 100, projet: 1, type: 'tache', assignees: ['L', 3] }],
            ['AddRecord', 'Tasks', null, { titre: 'Développement frontend', dateDebut: day(-3), dateEcheance: day(12), priorite: '1', statut: 'inprogress', progression: 35, projet: 1, type: 'tache', assignees: ['L', 2, 3], dependDe: ['L', 2] }],
            ['AddRecord', 'Tasks', null, { titre: 'Validation design', dateDebut: day(-2), dateEcheance: day(-2), priorite: '2', statut: 'done', progression: 100, projet: 1, type: 'jalon' }],
            ['AddRecord', 'Tasks', null, { titre: 'API backend', dateDebut: day(-5), dateEcheance: day(10), priorite: '1', statut: 'inprogress', progression: 55, projet: 1, type: 'tache', assignees: ['L', 2] }],
            ['AddRecord', 'Tasks', null, { titre: 'Proto mobile v1', dateDebut: day(1), dateEcheance: day(20), priorite: '2', statut: 'todo', progression: 0, projet: 2, type: 'tache', assignees: ['L', 2] }],
            ['AddRecord', 'Tasks', null, { titre: 'Livraison MVP', dateDebut: day(28), dateEcheance: day(28), priorite: '1', statut: 'todo', progression: 0, projet: 1, type: 'jalon', dependDe: ['L', 3, 5] }]
        ]);
        // WBS-01: exemple hiérarchique — 3 sous-tâches de "API backend" (id=5)
        const apiBackendId = Array.isArray(res?.retValues) ? res.retValues[4] : 5;
        await grist.docApi.applyUserActions([
            ['AddRecord', 'Tasks', null, { titre: 'Modèle de données', dateDebut: day(-5), dateEcheance: day(-1), priorite: '1', statut: 'done', progression: 100, projet: 1, type: 'tache', assignees: ['L', 2], estimationH: 12, tempsPasse: 12, parentTask: apiBackendId }],
            ['AddRecord', 'Tasks', null, { titre: 'Routes /users /auth', dateDebut: day(0), dateEcheance: day(5), priorite: '1', statut: 'inprogress', progression: 60, projet: 1, type: 'tache', assignees: ['L', 2], estimationH: 16, tempsPasse: 10, parentTask: apiBackendId }],
            ['AddRecord', 'Tasks', null, { titre: 'Tests unitaires API', dateDebut: day(6), dateEcheance: day(10), priorite: '2', statut: 'todo', progression: 0, projet: 1, type: 'tache', assignees: ['L', 2], estimationH: 8, parentTask: apiBackendId }]
        ]);
    } catch (e) { console.log('Seed error:', e); }
}

// Une table déclarée dans le document mais refusée à la lecture, c'est un problème de droits :
// l'écran est alors le même que celui d'une erreur de structure, et rien ne le disait.
let tablesRefusees = new Set();

// Demander une table que le document ne porte pas fait journaliser une erreur par le bac à sable de
// Grist, avant même que notre garde ne la voie : une ligne rouge à chaque ouverture, dans la console
// où l'on cherche les vrais problèmes.
const tableDeclaree = (nom) => !schemaMeta || (schemaMeta.tables || []).some(t => t.tableId === nom);

function noterRefus(nom) {
    const declaree = schemaMeta && (schemaMeta.tables || []).some(t => t.tableId === nom);
    if (declaree) tablesRefusees.add(nom);
}

function signalerTablesRefusees() {
    const bandeau = document.getElementById('alerteTables');
    if (!bandeau) return;
    if (!tablesRefusees.size) { bandeau.hidden = true; return; }
    const noms = Array.from(tablesRefusees).join(', ');
    console.warn('[gantt] tables illisibles :', noms);
    bandeau.textContent = 'Lecture refusée sur : ' + noms + '. Le Gantt est incomplet, vérifiez vos accès à ces tables.';
    bandeau.hidden = false;
}

// Une table du document, ou null : absente du schéma elle n'est pas demandée, refusée elle est
// notée pour le bandeau. Jamais d'exception, l'appelant décide de ce qu'il fait du vide.
async function lireTable(nom) {
    if (!tableDeclaree(nom)) return null;
    try { return await grist.docApi.fetchTable(nom); } catch (e) { noterRefus(nom); return null; }
}

// Dernières lectures brutes : une notification ne relit que Tasks, et une relecture identique à la
// précédente n'a rien à redessiner.
let lecturesBrutes = null;
let signatureLue = null;

async function loadAllData(prefetched, seulementTasks) {
    tablesRefusees = new Set();
    // Les cinq lectures partent ensemble : enchaînées, elles coûtaient autant d'allers-retours au
    // chargement comme à chaque retour sur le widget, pour des tables qui ne dépendent pas les unes
    // des autres. `prefetched` porte ce qu'ensureSchema a déjà lu à l'ouverture.
    const deja = Object.assign({}, seulementTasks ? lecturesBrutes : null, prefetched);
    const [brutTasks, brutTeam, brutProjects, brutCategories, brutChantiers] = await Promise.all([
        deja.Tasks || lireTable('Tasks'),
        deja.Team || lireTable('Team'),
        deja.Projects || lireTable('Projects'),
        'Categorie_de_projet' in deja ? deja.Categorie_de_projet : lireTable('Categorie_de_projet'),
        // Le rattachement se lit sur le type d'une colonne de Tasks : sans lui, la table des
        // chantiers n'a pas à être demandée.
        'Chantiers' in deja ? deja.Chantiers : (colonneChantier() ? lireTable('Chantiers') : null)
    ]);
    const signature = JSON.stringify([brutTasks, brutTeam, brutProjects, brutCategories, brutChantiers]);
    if (gristReady && signature === signatureLue) return;
    signatureLue = signature;
    lecturesBrutes = { Team: brutTeam, Projects: brutProjects, Categorie_de_projet: brutCategories, Chantiers: brutChantiers };
    TASK_COLS = new Set(Object.keys(brutTasks || {}));
    tasks = convert(brutTasks);
    team = convert(brutTeam);
    projects = convert(brutProjects);
    // Categorie du sujet de niveau 1 (Projet / Produit / Offre de service), affichee en badge sur
    // le bandeau. Table absente sur un document qui ne la porte pas : le bandeau garde le nom seul.
    categoriesProjet = convert(brutCategories);
    gristReady = true;
    tachesLues = true;
    fusionnerChantiers(brutChantiers);
    entretenirOptionResponsable();
    rebuildChildrenCache();
    sortTasks();
    try { statusCfg = await TF.loadStatusConfig(grist, 'Tasks', 'statut', tasks.map(t => t && t.statut), schemaMeta); } catch (e) {}
    updateFilterMenus();
    signalerTablesRefusees();
    render();
}

async function initGrist() {
    // Phase 1 : tenter grist.ready — si Grist absent, basculer en démo
    try {
        await grist.ready({ requiredAccess: 'full' });
        gristPresent = true;
    } catch (e) {
        console.log('Grist unavailable, using demo:', e);
        useDemoMode();
        return;
    }
    // Phase 2 : ici on est dans Grist. Toute erreur est logguée mais ne bascule PAS en démo.
    const nomDuDocument = grist.docApi.getDocName().catch(() => null);
    let prefetched = null;
    try {
        prefetched = await ensureSchema();
    } catch (e) {
        console.error('ensureSchema error (continuing):', e);
        showToast('Schéma: ' + (e?.message || e), 'error');
    }
    filterDocId = (await nomDuDocument) || filterDocId;
    hydrateFilters();
    hydraterDependances();
    try {
        await loadAllData(prefetched);
    } catch (e) {
        console.error('loadAllData error (continuing):', e);
        showToast('Chargement: ' + (e?.message || e), 'error');
    }
    try {
        grist.onRecords(async () => await loadAllData(null, true));
        grist.onRecord((rec) => {
            if (rec?.id && rec.id !== selectedTaskId) {
                selectedTaskId = rec.id;
                let cur = tasks.find(t => t.id === rec.id), guard = 0;
                while (cur?.parentTask && guard++ < 64) {
                    expandedTasks.add(cur.parentTask);
                    cur = tasks.find(t => t.id === cur.parentTask);
                }
                render();
            }
        });
        let filtersBootstrapConsumed = false;
        grist.onOptions((options, interaction) => {
            if (options?.filters && interaction?.source !== 'self') {
                // Le premier onOptions rejoue les options du store de section : on l'ignore, localStorage fait foi.
                if (!filtersBootstrapConsumed) { filtersBootstrapConsumed = true; return; }
                const f = options.filters;
                filters.project = Array.isArray(f.project) ? f.project : [];
                filters.domaine = Array.isArray(f.domaine) ? f.domaine : [];
                filters.responsable = Array.isArray(f.responsable) ? f.responsable : [];
                filters.contributeur = Array.isArray(f.contributeur) ? f.contributeur : [];
                filters.tag = Array.isArray(f.tag) ? f.tag : [];
                persistFilters();
                deplierVersLesResultats();
                updateFilterMenus();
                render();
            }
        });
        window.addEventListener('storage', (e) => {
            if (e.key === filterStorageKey()) { hydrateFilters(); updateFilterMenus(); render(); }
        });
    } catch (e) {
        console.error('Grist listeners error:', e);
    }
}

function useDemoMode() {
    document.body.insertAdjacentHTML('beforeend', '<div class="demo-badge">Démo</div>');

    team = [
        { id: 1, nom: 'Alice Martin', actif: true, couleur: '#4f46e5' },
        { id: 2, nom: 'Bob Durant', actif: true, couleur: '#10b981' },
        { id: 3, nom: 'Claire Bernard', actif: true, couleur: '#f59e0b' }
    ];
    projects = [
        { id: 1, nom: 'Refonte Portail', couleur: '#4f46e5', actif: true },
        { id: 2, nom: 'App Mobile', couleur: '#10b981', actif: true },
        { id: 3, nom: 'API v2', couleur: '#f59e0b', actif: true }
    ];

    const today = new Date();
    const day = (d) => dateToGrist(new Date(today.getFullYear(), today.getMonth(), today.getDate() + d));

    tasks = [
        { id: 1, titre: 'Analyse besoins', priorite: '1', projet: 1, dateDebut: day(-10), dateEcheance: day(-5), progression: 100, statut: 'done', type: 'tache', assignees: ['L', 1], tags: ['L', 'documentation'] },
        { id: 2, titre: 'Dev Backend', priorite: '1', projet: 1, dateDebut: day(-4), dateEcheance: day(2), progression: 60, statut: 'inprogress', type: 'tache', dependDe: ['L', 1], assignees: ['L', 1, 2], estimationH: 32, tempsPasse: 12 },
        { id: 3, titre: 'Design UI', priorite: '2', projet: 2, dateDebut: day(-5), dateEcheance: day(1), progression: 80, statut: 'review', type: 'tache', assignees: ['L', 3] },
        { id: 4, titre: 'Livraison MVP', priorite: '1', projet: 1, dateDebut: day(15), dateEcheance: day(15), progression: 0, statut: 'todo', type: 'jalon', dependDe: ['L', 2], assignees: ['L', 1] },
        { id: 5, titre: 'Tests QA', priorite: '3', projet: 2, dateDebut: day(5), dateEcheance: day(12), progression: 0, statut: 'todo', type: 'tache', assignees: ['L', 2], tags: ['L', 'qa', 'tests'] },
        { id: 6, titre: 'Documentation', priorite: '4', projet: 3, dateDebut: day(-2), dateEcheance: day(-1), progression: 20, statut: 'inprogress', type: 'tache', assignees: ['L', 3] },
        { id: 7, titre: 'Correction bugs', priorite: '2', projet: 1, dateDebut: day(0), dateEcheance: day(3), progression: 10, statut: 'inprogress', type: 'tache', assignees: ['L', 2] },
        { id: 8, titre: 'Réunion client', priorite: '2', projet: 2, dateDebut: day(7), dateEcheance: day(7), progression: 0, statut: 'todo', type: 'reunion', assignees: ['L', 1, 3] },
        { id: 9, titre: 'Migration DB', priorite: '1', projet: 3, dateDebut: day(-3), dateEcheance: day(0), progression: 90, statut: 'review', type: 'tache', assignees: ['L', 1] },
        { id: 10, titre: 'Formation équipe', priorite: '3', projet: 1, dateDebut: day(10), dateEcheance: day(14), progression: 0, statut: 'todo', type: 'reunion', assignees: ['L', 2, 3] },
        // WBS-01: exemple hiérarchique — 3 enfants de "Dev Backend" (id=2)
        { id: 11, titre: 'Modèle de données', priorite: '1', projet: 1, dateDebut: day(-4), dateEcheance: day(-1), progression: 100, statut: 'done', type: 'tache', assignees: ['L', 2], estimationH: 12, tempsPasse: 12, parentTask: 2 },
        { id: 12, titre: 'Routes /users /auth', priorite: '1', projet: 1, dateDebut: day(0), dateEcheance: day(5), progression: 60, statut: 'inprogress', type: 'tache', assignees: ['L', 2], estimationH: 16, tempsPasse: 10, parentTask: 2 },
        { id: 13, titre: 'Tests unitaires API', priorite: '2', projet: 1, dateDebut: day(6), dateEcheance: day(10), progression: 0, statut: 'todo', type: 'tache', assignees: ['L', 2], estimationH: 8, parentTask: 2 }
    ];

    tachesLues = true;
    rebuildChildrenCache();
    sortTasks();
    hydrateFilters();
    updateFilterMenus();
    render();
}

// ═══════════════════════════════════════════════════════════════════════
// EVENT LISTENERS
// ═══════════════════════════════════════════════════════════════════════
// Report de render() pendant un geste souris : capture pour s'armer avant tout
// stopPropagation() pose par startDrag() sur le mousedown d'une barre ou d'une
// poignee de redimensionnement.
document.addEventListener('mousedown', () => {
    // Annule un desarmement encore en attente (mouseup precedent) : sans cela, un
    // mousedown survenant avant l'execution de ce setTimeout (fil occupe par un rendu
    // lourd) se ferait desarmer par erreur des que ce minuteur perime se declenche.
    if (timeoutDesarmement !== null) { clearTimeout(timeoutDesarmement); timeoutDesarmement = null; }
    gesteSourisEnCours = true;
}, true);
// Desarme le geste en cours et rejoue le rendu s'il a ete reporte.
function terminerGesteSouris() {
    gesteSourisEnCours = false;
    if (renduEnAttente) { renduEnAttente = false; render(); }
}
document.addEventListener('mouseup', () => {
    // Le navigateur emet 'click' juste apres 'mouseup' : le desarmement et le
    // rendu differe sont repousses d'un tour de boucle pour laisser ce 'click'
    // partir sur une cible encore attachee au DOM.
    timeoutDesarmement = setTimeout(() => { timeoutDesarmement = null; terminerGesteSouris(); }, 0);
}, true);
// Filet : si le relachement n'arrive jamais dans la page (curseur sorti de la
// fenetre, perte de focus de l'onglet), on ne reste pas bloque avec un rendu
// jamais rejoue.
window.addEventListener('blur', terminerGesteSouris);
document.addEventListener('mouseleave', terminerGesteSouris);
// Un glisser natif HTML5 (reordonnancement manuel de la liste des taches, Sortable.js)
// n'emet jamais de 'mouseup' : la sequence reelle est mousedown, dragstart, drop,
// dragend. Sans ce desarmement, gesteSourisEnCours resterait arme et tout render()
// ulterieur serait avale jusqu'au prochain clic. Desarmement immediat, sans le tour de
// boucle utilise pour le mouseup : aucun 'click' ne suit un glisser natif, il n'y a rien
// a laisser partir sur une cible encore attachee.
document.addEventListener('dragend', terminerGesteSouris, true);
document.addEventListener('drop', terminerGesteSouris, true);

// Grist ne notifie que la table du widget : une modification dans les effectifs, les projets ou les
// chantiers passe inaperçue, et la vue garde des couleurs ou des libellés périmés. On relit quand le
// widget reprend la main, ce qui couvre le geste réel : aller modifier la table, puis revenir.
// Le drapeau évite une seconde lecture à l'ouverture, où un 'focus' arrive sans qu'on ait rien perdu.
let mainPerdue = false;
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') mainPerdue = true;
    else relireSiLaMainRevient();
});
window.addEventListener('blur', () => { mainPerdue = true; });
window.addEventListener('focus', relireSiLaMainRevient);

function relireSiLaMainRevient() {
    if (!mainPerdue || !gristReady || gesteSourisEnCours) return;
    mainPerdue = false;
    loadAllData();
}

document.addEventListener('click', (e) => {
    // Fermer les menus dropdown
    if (!e.target.closest('.filter-dropdown')) {
        document.querySelectorAll('.filter-menu').forEach(m => m.classList.remove('open'));
    }
    if (!e.target.closest('.multi-select')) {
        document.querySelectorAll('.multi-select').forEach(s => s.classList.remove('open'));
    }
    // Fermer les pickers couleur (Projects / Team) si clic extérieur
    if (!e.target.closest('.color-picker-pop, .project-color-dot, .member-color-picker, .member-color-dot')) {
        document.querySelectorAll('.color-picker-pop, .member-color-picker').forEach(p => p.classList.remove('open'));
    }
    // GEN-01: Désélection si clic en dehors d'une barre, du panel ou des contrôles
    if (!e.target.closest('.gantt-bar, .gantt-milestone, .panel, .task-row, .toolbar, .filter-dropdown, .view-controls')) {
        if (selectedTaskId !== null && !panelState.open) {
            selectedTaskId = null;
            marquerSelection();
        }
    }
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && panelState.open) confirmClosePanel();
    if (panelState.open && !panelState.isNew && !e.target.matches('input, textarea, select')) {
        if (e.key === 'ArrowLeft') navigatePanelTask(-1);
        if (e.key === 'ArrowRight') navigatePanelTask(1);
    }
});

// ═══════════════════════════════════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════════════════════════════════
document.documentElement.style.setProperty('--cell-width', VIEW_CONFIG[currentView].cellWidth + 'px');
// Initialiser le bouton vue actif depuis localStorage
document.querySelectorAll('.view-controls .btn').forEach(b => b.classList.toggle('active', b.dataset.view === currentView));
// Synchroniser le <select> de tri avec sortMode restauré depuis localStorage
{ const s = document.getElementById('sortSelect'); if (s) s.value = sortMode; }
// Idem pour le <select> de couleur
{ const s = document.getElementById('colorSelect'); if (s) s.value = colorMode; }
restaurerLargeurs();
afficherVersion();
brancherPoignee('poigneeTaskList', 'taskList', 1);
brancherPoignee('poigneePanel', 'panel', -1);
// Export PDF : html2canvas et jsPDF sont servis avec le widget, le CDN ne sert que de secours.
const BIBLIOTHEQUES_PDF = [
    { global: 'html2canvas', sources: [
        { url: 'vendor/html2canvas.min.js' },
        { url: 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js', integrite: 'sha384-ZZ1pncU3bQe8y31yfZdMFdSpttDoPmOZg2wguVK9almUodir1PghgT0eY7Mrty8H' }
    ] },
    { global: 'jspdf', sources: [
        { url: 'vendor/jspdf.umd.min.js' },
        { url: 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/4.2.1/jspdf.umd.min.js', integrite: 'sha384-qovJwSBbRDPP5cEjCp8S0UP66wrvnjaa60XMOGzTNanrThcrGfXfnZkvgY8N1KT3' }
    ] }
];
const PAGE_PDF = { l: 297, h: 210, marge: 10, entete: 14, pied: 7 };
let exportEnCours = false;

function chargerScript(source) {
    return new Promise((resolu, echec) => {
        const s = document.createElement('script');
        s.src = source.url;
        if (source.integrite) { s.integrity = source.integrite; s.crossOrigin = 'anonymous'; }
        s.onload = resolu;
        s.onerror = () => { s.remove(); echec(new Error(source.url)); };
        document.head.appendChild(s);
    });
}

async function chargerBibliothequesPdf() {
    for (const b of BIBLIOTHEQUES_PDF) {
        if (window[b.global]) continue;
        for (const source of b.sources) {
            try { await chargerScript(source); } catch (e) { continue; }
            if (window[b.global]) break;
        }
        if (!window[b.global]) throw new Error('bibliothèques d\'export indisponibles');
    }
}

// Les variables de thème clair : le papier ne suit pas le mode sombre du navigateur.
function variablesClaires() {
    const declarations = [];
    for (const feuille of document.styleSheets) {
        let regles;
        try { regles = feuille.cssRules; } catch (e) { continue; }
        for (const r of regles) {
            if (r.type !== CSSRule.STYLE_RULE || r.selectorText !== ':root') continue;
            for (const nom of r.style) if (nom.startsWith('--')) declarations.push(nom + ':' + r.style.getPropertyValue(nom));
        }
    }
    return ':root{' + declarations.join(';') + '}';
}

// Copie hors écran de ce que le Gantt affiche : toutes les lignes, la fenêtre de temps visible.
// Le rendu virtualisé est élargi le temps de la copie, puis rétabli avant tout affichage.
function copieImprimable() {
    const defilement = document.getElementById('timelineScroll');
    const decalage = defilement.scrollLeft;
    const largeurVue = defilement.clientWidth;
    exportComplet = true;
    let copie, bornes;
    try {
        ancrerDefilement();
        rendreListe();
        renderTimeline();
        bornes = currentVisible.map((v, i) => geometrieRendue.hauts[i] + geometrieRendue.hauteurs[i]);
        copie = document.getElementById('ganttWrapper').cloneNode(true);
    } finally {
        exportComplet = false;
        ancrerDefilement();
        rendreListe();
        renderTimeline();
    }
    for (const n of copie.querySelectorAll('[id]')) n.removeAttribute('id');
    copie.classList.remove('panel-open');
    copie.querySelector('.timeline-scroll').style.width = largeurVue + 'px';
    copie.querySelector('.timeline-grid').style.marginLeft = -decalage + 'px';
    const hote = document.createElement('div');
    hote.className = 'export-pdf';
    hote.setAttribute('aria-hidden', 'true');
    hote.style.width = (document.getElementById('taskList').offsetWidth + largeurVue) + 'px';
    hote.appendChild(copie);
    document.body.appendChild(hote);
    resoudreCouleursModernes(hote);
    return { hote, bornes, entete: copie.querySelector('.gantt-header').offsetHeight };
}

// html2canvas 1.4 ne lit pas color(srgb ...), forme sous laquelle le navigateur rend color-mix() :
// les valeurs calculées sont réécrites en rgb() sur la copie.
const PROPRIETES_COULEUR = ['color', 'backgroundColor', 'backgroundImage', 'borderTopColor', 'borderRightColor',
    'borderBottomColor', 'borderLeftColor', 'boxShadow', 'outlineColor', 'textDecorationColor', 'fill', 'stroke'];
const COULEUR_SRGB = /color\(srgb ([\d.e+-]+) ([\d.e+-]+) ([\d.e+-]+)(?: \/ ([\d.e+-]+))?\)/g;

function enRgb(valeur) {
    return valeur.replace(COULEUR_SRGB, (_, r, g, b, a) => {
        const c = [r, g, b].map(x => Math.round(Math.min(Math.max(parseFloat(x), 0), 1) * 255));
        return a === undefined ? 'rgb(' + c.join(',') + ')' : 'rgba(' + c.join(',') + ',' + a + ')';
    });
}

function resoudreCouleursModernes(racine) {
    for (const el of racine.querySelectorAll('*')) {
        const calcule = getComputedStyle(el);
        for (const p of PROPRIETES_COULEUR) {
            const v = calcule[p];
            if (v && v.indexOf('color(') !== -1) el.style[p] = enRgb(v);
        }
    }
}

function pdfDepuisCanvas(canvas, echelle, copie, sousTitre) {
    const pdf = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
    const P = PAGE_PDF;
    const largeurUtile = P.l - 2 * P.marge;
    const mmParPx = largeurUtile / canvas.width;
    const hautUtile = P.h - 2 * P.marge - P.entete - P.pied;
    const entetePx = copie.entete * echelle;
    const hauteurPage = Math.floor(hautUtile / mmParPx - entetePx) / echelle;
    const pages = TF.pagesDePdf({ bornes: copie.bornes, hauteurPage: Math.max(hauteurPage, 1) });
    const part = document.createElement('canvas');
    part.width = canvas.width;
    const ctx = part.getContext('2d');
    pages.forEach(([debut, fin], i) => {
        if (i) pdf.addPage();
        const sy = Math.round(entetePx + debut * echelle);
        const sh = Math.max(1, Math.round((fin - debut) * echelle));
        part.height = Math.round(entetePx) + sh;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, part.width, part.height);
        ctx.drawImage(canvas, 0, 0, canvas.width, Math.round(entetePx), 0, 0, canvas.width, Math.round(entetePx));
        ctx.drawImage(canvas, 0, sy, canvas.width, sh, 0, Math.round(entetePx), canvas.width, sh);
        pdf.setTextColor(22, 22, 22);
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(13);
        pdf.text('Gantt', P.marge, P.marge + 5);
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(9);
        pdf.setTextColor(80, 80, 80);
        pdf.text(sousTitre, P.marge, P.marge + 10);
        pdf.addImage(part.toDataURL('image/jpeg', 0.85), 'JPEG', P.marge, P.marge + P.entete, largeurUtile, part.height * mmParPx);
        pdf.setFontSize(8);
        pdf.text('Page ' + (i + 1) + ' sur ' + pages.length, P.l - P.marge, P.h - P.marge + 2, { align: 'right' });
    });
    return pdf;
}

async function exporterPdf() {
    if (exportEnCours) return;
    exportEnCours = true;
    const bouton = document.getElementById('btnExportPdf');
    bouton.disabled = true;
    showToast('Préparation du PDF…', 'info');
    let copie = null;
    try {
        await chargerBibliothequesPdf();
        copie = copieImprimable();
        const l = copie.hote.scrollWidth, h = copie.hote.scrollHeight;
        const echelleMax = TF.echelleDeCanvas(l, h);
        // 2400 px de large font déjà 200 dpi sur l'A4 : au-delà, le fichier grossit sans rien gagner.
        const echelle = echelleMax === null ? null : Math.min(echelleMax, 2400 / l);
        if (echelle === null) throw new Error('trop de lignes pour un PDF : filtrer puis réessayer');
        const claires = variablesClaires();
        const canvas = await window.html2canvas(copie.hote, {
            backgroundColor: '#ffffff', scale: echelle, logging: false, width: l, height: h,
            windowWidth: Math.max(l, document.documentElement.clientWidth),
            onclone: (doc) => {
                const style = doc.createElement('style');
                style.textContent = claires;
                doc.head.appendChild(style);
            }
        });
        const couleur = document.querySelector('#colorSelect option:checked');
        const sousTitre = 'Couleur par ' + (couleur ? couleur.textContent.toLowerCase() : '') + '. Édité le ' + new Date().toLocaleDateString('fr-FR') + '.';
        pdfDepuisCanvas(canvas, echelle, copie, sousTitre).save(TF.nomFichierPdf(new Date()));
        showToast('PDF téléchargé', 'success');
    } catch (e) {
        console.error('[gantt] export PDF', e);
        showToast('Le PDF n\'a pas pu être créé : ' + (e && e.message ? e.message : 'erreur inconnue'), 'error');
    } finally {
        if (copie) copie.hote.remove();
        bouton.disabled = false;
        exportEnCours = false;
    }
}

// Au défilement, seules la liste et la timeline se reconstruisent, et seulement quand l'écran
// sort des lignes construites.
let renduDefilement = null;
document.getElementById('timelineScroll').addEventListener('scroll', () => {
    if (renduDefilement !== null) return;
    renduDefilement = requestAnimationFrame(() => {
        renduDefilement = null;
        if (!fenetreDepassee()) return;
        if (gesteSourisEnCours) { renduEnAttente = true; return; }
        ancrerDefilement();
        rendreListe();
        renderTimeline();
    });
});
brancherBulles(document.getElementById('taskList'), '.task-row');
brancherBulles(document.getElementById('timelineGrid'), '.gantt-bar, .gantt-milestone');
// Relancer le rendu quand le widget est redimensionné (ex: panel ouvert/fermé, fenêtre). Un
// redimensionnement émet un événement par image : sans ce regroupement, chaque pixel de la poignée
// déclenchait un rendu complet, et la souris avançait plus vite que le widget.
// Seule la largeur compte : la hauteur bouge avec la barre des filtres actifs, sans rien changer au
// rendu. Pendant l'animation du volet, la largeur change à chaque image : on attend qu'elle finisse.
let renduRedimensionnement = null;
let voletEnMouvement = false;
function redessinerSiElargi() {
    if (renduRedimensionnement !== null || voletEnMouvement) return;
    if (document.getElementById('timelineScroll').clientWidth === largeurRendue) return;
    renduRedimensionnement = requestAnimationFrame(() => { renduRedimensionnement = null; render(); });
}
new ResizeObserver(redessinerSiElargi).observe(document.getElementById('timelineScroll'));
const enveloppeGantt = document.getElementById('ganttWrapper');
enveloppeGantt.addEventListener('transitionrun', (e) => { if (e.target === enveloppeGantt) voletEnMouvement = true; });
['transitionend', 'transitioncancel'].forEach(type => enveloppeGantt.addEventListener(type, (e) => {
    if (e.target !== enveloppeGantt) return;
    voletEnMouvement = false;
    redessinerSiElargi();
}));
renderGanttSkeleton();  // 06 · squelette pendant le chargement
// Repli auto vers données d'exemple si Grist n'a pas répondu au handshake sous 2.8s
// (aperçu / hors-ligne). Des lectures lentes ne comptent pas : Grist est là, on attend.
setTimeout(function(){ try { if (!gristPresent && typeof useDemoMode==='function') useDemoMode(); } catch(e){ console.log(e); } }, 2800);
try { if (new URLSearchParams(location.search).has('nav')) document.body.classList.add('suite-nav'); } catch (e) {}
initGrist();
