'use strict';

// Chats du café — moteur serveur autoritaire.
// 25 chats identiques (20 PNJ + joueurs/bots), 1-2 voleurs, 5 poissons, 90 s.
// Tout le monde bouge : faim, gamelles, laser. Accusation unique par charge,
// fausse accusation = chat fantôme. Aucune identité révélée avant la fin,
// sauf lors d'une accusation (le moment drôle entre amis).

const WORLD = { w: 900, h: 1200 };
const TABLES = [
  { x: 220, y: 360, r: 95 }, { x: 650, y: 330, r: 95 },
  { x: 430, y: 620, r: 105 }, { x: 190, y: 880, r: 90 },
  { x: 690, y: 870, r: 95 }, { x: 450, y: 1020, r: 80 },
];
const COUNTER = { x: 0, y: 0, w: 900, h: 150 };
const BOWLS = [{ x: 120, y: 620 }, { x: 790, y: 600 }, { x: 450, y: 210 }];
const EAT_RADIUS = 190; // généreux : aligné sur le cercle turquoise visible au sol côté client
const FISH_SPOTS = [
  { x: 220, y: 360 }, { x: 650, y: 330 }, { x: 430, y: 620 },
  { x: 190, y: 880 }, { x: 690, y: 870 }, { x: 450, y: 1020 },
  { x: 760, y: 190 }, { x: 140, y: 190 },
];
const BOT_NAMES = ['Miso', 'Nori', 'Sushi', 'Mochi', 'Tofu', 'Wasabi', 'Yuzu'];
// Obstacles visuels du toit côté client, convertis en coordonnées serveur
// (x = 450 + 10*X, y = 600 + 10*Z) : aucun spawn sous un parasol/prop.
const PARASOLS = [
  { x: 110, y: 940, r: 92 }, { x: 790, y: 1000, r: 92 },
  { x: 100, y: 260, r: 92 }, { x: 820, y: 250, r: 92 },
];
const ROOF_PROPS = [
  { x: 110, y: 320, r: 72 }, { x: 810, y: 420, r: 72 },
  { x: 70, y: 780, r: 72 }, { x: 790, y: 900, r: 72 },
  { x: 250, y: 1040, r: 72 }, { x: 630, y: 220, r: 72 },
  { x: 850, y: 660, r: 72 }, { x: 50, y: 540, r: 72 },
];
const NPC_COUNT = 20;
const { cleanPublicName, uniquePublicName } = require('../publicName');
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ';

class ChatsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function createChatsService({ rng = Math.random, now = () => Date.now(), config = {}, onChange = () => {} } = {}) {
  const cfg = {
    durationSec: 90, fishGoal: 5, stealSec: 2, laserStealSec: 1.2,
    hungerSec: 75, minPlayers: 4, maxPlayers: 8,
    publicSoloWaitMs: 8000, publicCountdownMs: 5000,
    publicEmptyGraceMs: 30000, maxPublicRooms: 500, ...config,
  };
  const rooms = new Map();
  let seq = 0;
  const id = (p) => `${p}${++seq}_${Math.floor(rng() * 1e9).toString(36)}`;
  const rand = (a, b) => a + rng() * (b - a);
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];

  function newCode() {
    for (let i = 0; i < 200; i++) {
      let c = '';
      for (let j = 0; j < 4; j++) c += CODE_ALPHABET[Math.floor(rng() * CODE_ALPHABET.length)];
      if (!rooms.has(c)) return c;
    }
    throw new ChatsError('FULL', 'Trop de parties en cours, réessaie.');
  }

  function cleanName(name) {
    // eslint-disable-next-line no-control-regex
    const n = String(name || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
    if (!n) throw new ChatsError('NAME_REQUIRED', 'Choisis un pseudo.');
    return n;
  }

  function makePlayer(name, socketId, bot = false) {
    return {
      id: id('p'), name, token: id('t'), socketId: socketId || null,
      connected: !bot, bot, role: null, catId: null, hunger: 100,
      accuseCharges: 1, ammo: 3, shootCd: 0, ghost: false, caught: false, input: { x: 0, y: 0 },
      stealT: 0, action: null, actionT: 0, miaouT: 0, botThinkT: rand(0.5, 2),
    };
  }

  function createRoom(name, socketId, { isPublic = false } = {}) {
    const room = {
      code: newCode(), public: !!isPublic, createdAt: now(),
      autoStartAt: null, autoTimer: null, emptyTimer: null,
      phase: 'lobby', hostId: null, players: new Map(),
      cats: [], fish: [], stolen: 0, timeLeft: cfg.durationSec, elapsed: 0,
      laser: null, laserAt: [25, 60], moments: [], winner: null, social: null, socialAt: 7, socialSeq: 0, yarn: null,
      settings: { bots: true }, createdAt: now(), lastActivity: now(),
      banner: null, bannerT: 0,
    };
    const player = makePlayer(cleanName(name), socketId);
    room.hostId = player.id;
    room.players.set(player.id, player);
    rooms.set(room.code, room);
    schedulePublic(room);
    onChange(room);
    return { room, player };
  }

  // ---------- parties publiques (matchmaking) ----------
  const humansOf = (room) => [...room.players.values()].filter((p) => !p.bot);
  const connectedHumans = (room) => humansOf(room).filter((p) => p.connected);

  function publicCandidates() {
    return [...rooms.values()]
      .filter((r) => r.public && r.phase === 'lobby'
        && connectedHumans(r).length >= 1 && humansOf(r).length < cfg.maxPlayers)
      .sort((a, b) => connectedHumans(b).length - connectedHumans(a).length || a.createdAt - b.createdAt);
  }

  function joinPublic(rawName, socketId, wantedCode = null) {
    const name = cleanPublicName(rawName, 16);
    if (!name) throw new ChatsError('NAME_REJECTED', 'Pseudo refusé en partie publique : pas de lien ni d\'insulte, 2 à 16 caractères.');
    let room = null;
    if (wantedCode) {
      const wanted = rooms.get(String(wantedCode).toUpperCase().trim());
      if (wanted?.public && wanted.phase === 'lobby' && humansOf(wanted).length < cfg.maxPlayers) room = wanted;
    }
    if (!room) room = publicCandidates()[0] || null;
    if (!room) {
      if ([...rooms.values()].filter((r) => r.public).length >= cfg.maxPublicRooms) {
        throw new ChatsError('PUBLIC_FULL', 'Trop de parties publiques en cours, réessaie dans un instant.');
      }
      const created = createRoom(name, socketId, { isPublic: true });
      return { ...created, created: true };
    }
    const unique = uniquePublicName(name, humansOf(room).map((p) => p.name), 16);
    const player = makePlayer(unique, socketId);
    room.players.set(player.id, player);
    room.lastActivity = now();
    clearTimeout(room.emptyTimer); room.emptyTimer = null;
    schedulePublic(room);
    onChange(room);
    return { room, player, rejoined: false, created: false };
  }

  // Démarrage automatique public : plein = immédiat ; dès 2 humains, compte
  // à rebours court (les bots complètent jusqu'à 4) ; seul, courte attente
  // puis démarrage avec bots. Un compte à rebours lancé n'est pas repoussé.
  function schedulePublic(room) {
    if (!room.public) return;
    clearTimeout(room.autoTimer); room.autoTimer = null;
    if (room.phase !== 'lobby') { room.autoStartAt = null; return; }
    room.settings.bots = true;
    const connected = connectedHumans(room).length;
    if (connected < 1) { room.autoStartAt = null; return; }
    const target = connected >= 2 ? cfg.publicCountdownMs : cfg.publicSoloWaitMs;
    const delay = humansOf(room).length >= cfg.maxPlayers ? 0
      : room.autoStartAt ? Math.min(Math.max(0, room.autoStartAt - now()), target) : target;
    room.autoStartAt = now() + delay;
    room.autoTimer = setTimeout(() => {
      room.autoTimer = null; room.autoStartAt = null;
      if (rooms.get(room.code) !== room || room.phase !== 'lobby') return;
      if (connectedHumans(room).length < 1) { onChange(room); return; }
      try { startGameInternal(room); onChange(room); } catch { onChange(room); }
    }, delay);
    room.autoTimer.unref?.();
  }

  function scheduleEmptyCleanup(room) {
    if (!room.public) return;
    if (connectedHumans(room).length) { clearTimeout(room.emptyTimer); room.emptyTimer = null; return; }
    if (room.emptyTimer) return;
    room.emptyTimer = setTimeout(() => {
      room.emptyTimer = null;
      if (rooms.get(room.code) === room && !connectedHumans(room).length) {
        clearTimeout(room.autoTimer);
        rooms.delete(room.code);
      }
    }, cfg.publicEmptyGraceMs);
    room.emptyTimer.unref?.();
  }

  function publicStatus(online) {
    const open = publicCandidates();
    return {
      online: Number.isFinite(online) ? online : [...rooms.values()].reduce((n, r) => n + connectedHumans(r).length, 0),
      waiting: open.reduce((n, r) => n + connectedHumans(r).length, 0),
      publicRooms: open.map((r) => ({ code: r.code, players: connectedHumans(r).length, min: cfg.minPlayers, max: cfg.maxPlayers })),
    };
  }

  function getRoom(code) {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room) throw new ChatsError('ROOM_NOT_FOUND', 'Partie introuvable. Vérifie le code.');
    return room;
  }

  function joinRoom(code, name, token, socketId) {
    const room = getRoom(code);
    if (token) {
      for (const p of room.players.values()) {
        if (p.token === token && !p.bot) {
          p.socketId = socketId; p.connected = true; room.lastActivity = now();
          clearTimeout(room.emptyTimer); room.emptyTimer = null;
          schedulePublic(room); onChange(room);
          return { room, player: p, rejoined: true };
        }
      }
    }
    if (room.phase !== 'lobby') throw new ChatsError('ALREADY_STARTED', 'La partie a déjà commencé.');
    const humans = [...room.players.values()].filter((p) => !p.bot).length;
    if (humans >= cfg.maxPlayers) throw new ChatsError('ROOM_FULL', 'Partie pleine (8 joueurs).');
    const player = makePlayer(cleanName(name), socketId);
    room.players.set(player.id, player);
    room.lastActivity = now();
    clearTimeout(room.emptyTimer); room.emptyTimer = null;
    schedulePublic(room); onChange(room);
    return { room, player, rejoined: false };
  }

  function playerOf(room, playerId) {
    const p = room.players.get(playerId);
    if (!p) throw new ChatsError('NOT_IN_ROOM', "Tu n'es pas dans cette partie.");
    return p;
  }

  function setBots(code, playerId, bots) {
    const room = getRoom(code);
    if (room.public) throw new ChatsError('PUBLIC_ROOM', 'Bots de remplissage toujours actifs en partie publique.');
    if (room.hostId !== playerId) throw new ChatsError('NOT_HOST', "Seul l'hôte peut changer les réglages.");
    if (room.phase !== 'lobby') throw new ChatsError('ALREADY_STARTED', 'La partie a déjà commencé.');
    room.settings.bots = !!bots;
    return room;
  }

  function spawnClearance(p) {
    // Marge signée au-delà de la zone interdite de chaque obstacle.
    let clearance = Math.min(p.x - 65, WORLD.w - 65 - p.x, p.y - 225, WORLD.h - 65 - p.y);
    for (const t of TABLES) clearance = Math.min(clearance, dist(p, t) - (t.r + 52));
    for (const o of PARASOLS) clearance = Math.min(clearance, dist(p, o) - o.r);
    for (const o of ROOF_PROPS) clearance = Math.min(clearance, dist(p, o) - o.r);
    for (const b of BOWLS) clearance = Math.min(clearance, dist(p, b) - 58);
    return clearance;
  }

  function freeSpot(occupied = []) {
    // Spawn réparti (maximin) : candidats en zones jitterées + aléatoires,
    // on garde celui le plus loin des chats déjà posés et des obstacles.
    // Évite les chats chevauchés et les spawns sur/sous les parasols.
    let best = null, bestScore = -Infinity;
    const consider = (p) => {
      const clearance = spawnClearance(p);
      if (clearance < 0) return;
      const nearestCat = occupied.length ? Math.min(...occupied.map((c) => dist(p, c))) : 220;
      const score = Math.min(nearestCat, 210) - Math.max(0, 95 - nearestCat) * 3 + Math.min(clearance, 85) * 0.4 + rng() * 9;
      if (score > bestScore) { bestScore = score; best = p; }
    };
    for (const gx of [105, 245, 390, 535, 680, 805]) {
      for (const gy of [255, 395, 535, 675, 815, 955, 1085]) {
        consider({ x: gx + rand(-34, 34), y: gy + rand(-34, 34) });
      }
    }
    for (let i = 0; i < 90; i++) consider({ x: rand(75, WORLD.w - 75), y: rand(235, WORLD.h - 75) });
    return best || { x: 450, y: 760 };
  }

  function makeCat(kind, playerId, occupied = []) {
    const s = freeSpot(occupied);
    return {
      id: id('c'), kind, playerId: playerId || null, x: s.x, y: s.y,
      vx: 0, vy: 0, dir: rand(0, Math.PI * 2), state: 'wander',
      stateT: rand(1, 4), tx: s.x, ty: s.y, action: null, actionT: 0,
      ghost: false, revealed: null, speedSeed: rand(0.85, 1.1), jumpT: 0, fleeT: 0, fleeX: 0, fleeY: 0,
      social: null, socialSlot: 0, lookT: 0, lookDir: 0,
    };
  }

  function startGame(code, playerId) {
    const room = getRoom(code);
    if (room.public) throw new ChatsError('PUBLIC_ROOM', 'La partie publique démarre automatiquement.');
    if (room.hostId !== playerId) throw new ChatsError('NOT_HOST', "Seul l'hôte peut lancer la partie.");
    return startGameInternal(room);
  }

  function startGameInternal(room) {
    if (room.phase === 'playing') throw new ChatsError('ALREADY_STARTED', 'La partie a déjà commencé.');
    clearTimeout(room.autoTimer); room.autoTimer = null; room.autoStartAt = null;
    if (room.public) {
      room.settings.bots = true;
      const host = room.players.get(room.hostId);
      if (!host || !host.connected) {
        const next = connectedHumans(room)[0] || humansOf(room)[0];
        if (next) room.hostId = next.id;
      }
    }
    // Retire les anciens bots (re-lancement après une manche).
    for (const [pid, p] of room.players) if (p.bot) room.players.delete(pid);
    const humans = [...room.players.values()];
    if (room.settings.bots) {
      let i = 0;
      while (room.players.size < cfg.minPlayers) {
        const bot = makePlayer(`Bot ${BOT_NAMES[i++ % BOT_NAMES.length]}`, null, true);
        room.players.set(bot.id, bot);
      }
    } else if (humans.length < cfg.minPlayers) {
      throw new ChatsError('NOT_ENOUGH', `Il faut au moins ${cfg.minPlayers} joueurs (ou active les bots).`);
    }
    const players = [...room.players.values()];
    const shuffled = [...players].sort(() => rng() - 0.5);
    const thiefCount = players.length >= 6 ? 2 : 1;
    players.forEach((p) => {
      p.role = 'guardian'; p.hunger = 100; p.accuseCharges = 1; p.ammo = 3; p.shootCd = 0;
      p.ghost = false; p.caught = false; p.stealT = 0; p.action = null;
      p.input = { x: 0, y: 0 };
    });
    shuffled.slice(0, thiefCount).forEach((p) => { p.role = 'thief'; });

    room.cats = [];
    for (let i = 0; i < NPC_COUNT; i++) room.cats.push(makeCat('npc', null, room.cats));
    for (const p of players) {
      const cat = makeCat(p.bot ? 'bot' : 'player', p.id, room.cats);
      p.catId = cat.id;
      room.cats.push(cat);
    }
    room.cats.sort(() => rng() - 0.5);
    room.fish = FISH_SPOTS.slice(0, 5).map((s, i) => ({ id: `f${i}`, x: s.x, y: s.y, available: true, respawnT: 0 }));
    room.stolen = 0; room.timeLeft = cfg.durationSec; room.elapsed = 0;
    room.laser = null; room.laserAt = [25, 60]; room.moments = []; room.social = null; room.socialAt = 7; room.socialSeq = 0; room.yarn = null; room.lastShot = null;
    room.winner = null; room.phase = 'playing';
    room.banner = 'Agents secrets parmi les chats : vise, mais ne tire pas sur un innocent !'; room.bannerT = 4;
    room.lastActivity = now();
    return room;
  }

  function resetToLobby(code, playerId) {
    const room = getRoom(code);
    if (room.public) {
      playerOf(room, playerId);
      if (room.phase !== 'ended') throw new ChatsError('BAD_PHASE', 'Attends la fin de la manche.');
    } else if (room.hostId !== playerId) throw new ChatsError('NOT_HOST', "Seul l'hôte peut relancer.");
    room.phase = 'lobby'; room.cats = []; room.fish = []; room.winner = null;
    for (const [pid, p] of room.players) if (p.bot) room.players.delete(pid);
    room.lastActivity = now();
    schedulePublic(room); scheduleEmptyCleanup(room); onChange(room);
    return room;
  }

  function setInput(code, playerId, x, y) {
    const room = getRoom(code);
    const p = playerOf(room, playerId);
    const len = Math.hypot(x, y);
    const s = len > 1 ? 1 / len : 1;
    p.input = { x: clamp(x * s, -1, 1), y: clamp(y * s, -1, 1) };
    return room;
  }

  function catOf(room, player) { return room.cats.find((c) => c.id === player.catId); }

  function addMoment(room, type, text, x, y) {
    room.moments.push({ t: Math.round(room.elapsed), type, text, x: Math.round(x), y: Math.round(y) });
    if (room.moments.length > 12) room.moments.shift();
  }

  function doAction(code, playerId, action) {
    const room = getRoom(code);
    const p = playerOf(room, playerId);
    if (room.phase !== 'playing') return room;
    const cat = catOf(room, p);
    if (!cat) return room;
    if (action === 'miaou') {
      cat.action = 'miaou'; cat.actionT = 1.2; noiseAt(room, cat.x, cat.y, 320, cat.id);
      if (p.ghost) { // le fantôme fait tomber une tasse : les PNJ se regroupent
        for (const c of room.cats) if (c.kind === 'npc' && rng() < 0.5) { c.tx = cat.x + rand(-60, 60); c.ty = cat.y + rand(-60, 60); c.state = 'wander'; c.stateT = 3; }
        noiseAt(room, cat.x, cat.y, 420, cat.id);
        addMoment(room, 'ghost', `${p.name} (fantôme) a fait tomber une tasse`, cat.x, cat.y);
      }
    } else if (action === 'dormir' && !p.ghost) {
      cat.action = 'dormir'; cat.actionT = 3; p.action = 'dormir'; p.actionT = 3;
    } else if (action === 'sauter' && !p.ghost) {
      cat.jumpT = 0.8; cat.action = 'sauter'; cat.actionT = 0.8;
    } else if (action === 'manger' && !p.ghost) {
      const bowl = BOWLS.map((b) => ({ b, d: dist(cat, b) })).sort((a, b2) => a.d - b2.d)[0];
      if (bowl && bowl.d <= EAT_RADIUS) {
        cat.action = 'manger'; cat.actionT = 2; p.action = 'manger'; p.actionT = 2;
        p.feedback = '🥛 Tu manges : lait et balles rechargés !';
      } else {
        p.feedback = '🥛 Va près d’une gamelle turquoise pour manger (lait + balles).';
      }
    }
    return room;
  }

  function accuse(code, playerId, catId) {
    const room = getRoom(code);
    const p = playerOf(room, playerId);
    if (room.phase !== 'playing') throw new ChatsError('NOT_PLAYING', 'La partie est terminée.');
    if (p.role !== 'guardian' || p.ghost) throw new ChatsError('CANNOT_ACCUSE', 'Tu ne peux pas accuser.');
    if (p.accuseCharges < 1) throw new ChatsError('NO_CHARGE', 'Accusation épuisée : va manger à une gamelle pour la recharger.');
    const myCat = catOf(room, p);
    let target = room.cats.find((c) => c.id === catId);
    if (!target || dist(myCat, target) > 150) {
      target = room.cats
        .filter((c) => c.id !== myCat.id && !c.ghost && dist(myCat, c) < 150)
        .sort((a, b) => dist(myCat, a) - dist(myCat, b))[0];
    }
    if (!target) throw new ChatsError('NO_TARGET', 'Aucun chat assez proche à accuser.');
    p.accuseCharges -= 1;
    const targetPlayer = target.playerId ? room.players.get(target.playerId) : null;
    if (targetPlayer && targetPlayer.role === 'thief' && !targetPlayer.caught) {
      targetPlayer.caught = true; targetPlayer.ghost = true; target.ghost = true;
      target.revealed = targetPlayer.name;
      room.banner = `Attrapé ! C'était ${targetPlayer.name} le voleur !`; room.bannerT = 4;
      addMoment(room, 'accuse-ok', `${p.name} a attrapé ${targetPlayer.name}`, target.x, target.y);
      checkEnd(room);
    } else {
      p.ghost = true; myCat.ghost = true; myCat.revealed = p.name;
      const who = targetPlayer ? `c'était ${targetPlayer.name}, un gardien` : "c'était un vrai chat du café";
      room.banner = `Fausse accusation ! ${p.name} devient un chat fantôme (${who}).`; room.bannerT = 4;
      addMoment(room, 'accuse-ko', `${p.name} a accusé le mauvais chat`, target.x, target.y);
      checkEnd(room);
    }
    return room;
  }


  function shoot(code, playerId, catId) {
    const room = getRoom(code);
    const p = playerOf(room, playerId);
    if (room.phase !== 'playing') throw new ChatsError('NOT_PLAYING', 'La partie est terminée.');
    if (p.ghost || p.caught) throw new ChatsError('CANNOT_SHOOT', 'Tu es hors jeu.');
    if (p.shootCd > 0) throw new ChatsError('COOLDOWN', 'Revolver en train de se réarmer…');
    if (p.ammo < 1) throw new ChatsError('NO_AMMO', 'Plus de balles : va manger à une gamelle.');
    const myCat = catOf(room, p);
    const target = room.cats.find((c) => c.id === catId);
    if (!target || target.id === myCat.id || target.ghost) throw new ChatsError('NO_TARGET', 'Vise un chat dans le viseur.');
    if (dist(myCat, target) > 520) throw new ChatsError('TOO_FAR', 'Trop loin : rapproche-toi ou zoome.');
    p.ammo -= 1; p.shootCd = 1.2; noiseAt(room, myCat.x, myCat.y, 950, myCat.id); myCat.dir = Math.atan2(target.y - myCat.y, target.x - myCat.x);
    // Coup de feu : les chats proches fuient.
    for (const c of room.cats) {
      if (c.id !== myCat.id && dist(c, target) < 260) {
        c.fleeT = rand(0.8, 1.6); c.fleeX = c.x + (c.x - target.x) * 1.6 + rand(-80, 80);
        c.fleeY = c.y + (c.y - target.y) * 1.6 + rand(-80, 80); c.action = null; c.actionT = 0;
      }
    }
    const targetPlayer = target.playerId ? room.players.get(target.playerId) : null;
    room.lastShot = { x: myCat.x, y: myCat.y, tx: target.x, ty: target.y, t: room.elapsed, shooter: p.name, shooterId: p.id, targetId: target.id, outcome: null };
    if (targetPlayer && targetPlayer.role === 'thief' && !targetPlayer.caught && p.role === 'guardian') {
      targetPlayer.caught = true; targetPlayer.ghost = true; target.ghost = true; target.revealed = targetPlayer.name;
      room.lastShot.outcome = 'agent-eliminated';
      room.banner = `Agent secret éliminé ! C'était ${targetPlayer.name} !`; room.bannerT = 4;
      addMoment(room, 'shoot-ok', `${p.name} a éliminé l'agent ${targetPlayer.name}`, target.x, target.y);
    } else if (targetPlayer && targetPlayer.role === 'guardian' && p.role === 'thief') {
      targetPlayer.ghost = true; target.ghost = true; target.revealed = targetPlayer.name; myCat.revealed = p.name;
      room.lastShot.outcome = 'guardian-eliminated';
      room.banner = `Coup de feu ! ${p.name} s'est révélé en éliminant ${targetPlayer.name} !`; room.bannerT = 4;
      addMoment(room, 'shoot-agent', `${p.name} (agent) a tiré sur ${targetPlayer.name}`, target.x, target.y);
    } else {
      // Fausse cible (PNJ ou allié) : le tireur est révélé et hors jeu.
      p.ghost = true; myCat.ghost = true; myCat.revealed = p.name;
      const who = targetPlayer ? `c'était ${targetPlayer.name}, un allié` : "c'était un vrai chat du toit";
      room.lastShot.outcome = 'false-target';
      room.banner = `Fausse cible ! ${p.name} est révélé et éliminé (${who}).`; room.bannerT = 4;
      addMoment(room, 'shoot-ko', `${p.name} a tiré sur le mauvais chat`, target.x, target.y);
    }
    checkEnd(room);
    return room;
  }

  function checkEnd(room) {
    if (room.phase !== 'playing') return;
    const thieves = [...room.players.values()].filter((p) => p.role === 'thief');
    if (room.stolen >= cfg.fishGoal) return end(room, 'thieves', 'Les voleurs ont dévalisé le café !');
    if (thieves.every((p) => p.caught)) return end(room, 'guardians', 'Tous les voleurs sont attrapés !');
    const guardiansAlive = [...room.players.values()].some((p) => p.role === 'guardian' && !p.ghost);
    if (!guardiansAlive) return end(room, 'thieves', 'Plus aucun gardien pour accuser !');
    if (room.timeLeft <= 0) return end(room, 'guardians', 'Temps écoulé, les poissons sont sauvés !');
  }

  function end(room, winner, text) {
    room.phase = 'ended'; room.winner = winner;
    room.banner = text; room.bannerT = 999;
    for (const c of room.cats) {
      if (c.playerId) { const p = room.players.get(c.playerId); if (p) c.revealed = p.name; }
    }
  }

  // ---------- simulation ----------
  function collide(cat) {
    cat.x = clamp(cat.x, 40, WORLD.w - 40);
    cat.y = clamp(cat.y, COUNTER.h + 35, WORLD.h - 40);
    for (const t of TABLES) {
      const d = dist(cat, t);
      const min = t.r * 0.82;
      if (d < min && d > 0.01) {
        cat.x = t.x + ((cat.x - t.x) / d) * min;
        cat.y = t.y + ((cat.y - t.y) / d) * min;
      }
    }
  }

  function moveToward(cat, tx, ty, speed, dt) {
    const dx = tx - cat.x; const dy = ty - cat.y;
    const d = Math.hypot(dx, dy);
    if (d < 6) { cat.vx = 0; cat.vy = 0; return true; }
    cat.vx = (dx / d) * speed; cat.vy = (dy / d) * speed;
    cat.dir = Math.atan2(dy, dx);
    cat.x += cat.vx * dt; cat.y += cat.vy * dt;
    collide(cat);
    return d < 24;
  }

  // Bruit (miaou, tir, tasse, poisson volé) : les chats proches tournent la
  // tête vers la source. Indice d'ambiance légitime : on voit une zone,
  // jamais une identité — PNJ, gardiens et agents réagissent pareil.
  function noiseAt(room, x, y, radius = 340, exceptId = null) {
    for (const c of room.cats) {
      if (c.id === exceptId || c.ghost) continue;
      const d = Math.hypot(c.x - x, c.y - y);
      if (d < radius) { c.lookT = rand(0.9, 1.7); c.lookDir = Math.atan2(y - c.y, x - c.x); }
    }
  }

  // Vie sociale PNJ : un événement à la fois, en rotation — duo toilette,
  // sieste de groupe sur le tapis, poursuite de pelote. Les PNJ occupés
  // ignorent leur routine, ce qui rend les agents humains plus lisibles
  // par contraste, sans aucun marqueur d'identité.
  const SOCIAL_TYPES = ['duo', 'sieste', 'pelote'];
  function startSocial(room) {
    const type = SOCIAL_TYPES[room.socialSeq++ % SOCIAL_TYPES.length];
    const npcs = room.cats.filter((c) => c.kind === 'npc' && !c.ghost && c.fleeT <= 0);
    if (npcs.length < 4) return;
    const shuffled = [...npcs].sort(() => rng() - 0.5);
    const count = type === 'duo' ? 2 : type === 'sieste' ? 4 : 3;
    const chosen = shuffled.slice(0, count);
    const cx = type === 'sieste' ? 530 : rand(220, 680);
    const cy = type === 'sieste' ? 820 : rand(360, 940);
    room.social = { type, t: type === 'sieste' ? 9 : 7, x: cx, y: cy, ids: chosen.map((c) => c.id) };
    chosen.forEach((c, i) => { c.social = type; c.socialSlot = i; c.action = null; c.actionT = 0; });
    if (type === 'pelote') room.yarn = { x: cx, y: cy, vx: rand(-90, 90), vy: rand(-70, 70) };
  }
  function endSocial(room) {
    if (room.social) for (const c of room.cats) if (room.social.ids.includes(c.id)) { c.social = null; c.stateT = Math.min(c.stateT, rand(0.5, 2)); }
    room.social = null; room.yarn = null; room.socialAt = room.elapsed + rand(6, 11);
  }
  function socialThink(room, cat, dt) {
    const soc = room.social; if (!soc) { cat.social = null; return false; }
    const i = cat.socialSlot;
    if (soc.type === 'duo') {
      const side = i === 0 ? -1 : 1;
      const arrived = moveToward(cat, soc.x + side * 34, soc.y + (i ? 10 : -10), 120 * cat.speedSeed, dt);
      if (arrived) { cat.vx = 0; cat.vy = 0; cat.dir = side < 0 ? 0 : Math.PI; cat.action = 'duo-toilette'; }
      else cat.action = null;
    } else if (soc.type === 'sieste') {
      const a = (i / 4) * Math.PI * 2 + 0.6;
      const arrived = moveToward(cat, soc.x + Math.cos(a) * 52, soc.y + Math.sin(a) * 52, 95 * cat.speedSeed, dt);
      if (arrived) { cat.vx = 0; cat.vy = 0; cat.dir = a + Math.PI / 2; cat.action = 'sieste'; }
      else cat.action = null;
    } else if (soc.type === 'pelote' && room.yarn) {
      const a = (i / 3) * Math.PI * 2 + room.elapsed * 0.7;
      moveToward(cat, room.yarn.x + Math.cos(a) * 46, room.yarn.y + Math.sin(a) * 46, 245 * cat.speedSeed, dt);
      cat.action = 'pelote';
    }
    return true;
  }

  function npcThink(room, cat, dt) {
    if (cat.jumpT > 0) cat.jumpT -= dt;
    if (cat.fleeT > 0) { cat.fleeT -= dt; moveToward(cat, cat.fleeX, cat.fleeY, 300 * cat.speedSeed, dt); return; }
    if (cat.actionT > 0) { cat.actionT -= dt; if (cat.actionT <= 0 && !cat.social) cat.action = null; }
    if (cat.social && room.social && !room.laser) { socialThink(room, cat, dt); return; }
    if (room.laser) {
      moveToward(cat, room.laser.x + rand(-30, 30), room.laser.y + rand(-30, 30), 235 * cat.speedSeed, dt);
      return;
    }
    cat.stateT -= dt;
    if (cat.stateT <= 0) {
      const r = rng();
      if (r < 0.45) { cat.state = 'wander'; const s = freeSpot(); cat.tx = s.x; cat.ty = s.y; cat.stateT = rand(3, 7); }
      else if (r < 0.62) { cat.state = 'eat'; const b = pick(BOWLS); cat.tx = b.x + rand(-40, 40); cat.ty = b.y + rand(-40, 40); cat.stateT = rand(3, 6); }
      else if (r < 0.78) { cat.state = 'sleep'; cat.action = 'dormir'; cat.actionT = rand(3, 7); cat.stateT = cat.actionT; }
      else if (r < 0.86) { cat.state = 'groom'; cat.action = 'toilette'; cat.actionT = rand(2, 4); cat.stateT = cat.actionT; }
      else if (r < 0.94) { // renifle un poisson : même posture que le vol, tell ambigu
        cat.state = 'sniff'; const f = pick(room.fish.filter((x) => x.available)) || pick(FISH_SPOTS);
        cat.tx = f.x + rand(-55, 55); cat.ty = f.y + rand(-55, 55); cat.stateT = rand(3, 5);
      }
      else { cat.state = 'miaou'; cat.action = 'miaou'; cat.actionT = 1.2; cat.stateT = rand(2, 4); noiseAt(room, cat.x, cat.y, 300, cat.id); }
    }
    if (cat.state === 'wander' || cat.state === 'eat' || cat.state === 'sniff') {
      const arrived = moveToward(cat, cat.tx, cat.ty, 95 * cat.speedSeed, dt);
      if (arrived && cat.state === 'eat' && !cat.action) { cat.action = 'manger'; cat.actionT = 2.5; }
      if (arrived && cat.state === 'sniff' && !cat.action) { cat.action = 'renifle'; cat.actionT = 2.2; }
    } else { cat.vx = 0; cat.vy = 0; }
  }

  function botThink(room, p, cat, dt) {
    p.botThinkT -= dt;
    if (cat.actionT > 0) { cat.actionT -= dt; if (cat.actionT <= 0) cat.action = null; }
    if (p.ghost) { npcThink(room, cat, dt); return; }
    const speed = 150 * cat.speedSeed * (p.hunger < 20 ? 0.55 : 1);
    // Faim : tout le monde passe à la gamelle.
    if (p.hunger < 35) {
      const bowl = BOWLS.sort((a, b) => dist(cat, a) - dist(cat, b))[0];
      if (moveToward(cat, bowl.x + 30, bowl.y + 30, speed, dt) && p.action !== 'manger') {
        p.action = 'manger'; p.actionT = 2; cat.action = 'manger'; cat.actionT = 2;
      }
      return;
    }
    if (room.laser && rng() < 0.85) { moveToward(cat, room.laser.x, room.laser.y, 220, dt); return; }
    if (p.role === 'thief') {
      const fish = room.fish.filter((f) => f.available).sort((a, b) => dist(cat, a) - dist(cat, b))[0];
      if (fish) {
        // Approche indirecte : point intermédiaire aléatoire pour ne pas foncer droit.
        if (p.botThinkT <= 0) { p.botThinkT = rand(2, 5); cat.tx = fish.x + rand(-160, 160); cat.ty = fish.y + rand(-160, 160); }
        if (dist(cat, fish) > 120) moveToward(cat, cat.tx, cat.ty, speed * 0.8, dt);
        else if (dist(cat, fish) > 78 && Math.sin(room.elapsed * 0.9 + cat.speedSeed * 9) > 0.72) { cat.vx = 0; cat.vy = 0; cat.action = 'renifle'; } // hésitation avant le vol
        else moveToward(cat, fish.x, fish.y, speed * 0.7, dt);
        return;
      }
    }
    // Gardien bot : patrouille, accuse un voleur en plein vol proche.
    if (p.botThinkT <= 0) {
      p.botThinkT = rand(2, 5);
      const s = freeSpot(); cat.tx = s.x; cat.ty = s.y;
      if (rng() < 0.25) { cat.action = pick(['miaou', 'toilette', 'dormir']); cat.actionT = 2; }
    }
    moveToward(cat, cat.tx, cat.ty, speed * 0.75, dt);
    if (p.accuseCharges > 0) {
      for (const other of room.players.values()) {
        if (other.role === 'thief' && !other.caught && other.stealT > 0.7) {
          const oc = catOf(room, other);
          if (oc && dist(cat, oc) < 420 && rng() < dt * 0.8) {
            try { shoot(room.code, p.id, oc.id); } catch { /* pas de balle */ }
          }
        }
      }
    }
  }

  function tickRoom(room, dt) {
    if (room.phase !== 'playing') return false;
    room.elapsed += dt;
    room.timeLeft = Math.max(0, cfg.durationSec - room.elapsed);
    if (room.bannerT > 0 && room.bannerT < 900) { room.bannerT -= dt; if (room.bannerT <= 0) room.banner = null; }

    // Laser chaos
    if (!room.laser && room.laserAt.length && room.elapsed >= room.laserAt[0]) {
      room.laserAt.shift();
      room.laser = { x: rand(150, 750), y: rand(300, 1000), t: 6, tx: 0, ty: 0 };
      room.laser.tx = room.laser.x; room.laser.ty = room.laser.y;
      room.banner = 'LASER ! Tout le monde court !'; room.bannerT = 3; noiseAt(room, room.laser.x, room.laser.y, 900);
      addMoment(room, 'laser', 'Événement laser', room.laser.x, room.laser.y);
    }
    if (room.laser) {
      room.laser.t -= dt;
      if (dist(room.laser, { x: room.laser.tx, y: room.laser.ty }) < 30) {
        room.laser.tx = rand(120, 780); room.laser.ty = rand(260, 1080);
      }
      const dx = room.laser.tx - room.laser.x; const dy = room.laser.ty - room.laser.y;
      const d = Math.hypot(dx, dy) || 1;
      room.laser.x += (dx / d) * 260 * dt; room.laser.y += (dy / d) * 260 * dt;
      if (room.laser.t <= 0) room.laser = null;
    }

    for (const f of room.fish) {
      if (!f.available) {
        f.respawnT -= dt;
        if (f.respawnT <= 0) {
          const spot = pick(FISH_SPOTS);
          f.x = spot.x; f.y = spot.y; f.available = true;
        }
      }
    }

    // Vie sociale : rotation duo/sieste/pelote, pelote qui roule et rebondit.
    if (!room.social && !room.laser && room.elapsed >= room.socialAt) startSocial(room);
    if (room.social) {
      room.social.t -= dt;
      if (room.yarn) {
        const yn = room.yarn;
        yn.x += yn.vx * dt; yn.y += yn.vy * dt;
        yn.vx *= (1 - dt * 0.35); yn.vy *= (1 - dt * 0.35);
        if (Math.hypot(yn.vx, yn.vy) < 55) { const a = rand(0, Math.PI * 2); yn.vx += Math.cos(a) * 130; yn.vy += Math.sin(a) * 130; }
        if (yn.x < 90 || yn.x > WORLD.w - 90) yn.vx *= -1;
        if (yn.y < 260 || yn.y > WORLD.h - 90) yn.vy *= -1;
        yn.x = clamp(yn.x, 80, WORLD.w - 80); yn.y = clamp(yn.y, 250, WORLD.h - 80);
      }
      if (room.social.t <= 0 || room.laser) endSocial(room);
    }
    for (const cat of room.cats) if (cat.lookT > 0) cat.lookT -= dt;

    for (const cat of room.cats) {
      if (cat.kind === 'npc') { npcThink(room, cat, dt); continue; }
      const p = room.players.get(cat.playerId);
      if (!p) continue;
      // Faim + actions en cours
      if (!p.ghost) {
        p.hunger = p.action === 'manger'
          ? clamp(p.hunger + 55 * dt, 0, 100)
          : clamp(p.hunger - (100 / cfg.hungerSec) * dt * (p.action === 'dormir' ? 0.4 : 1), 0, 100);
        if (p.hunger <= 0) {
          p.miaouT -= dt;
          if (p.miaouT <= 0) { p.miaouT = 4; cat.action = 'miaou'; cat.actionT = 1.2; }
        }
      }
      if (p.actionT > 0) {
        p.actionT -= dt;
        if (p.action === 'manger' && p.actionT <= 0) {
          p.hunger = 100;
          p.ammo = 3; if (p.role === 'guardian') p.accuseCharges = Math.max(p.accuseCharges, 1);
        }
        if (p.actionT <= 0) { p.action = null; if (cat.actionT <= 0) cat.action = null; }
      }
      if (cat.actionT > 0 && p.bot) { /* géré dans botThink */ }
      else if (cat.actionT > 0) { cat.actionT -= dt; if (cat.actionT <= 0 && !p.action) cat.action = null; }

      if (p.shootCd > 0) p.shootCd -= dt;
      if (cat.jumpT > 0) cat.jumpT -= dt;
      if (cat.fleeT > 0 && p.bot) { cat.fleeT -= dt; moveToward(cat, cat.fleeX, cat.fleeY, 300, dt); }
      else if (p.bot) { botThink(room, p, cat, dt); }
      else {
        const busy = p.action === 'dormir' || p.action === 'manger';
        const speed = 175 * (p.hunger < 20 && !p.ghost ? 0.55 : 1) * (busy ? 0 : 1);
        cat.vx = p.input.x * speed; cat.vy = p.input.y * speed;
        if (Math.hypot(cat.vx, cat.vy) > 5) cat.dir = Math.atan2(cat.vy, cat.vx);
        cat.x += cat.vx * dt; cat.y += cat.vy * dt;
        collide(cat);
      }

      // Vol : rester près d'un poisson, immobile ou presque.
      if (p.role === 'thief' && !p.ghost && !p.caught) {
        const fish = room.fish.find((f) => f.available && dist(cat, f) < 115);
        const still = Math.hypot(cat.vx, cat.vy) < 40;
        if (fish && still) {
          p.stealT += dt;
          // Tell lisible mais ambigu : posture « renifle » identique à celle
          // des PNJ curieux près des poissons. Aucun marqueur d'identité.
          if (p.stealT > 0.25 && !p.action) cat.action = 'renifle';
          const need = room.laser ? cfg.laserStealSec : cfg.stealSec;
          if (p.stealT >= need) {
            fish.available = false; fish.respawnT = 8; p.stealT = 0;
            room.stolen += 1;
            room.banner = `Un poisson a disparu ! (${room.stolen}/${cfg.fishGoal})`; room.bannerT = 3; noiseAt(room, fish.x, fish.y, 380, cat.id);
            addMoment(room, 'steal', `${p.name} a volé un poisson`, fish.x, fish.y);
            checkEnd(room);
          }
        } else { p.stealT = Math.max(0, p.stealT - dt * 2); if (cat.action === 'renifle' && !p.action) cat.action = null; }
      } else p.stealT = 0;
    }
    checkEnd(room);
    return true;
  }

  function viewFor(room, playerId) {
    const me = room.players.get(playerId);
    const ended = room.phase === 'ended';
    const myCat = me ? room.cats.find((c) => c.id === me.catId) : null;
    const bowlDist = myCat ? Math.min(...BOWLS.map((b) => dist(myCat, b))) : null;
    return {
      code: room.code, phase: room.phase, hostId: room.hostId,
      public: !!room.public, autoStartAt: room.autoStartAt || null, now: now(),
      limits: { min: cfg.minPlayers, max: cfg.maxPlayers },
      settings: room.settings,
      players: [...room.players.values()].map((p) => ({
        id: p.id, name: p.name, bot: p.bot, connected: p.connected,
        role: ended ? p.role : null, ghost: p.ghost, caught: p.caught,
      })),
      me: me ? {
        id: me.id, name: me.name, role: me.role, catId: me.catId,
        hunger: Math.round(me.hunger), accuseCharges: me.accuseCharges,
        ghost: me.ghost, stealT: me.stealT, ammo: me.ammo, shootCd: Math.max(0, me.shootCd),
        stealNeed: room.laser ? cfg.laserStealSec : cfg.stealSec,
        nearBowl: bowlDist !== null && bowlDist <= EAT_RADIUS, bowlDist: bowlDist === null ? null : Math.round(bowlDist),
      } : null,
      cats: room.cats.map((c) => ({
        id: c.id, x: Math.round(c.x), y: Math.round(c.y), dir: c.dir,
        action: c.action, ghost: c.ghost, revealed: c.revealed, jumpT: Math.max(0, c.jumpT || 0), fleeing: (c.fleeT || 0) > 0, vx: Math.round(c.vx || 0), vy: Math.round(c.vy || 0),
        mine: me && c.id === me.catId, lookT: Math.max(0, c.lookT || 0), lookDir: c.lookDir || 0, social: c.social || null,
      })),
      fish: room.fish.map((f) => ({ id: f.id, x: f.x, y: f.y, available: f.available })),
      bowls: BOWLS, eatRadius: EAT_RADIUS, tables: TABLES, world: WORLD,
      stolen: room.stolen, fishGoal: cfg.fishGoal,
      timeLeft: Math.ceil(room.timeLeft), laser: room.laser
        ? { x: Math.round(room.laser.x), y: Math.round(room.laser.y) } : null,
      banner: room.banner, winner: room.winner, lastShot: room.lastShot || null,
      elapsed: Math.round(room.elapsed * 10) / 10, durationSec: cfg.durationSec,
      yarn: room.yarn ? { x: Math.round(room.yarn.x), y: Math.round(room.yarn.y) } : null,
      socialType: room.social ? room.social.type : null,
      moments: ended ? room.moments : room.moments.filter((m) => m.type !== 'steal'),
    };
  }

  function disconnect(code, playerId, socketId) {
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.get(playerId);
    if (p && p.socketId === socketId) {
      p.connected = false; p.input = { x: 0, y: 0 };
      // Salon public : si plus personne n'est là, le compte à rebours repart
      // de zéro au retour (schedulePublic) et le nettoyage vide est armé.
      if (room.public && connectedHumans(room).length <= 1) room.autoStartAt = null;
      schedulePublic(room); scheduleEmptyCleanup(room);
    }
  }

  function leave(code, playerId) {
    const room = rooms.get(code);
    if (!room) return;
    room.players.delete(playerId);
    if (room.hostId === playerId) {
      const next = [...room.players.values()].find((p) => !p.bot);
      room.hostId = next ? next.id : null;
    }
    if (![...room.players.values()].some((p) => !p.bot)) {
      clearTimeout(room.autoTimer); clearTimeout(room.emptyTimer);
      rooms.delete(code);
      return;
    }
    if (room.public && connectedHumans(room).length <= 1) room.autoStartAt = null;
    schedulePublic(room); scheduleEmptyCleanup(room); onChange(room);
  }

  function sweep() {
    const cutoff = now() - 30 * 60 * 1000;
    for (const [code, room] of rooms) {
      const emptyPublic = room.public && !connectedHumans(room).length
        && room.lastActivity < now() - cfg.publicEmptyGraceMs;
      if (room.lastActivity < cutoff || emptyPublic) {
        clearTimeout(room.autoTimer); clearTimeout(room.emptyTimer);
        rooms.delete(code);
      }
    }
  }

  function shutdown() {
    for (const room of rooms.values()) { clearTimeout(room.autoTimer); clearTimeout(room.emptyTimer); }
  }

  return {
    createRoom, joinRoom, joinPublic, publicStatus, getRoom, setBots, startGame, resetToLobby, shutdown,
    setInput, doAction, accuse, shoot, tickRoom, viewFor, disconnect, leave, sweep,
    stats: () => ({ chatsRooms: rooms.size }),
    _rooms: rooms,
  };
}

module.exports = { createChatsService, ChatsError, WORLD, TABLES, BOWLS, EAT_RADIUS, PARASOLS, ROOF_PROPS };
