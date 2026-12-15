'use strict';

const { test, expect } = require('@playwright/test');
const D = require('./documents.js');

// Les liens de dépendance se tracent par défaut. Un bouton de la barre les masque, et le choix se
// retrouve à la réouverture du document.

const documentAvecLiens = () => D.avecLiens(D.documentCible(), {
    'Recette': { fin: ['Cadrage des outils'] },
    'Guide de prise en main': { debut: ['Analyse Plateforme Applicative et Cartographie des Usages'] }
});

const traits = (page) => page.locator('.dependencies-layer .dependency-line').count();
const bouton = (page) => page.locator('#btnDependances');

test('les liens sont tracés par défaut, le bouton est actif', async ({ page }) => {
    await D.ouvrirGantt(page, documentAvecLiens());
    await D.toutDeplier(page);

    expect(await traits(page)).toBe(2);
    await expect(bouton(page)).toHaveAttribute('aria-pressed', 'true');
});

test('le bouton masque les liens, un second clic les rend', async ({ page }) => {
    await D.ouvrirGantt(page, documentAvecLiens());
    await D.toutDeplier(page);

    await bouton(page).click();
    await D.attendreRendu(page);

    expect(await traits(page)).toBe(0);
    await expect(bouton(page)).toHaveAttribute('aria-pressed', 'false');

    await bouton(page).click();
    await D.attendreRendu(page);

    expect(await traits(page)).toBe(2);
    await expect(bouton(page)).toHaveAttribute('aria-pressed', 'true');
});

test('un lien masqué le reste après un nouveau rendu', async ({ page }) => {
    await D.ouvrirGantt(page, documentAvecLiens());
    await D.toutDeplier(page);
    await bouton(page).click();
    await D.attendreRendu(page);

    await page.evaluate(() => render());

    expect(await traits(page)).toBe(0);
});

test('le choix est retrouvé à la réouverture', async ({ page }) => {
    await D.ouvrirGantt(page, documentAvecLiens());
    await bouton(page).click();
    const brut = await page.evaluate(() => localStorage.getItem('taskflow_gantt_dependances:' + filterDocId));
    expect(brut).toBe('false');

    await page.reload();
    await page.waitForSelector('#taskList .task-row');
    await D.toutDeplier(page);

    expect(await traits(page)).toBe(0);
    await expect(bouton(page)).toHaveAttribute('aria-pressed', 'false');
});

test('masquer les liens ne touche pas aux dépendances saisies', async ({ page }) => {
    await D.ouvrirGantt(page, documentAvecLiens());
    await D.toutDeplier(page);
    await bouton(page).click();
    await D.attendreRendu(page);

    await D.ouvrirVolet(page, 'Recette');

    await expect(page.locator('#panel')).toContainText('Cadrage des outils');
});
