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
// Overlay debug discret : ?debug=1 (objets, caméra, erreurs JS/WebGL)
const DEBUG = new URLSearchParams(location.search).get('debug') === '1';
let lastError = '';
function reportError(where, e) {
  lastError = `${where}: ${e?.message || e}`;
  if (DEBUG) { const d = $('#debug'); if (d) { d.classList.remove('hidden'); d.textContent = '⚠️ ' + lastError; } }
  console.error(where, e);
}
addEventListener('error', (e) => reportError('window', e.message || e.error));
addEventListener('unhandledrejection', (e) => reportError('promise', e.reason));
const inviteUrl = (code) => `${location.origin}/chats-du-cafe/?code=${code}`;
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- accueil / salon ----------
const savedName = localStorage.getItem('chats-name') || '';
$('#name').value = savedName;
const codeFromUrl = (new URLSearchParams(location.search).get('code') || '').toUpperCase();
if (codeFromUrl) $('#join-code').value = codeFromUrl;
function myName() { const n = $('#name').value.trim(); if (n) localStorage.setItem('chats-name', n); return n; }
function homeError(m) { $('#home-error').textContent = m; }
let currentRoom = null; // { code, token } pour la reconnexion automatique
function enterRoom(res) {
  myId = res.playerId;
  currentRoom = { code: res.code, token: res.token };
  localStorage.setItem(`chats-token-${res.code}`, res.token);
  history.replaceState(null, '', `/chats-du-cafe/?code=${res.code}`);
  homeError('');
  if (state && state.code === res.code) renderCurrent();
}
// ---------- partie publique : présence + salons ouverts ----------
let publicStatus = null;
function renderPublicStatus() {
  const box = $('#public-box');
  if (!box) return;
  if (!publicStatus) { box.innerHTML = '<p class="hint">Recherche de joueurs en ligne…</p>'; return; }
  const { online, waiting, publicRooms } = publicStatus;
  const rooms = publicRooms.length
    ? `<div class="public-rooms"><p class="hint">Parties publiques ouvertes :</p>${publicRooms.map((r) => `<button class="public-room" data-public-code="${escapeHtml(r.code)}"><b>${escapeHtml(r.code)}</b><span>${r.players} joueur${r.players > 1 ? 's' : ''} · min ${r.min} · max ${r.max}</span><span class="tag">Rejoindre</span></button>`).join('')}</div>`
    : '<p class="hint">Aucune partie publique en attente : lance-la, les prochains joueurs te rejoindront (bots en attendant).</p>';
  box.innerHTML = `<p class="public-presence"><span class="dot"></span>${online} en ligne${waiting ? ` · ${waiting} en attente d'une partie publique` : ''}</p>${rooms}`;
  box.querySelectorAll('[data-public-code]').forEach((b) => b.addEventListener('click', () => joinPublic(b.dataset.publicCode)));
}
async function refreshPublicStatus() {
  if (state) return;
  try {
    const r = await fetch('/api/chats/public-status', { cache: 'no-store' });
    if (!r.ok) return;
    publicStatus = await r.json();
    if (!state) renderPublicStatus();
  } catch { /* présence optionnelle */ }
}
setInterval(refreshPublicStatus, 5000);
async function joinPublic(code) {
  const r = await emit('room:join-public', code ? { name: myName(), code } : { name: myName() });
  if (!r.ok) { homeError(r.error.message); refreshPublicStatus(); return; }
  enterRoom(r);
}
$('#btn-public').addEventListener('click', () => joinPublic());
$('#btn-create').addEventListener('click', async () => { const r = await emit('room:create', { name: myName() }); if (!r.ok) return homeError(r.error.message); enterRoom(r); });
$('#btn-join').addEventListener('click', async () => {
  const code = $('#join-code').value.trim().toUpperCase();
  const r = await emit('room:join', { code, name: myName(), token: localStorage.getItem(`chats-token-${code}`) || undefined });
  if (!r.ok) return homeError(r.error.message); enterRoom(r);
});
$('#btn-leave').addEventListener('click', async () => { await emit('room:leave'); state = null; myId = null; currentRoom = null; show('home'); history.replaceState(null, '', '/chats-du-cafe/'); refreshPublicStatus(); });
$('#btn-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(inviteUrl(state.code)); toast('Lien copié !'); } catch { toast(inviteUrl(state.code)); } });
$('#bots-toggle').addEventListener('change', (e) => emit('lobby:bots', { bots: e.target.checked }));
$('#btn-start').addEventListener('click', async () => { ensureAudio(true); const r = await emit('game:start'); if (!r.ok) toast(r.error.message); });
$('#btn-again').addEventListener('click', async () => { const r = await emit('game:reset'); if (!r.ok) toast(r.error.message); });

let publicDeadlineLocal = null;
function publicCountdownText() {
  const humans = state.players.filter((p) => !p.bot && p.connected).length;
  if (publicDeadlineLocal) {
    const sec = Math.max(0, Math.ceil((publicDeadlineLocal - Date.now()) / 1000));
    return sec > 0
      ? `▶ Partie publique : démarrage automatique dans ${sec} s (${humans} joueur${humans > 1 ? 's' : ''}, les bots complètent jusqu'à ${state.limits?.min || 4}).`
      : '▶ Démarrage…';
  }
  return '▶ Partie publique : en attente de joueurs…';
}
setInterval(() => {
  if (state?.public && state.phase === 'lobby') $('#lobby-hint').textContent = publicCountdownText();
}, 250);
function renderLobby() {
  $('#lobby-code').textContent = state.code;
  $('#lobby-title').textContent = state.public ? '▶ Partie publique' : 'Salon';
  $('#lobby-invite-hint').classList.toggle('hidden', !!state.public);
  $('#qr').classList.toggle('hidden', !!state.public);
  $('#lobby-share').classList.toggle('hidden', !!state.public);
  const url = inviteUrl(state.code);
  $('#share-whatsapp').href = `https://wa.me/?text=${encodeURIComponent(`Viens jouer à Chats du café 3D avec nous (code ${state.code}) : ${url}`)}`;
  const qrEl = $('#qr');
  if (qrEl.dataset.code !== state.code && window.qrcode) { qrEl.dataset.code = state.code; const qr = window.qrcode(0, 'M'); qr.addData(url); qr.make(); qrEl.innerHTML = qr.createImgTag(5, 8); }
  const isHost = state.hostId === myId;
  $('#player-list').innerHTML = state.players.map((p) => `<li><span>${p.id === myId ? '🐱 ' : ''}${escapeHtml(p.name)}${p.bot ? ' 🤖' : ''}</span><span class="tag">${p.id === state.hostId ? 'hôte' : (p.connected || p.bot ? 'prêt' : 'déconnecté')}</span></li>`).join('');
  $('#bots-toggle').checked = state.settings.bots; $('#bots-toggle').disabled = !isHost || !!state.public;
  document.querySelector('.toggle')?.classList.toggle('hidden', !!state.public);
  $('#btn-start').classList.toggle('hidden', !!state.public);
  $('#btn-start').disabled = !isHost;
  $('#btn-start').textContent = isHost ? 'Lancer la manche' : "En attente de l'hôte…";
  const humans = state.players.filter((p) => !p.bot).length;
  $('#lobby-hint').textContent = state.public ? publicCountdownText()
    : state.settings.bots ? `${humans} joueur(s) — les bots complètent jusqu'à 4. Tu peux lancer en solo !` : `${humans}/4 joueurs minimum sans bots.`;
}

// ---------- coordonnées serveur -> monde 3D ----------
const W2X = (x) => (x - 450) / 10, W2Z = (y) => (y - 600) / 10;

// ---------- scène Three.js ----------
let renderer, scene, camera, clock, glReady = false;
const catMeshes = new Map(); // id -> {group, legs, tail, head, gun, nameSprite, tx,tz,dir,action,ghost}
const fishMeshes = new Map();
let laserMesh, tracer, tracerT = 0, lastShotKey = '', targetRing = null, sunLight = null;
let qualityLevel = 0, fpsEma = 60, qualityTimer = 0, qualityCooldown = 0, goodFpsWindows = 0, lastFrameMs = 0;
let prevGhost = null;
const animated={fans:[],clouds:[],beacons:[],stringLights:[],cars:[],neonSigns:[],neonHalos:[],streetLights:[],instanced:[],bulbMats:null,lampMat:null,lampGlowMat:null,beaconMat:null,headMat:null,hemiLight:null,cafeSignMat:null,cafeHalo:null};
let duskGlow=0.35, yarnMesh=null;
const nearFadeItems=[]; // props qui fondent quand ils occultent la caméra
let windDust=null, windDustData=[];
const cameraColliders=[]; // AABB {minX,maxX,minY,maxY,minZ,maxZ} pour collision caméra douce
let camShake=0, camVel=new THREE.Vector3(), particles=null, particleData=[];
const bowlMeshes = [];
let camYaw = 0, camPitch = 0.42, camSnap = true;
const lodItems=[]; let lodTimer=0;
function registerLOD(obj,maxDist){obj.userData.lodMaxDist=maxDist;lodItems.push(obj);return obj;}
let slowmoUntil=0, animTime=0, lastMomentKey='';
function timeScaleForSlowmo(remainingMs){if(remainingMs<=0)return 1;const u=Math.min(1,remainingMs/900);return 0.32+0.68*(1-u)*(1-u);}
// Cycle de lumière de la manche : doré -> crépuscule (0 -> 1), néons et
// guirlandes montent pendant que le soleil descend. Fonction pure testée.
function duskMix(progress){const u=Math.max(0,Math.min(1,progress));const e=u*u*(3-2*u);return e;}
const DUSK={skyDay:new THREE.Color(0xf3bd8f),skyNight:new THREE.Color(0x2e3a5c),sunDay:new THREE.Color(0xffb36b),sunNight:new THREE.Color(0xff7a4d),hemiDay:new THREE.Color(0xffd9b0),hemiNight:new THREE.Color(0x8fa3cc)};
function updateDusk(){
  if(!scene||!state)return;
  const progress=state.durationSec?1-(state.timeLeft/state.durationSec):0;
  const d=duskMix(progress);duskGlow=0.3+d*0.95;
  scene.background.copy(DUSK.skyDay).lerp(DUSK.skyNight,d);
  if(scene.fog)scene.fog.color.copy(scene.background);
  if(sunLight){sunLight.intensity=2.05-d*1.35;sunLight.color.copy(DUSK.sunDay).lerp(DUSK.sunNight,d);
    sunLight.position.set(-58-d*18,36-d*20,30);}
  if(animated.hemiLight){animated.hemiLight.intensity=0.98-d*0.34;animated.hemiLight.color.copy(DUSK.hemiDay).lerp(DUSK.hemiNight,d);}
  if(animated.bulbMats)animated.bulbMats.forEach((bm,i)=>{bm.color.setHex(i?0xff9d7a:0xffd98a).multiplyScalar(0.55+d*0.85);});
  if(animated.lampMat)animated.lampMat.opacity=0.45+d*0.55;
  if(animated.lampGlowMat)animated.lampGlowMat.opacity=0.04+d*0.17;
  if(animated.cafeSignMat)animated.cafeSignMat.emissiveIntensity=0.25+d*0.85;
  if(animated.cafeHalo)animated.cafeHalo.material.opacity=0.14+d*0.34;
  if(animated.headMat)animated.headMat.color.setHex(0xfff2b8).multiplyScalar(0.7+d*0.7);
}
function triggerSlowmo(label){slowmoUntil=performance.now()+900;const el=$('#slowmo');if(el){el.textContent=label;el.classList.remove('hidden');setTimeout(()=>el.classList.add('hidden'),950);}vibrate(25);}
const MAT = {};
function canvasTex(w,h,draw,rx=1,ry=1){const c=document.createElement('canvas');c.width=w;c.height=h;draw(c.getContext('2d'),w,h);const t=new THREE.CanvasTexture(c);t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(rx,ry);t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=4;return t;}
const rnd=(a,b)=>a+Math.random()*(b-a);
function grain(g,w,h,n,cols,a=.18){for(let i=0;i<n;i++){g.fillStyle=cols[i%cols.length];g.globalAlpha=Math.random()*a;g.fillRect(Math.random()*w,Math.random()*h,rnd(1,4),rnd(1,4));}g.globalAlpha=1;}
function proceduralTextures(){
 const fur=canvasTex(256,256,(g,w,h)=>{g.fillStyle='#f59e42';g.fillRect(0,0,w,h);for(let x=4;x<w;x+=22){g.strokeStyle='rgba(150,66,14,.62)';g.lineWidth=x%44?5:9;g.beginPath();g.moveTo(x,0);g.bezierCurveTo(x+16,70,x-14,175,x+7,h);g.stroke();}for(let i=0;i<2600;i++){g.strokeStyle=i%3?'rgba(255,214,160,.34)':'rgba(166,78,18,.34)';g.lineWidth=1;const x=Math.random()*w,y=Math.random()*h;g.beginPath();g.moveTo(x,y);g.lineTo(x+rnd(-3,5),y+rnd(5,13));g.stroke();}grain(g,w,h,1500,['#ffd29a','#c96a1e','#fff3e0'],.18);},2,1);
 const wood=canvasTex(256,256,(g,w,h)=>{g.fillStyle='#9a6735';g.fillRect(0,0,w,h);for(let y=0;y<h;y+=42){g.fillStyle=y%84?'#a9743f':'#8a5a2e';g.fillRect(0,y,w,40);g.strokeStyle='rgba(70,40,15,.65)';g.strokeRect(-2,y,w+4,42);for(let i=0;i<18;i++){g.strokeStyle='rgba(80,45,18,.28)';g.beginPath();g.moveTo(0,y+rnd(4,38));g.bezierCurveTo(70,y+rnd(0,42),180,y+rnd(0,42),w,y+rnd(4,38));g.stroke();}}grain(g,w,h,700,['#d29a5b','#6f4420'],.2);});
 const metal=canvasTex(256,256,(g,w,h)=>{g.fillStyle='#93a3b1';g.fillRect(0,0,w,h);for(let x=0;x<w;x+=64){g.strokeStyle='rgba(45,58,70,.55)';g.lineWidth=3;g.strokeRect(x+2,2,60,h-4);g.fillStyle='rgba(255,255,255,.18)';g.fillRect(x+5,0,8,h);}for(let i=0;i<28;i++){g.fillStyle='rgba(120,70,35,.22)';g.beginPath();g.arc(Math.random()*w,Math.random()*h,rnd(3,15),0,7);g.fill();}grain(g,w,h,1000,['#d7e2ea','#5d6d7a'],.18);});
 const concrete=canvasTex(256,256,(g,w,h)=>{g.fillStyle='#b8b0a1';g.fillRect(0,0,w,h);grain(g,w,h,2600,['#d8d0bf','#8f887b','#6f6a5f'],.25);for(let i=0;i<16;i++){g.strokeStyle='rgba(90,84,72,.35)';g.beginPath();g.moveTo(Math.random()*w,0);g.lineTo(Math.random()*w,h);g.stroke();}});
 const brick=canvasTex(256,256,(g,w,h)=>{g.fillStyle='#d9c7ae';g.fillRect(0,0,w,h);for(let y=0;y<h;y+=28)for(let x=-30;x<w;x+=62){g.fillStyle=(x+y)%3?'#b96f4e':'#c47d58';g.fillRect(x+(y%56?31:0),y+2,58,24);}grain(g,w,h,900,['#7c4630','#f0dcc0'],.2);},3,1);
 const leaf=canvasTex(128,128,(g,w,h)=>{g.fillStyle='#4e9b47';g.fillRect(0,0,w,h);for(let i=0;i<220;i++){g.fillStyle=['#65b85a','#397a35','#8fd07a'][i%3];g.save();g.translate(Math.random()*w,Math.random()*h);g.rotate(Math.random()*6);g.beginPath();g.ellipse(0,0,7,3,0,0,7);g.fill();g.restore();}});
 return {fur,wood,metal,concrete,brick,leaf};
}
function mats() {
  if (MAT.cat) return MAT;
  const tex=proceduralTextures();
  const M = (c, r = 0.85, extra={}) => new THREE.MeshStandardMaterial({ color: c, roughness: r, flatShading: true, envMapIntensity: 0.38, ...extra });
  Object.assign(MAT, {
    cat: M(0xffffff,.92,{map:tex.fur,envMapIntensity:.22}), catLight: M(0xfff3e0,.95), stripe: M(0xc96a1e,.9), pink: M(0xffb3ba,.75),
    dark: M(0x24262b,0.45,{metalness:.25}), gun: M(0x454c59,0.3,{metalness:.78,envMapIntensity:.9}), gunWood: M(0xffffff,.62,{map:tex.wood}),
    gold: M(0xffc93d,.2,{metalness:.78,emissive:0x6b4300,emissiveIntensity:.35,envMapIntensity:1.05}),
    concrete: M(0xffffff,.96,{map:tex.concrete}), roof: M(0x9a958c,.96),
    metal: M(0xffffff,.42,{map:tex.metal,metalness:.55,envMapIntensity:.85}), teal: M(0x0e7c7b,.55,{metalness:.08}),
    wood: M(0xffffff,.82,{map:tex.wood}), leaf: M(0xffffff,.95,{map:tex.leaf}),
    white: M(0xf5f1e8,.88), red: M(0xe5484d,.72), brick:M(0xffffff,.94,{map:tex.brick}),
    glass:M(0x9fd4e8,.12,{metalness:.18,envMapIntensity:1}), eye:M(0x2f7d4f,.22,{emissive:0x0c351e,emissiveIntensity:.5}),
  });
  return MAT;
}
const GEO=new Map();
function box(w, h, d, mat, x = 0, y = 0, z = 0) {
  const key=`b${w.toFixed(2)},${h.toFixed(2)},${d.toFixed(2)}`;
  if(!GEO.has(key)) GEO.set(key,new THREE.BoxGeometry(w,h,d));
  const m = new THREE.Mesh(GEO.get(key), mat);
  m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; return m;
}
function seededRand(seed){let n=seed%2147483647;if(n<=0)n+=2147483646;return()=>((n=n*16807%2147483647)-1)/2147483646;}
function buildingTexture(base,variant=0) {
  const c = document.createElement('canvas'); c.width = 192; c.height = 320;
  const g = c.getContext('2d'), R=seededRand(7919+variant*104729);
  g.fillStyle = base; g.fillRect(0, 0, 192, 320);
  // Parement : pierre/brique/enduit selon variante, corniches et bandeaux.
  for(let y=0;y<320;y+=variant%3===0?18:28){g.fillStyle=`rgba(90,70,55,${.08+R()*.1})`;g.fillRect(0,y,192,2);}
  for(let i=0;i<900;i++){g.fillStyle=`rgba(${R()<.5?'255,240,215':'70,55,45'},${R()*.13})`;g.fillRect(R()*192,R()*320,2,2);}
  g.fillStyle='rgba(255,246,225,.55)';g.fillRect(0,0,192,9);g.fillRect(0,306,192,14);
  const cols=variant%2?4:5, rows=8, cw=192/cols, rh=36;
  for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
    const x=col*cw+cw*.22,y=18+row*rh,w=cw*.56,h=23,lit=R()<.42;
    // encadrement + appui + volets parfois
    g.fillStyle='rgba(255,248,232,.78)';g.fillRect(x-3,y-3,w+6,h+6);
    if(R()<.38){g.fillStyle=['#496f6a','#7a4a3a','#546a86'][variant%3];g.fillRect(x-9,y-2,6,h+4);g.fillRect(x+w+3,y-2,6,h+4);}
    const grad=g.createLinearGradient(x,y,x,y+h);
    if(lit){grad.addColorStop(0,'#fff0b8');grad.addColorStop(1,'#e99b4e');}
    else{grad.addColorStop(0,'#7fa3ba');grad.addColorStop(.55,'#38566e');grad.addColorStop(1,'#243d52');}
    g.fillStyle=grad;g.fillRect(x,y,w,h);
    g.strokeStyle='rgba(35,42,50,.72)';g.lineWidth=2;g.strokeRect(x,y,w,h);
    g.beginPath();g.moveTo(x+w/2,y);g.lineTo(x+w/2,y+h);g.moveTo(x,y+h*.45);g.lineTo(x+w,y+h*.45);g.stroke();
    if(R()<.3){g.fillStyle='rgba(255,255,255,.34)';g.beginPath();g.moveTo(x+3,y+h-3);g.lineTo(x+w*.55,y+3);g.lineTo(x+w*.78,y+3);g.lineTo(x+w*.28,y+h-3);g.closePath();g.fill();}
    // balcon dessiné / garde-corps / jardinière / clim
    if(R()<.34){g.strokeStyle='rgba(38,42,48,.85)';g.lineWidth=2;g.strokeRect(x-6,y+h-1,w+12,10);
      for(let bx=x-4;bx<x+w+6;bx+=6){g.beginPath();g.moveTo(bx,y+h);g.lineTo(bx,y+h+9);g.stroke();}
      if(R()<.55){g.fillStyle='#4e7d46';g.fillRect(x-3,y+h-4,w+6,5);g.fillStyle='#e77ca2';for(let fx=x;fx<x+w;fx+=8)g.fillRect(fx,y+h-7,3,3);}}
    else if(R()<.22){g.fillStyle='#aeb9c2';g.fillRect(x+w-8,y+h+2,13,9);g.strokeStyle='#66727d';g.strokeRect(x+w-8,y+h+2,13,9);}
  }
  // rez-de-chaussée : vitrines, auvent, enseigne peinte
  g.fillStyle='rgba(42,48,56,.92)';g.fillRect(0,282,192,38);
  for(let x=10;x<180;x+=42){g.fillStyle=R()<.65?'#ffd98f':'#51748c';g.fillRect(x,290,32,24);}
  g.fillStyle=['#9e3f43','#176b68','#315d8a','#8a5a24'][variant%4];g.fillRect(0,274,192,10);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy=4; return t;
}
let softDotTex=null;
function softDotTexture(){
  if(softDotTex)return softDotTex;
  softDotTex=canvasTex(64,64,(g)=>{const rg=g.createRadialGradient(32,32,1,32,32,31);
    rg.addColorStop(0,'rgba(255,255,255,1)');rg.addColorStop(.45,'rgba(255,255,255,.55)');rg.addColorStop(1,'rgba(255,255,255,0)');
    g.fillStyle=rg;g.fillRect(0,0,64,64);});
  return softDotTex;
}
function glowSprite(color,scaleX,scaleY,opacity){
  // Halo additif prudent : sprite radial, pas de post-processing.
  const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:softDotTexture(),color,transparent:true,opacity,depthWrite:false,blending:THREE.AdditiveBlending}));
  sp.scale.set(scaleX,scaleY,1);sp.renderOrder=5;return sp;
}
function neonSignTexture(text,color){
 return canvasTex(256,80,(g,w,h)=>{g.fillStyle='rgba(18,20,34,.94)';g.fillRect(0,0,w,h);g.strokeStyle=color;g.lineWidth=4;g.strokeRect(6,6,w-12,h-12);
  g.font='bold 42px Georgia';g.textAlign='center';g.shadowColor=color;g.shadowBlur=30;g.fillStyle=color;g.fillText(text,w/2,55);g.shadowBlur=16;g.fillStyle='#fff8ec';g.fillText(text,w/2,55);g.shadowBlur=0;});
}
function roofTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'); const grad=g.createLinearGradient(0,0,256,256);grad.addColorStop(0,'#b0a794');grad.addColorStop(.55,'#99917f');grad.addColorStop(1,'#aaa08d');g.fillStyle=grad; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(70,65,55,.45)'; g.lineWidth = 3;
  for (let i = 0; i <= 256; i += 64) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 256); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(256, i); g.stroke(); }
  for(let i=0;i<36;i++){g.fillStyle=`rgba(72,66,54,${.05+Math.random()*.12})`;g.beginPath();g.ellipse(Math.random()*256,Math.random()*256,12+Math.random()*34,6+Math.random()*18,Math.random()*3,0,7);g.fill();} for (let i = 0; i < 1400; i++) { g.fillStyle = `rgba(60,55,45,${Math.random() * 0.16})`; g.fillRect(Math.random() * 256, Math.random() * 256, 3, 3); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(9, 12); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function applyProceduralEnvironment(){
  // Environnement lumineux maison : gradient équirectangulaire procédural
  // (ciel doré, soleil, toits) converti en PMREM. Aucun HDR externe.
  // Fallback prudent : si PMREM échoue sur un GPU mobile, on garde les
  // lumières classiques validées en production, sans écran noir/bleu.
  try{
    const tex=canvasTex(512,256,(g,w,h)=>{
      const grad=g.createLinearGradient(0,0,0,h);
      grad.addColorStop(0,'#ffe9c4');grad.addColorStop(.42,'#f7c58f');grad.addColorStop(.68,'#d99a72');grad.addColorStop(1,'#6d5546');
      g.fillStyle=grad;g.fillRect(0,0,w,h);
      const sun=g.createRadialGradient(128,86,4,128,86,86);
      sun.addColorStop(0,'rgba(255,255,240,1)');sun.addColorStop(.18,'rgba(255,214,140,.95)');sun.addColorStop(1,'rgba(255,170,90,0)');
      g.fillStyle=sun;g.fillRect(0,0,w,h);
      g.fillStyle='rgba(84,66,58,.72)';
      for(let x=0;x<w;x+=34){const bh=34+((x*37)%43);g.fillRect(x,h-bh,30,bh);}
      g.fillStyle='rgba(255,236,190,.5)';g.fillRect(0,h*.66,w,3);
    });
    tex.mapping=THREE.EquirectangularReflectionMapping;
    const pmrem=new THREE.PMREMGenerator(renderer);
    const envRT=pmrem.fromEquirectangular(tex);
    scene.environment=envRT.texture;
    tex.dispose();pmrem.dispose();
  }catch(e){scene.environment=null;reportError('pmrem-env',e);}
}

function addCameraCollider(x,y,z,w,h,d){cameraColliders.push({minX:x-w/2,maxX:x+w/2,minY:y-h/2,maxY:y+h/2,minZ:z-d/2,maxZ:z+d/2});}
function cameraCollisionT(focus,target,colliders){
  // Segment focus->target contre AABB (slab method), fonction pure testable.
  let best=1;
  const dx=target.x-focus.x,dy=target.y-focus.y,dz=target.z-focus.z;
  for(const c of colliders){
    let t0=0,t1=1,ok=true;
    const axes=[[focus.x,dx,c.minX,c.maxX],[focus.y,dy,c.minY,c.maxY],[focus.z,dz,c.minZ,c.maxZ]];
    for(const [o,d,lo,hi] of axes){
      if(Math.abs(d)<1e-7){if(o<lo||o>hi){ok=false;break;}continue;}
      let ta=(lo-o)/d,tb=(hi-o)/d;if(ta>tb)[ta,tb]=[tb,ta];
      t0=Math.max(t0,ta);t1=Math.min(t1,tb);if(t0>t1){ok=false;break;}
    }
    if(ok&&t0>0.02&&t0<best)best=t0;
  }
  return best;
}
function nearFadeOpacity(camDist, radius) {
  // 1 loin, ~0,14 collé à la caméra : le prop cesse d'occulter l'écran.
  const near = radius + 3.5, far = radius + 13;
  if (camDist >= far) return 1;
  if (camDist <= near) return 0.14;
  const u = (camDist - near) / (far - near);
  return 0.14 + 0.86 * (u * u * (3 - 2 * u));
}
function segmentPointDistance(a, b, p) {
  const abx=b.x-a.x, aby=b.y-a.y, abz=b.z-a.z;
  const len2=abx*abx+aby*aby+abz*abz || 1;
  const u=Math.max(0,Math.min(1,((p.x-a.x)*abx+(p.y-a.y)*aby+(p.z-a.z)*abz)/len2));
  return Math.hypot(p.x-(a.x+abx*u), p.y-(a.y+aby*u), p.z-(a.z+abz*u));
}
function registerNearFade(group, center, radius) {
  // Matériaux clonés par prop : fondre ce parasol sans fondre tous les autres.
  const mats=[], cloned=new Map();
  group.traverse((o)=>{
    if(!o.isMesh||!o.material)return;
    if(!cloned.has(o.material.uuid)){const mat=o.material.clone();cloned.set(o.material.uuid,mat);
      mats.push({mat,baseOpacity:mat.opacity??1,baseTransparent:!!mat.transparent,baseDepthWrite:mat.depthWrite!==false});}
    o.material=cloned.get(o.material.uuid);
  });
  nearFadeItems.push({group,center:new THREE.Vector3(center.x,center.y,center.z),radius,mats,opacity:1});
  return group;
}
function updateNearFade(focus) {
  if(!camera)return;
  for(const item of nearFadeItems){
    const camDist=camera.position.distanceTo(item.center);
    // Aussi fondu si le prop est entre la caméra et mon chat, même un peu plus loin.
    const segDist=focus?segmentPointDistance(camera.position,focus,item.center):Infinity;
    const between=focus&&camDist<camera.position.distanceTo(focus)+2;
    const target=Math.min(nearFadeOpacity(camDist,item.radius), between?nearFadeOpacity(segDist+item.radius*.55,item.radius):1);
    item.opacity+=(target-item.opacity)*0.28;
    if(Math.abs(item.opacity-(item.applied??-1))<0.01)continue;
    item.applied=item.opacity;
    for(const f of item.mats){
      const transparent=item.opacity<0.99||f.baseTransparent;
      if(f.mat.transparent!==transparent){f.mat.transparent=transparent;f.mat.needsUpdate=true;}
      f.mat.opacity=f.baseOpacity*item.opacity;
      f.mat.depthWrite=item.opacity>0.9?f.baseDepthWrite:false;
    }
  }
}
function contactDisc(x,z,rx,rz,opacity=.36){
  const disc=new THREE.Mesh(new THREE.CircleGeometry(1,24),
    new THREE.MeshBasicMaterial({map:softDotTexture(),color:0x2a1c10,transparent:true,opacity,depthWrite:false}));
  disc.rotation.x=-Math.PI/2;disc.position.set(x,.04,z);disc.scale.set(rx,rz,1);disc.renderOrder=1;return disc;
}
function makeInstanced(geo,mat,matrices,{shadow=false,receive=false,lod=0}={}){
  if(!matrices.length)return null;
  const mesh=new THREE.InstancedMesh(geo,mat,matrices.length);
  matrices.forEach((mx,i)=>mesh.setMatrixAt(i,mx));
  mesh.instanceMatrix.needsUpdate=true;
  mesh.castShadow=shadow;mesh.receiveShadow=receive;mesh.frustumCulled=false;
  scene.add(mesh);if(lod)registerLOD(mesh,lod);
  animated.instanced.push(mesh);
  return mesh;
}
function localMatrix(parentM,x,y,z,rx=0,ry=0,rz=0,sx=1,sy=1,sz=1){
  const q=new THREE.Quaternion().setFromEuler(new THREE.Euler(rx,ry,rz));
  const local=new THREE.Matrix4().compose(new THREE.Vector3(x,y,z),q,new THREE.Vector3(sx,sy,sz));
  return parentM?new THREE.Matrix4().multiplyMatrices(parentM,local):local;
}
function buildCity(m){
  // Ville procédurale façon Rallye, instanciée : immeubles par façade,
  // toits, cheminées, antennes, balcons, lampadaires et marquages sont des
  // InstancedMesh (1 draw call par famille au lieu de centaines de meshes).
  const bases=['#c9b8a3','#b3c2cc','#d8c6ae','#aebfd0','#cbb59b','#c4a58e','#9fb4a8','#d0b7c2'];
  const facadeMats=bases.map((b,i)=>new THREE.MeshStandardMaterial({map:buildingTexture(b,i),roughness:.92,envMapIntensity:.25}));
  const roofMats=[m.concrete,new THREE.MeshStandardMaterial({color:0x6d625a,roughness:.95,flatShading:true}),new THREE.MeshStandardMaterial({color:0x8a4f43,roughness:.92,flatShading:true})];
  const streetTex=canvasTex(256,256,(g,w,h)=>{g.fillStyle='#3d4148';g.fillRect(0,0,w,h);grain(g,w,h,1800,['#565c66','#2c3037','#6b7280'],.22);},18,18);
  const ground=new THREE.Mesh(new THREE.BoxGeometry(560,1,560),new THREE.MeshStandardMaterial({map:streetTex,roughness:.98}));
  ground.position.y=-15.2;ground.receiveShadow=true;scene.add(ground);
  const roadMat=new THREE.MeshStandardMaterial({color:0x2f333b,roughness:.97});
  const lineMat=new THREE.MeshBasicMaterial({color:0xf6d98a,transparent:true,opacity:.72});
  const roads=[];
  for(const x of[-82,82]){const r=box(19,.18,390,roadMat,x,-14.55,0);r.castShadow=false;scene.add(r);roads.push({axis:'z',lane:x});}
  for(const z of[-94,94]){const r=box(390,.18,19,roadMat,0,-14.5,z);r.castShadow=false;scene.add(r);roads.push({axis:'x',lane:z});}
  const dashMats=[];
  for(const road of roads)for(let d=-184;d<190;d+=14)
    dashMats.push(localMatrix(null,road.axis==='z'?road.lane:d,-14.38,road.axis==='z'?d:road.lane,0,0,0,road.axis==='z'?.42:6,.06,road.axis==='z'?6:.42));
  makeInstanced(new THREE.BoxGeometry(1,1,1),lineMat,dashMats,{lod:210});
  // Lampadaires chauds instanciés : poteaux, ampoules (matériau partagé qui monte
  // au crépuscule), halos au sol.
  const lampMat=new THREE.MeshBasicMaterial({color:0xffd98a,transparent:true,opacity:.55});
  animated.lampMat=lampMat;
  const poleMats=[],bulbMats=[],glowMats=[];
  for(const road of roads)for(let d=-168;d<=168;d+=42)for(const side of[-1,1]){
    const x=road.axis==='z'?road.lane+side*10.5:d,z=road.axis==='z'?d:road.lane+side*10.5;
    poleMats.push(localMatrix(null,x,-10,z,0,0,0,.16,9,.16));
    bulbMats.push(localMatrix(null,x,-5.3,z));
    glowMats.push(localMatrix(null,x,-14.32,z,-Math.PI/2,0,0));
  }
  makeInstanced(new THREE.CylinderGeometry(1,1.35,1,6),m.dark,poleMats,{lod:190});
  makeInstanced(new THREE.SphereGeometry(.62,8,6),lampMat,bulbMats,{lod:190});
  const lampGlowMat=new THREE.MeshBasicMaterial({color:0xffc978,transparent:true,opacity:.05,depthWrite:false});
  animated.lampGlowMat=lampGlowMat;
  makeInstanced(new THREE.CircleGeometry(4.6,18),lampGlowMat,glowMats,{lod:190});
  const neonWords=[['CAFÉ','#ff7aa8'],['HÔTEL','#57d7ff'],['BAR','#ffd34d'],['CHATS','#8dff9a'],['TABAC','#ff8a5c'],['PIZZA','#ff5c7a']];
  const neonMats=neonWords.map(([txt,col])=>new THREE.MeshBasicMaterial({map:neonSignTexture(txt,col),transparent:true,opacity:.96,side:THREE.DoubleSide}));
  // Familles instanciées collectées pendant la pose des immeubles.
  const fam={body:facadeMats.map(()=>[]),roof:roofMats.map(()=>[]),chimney:[],cap:[],antenna:[],cross:[],beacon:[],ac:[],cabin:[],slab:[],rail:[],plant:[],awningRed:[],awningTeal:[]};
  let buildingIndex=0;
  for(const ring of[{count:38,min:94,max:138,hMin:24,hMax:72,detail:true},{count:30,min:148,max:212,hMin:38,hMax:104,detail:false}]){
    for(let i=0;i<ring.count;i++,buildingIndex++){
      const R=seededRand(4001+buildingIndex*977);
      const ang=(i/ring.count)*Math.PI*2+R()*.1,dist=ring.min+R()*(ring.max-ring.min);
      const w=17+R()*21,h=ring.hMin+R()*(ring.hMax-ring.hMin),d=16+R()*18;
      const px=Math.cos(ang)*dist,pz=Math.sin(ang)*dist;
      const rotY=Math.atan2(-px,-pz); // façade locale +z vers notre toit
      const parentM=localMatrix(null,px,-14,pz,0,rotY,0);
      fam.body[buildingIndex%facadeMats.length].push(localMatrix(parentM,0,h/2,0,0,0,0,w,h,d));
      fam.roof[buildingIndex%roofMats.length].push(localMatrix(parentM,0,h+.55,0,0,0,0,w+1.1,1.15,d+1.1));
      // Cheminées, antennes, clim, cabine : familles instanciées.
      const chimneys=1+Math.floor(R()*3);
      for(let j=0;j<chimneys;j++){const cx=(R()-.5)*(w-5),cz=(R()-.5)*(d-5),ch=4+R()*4;
        fam.chimney.push(localMatrix(parentM,cx,h+2.6,cz,0,0,0,1,ch,1));
        fam.cap.push(localMatrix(parentM,cx,h+4.8+R()*2,cz,0,0,0,2.4,.45,2.4));}
      if(R()<.72){const ah=8+R()*11,ax=(R()-.5)*(w-6),az=(R()-.5)*(d-6);
        fam.antenna.push(localMatrix(parentM,ax,h+ah/2,az,0,0,0,.1,ah,.1));
        fam.cross.push(localMatrix(parentM,ax,h+ah-1.4,az,0,0,0,4.6,.16,.16));
        fam.cross.push(localMatrix(parentM,ax,h+ah-3.2,az,0,0,0,3.3,.16,.16));
        if(R()<.55)fam.beacon.push(localMatrix(parentM,ax,h+ah+.35,az));}
      if(R()<.5)fam.ac.push(localMatrix(parentM,(R()-.5)*(w-5),h+1.8,(R()-.5)*(d-5),0,0,0,2.1,1.5,1.1));
      if(R()<.2)fam.cabin.push(localMatrix(parentM,(R()-.5)*w*.35,h+3.1,(R()-.5)*d*.3,0,0,0,w*.42,4.2,d*.42));
      if(ring.detail){
        // Balcons 3D + jardinières (familles instanciées slab/rail/plant).
        const floors=Math.max(2,Math.floor(h/11));
        for(let f=1;f<floors;f++)for(let bx=-1;bx<=1;bx++)if(R()<.42){
          const x=bx*w*.29,y=5+f*10.5;
          fam.slab.push(localMatrix(parentM,x,y,d/2+.85));
          fam.rail.push(localMatrix(parentM,x,y+.72,d/2+1.68));
          if(R()<.5)fam.plant.push(localMatrix(parentM,x-1.4,y+.75,d/2+1.15,0,0,0,1,.65,1));
        }
        if(R()<.34){const ni=buildingIndex%neonMats.length;
          const sign=new THREE.Mesh(new THREE.PlaneGeometry(11,3.45),neonMats[ni].clone());
          const sx=(R()-.5)*w*.35,sy=8+R()*Math.max(8,h-18);
          const wp=new THREE.Vector3(sx,sy,d/2+.22).applyMatrix4(parentM);
          sign.position.copy(wp);sign.rotation.y=rotY;scene.add(sign);animated.neonSigns.push(sign);
          const halo=glowSprite(new THREE.Color(neonWords[ni][1]),21,8.5,.34);
          halo.position.copy(new THREE.Vector3(sx,sy,d/2+.55).applyMatrix4(parentM));
          scene.add(halo);animated.neonHalos.push(halo);}
        if(R()<.3)(buildingIndex%2?fam.awningRed:fam.awningTeal).push(localMatrix(parentM,0,7.2,d/2+1.5,.24,0,0,w*.72,.28,3.2));
      }
    }
  }
  const unitBox=new THREE.BoxGeometry(1,1,1);
  fam.body.forEach((list,i)=>makeInstanced(unitBox,facadeMats[i],list,{receive:true}));
  fam.roof.forEach((list,i)=>makeInstanced(unitBox,roofMats[i],list,{}));
  makeInstanced(new THREE.CylinderGeometry(1,1.25,1,7),m.brick,fam.chimney,{lod:230});
  makeInstanced(unitBox,m.concrete,fam.cap,{lod:230});
  makeInstanced(new THREE.CylinderGeometry(1,1.6,1,5),m.dark,fam.antenna,{lod:230});
  makeInstanced(unitBox,m.dark,fam.cross,{lod:230});
  animated.beaconMat=new THREE.MeshBasicMaterial({color:0xff4444,transparent:true,opacity:.9});
  makeInstanced(new THREE.SphereGeometry(.42,7,6),animated.beaconMat,fam.beacon,{lod:230});
  makeInstanced(unitBox,m.metal,fam.ac,{lod:200});
  makeInstanced(unitBox,m.brick,fam.cabin,{lod:230});
  makeInstanced(new THREE.BoxGeometry(5.2,.34,1.7),m.concrete,fam.slab,{lod:175});
  makeInstanced(new THREE.BoxGeometry(5.2,1.05,.16),m.dark,fam.rail,{lod:175});
  makeInstanced(new THREE.IcosahedronGeometry(.85,0),m.leaf,fam.plant,{lod:175});
  makeInstanced(unitBox,m.red,fam.awningRed,{lod:175});
  makeInstanced(unitBox,m.teal,fam.awningTeal,{lod:175});
  // Trafic lointain simple : voitures basses, phares avant, feux arrière.
  const carColors=[0xe5484d,0xf4c95d,0x4d96ff,0xf5f1e8,0x39c2a5,0x8b6fd8];
  const wheelGeo=new THREE.CylinderGeometry(.62,.62,.42,10);
  const headGeo=new THREE.SphereGeometry(.3,7,6),tailGeo=new THREE.SphereGeometry(.24,7,6);
  const headMat=new THREE.MeshBasicMaterial({color:0xfff2b8}),tailMat=new THREE.MeshBasicMaterial({color:0xff3344});
  animated.headMat=headMat;
  for(let i=0;i<18;i++){
    const road=roads[i%roads.length],dir=i%2?1:-1,laneOff=dir*4.4;
    const car=new THREE.Group(),mat=new THREE.MeshStandardMaterial({color:carColors[i%carColors.length],roughness:.42,metalness:.28,flatShading:true,envMapIntensity:.65});
    car.add(box(5.8,1.25,2.7,mat,0,.95,0));
    car.add(box(3.1,1.15,2.35,m.glass,-.25,2,0));
    for(const [wx,wz] of[[2,1.35],[2,-1.35],[-2,1.35],[-2,-1.35]]){const wheel=new THREE.Mesh(wheelGeo,m.dark);wheel.rotation.x=Math.PI/2;wheel.position.set(wx,.62,wz);car.add(wheel);}
    for(const side of[-1,1]){
      const head=new THREE.Mesh(headGeo,headMat);head.position.set(2.95,1.05,side*.82);car.add(head);
      const tail=new THREE.Mesh(tailGeo,tailMat);tail.position.set(-2.95,1.05,side*.82);car.add(tail);
    }
    const pos=-180+((i*47)%360);
    car.position.set(road.axis==='z'?road.lane+laneOff:pos,-14.35,road.axis==='z'?pos:road.lane+laneOff);
    car.rotation.y=road.axis==='z'?(dir>0?-Math.PI/2:Math.PI/2):(dir>0?0:Math.PI);
    scene.add(car);animated.cars.push({group:car,axis:road.axis,lane:road.lane+laneOff,pos,speed:(13+(i%5)*3.2)*dir});
  }
}
function initWindDust(){
  const N=300,pos=new Float32Array(N*3),col=new Float32Array(N*3),palette=[new THREE.Color(0xffd98a),new THREE.Color(0xfff3d6),new THREE.Color(0x9ed07a),new THREE.Color(0xe8a35c)];
  windDustData=Array.from({length:N},(_,i)=>({x:rnd(-58,58),y:rnd(.6,19),z:rnd(-72,72),phase:Math.random()*9,speed:rnd(.55,1.7),leaf:i%5===0}));
  windDustData.forEach((d,i)=>{pos.set([d.x,d.y,d.z],i*3);const c=palette[d.leaf?2+(i%2):i%2];col.set([c.r,c.g,c.b],i*3);});
  const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.BufferAttribute(pos,3));geo.setAttribute('color',new THREE.BufferAttribute(col,3));
  windDust=new THREE.Points(geo,new THREE.PointsMaterial({size:.11,map:softDotTexture(),vertexColors:true,transparent:true,opacity:.42,depthWrite:false}));
  windDust.frustumCulled=false;scene.add(windDust);
}
function updateWindDust(dt,t){
  if(!windDust||!windDust.visible)return;
  const pos=windDust.geometry.attributes.position,gust=1+Math.max(0,Math.sin(t*.45))*.9;
  windDustData.forEach((d,i)=>{
    d.x+=dt*(2.1*d.speed*gust);d.z+=dt*Math.sin(t*.8+d.phase)*.75;d.y+=dt*Math.sin(t*1.7+d.phase)*(d.leaf?.85:.32);
    if(d.x>62)d.x=-62;if(d.z>76)d.z=-76;if(d.z<-76)d.z=76;d.y=THREE.MathUtils.clamp(d.y,.45,21);
    pos.setXYZ(i,d.x,d.y,d.z);
  });
  pos.needsUpdate=true;
}
function updateCity(dt,t){
  for(const car of animated.cars){
    car.pos+=car.speed*dt;if(car.pos>198)car.pos=-198;if(car.pos<-198)car.pos=198;
    if(car.axis==='z')car.group.position.set(car.lane,-14.35,car.pos);else car.group.position.set(car.pos,-14.35,car.lane);
  }
  animated.neonSigns.forEach((sign,i)=>{const flicker=Math.sin(t*13+i*4.7)>.965?.42:1;sign.material.opacity=flicker;
    const halo=animated.neonHalos[i];if(halo)halo.material.opacity=.34*flicker*duskGlow*(0.9+Math.sin(t*2.2+i)*.12);});
  if(animated.beaconMat)animated.beaconMat.opacity=Math.sin(t*2.4)>0?.95:.12;
}
function buildEnvironment() {
  const m = mats();
  scene.background = new THREE.Color(0xf3bd8f);
  scene.fog = new THREE.Fog(0xf3bd8f, 90, 240);
  // Pas de dôme de ciel shader : en production mobile il recouvrait toute la
  // scène (écran bleu, ni toit ni chats). Fond uni + fog suffisent.
  animated.hemiLight=new THREE.HemisphereLight(0xffd9b0, 0x7a5a44, 0.98);scene.add(animated.hemiLight);
  const sun = new THREE.DirectionalLight(0xffb36b, 2.05);
  sun.position.set(-58, 36, 30); sun.castShadow = true;
  sun.shadow.mapSize.set(innerWidth < 700 ? 1024 : 2048, innerWidth < 700 ? 1024 : 2048);
  sun.shadow.camera.left = -58; sun.shadow.camera.right = 58; sun.shadow.camera.top = 66; sun.shadow.camera.bottom = -66;
  sun.shadow.camera.near = 5; sun.shadow.camera.far = 190;
  sun.shadow.bias = -0.00035; sun.shadow.normalBias = 0.035; sun.shadow.radius = 2.2;
  scene.add(sun); sunLight = sun;
  applyProceduralEnvironment();
  // toit
  const roof = new THREE.Mesh(new THREE.BoxGeometry(92, 2, 122), new THREE.MeshStandardMaterial({ map: roofTexture(), roughness: 0.95 }));
  roof.position.y = -1; roof.receiveShadow = true; scene.add(roof);
  // parapet
  const par = [[0, -61, 92, 1.2], [0, 61, 92, 1.2], [-46, 0, 1.2, 122], [46, 0, 1.2, 122]];
  for (const [x, z, w, d] of par) scene.add(box(w, 2.2, d, m.concrete, x, 1.1, z));
  // capuchon parapet, joints, café de toit : guirlandes, tables, parasols, plantes
  for(const [x,z,w,d] of par) scene.add(box(w===92?93:w+1,.45,d===122?123:d+1,m.white,x,2.42,z));
  const signTex=canvasTex(512,128,(g,w,h)=>{g.fillStyle='#173f3e';g.fillRect(0,0,w,h);g.strokeStyle='#f4c95d';g.lineWidth=6;g.strokeRect(8,8,w-16,h-16);g.fillStyle='#fff3d6';g.font='bold 48px Georgia';g.textAlign='center';g.fillText('CAFÉ DES CHATS',w/2,62);g.font='24px Georgia';g.fillStyle='#f4c95d';g.fillText('toit · lait · poissons dorés',w/2,98);});
  animated.cafeSignMat=new THREE.MeshStandardMaterial({map:signTex,roughness:.65,emissive:0xffb36b,emissiveMap:signTex,emissiveIntensity:.25});
  const sign=new THREE.Mesh(new THREE.BoxGeometry(18,4.4,.35),animated.cafeSignMat);
  sign.position.set(-18,7.6,-46.15);scene.add(sign);
  const cafeHalo=glowSprite(0xffc978,30,10,.3);cafeHalo.position.set(-18,7.6,-45.6);scene.add(cafeHalo);animated.cafeHalo=cafeHalo;
  for(let i=0;i<5;i++){const win=box(3.6,3.8,.18,m.glass,-31+i*6.4,4.4,-46.28);scene.add(win);scene.add(box(3.9,.22,.24,m.white,-31+i*6.4,6.42,-46.2));}
  const awn=box(31,.28,4.6,m.red,-18,6.55,-44.4);awn.rotation.x=.22;scene.add(awn);
  for(const [x,z,c] of [[-34,34,0xe5484d],[34,40,0x0e7c7b],[-35,-34,0xf4c95d],[37,-35,0xe5484d]]){
    const grp=new THREE.Group();
    const pole=new THREE.Mesh(new THREE.CylinderGeometry(.14,.18,7,8),m.dark);pole.position.set(x,3.5,z);pole.castShadow=true;grp.add(pole);
    const umb=new THREE.Mesh(new THREE.ConeGeometry(5.6,1.7,10),new THREE.MeshStandardMaterial({color:c,roughness:.8,flatShading:true}));umb.position.set(x,7,z);umb.castShadow=true;grp.add(umb);
    const top=new THREE.Mesh(new THREE.CylinderGeometry(2.3,2.3,.32,18),m.white);top.position.set(x,2.15,z);top.castShadow=top.receiveShadow=true;grp.add(top);
    grp.add(box(.35,2,.35,m.metal,x,1,z));
    grp.add(contactDisc(x+.7,z+.5,6.4,5.2,.34));
    for(let j=0;j<3;j++){const a=j*2.1+x;grp.add(registerLOD(box(1.25,1.55,1.25,m.wood,x+Math.cos(a)*3.15,.78,z+Math.sin(a)*3.15),72));}
    scene.add(registerNearFade(grp,{x,y:4.4,z},6.2));
  }
  // guirlande lumineuse café (points partagés, scintillement frame)
  const bulbGeo=new THREE.SphereGeometry(.24,7,6); const bulbMats=[new THREE.MeshBasicMaterial({color:0xffd98a}),new THREE.MeshBasicMaterial({color:0xff9d7a})];
  animated.bulbMats=bulbMats;
  const bulbFamilies=[[],[]];
  for(const [x1,z1,x2,z2] of [[-42,-43,42,-43],[-42,52,42,52],[-42,-43,-42,52],[42,-43,42,52]]){
    for(let i=0;i<=22;i++){const u=i/22;bulbFamilies[i%3?0:1].push(localMatrix(null,x1+(x2-x1)*u,8.2-Math.sin(u*Math.PI)*1.15,z1+(z2-z1)*u));}
  }
  bulbFamilies.forEach((list,i)=>makeInstanced(bulbGeo,bulbMats[i],list,{lod:88}));
  // cabine d'escalier + château d'eau + antennes (fond de toit, zone comptoir serveur)
  const cabin = box(34, 9, 13, m.brick, -18, 4.5, -53); scene.add(cabin);
  scene.add(box(35, 1, 14, m.red, -18, 9.4, -53));
  scene.add(box(5, 7, 0.4, m.teal, -18, 3.5, -46.3));
  addCameraCollider(-18,4.5,-53,35,10,14);addCameraCollider(30,10,-52,14,21,14);
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(6, 6.6, 9, 10), m.wood);
  tank.position.set(30, 13, -52); tank.castShadow = true; scene.add(tank);
  const cone = new THREE.Mesh(new THREE.ConeGeometry(7.2, 4, 10), m.red); cone.position.set(30, 19.5, -52); scene.add(cone);
  for(const y of [9.8,13,16.2]){const band=new THREE.Mesh(new THREE.TorusGeometry(6.25,.16,6,24),m.dark);band.rotation.x=Math.PI/2;band.position.set(30,y,-52);scene.add(band);}
  for (const [x, z] of [[24, -52], [36, -52], [24, -58], [36, -58]]) scene.add(box(0.7, 9, 0.7, m.dark, x, 4.5, z));
  for (const [x, z, h] of [[-40, -55, 17], [42, 52, 14], [-42, 48, 12]]) {
    const a = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.2, h, 5), m.dark); a.position.set(x, h / 2, z); scene.add(a);
    scene.add(box(4.4, 0.18, 0.18, m.dark, x, h - 1.6, z)); scene.add(box(3.2, 0.18, 0.18, m.dark, x, h - 3.4, z));
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 8), new THREE.MeshBasicMaterial({ color: 0xff4444 }));
    bulb.position.set(x, h + 0.3, z); bulb.name = 'beacon'; scene.add(bulb); animated.beacons.push(bulb);
  }
  // unités clim / caisses / jardinières aux positions des "tables" serveur
  const tables = state?.tables || [];
  tables.forEach((t, i) => {
    const x = W2X(t.x), z = W2Z(t.y), r = t.r / 10;
    addCameraCollider(x,1.6,z,r*1.8,3.4,r*1.8);
    const grp=new THREE.Group();grp.add(contactDisc(x+.8,z+.6,r*1.15,r*.95,.38));
    if (i % 2 === 0) {
      grp.add(box(r * 1.5, 2.6, r * 1.5, m.metal, x, 1.3, z));
      const fan = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.52, r * 0.52, 0.35, 18), m.dark);
      fan.position.set(x, 2.8, z); fan.name = 'fan'; grp.add(fan); animated.fans.push(fan);
      grp.add(box(r * 1.54, 0.5, 0.3, m.dark, x, 1.5, z + r * 0.76));
    } else {
      grp.add(box(r * 1.6, 1.5, r * 1.1, m.wood, x, 0.75, z));
      for (let j = 0; j < 7; j++) {
        const bush = new THREE.Mesh(new THREE.IcosahedronGeometry(1.15 + Math.random() * 0.6, 0), m.leaf);
        bush.position.set(x + (Math.random() - 0.5) * r * 1.3, 2, z + (Math.random() - 0.5) * r * 0.7);
        bush.castShadow = true; grp.add(bush);
        if(j<4){const fl=new THREE.Mesh(new THREE.IcosahedronGeometry(.24,0),new THREE.MeshStandardMaterial({color:[0xff7aa8,0xffd34d,0xffffff][j%3],roughness:.7,flatShading:true}));fl.position.copy(bush.position);fl.position.y+=1.05;grp.add(fl);}
      }
    }
    scene.add(registerNearFade(grp,{x,y:2.2,z},r*1.05));
  });
  // caisses, tuyaux, cheminées éparses
  const props = [[-34, -28], [36, -18], [-38, 18], [34, 30], [-20, 44], [18, -38], [40, 6], [-40, -6]];
  props.forEach(([x, z], i) => {
    addCameraCollider(x,2.6,z,6.2,5.8,6.2);
    const grp=new THREE.Group();grp.add(contactDisc(x+.7,z+.5,4.6,3.8,.36));
    if (i % 3 === 0) { grp.add(box(4.6, 3.4, 4.6, m.wood, x, 1.7, z)); grp.add(box(3.6, 2.6, 3.6, m.wood, x + 0.4, 4.6, z)); }
    else if (i % 3 === 1) { const ch = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.6, 5.5, 8), m.concrete); ch.position.set(x, 2.7, z); ch.castShadow = true; grp.add(ch); }
    else { grp.add(box(6, 1.1, 1.6, m.metal, x, 0.55, z)); }
    scene.add(registerNearFade(grp,{x,y:2.8,z},4.8));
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

  // Props café performants : menu ardoise, tasses, bouteilles de lait, tapis, empreintes.
  const menuTex=canvasTex(256,320,(g,w,h)=>{g.fillStyle='#263b3a';g.fillRect(0,0,w,h);g.strokeStyle='#f4c95d';g.lineWidth=5;g.strokeRect(10,10,w-20,h-20);g.fillStyle='#fff3d6';g.textAlign='center';g.font='bold 34px Georgia';g.fillText('MENU',w/2,58);g.font='24px Georgia';g.fillText('lait frais',w/2,118);g.fillText('poisson doré',w/2,162);g.fillText('croquettes',w/2,206);g.fillStyle='#f4c95d';g.font='bold 27px Georgia';g.fillText('miaou offert',w/2,268);});
  const menu=new THREE.Mesh(new THREE.BoxGeometry(4.6,5.8,.28),new THREE.MeshStandardMaterial({map:menuTex,roughness:.82}));
  menu.position.set(-5,2.9,-43.5);menu.rotation.x=-.1;menu.castShadow=true;scene.add(menu);
  const rug=new THREE.Mesh(new THREE.CircleGeometry(9,28),new THREE.MeshStandardMaterial({color:0x9e4f43,roughness:.96}));
  rug.rotation.x=-Math.PI/2;rug.position.set(8,.045,22);rug.receiveShadow=true;scene.add(rug);
  const cupGeo=new THREE.CylinderGeometry(.42,.32,.62,10), bottleGeo=new THREE.CylinderGeometry(.38,.48,1.35,10);
  for(const [x,z] of [[-34,34],[34,40],[-35,-34],[37,-35]]){
    for(let j=0;j<2;j++){const cup=new THREE.Mesh(cupGeo,m.white);cup.position.set(x-1+j*2,2.65,z+(j?.7:-.6));cup.castShadow=true;scene.add(registerLOD(cup,58));}
    const bottle=new THREE.Mesh(bottleGeo,m.glass);bottle.position.set(x+.2,3.02,z+.15);scene.add(registerLOD(bottle,58));
    const cap=new THREE.Mesh(new THREE.CylinderGeometry(.3,.3,.22,10),m.red);cap.position.set(x+.2,3.8,z+.15);scene.add(cap);
  }
  const printMats=[];for(let i=0;i<18;i++)printMats.push(localMatrix(null,-28+i*3.1,.055,18+Math.sin(i*1.7)*5,-Math.PI/2,0,0,1,1.35,1));
  makeInstanced(new THREE.CircleGeometry(.42,10),new THREE.MeshBasicMaterial({color:0x6b5a48,transparent:true,opacity:.32,depthWrite:false}),printMats,{lod:64});
  for(const [x,z] of [[24,48],[28,48],[26,44]]){scene.add(box(3.4,1.5,2.5,m.wood,x,.75,z));const f=makeFish();f.scale.setScalar(.72);f.position.set(x,1.85,z);f.rotation.y=x;scene.add(f);}
  yarnMesh=new THREE.Group();
  const yarnBall=new THREE.Mesh(new THREE.SphereGeometry(.85,12,10),new THREE.MeshStandardMaterial({color:0xe5484d,roughness:.85,flatShading:true}));
  yarnBall.castShadow=true;yarnMesh.add(yarnBall);
  for(let i=0;i<3;i++){const wrap=new THREE.Mesh(new THREE.TorusGeometry(.86,.09,6,20),new THREE.MeshStandardMaterial({color:0xff8a9a,roughness:.85,flatShading:true}));
    wrap.rotation.set(i*1.05,i*.7,0);yarnMesh.add(wrap);}
  const yarnTail=new THREE.Mesh(new THREE.TorusGeometry(1.5,.07,5,18,2.2),new THREE.MeshStandardMaterial({color:0xe5484d,roughness:.9}));
  yarnTail.rotation.x=Math.PI/2;yarnTail.position.set(-1.3,-.72,.5);yarnMesh.add(yarnTail);
  yarnMesh.position.y=.85;yarnMesh.visible=false;scene.add(yarnMesh);
  buildPigeons(m);
  buildCity(m);
  initWindDust();
  // nuages low-poly
  for (let i = 0; i < 9; i++) {
    const cloud = new THREE.Group();
    for (let j = 0; j < 4; j++) {
      const s = new THREE.Mesh(new THREE.IcosahedronGeometry(3.5 + Math.random() * 3, 0), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }));
      s.position.set(j * 4 - 6, Math.random() * 1.5, Math.random() * 3); s.scale.y = 0.55; cloud.add(s);
    }
    cloud.position.set((Math.random() - 0.5) * 260, 55 + Math.random() * 30, (Math.random() - 0.5) * 260);
    cloud.name = 'cloud'; scene.add(cloud); animated.clouds.push(cloud);
  }
  // laser + traceur
  laserMesh = new THREE.Mesh(new THREE.SphereGeometry(0.55, 10, 10), new THREE.MeshBasicMaterial({ color: 0xff2222 }));
  laserMesh.visible = false; scene.add(laserMesh);
  const lg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
  tracer = new THREE.Line(lg, new THREE.LineBasicMaterial({ color: 0xffe27a, transparent: true, opacity: 0.95 }));
  tracer.visible = false; scene.add(tracer);
}


