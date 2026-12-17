'use strict';

const { test, expect } = require('@playwright/test');
const D = require('./documents.js');

// Le filtre Contributeur retient une ligne dès qu'une personne choisie la touche, comme le filtre
// Domaine : assignée ou responsable de la ligne, ou de son chantier. Le menu range les personnes
// sous leur domaine.

const filtrer = (page, id) => page.evaluate((v) => toggleFilter('contributeur', v), id);

const ouvrirMenu = async (page) => {
    await page.locator('#btnPlusFiltres').click();
    await page.locator('#filtreContributeur .filter-btn').click();
    await page.waitForSelector('#menuContributeur.open');
};

test('le bouton de la barre s appelle Contributeur', async ({ page }) => {
    await D.ouvrirGantt(page);
    await page.locator('#btnPlusFiltres').click();

    await expect(page.locator('#filtreContributeur .filter-btn')).toContainText('Contributeur');
});

test('une ligne est retenue quand la personne y est assignee ou responsable', async ({ page }) => {
    await D.ouvrirGantt(page);
    await D.toutDeplier(page);
    await filtrer(page, 4);

    // David est assigné à « Cadrage des outils » et responsable du jalon.
    await expect(D.ligne(page, 'Cadrage des outils')).toBeVisible();
    await expect(D.ligne(page, 'Plateforme prête')).toBeVisible();
    await expect(D.ligne(page, 'Guide de prise en main')).toHaveCount(0);
});

test('plusieurs contributeurs s additionnent', async ({ page }) => {
    await D.ouvrirGantt(page);
    await D.toutDeplier(page);
    await filtrer(page, 4);
    await filtrer(page, 3);

    await expect(D.ligne(page, 'Plateforme prête')).toBeVisible();
    await expect(D.ligne(page, 'Guide de prise en main')).toBeVisible();
});

test('le menu range les personnes sous leur domaine', async ({ page }) => {
    await D.ouvrirGantt(page);
    await ouvrirMenu(page);

    const groupes = await page.locator('#menuContributeur .fm-group-label').allTextContents();
    expect(groupes.map((g) => g.trim())).toEqual(['Données', 'Expérience', 'Pilotage', 'Socle technique']);

    const dansDonnees = await page.locator('#menuContributeur').evaluate((menu) => {
        const noms = [];
        let courant = null;
        for (const n of menu.children) {
            if (n.classList.contains('fm-group-label')) courant = n.textContent.trim();
            else if (n.classList.contains('filter-option') && n.dataset.filtre === 'contributeur') noms.push([courant, n.textContent.trim()]);
        }
        return noms;
    });
    expect(dansDonnees).toContainEqual(['Données', 'David Sarr']);
    expect(dansDonnees).toContainEqual(['Socle technique', 'Bruno Klein']);
});

test('les personnes sont decalees sous le libelle de leur domaine', async ({ page }) => {
    await D.ouvrirGantt(page);
    await ouvrirMenu(page);

    const libelle = await page.locator('#menuContributeur .fm-group-label').first().boundingBox();
    const coche = await page.locator('#menuContributeur .filter-option[data-filtre="contributeur"] input').first().boundingBox();

    expect(coche.x).toBeGreaterThan(libelle.x + 8);
});

test('une personne sans domaine ferme la liste', async ({ page }) => {
    const doc = D.documentCible();
    doc.Team.records.find((m) => m.id === 1).Domaine = null;
    await D.ouvrirGantt(page, doc);
    await ouvrirMenu(page);

    const groupes = await page.locator('#menuContributeur .fm-group-label').allTextContents();
    expect(groupes.at(-1).trim()).toBe('Sans domaine');
});

test('choisir une personne compte le choix et pose une pastille', async ({ page }) => {
    await D.ouvrirGantt(page);
    await ouvrirMenu(page);
    await page.locator('#menuContributeur .filter-option', { hasText: 'Bruno Klein' }).click();

    await expect(page.locator('#filtreContributeur .filter-count')).toHaveText('1');
    await expect(page.locator('#filtreContributeur .filter-btn')).toHaveClass(/has-filter/);
    const pastille = page.locator('#filterChips .fc-chip', { hasText: 'Bruno Klein' });
    await expect(pastille).toHaveCount(1);

    await pastille.locator('.fc-x').click();

    await expect(page.locator('#filterChips .fc-chip')).toHaveCount(0);
    expect(await page.evaluate(() => filters.contributeur)).toEqual([]);
});

test('le filtre est persiste et restaure au rechargement', async ({ page }) => {
    await D.ouvrirGantt(page);
    await filtrer(page, 2);
    const brut = await page.evaluate(() => localStorage.getItem('taskflow_gantt_filters:' + filterDocId));
    expect(JSON.parse(brut).contributeur).toEqual([2]);

    await page.reload();
    await page.waitForSelector('#taskList .task-row');

    expect(await page.evaluate(() => filters.contributeur)).toEqual([2]);
});

test('un contributeur absent des effectifs est ignore a l application', async ({ page }) => {
    await D.ouvrirGantt(page);

    await page.evaluate(() => { filters.contributeur = [99999]; });

    expect(await page.evaluate(() => effectiveFilters().contributeur)).toEqual([]);
});

test('tout effacer retire aussi les contributeurs', async ({ page }) => {
    await D.ouvrirGantt(page);
    await filtrer(page, 4);

    await page.evaluate(() => clearAllGanttFilters());

    expect(await page.evaluate(() => filters.contributeur)).toEqual([]);
});
