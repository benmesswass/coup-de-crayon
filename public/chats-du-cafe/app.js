'use strict';
/* Chats du café — client mobile. Canvas 2D, joystick tactile, boutons d'action.
   Tous les chats sont dessinés à l'identique : seul TON chat a une petite patte dessous. */
(function () {
  const $ = (s) => document.querySelector(s);
  const socket = io('/chats-du-cafe', { transports: ['websocket', 'polling'] });
  let state = null;
  let myId = null;
  let selectedCatId = null;
  let lastPhase = null;

  const screens = { home: $('#screen-home'), lobby: $('#screen-lobby'), game: $('#screen-game'), end: $('#screen-end') };
  function show(name) {
    for (const [k, el] of Object.entries(screens)) el.classList.toggle('hidden', k !== name);
  }
  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg; el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }
  function emit(event, payload) {
    return new Promise((resolve) => socket.emit(event, payload || {}, resolve));
  }
  function inviteUrl(code) {
    return `${location.origin}/chats-du-cafe/?code=${code}`;
  }

  // ---------- accueil / salon ----------
  const savedName = localStorage.getItem('chats-name') || '';
  $('#name').value = savedName;
  const params = new URLSearchParams(location.search);
  const codeFromUrl = (params.get('code') || '').toUpperCase();
  if (codeFromUrl) $('#join-code').value = codeFromUrl;

  function myName() {
    const n = $('#name').value.trim();
    if (n) localStorage.setItem('chats-name', n);
    return n;
  }
  async function create() {
    const res = await emit('room:create', { name: myName() });
    if (!res.ok) return homeError(res.error.message);
    enterRoom(res);
  }
  async function join() {
    const code = $('#join-code').value.trim().toUpperCase();
    const token = localStorage.getItem(`chats-token-${code}`) || undefined;
    const res = await emit('room:join', { code, name: myName(), token });
    if (!res.ok) return homeError(res.error.message);
    enterRoom(res);
  }
  function homeError(msg) { $('#home-error').textContent = msg; }
  function enterRoom(res) {
    myId = res.playerId;
    localStorage.setItem(`chats-token-${res.code}`, res.token);
    history.replaceState(null, '', `/chats-du-cafe/?code=${res.code}`);
    homeError('');
    // Le serveur diffuse l'état avant l'ack de création/join : le premier rendu
    // a donc pu se faire avec myId=null (bouton hôte désactivé). Re-rendre
    // maintenant que l'identité est connue.
    if (state && state.code === res.code) renderCurrent();
  }
  $('#btn-create').addEventListener('click', create);
  $('#btn-join').addEventListener('click', join);
  $('#btn-leave').addEventListener('click', async () => {
    await emit('room:leave');
    state = null; myId = null; show('home');
    history.replaceState(null, '', '/chats-du-cafe/');
  });
  $('#btn-copy').addEventListener('click', async () => {
    if (!state) return;
    try { await navigator.clipboard.writeText(inviteUrl(state.code)); toast('Lien copié !'); }
    catch { toast(inviteUrl(state.code)); }
  });
  $('#bots-toggle').addEventListener('change', (e) => emit('lobby:bots', { bots: e.target.checked }));
  $('#btn-start').addEventListener('click', async () => {
    const res = await emit('game:start');
    if (!res.ok) toast(res.error.message);
  });
  $('#btn-again').addEventListener('click', async () => {
    const res = await emit('game:reset');
    if (!res.ok) toast(res.error.message);
  });

  function renderLobby() {
    $('#lobby-code').textContent = state.code;
    const url = inviteUrl(state.code);
    $('#share-whatsapp').href = `https://wa.me/?text=${encodeURIComponent(`Viens jouer à Chats du café avec nous (code ${state.code}) : ${url}`)}`;
    const qrEl = $('#qr');
    if (qrEl.dataset.code !== state.code && window.qrcode) {
      qrEl.dataset.code = state.code;
      const qr = window.qrcode(0, 'M');
      qr.addData(url); qr.make();
      qrEl.innerHTML = qr.createImgTag(5, 8);
    }
    const isHost = state.hostId === myId;
    $('#player-list').innerHTML = state.players.map((p) => `
      <li><span>${p.id === myId ? '🐱 ' : ''}${escapeHtml(p.name)}${p.bot ? ' 🤖' : ''}</span>
      <span class="tag">${p.id === state.hostId ? 'hôte' : (p.connected || p.bot ? 'prêt' : 'déconnecté')}</span></li>`).join('');
    $('#bots-toggle').checked = state.settings.bots;
    $('#bots-toggle').disabled = !isHost;
    $('#btn-start').disabled = !isHost;
    $('#btn-start').textContent = isHost ? 'Lancer la manche' : "En attente de l'hôte…";
    const humans = state.players.filter((p) => !p.bot).length;
    $('#lobby-hint').textContent = state.settings.bots
      ? `${humans} joueur(s) — les bots complètent jusqu'à 4. Tu peux lancer en solo pour tester !`
      : `${humans}/4 joueurs minimum sans bots.`;
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ---------- contrôles ----------
  const keys = {};
  let joy = { x: 0, y: 0 };
  let lastSent = { x: 0, y: 0 };
  function sendInput() {
    let x = joy.x; let y = joy.y;
    if (keys.ArrowLeft || keys.q || keys.a) x -= 1;
    if (keys.ArrowRight || keys.d) x += 1;
    if (keys.ArrowUp || keys.z || keys.w) y -= 1;
    if (keys.ArrowDown || keys.s) y += 1;
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    if (Math.abs(x - lastSent.x) > 0.05 || Math.abs(y - lastSent.y) > 0.05) {
      lastSent = { x, y };
      socket.emit('input', { x, y });
    }
  }
  setInterval(sendInput, 80);
  addEventListener('keydown', (e) => { keys[e.key] = true; });
  addEventListener('keyup', (e) => { keys[e.key] = false; });

  const joyEl = $('#joystick'); const stickEl = $('#stick');
  let joyPointer = null;
  function joyMove(e) {
    const r = joyEl.getBoundingClientRect();
    let dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
    let dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
    const len = Math.hypot(dx, dy);
    if (len > 1) { dx /= len; dy /= len; }
    joy = { x: dx, y: dy };
    stickEl.style.transform = `translate(calc(-50% + ${dx * 34}px), calc(-50% + ${dy * 34}px))`;
  }
  joyEl.addEventListener('pointerdown', (e) => { joyPointer = e.pointerId; joyEl.setPointerCapture(e.pointerId); joyMove(e); });
  joyEl.addEventListener('pointermove', (e) => { if (e.pointerId === joyPointer) joyMove(e); });
  const joyEnd = () => { joyPointer = null; joy = { x: 0, y: 0 }; stickEl.style.transform = 'translate(-50%,-50%)'; };
  joyEl.addEventListener('pointerup', joyEnd);
  joyEl.addEventListener('pointercancel', joyEnd);

  document.querySelectorAll('[data-action]').forEach((btn) => {
    btn.addEventListener('click', () => emit('action', { action: btn.dataset.action }));
  });
  $('#btn-accuse').addEventListener('click', async () => {
    const res = await emit('accuse', { catId: selectedCatId || '' });
    if (!res.ok) toast(res.error.message);
    selectedCatId = null;
  });

  const canvas = $('#game');
  canvas.addEventListener('pointerdown', (e) => {
    if (!state || state.phase !== 'playing') return;
    const r = canvas.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * state.world.w;
    const y = ((e.clientY - r.top) / r.height) * state.world.h;
    let best = null; let bestD = 90;
    for (const c of state.cats) {
      if (c.mine || c.ghost) continue;
      const d = Math.hypot(c.x - x, c.y - y);
      if (d < bestD) { bestD = d; best = c; }
    }
    selectedCatId = best ? best.id : null;
    if (best) toast('Chat suspect sélectionné — appuie sur Accuser si tu es sûr !');
  });

  // ---------- rendu ----------
  const ctx = canvas.getContext('2d');
  function drawCat(c, scale) {
    ctx.save();
    ctx.translate(c.x, c.y);
    if (c.ghost) ctx.globalAlpha = 0.45;
    if (c.mine) {
      ctx.fillStyle = 'rgba(14,124,123,.25)';
      ctx.beginPath(); ctx.ellipse(0, 20, 30, 12, 0, 0, Math.PI * 2); ctx.fill();
      ctx.font = '20px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('🐾', 0, 38);
    }
    if (selectedCatId === c.id) {
      ctx.strokeStyle = '#e5484d'; ctx.lineWidth = 4; ctx.setLineDash([8, 7]);
      ctx.beginPath(); ctx.arc(0, 0, 42, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = 'bold 30px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('❓', 0, -52);
    }
    ctx.rotate(c.dir || 0);
    const sleeping = c.action === 'dormir';
    // queue
    ctx.strokeStyle = '#e07b24'; ctx.lineWidth = 9; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-24, 0);
    ctx.quadraticCurveTo(-44, sleeping ? 4 : -16, -40, sleeping ? 10 : -34); ctx.stroke();
    // corps
    ctx.fillStyle = '#f59e42';
    ctx.beginPath(); ctx.ellipse(0, 0, 30, 23, 0, 0, Math.PI * 2); ctx.fill();
    // rayures
    ctx.strokeStyle = 'rgba(190,100,20,.65)'; ctx.lineWidth = 5;
    for (const sx of [-14, -2, 10]) {
      ctx.beginPath(); ctx.moveTo(sx, -18); ctx.lineTo(sx + 3, 18); ctx.stroke();
    }
    // pattes
    ctx.fillStyle = '#fff3e0';
    for (const [px, py] of [[16, -16], [16, 16], [-18, -16], [-18, 16]]) {
      ctx.beginPath(); ctx.ellipse(px, py, 9, 7, 0, 0, Math.PI * 2); ctx.fill();
    }
    // tête
    ctx.fillStyle = '#f7a94f';
    ctx.beginPath(); ctx.arc(26, 0, 19, 0, Math.PI * 2); ctx.fill();
    // oreilles
    ctx.fillStyle = '#f59e42';
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(16, s * 12); ctx.lineTo(10, s * 27); ctx.lineTo(28, s * 19);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#ffc4c4';
      ctx.beginPath();
      ctx.moveTo(17, s * 14); ctx.lineTo(14, s * 23); ctx.lineTo(24, s * 18);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#f59e42';
    }
    // museau + yeux
    ctx.fillStyle = '#fff8ec';
    ctx.beginPath(); ctx.ellipse(38, 0, 10, 12, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#33302a';
    if (sleeping) {
      ctx.strokeStyle = '#33302a'; ctx.lineWidth = 3;
      for (const s of [-1, 1]) { ctx.beginPath(); ctx.moveTo(30, s * 8); ctx.lineTo(38, s * 8); ctx.stroke(); }
    } else {
      for (const s of [-1, 1]) { ctx.beginPath(); ctx.arc(34, s * 8, 3.2, 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.fillStyle = '#e57a8a';
    ctx.beginPath(); ctx.arc(45, 0, 3.4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    if (c.action) {
      const icons = { miaou: '💬', dormir: '💤', manger: '🥛', toilette: '👅' };
      ctx.font = '30px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(icons[c.action] || '', c.x + 26, c.y - 34);
    }
    if (c.revealed) {
      ctx.font = 'bold 24px sans-serif'; ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255,253,247,.92)';
      const w = ctx.measureText(c.revealed).width + 22;
      ctx.beginPath(); ctx.roundRect(c.x - w / 2, c.y - 86, w, 34, 12); ctx.fill();
      ctx.fillStyle = '#0e5a5a';
      ctx.fillText(c.revealed, c.x, c.y - 61);
    }
    void scale;
  }

  function draw() {
    if (!state || !state.world) return;
    const { w, h } = state.world;
    // sol
    ctx.fillStyle = '#f3ddba'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(190,150,90,.25)'; ctx.lineWidth = 2;
    for (let x = 0; x <= w; x += 90) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let y = 0; y <= h; y += 90) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
    // tapis
    ctx.fillStyle = '#7fc4bd';
    ctx.beginPath(); ctx.roundRect(90, 430, 720, 560, 40); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.roundRect(115, 455, 670, 510, 32); ctx.stroke();
    // comptoir
    ctx.fillStyle = '#0e7c7b'; ctx.fillRect(0, 0, w, 150);
    ctx.fillStyle = '#8a5a33'; ctx.fillRect(0, 128, w, 26);
    ctx.font = '44px sans-serif'; ctx.textAlign = 'left';
    ctx.fillText('☕ 🥐 🍰 🫖 🧁', 30, 82);
    ctx.font = 'bold 34px sans-serif'; ctx.fillStyle = '#fff6e9'; ctx.textAlign = 'right';
    ctx.fillText('Chats du café', w - 30, 82);
    // tables
    for (const t of state.tables) {
      ctx.fillStyle = 'rgba(0,0,0,.12)';
      ctx.beginPath(); ctx.ellipse(t.x, t.y + 12, t.r, t.r * 0.92, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#c98a4b';
      ctx.beginPath(); ctx.arc(t.x, t.y, t.r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#e8b878';
      ctx.beginPath(); ctx.arc(t.x, t.y, t.r * 0.82, 0, Math.PI * 2); ctx.fill();
      ctx.font = '30px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('☕', t.x - t.r * 0.45, t.y - t.r * 0.35);
    }
    // gamelles
    for (const b of state.bowls) {
      ctx.fillStyle = '#0e7c7b';
      ctx.beginPath(); ctx.ellipse(b.x, b.y, 44, 30, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff8ec';
      ctx.beginPath(); ctx.ellipse(b.x, b.y - 4, 36, 22, 0, 0, Math.PI * 2); ctx.fill();
      ctx.font = '26px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('🥛', b.x, b.y + 52);
    }
    // poissons
    for (const f of state.fish) {
      if (!f.available) continue;
      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.fillStyle = 'rgba(255,211,77,.45)';
      ctx.beginPath(); ctx.arc(0, 0, 46 + Math.sin(Date.now() / 300) * 5, 0, Math.PI * 2); ctx.fill();
      ctx.font = '54px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('🐟', 0, 18);
      ctx.restore();
    }
    // laser
    if (state.laser) {
      ctx.fillStyle = 'rgba(229,72,77,.3)';
      ctx.beginPath(); ctx.arc(state.laser.x, state.laser.y, 52, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#e5484d';
      ctx.beginPath(); ctx.arc(state.laser.x, state.laser.y, 15, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(state.laser.x, state.laser.y, 6, 0, Math.PI * 2); ctx.fill();
    }
    const sorted = [...state.cats].sort((a, b) => a.y - b.y);
    for (const c of sorted) drawCat(c);
  }

  function renderGame() {
    const me = state.me;
    const roleText = !me ? '' : me.ghost ? '👻 Chat fantôme'
      : me.role === 'thief' ? '🐟 Chat voleur' : '🕵️ Chat gardien';
    $('#hud-role').textContent = roleText;
    const t = state.timeLeft;
    $('#hud-timer').textContent = `⏱ ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
    $('#hud-fish').textContent = `🐟 ${state.stolen}/${state.fishGoal}`;
    if (me) {
      $('#hunger-fill').style.width = `${me.hunger}%`;
      $('#hunger-fill').style.background = me.hunger < 25 ? '#e5484d' : '#ffd34d';
      const accuseBtn = $('#btn-accuse');
      const canAccuse = me.role === 'guardian' && !me.ghost && me.accuseCharges > 0;
      accuseBtn.disabled = !canAccuse;
      accuseBtn.querySelector('small').textContent = me.role === 'thief' ? 'Vole !'
        : me.accuseCharges > 0 ? 'Accuser' : '🥛 Recharge';
      const steal = $('#steal-bar');
      if (me.role === 'thief' && me.stealT > 0) {
        steal.classList.remove('hidden');
        $('#steal-fill').style.width = `${Math.min(100, (me.stealT / me.stealNeed) * 100)}%`;
      } else steal.classList.add('hidden');
    }
    const banner = $('#banner');
    if (state.banner) { banner.textContent = state.banner; banner.classList.remove('hidden'); }
    else banner.classList.add('hidden');
    draw();
  }

  function renderEnd() {
    const thievesWin = state.winner === 'thieves';
    $('#end-title').textContent = thievesWin ? '🐟 Les voleurs gagnent !' : '🕵️ Les gardiens gagnent !';
    $('#end-subtitle').textContent = state.banner || '';
    $('#reveal-list').innerHTML = state.players.map((p) => `
      <li><span>${p.role === 'thief' ? '🐟' : '🕵️'} ${escapeHtml(p.name)}${p.bot ? ' 🤖' : ''}</span>
      <span class="tag">${p.role === 'thief' ? (p.caught ? 'voleur attrapé' : 'voleur') : (p.ghost ? 'gardien fantôme' : 'gardien')}</span></li>`).join('');
    $('#moments-list').innerHTML = state.moments.length
      ? state.moments.map((m) => `<li><strong>${m.t}s</strong> — ${escapeHtml(m.text)}</li>`).join('')
      : '<li>Aucun moment suspect… manche trop sage !</li>';
    // mini-replay : carte + points des moments
    const rc = $('#replay'); const rctx = rc.getContext('2d');
    rctx.fillStyle = '#f3ddba'; rctx.fillRect(0, 0, 450, 600);
    rctx.fillStyle = '#7fc4bd'; rctx.beginPath(); rctx.roundRect(45, 215, 360, 280, 24); rctx.fill();
    rctx.fillStyle = '#0e7c7b'; rctx.fillRect(0, 0, 450, 75);
    for (const t of state.tables) {
      rctx.fillStyle = '#c98a4b';
      rctx.beginPath(); rctx.arc(t.x / 2, t.y / 2, t.r / 2, 0, Math.PI * 2); rctx.fill();
    }
    state.moments.forEach((m, i) => {
      rctx.fillStyle = m.type === 'accuse-ok' ? '#0e7c7b' : m.type === 'accuse-ko' ? '#e5484d' : '#f59e42';
      rctx.beginPath(); rctx.arc(m.x / 2, m.y / 2, 15, 0, Math.PI * 2); rctx.fill();
      rctx.fillStyle = '#fff'; rctx.font = 'bold 17px sans-serif'; rctx.textAlign = 'center';
      rctx.fillText(String(i + 1), m.x / 2, m.y / 2 + 6);
    });
    const isHost = state.hostId === myId;
    $('#btn-again').disabled = !isHost;
    $('#btn-again').textContent = isHost ? 'Rejouer une manche' : "En attente de l'hôte…";
    $('#share-result').href = `https://wa.me/?text=${encodeURIComponent(`On vient de jouer à Chats du café : ${thievesWin ? 'les voleurs ont dévalisé le café 🐟' : 'les gardiens ont attrapé les voleurs 🕵️'} À toi de trouver le chat suspect : ${location.origin}/chats-du-cafe/`)}`;
  }

  socket.on('state', (s) => {
    state = s;
    if (s.phase !== lastPhase) {
      lastPhase = s.phase;
      selectedCatId = null;
      if (s.phase === 'playing' && s.me) {
        toast(s.me.role === 'thief'
          ? '🐟 Tu es un chat voleur : vole 5 poissons sans te faire repérer !'
          : '🕵️ Tu es un chat gardien : trouve les voleurs, une seule accusation !');
      }
    }
    renderCurrent();
  });
  function renderCurrent() {
    if (!state) return;
    if (state.phase === 'lobby') { show('lobby'); renderLobby(); }
    else if (state.phase === 'playing') { show('game'); renderGame(); }
    else if (state.phase === 'ended') { show('end'); renderEnd(); }
  }
  socket.on('connect', () => {
    // Reconnexion auto si on avait un code + token.
    if (codeFromUrl && !state) {
      const token = localStorage.getItem(`chats-token-${codeFromUrl}`);
      if (token) {
        emit('room:join', { code: codeFromUrl, name: savedName || 'Chat', token }).then((res) => {
          if (res.ok) enterRoom(res);
        });
      }
    }
  });
  show('home');
})();
