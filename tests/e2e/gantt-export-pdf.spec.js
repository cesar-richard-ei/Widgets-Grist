'use strict';

const fs = require('fs');
const { test, expect } = require('@playwright/test');
const D = require('./documents.js');

// Le Gantt exporte en PDF ce qu'il affiche : un bouton en bout de barre, un vrai fichier A4 paysage.

const bouton = (page) => page.locator('#btnExportPdf');

test('le bouton d export ferme la barre d outils, à droite de l ajout', async ({ page }) => {
    await D.ouvrirGantt(page);

    const droite = await page.locator('.header-right > *').evaluateAll((els) => els.map((e) => e.id));
    expect(droite[droite.length - 1]).toBe('btnExportPdf');
    expect(droite[droite.length - 2]).toBe('zoneAjout');
    await expect(bouton(page)).toHaveText('Exporter en PDF');
});

test('le bouton est le plus étroit possible', async ({ page }) => {
    await D.ouvrirGantt(page);

    const largeurs = await bouton(page).evaluate((b) => ({
        boite: b.getBoundingClientRect().width,
        texte: b.scrollWidth
    }));
    expect(largeurs.boite).toBeLessThanOrEqual(largeurs.texte + 40);
});

test('un clic télécharge un PDF daté, A4 paysage', async ({ page }) => {
    await D.ouvrirGantt(page);
    await D.toutDeplier(page);

    const [telechargement] = await Promise.all([
        page.waitForEvent('download', { timeout: 15000 }),
        bouton(page).click()
    ]);

    expect(telechargement.suggestedFilename()).toMatch(/^gantt-\d{4}-\d{2}-\d{2}\.pdf$/);
    const contenu = fs.readFileSync(await telechargement.path());
    expect(contenu.subarray(0, 5).toString()).toBe('%PDF-');
    expect(contenu.toString('latin1')).toMatch(/MediaBox \[0 0 841\.8\d* 595\.2\d*\]/);
});

test('après l export l écran retrouve ses lignes et le bouton sa disponibilité', async ({ page }) => {
    await D.ouvrirGantt(page);
    await D.toutDeplier(page);
    const avant = await page.locator('#taskList .task-row').count();

    await Promise.all([page.waitForEvent('download', { timeout: 15000 }), bouton(page).click()]);

    await expect(bouton(page)).toBeEnabled();
    await expect(page.locator('.export-pdf')).toHaveCount(0);
    expect(await page.locator('#taskList .task-row').count()).toBe(avant);
});

// La copie imprimée garde l'en-tête de dates en face de la grille, même quand la vue a défilé.
test('la copie imprimée aligne l en-tête et la grille après un défilement', async ({ page }) => {
    await D.ouvrirGantt(page);
    await D.toutDeplier(page);
    await page.click('[data-view="month"]');
    await D.attendreRendu(page);
    const defile = await page.evaluate(() => {
        const sc = document.getElementById('timelineScroll');
        sc.scrollLeft = 300;
        return sc.scrollLeft;
    });
    expect(defile).toBeGreaterThan(0);
    await page.waitForTimeout(100);

    const ecart = await page.evaluate(() => {
        const c = copieImprimable();
        const jour = c.hote.querySelector('.day-cell.today, .month-cell');
        const trait = c.hote.querySelector('.today-line');
        const r = {
            entete: jour.getBoundingClientRect().left,
            vue: c.hote.querySelector('.timeline-scroll').getBoundingClientRect().left,
            trait: trait ? trait.getBoundingClientRect().left : null,
            jourAujourdhui: (c.hote.querySelector('.day-cell.today') || {}).getBoundingClientRect
                ? c.hote.querySelector('.day-cell.today').getBoundingClientRect().left : null
        };
        c.hote.remove();
        return r;
    });
    if (ecart.trait !== null && ecart.jourAujourdhui !== null) {
        expect(Math.abs(ecart.trait - ecart.jourAujourdhui)).toBeLessThanOrEqual(2);
    } else {
        expect(ecart.entete).toBeGreaterThanOrEqual(ecart.vue - 1);
    }
});
