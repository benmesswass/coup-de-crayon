import * as THREE from 'three';
/* Chats du café 3D — toit low-poly, caméra troisième personne, agents secrets.
   Serveur autoritaire inchangé (salons/bots/règles), client Three.js procédural. */
const $ = (s) => document.querySelector(s);
const socket = io('/chats-du-cafe', { transports: ['websocket', 'polling'] });
let state = null, myId = null, lastPhase = null, aiming = false, targetCatId = null;
const screens = { home: $('#screen-home'), lobby: $('#screen-lobby'), game: $('#screen-game'), end: $('#screen-end') };
function show(name) {
  for (const [k, el] of Object.entries(screens)) el.classList.toggle('hidden', k !== name);
  $('#topbar').classList.toggle('hidden', name === 'game');
  $('#hub-footer').classList.toggle('hidden', name === 'game');
  if (name === 'game') init3D();
}
let toastTimer = null;
function toast(msg) { const el = $('#toast'); el.textContent = msg; el.classList.remove('hidden'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add('hidden'), 3200); }
const emit = (event, payload) => new Promise((r) => socket.emit(event, payload || {}, r));
const inviteUrl = (code) => `${location.origin}/chats-du-cafe/?code=${code}`;
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- accueil / salon ----------
const savedName = localStorage.getItem('chats-name') || '';
$('#name').value = savedName;
const codeFromUrl = (new URLSearchParams(location.search).get('code') || '').toUpperCase();
if (codeFromUrl) $('#join-code').value = codeFromUrl;
function myName() { const n = $('#name').value.trim(); if (n) localStorage.setItem('chats-name', n); return n; }
function homeError(m) { $('#home-error').textContent = m; }
function enterRoom(res) {
  myId = res.playerId;
  localStorage.setItem(`chats-token-${res.code}`, res.token);
  history.replaceState(null, '', `/chats-du-cafe/?code=${res.code}`);
  homeError('');
  if (state && state.code === res.code) renderCurrent();
}
$('#btn-create').addEventListener('click', async () => { const r = await emit('room:create', { name: myName() }); if (!r.ok) return homeError(r.error.message); enterRoom(r); });
$('#btn-join').addEventListener('click', async () => {
  const code = $('#join-code').value.trim().toUpperCase();
  const r = await emit('room:join', { code, name: myName(), token: localStorage.getItem(`chats-token-${code}`) || undefined });
  if (!r.ok) return homeError(r.error.message); enterRoom(r);
});
$('#btn-leave').addEventListener('click', async () => { await emit('room:leave'); state = null; myId = null; show('home'); history.replaceState(null, '', '/chats-du-cafe/'); });
$('#btn-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(inviteUrl(state.code)); toast('Lien copié !'); } catch { toast(inviteUrl(state.code)); } });
$('#bots-toggle').addEventListener('change', (e) => emit('lobby:bots', { bots: e.target.checked }));
$('#btn-start').addEventListener('click', async () => { const r = await emit('game:start'); if (!r.ok) toast(r.error.message); });
$('#btn-again').addEventListener('click', async () => { const r = await emit('game:reset'); if (!r.ok) toast(r.error.message); });

function renderLobby() {
  $('#lobby-code').textContent = state.code;
  const url = inviteUrl(state.code);
  $('#share-whatsapp').href = `https://wa.me/?text=${encodeURIComponent(`Viens jouer à Chats du café 3D avec nous (code ${state.code}) : ${url}`)}`;
  const qrEl = $('#qr');
  if (qrEl.dataset.code !== state.code && window.qrcode) { qrEl.dataset.code = state.code; const qr = window.qrcode(0, 'M'); qr.addData(url); qr.make(); qrEl.innerHTML = qr.createImgTag(5, 8); }
  const isHost = state.hostId === myId;
  $('#player-list').innerHTML = state.players.map((p) => `<li><span>${p.id === myId ? '🐱 ' : ''}${escapeHtml(p.name)}${p.bot ? ' 🤖' : ''}</span><span class="tag">${p.id === state.hostId ? 'hôte' : (p.connected || p.bot ? 'prêt' : 'déconnecté')}</span></li>`).join('');
  $('#bots-toggle').checked = state.settings.bots; $('#bots-toggle').disabled = !isHost;
  $('#btn-start').disabled = !isHost;
  $('#btn-start').textContent = isHost ? 'Lancer la manche' : "En attente de l'hôte…";
  const humans = state.players.filter((p) => !p.bot).length;
  $('#lobby-hint').textContent = state.settings.bots ? `${humans} joueur(s) — les bots complètent jusqu'à 4. Tu peux lancer en solo !` : `${humans}/4 joueurs minimum sans bots.`;
}

// ---------- coordonnées serveur -> monde 3D ----------
const W2X = (x) => (x - 450) / 10, W2Z = (y) => (y - 600) / 10;

// ---------- scène Three.js ----------
let renderer, scene, camera, clock, glReady = false;
const catMeshes = new Map(); // id -> {group, legs, tail, head, gun, nameSprite, tx,tz,dir,action,ghost}
const fishMeshes = new Map();
let laserMesh, tracer, tracerT = 0, lastShotKey = '';
const bowlMeshes = [];
let camYaw = 0, camPitch = 0.42;
const MAT = {};
function mats() {
  if (MAT.cat) return MAT;
  const M = (c, r = 0.85) => new THREE.MeshStandardMaterial({ color: c, roughness: r, flatShading: true });
  Object.assign(MAT, {
    cat: M(0xf59e42), catLight: M(0xfff3e0), stripe: M(0xc96a1e), pink: M(0xffb3ba),
    dark: M(0x2b2b2b, 0.5), gun: M(0x3a3f4a, 0.35), gunWood: M(0x8a5a33, 0.6),
    gold: new THREE.MeshStandardMaterial({ color: 0xffc93d, roughness: 0.3, metalness: 0.55, flatShading: true }),
    concrete: M(0xb8b2a6), roof: M(0x9a958c), metal: M(0x8d99a6, 0.5), teal: M(0x0e7c7b),
    wood: M(0xa9743f), leaf: M(0x4e9b47), white: M(0xf5f1e8), red: M(0xe5484d),
  });
  return MAT;
}
function box(w, h, d, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; return m;
}
function buildingTexture(base) {
  const c = document.createElement('canvas'); c.width = 128; c.height = 256;
  const g = c.getContext('2d'); g.fillStyle = base; g.fillRect(0, 0, 128, 256);
  for (let y = 12; y < 240; y += 26) for (let x = 10; x < 115; x += 24) {
    g.fillStyle = Math.random() < 0.35 ? '#ffe9a8' : '#3d5a73'; g.fillRect(x, y, 14, 17);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function roofTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'); g.fillStyle = '#a49d90'; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(70,65,55,.45)'; g.lineWidth = 3;
  for (let i = 0; i <= 256; i += 64) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 256); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(256, i); g.stroke(); }
  for (let i = 0; i < 500; i++) { g.fillStyle = `rgba(60,55,45,${Math.random() * 0.16})`; g.fillRect(Math.random() * 256, Math.random() * 256, 3, 3); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(9, 12); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function buildEnvironment() {
  const m = mats();
  scene.background = new THREE.Color(0x8fc3e8);
  scene.fog = new THREE.Fog(0x8fc3e8, 90, 240);
  scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x8a7a5f, 1.05));
  const sun = new THREE.DirectionalLight(0xfff1d6, 2.1);
  sun.position.set(45, 70, 25); sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -70; sun.shadow.camera.right = 70; sun.shadow.camera.top = 80; sun.shadow.camera.bottom = -80;
  scene.add(sun);
  // toit
  const roof = new THREE.Mesh(new THREE.BoxGeometry(92, 2, 122), new THREE.MeshStandardMaterial({ map: roofTexture(), roughness: 0.95 }));
  roof.position.y = -1; roof.receiveShadow = true; scene.add(roof);
  // parapet
  const par = [[0, -61, 92, 1.2], [0, 61, 92, 1.2], [-46, 0, 1.2, 122], [46, 0, 1.2, 122]];
  for (const [x, z, w, d] of par) scene.add(box(w, 2.2, d, m.concrete, x, 1.1, z));
  // cabine d'escalier + château d'eau + antennes (fond de toit, zone comptoir serveur)
  const cabin = box(34, 9, 13, m.white, -18, 4.5, -53); scene.add(cabin);
  scene.add(box(35, 1, 14, m.red, -18, 9.4, -53));
  scene.add(box(5, 7, 0.4, m.teal, -18, 3.5, -46.3));
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(6, 6.6, 9, 10), m.wood);
  tank.position.set(30, 13, -52); tank.castShadow = true; scene.add(tank);
  const cone = new THREE.Mesh(new THREE.ConeGeometry(7.2, 4, 10), m.red); cone.position.set(30, 19.5, -52); scene.add(cone);
  for (const [x, z] of [[24, -52], [36, -52], [24, -58], [36, -58]]) scene.add(box(0.7, 9, 0.7, m.dark, x, 4.5, z));
  for (const [x, z, h] of [[-40, -55, 17], [42, 52, 14], [-42, 48, 12]]) {
    const a = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.2, h, 5), m.dark); a.position.set(x, h / 2, z); scene.add(a);
    scene.add(box(4.4, 0.18, 0.18, m.dark, x, h - 1.6, z)); scene.add(box(3.2, 0.18, 0.18, m.dark, x, h - 3.4, z));
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 8), new THREE.MeshBasicMaterial({ color: 0xff4444 }));
    bulb.position.set(x, h + 0.3, z); bulb.name = 'beacon'; scene.add(bulb);
  }
  // unités clim / caisses / jardinières aux positions des "tables" serveur
  const tables = state?.tables || [];
  tables.forEach((t, i) => {
    const x = W2X(t.x), z = W2Z(t.y), r = t.r / 10;
    if (i % 2 === 0) {
      scene.add(box(r * 1.5, 2.6, r * 1.5, m.metal, x, 1.3, z));
      const fan = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.52, r * 0.52, 0.35, 18), m.dark);
      fan.position.set(x, 2.8, z); fan.name = 'fan'; scene.add(fan);
      scene.add(box(r * 1.54, 0.5, 0.3, m.dark, x, 1.5, z + r * 0.76));
    } else {
      scene.add(box(r * 1.6, 1.5, r * 1.1, m.wood, x, 0.75, z));
      for (let j = 0; j < 7; j++) {
        const bush = new THREE.Mesh(new THREE.IcosahedronGeometry(1.15 + Math.random() * 0.6, 0), m.leaf);
        bush.position.set(x + (Math.random() - 0.5) * r * 1.3, 2, z + (Math.random() - 0.5) * r * 0.7);
        bush.castShadow = true; scene.add(bush);
      }
    }
  });
  // caisses, tuyaux, cheminées éparses
  const props = [[-34, -28], [36, -18], [-38, 18], [34, 30], [-20, 44], [18, -38], [40, 6], [-40, -6]];
  props.forEach(([x, z], i) => {
    if (i % 3 === 0) { scene.add(box(4.6, 3.4, 4.6, m.wood, x, 1.7, z)); scene.add(box(3.6, 2.6, 3.6, m.wood, x + 0.4, 4.6, z)); }
    else if (i % 3 === 1) { const ch = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.6, 5.5, 8), m.concrete); ch.position.set(x, 2.7, z); ch.castShadow = true; scene.add(ch); }
    else { scene.add(box(6, 1.1, 1.6, m.metal, x, 0.55, z)); }
  });
  // gamelles
  for (const b of (state?.bowls || [])) {
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 1.7, 1.1, 14), m.teal);
    bowl.position.set(W2X(b.x), 0.55, W2Z(b.y)); bowl.castShadow = true; scene.add(bowl); bowlMeshes.push(bowl);
    const milk = new THREE.Mesh(new THREE.CylinderGeometry(2.15, 2.15, 0.25, 14), m.white);
    milk.position.set(W2X(b.x), 1.12, W2Z(b.y)); scene.add(milk);
    // Zone de repas visible au sol, même centre et même rayon que le serveur (eatRadius).
    const zoneR = (state?.eatRadius || 190) / 10;
    const zone = new THREE.Mesh(new THREE.CircleGeometry(zoneR, 40),
      new THREE.MeshBasicMaterial({ color: 0x14b8a6, transparent: true, opacity: 0.16, depthWrite: false }));
    zone.rotation.x = -Math.PI / 2; zone.position.set(W2X(b.x), 0.06, W2Z(b.y)); scene.add(zone);
    const ring = new THREE.Mesh(new THREE.RingGeometry(zoneR - 0.35, zoneR, 40),
      new THREE.MeshBasicMaterial({ color: 0x0e7c7b, transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.set(W2X(b.x), 0.08, W2Z(b.y)); scene.add(ring);
  }
  // ville autour
  const bases = ['#c9b8a3', '#b3c2cc', '#d8c6ae', '#aebfd0', '#cbb59b'];
  for (let i = 0; i < 46; i++) {
    const ang = (i / 46) * Math.PI * 2 + Math.random() * 0.12;
    const distB = 95 + Math.random() * 75;
    const w = 16 + Math.random() * 20, h = 22 + Math.random() * 55, d = 16 + Math.random() * 18;
    const tex = buildingTexture(bases[i % bases.length]);
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }));
    b.position.set(Math.cos(ang) * distB, h / 2 - 14, Math.sin(ang) * distB);
    b.rotation.y = -ang; scene.add(b);
  }
  // nuages low-poly
  for (let i = 0; i < 9; i++) {
    const cloud = new THREE.Group();
    for (let j = 0; j < 4; j++) {
      const s = new THREE.Mesh(new THREE.IcosahedronGeometry(3.5 + Math.random() * 3, 0), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }));
      s.position.set(j * 4 - 6, Math.random() * 1.5, Math.random() * 3); s.scale.y = 0.55; cloud.add(s);
    }
    cloud.position.set((Math.random() - 0.5) * 260, 55 + Math.random() * 30, (Math.random() - 0.5) * 260);
    cloud.name = 'cloud'; scene.add(cloud);
  }
  // laser + traceur
  laserMesh = new THREE.Mesh(new THREE.SphereGeometry(0.55, 10, 10), new THREE.MeshBasicMaterial({ color: 0xff2222 }));
  laserMesh.visible = false; scene.add(laserMesh);
  const lg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
  tracer = new THREE.Line(lg, new THREE.LineBasicMaterial({ color: 0xffe27a, transparent: true, opacity: 0.95 }));
  tracer.visible = false; scene.add(tracer);
}

