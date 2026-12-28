'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const { createChatsService } = require('../src/chats/engine');

function soloGame(config = {}) {
  let seed = 42;
  const rng = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const svc = createChatsService({ rng, config });
  const { room, player } = svc.createRoom('Wassim', 'sock1');
  svc.startGame(room.code, player.id);
  return { svc, room, player };
}

test('solo : bots de remplissage, 20 PNJ, rôles distribués', () => {
  const { svc, room, player } = soloGame();
  assert.equal(room.phase, 'playing');
  assert.equal(room.players.size, 4);
  assert.equal(room.cats.filter((c) => c.kind === 'npc').length, 20);
  assert.equal(room.cats.length, 24);
  const thieves = [...room.players.values()].filter((p) => p.role === 'thief');
  assert.equal(thieves.length, 1);
  const view = svc.viewFor(room, player.id);
  assert.ok(view.me.role);
  // Aucune identité des autres chats dans la vue.
  assert.ok(view.cats.every((c) => !('playerId' in c)));
  assert.ok(view.players.every((p) => p.role === null));
});

test('vol : rester 2 s près d\'un poisson le vole', () => {
  const { svc, room } = soloGame();
  const thief = [...room.players.values()].find((p) => p.role === 'thief');
  const cat = room.cats.find((c) => c.id === thief.catId);
  const fish = room.fish[0];
  cat.x = fish.x + 60; cat.y = fish.y; cat.vx = 0; cat.vy = 0;
  thief.bot = false; thief.input = { x: 0, y: 0 };
  for (const p of room.players.values()) if (p.role === 'guardian') p.accuseCharges = 0;
  for (let i = 0; i < 25; i++) svc.tickRoom(room, 0.1);
  assert.equal(room.stolen, 1);
  assert.equal(fish.available, false);
});

test('accusation juste : voleur attrapé et révélé', () => {
  const { svc, room } = soloGame();
  const thief = [...room.players.values()].find((p) => p.role === 'thief');
  const guardian = [...room.players.values()].find((p) => p.role === 'guardian');
  const gCat = room.cats.find((c) => c.id === guardian.catId);
  const tCat = room.cats.find((c) => c.id === thief.catId);
  gCat.x = tCat.x + 40; gCat.y = tCat.y;
  svc.accuse(room.code, guardian.id, tCat.id);
  assert.equal(thief.caught, true);
  assert.equal(tCat.revealed, thief.name);
  assert.equal(room.phase, 'ended');
  assert.equal(room.winner, 'guardians');
});

test('fausse accusation : chat fantôme, charge consommée', () => {
  const { svc, room } = soloGame();
  const guardian = [...room.players.values()].find((p) => p.role === 'guardian');
  const gCat = room.cats.find((c) => c.id === guardian.catId);
  const npc = room.cats.find((c) => c.kind === 'npc');
  gCat.x = npc.x + 40; gCat.y = npc.y;
  svc.accuse(room.code, guardian.id, npc.id);
  assert.equal(guardian.ghost, true);
  assert.equal(guardian.accuseCharges, 0);
  assert.throws(() => svc.accuse(room.code, guardian.id, npc.id), /pas accuser|épuisée/);
});

test('faim : baisse avec le temps, gamelle recharge faim + accusation', () => {
  const { svc, room } = soloGame();
  const guardian = [...room.players.values()].find((p) => p.role === 'guardian' && !p.bot)
    || [...room.players.values()].find((p) => p.role === 'guardian');
  guardian.bot = false; guardian.input = { x: 0, y: 0 };
  guardian.accuseCharges = 0;
  // Évite qu'un gardien bot termine la manche pendant la mesure de faim.
  for (const p of room.players.values()) if (p.bot) { p.ammo = 0; p.accuseCharges = 0; }
  for (let i = 0; i < 100; i++) svc.tickRoom(room, 0.1);
  assert.ok(guardian.hunger < 90, `hunger=${guardian.hunger}`);
  const cat = room.cats.find((c) => c.id === guardian.catId);
  cat.x = 120; cat.y = 620;
  svc.doAction(room.code, guardian.id, 'manger');
  for (let i = 0; i < 25; i++) svc.tickRoom(room, 0.1);
  assert.ok(guardian.hunger > 98, `hunger=${guardian.hunger}`);
  assert.equal(guardian.accuseCharges, 1);
});

test('laser : événement chaos déclenché, PNJ convergent', () => {
  const { svc, room } = soloGame();
  room.laserAt = [0.1];
  svc.tickRoom(room, 0.2);
  assert.ok(room.laser, 'laser actif');
  const before = room.cats.filter((c) => c.kind === 'npc')
    .reduce((s, c) => s + Math.hypot(c.x - room.laser.x, c.y - room.laser.y), 0);
  for (let i = 0; i < 30; i++) svc.tickRoom(room, 0.1);
  const after = room.cats.filter((c) => c.kind === 'npc')
    .reduce((s, c) => s + Math.hypot(c.x - (room.laser?.x ?? 450), c.y - (room.laser?.y ?? 600)), 0);
  assert.ok(after < before, `convergence ${before} -> ${after}`);
});

