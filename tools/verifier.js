#!/usr/bin/env node
// ==========================================================================
// tools/verifier.js — vérifie les CSV de quiz avant de les publier
//
// Usage (depuis la racine du projet) :
//   node tools/verifier.js                  vérifie tout le dossier data/ + data/index.json
//   node tools/verifier.js data/telecoms/QCM3.csv   vérifie un ou plusieurs fichiers précis
//
// Code de sortie : 0 = aucun problème bloquant, 1 = au moins une erreur.
// Le script lit les CSV avec le questions.js du site : mêmes règles que sur le site.
// ==========================================================================

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Papa = require('papaparse');
const katex = require('katex');

const RACINE = path.resolve(__dirname, '..');
const DATA = path.join(RACINE, 'data');

// ---------- Chargement du lecteur de CSV du site ----------

const contexte = vm.createContext({ console });
vm.runInContext(fs.readFileSync(path.join(RACINE, 'questions.js'), 'utf8'), contexte);
const { questionDepuisLigneCsv, normaliser } = contexte;

// ---------- Affichage ----------

const couleur = process.stdout.isTTY;
const rouge = s => (couleur ? `\x1b[31m${s}\x1b[0m` : s);
const jaune = s => (couleur ? `\x1b[33m${s}\x1b[0m` : s);
const vert = s => (couleur ? `\x1b[32m${s}\x1b[0m` : s);
const gras = s => (couleur ? `\x1b[1m${s}\x1b[0m` : s);

const COLONNES_OBLIGATOIRES = ['Question', 'Options', 'Correct answer', 'Rationale', 'Type'];
const TYPES_VALIDES = ['Multiple choice', 'Multiple select', 'Short answer'];