function makeGun() {
  const m = mats(); const g = new THREE.Group();
  const barrel = box(1.7, 0.34, 0.34, m.gun, 0.75, 0.18, 0);
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.4, 10), m.gun);
  drum.rotation.x = Math.PI / 2; drum.position.set(0, 0.05, 0); drum.castShadow = true;
  const grip = box(0.36, 0.95, 0.34, m.gunWood, -0.28, -0.5, 0); grip.rotation.z = 0.35;
  const sight = box(0.16, 0.34, 0.12, m.dark, 1.45, 0.5, 0);
  const flash = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.5, 6), new THREE.MeshBasicMaterial({ color: 0xffd34d }));
  flash.rotation.z = -Math.PI / 2; flash.position.set(2.3, 0.18, 0); flash.visible = false; flash.name = 'flash';
  g.add(barrel, drum, grip, sight, flash);
  g.visible = false;
  return g;
}
function makeCat() {
  const m = mats(); const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(1.15, 10, 8), m.cat);
  body.scale.set(1.35, 0.92, 0.95); body.position.y = 1.15; body.castShadow = true; g.add(body);
  for (let i = 0; i < 3; i++) { const st = box(0.28, 0.5, 1.7, m.stripe, -0.55 + i * 0.55, 1.95, 0); st.rotation.z = 0.25; g.add(st); }
  const head = new THREE.Group(); head.position.set(1.55, 1.75, 0);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.88, 10, 8), m.cat); skull.castShadow = true; head.add(skull);
  for (const s of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.85, 4), m.cat);
    ear.position.set(-0.18, 0.82, s * 0.48); ear.rotation.x = s * 0.25; head.add(ear);
    const inner = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.5, 4), m.pink);
    inner.position.set(-0.05, 0.78, s * 0.5); inner.rotation.x = s * 0.25; head.add(inner);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.13, 6, 6), m.dark);
    eye.position.set(0.76, 0.16, s * 0.34); head.add(eye);
  }
  const muzzle = new THREE.Mesh(new THREE.SphereGeometry(0.46, 8, 6), m.catLight);
  muzzle.scale.set(0.8, 0.7, 1.05); muzzle.position.set(0.68, -0.28, 0); head.add(muzzle);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.22, 4), m.pink);
  nose.rotation.z = -Math.PI / 2; nose.position.set(1.05, -0.12, 0); head.add(nose);
  g.add(head);
  const legs = [];
  for (const [x, z] of [[0.85, 0.58], [0.85, -0.58], [-0.9, 0.58], [-0.9, -0.58]]) {
    const leg = new THREE.Group(); leg.position.set(x, 0.95, z);
    const limb = box(0.42, 0.95, 0.42, m.cat, 0, -0.45, 0);
    const paw = box(0.62, 0.28, 0.46, m.catLight, 0.1, -0.92, 0);
    leg.add(limb, paw); g.add(leg); legs.push(leg);
  }
  const tail = new THREE.Group(); tail.position.set(-1.45, 1.45, 0);
  let parent = tail; const tailSegs = [];
  for (let i = 0; i < 3; i++) {
    const seg = new THREE.Group(); seg.position.set(i === 0 ? 0 : -0.62, i === 0 ? 0 : 0.34, 0);
    const mesh = box(0.78, 0.3, 0.3, i === 2 ? m.catLight : m.cat, -0.32, 0.16, 0); mesh.rotation.z = 0.5;
    seg.add(mesh); parent.add(seg); parent = seg; tailSegs.push(seg);
  }
  g.add(tail);
  const gun = makeGun(); gun.position.set(1.35, 1.15, -1.05); g.add(gun);
  const hit = new THREE.Mesh(new THREE.SphereGeometry(1.9, 6, 6), new THREE.MeshBasicMaterial({ visible: false }));
  hit.position.y = 1.3; hit.name = 'hit'; g.add(hit);
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(1.55, 18), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22 }));
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.04; g.add(shadow);
  return { group: g, head, legs, tailSegs, gun, hit, body };
}
function nameSprite(text) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(20,32,54,.88)'; g.beginPath(); g.roundRect(18, 8, 220, 48, 20); g.fill();
  g.fillStyle = '#fff'; g.font = 'bold 30px system-ui'; g.textAlign = 'center'; g.fillText(text.slice(0, 14), 128, 43);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthTest: false }));
  sp.scale.set(6.4, 1.6, 1); sp.position.y = 4.1; return sp;
}
function makeFish() {
  const m = mats(); const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.95, 10, 8), m.gold);
  body.scale.set(1.5, 0.75, 0.45); body.castShadow = true; g.add(body);
  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.75, 1.2, 4), m.gold);
  tail.rotation.z = Math.PI / 2; tail.scale.z = 0.35; tail.position.x = -1.75; g.add(tail);
  const eye = new THREE.Mesh(new THREE.SphereGeometry(0.14, 6, 6), m.dark); eye.position.set(0.95, 0.25, 0.4); g.add(eye);
  const glow = new THREE.PointLight(0xffc93d, 6, 9); glow.position.y = 1; g.add(glow);
  return g;
}