const pigeons=[];
function makePigeon(m){
 const g=new THREE.Group();
 const body=new THREE.Mesh(new THREE.SphereGeometry(.62,9,7),m.pigeon);body.scale.set(1.25,.92,.82);body.position.y=.62;body.castShadow=true;g.add(body);
 const neck=new THREE.Mesh(new THREE.SphereGeometry(.34,8,6),m.pigeonNeck);neck.position.set(.58,.92,0);g.add(neck);
 const head=new THREE.Group();head.position.set(.78,1.12,0);
 const skull=new THREE.Mesh(new THREE.SphereGeometry(.34,8,7),m.pigeon);skull.castShadow=true;head.add(skull);
 const beak=new THREE.Mesh(new THREE.ConeGeometry(.14,.42,5),m.pink);beak.rotation.z=-Math.PI/2;beak.position.x=.42;head.add(beak);
 for(const sd of[-1,1]){const eye=new THREE.Mesh(new THREE.SphereGeometry(.07,6,5),m.red);eye.position.set(.24,.1,sd*.27);head.add(eye);}
 g.add(head);
 const tail=box(1.05,.14,.62,m.pigeonDark,-.82,.55,0);tail.rotation.z=.28;g.add(tail);
 const wings=[];
 for(const sd of[-1,1]){const pivot=new THREE.Group();pivot.position.set(.05,.88,sd*.42);
  const wing=box(1.35,.12,1.55,m.pigeonDark,-.12,0,sd*.78);wing.rotation.y=sd*.12;pivot.add(wing);g.add(pivot);wings.push(pivot);}
 for(const sd of[-1,1])g.add(box(.12,.48,.12,m.red,.12,.24,sd*.24));
 return {group:g,head,wings};
}
function buildPigeons(m){
 m.pigeon=new THREE.MeshStandardMaterial({color:0x9aa7b4,roughness:.9,flatShading:true});
 m.pigeonDark=new THREE.MeshStandardMaterial({color:0x5f6d7c,roughness:.92,flatShading:true});
 m.pigeonNeck=new THREE.MeshStandardMaterial({color:0x3f8f7a,roughness:.55,metalness:.18,flatShading:true});
 const perches=[[-42,2.75,-50],[-35,2.75,-58],[18,2.75,-59],[42,2.75,-42],[43,2.75,18],[43,2.75,48],[-43,2.75,42],[-43,2.75,-18],[-24,10.2,-52],[-10,10.2,-52],[30,17.2,-46],[-34,8.15,34],[34,8.15,40],[37,8.15,-35]];
 perches.forEach((pos,i)=>{const made=makePigeon(m);made.group.position.set(...pos);made.group.rotation.y=i*1.37;scene.add(made.group);
  pigeons.push({...made,home:new THREE.Vector3(...pos),state:'perch',phase:Math.random()*9,flyT:0,delay:0,angle:Math.random()*6.28,radius:24+Math.random()*22,height:24+Math.random()*13,from:new THREE.Vector3()});});
}
function scatterPigeons(x,z){
 // Appelé uniquement sur un coup réel validé/diffusé par le serveur (lastShot).
 for(const p of pigeons){const d=Math.hypot(p.group.position.x-x,p.group.position.z-z);
  if(p.state==='perch'){if(!scatterPigeons.fluttered){scatterPigeons.fluttered=true;setTimeout(()=>scatterPigeons.fluttered=false,900);wingFlutter(x,z);}p.state='takeoff';p.delay=.03+Math.min(.65,d*.006)+Math.random()*.22;p.flyT=0;p.from.copy(p.group.position);}}
}
function updatePigeons(dt,t){
 for(const p of pigeons){
  if(p.state==='perch'){
   p.head.position.x=.78+Math.max(0,Math.sin(t*5.2+p.phase))*.22;
   p.head.rotation.z=-Math.max(0,Math.sin(t*5.2+p.phase))*.55;
   p.wings[0].rotation.x=.12;p.wings[1].rotation.x=-.12;
   p.group.position.y=p.home.y+Math.sin(t*2+p.phase)*.025;
  }else{
   if(p.delay>0){p.delay-=dt;continue;}
   p.flyT+=dt;p.angle+=dt*(.55+p.radius*.004);
   const flap=Math.sin(t*24+p.phase)*1.05;
   p.wings[0].rotation.x=flap;p.wings[1].rotation.x=-flap;
   p.head.position.x=.78;p.head.rotation.z=0;
   if(p.flyT<1.15){const u=p.flyT/1.15,e=1-Math.pow(1-u,3);
    p.group.position.lerpVectors(p.from,new THREE.Vector3(Math.cos(p.angle)*p.radius,p.height,Math.sin(p.angle)*p.radius),e);
   }else if(p.flyT<5.4){
    p.group.position.set(Math.cos(p.angle)*p.radius,p.height+Math.sin(t*1.7+p.phase)*1.4,Math.sin(p.angle)*p.radius);
    p.group.rotation.y=-p.angle;
   }else if(p.flyT<7.2){const u=(p.flyT-5.4)/1.8,e=u*u*(3-2*u);
    const orbit=new THREE.Vector3(Math.cos(p.angle)*p.radius,p.height,Math.sin(p.angle)*p.radius);
    p.group.position.lerpVectors(orbit,p.home,e);p.group.rotation.y+=dt*2;
   }else{p.state='perch';p.group.position.copy(p.home);p.wings[0].rotation.x=.12;p.wings[1].rotation.x=-.12;}
  }
 }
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
  for (let i = 0; i < 6; i++) { const st = box(0.2, 0.46, 1.72, m.stripe, -0.92 + i * 0.36, 1.94-Math.abs(i-2.5)*.05, 0); st.rotation.z = 0.28; g.add(st); }
  const saddle=new THREE.Mesh(new THREE.SphereGeometry(1.02,10,7),m.stripe);saddle.scale.set(1.18,.48,.82);saddle.position.set(-.18,1.78,0);g.add(saddle);
  const belly=new THREE.Mesh(new THREE.SphereGeometry(.92,10,7),m.catLight);belly.scale.set(1.22,.58,.78);belly.position.set(.08,.68,0);g.add(belly);
  const head = new THREE.Group(); head.position.set(1.55, 1.75, 0);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.88, 10, 8), m.cat); skull.castShadow = true; head.add(skull);
  const ears = [];
  for (const s of [-1, 1]) {
    const earPivot = new THREE.Group(); earPivot.position.set(-0.18, 0.58, s * 0.48);
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.9, 4), m.cat);
    ear.position.y = 0.34; ear.castShadow = true; earPivot.add(ear);
    const inner = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.52, 4), m.pink);
    inner.position.set(0.13, 0.3, 0); earPivot.add(inner);
    earPivot.rotation.x = s * 0.22; head.add(earPivot); ears.push({ pivot: earPivot, side: s });
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.17, 8, 7), m.eye);
    eye.scale.set(.55,1,.82); eye.position.set(0.79, 0.18, s * 0.34); eye.name='eye'; head.add(eye);
    const pupil=box(.05,.25,.07,m.dark,.9,.18,s*.34);head.add(pupil);
    const glint=new THREE.Mesh(new THREE.SphereGeometry(.045,5,5),new THREE.MeshBasicMaterial({color:0xffffff}));glint.position.set(.9,.29,s*.29);head.add(glint);
    for(let wi=0;wi<3;wi++){const pts=[new THREE.Vector3(.82,-.18-wi*.11,s*.28),new THREE.Vector3(1.45,-.08-wi*.2,s*(.92+wi*.1))];const wh=new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:0xffffff,transparent:true,opacity:.82}));head.add(wh);}
  }
  const chest=new THREE.Mesh(new THREE.SphereGeometry(.78,10,8),m.catLight);chest.scale.set(.78,1.02,.88);chest.position.set(1.1,.92,0);g.add(chest);
  const chestTuft=new THREE.Mesh(new THREE.ConeGeometry(.48,.95,7),m.catLight);chestTuft.rotation.z=Math.PI;chestTuft.position.set(1.28,.48,0);g.add(chestTuft);
  for(const s of[-1,1]){const cheek=new THREE.Mesh(new THREE.ConeGeometry(.34,.82,6),m.cat);cheek.name='detail';cheek.rotation.x=s*1.25;cheek.position.set(.18,-.34,s*.82);head.add(cheek);
    for(let hi=0;hi<3;hi++){const hs=box(.42,.09,.12,m.stripe,.22-hi*.2,.72-hi*.08,s*(.18+hi*.18));hs.rotation.y=s*.35;head.add(hs);}}
  const muzzle = new THREE.Mesh(new THREE.SphereGeometry(0.46, 8, 6), m.catLight);
  muzzle.scale.set(0.8, 0.7, 1.05); muzzle.position.set(0.68, -0.28, 0); head.add(muzzle);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.22, 4), m.pink);
  nose.rotation.z = -Math.PI / 2; nose.position.set(1.05, -0.12, 0); head.add(nose);
  const mouth = box(0.08, 0.16, 0.34, m.dark, 0.98, -0.48, 0); mouth.scale.y = 0.25; head.add(mouth);
  g.add(head);
  const legs = [];
  for (const [x, z] of [[0.85, 0.58], [0.85, -0.58], [-0.9, 0.58], [-0.9, -0.58]]) {
    const hip = new THREE.Group(); hip.position.set(x, 1.02, z);
    const upper = box(0.46, 0.72, 0.46, m.cat, 0, -0.3, 0);
    const knee = new THREE.Group(); knee.position.set(0, -0.62, 0);
    const lower = box(0.34, 0.62, 0.34, m.cat, 0, -0.25, 0);
    const legBand = box(0.4, 0.16, 0.4, m.stripe, 0, -0.08, 0);
    const paw = box(0.64, 0.26, 0.44, m.catLight, 0.13, -0.58, 0);
    knee.add(lower, legBand, paw); hip.add(upper, knee); g.add(hip);
    legs.push({ hip, knee, front: x > 0, side: Math.sign(z) });
  }
  const tail = new THREE.Group(); tail.position.set(-1.45, 1.45, 0);
  let parent = tail; const tailSegs = [];
  for (let i = 0; i < 5; i++) {
    const seg = new THREE.Group(); seg.position.set(i === 0 ? 0 : -0.46, i === 0 ? 0 : 0.24, 0);
    const mesh = box(0.62, 0.34, 0.34, i >= 4 ? m.catLight : (i % 2 ? m.stripe : m.cat), -0.24, 0.12, 0); mesh.rotation.z = 0.45;
    seg.add(mesh); parent.add(seg); parent = seg; tailSegs.push(seg);
  }
  g.add(tail);
  const gun = makeGun(); gun.position.set(1.35, 1.15, -1.05); g.add(gun);
  const hit = new THREE.Mesh(new THREE.SphereGeometry(1.9, 6, 6), new THREE.MeshBasicMaterial({ visible: false }));
  hit.position.y = 1.3; hit.name = 'hit'; g.add(hit);
  const shadowTex=canvasTex(128,128,(gg)=>{const rg=gg.createRadialGradient(64,64,4,64,64,62);rg.addColorStop(0,'rgba(24,14,8,.94)');rg.addColorStop(.5,'rgba(24,14,8,.58)');rg.addColorStop(.82,'rgba(24,14,8,.2)');rg.addColorStop(1,'rgba(24,14,8,0)');gg.fillStyle=rg;gg.fillRect(0,0,128,128);});
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(1.95, 22), new THREE.MeshBasicMaterial({ map:shadowTex, transparent: true, opacity: 0.82, depthWrite:false }));
  shadow.rotation.x = -Math.PI / 2; shadow.position.set(-.34,0.045,.22); shadow.scale.set(1.42,.9,1); shadow.name = 'blobShadow'; shadow.renderOrder=2; g.add(shadow);
  const eyes=[];head.traverse(o=>{if(o.name==='eye')eyes.push(o);});
  const detailParts=[];g.traverse(o=>{if(o.isLine||o.name==='eye'||o.name==='detail')detailParts.push(o);});
  // Matériaux clonés par chat : le mien peut devenir semi-transparent en visée
  // sans rendre les 24 autres transparents (matériaux partagés sinon).
  const fadeMats=[]; const cloned=new Map();
  g.traverse((o)=>{
    if((!o.isMesh&&!o.isLine)||!o.material||o.name==='hit'||o.name==='blobShadow')return;
    let inGun=false; for(let a=o;a;a=a.parent) if(a===gun) inGun=true;
    const key=o.material.uuid+(inGun?':gun':'');
    if(!cloned.has(key)){const mat=o.material.clone();cloned.set(key,mat);
      fadeMats.push({mat,gun:inGun,baseOpacity:mat.opacity??1,baseTransparent:!!mat.transparent,baseDepthWrite:mat.depthWrite!==false});}
    o.material=cloned.get(key);
  });
  return { group: g, head, legs, tailSegs, gun, hit, body, eyes, chest, ears, mouth, fadeMats, detailParts, blobShadow:shadow, bodyOwnMat: body.material };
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

