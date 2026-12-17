'use strict';

const { test, expect } = require('@playwright/test');
const D = require('./documents.js');

// Deux niveaux de filtres : Projet, Domaine, Responsable et Tag sont toujours dans la barre,
// Contributeur n'y vient qu'au clic sur « + Filtres », ou tant qu'il retient quelqu'un.

const contributeur = (page) => page.locator('#filtreContributeur');
const plus = (page) => page.locator('#btnPlusFiltres');

test('la barre garde quatre filtres et un bouton + Filtres, Contributeur est masqué', async ({ page }) => {
    await D.ouvrirGantt(page);

    const droite = await page.locator('.header-right > *:visible').evaluateAll((els) => els.map((e) => e.id));
    expect(droite).toEqual(['libelleCouleurs', 'zoneCouleur', 'libelleFiltres', 'filtreProjet', 'filtreDomaine', 'filtreResponsable', 'filtreTag', 'btnPlusFiltres', 'zoneAjout', 'btnExportPdf']);
    await expect(plus(page)).toHaveText('+ Filtres');
    await expect(contributeur(page)).toBeHidden();
});

test('un clic sur + Filtres fait apparaître Contributeur, un second le range', async ({ page }) => {
    await D.ouvrirGantt(page);

    await plus(page).click();
    await expect(contributeur(page)).toBeVisible();
    await expect(plus(page)).toHaveAttribute('aria-expanded', 'true');

    await plus(page).click();
    await expect(contributeur(page)).toBeHidden();
    await expect(plus(page)).toHaveAttribute('aria-expanded', 'false');
});

test('Contributeur reste affiché tant qu il retient quelqu un', async ({ page }) => {
    await D.ouvrirGantt(page);
    await plus(page).click();
    await page.evaluate(() => toggleFilter('contributeur', 4));

    await plus(page).click();
    await expect(contributeur(page)).toBeVisible();

    await page.evaluate(() => toggleFilter('contributeur', 4));
    await expect(contributeur(page)).toBeHidden();
});

test('un filtre Contributeur reçu d une autre page l affiche à l ouverture', async ({ page }) => {
    await D.ouvrirGantt(page);
    await page.evaluate(() => toggleFilter('contributeur', 4));

    await expect(contributeur(page)).toBeVisible();
    await expect(plus(page)).toHaveAttribute('aria-expanded', 'true');
});
