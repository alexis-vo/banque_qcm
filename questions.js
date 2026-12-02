// ==========================================================================
// questions.js — chargement des quiz (CSV NotebookLM ou ancien JSON) et correction
//
// Modèle interne d'une question, quel que soit le format source :
//   {
//     type: 'single' | 'multiple' | 'short',
//     enonce, explication,
//     options, correctes            // single / multiple (correctes = indices des bonnes options)
//     modele, reponsesAcceptees,    // short (réponse modèle, variantes acceptées)
//     pointsCles                    // short (critères d'auto-évaluation)
//   }
// ==========================================================================

// Mettre à false pour ne plus retirer de points quand une case fausse est cochée
const PENALITE_CASES_FAUSSES = true;

// Valeurs de la colonne "Type" du CSV NotebookLM
// ("Multiple choice" = une seule bonne réponse ; "Multiple select" = plusieurs)
const TYPES_CSV = {
  'multiple choice': 'single',
  'multiple select': 'multiple',
  'short answer': 'short'
};

// ---------- Utilitaires de texte ----------

// Minuscules, sans accents, espaces uniformisés : sert à comparer des réponses courtes
function normaliser(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ');
}

// Découpe une cellule multi-lignes en lignes non vides
function decouperLignes(texte) {
  return String(texte || '')
    .split(/\r?\n/)
    .map(ligne => ligne.trim())
    .filter(Boolean);
}

// "1. foo\n2. bar" -> ["foo", "bar"] (supporte aussi une option sur plusieurs lignes)
function decouperOptions(texte) {
  return String(texte || '')
    .split(/\r?\n(?=\s*\d+\.\s)/)
    .map(option => option.replace(/^\s*\d+\.\s+/, '').trim())
    .filter(Boolean);
}

// Retrouve l'indice d'une option à partir de son texte (égalité exacte, puis normalisée)
function trouverOption(options, texte) {
  const exact = options.indexOf(texte.trim());
  if (exact !== -1) return exact;
  return options.findIndex(option => normaliser(option) === normaliser(texte));
}

// ---------- Conversion vers le modèle interne ----------

function questionDepuisLigneCsv(ligne, numero) {
  const typeBrut = String(ligne['Type'] || '').trim();
  const type = TYPES_CSV[typeBrut.toLowerCase()];
  if (!type) {
    throw new Error(`Question ${numero} : type inconnu « ${typeBrut} ».`);
  }

  const question = {
    type,
    enonce: String(ligne['Question'] || '').trim(),
    explication: String(ligne['Rationale'] || '').trim()
  };

  if (type === 'short') {
    question.modele = String(ligne['Correct answer'] || '').trim();
    question.reponsesAcceptees = [question.modele, ...decouperLignes(ligne['Also accepted'])];
    question.pointsCles = decouperLignes(ligne['Key points']);
    return question;
  }

  question.options = decouperOptions(ligne['Options']);
  const attendues = type === 'single'
    ? [String(ligne['Correct answer'] || '').trim()]
    : decouperLignes(ligne['Correct answer']);

  question.correctes = attendues.map(texte => {
    const indice = trouverOption(question.options, texte);
    if (indice === -1) {
      throw new Error(`Question ${numero} : la bonne réponse « ${texte.slice(0, 60)} » ne correspond à aucune option.`);
    }
    return indice;
  });
  return question;
}

// Ancien format JSON : reponse_correcte = indice, ou tableau d'indices
function questionDepuisJson(q) {
  const correctes = Array.isArray(q.reponse_correcte) ? q.reponse_correcte : [q.reponse_correcte];
  return {
    type: correctes.length > 1 ? 'multiple' : 'single',
    enonce: q.enonce,
    explication: q.explication || '',
    options: q.options,
    correctes
  };
}

// ---------- Chargement ----------

async function chargerQuestions(chemin) {
  const reponse = await fetch(chemin);
  if (!reponse.ok) {
    throw new Error(`Fichier introuvable (HTTP ${reponse.status}).`);
  }

  if (chemin.toLowerCase().endsWith('.csv')) {
    const texte = (await reponse.text()).replace(/^﻿/, '');
    const { data, errors } = Papa.parse(texte, { header: true, skipEmptyLines: true });
    if (errors.length) console.warn('Avertissements de lecture du CSV :', errors);
    return data.map((ligne, i) => questionDepuisLigneCsv(ligne, i + 1));
  }

  const json = await reponse.json();
  return json.questions.map(questionDepuisJson);
}

// ---------- Correction ----------

// Score d'une question à choix, entre 0 et 1.
// Chaque bonne case cochée vaut 1/n (n = nombre de bonnes réponses) ;
// chaque case fausse cochée retire 1/n (si PENALITE_CASES_FAUSSES) ; plancher à 0.
function scoreChoix(q, selection) {
  if (selection.length === 0) return 0;
  const bonnes = selection.filter(i => q.correctes.includes(i)).length;
  const fausses = selection.length - bonnes;
  const points = bonnes - (PENALITE_CASES_FAUSSES ? fausses : 0);
  return Math.max(0, points / q.correctes.length);
}

// Une réponse courte est validée automatiquement si elle égale (après normalisation)
// la réponse modèle ou l'une des variantes de la colonne "Also accepted".
function autoCorrigerCourte(q, saisie) {
  const reponse = normaliser(saisie);
  if (!reponse) return false;
  return q.reponsesAcceptees.some(acceptee => normaliser(acceptee) === reponse);
}