test('fin au temps écoulé : gardiens gagnent, rôles révélés', () => {
  const { svc, room, player } = soloGame({ durationSec: 1 });
  for (let i = 0; i < 15; i++) svc.tickRoom(room, 0.1);
  assert.equal(room.phase, 'ended');
  const view = svc.viewFor(room, player.id);
  assert.ok(view.players.every((p) => p.role));
});

test('sans bots : minimum 4 humains', () => {
  const svc = createChatsService({});
  const { room, player } = svc.createRoom('Solo', 's1');
  svc.setBots(room.code, player.id, false);
  assert.throws(() => svc.startGame(room.code, player.id), /au moins 4/);
});

test('client : enterRoom re-rend l\u2019état reçu avant l\u2019ack (bouton hôte actif dès la création)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'app.js'), 'utf8');
  // L'état est diffusé par le serveur avant l'ack room:create/room:join :
  // sans re-rendu après l'affectation de myId, l'hôte voit « En attente de l'hôte… ».
  assert.match(app, /function enterRoom\(res\) \{[\s\S]*?myId = res\.playerId;[\s\S]*?if \(state && state\.code === res\.code\) renderCurrent\(\);/);
  assert.match(app, /function renderCurrent\(\) \{[\s\S]*?renderLobby\(\);/);
});

test('tir juste : agent secret éliminé et révélé, balle consommée', () => {
  const { svc, room } = soloGame();
  const thief = [...room.players.values()].find((p) => p.role === 'thief');
  const guardian = [...room.players.values()].find((p) => p.role === 'guardian');
  const gCat = room.cats.find((c) => c.id === guardian.catId);
  const tCat = room.cats.find((c) => c.id === thief.catId);
  gCat.x = tCat.x + 220; gCat.y = tCat.y;
  svc.shoot(room.code, guardian.id, tCat.id);
  assert.equal(thief.caught, true);
  assert.equal(tCat.revealed, thief.name);
  assert.equal(guardian.ammo, 2);
  assert.equal(room.winner, 'guardians');
  assert.ok(room.lastShot);
});

test('tir fausse cible PNJ : tireur révélé, éliminé, PNJ fuient', () => {
  const { svc, room } = soloGame();
  const guardian = [...room.players.values()].find((p) => p.role === 'guardian');
  const gCat = room.cats.find((c) => c.id === guardian.catId);
  const npc = room.cats.find((c) => c.kind === 'npc');
  gCat.x = npc.x + 180; gCat.y = npc.y;
  svc.shoot(room.code, guardian.id, npc.id);
  assert.equal(guardian.ghost, true);
  assert.equal(gCat.revealed, guardian.name);
  assert.ok(room.cats.some((c) => c.fleeT > 0));
});

test('tir trop loin refusé, saut et vue 3D (ammo/jumpT)', () => {
  const { svc, room, player } = soloGame();
  const guardian = [...room.players.values()].find((p) => p.role === 'guardian');
  const gCat = room.cats.find((c) => c.id === guardian.catId);
  const npc = room.cats.find((c) => c.kind === 'npc');
  gCat.x = 60; gCat.y = 1140; npc.x = 840; npc.y = 240;
  assert.throws(() => svc.shoot(room.code, guardian.id, npc.id), /Trop loin/);
  svc.doAction(room.code, player.id, 'sauter');
  const view = svc.viewFor(room, player.id);
  assert.equal(view.me.ammo, 3);
  assert.ok(view.cats.find((c) => c.mine).jumpT > 0);
});

test('manger loin d’une gamelle : feedback clair, faim non rechargée ; près : faim remonte pendant le repas', () => {
  const { svc, room, player } = soloGame();
  const cat = room.cats.find((c) => c.id === player.catId);
  player.hunger = 40; player.ammo = 0;
  cat.x = 450; cat.y = 450; // loin des gamelles (120,620) etc.
  svc.doAction(room.code, player.id, 'manger');
  assert.match(player.feedback, /gamelle turquoise/);
  assert.notEqual(player.action, 'manger');
  cat.x = 120; cat.y = 620;
  svc.doAction(room.code, player.id, 'manger');
  assert.match(player.feedback, /Tu manges/);
  svc.tickRoom(room, 0.5);
  assert.ok(player.hunger > 55, `hunger=${player.hunger}`);
  for (let i = 0; i < 20; i++) svc.tickRoom(room, 0.1);
  assert.equal(player.ammo, 3);
});

test('saut : jumpT 0,8 s synchronisé pour animation visible', () => {
  const { svc, room, player } = soloGame();
  svc.doAction(room.code, player.id, 'sauter');
  const view = svc.viewFor(room, player.id);
  assert.ok(view.cats.find((c) => c.mine).jumpT >= 0.79);
});

test('gamelle : rayon généreux aligné client/serveur, nearBowl dans la vue', () => {
  const { svc, room, player } = soloGame();
  const cat = room.cats.find((c) => c.id === player.catId);
  cat.x = 120 + 170; cat.y = 620; // 170 de la gamelle (120,620) : dans le rayon 190
  const view = svc.viewFor(room, player.id);
  assert.equal(view.eatRadius, 190);
  assert.equal(view.me.nearBowl, true);
  assert.equal(view.me.bowlDist, 170);
  svc.doAction(room.code, player.id, 'manger');
  assert.match(player.feedback, /Tu manges/);
  cat.x = 450; cat.y = 450;
  assert.equal(svc.viewFor(room, player.id).me.nearBowl, false);
});

test('CSS visée : scope 100 % transparent, aucun fond noir, toast hors boutons', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'style.css'), 'utf8');
  const scope = css.match(/#scope\{([^}]*)\}/)[1];
  assert.match(scope, /background:transparent/);
  assert.doesNotMatch(scope, /gradient|rgba\(0,0,0/);
  const toast = css.match(/\.toast\{([^}]*)\}/)[1];
  assert.match(toast, /top:calc/);
  assert.match(toast, /pointer-events:none/);
  assert.doesNotMatch(toast, /bottom:150px/);
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'index.html'), 'utf8');
  assert.match(html, /style\.css\?v=/); // cache-busting : le mobile ne garde pas l'ancien CSS noir
  assert.match(html, /app\.js\?v=/);
});

