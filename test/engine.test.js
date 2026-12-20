'use strict';

// Risques métier : bonne réponse reconnue (accents, pluriel), mot jamais divulgué par erreur,
// points cohérents, enchaînement des tours et des manches, départs en cours de partie.
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/game/engine');

const WORDS = ['éléphant', 'tour eiffel', 'chat', 'arc-en-ciel', 'pomme', 'vélo', 'bonhomme de neige'];
const P = ['a', 'b', 'c'];
const names = { a: 'A', b: 'B', c: 'C' };
const T0 = 1_000_000;
const newGame = (extra = {}) => engine.createGame({
  players: P, names, words: WORDS, rounds: 2, drawMs: 80_000, chooseMs: 15_000, revealMs: 6_000, rng: () => 0, now: T0, ...extra,
});

test('juge : accents, majuscules, tirets et pluriel acceptés ; presque ; faux', () => {
  assert.equal(engine.judge('éléphant', 'ELEPHANT'), 'correct');
  assert.equal(engine.judge('arc-en-ciel', 'arc en ciel'), 'correct');
  assert.equal(engine.judge('pomme', 'pommes'), 'correct');
  assert.equal(engine.judge('bonhomme de neige', 'Bonhomme de neige !'), 'correct');
  assert.equal(engine.judge('éléphant', 'elefant'), 'close');
  assert.equal(engine.judge('chat', 'un gros chat noir'), 'close', 'le mot dans une phrase ne doit pas être affiché aux autres');
  assert.equal(engine.judge('chat', 'chien'), 'wrong');
});

test('le premier dessinateur choisit parmi 3 mots ; le masque cache les lettres', () => {
  const g = newGame();
  assert.equal(g.phase, 'choose');
  assert.equal(g.drawer, 'a');
  assert.equal(g.choices.length, 3);
  assert.throws(() => engine.choose(g, 'b', 0, T0), { code: 'NOT_YOUR_TURN' });
  engine.choose(g, 'a', 0, T0 + 1000);
  assert.equal(g.phase, 'draw');
  const m = engine.mask(g);
  assert.equal(m.length, [...g.word].length);
  assert.ok(m.filter((ch) => ch === '_').length > 0);
});

test('bonne réponse : plus on trouve vite, plus on gagne ; le dessinateur marque aussi ; fin du tour quand tous ont trouvé', () => {
  const g = newGame();
  engine.choose(g, 'a', g.choices.indexOf('chat') >= 0 ? g.choices.indexOf('chat') : 0, T0);
  const word = g.word;
  assert.equal(engine.guess(g, 'b', 'zzz', T0 + 1000).result, 'wrong');
  const fast = engine.guess(g, 'b', word.toUpperCase(), T0 + 4000);
  assert.equal(fast.result, 'correct');
  assert.throws(() => engine.guess(g, 'b', word, T0 + 5000), { code: 'ALREADY_FOUND' });
  assert.throws(() => engine.guess(g, 'a', 'test', T0 + 5000), { code: 'BAD_PHASE' });
  const slow = engine.guess(g, 'c', word, T0 + 70_000);
  assert.ok(fast.points > slow.points, `${fast.points} > ${slow.points}`);
  assert.equal(g.phase, 'reveal');
  assert.equal(g.reason, 'all');
  assert.equal(g.scores.a, 100); // 2 trouveurs × 50
});

test('« presque » reste privé et ne compte pas comme trouvé', () => {
  const g = newGame();
  engine.choose(g, 'a', 0, T0);
  const typo = g.word.length >= 4 ? g.word.slice(0, -1) + 'z' : null;
  if (typo) {
    assert.equal(engine.guess(g, 'b', typo, T0 + 1000).result, 'close');
    assert.equal(g.found.b, undefined);
    assert.equal(g.chat.at(-1).kind, 'close');
  }
});

test('le temps : choix automatique, indices, fin du dessin, tour suivant, fin de partie', () => {
  const g = newGame({ rounds: 1 });
  assert.equal(engine.nextEventAt(g), T0 + 15_000);
  assert.equal(engine.tick(g, T0 + 15_000), true); // choix automatique
  assert.equal(g.phase, 'draw');
  const start = g.startedAt;
  let now = start;
  while (g.phase === 'draw') { now = engine.nextEventAt(g); engine.tick(g, now); }
  assert.equal(g.reason, 'time');
  assert.equal(now, start + 80_000);
  engine.tick(g, now + 6_000);
  assert.equal(g.drawer, 'b');
  // On termine les tours restants sans jouer.
  for (let i = 0; i < 20 && g.phase !== 'over'; i++) { now = engine.nextEventAt(g); engine.tick(g, now); }
  assert.equal(g.phase, 'over');
  assert.equal(g.turn, 3, 'chacun a dessiné une fois');
  assert.deepEqual(g.winners.sort(), ['a', 'b', 'c']);
});

test('le dessinateur part : le tour s\'arrête ; il ne reste qu\'un joueur : fin', () => {
  const g = newGame();
  engine.choose(g, 'a', 0, T0);
  engine.removePlayer(g, 'a', T0 + 1000);
  assert.equal(g.phase, 'reveal');
  assert.equal(g.reason, 'left');
  engine.removePlayer(g, 'b', T0 + 2000);
  assert.equal(g.phase, 'over');
  assert.deepEqual(g.winners, ['c']);
});

test('arrivée en cours de partie : joue tout de suite et dessinera dans la manche', () => {
  const g = newGame({ rounds: 1 });
  engine.addPlayer(g, 'd', 'D');
  let now = T0;
  const drawers = [];
  for (let i = 0; i < 30 && g.phase !== 'over'; i++) {
    if (g.phase === 'choose' && !drawers.includes(g.drawer)) drawers.push(g.drawer);
    now = engine.nextEventAt(g);
    engine.tick(g, now);
  }
  assert.deepEqual(drawers, ['a', 'b', 'c', 'd']);
});

test('dessin : seul le dessinateur, pendant le dessin ; annuler et effacer', () => {
  const g = newGame();
  assert.throws(() => engine.draw(g, 'a', { t: 'seg', s: 1, c: 0, w: 1, p: [1, 2] }), { code: 'BAD_PHASE' });
  engine.choose(g, 'a', 0, T0);
  assert.throws(() => engine.draw(g, 'b', { t: 'seg', s: 1, c: 0, w: 1, p: [1, 2] }), { code: 'NOT_YOUR_TURN' });
  engine.draw(g, 'a', { t: 'seg', s: 1, c: 0, w: 1, p: [1, 2, 3, 4] });
  engine.draw(g, 'a', { t: 'seg', s: 1, c: 0, w: 1, p: [5, 6] });
  engine.draw(g, 'a', { t: 'seg', s: 2, c: 3, w: 2, p: [7, 8] });
  assert.equal(g.strokes.length, 2);
  assert.deepEqual(g.strokes[0].p, [1, 2, 3, 4, 5, 6]);
  engine.draw(g, 'a', { t: 'undo' });
  assert.equal(g.strokes.length, 1);
  engine.draw(g, 'a', { t: 'clear' });
  assert.equal(g.strokes.length, 0);
});
