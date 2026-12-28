'use strict';

// Module "salles" : joueurs, hôte, enchaînement des parties, classement de la soirée.
// Le serveur fait autorité : viewFor ne donne à chacun que ce qu'il a le droit de voir.
const crypto = require('crypto');
const { GameError } = require('../errors');
const engine = require('../game/engine');
const { WORDS } = require('../game/words');
const { cleanPublicName, uniquePublicName } = require('../publicName');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const { MIN_PLAYERS, MAX_PLAYERS } = engine;
const MAX_IN_ROOM = 14; // joueurs + spectateurs
const DEFAULT_SETTINGS = { rounds: 3, drawSec: 80, words: [], customOnly: false };
const CHOOSE_SEC = 15;
const REVEAL_SEC = 6;

function createRoomService({ logger, metrics, onChange = () => {}, onKick = () => {}, rng = Math.random, timing = {} } = {}) {
  const hostGraceMs = timing.hostGraceMs ?? 30000;
  const publicCountdownMs = timing.publicCountdownMs ?? 5000;
  const publicEmptyGraceMs = timing.publicEmptyGraceMs ?? 30000;
  const maxPublicRooms = timing.maxPublicRooms ?? 500;
  const idleMs = timing.idleMs ?? 2 * 60 * 60 * 1000;
  const msPerSec = timing.msPerSec ?? 1000;
  const clock = timing.now ?? Date.now;
  const rooms = new Map();

  const fail = (code, message) => { throw new GameError(code, message); };

  function mustRoom(code) {
    const room = rooms.get(code);
    if (!room) fail('ROOM_NOT_FOUND', "Cette partie n'existe pas (ou plus).");
    return room;
  }

  function mustPlayer(room, id) {
    const p = room.players.get(id);
    if (!p) fail('NOT_IN_ROOM', "Tu ne fais pas partie de cette partie.");
    return p;
  }

  function requireHost(room, id) {
    mustPlayer(room, id);
    if (room.hostId !== id) fail('NOT_HOST', "Seul l'hôte peut faire ça.");
  }

  function requirePhase(room, ...phases) {
    if (!phases.includes(room.phase)) fail('BAD_PHASE', "Ce n'est pas le moment.");
  }

  const activePlayers = (room) => room.order.map((id) => room.players.get(id)).filter((p) => !p.spectator && !p.left);

  function changed(room) {
    room.lastActivity = Date.now();
    onChange(room);
  }

  function newCode() {
    for (;;) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
      if (!rooms.has(code)) return code;
    }
  }

  function nameTaken(room, name, exceptId) {
    const n = name.toLowerCase();
    return [...room.players.values()].some((p) => p.id !== exceptId && !p.left && p.name.toLowerCase() === n);
  }

  // Une partie en cours (pas finie) accueille les nouveaux venus directement comme joueurs.
  const running = (room) => room.phase === 'game' && room.game.phase !== 'over';

  function addPlayer(room, name, socketId) {
    if (room.players.size >= MAX_IN_ROOM) fail('ROOM_FULL', 'La partie est pleine.');
    const lobby = room.phase === 'lobby';
    if (lobby && activePlayers(room).length >= MAX_PLAYERS) fail('ROOM_FULL', `${MAX_PLAYERS} joueurs maximum.`);
    const joinsGame = running(room) && engine.activePlayers(room.game).length < MAX_PLAYERS;
    const p = {
      id: crypto.randomBytes(6).toString('hex'),
      token: crypto.randomBytes(16).toString('hex'),
      name,
      socketId,
      connected: true,
      spectator: !lobby && !joinsGame, // partie finie ou pleine : jouera à la suivante
      left: false,
    };
    room.players.set(p.id, p);
    room.order.push(p.id);
    if (joinsGame) engine.addPlayer(room.game, p.id, name);
    return p;
  }

  function removePlayer(room, id) {
    room.players.delete(id);
    room.order = room.order.filter((x) => x !== id);
    delete room.scores[id];
  }

  function transferHost(room) {
    const candidates = room.order.map((id) => room.players.get(id)).filter((p) => p.id !== room.hostId && !p.left);
    const next = candidates.find((p) => p.connected) || candidates[0];
    if (!next) return;
    logger.info('room.host_transferred', { room: room.code, from: room.hostId, to: next.id });
    room.hostId = next.id;
  }

  function deleteRoom(room) {
    clearTimeout(room.hostTimer);
    clearTimeout(room.timer);
    clearTimeout(room.autoTimer);
    clearTimeout(room.emptyTimer);
    rooms.delete(room.code);
    logger.info('room.deleted', { room: room.code });
  }

  // ---------- salle ----------
  function createRoom(name, socketId, { isPublic = false } = {}) {
    const room = {
      code: newCode(),
      public: !!isPublic,
      createdAt: Date.now(),
      autoStartAt: null,
      autoTimer: null,
      emptyTimer: null,
      lastActivity: Date.now(),
      hostId: null,
      players: new Map(),
      order: [],
      phase: 'lobby', // lobby | game
      game: null,
      settings: { ...DEFAULT_SETTINGS },
      scores: {}, // classement de la soirée : { playerId: { wins, games } }
      hostTimer: null,
      timer: null, // prochain événement de la partie (fin du choix, indice, fin du dessin, tour suivant)
    };
    const player = addPlayer(room, name, socketId);
    room.hostId = player.id;
    rooms.set(room.code, room);
    metrics.inc('rooms_created');
    logger.info('room.created', { room: room.code, playerId: player.id, public: room.public });
    schedulePublic(room);
    changed(room);
    return { room, player };
  }

  // ---------- parties publiques (matchmaking) ----------
  const connectedActive = (room) => activePlayers(room).filter((p) => p.connected);

  function publicCandidates() {
    return [...rooms.values()]
      .filter((r) => r.public && r.phase === 'lobby'
        && connectedActive(r).length >= 1 && activePlayers(r).length < MAX_PLAYERS)
      .sort((a, b) => connectedActive(b).length - connectedActive(a).length || a.createdAt - b.createdAt);
  }

  function joinPublic(rawName, socketId, wantedCode = null) {
    const name = cleanPublicName(rawName, 20);
    if (!name) fail('NAME_REJECTED', 'Pseudo refusé en partie publique : pas de lien ni d\'insulte, 2 à 20 caractères.');
    let room = null;
    if (wantedCode) {
      const wanted = rooms.get(wantedCode);
      // Salon de la liste fermé entre-temps : on place automatiquement
      // ailleurs plutôt que de renvoyer une erreur.
      if (wanted?.public && wanted.phase === 'lobby' && activePlayers(wanted).length < MAX_PLAYERS) room = wanted;
    }
    if (!room) room = publicCandidates()[0] || null;
    if (!room) {
      const publicCount = [...rooms.values()].filter((r) => r.public).length;
      if (publicCount >= maxPublicRooms) fail('PUBLIC_FULL', 'Trop de parties publiques en cours, réessaie dans un instant.');
      const created = createRoom(name, socketId, { isPublic: true });
      return { ...created, created: true };
    }
    const unique = uniquePublicName(name, [...room.players.values()].filter((p) => !p.left).map((p) => p.name), 20);
    const player = addPlayer(room, unique, socketId);
    metrics.inc('players_joined');
    logger.info('player.joined_public', { room: room.code, playerId: player.id });
    clearTimeout(room.emptyTimer); room.emptyTimer = null;
    schedulePublic(room);
    changed(room);
    return { room, player, rejoined: false, created: false };
  }

  // Démarrage automatique : compte à rebours court dès le minimum atteint,
  // immédiat si le salon est plein. Annulé si on repasse sous le minimum.
  function schedulePublic(room) {
    if (!room.public) return;
    clearTimeout(room.autoTimer); room.autoTimer = null;
    if (room.phase !== 'lobby') { room.autoStartAt = null; return; }
    const connected = connectedActive(room).length;
    if (connected < MIN_PLAYERS) { room.autoStartAt = null; return; }
    // Un compte à rebours déjà lancé n'est pas repoussé par chaque arrivée.
    const delay = activePlayers(room).length >= MAX_PLAYERS ? 0
      : room.autoStartAt ? Math.max(0, room.autoStartAt - clock()) : publicCountdownMs;
    room.autoStartAt = clock() + delay;
    room.autoTimer = setTimeout(() => {
      room.autoTimer = null; room.autoStartAt = null;
      if (rooms.get(room.code) !== room || room.phase !== 'lobby') return;
      if (connectedActive(room).length < MIN_PLAYERS) { changed(room); return; }
      try { startGameInternal(room); } catch (err) { logger.error('public.autostart_failed', { room: room.code, err }); }
    }, delay);
    room.autoTimer.unref?.();
  }

  // Nettoyage : un salon public sans personne de connecté disparaît après un
  // délai de grâce (reconnexion possible pendant ce délai, via le token).
  function scheduleEmptyCleanup(room) {
    if (!room.public) return;
    if ([...room.players.values()].some((p) => p.connected && !p.left)) {
      clearTimeout(room.emptyTimer); room.emptyTimer = null; return;
    }
    if (room.emptyTimer) return;
    room.emptyTimer = setTimeout(() => {
      room.emptyTimer = null;
      if (rooms.get(room.code) === room && ![...room.players.values()].some((p) => p.connected && !p.left)) deleteRoom(room);
    }, publicEmptyGraceMs);
    room.emptyTimer.unref?.();
  }

  function publicStatus(online) {
    const open = publicCandidates();
    return {
      online: Number.isFinite(online) ? online : stats().connectedPlayers,
      waiting: open.reduce((n, r) => n + connectedActive(r).length, 0),
      publicRooms: open.map((r) => ({ code: r.code, players: connectedActive(r).length, min: MIN_PLAYERS, max: MAX_PLAYERS })),
    };
  }

  function joinRoom(code, name, token, socketId) {
    const room = mustRoom(code);
    const known = token && [...room.players.values()].find((p) => p.token === token);
    if (known) {
      const wasGone = known.left && running(room) && room.game.gone[known.id];
      Object.assign(known, { socketId, connected: true, left: false });
      if (wasGone) engine.addPlayer(room.game, known.id, known.name);
      if (name && room.phase === 'lobby' && name !== known.name && !nameTaken(room, name, known.id)) known.name = name;
      if (room.hostId === known.id) clearTimeout(room.hostTimer);
      clearTimeout(room.emptyTimer); room.emptyTimer = null;
      logger.info('player.rejoined', { room: code, playerId: known.id });
      schedulePublic(room);
      changed(room);
      return { room, player: known, rejoined: true };
    }
    if (!name) fail('NAME_REQUIRED', 'Choisis un pseudo.');
    if (nameTaken(room, name)) fail('NAME_TAKEN', 'Ce pseudo est déjà pris dans cette partie.');
    const player = addPlayer(room, name, socketId);
    metrics.inc('players_joined');
    logger.info('player.joined', { room: code, playerId: player.id, spectator: player.spectator });
    clearTimeout(room.emptyTimer); room.emptyTimer = null;
    schedulePublic(room);
    changed(room);
    return { room, player, rejoined: false };
  }

  function leave(code, id) {
    const room = rooms.get(code);
    const p = room?.players.get(id);
    if (!p) return;
    const playing = running(room) && room.game.players.includes(id);
    if (playing) {
      Object.assign(p, { left: true, connected: false, socketId: null });
      engine.removePlayer(room.game, id, clock());
      afterGameChange(room);
    } else removePlayer(room, id);
    if (room.hostId === id) transferHost(room);
    logger.info('player.left', { room: code, playerId: id });
    if (![...room.players.values()].some((x) => !x.left)) return deleteRoom(room);
    schedulePublic(room);
    changed(room);
    scheduleEmptyCleanup(room);
  }

  function disconnect(code, id, socketId) {
    const room = rooms.get(code);
    const p = room?.players.get(id);
    if (!p || p.socketId !== socketId) return;
    p.connected = false;
    p.socketId = null;
    if (room.hostId === id) {
      clearTimeout(room.hostTimer);
      room.hostTimer = setTimeout(() => {
        const host = room.players.get(room.hostId);
        if (rooms.get(room.code) === room && (!host || !host.connected)) { transferHost(room); changed(room); }
      }, hostGraceMs);
      room.hostTimer.unref?.();
    }
    schedulePublic(room);
    changed(room);
    scheduleEmptyCleanup(room);
  }

  function kick(code, id, targetId) {
    const room = mustRoom(code);
    if (room.public) fail('PUBLIC_ROOM', 'En partie publique, personne ne peut retirer un joueur.');
    requireHost(room, id);
    if (running(room)) fail('BAD_PHASE', 'Attends la fin de la partie.');
    const target = mustPlayer(room, targetId);
    if (targetId === id) fail('INVALID_TARGET', 'Tu ne peux pas te retirer toi-même.');
    removePlayer(room, targetId);
    logger.info('player.kicked', { room: code, playerId: targetId });
    if (target.socketId) onKick(target.socketId);
    changed(room);
  }

  // ---------- réglages (hôte, dans le salon) ----------
  function setSettings(code, id, patch) {
    const room = mustRoom(code);
    if (room.public) fail('PUBLIC_ROOM', 'Réglages fixes en partie publique.');
    requireHost(room, id);
    requirePhase(room, 'lobby');
    Object.assign(room.settings, patch);
    changed(room);
  }

  // ---------- partie ----------
  function startGame(code, id) {
    const room = mustRoom(code);
    if (room.public) fail('PUBLIC_ROOM', 'La partie publique démarre automatiquement.');
    requireHost(room, id);
    requirePhase(room, 'lobby');
    startGameInternal(room);
  }

  function startGameInternal(room) {
    const code = room.code;
    clearTimeout(room.autoTimer); room.autoTimer = null; room.autoStartAt = null;
    if (room.public && !room.players.get(room.hostId)?.connected) transferHost(room);
    const players = activePlayers(room);
    if (players.length < MIN_PLAYERS) fail('NOT_ENOUGH_PLAYERS', `Il faut au moins ${MIN_PLAYERS} joueurs.`);
    const st = room.settings;
    if (st.customOnly && st.words.length < 3) fail('NOT_ENOUGH_WORDS', 'Ajoute au moins 3 mots, ou décoche « Uniquement mes mots ».');
    room.game = engine.createGame({
      players: players.map((p) => p.id),
      names: Object.fromEntries(players.map((p) => [p.id, p.name])),
      words: st.customOnly ? st.words : WORDS,
      customWords: st.customOnly ? [] : st.words,
      rounds: st.rounds,
      drawMs: st.drawSec * msPerSec,
      chooseMs: CHOOSE_SEC * msPerSec,
      revealMs: REVEAL_SEC * msPerSec,
      rng,
      now: clock(),
    });
    room.phase = 'game';
    metrics.inc('games_started');
    logger.info('game.started', { room: code, players: players.length, rounds: st.rounds, customWords: st.words.length });
    afterGameChange(room);
  }

  // Après chaque changement de la partie : fin de partie (classement), minuteur suivant, diffusion.
  function afterGameChange(room) {
    const g = room.game;
    if (g.phase === 'over' && !g.scored) {
      g.scored = true;
      for (const pid of engine.activePlayers(g)) {
        const sc = room.scores[pid] || (room.scores[pid] = { wins: 0, games: 0 });
        sc.games += 1;
        if (g.winners.includes(pid)) sc.wins += 1;
      }
      metrics.inc('games_finished');
      logger.info('game.finished', { room: room.code, turns: g.turn });
    }
    schedule(room);
    changed(room);
  }

  function schedule(room) {
    clearTimeout(room.timer);
    room.timer = null;
    const at = room.game && engine.nextEventAt(room.game);
    if (at === null || at === undefined) return;
    room.timer = setTimeout(() => {
      if (rooms.get(room.code) !== room || !room.game) return;
      try {
        if (engine.tick(room.game, clock())) afterGameChange(room);
        else schedule(room);
      } catch (err) {
        logger.error('game.tick_failed', { room: room.code, err });
      }
    }, Math.max(0, at - clock()) + 5);
    room.timer.unref?.();
  }

  function play(code, id, action) {
    const room = mustRoom(code);
    requirePhase(room, 'game');
    mustPlayer(room, id);
    const result = action(room.game, clock());
    afterGameChange(room);
    return result;
  }

  const choose = (code, id, index) => play(code, id, (g, now) => engine.choose(g, id, index, now));
  const guess = (code, id, text) => play(code, id, (g, now) => engine.guess(g, id, text, now));

  // Le dessin ne déclenche pas de diffusion de l'état complet : la couche transport relaie l'opération.
  function draw(code, id, op) {
    const room = mustRoom(code);
    requirePhase(room, 'game');
    return { turn: room.game.turn, ...engine.draw(room.game, id, op) };
  }

  function canvasFor(code) {
    const room = rooms.get(code);
    if (!room?.game) return { turn: 0, strokes: [] };
    return { turn: room.game.turn, strokes: room.game.strokes };
  }

  function resetScores(code, id) {
    const room = mustRoom(code);
    if (room.public) fail('PUBLIC_ROOM', 'Classement fixe en partie publique.');
    requireHost(room, id);
    room.scores = {};
    changed(room);
  }

  function resetToLobby(code, id) {
    const room = mustRoom(code);
    if (room.public) {
      mustPlayer(room, id);
      if (room.phase !== 'game' || room.game?.phase !== 'over') fail('BAD_PHASE', 'Attends la fin de la partie.');
    } else requireHost(room, id);
    if (room.phase === 'lobby') return;
    for (const p of [...room.players.values()]) {
      if (p.left) removePlayer(room, p.id);
      else p.spectator = false;
    }
    room.phase = 'lobby';
    room.game = null;
    clearTimeout(room.timer);
    logger.info('room.reset', { room: code });
    schedulePublic(room);
    changed(room);
    scheduleEmptyCleanup(room);
  }

  // ---------- vue par joueur (contrat envoyé au client) ----------
  // Le mot n'est envoyé qu'au dessinateur et à ceux qui l'ont trouvé (puis à tous à la révélation).
  function viewFor(room, id) {
    const view = {
      code: room.code,
      public: !!room.public,
      autoStartAt: room.autoStartAt || null,
      phase: room.phase,
      hostId: room.hostId,
      you: id,
      now: clock(),
      players: room.order.map((pid) => {
        const p = room.players.get(pid);
        return { id: pid, name: p.name, connected: p.connected, spectator: p.spectator, left: p.left };
      }),
      limits: { min: MIN_PLAYERS, max: MAX_PLAYERS },
      settings: room.settings,
      builtinWords: WORDS.length,
      scores: room.scores,
      game: null,
    };
    const g = room.game;
    if (!g) return view;
    const knows = g.phase === 'reveal' || g.phase === 'over' || id === g.drawer || g.found[id] !== undefined;
    view.game = {
      phase: g.phase,
      round: g.round,
      rounds: g.rounds,
      turn: g.turn,
      drawer: g.drawer,
      choices: g.phase === 'choose' && id === g.drawer ? g.choices : null,
      word: knows ? g.word : null,
      mask: engine.mask(g),
      startedAt: g.startedAt,
      endsAt: g.endsAt,
      drawMs: g.drawMs,
      reason: g.reason,
      names: g.names,
      players: g.players.map((pid) => ({
        id: pid,
        score: g.scores[pid],
        found: g.found[pid] !== undefined,
        gain: g.phase === 'reveal' ? g.gain[pid] || 0 : null,
        gone: !!g.gone[pid],
      })),
      winners: g.winners,
      chat: g.chat.filter((m) => m.kind !== 'close' || m.id === id).slice(-40),
      chatCount: g.chatCount,
    };
    return view;
  }

  // ---------- exploitation ----------
  function sweep() {
    const limit = Date.now() - idleMs;
    for (const room of [...rooms.values()]) {
      const someoneHere = [...room.players.values()].some((p) => p.connected);
      if (!someoneHere && (room.lastActivity < limit || (room.public && room.lastActivity < Date.now() - publicEmptyGraceMs))) deleteRoom(room);
    }
  }

  function stats() {
    let connected = 0;
    const phases = {};
    for (const room of rooms.values()) {
      phases[room.phase] = (phases[room.phase] || 0) + 1;
      for (const p of room.players.values()) if (p.connected) connected += 1;
    }
    return { rooms: rooms.size, connectedPlayers: connected, phases };
  }

  function shutdown() {
    for (const room of rooms.values()) {
      clearTimeout(room.hostTimer); clearTimeout(room.timer);
      clearTimeout(room.autoTimer); clearTimeout(room.emptyTimer);
    }
  }

  return {
    createRoom, joinRoom, joinPublic, publicStatus, leave, disconnect, kick, setSettings,
    startGame, choose, guess, draw, canvasFor, resetToLobby, resetScores,
    viewFor, getRoom: (code) => rooms.get(code), sweep, stats, shutdown,
  };
}

module.exports = { createRoomService };