function init3D() {
  if (glReady) { resize(); return; }
  glReady = true;
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  $('#gl').appendChild(renderer.domElement);
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(62, 1, 0.1, 400);
  clock = new THREE.Clock();
  buildEnvironment();
  resize(); addEventListener('resize', resize);
  bindCameraDrag(renderer.domElement);
  renderer.setAnimationLoop(frame);
}
function resize() {
  if (!renderer) return;
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}

// ---------- contrôles ----------
const keys = {}; let joy = { x: 0, y: 0 }, lastSent = { x: 0, y: 0 };
function sendInput() {
  if (!state || state.phase !== 'playing') return;
  let ix = joy.x, iy = joy.y;
  if (keys.ArrowLeft || keys.q || keys.a) ix -= 1;
  if (keys.ArrowRight || keys.d) ix += 1;
  if (keys.ArrowUp || keys.z || keys.w) iy -= 1;
  if (keys.ArrowDown || keys.s) iy += 1;
  // relatif caméra : haut du joystick = direction regardée
  const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
  const rx = fz, rz = -fx;
  let x = fx * -iy + rx * ix, y = fz * -iy + rz * ix;
  const len = Math.hypot(x, y); if (len > 1) { x /= len; y /= len; }
  if (Math.abs(x - lastSent.x) > 0.05 || Math.abs(y - lastSent.y) > 0.05) { lastSent = { x, y }; socket.emit('input', { x, y }); }
}
setInterval(sendInput, 80);
addEventListener('keydown', (e) => {
  keys[e.key.length === 1 ? e.key.toLowerCase() : e.key] = true;
  if (e.key === ' ') { e.preventDefault(); doClientAction('sauter'); }
  if (e.key.toLowerCase() === 'e') doClientAction('manger');
  if (e.key.toLowerCase() === 'f') shoot();
});
addEventListener('keyup', (e) => { keys[e.key.length === 1 ? e.key.toLowerCase() : e.key] = false; });

