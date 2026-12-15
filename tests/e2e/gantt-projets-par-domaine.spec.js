'use strict';

const { test, expect } = require('@playwright/test');
const D = require('./documents.js');

// Dans le volet d'un chantier, la liste des projets se range sous le domaine du responsable de
// chaque projet : un projet sans responsable, ou dont le responsable n'a pas de domaine, ferme la
// liste sous « Sans domaine ».

const documentAvecProjets = () => {
    const doc = D.documentCible();
    doc.Projects.records.push(
        { id: 3, nom: 'Annuaire', couleur: '#10b981', actif: true, responsable: 2 },
        { id: 4, nom: 'Orphelin', couleur: '#64748b', actif: true }
    );
    return doc;
};

const ouvrirListe = async (page) => {
    await D.ouvrirGantt(page, documentAvecProjets());
    await D.ouvrirVolet(page, 'Socle technique');
    await page.locator('#projetsSelect .addbtn').click();
    await page.waitForSelector('#projetsSelect.open');
};

const libelles = (page) => page.locator('#projetsSelect .fm-group-label').allTextContents();

test('les projets sont rangés sous le domaine de leur responsable', async ({ page }) => {
    await ouvrirListe(page);

    expect(await libelles(page)).toEqual(['Expérience', 'Socle technique', 'Sans domaine']);
    const sous = (domaine) => page.evaluate((d) => {
        const l = Array.from(document.querySelectorAll('#projetsSelect .fm-group-label')).find((e) => e.textContent === d);
        const noms = [];
        for (let e = l.nextElementSibling; e && !e.classList.contains('fm-group-label'); e = e.nextElementSibling) {
            if (e.classList.contains('multi-select-option')) noms.push(e.textContent.trim());
        }
        return noms;
    }, domaine);
    expect(await sous('Expérience')).toEqual(['Datalab']);
    expect(await sous('Socle technique')).toEqual(['Annuaire', 'Portail habilitations']);
    expect(await sous('Sans domaine')).toEqual(['Orphelin']);
});

test('les projets sont decales sous le libelle de leur domaine', async ({ page }) => {
    await ouvrirListe(page);

    const libelle = await page.locator('#projetsSelect .fm-group-label').first().boundingBox();
    const coche = await page.locator('#projetsSelect .multi-select-option input').first().boundingBox();

    expect(coche.x).toBeGreaterThan(libelle.x + 8);
});

test('la recherche retire le domaine dont plus aucun projet ne reste', async ({ page }) => {
    await ouvrirListe(page);

    await page.locator('#projetsSelect .multi-select-search').fill('datalab');

    await expect(page.locator('#projetsSelect .fm-group-label', { hasText: 'Expérience' })).toBeVisible();
    await expect(page.locator('#projetsSelect .fm-group-label', { hasText: 'Socle technique' })).toBeHidden();
    await expect(page.locator('#projetsSelect .fm-group-label', { hasText: 'Sans domaine' })).toBeHidden();
});

test('cocher un projet le rattache toujours au chantier', async ({ page }) => {
    await ouvrirListe(page);

    await page.locator('#projetsSelect .multi-select-option', { hasText: 'Annuaire' }).click();

    await expect(page.locator('#panel .projet-choisi', { hasText: 'Annuaire' })).toBeVisible();
});
