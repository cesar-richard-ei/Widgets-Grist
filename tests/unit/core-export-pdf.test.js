'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const TF = require('../../projects/tasks_app/core/export-pdf.js');

// Export PDF du Gantt : échelle du rendu, découpe en pages sur les limites de ligne, nom du fichier.

test('un rendu de taille courante part à l échelle 2', () => {
    assert.equal(TF.echelleDeCanvas(1200, 800), 2);
});

test('un rendu très haut est réduit pour tenir dans le plus grand côté permis', () => {
    const e = TF.echelleDeCanvas(1200, 40000);
    assert.ok(e < 1 && e >= 0.5);
    assert.ok(40000 * e <= 32000);
});

test('un rendu vide ou trop grand pour rester lisible n a pas d échelle', () => {
    assert.equal(TF.echelleDeCanvas(0, 500), null);
    assert.equal(TF.echelleDeCanvas(1200, 100000), null);
});

test('un contenu qui tient sur une page n en fait qu une', () => {
    assert.deepEqual(TF.pagesDePdf({ bornes: [44, 88, 132], hauteurPage: 500 }), [[0, 132]]);
});

test('les pages se coupent entre deux lignes, jamais au milieu', () => {
    const bornes = [44, 88, 132, 176, 220];
    assert.deepEqual(TF.pagesDePdf({ bornes, hauteurPage: 100 }), [[0, 88], [88, 176], [176, 220]]);
});

test('des lignes de hauteurs inégales se coupent à la dernière limite qui tient', () => {
    const bornes = [44, 112, 156, 200];
    assert.deepEqual(TF.pagesDePdf({ bornes, hauteurPage: 120 }), [[0, 112], [112, 200]]);
});

test('une ligne plus haute que la page est coupée de force plutôt que perdue', () => {
    const pages = TF.pagesDePdf({ bornes: [300], hauteurPage: 120 });
    assert.deepEqual(pages, [[0, 120], [120, 240], [240, 300]]);
});

test('sans ligne il reste une page', () => {
    assert.deepEqual(TF.pagesDePdf({ bornes: [], hauteurPage: 120 }), [[0, 0]]);
});

test('le nom du fichier porte la date du jour', () => {
    assert.equal(TF.nomFichierPdf(new Date(2026, 11, 7)), 'gantt-2026-12-07.pdf');
});