test('qualité Rallye itération 1 bisectée : textures procédurales, particules, chats détaillés, perf', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'app.js'), 'utf8');
  for (const marker of ['proceduralTextures','initParticles','CAFÉ DES CHATS','whisker','animated.fans','camShake','Math.min(devicePixelRatio']) {
    if (marker === 'whisker') assert.match(app, /LineBasicMaterial.*ffffff/s);
    else assert.ok(app.includes(marker), marker);
  }
  assert.ok(!app.includes('scene.traverse((o) => {\n    if (o.name'));
});

test('joystick caméra-relative : droite = droite écran, haut = loin de la caméra, tout yaw', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'app.js'), 'utf8');
  const src = app.match(/function cameraRelativeInput\(ix, iy, yaw\) \{[\s\S]*?\n\}/)[0];
  const cameraRelativeInput = eval(`(${src})`);
  const close = (a, b) => Math.abs(a - b) < 1e-9;
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2, 0.7, -2.3, 3.1]) {
    // Vecteurs monde (X,Z) = serveur (x,y) : avant caméra et droite écran.
    const F = { x: Math.sin(yaw), y: Math.cos(yaw) };
    const R = { x: -Math.cos(yaw), y: Math.sin(yaw) }; // F × (0,1,0)
    const dot = (a, b) => a.x * b.x + a.y * b.y;
    const up = cameraRelativeInput(0, -1, yaw);    // pousser haut
    const down = cameraRelativeInput(0, 1, yaw);   // pousser bas
    const right = cameraRelativeInput(1, 0, yaw);  // pousser droite
    const left = cameraRelativeInput(-1, 0, yaw);  // pousser gauche
    assert.ok(close(dot(up, F), 1) && close(dot(up, R), 0), `haut yaw=${yaw}`);
    assert.ok(close(dot(down, F), -1) && close(dot(down, R), 0), `bas yaw=${yaw}`);
    assert.ok(close(dot(right, R), 1) && close(dot(right, F), 0), `droite yaw=${yaw}`);
    assert.ok(close(dot(left, R), -1) && close(dot(left, F), 0), `gauche yaw=${yaw}`);
    const diag = cameraRelativeInput(1, -1, yaw); // haut-droite normalisé
    assert.ok(close(Math.hypot(diag.x, diag.y), 1) && dot(diag, F) > 0 && dot(diag, R) > 0);
  }
  // sendInput utilise bien ce mapping (joystick + clavier).
  assert.match(app, /cameraRelativeInput\(ix, iy, camYaw\)/);
});

test('scène bleue mobile : aucun dôme shader plein écran, caméra posée au spawn', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'app.js'), 'utf8');
  // Le dôme SphereGeometry(330)+ShaderMaterial BackSide recouvrait la scène en prod mobile.
  assert.doesNotMatch(app, /SphereGeometry\(330/);
  assert.doesNotMatch(app, /ShaderMaterial/);
  assert.match(app, /scene\.background = new THREE\.Color/);
  // Fog pré-qualité vérifié en prod (90-240) : toit et chats nets, ville voilée.
  const fog = app.match(/new THREE\.Fog\(0x[0-9a-f]+, (\d+), (\d+)\)/);
  assert.ok(fog && Number(fog[1]) === 90 && Number(fog[2]) === 240, 'fog pré-qualité restauré');
  // Caméra initialisée + snap derrière mon chat dès sa création, gardes NaN.
  assert.match(app, /camera\.position\.set\(0, 9, -16\)/);
  assert.match(app, /if \(c\.mine\) camSnap = true/);
  assert.match(app, /camSnap && mine/);
  assert.match(app, /Number\.isFinite\(camYaw\)/);
  assert.match(app, /webglcontextlost/);
});

