'use strict';

// Règles de Coup de Crayon, sans I/O : fonctions pures sur un objet "game".
// Le temps est passé en paramètre (now, en ms) : le module salles s'occupe des minuteurs.
// Un tour : le dessinateur choisit un mot parmi 3 (choose), dessine (draw), puis on révèle le mot (reveal).
const { GameError } = require('../errors');

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 10;
const CHOICES = 3;
const MAX_STROKES = 1500;
const MAX_POINTS = 60000; // coordonnées cumulées par dessin
const DRAWER_POINTS_PER_FINDER = 50;
const DRAWER_POINTS_MAX = 300;
const HINT_FRACTIONS = { 1: [0.55], 2: [0.45, 0.7], 3: [0.4, 0.6, 0.8] };

const bad = (message) => { throw new GameError('INVALID_MOVE', message); };
const nameOf = (g, id) => g.names[id] || '?';
const isLetter = (ch) => /[\p{L}\p{N}]/u.test(ch);

// Comparaison tolérante : sans accents, sans majuscules, ponctuation ignorée, pluriel en s/x accepté.
function normalize(s) {
  return String(s).toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
const singular = (s) => s.split(' ').map((w) => (w.length > 3 ? w.replace(/[sx]$/, '') : w)).join(' ');

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

// 'correct' | 'close' | 'wrong'. "close" n'est montré qu'à celui qui l'a tapé.
function judge(word, text) {
  const w = singular(normalize(word));
  const t = singular(normalize(text));
  if (!t) return 'wrong';
  if (t === w) return 'correct';
  if (` ${t} `.includes(` ${w} `)) return 'close'; // le mot est dans la phrase : on ne l'affiche pas aux autres
  const d = distance(t, w);
  if ((w.length >= 4 && d <= 1) || (w.length >= 7 && d <= 2)) return 'close';
  return 'wrong';
}

function createGame({ players, names, words, customWords = [], rounds = 3, drawMs = 80000, chooseMs = 15000, revealMs = 6000, rng = Math.random, now = Date.now() }) {
  if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
    throw new GameError('BAD_PLAYER_COUNT', `Il faut entre ${MIN_PLAYERS} et ${MAX_PLAYERS} joueurs.`);
  }
  if (!words.length) throw new GameError('NO_WORDS', 'Aucun mot disponible.');
  const g = {
    players: players.slice(),
    names: { ...names },
    scores: Object.fromEntries(players.map((id) => [id, 0])),
    gone: {},
    words: words.slice(),
    custom: customWords.slice(),
    used: new Set(),
    rounds,
    drawMs,
    chooseMs,
    revealMs,
    rng,
    round: 1,
    drawn: {},
    turn: 0,
    phase: 'choose',
    drawer: null,
    choices: [],
    word: null,
    startedAt: now,
    endsAt: now,
    found: {}, // { id: points } pour le tour en cours
    gain: {}, // points gagnés pendant le tour (affichés à la révélation)
    hintOrder: [],
    hintAt: [],
    hints: 0,
    strokes: [],
    points: 0,
    reason: null,
    winners: [],
    chat: [],
    chatCount: 0,
  };
  startTurn(g, now);
  return g;
}

const activePlayers = (g) => g.players.filter((id) => !g.gone[id]);
const guessers = (g) => activePlayers(g).filter((id) => id !== g.drawer);

function say(g, entry) {
  g.chatCount += 1;
  g.chat.push({ n: g.chatCount, ...entry }); // n : numéro d'ordre (le client sait ce qui est nouveau)
  if (g.chat.length > 80) g.chat.shift();
}