function initParticles(){
 const N=420,pos=new Float32Array(N*3),col=new Float32Array(N*3);
 const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.BufferAttribute(pos,3));geo.setAttribute('color',new THREE.BufferAttribute(col,3));
 particles=new THREE.Points(geo,new THREE.PointsMaterial({size:.2,map:softDotTexture(),vertexColors:true,transparent:true,opacity:.88,depthWrite:false}));
 particles.frustumCulled=false;scene.add(particles);
 particleData=Array.from({length:N},()=>({life:0,x:0,y:-10,z:0,vx:0,vy:0,vz:0,g:0}));
}
let particleCursor=0;
function burst(x,y,z,color,n=18,speed=4,up=3,life=.7){
 if(!particles)return;const c=new THREE.Color(color),pos=particles.geometry.attributes.position,col=particles.geometry.attributes.color;
 for(let j=0;j<n;j++){const i=particleCursor++%particleData.length,d=particleData[i],a=Math.random()*Math.PI*2,r=Math.random()*speed;
  Object.assign(d,{life:life*(.55+Math.random()*.7),x,y,z,vx:Math.cos(a)*r,vy:up*Math.random(),vz:Math.sin(a)*r,g:-5.5});
  pos.setXYZ(i,x,y,z);col.setXYZ(i,c.r,c.g,c.b);}
 pos.needsUpdate=true;col.needsUpdate=true;
}
function updateParticles(dt){
 if(!particles)return;const pos=particles.geometry.attributes.position;let any=false;
 particleData.forEach((d,i)=>{if(d.life<=0)return;any=true;d.life-=dt;d.vy+=d.g*dt;d.x+=d.vx*dt;d.y=Math.max(.12,d.y+d.vy*dt);d.z+=d.vz*dt;pos.setXYZ(i,d.x,d.y,d.z);if(d.life<=0)pos.setY(i,-10);});
 if(any)pos.needsUpdate=true;
}
function init3D() {
  if (glReady) { resize(); return; }
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, innerWidth < 700 ? 1.5 : 2));
    renderer.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); reportError('webgl', 'context lost'); toast('Affichage 3D interrompu, recharge la page 🙏'); });
    renderer.domElement.addEventListener('webglcontextrestored', () => { resize(); toast('Affichage 3D restauré 🐱'); });
    // Pipeline rendu pré-qualité (celui vérifié en prod) : pas d'ACES, colorSpace par défaut.
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    $('#gl').appendChild(renderer.domElement);
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(66, 1, 0.1, 420);
    camera.position.set(0, 9, -16); camera.lookAt(0, 1.5, 0); camSnap = true;
    clock = new THREE.Clock();
    buildEnvironment();
    targetRing = new THREE.Mesh(new THREE.TorusGeometry(2.25, 0.1, 8, 36),
      new THREE.MeshBasicMaterial({ color: 0xffdf4d, transparent: true, opacity: 0.96, depthTest: false }));
    targetRing.rotation.x = Math.PI / 2; targetRing.position.y = 0.18;
    targetRing.renderOrder = 999; targetRing.visible = false; scene.add(targetRing);
    try { initParticles(); } catch (e) { reportError('particles', e); particles = null; }
    resize(); addEventListener('resize', resize);
    bindCameraDrag(renderer.domElement);
    glReady = true; // seulement après succès complet : un échec reste réessayable
    renderer.setAnimationLoop(frame);
    if (DEBUG) $('#debug')?.classList.remove('hidden');
  } catch (e) {
    reportError('init3D', e);
    glReady = false;
    try { renderer?.domElement?.remove(); } catch { /* ignore */ }
    renderer = scene = camera = null;
    toast('La 3D n’a pas démarré, recharge la page 🙏');
  }
}
function nextQualityLevel(level, fps, goodWindows) {
  if (fps < 42 && level < 2) return { level: level + 1, goodWindows: 0 };
  if (fps > 57 && level > 0) {
    const good = goodWindows + 1;
    return good >= 2 ? { level: level - 1, goodWindows: 0 } : { level, goodWindows: good };
  }
  return { level, goodWindows: 0 };
}
function applyQuality() {
  if (!renderer) return;
  const cap = innerWidth < 700 ? 1.5 : 2;
  const ratios = [Math.min(devicePixelRatio || 1, cap), 1.15, 0.85];
  renderer.setPixelRatio(ratios[qualityLevel]);
  if (sunLight) sunLight.castShadow = qualityLevel < 2;
  if (particles) particles.visible = qualityLevel < 2;
  if (windDust) { windDust.visible = qualityLevel < 2; windDust.geometry.setDrawRange(0, qualityLevel === 0 ? 300 : 150); }
  animated.cars.forEach((car) => { car.group.visible = qualityLevel < 2; });
  resize();
}
function resize() {
  if (!renderer) return;
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}