test('écran bleu persistant : pipeline pré-qualité restauré, aucun flou CSS, gardes anti-blank', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'style.css'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'index.html'), 'utf8');
  // Suspects qualité1 retirés : ACES, bumpMap sRGB, verre transparent, backdrop-filter iOS.
  assert.doesNotMatch(app, /ACESFilmicToneMapping|bumpMap|toneMappingExposure/);
  assert.doesNotMatch(css, /backdrop-filter/);
  // Lumières/ombres pré-qualité exactes.
  assert.match(app, /HemisphereLight\(0xffd9b0, 0x7a5a44, 0\.98\)/); // fin de journée
  assert.match(app, /DirectionalLight\(0xffb36b, 2\.05\)/); // soleil bas doré, sans ACES
  assert.match(app, /shadow\.mapSize\.set\(innerWidth < 700 \? 1024 : 2048/);
  assert.match(app, /flatShading: true/);
  // Textures/props/particules compatibles conservés.
  assert.match(app, /proceduralTextures\(\)/);
  assert.match(app, /initParticles\(\)/);
  assert.match(app, /CAFÉ DES CHATS/);
  // Gardes : glReady seulement après succès, frame rend même si l'anim plante.
  assert.ok(app.indexOf('buildEnvironment();') < app.indexOf('glReady = true;'));
  assert.match(app, /catch \(e\) \{[\s\S]*?renderer\.render\(scene, camera\)/);
  assert.match(app, /webglcontextrestored/);
  // Overlay debug ?debug=1 + cache-busting neuf.
  assert.match(app, /get\('debug'\) === '1'/);
  assert.match(html, /id="debug"/);
  assert.match(html, /qualite7/);
});

test('canvas 2D : ellipse 7 args obligatoires, audit arité des autres API', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'app.js'), 'utf8');
  // Compte les arguments de premier niveau de chaque appel .methode(...).
  const arities = (name) => {
    const out = []; const re = new RegExp('\\.' + name + '\\(', 'g'); let m;
    while ((m = re.exec(app))) {
      let i = m.index + m[0].length, depth = 1, commas = 0, quote = null;
      for (; i < app.length && depth > 0; i++) {
        const c = app[i];
        if (quote) { if (c === quote && app[i - 1] !== '\\') quote = null; continue; }
        if (c === "'" || c === '"' || c === '`') quote = c;
        else if (c === '(') depth++;
        else if (c === ')') depth--;
        else if (c === ',' && depth === 1) commas++;
      }
      out.push(commas + 1);
    }
    return out;
  };
  // Cause écran bleu : ellipse(x,y,rx,ry,rotation,start,end) exige 7 args.
  const ell = arities('ellipse');
  assert.ok(ell.length >= 2, 'appels ellipse présents');
  assert.ok(ell.every(n => n === 7), `ellipse arités ${ell} (7 requis)`);
  // Audit autres API canvas utilisées : arités valides.
  const ranges = { arc: [5, 6], bezierCurveTo: [6, 6], roundRect: [4, 5],
    createLinearGradient: [4, 4], createRadialGradient: [6, 6], setLineDash: [1, 1], fillRect: [4, 4], strokeRect: [4, 4],
    fillText: [3, 4], translate: [2, 2], rotate: [1, 1] };
  for (const [name, [lo, hi]] of Object.entries(ranges)) {
    for (const n of arities(name)) assert.ok(n >= lo && n <= hi, `${name} arité ${n} hors ${lo}-${hi}`);
  }
});

