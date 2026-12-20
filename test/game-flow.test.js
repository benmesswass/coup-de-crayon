'use strict';

// Intégration : vrai serveur, vrais clients Socket.io. Vérifie le contrat API, le relais du dessin,
// qu'aucun joueur ne reçoit le mot avant de l'avoir trouvé, l'arrivée en cours de partie et le classement.
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { createApp } = require('../src/server');
const { createLogger } = require('../src/observability');

const logs = [];
const logger = createLogger({ level: 'info', out: { write: (line) => logs.push(JSON.parse(line)) } });

function client(url) {
  const c = connect(url, { transports: ['websocket'], forceNew: true });
  c.states = [];
  c.draws = [];
  c.canvas = null;
  c.on('state', (s) => c.states.push(s));
  c.on('draw', (op) => c.draws.push(op));
  c.on('canvas', (cv) => { c.canvas = cv; });
  return c;
}
const call = (c, event, data = {}) => new Promise((resolve) => c.emit(event, data, resolve));
const last = (c) => c.states.at(-1);
function waitFor(c, predicate, label, ms = 5000) {
  return new Promise((resolve, reject) => {
    const check = () => { const s = last(c); if (s && predicate(s)) { clearInterval(t); clearTimeout(l); resolve(s); } };
    const t = setInterval(check, 5);
    const l = setTimeout(() => { clearInterval(t); reject(new Error(`timeout: ${label}`)); }, ms);
    check();
  });
}

test('une partie complète : choix, dessin relayé, devinettes, arrivée en cours, fin et classement', async (t) => {
  // 1 « seconde » de jeu = 20 ms : un dessin de 60 s dure 1,2 s.
  const { server, close, service } = createApp({ logger, rng: () => 0, timing: { msPerSec: 20 } });
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}`;
  const [a, b, c, late] = [client(url), client(url), client(url), client(url)];
  t.after(async () => { for (const x of [a, b, c, late]) x.close(); await close(); });

  const created = await call(a, 'room:create', { name: 'Alice' });
  const code = created.code;
  const ids = { [created.playerId]: a };
  for (const [x, name] of [[b, 'Bob'], [c, 'Chloé']]) ids[(await call(x, 'room:join', { code, name })).playerId] = x;
  const byId = (id) => ids[id];

  assert.equal((await call(b, 'lobby:settings', { settings: { rounds: 2 } })).error.code, 'NOT_HOST');
  assert.equal((await call(a, 'lobby:settings', { settings: { rounds: 9 } })).error.code, 'INVALID_INPUT');
  assert.equal((await call(a, 'lobby:settings', { settings: { rounds: 2, drawSec: 60, words: 'Tajine, couscous royal, x, tajine' } })).ok, true);
  assert.deepEqual(service.getRoom(code).settings.words, ['Tajine', 'couscous royal']);
  assert.equal((await call(a, 'game:start')).ok, true);

  // Tour 1 : le dessinateur choisit, dessine ; les autres reçoivent les traits en direct.
  const s1 = await waitFor(a, (s) => s.game?.phase === 'choose', 'choix');
  const drawer = byId(s1.game.drawer);
  const others = [a, b, c].filter((x) => x !== drawer);
  const choices = (await waitFor(drawer, (s) => s.game?.phase === 'choose', 'choix (dessinateur)')).game.choices;
  for (const o of [a, b, c]) await waitFor(o, (s) => s.game?.phase === 'choose', 'choix (tous)');
  assert.equal(choices.length, 3);
  assert.ok(choices.some((w) => ['Tajine', 'couscous royal'].includes(w)), 'un mot perso est proposé');
  for (const o of others) assert.equal(last(o).game.choices, null);
  assert.equal((await call(others[0], 'game:choose', { index: 0 })).error.code, 'NOT_YOUR_TURN');
  assert.equal((await call(drawer, 'game:choose', { index: 1 })).ok, true);
  const word = choices[1];
  await waitFor(others[0], (s) => s.game.phase === 'draw', 'dessin');

  drawer.emit('draw', { t: 'seg', s: 1, c: 0, w: 1, p: [10, 10, 500, 400] });
  drawer.emit('draw', { t: 'seg', s: 1, c: 0, w: 1, p: [900, 700] });
  assert.equal((await call(drawer, 'draw', { t: 'seg', s: 1, c: 0, w: 1, p: [2000, 1] })).error.code, 'INVALID_INPUT');
  assert.equal((await call(others[0], 'draw', { t: 'seg', s: 9, c: 0, w: 1, p: [1, 1] })).error.code, 'NOT_YOUR_TURN');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(others[1].draws.filter((op) => op.t === 'seg').length, 2);

  // Arrivée en cours : joue tout de suite et reçoit le dessin déjà fait.
  const lj = await call(late, 'room:join', { code, name: 'Dina' });
  ids[lj.playerId] = late;
  await waitFor(late, (s) => s.game?.players.some((p) => p.id === lj.playerId), 'arrivée');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(late.canvas.strokes[0].p, [10, 10, 500, 400, 900, 700]);

  // Devinettes : faux (visible), bon (le mot n'arrive qu'à celui qui a trouvé).
  assert.equal((await call(others[0], 'game:guess', { text: 'zzz' })).result, 'wrong');
  assert.equal((await call(others[0], 'game:guess', { text: word.toUpperCase() })).result, 'correct');
  await waitFor(others[0], (s) => s.game.word === word, 'mot vu par le trouveur');
  assert.equal(last(others[1]).game.word, null);
  assert.equal((await call(drawer, 'game:guess', { text: 'coucou' })).error.code, 'BAD_PHASE');

  // Le reste de la partie : chacun trouve tout de suite quand il devine, sinon le temps s'écoule.
  const everyone = [a, b, c, late];
  const deadline = Date.now() + 15000;
  while (last(a).game.phase !== 'over' && Date.now() < deadline) {
    const g = last(a).game;
    if (g.phase === 'choose') {
      const d = byId(g.drawer);
      const ds = last(d).game;
      if (ds?.phase === 'choose' && ds.choices) await call(d, 'game:choose', { index: 0 });
    } else if (g.phase === 'draw') {
      const d = byId(g.drawer);
      const w = last(d).game.word;
      if (w) for (const x of everyone) if (x !== d && !last(x).game.word) await call(x, 'game:guess', { text: w });
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  const end = await waitFor(a, (s) => s.game.phase === 'over', 'fin');
  assert.ok(end.game.winners.length >= 1);
  for (const w of end.game.winners) assert.equal(end.scores[w].wins, 1);

  // Jamais de mot dans la vue d'un joueur qui devine encore (avant la révélation).
  for (const x of everyone) {
    for (const s of x.states) {
      const g = s.game;
      if (!g || g.phase !== 'draw' || g.word === null) continue;
      const me = g.players.find((p) => p.id === s.you);
      assert.ok(g.drawer === s.you || me.found, 'le mot n\'est connu que du dessinateur et des trouveurs');
    }
  }

  assert.equal((await call(a, 'game:reset')).ok, true);
  await waitFor(b, (s) => s.phase === 'lobby', 'salon');
  assert.deepEqual(logs.filter((l) => l.level === 'error'), []);
});