const joyEl = $('#joystick'), stickEl = $('#stick'); let joyPointer = null;
function joyMove(e) {
  const r = joyEl.getBoundingClientRect();
  let dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
  let dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
  const len = Math.hypot(dx, dy); if (len > 1) { dx /= len; dy /= len; }
  joy = { x: dx, y: dy };
  stickEl.style.transform = `translate(calc(-50% + ${dx * 34}px), calc(-50% + ${dy * 34}px))`;
}
joyEl.addEventListener('pointerdown', (e) => { e.stopPropagation(); joyPointer = e.pointerId; joyEl.setPointerCapture(e.pointerId); joyMove(e); });
joyEl.addEventListener('pointermove', (e) => { if (e.pointerId === joyPointer) joyMove(e); });
const joyEnd = () => { joyPointer = null; joy = { x: 0, y: 0 }; stickEl.style.transform = 'translate(-50%,-50%)'; };
joyEl.addEventListener('pointerup', joyEnd); joyEl.addEventListener('pointercancel', joyEnd);

function bindCameraDrag(el) {
  let drag = null;
  el.addEventListener('pointerdown', (e) => { drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0, btn: e.button }; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.moved += Math.abs(dx) + Math.abs(dy); drag.x = e.clientX; drag.y = e.clientY;
    camYaw -= dx * 0.0052; camPitch = Math.max(0.08, Math.min(1.15, camPitch + dy * 0.004));
  });
  el.addEventListener('pointerup', (e) => {
    if (drag && e.pointerId === drag.id && drag.moved < 6 && e.pointerType === 'mouse' && drag.btn === 0 && aiming) shoot();
    drag = null;
  });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('pointerdown', (e) => { if (e.button === 2) setAim(true); });
  addEventListener('pointerup', (e) => { if (e.button === 2 && !aimToggle) setAim(false); });
}
let aimToggle = false;
function setAim(on) {
  aiming = on;
  $('#scope').classList.toggle('hidden', !on);
  $('#btn-aim').classList.toggle('on', on);
}
$('#btn-aim').addEventListener('click', () => { aimToggle = !aimToggle; setAim(aimToggle); });
async function doClientAction(action) {
  if (action === 'sauter') { const mine = [...catMeshes.values()].find((c) => c.mine); if (mine) mine.jumpAnim = 0.8; }
  const res = await emit('action', { action });
  if (res?.feedback) toast(res.feedback);
}
document.querySelectorAll('[data-action]').forEach((b) => b.addEventListener('click', () => doClientAction(b.dataset.action)));
$('#btn-shoot').addEventListener('click', shoot);