test('qualité itération 2 : chats articulés, snapshots, pigeons, props café', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'app.js'), 'utf8');
  // Pattes 2 segments hanche/genou, oreilles pivot, queue 5 segments.
  assert.match(app, /legs\.push\(\{ hip, knee, front:/);
  assert.match(app, /earPivot/);
  assert.match(app, /for \(let i = 0; i < 5; i\+\+\) \{\n    const seg/);
  // Poses fondues : assise, toilette patte levée, sommeil, miaou, fuite.
  for (const pose of ['sit:', 'groom:', 'sleep:', 'meow:', 'flee:']) assert.ok(app.includes(pose), pose);
  assert.match(app, /patte de toilette levée/);
  // Interpolation réseau snapshots + extrapolation bornée.
  assert.match(app, /rec\.snaps\.push/);
  assert.match(app, /renderT = nowMs - \(rec\.mine \? 45 : 110\)/);
  assert.match(app, /Math\.min\(0\.08, \(renderT - b\.t\) \/ 1000\)/);
  // Pigeons : perchés, envol au tir, retour.
  assert.match(app, /function buildPigeons/);
  assert.match(app, /function scatterPigeons/);
  assert.match(app, /scatterPigeons\(a\.x, a\.z\)/);
  assert.match(app, /updatePigeons\(dt, t\)/);
  // Props café + lumière fin de journée sans suspects.
  assert.match(app, /MENU/);
  assert.match(app, /0xf3bd8f/);
  assert.doesNotMatch(app, /ACESFilmicToneMapping|bumpMap|ShaderMaterial/);
});

test('qualité itération 3 : visée épaule, cône généreux, pigeons au coup réel, adaptatif, ambiance, vibration', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'index.html'), 'utf8');
  assert.match(html, /qualite7/);
  // Caméra épaule responsive + axe parallèle (réticule dégagé de mon chat).
  assert.match(app, /hHalfFov/);
  assert.match(app, /const shoulder = aiming \? THREE\.MathUtils\.clamp\(distCam \* Math\.tan\(hHalfFov\) \* 0\.78, 1\.9, 4\.4\) : 0/);
  assert.match(app, /camera\.lookAt\(camera\.position\.x \+ fx \* 24/);
  // Mon chat semi-transparent et plus bas en visée, matériaux clonés par chat.
  assert.match(app, /fadeMats/);
  assert.match(app, /const fadeTarget = aiming \? 0\.34 : 1/);
  assert.match(app, /rec\.mine && aiming \? 0\.38 : 0/);
  // Aide visée : cône écran généreux, plus proche du réticule, anneau jaune.
  assert.match(app, /const cone = aiming \? 0\.36 : 0\.24/);
  assert.match(app, /screenDist > cone/);
  assert.match(app, /targetRing\.visible = !!best/);
  assert.doesNotMatch(app, /intersectObjects\(hits/);
  // Pigeons/bang seulement au coup réel diffusé serveur, rien d'optimiste dans shoot().
  const shootFn = app.match(/async function shoot\(\) \{[\s\S]*?\n\}/)[0];
  assert.doesNotMatch(shootFn, /scatterPigeons|bang\(\)/);
  assert.match(app, /scatterPigeons\(a\.x, a\.z\)/);
  assert.match(app, /state\.lastShot\.shooterId === myId/);
  // Qualité adaptative FPS avec hystérésis (fonction pure testée).
  const src = app.match(/function nextQualityLevel\(level, fps, goodWindows\) \{[\s\S]*?\n\}/)[0];
  const nextQualityLevel = eval(`(${src})`);
  assert.deepEqual(nextQualityLevel(0, 30, 0), { level: 1, goodWindows: 0 });
  assert.deepEqual(nextQualityLevel(1, 20, 0), { level: 2, goodWindows: 0 });
  assert.deepEqual(nextQualityLevel(2, 20, 0), { level: 2, goodWindows: 0 });
  assert.deepEqual(nextQualityLevel(2, 60, 0), { level: 2, goodWindows: 1 });
  assert.deepEqual(nextQualityLevel(2, 60, 1), { level: 1, goodWindows: 0 });
  assert.deepEqual(nextQualityLevel(1, 50, 1), { level: 1, goodWindows: 0 });
  assert.match(app, /sunLight\.castShadow = qualityLevel < 2/);
  // Ambiance ronron/vent synthétisée bas volume, démarrée sur geste.
  assert.match(app, /function startAmbience\(\)/);
  assert.match(app, /purr\.frequency\.value = 54/);
  assert.match(app, /windFilter\.frequency\.value = 430/);
  assert.match(app, /ensureAudio\(true\)/);
  // Vibrations tir réel + élimination, protégées si non supportées.
  assert.match(app, /navigator\.vibrate\?\.\(pattern\)/);
  assert.match(app, /vibrate\(35\)/);
  assert.match(app, /vibrate\(\[70, 45, 110\]\)/);
});

test('tir serveur : cible choisie validée, lastShot porte shooter/target/outcome', () => {
  const { svc, room } = soloGame();
  const thief = [...room.players.values()].find((p) => p.role === 'thief');
  const guardian = [...room.players.values()].find((p) => p.role === 'guardian');
  const gCat = room.cats.find((c) => c.id === guardian.catId);
  const tCat = room.cats.find((c) => c.id === thief.catId);
  gCat.x = tCat.x + 200; gCat.y = tCat.y;
  svc.shoot(room.code, guardian.id, tCat.id);
  assert.equal(room.lastShot.shooterId, guardian.id);
  assert.equal(room.lastShot.targetId, tCat.id);
  assert.equal(room.lastShot.outcome, 'agent-eliminated');
  const view = svc.viewFor(room, guardian.id);
  assert.equal(view.lastShot.targetId, tCat.id);
});

test('qualité itération 4 : PMREM procédural fallback, LOD, slow-motion, replay, tutoriel 10 s', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'style.css'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'index.html'), 'utf8');
  assert.match(html, /qualite7/);
  // Environnement maison PMREM, fallback sans casser la scène, aucun HDR externe.
  assert.match(app, /function applyProceduralEnvironment\(\)/);
  assert.match(app, /EquirectangularReflectionMapping/);
  assert.match(app, /new THREE\.PMREMGenerator\(renderer\)/);
  assert.match(app, /pmrem\.fromEquirectangular\(tex\)/);
  assert.match(app, /catch\(e\)\{scene\.environment=null/);
  assert.doesNotMatch(app, /\.hdr|RGBELoader|ACESFilmicToneMapping|bumpMap|ShaderMaterial/);
  assert.doesNotMatch(css, /backdrop-filter/);
  assert.match(app, /envMapIntensity: 0\.38/);
  assert.match(app, /envMapIntensity:1\.05/); // poisson doré riche
  // LOD props + détails chats lointains, resserré en qualité basse.
  assert.match(app, /function registerLOD\(obj,maxDist\)/);
  assert.ok((app.match(/registerLOD\(/g) || []).length >= 4) // instancing itération 7 : moins de meshes LOD individuels;
  assert.match(app, /detailParts/);
  assert.match(app, /qualityLevel>=2\?38:58/);
  assert.match(app, /lodTimer=\.25/);
  // Slow-motion client bref, fonction pure : 0,32 au départ, retour 1.
  const src = app.match(/function timeScaleForSlowmo\(remainingMs\)\{[^\n]*\}/)[0];
  const timeScaleForSlowmo = eval(`(${src})`);
  assert.equal(timeScaleForSlowmo(0), 1);
  assert.ok(Math.abs(timeScaleForSlowmo(900) - 0.32) < 1e-9);
  assert.ok(timeScaleForSlowmo(450) > 0.32 && timeScaleForSlowmo(450) < 1);
  assert.match(app, /triggerSlowmo\(state\.lastShot\.outcome/);
  assert.match(app, /accuse-ok.*accuse-ko|type==='accuse-ok'\|\|m\.type==='accuse-ko'/);
  assert.match(app, /const dt = rawDt \* timeScaleForSlowmo/);
  // Replay fin de manche : parcours, icônes, lecture animée.
  assert.match(app, /function drawReplay\(highlight=-1\)/);
  assert.match(app, /function playReplay\(\)/);
  assert.match(app, /momentIcon\(m\.type\)/);
  assert.match(html, /id="btn-replay-play"/);
  // Tutoriel premier lancement : 4 étapes × 2,5 s, vu une fois, skippable.
  const stepsSrc = app.match(/function tutorialSteps\(role\)\{[\s\S]*?\n\}/)[0];
  const tutorialSteps = eval(`(${stepsSrc})`);
  assert.equal(tutorialSteps('thief').length, 4);
  assert.match(tutorialSteps('thief')[0], /Agent secret/);
  assert.match(tutorialSteps('guardian')[0], /Chasseur/);
  assert.match(app, /chats-tutorial-seen/);
  assert.match(app, /\},2500\); \/\/ 4 étapes/);
  assert.match(html, /id="tutorial"/);
  assert.match(html, /id="btn-tutorial-skip"/);
});