function extrait(texte, n = 60) {
  const t = String(texte || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

// ---------- LaTeX ----------

// Sépare les formules ($..$, $$..$$, \(..\), \[..\]) et compte les $ restants (non fermés)
function extraireFormules(texte) {
  let reste = String(texte || '').replace(/\\\$/g, '\u0000'); // \$ = dollar littéral
  const formules = [];
  const motifs = [
    /\$\$([\s\S]+?)\$\$/g,
    /(?<!\\)\\\[([\s\S]+?)\\\]/g,
    /(?<!\\)\\\(([\s\S]+?)\\\)/g,
    /\$([^$]+?)\$/g
  ];
  for (const motif of motifs) {
    reste = reste.replace(motif, (_, formule) => { formules.push(formule); return ' '; });
  }
  return { formules, dollarsRestants: (reste.match(/\$/g) || []).length };
}

function verifierLatex(texte, etiquette, erreurs, avertissements) {
  if (!texte) return;
  texte = texte.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const { formules, dollarsRestants } = extraireFormules(texte);

  if (dollarsRestants > 0) {
    erreurs.push(`${etiquette} : un « $ » n'est pas fermé (ou un $ littéral doit s'écrire \\$). Texte : « ${extrait(texte, 80)} »`);
  }
  for (const formule of formules) {
    try {
      katex.renderToString(formule, { throwOnError: true, strict: 'ignore' });
    } catch (e) {
      const message = String(e.message).replace(/^KaTeX parse error:\s*/, '');
      erreurs.push(`${etiquette} : formule invalide $${extrait(formule, 50)}$ → ${message}`);
    }
  }
  // Habitude venue du JSON : \\( ou \\frac au lieu de \( ou \frac
  if (/\\\\\(|\\\\[a-zA-Z]{2,}/.test(texte)) {
    avertissements.push(`${etiquette} : antislash doublé (\\\\...) : dans un CSV on écrit un seul antislash (\\( et non \\\\()`);
  }
}

// ---------- Vérification d'un fichier ----------

function verifierFichier(chemin) {
  const erreurs = [];
  const avertissements = [];
  const stats = { total: 0, 'Multiple choice': 0, 'Multiple select': 0, 'Short answer': 0 };

  let brut;
  try {
    brut = fs.readFileSync(chemin, 'utf8');
  } catch (e) {
    return { erreurs: [`Fichier illisible : ${e.message}`], avertissements, stats };
  }

  if (brut.includes('�')) {
    erreurs.push('Encodage invalide : caractères « � » détectés. Enregistre le fichier en UTF-8.');
  }

  const resultat = Papa.parse(brut.replace(/^﻿/, ''), { header: true, skipEmptyLines: true });

  if (resultat.meta.delimiter !== ',') {
    avertissements.push(`Séparateur « ${resultat.meta.delimiter} » détecté au lieu de « , » (le site le détecte aussi, mais vérifie l'export).`);
  }
  for (const e of resultat.errors) {
    if (e.code === 'UndetectableDelimiter') continue;
    erreurs.push(`Structure CSV${e.row !== undefined ? ` (question ${e.row + 1})` : ''} : ${e.message} [${e.code}]`);
  }

  const colonnes = resultat.meta.fields || [];
  const manquantes = COLONNES_OBLIGATOIRES.filter(c => !colonnes.includes(c));
  if (manquantes.length) {
    erreurs.push(`Colonnes manquantes : ${manquantes.join(', ')}. Colonnes trouvées : ${colonnes.join(', ') || '(aucune)'}`);
    return { erreurs, avertissements, stats };
  }
  if (resultat.data.length === 0) {
    erreurs.push('Le fichier ne contient aucune question.');
    return { erreurs, avertissements, stats };
  }

  const vues = new Map();
  const sansExplication = [];

  resultat.data.forEach((ligne, i) => {
    const n = i + 1;
    const nom = `Q${n}`;
    stats.total++;

    const typeBrut = String(ligne['Type'] || '').trim();
    const enonce = String(ligne['Question'] || '').trim();

    if (!enonce) erreurs.push(`${nom} : énoncé vide.`);
    if (!TYPES_VALIDES.includes(typeBrut)) {
      erreurs.push(`${nom} : type « ${typeBrut} » inconnu (attendu : ${TYPES_VALIDES.join(', ')}).`);
      return;
    }
    stats[typeBrut]++;

    // Doublons
    const cle = normaliser(enonce);
    if (vues.has(cle)) avertissements.push(`${nom} : même énoncé que Q${vues.get(cle)} (« ${extrait(enonce)} »).`);
    else vues.set(cle, n);

    if (!String(ligne['Rationale'] || '').trim()) sansExplication.push(nom);

    // Même lecture que sur le site : si ça échoue ici, ça échouera en ligne
    let question;
    try {
      question = questionDepuisLigneCsv(ligne, n);
    } catch (e) {
      erreurs.push(`${nom} : ${String(e.message).replace(/^Question \d+ : /, '').replace(/\s*\n\s*/g, ' / ')}`);
    }

    if (typeBrut === 'Short answer') {
      if (!String(ligne['Correct answer'] || '').trim()) erreurs.push(`${nom} : réponse attendue vide.`);
      if (String(ligne['Options'] || '').trim()) avertissements.push(`${nom} : une réponse courte ne devrait pas avoir d'options (elles seront ignorées).`);
      if (!String(ligne['Key points'] || '').trim()) avertissements.push(`${nom} : pas de « Key points » : l'auto-évaluation n'aura qu'une case « Ma réponse est correcte ».`);
    } else {
      const optionsBrutes = String(ligne['Options'] || '');
      const numeros = [...optionsBrutes.matchAll(/^\s*(\d+)\.\s/gm)].map(m => parseInt(m[1]));
      if (numeros.length < 2) {
        erreurs.push(`${nom} : il faut au moins 2 options numérotées (« 1. ... », « 2. ... »), ${numeros.length} trouvée(s).`);
      } else if (numeros.some((num, k) => num !== k + 1)) {
        erreurs.push(`${nom} : numérotation des options incorrecte (${numeros.join(', ')}), attendu 1, 2, 3...`);
      }

      if (question) {
        const optionsNorm = question.options.map(normaliser);
        if (new Set(optionsNorm).size !== optionsNorm.length) avertissements.push(`${nom} : deux options identiques.`);
        if (typeBrut === 'Multiple choice' && String(ligne['Correct answer'] || '').trim().includes('\n')) {
          erreurs.push(`${nom} : « Multiple choice » n'accepte qu'une seule bonne réponse (plusieurs lignes trouvées). Utilise « Multiple select ».`);
        }
        if (typeBrut === 'Multiple select') {
          const uniques = new Set(question.correctes);
          if (uniques.size !== question.correctes.length) avertissements.push(`${nom} : une bonne réponse est répétée.`);
          if (uniques.size < 2) avertissements.push(`${nom} : « Multiple select » avec une seule bonne réponse (utilise plutôt « Multiple choice »).`);
          // if (uniques.size === question.options.length) avertissements.push(`${nom} : toutes les options sont correctes.`);
        }
      }
    }

    // LaTeX dans tous les champs affichés
    for (const colonne of ['Question', 'Options', 'Correct answer', 'Rationale', 'Key points', 'Also accepted']) {
      verifierLatex(ligne[colonne], `${nom} [${colonne}]`, erreurs, avertissements);
    }
  });

  if (sansExplication.length) {
    const liste = sansExplication.length > 8 ? `${sansExplication.slice(0, 8).join(', ')}…` : sansExplication.join(', ');
    avertissements.push(`${sansExplication.length} question(s) sans explication (colonne Rationale vide) : ${liste}`);
  }

  return { erreurs, avertissements, stats };
}

// ---------- Parcours des fichiers et de index.json ----------

function listerCsv(dossier) {
  if (!fs.existsSync(dossier)) return [];
  return fs.readdirSync(dossier, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dossier, e.name);
    if (e.isDirectory()) return listerCsv(p);
    return e.name.toLowerCase().endsWith('.csv') ? [p] : [];
  });
}

function verifierIndex() {
  const erreurs = [];
  const avertissements = [];
  const references = new Set();
  const chemin = path.join(DATA, 'index.json');

  let index;
  try {
    index = JSON.parse(fs.readFileSync(chemin, 'utf8'));
  } catch (e) {
    return { erreurs: [`data/index.json invalide : ${e.message}`], avertissements, references };
  }
  if (!Array.isArray(index.matieres)) {
    return { erreurs: ['data/index.json : la clé « matieres » (liste) est absente.'], avertissements, references };
  }
  index.matieres.forEach((mat, i) => {
    if (!mat.nom || !mat.dossier || !Array.isArray(mat.chapitres)) {
      erreurs.push(`index.json, matière n°${i + 1} : « nom », « dossier » et « chapitres » sont requis.`);
      return;
    }
    mat.chapitres.forEach((chap, j) => {
      const etiquette = `index.json, ${mat.nom} / chapitre n°${j + 1}`;
      if (!chap.titre || !chap.fichier) {
        erreurs.push(`${etiquette} : « titre » et « fichier » sont requis.`);
        return;
      }
      const complet = path.join(DATA, mat.dossier, chap.fichier);
      references.add(path.resolve(complet));
      if (!fs.existsSync(complet)) {
        erreurs.push(`${etiquette} : fichier introuvable → data/${mat.dossier}/${chap.fichier} (vérifie accents, majuscules, espaces et « _ »).`);
      }
    });
  });
  return { erreurs, avertissements, references };
}

// ---------- Programme principal ----------

function afficher(titre, { erreurs, avertissements, stats }) {
  const ok = erreurs.length === 0;
  const resume = stats
    ? ` — ${stats.total} question(s) : ${stats['Multiple choice']} choix simple, ${stats['Multiple select']} choix multiple, ${stats['Short answer']} réponse courte`
    : '';
  console.log(`${ok ? vert('OK ') : rouge('ERR')} ${gras(titre)}${resume}`);
  erreurs.forEach(e => console.log(`     ${rouge('erreur')}        ${e}`));
  avertissements.forEach(a => console.log(`     ${jaune('avertissement')} ${a}`));
}

function main() {
  const args = process.argv.slice(2);
  let totalErreurs = 0;
  let totalAvertissements = 0;
  let fichiers;
  let references = null;

  if (args.length === 0) {
    const resultatIndex = verifierIndex();
    afficher('data/index.json', { ...resultatIndex, stats: null });
    totalErreurs += resultatIndex.erreurs.length;
    references = resultatIndex.references;
    fichiers = listerCsv(DATA);
    if (fichiers.length === 0) console.log(jaune('Aucun fichier CSV trouvé dans data/.'));
  } else {
    fichiers = args.map(a => path.resolve(a));
  }

  for (const fichier of fichiers) {
    const resultat = verifierFichier(fichier);
    if (references && !references.has(path.resolve(fichier))) {
      resultat.avertissements.push('Ce fichier n\'est pas déclaré dans data/index.json : il n\'apparaîtra pas dans le menu.');
    }
    afficher(path.relative(process.cwd(), fichier) || fichier, resultat);
    totalErreurs += resultat.erreurs.length;
    totalAvertissements += resultat.avertissements.length;
  }

  console.log('');
  if (totalErreurs === 0) {
    console.log(vert(`Aucune erreur bloquante${totalAvertissements ? ` (${totalAvertissements} avertissement(s))` : ''}. Tu peux publier.`));
  } else {
    console.log(rouge(`${totalErreurs} erreur(s) à corriger avant de publier.`));
  }
  process.exit(totalErreurs === 0 ? 0 : 1);
}

main();