// ---------- contrôles ----------
const keys = {}; let joy = { x: 0, y: 0 }, lastSent = { x: 0, y: 0 };
// Mapping écran -> serveur (x, y) = monde 3D (X, Z), relatif à la caméra.
// Caméra derrière le chat, regardant F = (sin yaw, cos yaw) en (X, Z).
// Haut joystick (iy = -1) = +F : s'éloigner de la caméra.
// Droite écran R = F × haut(0,1,0) = (-cos yaw, sin yaw) en (X, Z).
// (L'ancien R = (cos yaw, -sin yaw) était exactement la gauche : inversé.)
function cameraRelativeInput(ix, iy, yaw) {
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const rx = -fz, rz = fx;
  let x = fx * -iy + rx * ix, y = fz * -iy + rz * ix;
  const len = Math.hypot(x, y); if (len > 1) { x /= len; y /= len; }
  return { x, y };
}
function sendInput() {
  if (!state || state.phase !== 'playing') return;
  let ix = joy.x, iy = joy.y;
  if (keys.ArrowLeft || keys.q || keys.a) ix -= 1;
  if (keys.ArrowRight || keys.d) ix += 1;
  if (keys.ArrowUp || keys.z || keys.w) iy -= 1;
  if (keys.ArrowDown || keys.s) iy += 1;
  const { x, y } = cameraRelativeInput(ix, iy, camYaw);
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
  if (on) ensureAudio(true);
  aiming = on;
  $('#scope').classList.toggle('hidden', !on);
  $('#btn-aim').classList.toggle('on', on);
}
$('#btn-aim').addEventListener('click', () => { aimToggle = !aimToggle; setAim(aimToggle); });
async function doClientAction(action) {
  ensureAudio(true);
  if (action === 'sauter') { const mine = [...catMeshes.values()].find((c) => c.mine); if (mine) {mine.jumpAnim = 0.8;burst(mine.group.position.x,.25,mine.group.position.z,0xd8c9a8,12,2.4,1.8,.55);} tone(300,.18,'sine',.05,260); }
  if(action==='miaou')meow(); if(action==='manger')tone(180,.22,'triangle',.06,80);
  const res = await emit('action', { action });
  if (res?.feedback) toast(res.feedback);
}
document.querySelectorAll('[data-action]').forEach((b) => b.addEventListener('click', () => doClientAction(b.dataset.action)));
$('#btn-shoot').addEventListener('click', shoot);