test('qualité itération 5 : ville Rallye procédurale, météo, contact, pelage, audio spatial, caméra collision', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'style.css'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'index.html'), 'utf8');
  assert.match(html, /qualite7/);
  // Ville riche : façades variées, balcons/néons/cheminées/antennes, rues/lueurs/trafic.
  assert.match(app, /function seededRand\(seed\)/);
  assert.match(app, /function buildingTexture\(base,variant=0\)/);
  assert.match(app, /balcon dessiné \/ garde-corps \/ jardinière \/ clim/);
  assert.match(app, /function buildCity\(m\)/);
  assert.match(app, /count:38/); assert.match(app, /count:30/);
  assert.match(app, /Balcons 3D \+ jardinières/);
  assert.match(app, /neonSignTexture/); assert.match(app, /animated\.neonSigns/);
  assert.match(app, /Cheminées, antennes, clim/);
  assert.match(app, /Lampadaires chauds/); assert.match(app, /Trafic lointain simple/);
  assert.match(app, /animated\.cars\.push/); assert.match(app, /function updateCity\(dt,t\)/);
  // Météo : poussière dorée/feuilles au vent, réduite par qualité adaptative.
  assert.match(app, /function initWindDust\(\)/); assert.match(app, /function updateWindDust\(dt,t\)/);
  assert.match(app, /windDust\.geometry\.setDrawRange\(0, qualityLevel === 0 \? 300 : 150\)/);
  assert.match(app, /animated\.cars\.forEach\(\(car\) => \{ car\.group\.visible = qualityLevel < 2; \}\)/);
  // Ombre de contact radiale qui reste au sol et s'estompe en l'air.
  assert.match(app, /createRadialGradient\(64,64,4,64,64,62\)/);
  assert.match(app, /blobShadow:shadow/);
  assert.match(app, /rec\.blobShadow\.position\.y=\.045-p\.y/);
  assert.match(app, /rec\.blobShadow\.material\.opacity/);
  // Pelage plus dense : rayures, selle, ventre, poitrine, joues, pattes/queue annelées.
  assert.match(app, /for\(let i=0;i<2600;i\+\+\)/);
  assert.match(app, /const saddle=/); assert.match(app, /const belly=/);
  assert.match(app, /chestTuft/); assert.match(app, /const cheek=/);
  assert.match(app, /legBand/); assert.match(app, /i % 2 \? m\.stripe : m\.cat/);
  // Audio spatial pur : pan droite/gauche, atténuation et filtre selon distance.
  const mixSrc = app.match(/function spatialMix\(dx,dz,yaw\)\{[\s\S]*?\n\}/)[0];
  const spatialMix = eval(`(${mixSrc.replace(/THREE\.MathUtils\.clamp/g, '((v,a,b)=>Math.max(a,Math.min(b,v)))')})`);
  assert.ok(spatialMix(-10, 0, 0).pan > 0.8); // droite écran quand yaw=0
  assert.ok(spatialMix(10, 0, 0).pan < -0.8);
  assert.ok(spatialMix(0, 10, 0).gain > spatialMix(0, 80, 0).gain);
  assert.ok(spatialMix(0, 10, 0).cutoff > spatialMix(0, 80, 0).cutoff);
  assert.match(app, /createStereoPanner/);
  assert.match(app, /bang\(W2X\(state\.lastShot\.x\),W2Z\(state\.lastShot\.y\)\)/);
  assert.match(app, /c\.action==='miaou'.*meow\(\{x:rec\.tx,z:rec\.tz\}\)/);
  // Collision caméra douce : fonction pure segment/AABB.
  const colSrc = app.match(/function cameraCollisionT\(focus,target,colliders\)\{[\s\S]*?\n\}/)[0];
  const cameraCollisionT = eval(`(${colSrc})`);
  const boxCol = [{ minX: -2, maxX: 2, minY: 0, maxY: 8, minZ: 4, maxZ: 8 }];
  assert.ok(Math.abs(cameraCollisionT({x:0,y:2,z:0},{x:0,y:2,z:10},boxCol) - 0.4) < 1e-9);
  assert.equal(cameraCollisionT({x:10,y:2,z:0},{x:10,y:2,z:10},boxCol), 1);
  assert.match(app, /addCameraCollider\(-18,4\.5,-53/);
  assert.match(app, /const collisionT=cameraCollisionT\(focus,camTarget,cameraColliders\)/);
  // Aucun suspect réintroduit.
  assert.doesNotMatch(app, /ACESFilmicToneMapping|bumpMap|ShaderMaterial|SphereGeometry\(330\)/);
  assert.doesNotMatch(css, /backdrop-filter/);
});

