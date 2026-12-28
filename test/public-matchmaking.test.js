'use strict';

// Parties publiques / matchmaking : deux clients publics tombent dans le même
// salon (chaque jeu), démarrage automatique, endpoints de présence sans
// donnée personnelle, anti-abus pseudo, nettoyage et reconnexion.
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { createApp } = require('../src/server');
const { createLogger } = require('../src/observability');

const logger = createLogger({ level: 'error', out: { write: () => {} } });

function client(url) {
  const c = connect(url, { transports: ['websocket'], forceNew: true });
  c.states = [];
  c.on('state', (s) => c.states.push(s));
  return c;
}
const call = (c, event, data = {}) => new Promise((resolve) => c.emit(event, data, resolve));
const last = (c) => c.states.at(-1);
function waitFor(c, predicate, label, ms = 8000) {
  return new Promise((resolve, reject) => {
    const check = () => { const s = last(c); if (s && predicate(s)) { clearInterval(t); clearTimeout(l); resolve(s); } };
    const t = setInterval(check, 5);
    const l = setTimeout(() => { clearInterval(t); reject(new Error(`timeout: ${label}`)); }, ms);
    check();
  });
}
async function startApp(t, timing = {}) {
  const app = createApp({
    logger,
    timing: { publicCountdownMs: 120, chatsPublicWaitMs: 150, chatsPublicCountdownMs: 120, publicEmptyGraceMs: 60, ...timing },
  });
  await new Promise((r) => app.server.listen(0, r));
  const url = `http://localhost:${app.server.address().port}`;
  const clients = [];
  t.after(async () => { for (const c of clients) c.close(); await app.close(); });
  return { ...app, url, mk: (u = url) => { const c = client(u); clients.push(c); return c; } };
}

test('Coup de Crayon public : même salon pour deux clients, présence, démarrage auto', async (t) => {
  const { url, mk } = await startApp(t);
  const [a, b, priv] = [mk(), mk(), mk()];

  const first = await call(a, 'room:join-public', { name: 'Alice' });
  assert.equal(first.ok, true);
  assert.equal(first.public, true);
  assert.equal(first.created, true);
  await call(priv, 'room:create', { name: 'Privé' }); // ne doit pas apparaître en public

  const res = await fetch(`${url}/api/public-status`);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  const status = await res.json();
  assert.deepEqual(Object.keys(status).sort(), ['online', 'publicRooms', 'waiting']);
  assert.ok(status.online >= 3, `online=${status.online}`);
  assert.equal(status.waiting, 1);
  assert.deepEqual(status.publicRooms, [{ code: first.code, players: 1, min: 2, max: 10 }]);

  // Pseudo déjà pris : suffixé, pas bloqué. Pseudo abusif : refusé.
  const second = await call(b, 'room:join-public', { name: 'Alice' });
  assert.equal(second.ok, true);
  assert.equal(second.code, first.code, 'les deux clients publics partagent le salon');
  assert.equal(second.created, false);
  const lobby = await waitFor(b, (s) => s.public && s.players.length === 2, 'salon public à 2');
  assert.deepEqual(lobby.players.map((p) => p.name).sort(), ['Alice', 'Alice2']);
  assert.ok(lobby.autoStartAt, 'compte à rebours de démarrage auto');

  const started = await waitFor(a, (s) => s.phase === 'game', 'démarrage automatique');
  assert.equal(started.public, true);
  await waitFor(b, (s) => s.phase === 'game', 'démarrage automatique (2e client)');

  const bad = mk();
  assert.equal((await call(bad, 'room:join-public', { name: 'https://spam.example' })).error.code, 'NAME_REJECTED');
  assert.equal((await call(bad, 'room:join-public', { name: 'connard' })).error.code, 'NAME_REJECTED');
});

test('Coup de Crayon public : reconnexion par token, nettoyage du salon vide', async (t) => {
  const { url, mk, service } = await startApp(t, { publicCountdownMs: 60000 });
  const a = mk();
  const joined = await call(a, 'room:join-public', { name: 'Solo' });
  a.close();
  await new Promise((r) => setTimeout(r, 30));

  const back = mk();
  const rejoined = await call(back, 'room:join', { code: joined.code, name: 'Solo', token: joined.token });
  assert.equal(rejoined.ok, true);
  assert.equal(rejoined.rejoined, true);
  assert.equal(rejoined.playerId, joined.playerId);

  await call(back, 'room:leave');
  assert.equal(service.getRoom(joined.code), undefined, 'salon vide supprimé');
  const status = await (await fetch(`${url}/api/public-status`)).json();
  assert.deepEqual(status.publicRooms, []);
  assert.equal(status.waiting, 0);
});

test('Chats du café public : même salon pour deux clients, bots, démarrage auto', async (t) => {
  const { url, mk } = await startApp(t);
  const a = mk(`${url}/chats-du-cafe`);
  const b = mk(`${url}/chats-du-cafe`);

  const first = await call(a, 'room:join-public', { name: 'Miso' });
  assert.equal(first.ok, true);
  assert.equal(first.created, true);

  const res = await fetch(`${url}/api/chats/public-status`);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  const status = await res.json();
  assert.deepEqual(Object.keys(status).sort(), ['online', 'publicRooms', 'waiting']);
  assert.ok(status.online >= 2, `online=${status.online}`);
  assert.equal(status.waiting, 1);
  assert.deepEqual(status.publicRooms, [{ code: first.code, players: 1, min: 4, max: 8 }]);

  const second = await call(b, 'room:join-public', { name: 'Nori' });
  assert.equal(second.ok, true);
  assert.equal(second.code, first.code, 'les deux clients publics partagent le salon');

  const started = await waitFor(a, (s) => s.phase === 'playing', 'démarrage automatique chats');
  assert.equal(started.public, true);
  assert.ok(started.players.length >= 4, 'bots de remplissage jusqu’à 4');
  assert.equal(started.players.filter((p) => !p.bot).length, 2);
  assert.ok(started.players.some((p) => p.bot));
  await waitFor(b, (s) => s.phase === 'playing', 'démarrage automatique chats (2e client)');
});

test('Chats du café public : seul, démarrage rapide avec bots après courte attente', async (t) => {
  const { url, mk } = await startApp(t);
  const solo = mk(`${url}/chats-du-cafe`);
  const joined = await call(solo, 'room:join-public', { name: 'Solo' });
  assert.equal(joined.ok, true);
  const lobby = await waitFor(solo, (s) => s.public && s.phase === 'lobby', 'attente publique solo');
  assert.ok(lobby.autoStartAt, 'compte à rebours même en solo');
  const started = await waitFor(solo, (s) => s.phase === 'playing', 'démarrage solo avec bots');
  assert.equal(started.players.filter((p) => !p.bot).length, 1);
  assert.ok(started.players.length >= 4);
  assert.equal((await call(mk(`${url}/chats-du-cafe`), 'room:join-public', { name: 'www.spam.fr' })).error.code, 'NAME_REJECTED');
});