function shuffle(list, rng) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 3 mots jamais joués dans cette partie (s'il en reste), dont un mot perso quand il y en a.
function pickChoices(g) {
  const fresh = (list) => list.filter((w) => !g.used.has(w));
  const custom = shuffle(fresh(g.custom), g.rng);
  let pool = shuffle(fresh(g.words), g.rng);
  if (pool.length < CHOICES) pool = shuffle(g.words, g.rng);
  const picked = custom.length ? [custom[0]] : [];
  for (const w of pool) {
    if (picked.length >= CHOICES) break;
    if (!picked.includes(w)) picked.push(w);
  }
  return shuffle(picked, g.rng);
}

function nextDrawer(g) {
  return activePlayers(g).find((id) => !g.drawn[id]) || null;
}

function startTurn(g, now) {
  let drawer = nextDrawer(g);
  if (!drawer) {
    g.round += 1;
    g.drawn = {};
    if (g.round > g.rounds) return finish(g);
    drawer = nextDrawer(g);
  }
  g.turn += 1;
  g.drawn[drawer] = true;
  Object.assign(g, {
    phase: 'choose', drawer, choices: pickChoices(g), word: null, startedAt: now, endsAt: now + g.chooseMs,
    found: {}, gain: {}, hintOrder: [], hintAt: [], hints: 0, strokes: [], points: 0, reason: null,
  });
  say(g, { kind: 'system', text: `Manche ${g.round} : ${nameOf(g, drawer)} choisit un mot.` });
  return undefined;
}

function choose(g, id, index, now) {
  if (g.phase !== 'choose') throw new GameError('BAD_PHASE', "Ce n'est pas le moment.");
  if (id !== g.drawer) throw new GameError('NOT_YOUR_TURN', "Ce n'est pas toi qui dessines.");
  if (!Number.isInteger(index) || index < 0 || index >= g.choices.length) bad('Choix invalide.');
  g.word = g.choices[index];
  g.used.add(g.word);
  g.phase = 'draw';
  g.startedAt = now;
  g.endsAt = now + g.drawMs;
  // Indices : des lettres se dévoilent au fil du temps (jamais toutes).
  const letters = [...g.word].map((ch, i) => (isLetter(ch) ? i : -1)).filter((i) => i >= 0);
  const n = letters.length <= 3 ? 0 : letters.length <= 5 ? 1 : letters.length <= 8 ? 2 : 3;
  g.hintOrder = shuffle(letters, g.rng).slice(0, n);
  g.hintAt = (HINT_FRACTIONS[n] || []).map((f) => now + Math.round(f * g.drawMs));
  say(g, { kind: 'system', text: `${nameOf(g, id)} dessine !` });
}

// Fait avancer le temps : choix automatique, indices, fin du temps, tour suivant.
function tick(g, now) {
  if (g.phase === 'choose' && now >= g.endsAt) {
    choose(g, g.drawer, Math.floor(g.rng() * g.choices.length), now);
    return true;
  }
  if (g.phase === 'draw') {
    let changed = false;
    while (g.hints < g.hintAt.length && now >= g.hintAt[g.hints]) { g.hints += 1; changed = true; }
    if (now >= g.endsAt) { endTurn(g, now, 'time'); return true; }
    return changed;
  }
  if (g.phase === 'reveal' && now >= g.endsAt) {
    startTurn(g, now);
    return true;
  }
  return false;
}

function nextEventAt(g) {
  if (g.phase === 'choose' || g.phase === 'reveal') return g.endsAt;
  if (g.phase === 'draw') return g.hints < g.hintAt.length ? Math.min(g.hintAt[g.hints], g.endsAt) : g.endsAt;
  return null;
}

// Une proposition (ou un simple message hors dessin). Renvoie { result, points? }.
function guess(g, id, text, now) {
  if (!g.players.includes(id) || g.gone[id]) throw new GameError('NOT_PLAYING', 'Tu ne joues pas cette partie.');
  if (g.phase === 'over') throw new GameError('BAD_PHASE', 'La partie est terminée.');
  if (g.phase !== 'draw') {
    if (g.phase === 'choose' && id === g.drawer) throw new GameError('BAD_PHASE', 'Choisis ton mot !');
    say(g, { kind: 'chat', id, text });
    return { result: 'chat' };
  }
  if (id === g.drawer) throw new GameError('BAD_PHASE', 'Tu dessines : pas de message pendant ton tour.');
  if (g.found[id] !== undefined) throw new GameError('ALREADY_FOUND', 'Tu as déjà trouvé : attends les autres.');
  const verdict = judge(g.word, text);
  if (verdict === 'close') {
    say(g, { kind: 'close', id, text });
    return { result: 'close' };
  }
  if (verdict === 'wrong') {
    say(g, { kind: 'guess', id, text });
    return { result: 'wrong' };
  }
  const remaining = Math.max(0, g.endsAt - now) / g.drawMs;
  const points = Math.max(50, Math.round((100 + 300 * remaining) / 10) * 10);
  g.found[id] = points;
  g.gain[id] = points;
  g.scores[id] += points;
  say(g, { kind: 'found', id, text: `${nameOf(g, id)} a trouvé !` });
  if (guessers(g).every((p) => g.found[p] !== undefined)) endTurn(g, now, 'all');
  return { result: 'correct', points };
}

function endTurn(g, now, reason) {
  const finders = Object.keys(g.found).length;
  const pts = g.drawer && !g.gone[g.drawer] ? Math.min(DRAWER_POINTS_MAX, finders * DRAWER_POINTS_PER_FINDER) : 0;
  if (pts) {
    g.scores[g.drawer] += pts;
    g.gain[g.drawer] = pts;
  }
  g.phase = 'reveal';
  g.reason = reason;
  g.endsAt = now + g.revealMs;
  g.hints = g.hintAt.length;
  if (g.word) say(g, { kind: 'system', text: `Le mot était : ${g.word}.` });
  else say(g, { kind: 'system', text: `${nameOf(g, g.drawer)} est parti avant de choisir.` });
}

function finish(g) {
  g.phase = 'over';
  g.drawer = null;
  g.endsAt = null;
  const alive = activePlayers(g);
  const best = Math.max(...alive.map((id) => g.scores[id]));
  g.winners = alive.filter((id) => g.scores[id] === best);
  say(g, { kind: 'system', text: `Fin de la partie ! Victoire de ${g.winners.map((id) => nameOf(g, id)).join(' et ')}.` });
}

// Arrivée en cours de partie : on joue tout de suite, et on dessinera à son tour.
function addPlayer(g, id, name) {
  if (g.players.includes(id)) { delete g.gone[id]; return; }
  if (activePlayers(g).length >= MAX_PLAYERS) throw new GameError('ROOM_FULL', `${MAX_PLAYERS} joueurs maximum.`);
  g.players.push(id);
  g.names[id] = name;
  g.scores[id] = 0;
  say(g, { kind: 'system', text: `${name} rejoint la partie.` });
}

function removePlayer(g, id, now) {
  if (!g.players.includes(id) || g.gone[id] || g.phase === 'over') return;
  g.gone[id] = true;
  say(g, { kind: 'system', text: `${nameOf(g, id)} a quitté la partie.` });
  if (activePlayers(g).length < MIN_PLAYERS) { finish(g); return; }
  if ((g.phase === 'choose' || g.phase === 'draw') && g.drawer === id) { endTurn(g, now, 'left'); return; }
  if (g.phase === 'draw' && guessers(g).every((p) => g.found[p] !== undefined)) endTurn(g, now, 'all');
}

// ---------- dessin ----------
// Opérations : { t:'seg', s, c, w, p:[x,y,...] } (ajoute des points au trait s), { t:'undo' }, { t:'clear' }.
function draw(g, id, op) {
  if (g.phase !== 'draw') throw new GameError('BAD_PHASE', "On ne dessine pas en ce moment.");
  if (id !== g.drawer) throw new GameError('NOT_YOUR_TURN', "Ce n'est pas toi qui dessines.");
  if (op.t === 'clear') { g.strokes = []; g.points = 0; return op; }
  if (op.t === 'undo') {
    const last = g.strokes.pop();
    if (last) g.points -= last.p.length;
    return op;
  }
  if (g.points + op.p.length > MAX_POINTS) bad('Dessin trop chargé : efface un peu.');
  let stroke = g.strokes.at(-1)?.s === op.s ? g.strokes.at(-1) : g.strokes.find((x) => x.s === op.s);
  if (!stroke) {
    if (g.strokes.length >= MAX_STROKES) bad('Trop de traits : efface un peu.');
    stroke = { s: op.s, c: op.c, w: op.w, p: [] };
    g.strokes.push(stroke);
  }
  for (const v of op.p) stroke.p.push(v);
  g.points += op.p.length;
  return op;
}

// Masque du mot : lettres cachées ('_') sauf indices ; espaces, tirets et apostrophes visibles.
function mask(g) {
  if (!g.word) return [];
  const shown = new Set(g.hintOrder.slice(0, g.hints));
  return [...g.word].map((ch, i) => (!isLetter(ch) || shown.has(i) ? ch : '_'));
}

module.exports = {
  MIN_PLAYERS, MAX_PLAYERS,
  normalize, judge, createGame, choose, tick, nextEventAt, guess, addPlayer, removePlayer, draw, mask,
  activePlayers,
};