let audioCtx = null;
function bang() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime, buf = audioCtx.createBuffer(1, 5000, 44100), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 2.4);
    const src = audioCtx.createBufferSource(); src.buffer = buf;
    const f = audioCtx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1600;
    const g = audioCtx.createGain(); g.gain.value = 0.5;
    src.connect(f).connect(g).connect(audioCtx.destination); src.start(t);
  } catch { /* audio optionnel */ }
}
async function shoot() {
  if (!state || state.phase !== 'playing') return;
  if (!targetCatId) { toast('🎯 Vise un chat au centre de l’écran, puis Tire !'); setAim(true); aimToggle = true; return; }
  bang();
  const mine = [...catMeshes.values()].find((c) => c.mine);
  if (mine) { mine.gun.visible = true; mine.gunFlashT = 0.12; const fl = mine.gun.getObjectByName('flash'); if (fl) fl.visible = true; }
  const res = await emit('shoot', { catId: targetCatId });
  if (!res.ok) toast(res.error.message);
}

// ---------- synchro état -> meshes ----------
function syncMeshes() {
  if (!glReady || !state) return;
  const seen = new Set();
  for (const c of state.cats) {
    seen.add(c.id);
    let rec = catMeshes.get(c.id);
    if (!rec) {
      const made = makeCat();
      rec = { ...made, tx: W2X(c.x), tz: W2Z(c.y), dir: c.dir, action: null, ghost: false, mine: c.mine, phase: Math.random() * 9, speed: 0, gunFlashT: 0, jumpAnim: 0 };
      rec.group.position.set(rec.tx, 0, rec.tz);
      rec.hit.userData.catId = c.id;
      scene.add(rec.group); catMeshes.set(c.id, rec);
    }
    rec.tx = W2X(c.x); rec.tz = W2Z(c.y); rec.dir = c.dir; rec.action = c.action;
    rec.ghost = c.ghost; rec.mine = c.mine; rec.jumpT = c.jumpT; rec.fleeing = c.fleeing;
    if ((c.jumpT || 0) > (rec.jumpAnim || 0) + 0.05) rec.jumpAnim = c.jumpT;
    rec.group.traverse((o) => { if (o.isMesh && o.material && o.name !== 'hit') { o.material = o.material; } });
    rec.body.material = c.ghost ? ghostMat() : mats().cat;
    if (c.revealed && !rec.nameSprite) { rec.nameSprite = nameSprite(c.revealed); rec.group.add(rec.nameSprite); }
    if (!c.revealed && rec.nameSprite) { rec.group.remove(rec.nameSprite); rec.nameSprite = null; }
  }
  for (const [id, rec] of catMeshes) if (!seen.has(id)) { scene.remove(rec.group); catMeshes.delete(id); }
  const seenFish = new Set();
  for (const f of state.fish) {
    if (!f.available) continue;
    seenFish.add(f.id);
    if (!fishMeshes.has(f.id)) { const g = makeFish(); scene.add(g); fishMeshes.set(f.id, g); }
    const g = fishMeshes.get(f.id);
    g.position.set(W2X(f.x), 3.4, W2Z(f.y));
  }
  for (const [id, g] of fishMeshes) if (!seenFish.has(id)) { scene.remove(g); fishMeshes.delete(id); }
  if (laserMesh) {
    laserMesh.visible = !!state.laser;
    if (state.laser) laserMesh.position.set(W2X(state.laser.x), 0.5, W2Z(state.laser.y));
  }
  // coup de feu distant : traceur + son
  if (state.lastShot) {
    const key = `${state.lastShot.t}-${state.lastShot.shooter}-${state.lastShot.tx}`;
    if (key !== lastShotKey) {
      lastShotKey = key; bang(); tracerT = 0.14;
      const a = new THREE.Vector3(W2X(state.lastShot.x), 1.6, W2Z(state.lastShot.y));
      const b = new THREE.Vector3(W2X(state.lastShot.tx), 1.4, W2Z(state.lastShot.ty));
      tracer.geometry.setFromPoints([a, b]); tracer.visible = true;
    }
  }
}
let _ghostMat = null;
function ghostMat() {
  if (!_ghostMat) _ghostMat = new THREE.MeshStandardMaterial({ color: 0xbfe3ff, transparent: true, opacity: 0.45, roughness: 0.4, flatShading: true });
  return _ghostMat;
}

