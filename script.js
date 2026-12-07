// ---------- État global ----------
let questionsPoolComplet = [];   // toutes les questions du quiz chargé (avant tirage)
let titreChapitreActuel = '';

let config = {
  nb: 10,
  mode: 'classique',   // 'classique' | 'immediat' | 'revision'
  timed: false,
  dureeMinutes: 5,      // utilisé en mode classique (minuteur global)
  dureeSecondesParQuestion: 60 // utilisé en mode immediat (minuteur par question)
};

let currentQuizData = null;      // { titre_chapitre, questions } : le tirage en cours
let currentQIndex = 0;           // index de la question affichée en mode immediat
let scores = [];                 // points par question (0 à 1), même ordre que currentQuizData.questions

let timerId = null;
let timeLeft = 0;

// ---------- Utilitaires ----------

// Échappe & < > pour que le LaTeX (ex: "d(x,y) < r") ne soit jamais interprété
// comme du HTML. Sans ça, un "<" dans une formule tronque le reste du texte
// inséré via innerHTML avant même que MathJax ait pu le lire.
function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

// Texte affiché dans l'appli : échappe le HTML, puis reconnaît
//   ```  bloc de code (plusieurs lignes) ```   et   `code en ligne`
// Le contenu du code n'est jamais lu comme du HTML ni comme du LaTeX.
function formaterTexte(str) {
  const parties = String(str).split(/```[^\n]*\n?([\s\S]*?)\n?```\n?/);
  // split avec groupe capturant : indices pairs = texte normal, impairs = contenu d'un bloc de code
  return parties.map((morceau, i) => {
    if (i % 2 === 1) return `<pre class="code"><code>${escapeHtml(morceau)}</code></pre>`;
    // retire le retour à la ligne qui précède un bloc, pour ne pas laisser de ligne vide
    const texte = i < parties.length - 1 ? morceau.replace(/\n$/, '') : morceau;
    return escapeHtml(texte).replace(/`([^`\n]+)`/g, '<code class="inline">$1</code>');
  }).join('');
}

// 0.6666 -> "0,67"
function formaterScore(valeur) {
  return Number(valeur.toFixed(2)).toLocaleString('fr-FR');
}

// Renvoie une promesse (terminée quand les formules sont affichées), ou undefined si MathJax n'est pas prêt
function typeset(cible) {
  if (window.MathJax && MathJax.typesetPromise) {
    return MathJax.typesetPromise(cible ? [cible] : undefined).catch(() => {});
  }
}

// ---------- Mode quiz (plein écran) et bouton d'action ----------

function entrerModeQuiz() {
  document.body.classList.add('en-quiz');
  window.scrollTo({ top: 0 });
}

function sortirModeQuiz() {
  document.body.classList.remove('en-quiz');
}

function montrerBouton(texte, action) {
  const bouton = document.getElementById('submit-btn');
  bouton.style.display = 'block';
  bouton.innerText = texte;
  bouton.onclick = action;
  document.querySelector('.action-bar').style.display = 'block';
}

function masquerBouton() {
  document.getElementById('submit-btn').style.display = 'none';
  document.querySelector('.action-bar').style.display = 'none';
}

function melanger(tableau) {
  const copie = [...tableau];
  for (let i = copie.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copie[i], copie[j]] = [copie[j], copie[i]];
  }
  return copie;
}

// ---------- Menu principal ----------

async function initMenu() {
  const container = document.getElementById('menu-container');
  try {
    const response = await fetch('data/index.json');
    const data = await response.json();
    container.innerHTML = '';
    data.matieres.forEach(mat => {
      const carte = document.createElement('div');
      carte.className = 'matiere-card';

      const titre = document.createElement('h3');
      titre.textContent = mat.nom;
      carte.appendChild(titre);

      mat.chapitres.forEach(chap => {
        const bouton = document.createElement('button');
        bouton.className = 'chapitre-btn';
        bouton.textContent = chap.titre;
        bouton.addEventListener('click', () => chargerChapitre(mat.dossier, chap.fichier, chap.titre));
        carte.appendChild(bouton);
      });

      container.appendChild(carte);
    });
  } catch (error) {
    container.innerHTML = `<p class="incorrect">Erreur lors du chargement des cours. (Vérifiez que vous utilisez un serveur local).</p>`;
    console.error(error);
  }
}

// Charger un quiz (CSV ou JSON) : on affiche ensuite l'écran de réglages
async function chargerChapitre(dossier, fichier, titre) {
  try {
    questionsPoolComplet = await chargerQuestions(encodeURI(`data/${dossier}/${fichier}`));
    titreChapitreActuel = titre;
    afficherOptions();
  } catch (error) {
    console.error('Erreur interceptée :', error);
    alert(`Impossible de charger ce quiz.\n${error.message}`);
  }
}

// ---------- Écran de réglages ----------

function afficherOptions() {
  sortirModeQuiz();
  document.getElementById('selector-section').style.display = 'none';
  document.getElementById('quiz-section').style.display = 'none';
  document.getElementById('options-section').style.display = 'block';

  document.getElementById('options-title').innerText = titreChapitreActuel;

  const maxDispo = Math.min(20, questionsPoolComplet.length);
  const nbInput = document.getElementById('nb-questions');
  nbInput.max = maxDispo;
  if (parseInt(nbInput.value) > maxDispo) nbInput.value = maxDispo;
  document.getElementById('max-questions').innerText = maxDispo;

  mettreAJourVisibiliteReglages();
}

function toggleTempsLimiteInput() {
  const checked = document.getElementById('temps-limite-check').checked;
  document.getElementById('temps-limite-wrapper').style.display = checked ? 'block' : 'none';
}

// Ajuste le libellé de durée selon le mode (minutes en classique, secondes/question en immediat)
function mettreAJourLabelDuree() {
  const mode = document.querySelector('input[name="mode-quiz"]:checked').value;
  const label = document.getElementById('temps-limite-label');
  const input = document.getElementById('temps-limite-valeur');
  if (mode === 'immediat') {
    label.innerText = 'Durée par question (secondes)';
    input.value = 60;
    input.min = 5;
  } else {
    label.innerText = 'Durée totale (minutes)';
    input.value = 5;
    input.min = 1;
  }
}

// Le mode "revision" n'a pas besoin de nombre de questions limité ni de minuteur
function mettreAJourVisibiliteReglages() {
  const mode = document.querySelector('input[name="mode-quiz"]:checked').value;
  const nbRow = document.getElementById('nb-questions-row');
  const timedRow = document.getElementById('temps-limite-row');

  if (mode === 'revision') {
    nbRow.style.display = 'none';
    timedRow.style.display = 'none';
    document.getElementById('temps-limite-check').checked = false;
    toggleTempsLimiteInput();
  } else {
    nbRow.style.display = 'block';
    timedRow.style.display = 'block';
    mettreAJourLabelDuree();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('input[name="mode-quiz"]').forEach(r => {
    r.addEventListener('change', mettreAJourVisibiliteReglages);
  });

  // Auto-évaluation des réponses courtes : chaque point clé coché fait monter le score.
  // Écouteur unique sur le conteneur, car son contenu est régénéré à chaque question.
  document.getElementById('questions-container').addEventListener('change', (event) => {
    if (!event.target.classList.contains('keypoint')) return;
    const index = parseInt(event.target.dataset.q);
    const cases = document.querySelectorAll(`.keypoint[data-q="${index}"]`);
    const cochees = [...cases].filter(c => c.checked).length;
    scores[index] = cochees / cases.length;
    const affichage = document.getElementById(`kp-score-${index}`);
    if (affichage) affichage.textContent = `Score de cette question : ${formaterScore(scores[index])} / 1`;
    rafraichirScore();
  });
});

// Lit les réglages choisis, tire les questions et lance le quiz
function demarrerQuiz() {
  const nb = parseInt(document.getElementById('nb-questions').value) || 10;
  const mode = document.querySelector('input[name="mode-quiz"]:checked').value;
  const timed = document.getElementById('temps-limite-check').checked;
  const dureeValeur = parseInt(document.getElementById('temps-limite-valeur').value) || 0;

  config.mode = mode;

  if (mode === 'revision') {
    config.timed = false;
  } else {
    config.nb = Math.max(1, Math.min(20, nb, questionsPoolComplet.length));
    config.timed = timed;
    if (mode === 'immediat') {
      config.dureeSecondesParQuestion = Math.max(5, dureeValeur);
    } else {
      config.dureeMinutes = Math.max(1, dureeValeur);
    }
  }

  lancerQuizAvecConfigActuelle();
}

// Relance un quiz avec la config déjà choisie (nouveau tirage), sans repasser par les réglages
function relancerMemeOptions() {
  lancerQuizAvecConfigActuelle();
}

// Retourne à l'écran de réglages (le pool de questions est déjà en mémoire, pas de refetch)
function changerOptions() {
  arreterTimer();
  document.getElementById('quiz-section').style.display = 'none';
  document.getElementById('results-container').style.display = 'none';
  afficherOptions();
}

function lancerQuizAvecConfigActuelle() {
  const questionsSelectionnees = config.mode === 'revision'
    ? [...questionsPoolComplet]
    : melanger(questionsPoolComplet).slice(0, config.nb);

  currentQuizData = {
    titre_chapitre: titreChapitreActuel,
    questions: questionsSelectionnees
  };

  currentQIndex = 0;
  scores = new Array(questionsSelectionnees.length).fill(0);

  document.getElementById('options-section').style.display = 'none';
  document.getElementById('quiz-section').style.display = 'block';
  document.getElementById('quiz-title').innerText = currentQuizData.titre_chapitre;
  document.getElementById('results-container').style.display = 'none';
  document.getElementById('results-container').innerHTML = '';
  masquerBouton();
  entrerModeQuiz();

  if (config.mode === 'classique') {
    renderQuiz();
  } else if (config.mode === 'immediat') {
    renderQuestionUnique(0);
  } else {
    renderRevision();
  }
}

// ---------- Rendu d'une question (commun aux trois modes) ----------

function titreQuestionHtml(libelle, q) {
  return `<div class="question-title">${libelle} : ${formaterTexte(q.enonce)}</div>`;
}

// Zone de réponse : champ texte (short), cases à cocher (multiple) ou boutons radio (single)
function reponseHtml(q, name) {
  if (q.type === 'short') {
    return `<textarea class="short-input" name="${name}" rows="3" placeholder="Votre réponse"></textarea>`;
  }

  const type = q.type === 'multiple' ? 'checkbox' : 'radio';
  let html = q.type === 'multiple' ? `<p class="multi-hint">Plusieurs réponses possibles</p>` : '';
  html += `<div class="options">`;
  q.options.forEach((opt, oIndex) => {
    html += `<label><input type="${type}" name="${name}" value="${oIndex}"> <span>${formaterTexte(opt)}</span></label>`;
  });
  html += `</div>`;
  return html;
}

// Indices cochés pour un groupe d'inputs
function lireSelection(name) {
  return [...document.querySelectorAll(`input[name="${name}"]:checked`)]
    .map(input => parseInt(input.value));
}

// Fige les champs de réponse une fois la question corrigée
function verrouillerReponses() {
  document.querySelectorAll('#questions-container [name^="question-"]').forEach(el => el.disabled = true);
}

// ---------- Correction d'une question ----------

function explicationHtml(q) {
  if (!q.explication) return '';
  return `<div class="rationale"><strong>Explication :</strong> <span class="multiline">${formaterTexte(q.explication)}</span></div>`;
}

// Retourne { score, html } pour la question q (index = position dans le quiz)
function evaluerQuestion(q, name, index) {
  if (q.type === 'short') {
    return evaluerCourte(q, document.querySelector(`[name="${name}"]`).value, index);
  }

  const selection = lireSelection(name);
  const score = scoreChoix(q, selection);

  let html;
  if (selection.length === 0) {
    html = `<p class="incorrect">Aucune réponse sélectionnée.</p>`;
  } else if (score === 1) {
    html = `<p class="correct">Bonne réponse.</p>`;
  } else if (score === 0) {
    html = `<p class="incorrect">Mauvaise réponse.</p>`;
  } else {
    html = `<p class="partial">Réponse partielle : ${formaterScore(score)} / 1.</p>`;
  }

  if (q.type === 'multiple' && score < 1) {
    const liste = q.correctes.map(i => `<li>${escapeHtml(q.options[i])}</li>`).join('');
    html += `<div class="rationale"><strong>Bonnes réponses :</strong><ul>${liste}</ul></div>`;
  }

  return { score, html: html + explicationHtml(q) };
}

// Réponse courte : validée automatiquement si elle correspond, sinon auto-évaluation
// par points clés (le score monte de 1/n à chaque point coché).
function evaluerCourte(q, saisie, index) {
  if (autoCorrigerCourte(q, saisie)) {
    return { score: 1, html: `<p class="correct">Bonne réponse.</p>` + explicationHtml(q) };
  }

  const points = q.pointsCles.length ? q.pointsCles : ['Ma réponse est correcte'];
  let html = `<div class="rationale"><strong>Réponse attendue :</strong> <span class="multiline">${formaterTexte(q.modele)}</span></div>`;
  html += `<div class="keypoints"><p class="keypoints-title">Auto-évaluation : cochez ce que contient votre réponse</p>`;
  points.forEach(point => {
    html += `<label><input type="checkbox" class="keypoint" data-q="${index}"> <span>${escapeHtml(point)}</span></label>`;
  });
  html += `<p class="keypoints-score" id="kp-score-${index}">Score de cette question : 0 / 1</p>`;
  html += `</div>`;

  return { score: 0, html: html + explicationHtml(q) };
}

// ---------- Mode classique (toutes les questions, correction à la fin) ----------

function renderQuiz() {
  const container = document.getElementById('questions-container');
  let html = '';
  currentQuizData.questions.forEach((q, qIndex) => {
    html += `<div class="question-card" id="q-card-${qIndex}">`;
    html += titreQuestionHtml(`Question ${qIndex + 1}`, q);
    html += reponseHtml(q, `question-${qIndex}`);
    html += `<div id="feedback-${qIndex}"></div></div>`;
  });
  container.innerHTML = html;

  montrerBouton('Valider mes réponses', () => validerQuiz());

  typeset(container);

  if (config.timed) {
    demarrerTimer(config.dureeMinutes * 60, () => validerQuiz(), 'timer-display');
  } else {
    document.getElementById('timer-display').style.display = 'none';
  }
}

function validerQuiz() {
  arreterTimer();
  verrouillerReponses();

  currentQuizData.questions.forEach((q, qIndex) => {
    const resultat = evaluerQuestion(q, `question-${qIndex}`, qIndex);
    scores[qIndex] = resultat.score;
    document.getElementById(`feedback-${qIndex}`).innerHTML = resultat.html;
  });

  typeset();
  afficherResultatsFinal();
}

// ---------- Mode immédiat (shot by shot) ----------

function renderQuestionUnique(index) {
  const q = currentQuizData.questions[index];
  const container = document.getElementById('questions-container');

  let html = `<div class="question-card" id="q-card-0">`;
  html += titreQuestionHtml(`Question ${index + 1} / ${currentQuizData.questions.length}`, q);
  html += reponseHtml(q, 'question-0');
  html += `<div id="feedback-0"></div></div>`;
  container.innerHTML = html;

  // Chaque nouvelle question repart du haut de la page
  window.scrollTo({ top: 0 });

  montrerBouton('Valider cette réponse', () => evaluerQuestionUnique(index));

  typeset(container);

  if (config.timed) {
    demarrerTimer(config.dureeSecondesParQuestion, () => evaluerQuestionUnique(index), 'timer-display');
  } else {
    document.getElementById('timer-display').style.display = 'none';
  }
}

function evaluerQuestionUnique(index) {
  arreterTimer();
  verrouillerReponses();

  const q = currentQuizData.questions[index];
  const resultat = evaluerQuestion(q, 'question-0', index);
  scores[index] = resultat.score;
  document.getElementById('feedback-0').innerHTML = resultat.html;

  const isLast = index === currentQuizData.questions.length - 1;
  montrerBouton(
    isLast ? 'Voir les résultats' : 'Question suivante',
    isLast ? () => afficherResultatsFinal() : () => questionSuivante()
  );

  // Une fois les formules affichées, on amène la correction à l'écran
  Promise.resolve(typeset()).then(() => {
    const correction = document.getElementById('feedback-0');
    if (correction) correction.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}

function questionSuivante() {
  currentQIndex++;
  renderQuestionUnique(currentQIndex);
}

// ---------- Mode révision (toutes les questions, réponses visibles) ----------

function renderRevision() {
  const container = document.getElementById('questions-container');
  let html = '';

  currentQuizData.questions.forEach((q, qIndex) => {
    html += `<div class="question-card revision-card">`;
    html += titreQuestionHtml(`Question ${qIndex + 1}`, q);

    if (q.type === 'short') {
      html += `<div class="rationale"><strong>Réponse attendue :</strong> <span class="multiline">${formaterTexte(q.modele)}</span></div>`;
      if (q.pointsCles.length) {
        const liste = q.pointsCles.map(p => `<li>${escapeHtml(p)}</li>`).join('');
        html += `<div class="rationale"><strong>Points clés :</strong><ul>${liste}</ul></div>`;
      }
    } else {
      const type = q.type === 'multiple' ? 'checkbox' : 'radio';
      if (q.type === 'multiple') {
        html += `<p class="multi-hint">Plusieurs réponses possibles</p>`;
      }
      html += `<div class="options">`;
      q.options.forEach((opt, oIndex) => {
        const estCorrecte = q.correctes.includes(oIndex);
        html += `<label class="${estCorrecte ? 'option-correcte' : ''}">
          <input type="${type}" disabled ${estCorrecte ? 'checked' : ''}>
          <span>${formaterTexte(opt)}</span>
          ${estCorrecte ? '<span class="badge-correcte">Réponse correcte</span>' : ''}
        </label>`;
      });
      html += `</div>`;
    }

    html += explicationHtml(q);
    html += `</div>`;
  });
  container.innerHTML = html;

  masquerBouton();
  document.getElementById('timer-display').style.display = 'none';

  typeset(container);

  const resultsDiv = document.getElementById('results-container');
  resultsDiv.style.display = 'block';
  resultsDiv.innerHTML = `
    <div class="results-actions">
      <button class="btn" onclick="changerOptions()">Changer les réglages</button>
      <button class="btn-back" onclick="retourMenu()">Retour au menu</button>
    </div>
  `;
}

// ---------- Résultats & relance ----------

function scoreTotal() {
  return scores.reduce((somme, s) => somme + s, 0);
}

// Met à jour l'affichage du score (appelé aussi à chaque point clé coché)
function rafraichirScore() {
  const el = document.getElementById('score-final');
  if (el) {
    el.textContent = `Score final : ${formaterScore(scoreTotal())} / ${scores.length}`;
  }
}

function afficherResultatsFinal() {
  arreterTimer();
  document.getElementById('timer-display').style.display = 'none';
  masquerBouton();

  const resultsDiv = document.getElementById('results-container');
  resultsDiv.style.display = 'block';
  resultsDiv.innerHTML = `
    <h3 id="score-final"></h3>
    <p>Retrouvez les corrections détaillées ci-dessus. Le score se met à jour quand vous cochez les points clés des réponses courtes.</p>
    <div class="results-actions">
      <button class="btn" onclick="relancerMemeOptions()">Recommencer (mêmes réglages)</button>
      <button class="btn" onclick="changerOptions()">Changer les réglages</button>
      <button class="btn-back" onclick="retourMenu()">Retour au menu</button>
    </div>
  `;
  rafraichirScore();
  window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
}

// ---------- Minuteur générique ----------

function demarrerTimer(dureeSecondes, onExpire, displayElementId) {
  arreterTimer();
  timeLeft = dureeSecondes;
  const display = document.getElementById(displayElementId);
  display.style.display = 'block';
  mettreAJourAffichageTimer(displayElementId);

  timerId = setInterval(() => {
    timeLeft--;
    mettreAJourAffichageTimer(displayElementId);
    if (timeLeft <= 0) {
      clearInterval(timerId);
      timerId = null;
      onExpire();
    }
  }, 1000);
}

function arreterTimer() {
  if (timerId) {
    clearInterval(timerId);
    timerId = null;
  }
}

function mettreAJourAffichageTimer(displayElementId) {
  const el = document.getElementById(displayElementId);
  if (!el) return;
  const m = Math.floor(timeLeft / 60);
  const s = timeLeft % 60;
  el.innerText = `Temps restant : ${m}:${s.toString().padStart(2, '0')}`;
}

// ---------- Navigation ----------

function retourMenu() {
  arreterTimer();
  sortirModeQuiz();
  document.getElementById('quiz-section').style.display = 'none';
  document.getElementById('options-section').style.display = 'none';
  document.getElementById('selector-section').style.display = 'block';
}

window.onload = initMenu;