let audioCtx = null, ambienceStarted = false;
function spatialMix(dx,dz,yaw){
  const dist=Math.hypot(dx,dz),inv=dist>0?1/dist:0;
  const rx=-Math.cos(yaw),rz=Math.sin(yaw),fx=Math.sin(yaw),fz=Math.cos(yaw);
  const pan=THREE.MathUtils.clamp((dx*inv)*rx+(dz*inv)*rz,-.92,.92);
  const behind=(dx*inv)*fx+(dz*inv)*fz<0?.72:1;
  return {dist,pan,gain:behind/(1+dist/17),cutoff:520+3600*Math.exp(-dist/40)};
}
function spatialDestination(x,z){
  const mine=[...catMeshes.values()].find((c)=>c.mine);
  const origin=mine?mine.group.position:(camera?camera.position:{x:0,z:0});
  const mix=spatialMix(x-origin.x,z-origin.z,camYaw);
  const input=audioCtx.createGain();input.gain.value=mix.gain;
  const filter=audioCtx.createBiquadFilter();filter.type='lowpass';filter.frequency.value=mix.cutoff;
  input.connect(filter);
  if(audioCtx.createStereoPanner){const panner=audioCtx.createStereoPanner();panner.pan.value=mix.pan;filter.connect(panner).connect(audioCtx.destination);}
  else filter.connect(audioCtx.destination);
  return input;
}
function vibrate(pattern) { try { navigator.vibrate?.(pattern); } catch { /* non supporté */ } }
function ensureAudio(fromGesture = false) {
  try {
    if (!audioCtx && !fromGesture) return null;
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    if (fromGesture) startAmbience();
    return audioCtx;
  } catch { return null; }
}
function startAmbience() {
  if (!audioCtx || ambienceStarted) return;
  try {
    ambienceStarted = true;
    const ctx = audioCtx, master = ctx.createGain(); master.gain.value = 0.5; master.connect(ctx.destination);
    // Vent de toit : bruit filtré lent, très bas.
    const len = ctx.sampleRate * 3, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    let last = 0; for (let i = 0; i < len; i++) { last = last * 0.985 + (Math.random() * 2 - 1) * 0.06; d[i] = last; }
    const wind = ctx.createBufferSource(); wind.buffer = buf; wind.loop = true;
    const windFilter = ctx.createBiquadFilter(); windFilter.type = 'bandpass'; windFilter.frequency.value = 430; windFilter.Q.value = 0.55;
    const windGain = ctx.createGain(); windGain.gain.value = 0.035;
    const windLfo = ctx.createOscillator(); windLfo.frequency.value = 0.07;
    const windLfoGain = ctx.createGain(); windLfoGain.gain.value = 0.016;
    windLfo.connect(windLfoGain).connect(windGain.gain);
    wind.connect(windFilter).connect(windGain).connect(master); wind.start(); windLfo.start();
    // Ville lointaine : rumeur de trafic très filtrée, respiration lente.
    const citySrc = ctx.createBufferSource(); citySrc.buffer = buf; citySrc.loop = true; citySrc.playbackRate.value = 0.37;
    const cityFilter = ctx.createBiquadFilter(); cityFilter.type = 'lowpass'; cityFilter.frequency.value = 230;
    const cityGain = ctx.createGain(); cityGain.gain.value = 0.02;
    const cityLfo = ctx.createOscillator(); cityLfo.frequency.value = 0.045;
    const cityLfoGain = ctx.createGain(); cityLfoGain.gain.value = 0.009;
    cityLfo.connect(cityLfoGain).connect(cityGain.gain);
    citySrc.connect(cityFilter).connect(cityGain).connect(master); citySrc.start(); cityLfo.start();
    scheduleCitySounds();
    // Ronronnement : fondamentale grave pulsée ~24 Hz, volume bas.
    const purr = ctx.createOscillator(); purr.type = 'triangle'; purr.frequency.value = 54;
    const purrFilter = ctx.createBiquadFilter(); purrFilter.type = 'lowpass'; purrFilter.frequency.value = 190;
    const purrGain = ctx.createGain(); purrGain.gain.value = 0.012;
    const purrLfo = ctx.createOscillator(); purrLfo.frequency.value = 24;
    const purrLfoGain = ctx.createGain(); purrLfoGain.gain.value = 0.009;
    purrLfo.connect(purrLfoGain).connect(purrGain.gain);
    purr.connect(purrFilter).connect(purrGain).connect(master); purr.start(); purrLfo.start();
  } catch { ambienceStarted = false; }
}
function bang(x=null,z=null) {
  try {
    if (!ensureAudio()) return;
    const t = audioCtx.currentTime, buf = audioCtx.createBuffer(1, 5000, 44100), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 2.4);
    const src = audioCtx.createBufferSource(); src.buffer = buf;
    const f = audioCtx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1600;
    const g = audioCtx.createGain(); g.gain.value = 0.5;
    src.connect(f).connect(g).connect(x===null?audioCtx.destination:spatialDestination(x,z)); src.start(t);
  } catch { /* audio optionnel */ }
}
function tone(freq,dur=.16,type='sine',gain=.12,slide=0,spatial=null){try{if(!ensureAudio())return;const t=audioCtx.currentTime,o=audioCtx.createOscillator(),g=audioCtx.createGain();o.type=type;o.frequency.setValueAtTime(freq,t);if(slide)o.frequency.exponentialRampToValueAtTime(Math.max(40,freq+slide),t+dur);g.gain.setValueAtTime(gain,t);g.gain.exponentialRampToValueAtTime(.001,t+dur);o.connect(g).connect(spatial?spatialDestination(spatial.x,spatial.z):audioCtx.destination);o.start(t);o.stop(t+dur+.02);}catch{}}
function meow(spatial=null){tone(620,.28,'sawtooth',.045,-260,spatial);setTimeout(()=>tone(520,.18,'sine',.07,-180,spatial),35);}
function cityBell(){
  try{ if(!audioCtx||audioCtx.state!=='running')return;
    const t=audioCtx.currentTime;
    const dest=audioCtx.createGain();dest.gain.value=.5;
    if(audioCtx.createStereoPanner){const pan=audioCtx.createStereoPanner();pan.pan.value=-.45;dest.connect(pan).connect(audioCtx.destination);}
    else dest.connect(audioCtx.destination);
    for(const [freq,g] of [[659,.028],[988,.014],[1318,.006]]){
      const o=audioCtx.createOscillator(),gn=audioCtx.createGain();
      o.type='sine';o.frequency.value=freq;
      gn.gain.setValueAtTime(g,t);gn.gain.exponentialRampToValueAtTime(.0004,t+2.8);
      o.connect(gn).connect(dest);o.start(t);o.stop(t+2.9);
    }
  }catch{/* audio optionnel */}
}
function pigeonCoo(){
  try{ if(!audioCtx||audioCtx.state!=='running'||!pigeons.length)return;
    const p=pigeons[Math.floor(Math.random()*pigeons.length)];
    const sp={x:p.group.position.x,z:p.group.position.z};
    tone(430,.22,'sine',.035,-90,sp);
    setTimeout(()=>tone(390,.3,'sine',.03,-70,sp),240);
  }catch{/* audio optionnel */}
}
function wingFlutter(x,z){
  try{ if(!ensureAudio())return;
    const t=audioCtx.currentTime,buf=audioCtx.createBuffer(1,22050,44100),d=buf.getChannelData(0);
    for(let i=0;i<d.length;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/d.length,1.4)*(.45+.55*Math.sin(i/900));
    const src=audioCtx.createBufferSource();src.buffer=buf;
    const f=audioCtx.createBiquadFilter();f.type='bandpass';f.frequency.value=900;f.Q.value=.7;
    const g=audioCtx.createGain();g.gain.value=.16;
    src.connect(f).connect(g).connect(spatialDestination(x,z));src.start(t);
  }catch{/* audio optionnel */}
}
let citySoundsScheduled=false;
function scheduleCitySounds(){
  if(citySoundsScheduled)return;citySoundsScheduled=true;
  const bellLoop=()=>{setTimeout(()=>{cityBell();bellLoop();},16000+Math.random()*22000);};
  const cooLoop=()=>{setTimeout(()=>{pigeonCoo();cooLoop();},7000+Math.random()*11000);};
  bellLoop();cooLoop();
}
function shootFeedback(msg) {
  toast(msg); vibrate([38, 28, 38]); tone(150, .12, 'square', .05, -60);
  for (const sel of ['#btn-shoot', '#crosshair']) {
    const el = $(sel); if (!el) continue;
    el.classList.remove('no-target'); void el.offsetWidth; el.classList.add('no-target');
    setTimeout(() => el.classList.remove('no-target'), 460);
  }
}
async function shoot() {
  if (!state || state.phase !== 'playing') return;
  ensureAudio(true);
  const me = state.me;
  if (me?.ghost) { shootFeedback('👻 Fantôme : tu ne peux plus tirer, miaule pour semer le chaos !'); return; }
  if ((me?.ammo ?? 0) < 1) { shootFeedback('🥛 Plus de balles ! Va manger à une gamelle turquoise.'); return; }
  if ((me?.shootCd ?? 0) > 0) { shootFeedback('⏳ Revolver en recharge…'); return; }
  if (!targetCatId) {
    shootFeedback('🎯 Aucun chat visé ! Approche le réticule d’un chat : il se surligne en jaune, puis Tire !');
    setAim(true); aimToggle = true; return;
  }
  // Aucun effet optimiste : bang, traceur, vibration et envol des pigeons
  // partent seulement sur lastShot diffusé après validation serveur de la cible.
  const res = await emit('shoot', { catId: targetCatId });
  if (!res.ok) shootFeedback(res.error.message);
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
      rec = { ...made, tx: W2X(c.x), tz: W2Z(c.y), dir: c.dir, action: null, ghost: false, mine: c.mine, phase: Math.random() * 9, speed: 0, gunFlashT: 0, jumpAnim: 0, aimFade: 1, snaps: [], anim: { sit: 0, sleep: 0, groom: 0, eat: 0, meow: 0, flee: 0 }, prevX: W2X(c.x), prevZ: W2Z(c.y) };
      rec.group.position.set(rec.tx, 0, rec.tz);
      if (c.mine) camSnap = true; // caméra posée derrière mon chat dès le spawn
      rec.hit.userData.catId = c.id;
      scene.add(rec.group); catMeshes.set(c.id, rec);
    }
    rec.tx = W2X(c.x); rec.tz = W2Z(c.y); rec.dir = c.dir;
    if(rec.seenAction&&c.action==='miaou'&&rec.action!=='miaou'&&!c.mine)meow({x:rec.tx,z:rec.tz});
    rec.seenAction=true; rec.action = c.action;
    // Interpolation réseau : snapshots horodatés, rendu légèrement en retard.
    const nowMs = performance.now();
    rec.snaps.push({ t: nowMs, x: rec.tx, z: rec.tz, dir: c.dir, vx: (c.vx || 0) / 10, vz: (c.vy || 0) / 10 });
    while (rec.snaps.length > 2 && rec.snaps[1].t < nowMs - 350) rec.snaps.shift();
    if (rec.snaps.length > 8) rec.snaps.splice(0, rec.snaps.length - 8);
    rec.ghost = c.ghost; rec.mine = c.mine; rec.jumpT = c.jumpT; rec.fleeing = c.fleeing; rec.lookT=c.lookT||0; rec.lookDir=c.lookDir||0; rec.social=c.social||null;
    if ((c.jumpT || 0) > (rec.jumpAnim || 0) + 0.05) rec.jumpAnim = c.jumpT;
    rec.group.traverse((o) => { if (o.isMesh && o.material && o.name !== 'hit') { o.material = o.material; } });
    rec.body.material = c.ghost ? ghostMat() : (rec.mine ? rec.bodyOwnMat : mats().cat);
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
  if (yarnMesh) {
    yarnMesh.visible = !!state.yarn;
    if (state.yarn) yarnMesh.position.set(W2X(state.yarn.x), 0.85, W2Z(state.yarn.y));
  }
  if (laserMesh) {
    laserMesh.visible = !!state.laser;
    if (state.laser) laserMesh.position.set(W2X(state.laser.x), 0.5, W2Z(state.laser.y));
  }
  const decisiveMoment=[...(state.moments||[])].reverse().find((m)=>m.type==='accuse-ok'||m.type==='accuse-ko');
  if(decisiveMoment&&state.phase==='playing'){
    const mk=`${decisiveMoment.t}-${decisiveMoment.type}-${decisiveMoment.text}`;
    if(mk!==lastMomentKey){lastMomentKey=mk;triggerSlowmo(decisiveMoment.type==='accuse-ok'?'🎬 Accusation juste !':'🎬 Fausse accusation !');
      burst(W2X(decisiveMoment.x),2,W2Z(decisiveMoment.y),decisiveMoment.type==='accuse-ok'?0xffdf4d:0xff6b6b,30,5,4,.9);}
  }
  // coup de feu distant : traceur + son
  if (state.lastShot) {
    const key = `${state.lastShot.t}-${state.lastShot.shooter}-${state.lastShot.tx}`;
    if (key !== lastShotKey) {
      lastShotKey = key; bang(W2X(state.lastShot.x),W2Z(state.lastShot.y)); tracerT = 0.14; camShake=Math.max(camShake,.34);
      triggerSlowmo(state.lastShot.outcome==='agent-eliminated'?'🎬 Agent démasqué !':state.lastShot.outcome==='false-target'?'🎬 Fausse cible !':'🎬 Tir décisif !');
      if (state.lastShot.shooterId === myId) {
        vibrate(35);
        const mineRec = [...catMeshes.values()].find((c) => c.mine);
        if (mineRec) { mineRec.gun.visible = true; mineRec.gunFlashT = 0.12; const fl = mineRec.gun.getObjectByName('flash'); if (fl) fl.visible = true; }
      }
      const a = new THREE.Vector3(W2X(state.lastShot.x), 1.6, W2Z(state.lastShot.y));
      const b = new THREE.Vector3(W2X(state.lastShot.tx), 1.4, W2Z(state.lastShot.ty));
      tracer.geometry.setFromPoints([a, b]); tracer.visible = true; burst(a.x,a.y,a.z,0xffd34d,16,2.8,2,.42); burst(b.x,b.y,b.z,0xff9d5c,24,4.6,3.4,.75); scatterPigeons(a.x, a.z);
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
  if (!state || state.phase !== 'playing' || !camera) { if (targetRing) targetRing.visible = false; return; }
  camera.updateMatrixWorld();
  const mine = [...catMeshes.values()].find((c) => c.mine);
  const forward = new THREE.Vector3(); camera.getWorldDirection(forward);
  // Aide visée généreuse : chat le plus proche du réticule dans un large cône
  // écran, pas besoin d'un alignement pixel-parfait au centre.
  const cone = aiming ? 0.36 : 0.24;
  let best = null, bestScore = Infinity;
  for (const [id, rec] of catMeshes) {
    if (rec.mine || rec.ghost) continue;
    const center = rec.group.position.clone(); center.y += 1.35;
    const toCat = center.clone().sub(camera.position);
    const worldDist = mine ? Math.hypot(rec.group.position.x - mine.group.position.x, rec.group.position.z - mine.group.position.z) : toCat.length();
    if (worldDist > 62 || toCat.clone().normalize().dot(forward) < 0.3) continue;
    const ndc = center.project(camera);
    if (ndc.z < -1 || ndc.z > 1) continue;
    const dx = ndc.x * innerWidth / 2, dy = ndc.y * innerHeight / 2;
    const screenDist = Math.hypot(dx, dy) / Math.min(innerWidth, innerHeight);
    if (screenDist > cone) continue;
    const score = screenDist + worldDist * 0.0012;
    if (score < bestScore) { bestScore = score; best = { id, rec }; }
  }
  if (best) targetCatId = best.id;
  if (targetRing) {
    targetRing.visible = !!best;
    if (best) {
      targetRing.position.set(best.rec.group.position.x, 0.18, best.rec.group.position.z);
      const pulse = 1 + Math.sin(performance.now() / 130) * 0.09;
      targetRing.scale.set(pulse, pulse, 1);
    }
  }
  $('#crosshair').classList.toggle('locked', !!targetCatId);
  $('#target-label').classList.toggle('hidden', !targetCatId);
  if (targetCatId) $('#target-label').textContent = '🎯 Chat suspect surligné';
}

let frameErrors = 0, debugTick = 0;
function frame() {
  try { frameInner(); }
  catch (e) {
    if (++frameErrors <= 3) reportError('frame', e);
    try { renderer.render(scene, camera); } catch { /* contexte perdu */ }
  }
  if (DEBUG && ++debugTick % 30 === 0) updateDebug();
}
function updateDebug() {
  const d = $('#debug'); if (!d || !renderer) return;
  let objs = 0; scene?.traverse(() => objs++);
  const c = camera?.position;
  d.textContent = `🐱 debug · objets ${objs} · chats ${catMeshes.size} · canvas ${renderer.domElement.width}×${renderer.domElement.height} · cam ${c ? `${c.x.toFixed(1)},${c.y.toFixed(1)},${c.z.toFixed(1)}` : '-'} yaw ${camYaw.toFixed(2)} pitch ${camPitch.toFixed(2)} fov ${camera?.fov.toFixed(0)} · fps ${fpsEma.toFixed(0)} draw ${renderer.info.render.calls} tri ${Math.round(renderer.info.render.triangles/1000)}k inst ${animated.instanced.length} crépuscule ${Math.round(duskGlow*100)}% qualité ${qualityLevel} cible ${targetCatId || '-'} · err ${frameErrors}${lastError ? ' · ' + lastError : ''}`;
}
function frameInner() {
  const rawDt = Math.min(clock.getDelta(), 0.05);
  const dt = rawDt * timeScaleForSlowmo(slowmoUntil - performance.now());
  animTime += dt; const t = animTime;
  updateDusk();
  if(yarnMesh?.visible){yarnMesh.rotation.z-=dt*4.2;yarnMesh.rotation.x+=dt*1.7;}
  const nowFrameMs = performance.now();
  if (lastFrameMs) {
    const realDt = Math.max(1, nowFrameMs - lastFrameMs);
    fpsEma = fpsEma * 0.92 + (1000 / realDt) * 0.08;
    qualityTimer += realDt / 1000; qualityCooldown = Math.max(0, qualityCooldown - realDt / 1000);
    if (qualityTimer >= 2.5 && qualityCooldown <= 0) {
      qualityTimer = 0;
      const next = nextQualityLevel(qualityLevel, fpsEma, goodFpsWindows);
      goodFpsWindows = next.goodWindows;
      if (next.level !== qualityLevel) { qualityLevel = next.level; qualityCooldown = 5; applyQuality(); }
    }
  }
  lastFrameMs = nowFrameMs;
  // chats : interpolation réseau (snapshots) + animation articulée fondue
  const nowMs = performance.now();
  for (const rec of catMeshes.values()) {
    const p = rec.group.position;
    // Rendu à now-110 ms entre deux snapshots ; extrapolation bornée 80 ms.
    const renderT = nowMs - (rec.mine ? 45 : 110);
    let sx = rec.tx, sz = rec.tz, sdir = rec.dir;
    const snaps = rec.snaps || [];
    if (snaps.length) {
      let a = snaps[0], b = snaps[snaps.length - 1];
      for (let i = 0; i < snaps.length - 1; i++) if (snaps[i].t <= renderT && snaps[i + 1].t >= renderT) { a = snaps[i]; b = snaps[i + 1]; break; }
      if (renderT <= snaps[0].t) { sx = snaps[0].x; sz = snaps[0].z; sdir = snaps[0].dir; }
      else if (renderT >= b.t) {
        const extra = Math.min(0.08, (renderT - b.t) / 1000);
        sx = b.x + b.vx * extra; sz = b.z + b.vz * extra; sdir = b.dir;
      } else {
        const u = Math.max(0, Math.min(1, (renderT - a.t) / Math.max(1, b.t - a.t)));
        const e = u * u * (3 - 2 * u);
        sx = a.x + (b.x - a.x) * e; sz = a.z + (b.z - a.z) * e;
        let dd = b.dir - a.dir; while (dd > Math.PI) dd -= Math.PI * 2; while (dd < -Math.PI) dd += Math.PI * 2;
        sdir = a.dir + dd * e;
      }
    }
    const vx = dt > 0 ? (sx - rec.prevX) / dt : 0, vz = dt > 0 ? (sz - rec.prevZ) / dt : 0;
    rec.prevX = sx; rec.prevZ = sz;
    p.x = sx; p.z = sz;
    const instSpeed = Math.min(34, Math.hypot(vx, vz));
    rec.speed = THREE.MathUtils.lerp(rec.speed, instSpeed, 1 - Math.pow(0.002, dt));
    const targetRot = -sdir;
    let dr = targetRot - rec.group.rotation.y;
    while (dr > Math.PI) dr -= Math.PI * 2; while (dr < -Math.PI) dr += Math.PI * 2;
    rec.group.rotation.y += dr * Math.min(1, dt * 12);
    // Poids de poses fondus (assise/toilette/sommeil/manger/miaou/fuite).
    const moving = rec.speed > 2.2;
    const targets = {
      sleep: ['dormir','sieste'].includes(rec.action) ? 1 : 0,
      groom: ['toilette','duo-toilette'].includes(rec.action) ? 1 : 0,
      eat: rec.action === 'manger' ? 1 : rec.action === 'renifle' ? 0.82 : 0,
      meow: rec.action === 'miaou' ? 1 : 0,
      flee: (rec.fleeing || rec.action === 'pelote') ? 1 : 0,
      sit: (!moving && !['dormir','sieste','manger','renifle'].includes(rec.action)) ? 1 : 0,
    };
    for (const k of Object.keys(targets)) rec.anim[k] = THREE.MathUtils.lerp(rec.anim[k], targets[k], 1 - Math.pow(0.004, dt));
    const A = rec.anim;
    const run = Math.min(1, rec.speed / 17), walk = Math.min(1, rec.speed / 8);
    const gait = Math.max(walk, run);
    const freq = 7 + run * 8 + A.flee * 4;
    const phase = t * freq + rec.phase;
    const swing = Math.sin(phase) * (0.42 + run * 0.5) * gait;
    rec.legs.forEach((leg, i) => {
      const diag = (i === 0 || i === 3) ? 1 : -1;
      let hip = swing * diag;
      let knee = Math.max(0, Math.sin(phase + diag * 0.7)) * (0.55 + run * 0.75) * gait;
      if (!leg.front) { // assise/sommeil : pattes arrière pliées
        hip = THREE.MathUtils.lerp(hip, -1.05, Math.max(A.sit, A.sleep));
        knee = THREE.MathUtils.lerp(knee, 1.75, Math.max(A.sit, A.sleep));
      } else {
        hip = THREE.MathUtils.lerp(hip, 0.18, A.sit);
        knee = THREE.MathUtils.lerp(knee, 0.08, A.sit);
      }
      if (leg.front && leg.side > 0 && A.groom > 0.03) { // patte de toilette levée vers la tête
        hip = THREE.MathUtils.lerp(hip, -1.55 + Math.sin(t * 9 + rec.phase) * 0.22, A.groom);
        knee = THREE.MathUtils.lerp(knee, 2.15, A.groom);
      }
      leg.hip.rotation.z = hip;
      leg.knee.rotation.z = knee;
    });
    let bob = Math.abs(Math.sin(phase)) * (0.1 + run * 0.24) * gait;
    let pitch = A.sit * 0.34 + A.sleep * 0.08 - A.flee * 0.1;
    if (rec.jumpAnim > 0) {
      rec.jumpAnim = Math.max(0, rec.jumpAnim - dt);
      const jp = 1 - rec.jumpAnim / 0.8;
      bob += Math.sin(jp * Math.PI) * 3.4;
      pitch += Math.sin(jp * Math.PI) * -0.3;
      rec.legs.forEach((leg) => { leg.hip.rotation.z = leg.front ? -0.75 : 0.8; leg.knee.rotation.z = leg.front ? 1.15 : 0.45; });
    }
    rec.group.rotation.x = pitch;
    rec.group.scale.y = 1 - A.sleep * 0.3;
    rec.group.scale.x = 1 + A.flee * 0.09;
    p.y = bob - A.sit * 0.34 - A.sleep * 0.18 - (rec.mine && aiming ? 0.38 : 0);
    if(rec.blobShadow){const air=Math.max(0,bob);rec.blobShadow.position.y=.045-p.y/Math.max(.55,rec.group.scale.y);
      const contact=THREE.MathUtils.clamp(1-air*.13,.58,1.12)*(1+Math.max(A.sit,A.sleep)*.16);
      rec.blobShadow.scale.set(1.42*contact,.9*contact,1);rec.blobShadow.material.opacity=.82*THREE.MathUtils.clamp(1-air*.16,.45,1);}
    if (rec.mine && rec.fadeMats) {
      const fadeTarget = aiming ? 0.34 : 1;
      rec.aimFade = THREE.MathUtils.lerp(rec.aimFade ?? 1, fadeTarget, 1 - Math.pow(0.000001, dt));
      for (const f of rec.fadeMats) {
        const opacity = f.baseOpacity * (f.gun ? Math.max(0.78, rec.aimFade) : rec.aimFade);
        const transparent = rec.aimFade < 0.99 || f.baseTransparent;
        if (f.mat.transparent !== transparent) { f.mat.transparent = transparent; f.mat.needsUpdate = true; }
        f.mat.opacity = opacity;
        f.mat.depthWrite = rec.aimFade > 0.9 ? f.baseDepthWrite : false;
      }
    }
    // Tête : manger/toilette baissée, miaou levée, sommeil posée, regard vivant.
    const headPitch = -0.62 * A.eat + Math.sin(t * 8 + rec.phase) * 0.16 * A.eat
      - 0.38 * A.groom + Math.sin(t * 9 + rec.phase) * 0.13 * A.groom
      + 0.42 * A.meow - 0.48 * A.sleep + Math.sin(t * 2.1 + rec.phase) * 0.06 * (1 - gait);
    rec.head.rotation.z = THREE.MathUtils.lerp(rec.head.rotation.z, headPitch, 1 - Math.pow(0.001, dt));
    let lookYaw=0;
    if(rec.lookT>0&&!moving){let dd=(rec.lookDir||0)-sdir;while(dd>Math.PI)dd-=Math.PI*2;while(dd<-Math.PI)dd+=Math.PI*2;
      lookYaw=THREE.MathUtils.clamp(-dd,-1.15,1.15)*Math.min(1,rec.lookT*2.2);}
    rec.head.rotation.y = lookYaw + Math.sin(t * 1.35 + rec.phase) * 0.22 * A.sit * (lookYaw?0.2:1) + Math.sin(t * 7 + rec.phase) * 0.18 * A.groom;
    rec.head.position.y = 1.75 + A.sit * 0.28 - A.sleep * 0.52 + A.meow * 0.12;
    if (rec.mouth) rec.mouth.scale.y = 0.25 + A.meow * (0.9 + Math.sin(t * 16) * 0.35);
    const breathe = 1 + Math.sin(t * (A.sleep > 0.5 ? 1.7 : 3.1) + rec.phase) * (0.018 + A.sleep * 0.03);
    rec.body.scale.set(1.35 * breathe * (1 + A.flee * 0.08), 0.92 * (2 - breathe), 0.95);
    const blink = (A.sleep > 0.55 || Math.sin(t * 0.83 + rec.phase * 3) > 0.992) ? 0.1 : 1;
    rec.eyes?.forEach((e) => { e.scale.y = blink; });
    // Oreilles mobiles : pivotent, se plaquent en fuite, frémissent au repos.
    rec.ears?.forEach((ear, i) => {
      const twitch = Math.max(0, Math.sin(t * 11 + rec.phase + i * 2.4)) > 0.985 ? 0.35 : 0;
      ear.pivot.rotation.x = ear.side * (0.22 + A.sleep * 0.18) + Math.sin(t * 2.6 + rec.phase + i) * 0.07;
      ear.pivot.rotation.z = -A.flee * 0.95 - A.sleep * 0.25 + twitch + (rec.lookT>0?0.3:0); // oreilles dressées vers le bruit
    });
    // Queue riche 5 segments : onde, gonfle en fuite, s'enroule au sommeil.
    rec.tailSegs.forEach((seg, i) => {
      seg.rotation.y = Math.sin(t * (3.2 + A.flee * 7) + rec.phase + i * 0.72) * (0.3 + A.flee * 0.22);
      seg.rotation.z = Math.sin(t * 2.4 + rec.phase + i * 0.55) * 0.14 - A.sleep * 0.34 + A.meow * 0.12;
      const puff = 1 + A.flee * 0.55;
      seg.scale.set(1, puff, puff);
    });
    if (rec.fleeing && Math.random() < dt * 9) burst(p.x, 0.22, p.z, 0xd9c8a6, 2, 1.2, 1.2, 0.5);
    if (A.sleep > 0.7 && Math.random() < dt * 0.7) burst(p.x + 1.6, 2.4, p.z, 0xcfe8ff, 1, 0.25, 0.8, 1.1);
    if (rec.gunFlashT > 0) { rec.gunFlashT -= dt; if (rec.gunFlashT <= 0) { const fl = rec.gun.getObjectByName('flash'); if (fl) fl.visible = false; } }
    rec.gun.visible = (rec.mine && (aiming || rec.gunFlashT > 0)) || rec.gunFlashT > 0;
    if (rec.mine && aiming) rec.gun.rotation.z = -camPitch + 0.35;
  }
  lodTimer-=rawDt;
  if(lodTimer<=0&&camera){lodTimer=.25;const farLimit=qualityLevel>=2?38:58;
    const lodWorld=new THREE.Vector3();for(const obj of lodItems){obj.getWorldPosition(lodWorld);const d=camera.position.distanceTo(lodWorld);obj.visible=d<(qualityLevel>=2?obj.userData.lodMaxDist*.62:obj.userData.lodMaxDist);}
    for(const rec of catMeshes.values()){const showDetail=rec.mine||camera.position.distanceTo(rec.group.position)<farLimit;
      rec.detailParts?.forEach((o)=>{o.visible=showDetail;});}
  }
  updatePigeons(dt, t);
  updateCity(dt,t);
  updateWindDust(dt,t);
  bowlMeshes.forEach((b, i) => { const s2 = 1 + Math.sin(t * 3.2 + i) * 0.07; b.scale.set(s2, 1, s2); });
  for (const g of fishMeshes.values()) { g.rotation.y = t * 1.6; g.position.y = 3.4 + Math.sin(t * 2.6) * 0.35; }
  if (laserMesh?.visible) { const s = 1 + Math.sin(t * 18) * 0.35; laserMesh.scale.setScalar(s); if(Math.random()<dt*22)burst(laserMesh.position.x,.45,laserMesh.position.z,0xff3344,2,1.4,2.2,.45); }
  if (tracerT > 0) { tracerT -= dt; if (tracerT <= 0) tracer.visible = false; }
  animated.fans.forEach(o=>o.rotation.y+=dt*7);
  animated.clouds.forEach(o=>{o.position.x+=dt*.7;if(o.position.x>160)o.position.x=-160;});
  animated.beacons.forEach((o,i)=>o.visible=Math.sin(t*2.4+i)>0);
  /* guirlandes instanciées : scintillement via couleur des matériaux (updateDusk) */
  updateParticles(dt);
  // caméra troisième personne derrière mon chat
  const mine = [...catMeshes.values()].find((c) => c.mine);
  if (!Number.isFinite(camYaw)) camYaw = 0;
  if (!Number.isFinite(camPitch)) camPitch = 0.42;
  const focus = mine ? mine.group.position : new THREE.Vector3(0, 1.5, 0);
  const distCam = aiming ? 11.8 : 21.5; // reculé : mon chat ne remplit plus l'écran
  const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
  // Épaule décalée selon le champ horizontal : mon chat sort du centre même
  // en portrait mobile, sans disparaître complètement en paysage/desktop.
  const hHalfFov = Math.atan(Math.tan(THREE.MathUtils.degToRad(46 / 2)) * camera.aspect);
  const shoulder = aiming ? THREE.MathUtils.clamp(distCam * Math.tan(hHalfFov) * 0.78, 1.9, 4.4) : 0;
  const camTarget = new THREE.Vector3(
    focus.x - fx * Math.cos(camPitch) * distCam + fz * shoulder,
    Math.max(3, focus.y + 2.6 + Math.sin(camPitch) * distCam),
    focus.z - fz * Math.cos(camPitch) * distCam - fx * shoulder,
  );
  camTarget.x = THREE.MathUtils.clamp(camTarget.x, -58, 58);
  camTarget.z = THREE.MathUtils.clamp(camTarget.z, -73, 73);
  // Collision caméra douce avec cabine/château d'eau/props : on rapproche
  // le point visé le long du segment au lieu de traverser le décor.
  const collisionT=cameraCollisionT(focus,camTarget,cameraColliders);
  if(collisionT<1){const desiredY=camTarget.y;camTarget.lerpVectors(focus,camTarget,Math.max(.2,collisionT*.9));camTarget.y=Math.max(camTarget.y,Math.min(desiredY,focus.y+3.2));}
  if (camSnap && mine) { camera.position.copy(camTarget); camSnap = false; }
  const camK=1-Math.pow(aiming?0.000001:0.00008,dt);camera.position.lerp(camTarget,camK);
  if(camShake>0){camShake=Math.max(0,camShake-dt*1.8);camera.position.x+=(Math.random()-.5)*camShake*.55;camera.position.y+=(Math.random()-.5)*camShake*.4;}
  camera.position.y = Math.max(2.6, camera.position.y);
  if (aiming) {
    // Axe de visée parallèle à l'avant, décalé à l'épaule : le réticule ne
    // repasse pas sur mon propre chat (ancien lookAt vers le chat = centre masqué).
    camera.lookAt(camera.position.x + fx * 24, focus.y + 2.05 - camPitch * 3.4, camera.position.z + fz * 24);
  } else {
    camera.lookAt(focus.x + fx * 12, focus.y + 1.9 - camPitch * 3.2, focus.z + fz * 12);
  }
  const targetFov = aiming ? 46 : 66 + Math.min(6,(mine?.speed||0)*.4);
  if (Math.abs(camera.fov - targetFov) > 0.2) { camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, dt * 9); camera.updateProjectionMatrix(); }
  updateNearFade(focus);
  updateTarget();
  renderer.render(scene, camera);
}