const raycaster = new THREE.Raycaster();
function updateTarget() {
  targetCatId = null;
  if (!state || state.phase !== 'playing') return;
  raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
  const hits = [];
  for (const [id, rec] of catMeshes) if (!rec.mine && !rec.ghost) { rec.hit.userData.catId = id; hits.push(rec.hit); }
  const found = raycaster.intersectObjects(hits, false)[0];
  if (found && found.distance < 58) targetCatId = found.object.userData.catId;
  $('#crosshair').classList.toggle('locked', !!targetCatId);
  $('#target-label').classList.toggle('hidden', !targetCatId);
}

function frame() {
  const dt = Math.min(clock.getDelta(), 0.05), t = clock.elapsedTime;
  // chats : interpolation + animation
  for (const rec of catMeshes.values()) {
    const p = rec.group.position;
    const dx = rec.tx - p.x, dz = rec.tz - p.z;
    const distLeft = Math.hypot(dx, dz);
    const k = 1 - Math.pow(0.0015, dt);
    p.x += dx * k; p.z += dz * k;
    rec.speed = THREE.MathUtils.lerp(rec.speed, distLeft * 8, 0.18);
    const targetRot = -rec.dir;
    let dr = targetRot - rec.group.rotation.y;
    while (dr > Math.PI) dr -= Math.PI * 2; while (dr < -Math.PI) dr += Math.PI * 2;
    rec.group.rotation.y += dr * Math.min(1, dt * 10);
    const run = Math.min(1, rec.speed / 9), freq = rec.fleeing ? 17 : 11;
    const swing = Math.sin(t * freq + rec.phase) * 0.75 * run;
    rec.legs[0].rotation.z = swing; rec.legs[3].rotation.z = swing;
    rec.legs[1].rotation.z = -swing; rec.legs[2].rotation.z = -swing;
    let bob = Math.abs(Math.sin(t * freq + rec.phase)) * 0.22 * run;
    if (rec.jumpAnim > 0) {
      rec.jumpAnim = Math.max(0, rec.jumpAnim - dt);
      const jp = 1 - rec.jumpAnim / 0.8;
      bob += Math.sin(jp * Math.PI) * 3.4;
      rec.group.rotation.x = Math.sin(jp * Math.PI) * -0.28;
      rec.legs.forEach((l) => { l.rotation.z = 0.55; });
    } else rec.group.rotation.x = 0;
    if (rec.action === 'dormir') { rec.group.scale.y = 0.72; rec.head.rotation.z = -0.35; }
    else {
      rec.group.scale.y = 1;
      rec.head.rotation.z = (rec.action === 'manger' || rec.action === 'toilette')
        ? -0.55 + Math.sin(t * 7 + rec.phase) * 0.18
        : Math.sin(t * 2.2 + rec.phase) * 0.07;
    }
    p.y = bob;
    rec.tailSegs.forEach((s, i) => { s.rotation.y = Math.sin(t * (rec.fleeing ? 9 : 3.4) + rec.phase + i * 0.7) * 0.38; });
    // revolver : visible en visée (moi) ou juste après un tir
    if (rec.gunFlashT > 0) { rec.gunFlashT -= dt; if (rec.gunFlashT <= 0) { const fl = rec.gun.getObjectByName('flash'); if (fl) fl.visible = false; } }
    rec.gun.visible = (rec.mine && (aiming || rec.gunFlashT > 0)) || rec.gunFlashT > 0;
    if (rec.mine && aiming) rec.gun.rotation.z = -camPitch + 0.35;
  }
  bowlMeshes.forEach((b, i) => { const s2 = 1 + Math.sin(t * 3.2 + i) * 0.07; b.scale.set(s2, 1, s2); });
  for (const g of fishMeshes.values()) { g.rotation.y = t * 1.6; g.position.y = 3.4 + Math.sin(t * 2.6) * 0.35; }
  if (laserMesh?.visible) { const s = 1 + Math.sin(t * 18) * 0.35; laserMesh.scale.setScalar(s); }
  if (tracerT > 0) { tracerT -= dt; if (tracerT <= 0) tracer.visible = false; }
  scene.traverse((o) => {
    if (o.name === 'fan') o.rotation.y += dt * 7;
    if (o.name === 'cloud') { o.position.x += dt * 0.7; if (o.position.x > 150) o.position.x = -150; }
    if (o.name === 'beacon') o.visible = Math.sin(t * 2.4) > 0;
  });
  // caméra troisième personne derrière mon chat
  const mine = [...catMeshes.values()].find((c) => c.mine);
  const focus = mine ? mine.group.position : new THREE.Vector3(0, 1.5, 0);
  const distCam = aiming ? 11 : 15.5;
  const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
  const shoulder = aiming ? 2.4 : 0;
  const camTarget = new THREE.Vector3(
    focus.x - fx * Math.cos(camPitch) * distCam + fz * shoulder,
    Math.max(3, focus.y + 2.2 + Math.sin(camPitch) * distCam),
    focus.z - fz * Math.cos(camPitch) * distCam - fx * shoulder,
  );
  camTarget.x = THREE.MathUtils.clamp(camTarget.x, -58, 58);
  camTarget.z = THREE.MathUtils.clamp(camTarget.z, -73, 73);
  camera.position.lerp(camTarget, 1 - Math.pow(0.0001, dt));
  camera.position.y = Math.max(2.6, camera.position.y);
  camera.lookAt(focus.x + fx * 9, focus.y + 1.7 - camPitch * 3.2, focus.z + fz * 9);
  const targetFov = aiming ? 42 : 62;
  if (Math.abs(camera.fov - targetFov) > 0.2) { camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, dt * 9); camera.updateProjectionMatrix(); }
  updateTarget();
  renderer.render(scene, camera);
}