test('qualité itération 6 : spawn réparti, caméra reculée, fondu props, poussière fine, néons, contact, tir sans cible', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'style.css'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'index.html'), 'utf8');
  assert.match(html, /qualite7/);
  // Spawn serveur réparti sur plusieurs graines : pas de chevauchement,
  // jamais sur un parasol ni dans une table.
  const { PARASOLS, TABLES } = require('../src/chats/engine');
  for (let seed0 = 1; seed0 <= 25; seed0++) {
    let seed = seed0 * 9973;
    const rng = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const svc = createChatsService({ rng });
    const { room, player } = svc.createRoom('Test', 's');
    svc.startGame(room.code, player.id);
    assert.equal(room.cats.length, 24);
    for (let i = 0; i < room.cats.length; i++) {
      for (let j = i + 1; j < room.cats.length; j++) {
        const d = Math.hypot(room.cats[i].x - room.cats[j].x, room.cats[i].y - room.cats[j].y);
        assert.ok(d >= 60, `graine ${seed0} chats trop proches: ${d}`);
      }
      for (const o of PARASOLS) assert.ok(Math.hypot(room.cats[i].x - o.x, room.cats[i].y - o.y) >= 92, 'spawn parasol');
      for (const t of TABLES) assert.ok(Math.hypot(room.cats[i].x - t.x, room.cats[i].y - t.y) > t.r + 45, 'spawn table');
    }
  }
  // Caméra reculée + champ élargi.
  assert.match(app, /PerspectiveCamera\(66/);
  assert.match(app, /const distCam = aiming \? 11\.8 : 21\.5/);
  assert.match(app, /const targetFov = aiming \? 46 : 66/);
  // Fondu props proches : fonction pure + registre + appel frame.
  const fadeSrc = app.match(/function nearFadeOpacity\(camDist, radius\) \{[\s\S]*?\n\}/)[0];
  const nearFadeOpacity = eval(`(${fadeSrc})`);
  assert.equal(nearFadeOpacity(100, 6), 1);
  assert.equal(nearFadeOpacity(2, 6), 0.14);
  assert.ok(nearFadeOpacity(14, 6) > 0.14 && nearFadeOpacity(14, 6) < 1);
  assert.match(app, /function registerNearFade\(group, center, radius\)/);
  assert.match(app, /registerNearFade\(grp,\{x,y:4\.4,z\},6\.2\)/); // parasols
  assert.match(app, /updateNearFade\(focus\);/);
  assert.match(app, /segmentPointDistance\(camera\.position,focus,item\.center\)/);
  // Poussière fine avec sprite doux, plus de gros carrés flous.
  assert.match(app, /function softDotTexture\(\)/);
  assert.match(app, /PointsMaterial\(\{size:\.11,map:softDotTexture\(\),vertexColors:true,transparent:true,opacity:\.42/);
  assert.doesNotMatch(app, /size:\.3,vertexColors/);
  // Halos néon additifs prudents + flicker synchronisé.
  assert.match(app, /function glowSprite\(color,scaleX,scaleY,opacity\)/);
  assert.match(app, /blending:THREE\.AdditiveBlending/);
  assert.match(app, /animated\.neonHalos\.push\(halo\)/);
  assert.match(app, /halo\.material\.opacity=\.34\*flicker\*duskGlow/);
  // Ombres de contact marquées (chat + props) et soleil resserré.
  assert.match(app, /opacity: 0\.82, depthWrite:false/);
  assert.match(app, /rec\.blobShadow\.material\.opacity=\.82\*/);
  assert.match(app, /function contactDisc\(x,z,rx,rz,opacity=\.36\)/);
  assert.match(app, /sun\.shadow\.normalBias = 0\.035/);
  // Tir sans cible : toast + vibration + secousse, jamais silencieux.
  assert.match(app, /function shootFeedback\(msg\)/);
  assert.match(app, /Aucun chat visé/);
  assert.match(app, /vibrate\(\[38, 28, 38\]\)/);
  assert.match(css, /#btn-shoot\.no-target\{animation:no-target-shake/);
  assert.match(css, /#crosshair\.no-target/);
  // Aucun suspect réintroduit.
  assert.doesNotMatch(app, /ACESFilmicToneMapping|bumpMap|ShaderMaterial|SphereGeometry\(330\)/);
  assert.doesNotMatch(css, /backdrop-filter/);
});


test('qualité itération 7 : crépuscule, vie sociale PNJ, tells ambigus, instancing, sons de ville', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'style.css'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'chats-du-cafe', 'index.html'), 'utf8');
  assert.match(html, /qualite7/);
  // Cycle lumière pur : doré -> crépuscule monotone borné.
  const duskSrc = app.match(/function duskMix\(progress\)\{[^}]+\}/)[0];
  const duskMix = eval(`(${duskSrc})`);
  assert.equal(duskMix(0), 0); assert.equal(duskMix(1), 1);
  assert.ok(duskMix(0.25) < duskMix(0.5) && duskMix(0.5) < duskMix(0.75));
  assert.equal(duskMix(-2), 0); assert.equal(duskMix(5), 1);
  assert.match(app, /function updateDusk\(\)/);
  assert.match(app, /sunLight\.position\.set\(-58-d\*18,36-d\*20,30\)/);
  assert.match(app, /animated\.bulbMats\.forEach/);
  assert.match(app, /animated\.lampGlowMat\.opacity=0\.04\+d\*0\.17/);
  assert.match(app, /updateDusk\(\);/);
  // Vie sociale serveur : rotation duo/sieste/pelote, pelote exposée.
  let seed = 1234567;
  const rng = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const svc = createChatsService({ rng });
  const { room, player } = svc.createRoom('Test', 's');
  svc.startGame(room.code, player.id);
  const seenTypes = new Set(); const seenActions = new Set();
  for (let i = 0; i < 900 && room.phase === 'playing'; i++) {
    svc.tickRoom(room, 0.1);
    if (room.social) seenTypes.add(room.social.type);
    for (const c of room.cats) if (c.action) seenActions.add(c.action);
    if (room.social?.type === 'pelote') assert.ok(room.yarn, 'pelote visible serveur');
  }
  assert.ok(seenTypes.has('duo'), `types vus: ${[...seenTypes]}`);
  assert.ok(seenTypes.has('sieste'), `types vus: ${[...seenTypes]}`);
  assert.ok(seenActions.has('duo-toilette') || seenActions.has('sieste'));
  const view = svc.viewFor(room, player.id);
  assert.ok('yarn' in view && 'elapsed' in view && 'durationSec' in view);
  assert.ok(view.cats.every((c) => 'lookT' in c && 'lookDir' in c));
  // Regard vers le bruit : un miaou fait tourner les têtes proches.
  const svc2 = createChatsService({ rng: () => 0.42 });
  const g2 = svc2.createRoom('A', 's1'); svc2.startGame(g2.room.code, g2.player.id);
  const myCat = g2.room.cats.find((c) => c.id === g2.player.catId);
  const near = g2.room.cats.find((c) => c.kind === 'npc');
  near.x = myCat.x + 60; near.y = myCat.y;
  svc2.doAction(g2.room.code, g2.player.id, 'miaou');
  assert.ok(near.lookT > 0, 'le PNJ proche regarde vers le miaou');
  assert.ok(Math.abs(Math.atan2(Math.sin(near.lookDir - Math.PI), Math.cos(near.lookDir - Math.PI))) < 0.01);
  // Tell ambigu : posture renifle du voleur en vol = même action que PNJ curieux.
  const thief = [...g2.room.players.values()].find((p) => p.role === 'thief');
  const tCat = g2.room.cats.find((c) => c.id === thief.catId);
  const fish = g2.room.fish[0];
  thief.bot = false; thief.input = { x: 0, y: 0 };
  tCat.x = fish.x + 50; tCat.y = fish.y; tCat.vx = 0; tCat.vy = 0;
  for (let i = 0; i < 6; i++) svc2.tickRoom(g2.room, 0.1);
  assert.equal(tCat.action, 'renifle');
  assert.match(app, /renifle' \? 0\.82/);
  // Instancing : familles ville/guillandes/empreintes, compteur draw debug.
  assert.match(app, /function makeInstanced\(geo,mat,matrices/);
  assert.match(app, /new THREE\.InstancedMesh\(geo,mat,matrices\.length\)/);
  assert.match(app, /fam\.body\.forEach\(\(list,i\)=>makeInstanced/);
  assert.match(app, /bulbFamilies\.forEach\(\(list,i\)=>makeInstanced/);
  assert.match(app, /renderer\.info\.render\.calls/);
  assert.match(app, /draw \$\{renderer\.info\.render\.calls\}/);
  // Sons couches : ville lointaine, cloches, roucoulements, ailes.
  assert.match(app, /function cityBell\(\)/);
  assert.match(app, /function pigeonCoo\(\)/);
  assert.match(app, /function wingFlutter\(x,z\)/);
  assert.match(app, /scheduleCitySounds\(\);/);
  assert.match(app, /cityFilter\.frequency\.value = 230/);
  // Pelote client + regard tête.
  assert.match(app, /yarnMesh\.visible = !!state\.yarn/);
  assert.match(app, /rec\.lookT>0&&!moving/);
  // Aucun suspect réintroduit.
  assert.doesNotMatch(app, /ACESFilmicToneMapping|bumpMap|ShaderMaterial|SphereGeometry\(330\)/);
  assert.doesNotMatch(css, /backdrop-filter/);
});
