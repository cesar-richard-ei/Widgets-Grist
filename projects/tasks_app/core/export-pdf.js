/* ============================================================================
 * export-pdf.js : calculs de l'export PDF du Gantt, module du cœur TaskFlow
 * ----------------------------------------------------------------------------
 * SOURCE UNIQUE, inlinee par scripts/build-inline.js dans le seul Gantt.
 *
 * Se greffe sur TF : le marqueur doit donc venir APRES celui du cœur.
 * ========================================================================== */
(function () {
    'use strict';

    const COTE_MAX = 32000;
    const SURFACE_MAX = 120e6;
    const ECHELLE_MIN = 0.5;

    // Échelle de rendu d'un élément de l x h px : 2 au plus, sous les limites d'un canvas.
    // null si l'élément est vide ou si l'échelle tomberait sous 0,5 (illisible).
    function echelleDeCanvas(l, h) {
        if (!(l > 0 && h > 0)) return null;
        const e = Math.min(2, COTE_MAX / h, COTE_MAX / l, Math.sqrt(SURFACE_MAX / (l * h)));
        return e < ECHELLE_MIN ? null : e;
    }

    // Découpe en pages de hauteur utile `hauteurPage`, sur les bas de ligne `bornes` (croissants).
    // Une ligne plus haute qu'une page est coupée de force. Rend des intervalles [debut, fin].
    function pagesDePdf(o) {
        const fin = o.bornes.length ? o.bornes[o.bornes.length - 1] : 0;
        const pages = [];
        let debut = 0;
        while (debut < fin) {
            const limite = debut + o.hauteurPage;
            if (limite >= fin) { pages.push([debut, fin]); break; }
            let coupe = debut;
            for (const b of o.bornes) if (b <= limite && b > coupe) coupe = b;
            if (coupe === debut) coupe = limite;
            pages.push([debut, coupe]);
            debut = coupe;
        }
        return pages.length ? pages : [[0, 0]];
    }

    function nomFichierPdf(date) {
        const deux = (n) => String(n).padStart(2, '0');
        return 'gantt-' + date.getFullYear() + '-' + deux(date.getMonth() + 1) + '-' + deux(date.getDate()) + '.pdf';
    }

    const api = { echelleDeCanvas: echelleDeCanvas, pagesDePdf: pagesDePdf, nomFichierPdf: nomFichierPdf };
    // Greffe sur le cœur, inliné juste au-dessus. Hors navigateur, TF n'existe pas.
    if (typeof TF !== 'undefined') Object.assign(TF, api);
    // Export Node pour les tests. Inerte dans le navigateur, ou `module` n'existe pas.
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