// ---------- HUD / écrans ----------
function renderGame() {
  const me = state.me;
  $('#hud-role').textContent = !me ? '' : me.ghost ? '👻 Chat fantôme' : me.role === 'thief' ? '🕶️ Agent secret' : '🔫 Chasseur d’agents';
  const t = state.timeLeft;
  $('#hud-timer').textContent = `⏱ ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  $('#hud-fish').textContent = `🐟 ${state.stolen}/${state.fishGoal}`;
  if (me) {
    $('#inv-ammo').textContent = `${me.ammo ?? 3} balles`;
    $('#inv-fish').textContent = `${state.stolen}/${state.fishGoal}`;
    $('#inv-hunger').textContent = `${me.hunger}%`;
    $('#inv-role').textContent = me.ghost ? 'Fantôme' : me.role === 'thief' ? 'Agent' : 'Chasseur';
    $('#btn-shoot').disabled = me.ghost || (me.ammo ?? 0) < 1 || (me.shootCd ?? 0) > 0;
    const nearBowl = !!me.nearBowl && !me.ghost;
    $('#btn-eat').classList.toggle('near', nearBowl);
    $('#btn-eat-label').textContent = nearBowl ? 'Manger ✓' : 'Manger';
    const steal = $('#steal-bar');
    if (me.role === 'thief' && me.stealT > 0) { steal.classList.remove('hidden'); $('#steal-fill').style.width = `${Math.min(100, (me.stealT / me.stealNeed) * 100)}%`; }
    else steal.classList.add('hidden');
  }
  const banner = $('#banner');
  if (state.banner) { banner.textContent = state.banner; banner.classList.remove('hidden'); } else banner.classList.add('hidden');
  syncMeshes();
}
function renderEnd() {
  const thievesWin = state.winner === 'thieves';
  $('#end-title').textContent = thievesWin ? '🕶️ Les agents secrets gagnent !' : '🔫 Les chasseurs gagnent !';
  $('#end-subtitle').textContent = state.banner || '';
  $('#reveal-list').innerHTML = state.players.map((p) => `<li><span>${p.role === 'thief' ? '🕶️' : '🔫'} ${escapeHtml(p.name)}${p.bot ? ' 🤖' : ''}</span><span class="tag">${p.role === 'thief' ? (p.caught ? 'agent éliminé' : 'agent secret') : (p.ghost ? 'chasseur éliminé' : 'chasseur')}</span></li>`).join('');
  $('#moments-list').innerHTML = state.moments.length ? state.moments.map((m) => `<li><strong>${m.t}s</strong> — ${escapeHtml(m.text)}</li>`).join('') : '<li>Aucun moment suspect… manche trop sage !</li>';
  const rc = $('#replay'), g = rc.getContext('2d');
  g.fillStyle = '#a49d90'; g.fillRect(0, 0, 450, 600);
  g.fillStyle = '#8d99a6';
  for (const tb of state.tables) { g.beginPath(); g.arc(tb.x / 2, tb.y / 2, tb.r / 2, 0, Math.PI * 2); g.fill(); }
  state.moments.forEach((m, i) => {
    g.fillStyle = m.type.includes('ok') ? '#0e7c7b' : m.type.includes('ko') ? '#e5484d' : '#f59e42';
    g.beginPath(); g.arc(m.x / 2, m.y / 2, 15, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff'; g.font = 'bold 17px sans-serif'; g.textAlign = 'center'; g.fillText(String(i + 1), m.x / 2, m.y / 2 + 6);
  });
  const isHost = state.hostId === myId;
  $('#btn-again').disabled = !isHost;
  $('#btn-again').textContent = isHost ? 'Rejouer une manche' : "En attente de l'hôte…";
  $('#share-result').href = `https://wa.me/?text=${encodeURIComponent(`Chats du café 3D : ${thievesWin ? 'les agents secrets ont gagné 🕶️' : 'les chasseurs ont gagné 🔫'} Trouve le chat suspect : ${location.origin}/chats-du-cafe/`)}`;
}
function renderCurrent() {
  if (!state) return;
  if (state.phase === 'lobby') { show('lobby'); renderLobby(); }
  else if (state.phase === 'playing') { show('game'); renderGame(); }
  else if (state.phase === 'ended') { show('end'); renderEnd(); }
}
socket.on('state', (s) => {
  state = s;
  if (s.phase !== lastPhase) {
    lastPhase = s.phase;
    if (s.phase === 'playing' && s.me) {
      const mine = s.cats.find((c) => c.mine);
      if (mine) camYaw = Math.atan2(Math.cos(mine.dir), Math.sin(mine.dir));
      toast(s.me.role === 'thief' ? '🕶️ Agent secret : vole 5 poissons, fonds-toi dans la foule !' : '🔫 Chasseur : vise le chat suspect, fausse cible = éliminé !');
    }
  }
  renderCurrent();
});
socket.on('connect', () => {
  if (codeFromUrl && !state) {
    const token = localStorage.getItem(`chats-token-${codeFromUrl}`);
    if (token) emit('room:join', { code: codeFromUrl, name: savedName || 'Chat', token }).then((r) => { if (r.ok) enterRoom(r); });
  }
});
show('home');