// ---------- HUD / écrans ----------
function tutorialSteps(role){
  return [
    role==='thief'?'🕶️ Agent secret : vole 5 poissons dorés sans bouger comme un humain.':'🔫 Chasseur : repère le chat qui bouge comme un humain.',
    '🕹️ Joystick pour marcher, glisse l’écran pour tourner la caméra.',
    '🎯 Vise : le chat suspect se surligne en jaune, puis Tire. Fausse cible = éliminé !',
    '🥛 Gamelle turquoise = lait + balles. Laser rouge = tout le monde court !',
  ];
}
let tutorialTimer=null;
function maybeShowTutorial(){
  if(localStorage.getItem('chats-tutorial-seen')==='1')return;
  const boxEl=$('#tutorial'),textEl=$('#tutorial-text'),dotsEl=$('#tutorial-dots');
  if(!boxEl||!state?.me)return;
  const steps=tutorialSteps(state.me.role);let i=0;
  const renderStep=()=>{textEl.textContent=steps[i];dotsEl.textContent=steps.map((_,j)=>j===i?'●':'○').join(' ');};
  const finish=()=>{clearInterval(tutorialTimer);tutorialTimer=null;boxEl.classList.add('hidden');localStorage.setItem('chats-tutorial-seen','1');};
  boxEl.classList.remove('hidden');renderStep();
  $('#btn-tutorial-skip').onclick=finish;
  clearInterval(tutorialTimer);
  tutorialTimer=setInterval(()=>{i++;if(i>=steps.length)finish();else renderStep();},2500); // 4 étapes × 2,5 s = 10 s
}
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
function momentIcon(type){return {'shoot-ok':'🎯','shoot-ko':'💥','shoot-agent':'🕶️','accuse-ok':'👉','accuse-ko':'😱',steal:'🐟',laser:'🔴',ghost:'👻'}[type]||'🐾';}
function momentColor(type){return type.includes('ok')?'#0e7c7b':type.includes('ko')?'#e5484d':type==='steal'?'#d99a00':type==='laser'?'#ff3344':'#f59e42';}
function drawReplay(highlight=-1){
  const rc=$('#replay'),g=rc.getContext('2d');
  const grad=g.createLinearGradient(0,0,450,600);grad.addColorStop(0,'#c7bda9');grad.addColorStop(1,'#978d7c');
  g.fillStyle=grad;g.fillRect(0,0,450,600);
  g.strokeStyle='rgba(70,62,50,.35)';g.lineWidth=2;
  for(let x=0;x<=450;x+=45){g.beginPath();g.moveTo(x,0);g.lineTo(x,600);g.stroke();}
  for(let y=0;y<=600;y+=45){g.beginPath();g.moveTo(0,y);g.lineTo(450,y);g.stroke();}
  g.strokeStyle='#6d6252';g.lineWidth=14;g.strokeRect(7,7,436,586);
  g.fillStyle='rgba(14,124,123,.24)';
  for(const b of (state.bowls||[])){g.beginPath();g.arc(b.x/2,b.y/2,28,0,Math.PI*2);g.fill();}
  g.fillStyle='#0e7c7b';g.font='20px sans-serif';g.textAlign='center';
  for(const b of (state.bowls||[]))g.fillText('🥛',b.x/2,b.y/2+7);
  g.fillStyle='#7d8b99';
  for(const tb of state.tables){g.beginPath();g.arc(tb.x/2,tb.y/2,tb.r/2,0,Math.PI*2);g.fill();
    g.strokeStyle='rgba(255,255,255,.45)';g.lineWidth=3;g.stroke();}
  if(state.moments.length>1){g.strokeStyle='rgba(255,255,255,.85)';g.lineWidth=4;const dash=[9,8];g.setLineDash(dash);g.beginPath();
    state.moments.forEach((m,i)=>{if(i===0)g.moveTo(m.x/2,m.y/2);else g.lineTo(m.x/2,m.y/2);});g.stroke();g.setLineDash([]);}
  state.moments.forEach((m,i)=>{
    const active=i===highlight,r=active?24:16;
    if(active){g.fillStyle='rgba(255,223,77,.45)';g.beginPath();g.arc(m.x/2,m.y/2,34,0,Math.PI*2);g.fill();}
    g.fillStyle=momentColor(m.type);g.beginPath();g.arc(m.x/2,m.y/2,r,0,Math.PI*2);g.fill();
    g.strokeStyle='#fff';g.lineWidth=3;g.stroke();
    g.font=`${active?24:18}px sans-serif`;g.textAlign='center';g.fillText(momentIcon(m.type),m.x/2,m.y/2+(active?8:6));
    g.fillStyle='#263238';g.font='bold 13px sans-serif';g.fillText(`${i+1} · ${m.t}s`,m.x/2,m.y/2-r-7);
  });
  g.fillStyle='rgba(20,32,54,.88)';g.fillRect(0,552,450,48);
  g.fillStyle='#fff';g.font='bold 16px sans-serif';g.textAlign='center';
  const current=highlight>=0?state.moments[highlight]:null;
  g.fillText(current?`${momentIcon(current.type)} ${current.t}s — ${current.text}`.slice(0,52):'🎬 Parcours des moments suspects',225,582);
}
let replayAnim=null;
function playReplay(){
  if(!state?.moments?.length)return;
  cancelAnimationFrame(replayAnim);let i=0;const started=performance.now();
  const step=(now)=>{const idx=Math.min(state.moments.length-1,Math.floor((now-started)/850));
    if(idx!==i){i=idx;} drawReplay(idx);
    if(now-started<state.moments.length*850)replayAnim=requestAnimationFrame(step);else drawReplay(state.moments.length-1);};
  replayAnim=requestAnimationFrame(step);
}
function renderEnd() {
  const thievesWin = state.winner === 'thieves';
  $('#end-title').textContent = thievesWin ? '🕶️ Les agents secrets gagnent !' : '🔫 Les chasseurs gagnent !';
  $('#end-subtitle').textContent = state.banner || '';
  $('#reveal-list').innerHTML = state.players.map((p) => `<li><span>${p.role === 'thief' ? '🕶️' : '🔫'} ${escapeHtml(p.name)}${p.bot ? ' 🤖' : ''}</span><span class="tag">${p.role === 'thief' ? (p.caught ? 'agent éliminé' : 'agent secret') : (p.ghost ? 'chasseur éliminé' : 'chasseur')}</span></li>`).join('');
  $('#moments-list').innerHTML = state.moments.length ? state.moments.map((m,i) => `<li>${momentIcon(m.type)} <strong>${i+1} · ${m.t}s</strong> — ${escapeHtml(m.text)}</li>`).join('') : '<li>Aucun moment suspect… manche trop sage !</li>';
  drawReplay();
  $('#btn-replay-play').onclick=playReplay;
  $('#btn-replay-play').disabled=!state.moments.length;
  const isHost = state.hostId === myId;
  $('#btn-again').disabled = !(isHost || state.public);
  $('#btn-again').textContent = isHost || state.public ? 'Rejouer une manche' : "En attente de l'hôte…";
  $('#share-result').href = `https://wa.me/?text=${encodeURIComponent(`Chats du café 3D : ${thievesWin ? 'les agents secrets ont gagné 🕶️' : 'les chasseurs ont gagné 🔫'} Trouve le chat suspect : ${location.origin}/chats-du-cafe/`)}`;
}
function renderCurrent() {
  if (!state) return;
  if (state.phase === 'lobby') { show('lobby'); renderLobby(); }
  else if (state.phase === 'playing') { show('game'); renderGame(); }
  else if (state.phase === 'ended') { show('end'); renderEnd(); }
}
socket.on('state', (s) => {
  const ghostNow = !!s.me?.ghost;
  if (prevGhost === false && ghostNow) vibrate([70, 45, 110]);
  if (s.phase === 'playing') prevGhost = ghostNow;
  state = s;
  publicDeadlineLocal = s.autoStartAt ? Date.now() + (s.autoStartAt - (s.now || Date.now())) : null;
  if (s.phase !== lastPhase) {
    lastPhase = s.phase;
    if (s.phase === 'playing' && s.me) { maybeShowTutorial();
      const mine = s.cats.find((c) => c.mine);
      if (mine) camYaw = Math.atan2(Math.cos(mine.dir), Math.sin(mine.dir));
      toast(s.me.role === 'thief' ? '🕶️ Agent secret : vole 5 poissons, fonds-toi dans la foule !' : '🔫 Chasseur : vise le chat suspect, fausse cible = éliminé !');
    }
  }
  renderCurrent();
});
socket.on('connect', () => {
  if (currentRoom) {
    emit('room:join', { code: currentRoom.code, name: savedName || 'Chat', token: currentRoom.token })
      .then((r) => { if (r.ok) enterRoom(r); });
  } else if (codeFromUrl && !state) {
    const token = localStorage.getItem(`chats-token-${codeFromUrl}`);
    if (token) emit('room:join', { code: codeFromUrl, name: savedName || 'Chat', token }).then((r) => { if (r.ok) enterRoom(r); });
  }
});
show('home');
refreshPublicStatus();
