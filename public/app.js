(() => {
  'use strict';

  // ---------- état et outils ----------
  const app = document.getElementById('app');
  const toastEl = document.getElementById('toast');
  const connEl = document.getElementById('conn');
  const socket = io(); // HTTP d'abord puis WebSocket : marche aussi derrière les réseaux qui bloquent les WebSockets

  let S = null; // dernière vue reçue du serveur (null = pas dans une partie)
  let clockOffset = 0; // heure serveur - heure locale
  const ui = { leaveArmed: false, color: 0, width: 1, eraser: false, pendingRender: false, lastChatN: 0, busy: false };

  const PATH_CODE = ((location.pathname.match(/^\/r\/([a-z]{4})\/?$/i) || [])[1] || '').toUpperCase() || null;
  const LS = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* navigation privée */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch { /* idem */ } },
  };
  const session = {
    get: () => { try { return JSON.parse(LS.get('crayon.session')); } catch { return null; } },
    set: (s) => LS.set('crayon.session', JSON.stringify(s)),
    clear: () => LS.del('crayon.session'),
  };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- boucle virale : analytics, WhatsApp, QR code, autres jeux ----------
  const GAME_SLUG = 'coup-de-crayon';
  const SITE_URL = 'https://coupdecrayon.onrender.com';
  const OTHER_GAMES = [{"slug": "meche-courte", "name": "Mèche Courte", "url": "https://mechecourte.onrender.com"}, {"slug": "bouquet-piege", "name": "Bouquet Piégé", "url": "https://bouquetpiege.onrender.com"}, {"slug": "fil-rouge", "name": "Fil Rouge", "url": "https://filrouge-kn6h.onrender.com"}];
  const track = (name, params = {}) => {
    try { window.trackEvent?.(name, { game: GAME_SLUG, ...params }); } catch { /* analytics optionnel */ }
  };
  const inviteUrl = () => `${location.origin}/r/${S.code}`;
  const waUrl = (text) => `https://wa.me/?text=${encodeURIComponent(text)}`;
  const VIRAL_TEXTS = { inviteWhats: "Inviter sur WhatsApp", qrCaption: "Ou fais scanner ce QR code par tes amis.", shareWhats: "Partager sur WhatsApp", otherGames: "Rejouer à un autre jeu", hub: "Tous les jeux du Salon", waInvite: "Viens dessiner avec nous sur Coup de Crayon (code {c}) :", waResult: "On vient de finir une partie de Coup de Crayon entre amis ! À toi de jouer :" };
  const viralText = (k) => (VIRAL_TEXTS[k] || k).replace('{c}', S?.code || '');
  // QR code d'invitation généré sur l'appareil (qrcode-generator vendored dans
  // public/qrcode.js, aucune API externe) : à montrer à la tablée.
  let qrCache = { code: null, svg: '' };
  function qrSvg() {
    if (qrCache.code === S.code) return qrCache.svg;
    let svg = '';
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(inviteUrl());
      qr.make();
      const n = qr.getModuleCount();
      const m = 2; // marge blanche (zone de silence) en modules
      const size = n + m * 2;
      let d = '';
      for (let r = 0; r < n; r++) {
        let c = 0;
        while (c < n) {
          if (qr.isDark(r, c)) {
            let w = 1;
            while (c + w < n && qr.isDark(r, c + w)) w++;
            d += `M${c + m} ${r + m}h${w}v1h-${w}z`;
            c += w;
          } else c++;
        }
      }
      svg = `<svg viewBox="0 0 ${size} ${size}" role="img" aria-label="QR code d'invitation"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#111"/></svg>`;
    } catch { svg = ''; }
    qrCache = { code: S.code, svg };
    return svg;
  }
  function inviteExtras() {
    const qr = qrSvg();
    return `<a class="btn block wa" href="${waUrl(`${viralText('waInvite')} ${inviteUrl()}`)}" target="_blank" rel="noopener" data-wa="lobby">${viralText('inviteWhats')}</a>
      ${qr ? `<div class="qr">${qr}</div><p class="muted small">${viralText('qrCaption')}</p>` : ''}`;
  }
  function resultExtras() {
    const utm = 'utm_source=jeu&utm_medium=resultat&utm_campaign=cross-sell';
    const links = OTHER_GAMES.map((g) => `<a class="btn ghost block" href="${g.url}/?${utm}" data-other-game="${esc(g.slug)}">${esc(g.name)}</a>`).join('');
    return `<div class="cross-sell">
      <a class="btn block wa" href="${waUrl(`${viralText('waResult')} ${SITE_URL}/?${utm}`)}" target="_blank" rel="noopener" data-wa="result">${viralText('shareWhats')}</a>
      <h3>${viralText('otherGames')}</h3>
      ${links}
      <a class="btn ghost block" href="https://salondesjeux.onrender.com/?${utm}" data-other-game="hub">${viralText('hub')}</a>
    </div>`;
  }
  // Transitions de partie -> événements analytics (une fois par transition).
  function trackPhase(prev, st) {
    if (!prev || !st) return;
    const players = st.players.filter((p) => !p.spectator && !p.left).length;
    if (prev.phase === 'lobby' && st.phase !== 'lobby') track('game_started', { players });
    if (prev.game && prev.game.phase !== 'over' && st.game?.phase === 'over') track('game_finished', { players });
  }
  document.addEventListener('click', (e) => {
    const wa = e.target.closest?.('[data-wa]');
    if (wa) track('invite_shared', { method: 'whatsapp', from: wa.dataset.wa });
    const other = e.target.closest?.('[data-other-game]');
    if (other) track('other_game_click', { target: other.dataset.otherGame });
  });
  if (PATH_CODE && session.get()?.code !== PATH_CODE) track('invite_landed');

  const frText = (s) => esc(String(s).replace(/ ([:;!?])/g, '\u00a0$1'));

  // ---------- partie publique : présence + salons ouverts ----------
  let publicStatus = null;
  function publicStatusHtml() {
    if (!publicStatus) return '<p class="muted small" id="public-presence">Recherche de joueurs en ligne…</p><div id="public-rooms"></div>';
    const { online, waiting, publicRooms } = publicStatus;
    const presence = `<p class="public-presence" id="public-presence"><span class="dot"></span>${online} en ligne${waiting ? ` · ${waiting} en attente d'une partie publique` : ''}</p>`;
    const rooms = publicRooms.length
      ? `<div class="public-rooms" id="public-rooms"><p class="muted small">Parties publiques ouvertes :</p>${publicRooms.map((r) => `<button class="public-room" data-act="joinPublicRoom" data-code="${esc(r.code)}"><b>${esc(r.code)}</b><span>${r.players} joueur${r.players > 1 ? 's' : ''} · min ${r.min} · max ${r.max}</span><span class="tag you">Rejoindre</span></button>`).join('')}</div>`
      : '<div id="public-rooms"><p class="muted small">Aucune partie publique en attente : lance-la, les prochains joueurs te rejoindront.</p></div>';
    return presence + rooms;
  }
  async function refreshPublicStatus() {
    if (S) return;
    try {
      const r = await fetch('/api/public-status', { cache: 'no-store' });
      if (!r.ok) return;
      publicStatus = await r.json();
      const el = $('public-box');
      if (el && !S) el.innerHTML = publicStatusHtml();
    } catch { /* présence optionnelle */ }
  }
  setInterval(refreshPublicStatus, 5000);
  const isHost = () => S.hostId === S.you;
  const nameOf = (id) => S.game?.names?.[id] || S.players.find((p) => p.id === id)?.name || '?';
  const serverNow = () => Date.now() + clockOffset;
  const $ = (id) => document.getElementById(id);

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }

  // ---------- narrateur vocal (synthèse vocale du navigateur) ----------
  const voice = {
    supported: 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window,
    unlocked: false,
    enabled() {
      const v = LS.get('crayon.narrator');
      if (v === 'on') return true;
      if (v === 'off') return false;
      return !!S && S.hostId === S.you;
    },
    set(on) { LS.set('crayon.narrator', on ? 'on' : 'off'); },
    pick() {
      const vs = speechSynthesis.getVoices();
      return vs.find((v) => /^fr[-_]FR/i.test(v.lang)) || vs.find((v) => /^fr/i.test(v.lang)) || null;
    },
    // `now` = appelé par un toucher (exigé par iOS pour la 1re lecture). Sinon : court délai après cancel() (Safari).
    speak(text, { now = false, onResult = null } = {}) {
      if (!this.supported || !this.enabled()) return;
      try {
        const go = () => {
          const u = new SpeechSynthesisUtterance(text);
          u.lang = 'fr-FR';
          u.rate = 0.95;
          const v = this.pick();
          if (v) u.voice = v;
          let done = false;
          const report = (ok) => { if (!done) { done = true; onResult?.(ok); } };
          u.onstart = () => report(true);
          u.onerror = (e) => { console.warn('narrateur :', e.error); report(false); };
          if (onResult) setTimeout(() => report(false), 4000);
          speechSynthesis.resume();
          speechSynthesis.speak(u);
          this.unlocked = true;
        };
        const busy = speechSynthesis.speaking || speechSynthesis.pending;
        if (busy) speechSynthesis.cancel();
        if (busy && !now) setTimeout(go, 150);
        else go();
      } catch { onResult?.(false); }
    },
    unlock() {
      if (this.unlocked || !this.supported || !this.enabled()) return;
      try { speechSynthesis.speak(new SpeechSynthesisUtterance('')); this.unlocked = true; } catch { /* sans gravité */ }
    },
  };

  // Appel au serveur : { ok, ... } ou { ok:false, error:{code,message} } (affiché en toast).
  function send(event, data = {}, { silent = false } = {}) {
    return new Promise((resolve) => {
      socket.timeout(8000).emit(event, data, (err, res) => {
        const r = err ? { ok: false, error: { code: 'TIMEOUT', message: 'Le serveur ne répond pas. Réessaie.' } } : res;
        if (!r.ok && !silent) toast(r.error.message);
        resolve(r);
      });
    });
  }

  // ---------- dessin ----------
  const PALETTE = ['#1f2430', '#8a8f98', '#ffffff', '#e5484d', '#f28c28', '#ffd34d', '#2fa36b', '#1fb5ad', '#2d6cdf', '#8b5cf6', '#f472b6', '#8b5a2b'];
  const COLOR_NAMES = ['noir', 'gris', 'blanc', 'rouge', 'orange', 'jaune', 'vert', 'turquoise', 'bleu', 'violet', 'rose', 'marron'];
  const WIDTHS = [4, 10, 22, 44]; // sur une grille de 1000 × 750
  const DOTS = [5, 9, 15, 23]; // taille des pastilles d'épaisseur à l'écran
  const W = 1000;
  const H = 750;
  const canvas = { el: null, ctx: null, k: 1, strokes: [], turn: null, mine: null, buf: [], flushT: null };

  function setupCanvas(el) {
    canvas.el = el;
    canvas.ctx = el.getContext('2d');
    resizeCanvas();
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('pointerleave', onUp);
  }

  function resizeCanvas() {
    const el = canvas.el;
    if (!el) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = el.clientWidth || 360;
    el.width = Math.round(cssW * dpr);
    el.height = Math.round(cssW * 0.75 * dpr);
    canvas.k = el.width / W;
    redraw();
  }

  function strokeStyle(st) {
    const ctx = canvas.ctx;
    ctx.strokeStyle = PALETTE[st.c];
    ctx.fillStyle = PALETTE[st.c];
    ctx.lineWidth = WIDTHS[st.w] * canvas.k;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  // Dessine le trait à partir du point n° `from` (0 = depuis le début).
  function paint(st, from = 0) {
    const { ctx, k } = canvas;
    if (!ctx || st.p.length < 2) return;
    strokeStyle(st);
    if (st.p.length === 2) {
      ctx.beginPath();
      ctx.arc(st.p[0] * k, st.p[1] * k, (WIDTHS[st.w] * k) / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    const start = Math.max(2, from * 2);
    ctx.beginPath();
    ctx.moveTo(st.p[start - 2] * k, st.p[start - 1] * k);
    for (let i = start; i < st.p.length; i += 2) ctx.lineTo(st.p[i] * k, st.p[i + 1] * k);
    ctx.stroke();
  }

  function redraw() {
    const { ctx, el } = canvas;
    if (!ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, el.width, el.height);
    for (const st of canvas.strokes) paint(st);
  }

  function applyOp(op) {
    if (op.t === 'clear') { canvas.strokes = []; redraw(); return; }
    if (op.t === 'undo') { canvas.strokes.pop(); redraw(); return; }
    let st = canvas.strokes.find((x) => x.s === op.s);
    if (!st) { st = { s: op.s, c: op.c, w: op.w, p: [] }; canvas.strokes.push(st); }
    const before = st.p.length / 2;
    st.p.push(...op.p);
    paint(st, before);
  }

  const canDraw = () => S?.game?.phase === 'draw' && S.game.drawer === S.you;

  function toGrid(e) {
    const r = canvas.el.getBoundingClientRect();
    const x = Math.round(((e.clientX - r.left) / r.width) * W);
    const y = Math.round(((e.clientY - r.top) / r.height) * H);
    return [Math.max(0, Math.min(W, x)), Math.max(0, Math.min(H, y))];
  }

  function onDown(e) {
    if (!canDraw()) return;
    e.preventDefault();
    canvas.el.setPointerCapture?.(e.pointerId);
    const c = ui.eraser ? 2 : ui.color;
    const st = { s: Date.now() % 1e9, c, w: ui.eraser ? Math.max(2, ui.width) : ui.width, p: toGrid(e) };
    canvas.strokes.push(st);
    canvas.mine = st;
    canvas.buf = st.p.slice();
    paint(st);
    scheduleFlush();
  }

  function onMove(e) {
    const st = canvas.mine;
    if (!st || !canDraw()) return;
    e.preventDefault();
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    const before = st.p.length / 2;
    for (const ev of events.length ? events : [e]) {
      const [x, y] = toGrid(ev);
      const n = st.p.length;
      if (Math.abs(st.p[n - 2] - x) + Math.abs(st.p[n - 1] - y) < 3) continue; // ignore les micro-mouvements
      st.p.push(x, y);
      canvas.buf.push(x, y);
    }
    paint(st, before);
    if (canvas.buf.length >= 400) flush();
    else scheduleFlush();
  }

  function onUp() {
    if (!canvas.mine) return;
    flush();
    canvas.mine = null;
  }

  function scheduleFlush() {
    if (!canvas.flushT) canvas.flushT = setTimeout(flush, 40);
  }

  // Envoie les points accumulés (par paquets : léger pour le serveur, fluide pour les autres).
  function flush() {
    clearTimeout(canvas.flushT);
    canvas.flushT = null;
    const st = canvas.mine;
    if (!st || !canvas.buf.length) return;
    socket.emit('draw', { t: 'seg', s: st.s, c: st.c, w: st.w, p: canvas.buf });
    canvas.buf = [];
  }

  socket.on('draw', (op) => {
    if (!S?.game || op.turn !== canvas.turn) return;
    applyOp(op);
  });
  socket.on('canvas', (cv) => {
    canvas.turn = cv.turn;
    canvas.strokes = cv.strokes.map((st) => ({ ...st, p: st.p.slice() }));
    redraw();
  });
  window.addEventListener('resize', () => resizeCanvas());

  // ---------- illustrations ----------
  const POSTER = `<svg class="poster" viewBox="0 0 400 200" role="img" aria-label="Un crayon jaune qui dessine une maison et un soleil sur une feuille">
    <rect x="30" y="20" width="300" height="168" rx="10" fill="#fff" stroke="#1f2430" stroke-width="3" transform="rotate(-3 180 104)"/>
    <g fill="none" stroke="#1f2430" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">
      <path d="M80 150v-46l45-34 45 34v46z"/><path d="M112 150v-26h26v26"/><path d="M60 152c60-6 140-4 200 2"/>
    </g>
    <circle cx="232" cy="72" r="20" fill="none" stroke="#f28c28" stroke-width="4"/>
    <g stroke="#f28c28" stroke-width="4" stroke-linecap="round"><path d="M232 38v-10M232 116v-10M198 72h-10M276 72h-10M208 48l-7-7M256 96l7 7M256 48l7-7M208 96l-7 7"/></g>
    <path d="M196 132c20-14 34 10 52-2s30-8 40 0" fill="none" stroke="#2d6cdf" stroke-width="4" stroke-linecap="round"/>
    <g transform="translate(300 128) rotate(-38)">
      <rect x="0" y="-11" width="96" height="22" rx="3" fill="#ffd34d" stroke="#1f2430" stroke-width="3"/>
      <rect x="84" y="-11" width="16" height="22" rx="3" fill="#f472b6" stroke="#1f2430" stroke-width="3"/>
      <path d="M0-11l-22 11 22 11z" fill="#f4d7a8" stroke="#1f2430" stroke-width="3" stroke-linejoin="round"/>
      <path d="M-14-4l-8 4 8 4z" fill="#1f2430"/>
    </g>
  </svg>`;

  function rulesBlock(open = false) {
    return `<details class="rules" ${open ? 'open' : ''}><summary>Comment on joue ?</summary>
      <ol>
        <li>À chaque tour, un joueur dessine un mot qu'il choisit parmi 3. Les autres tapent leurs réponses.</li>
        <li>Pas de lettres ni de chiffres dans le dessin, c'est de la triche !</li>
        <li>Des lettres du mot apparaissent au fil du temps pour aider.</li>
        <li>Plus tu trouves vite, plus tu marques. Le dessinateur marque aussi pour chaque joueur qui trouve.</li>
        <li>Chacun dessine une fois par manche. À la fin, le plus gros score gagne.</li>
      </ol>
    </details>`;
  }

  // ---------- écrans : accueil et salon ----------
  function home() {
    const s = session.get();
    const name = LS.get('crayon.name') || '';
    return `<section class="home">
      ${POSTER}
      <h1>Coup de Crayon</h1>
      <p class="lead">Un joueur dessine, les autres devinent. Chacun sur son téléphone, de 2 à 10 joueurs.</p>
      <form class="stack" novalidate>
        <div class="stack tight"><label for="name-in">Ton pseudo</label>
          <input type="text" id="name-in" maxlength="20" autocomplete="nickname" enterkeyhint="go" placeholder="Ex. Wass" value="${esc(name)}"></div>
        ${PATH_CODE
          ? `<button class="btn block" data-act="join" data-code="${PATH_CODE}">Rejoindre la partie ${PATH_CODE}</button>
             <button class="btn blue block" data-act="public">▶ Partie publique</button>
             <button class="btn ghost block" data-act="create">Créer ma propre partie privée</button>`
          : `<button class="btn blue block public-cta" data-act="public">▶ Partie publique</button>
             <p class="muted small public-sub">On te place automatiquement avec d'autres joueurs en ligne. Démarrage auto dès 2 joueurs.</p>
             <button class="btn block" data-act="create">Créer une partie privée</button>
             <p class="or">ou rejoindre avec un code</p>
             <div class="row"><input type="text" id="code-in" class="grow" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD" aria-label="Code de la partie">
             <button class="btn ghost" data-act="join">Rejoindre</button></div>`}
        <div id="public-box" class="public-box">${publicStatusHtml()}</div>
      </form>
      ${s?.code && s.code !== PATH_CODE ? `<button class="resume" data-act="resume">Reprendre la partie <b>${esc(s.code)}</b></button>` : ''}
      ${rulesBlock()}
      <p class="foot"><a href="https://coupdecrayon.onrender.com/regles/">Règles complètes</a> · <a href="https://coupdecrayon.onrender.com/faq/">Questions</a><br>Projet personnel, gratuit et non commercial, sans lien avec un éditeur de jeux. <a href="#" data-cookies>Cookies</a></p>
    </section>`;
  }

  function scoreboard(highlight = []) {
    const sc = S.scores || {};
    const rows = S.players.filter((p) => sc[p.id]?.games).map((p) => ({ p, ...sc[p.id] }))
      .sort((a, b) => b.wins - a.wins || a.games - b.games || a.p.name.localeCompare(b.p.name));
    if (!rows.length) return '';
    return `<ol class="scores">${rows.map((r) => {
      const rank = 1 + rows.filter((x) => x.wins > r.wins).length;
      return `<li><span class="rank ${rank === 1 ? 'top' : ''}">${rank}</span><span class="pname">${esc(r.p.name)}${r.p.id === S.you ? ' <span class="tag you">toi</span>' : ''}</span>${highlight.includes(r.p.id) ? '<span class="plus">+1</span>' : ''}<b>${r.wins}</b><span class="muted small">/ ${r.games}</span></li>`;
    }).join('')}</ol>`;
  }

  function voiceBlock() {
    if (!voice.supported) return '<p class="muted small">La voix n\'est pas disponible dans ce navigateur : ouvre le lien dans Safari ou Chrome.</p>';
    const on = voice.enabled();
    return `<div class="row"><button class="btn ${on ? 'blue' : 'ghost'} grow" data-act="voiceToggle" aria-pressed="${on}">${on ? 'Activé sur ce téléphone' : 'Désactivé sur ce téléphone'}</button>
      <button class="btn ghost" data-act="voiceTest">Tester</button></div>`;
  }

  function settingsBlock() {
    const st = S.settings;
    const host = isHost();
    const seg = (key, values, label) => `<div class="seg" role="group" aria-label="${label}">${values.map((v) => `<button data-act="setting" data-key="${key}" data-v="${v}" class="${st[key] === v ? 'on' : ''}" ${host ? '' : 'disabled'}>${key === 'drawSec' ? `${v} s` : v}</button>`).join('')}</div>`;
    return `<div class="section"><h3>Réglages</h3>
      <p class="small"><b>Manches</b> <span class="muted">(chacun dessine une fois par manche)</span></p>${seg('rounds', [2, 3, 4, 5], 'Manches')}
      <p class="small"><b>Temps pour dessiner</b></p>${seg('drawSec', [60, 80, 100, 120], 'Temps')}
      <p class="small"><b>Vos mots à vous</b> <span class="muted">(${st.words.length ? `${st.words.length} mot${st.words.length > 1 ? 's' : ''}, en plus des ${S.builtinWords}` : `en plus des ${S.builtinWords} mots du jeu`})</span></p>
      ${host ? `<textarea id="words-in" placeholder="Séparés par des virgules : tajine, tour de Pise, tonton Ali…" aria-label="Vos mots">${esc(st.words.join(', '))}</textarea>
        <label class="check"><input type="checkbox" id="custom-only" ${st.customOnly ? 'checked' : ''}> Uniquement nos mots</label>
        <button class="btn ghost block small" data-act="saveWords">Enregistrer les mots</button>`
        : st.words.length ? `<p class="small muted">${st.customOnly ? 'Uniquement vos mots.' : 'Mélangés aux mots du jeu.'}</p>` : ''}
    </div>`;
  }

  function lobby() {
    const host = isHost();
    const n = S.players.filter((p) => !p.spectator && !p.left).length;
    const ok = n >= S.limits.min && n <= S.limits.max;
    const sb = scoreboard();
    if (S.public) {
      return `<section>
      <div class="invite public-lobby">
        <p class="muted">▶ Partie publique</p>
        <div class="big-code">${esc(S.code)}</div>
        <p class="waiting" id="public-countdown">${publicCountdownText()}</p>
      </div>
      <div class="section">
        <div class="spread"><h3>Joueurs</h3><span class="muted">${n} / ${S.limits.max} · min ${S.limits.min}</span></div>
        <ul class="plist">${S.players.filter((p) => !p.left).map((p) => playerRow(p, false)).join('')}</ul>
      </div>
      ${sb ? `<div class="section"><div class="spread"><h3>Classement</h3><span class="muted small">victoires / parties</span></div>${sb}</div>` : ''}
      ${rulesBlock()}
    </section>`;
    }
    return `<section>
      <div class="invite">
        <p class="muted">Code de la partie</p>
        <div class="big-code">${esc(S.code)}</div>
        <button class="btn block" data-act="share">Inviter des joueurs</button>
        ${inviteExtras()}
      </div>
      <div class="section">
        <div class="spread"><h3>Joueurs</h3><span class="muted">${n} / ${S.limits.max}</span></div>
        <ul class="plist">${S.players.filter((p) => !p.left).map((p) => playerRow(p, host)).join('')}</ul>
        ${ok ? '' : `<p class="muted small">Il faut au moins ${S.limits.min} joueurs.</p>`}
      </div>
      ${settingsBlock()}
      ${sb ? `<div class="section"><div class="spread"><h3>Classement de la soirée</h3><span class="muted small">victoires / parties</span></div>${sb}
        ${host ? '<button class="btn ghost block small" data-act="resetScores">Remettre les scores à zéro</button>' : ''}</div>` : ''}
      <div class="section"><h3>Narrateur vocal</h3>
        <p class="muted small">Un seul téléphone suffit : il annonce qui dessine, qui trouve et le mot à la fin.</p>${voiceBlock()}</div>
      <div class="section">
        ${host ? `<button class="btn block" data-act="start" ${ok ? '' : 'disabled'}>Lancer la partie</button>` : '<p class="waiting">L\'hôte prépare la partie…</p>'}
      </div>
      ${rulesBlock()}
    </section>`;
  }

  function publicCountdownText() {
    const n = S.players.filter((p) => !p.spectator && !p.left && p.connected).length;
    if (S.autoStartAt) {
      const sec = Math.max(0, Math.ceil((S.autoStartAt - serverNow()) / 1000));
      return sec > 0 ? `Démarrage automatique dans ${sec} s…` : 'Démarrage…';
    }
    return n < S.limits.min
      ? `En attente d'autres joueurs… (${n}/${S.limits.min} minimum, démarrage auto)`
      : 'Démarrage automatique…';
  }

  function playerRow(p, host) {
    const tags = [
      p.id === S.hostId ? '<span class="tag">hôte</span>' : '',
      p.id === S.you ? '<span class="tag you">toi</span>' : '',
      p.spectator ? '<span class="tag">prochaine partie</span>' : '',
      p.connected ? '' : '<span class="tag">hors ligne</span>',
    ].join('');
    const canKick = host && p.id !== S.you && (S.phase === 'lobby' || S.game?.phase === 'over');
    return `<li class="${p.connected ? '' : 'off'}"><span class="dot"></span><span class="pname">${esc(p.name)}</span>${tags}
      ${canKick ? `<button class="kick" data-act="kick" data-id="${esc(p.id)}" aria-label="Retirer ${esc(p.name)}">Retirer</button>` : ''}</li>`;
  }

  // ---------- écran de jeu ----------
  // La toile et le champ de réponse sont créés une seule fois : on ne met à jour que le reste,
  // pour ne pas effacer le dessin ni fermer le clavier pendant qu'on tape.
  function gameSkeleton() {
    return `<section id="game">
      <div class="gtop"><div class="round" id="g-round"></div><div class="mask" id="g-mask"></div><div class="timer" id="g-timer"></div></div>
      <div class="board" id="g-board"><canvas id="cv" aria-label="Dessin en cours"></canvas><div class="overlay" id="g-overlay" hidden></div></div>
      <div id="g-end"></div>
      <div class="tools" id="g-tools" hidden></div>
      <form class="guess" id="g-form" hidden><input type="text" id="guess-in" maxlength="60" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="send" placeholder="Ta réponse…" aria-label="Ta réponse"><button class="btn blue" type="submit">Envoyer</button></form>
      <div class="note" id="g-note"></div>
      <ol class="chat" id="g-chat"></ol>
      <ol class="ranking" id="g-ranking"></ol>
    </section>`;
  }

  function updateGame() {
    const g = S.game;
    const me = g.players.find((p) => p.id === S.you);
    const drawing = g.drawer === S.you;
    const over = g.phase === 'over';

    $('g-round').innerHTML = over ? 'Partie<br>terminée' : `Manche<br>${g.round} / ${g.rounds}`;
    const mask = $('g-mask');
    if (g.phase === 'choose') {
      mask.className = 'mask mine';
      mask.innerHTML = drawing ? '<small>À toi de dessiner</small>Choisis ton mot' : `<small>${esc(nameOf(g.drawer))} choisit un mot…</small>`;
    } else if (g.phase === 'draw' && g.word) {
      mask.className = 'mask mine';
      mask.innerHTML = `<small>${drawing ? 'Ton mot' : 'Trouvé !'}</small>${esc(g.word)}`;
    } else if (g.phase === 'draw') {
      mask.className = 'mask';
      const letters = g.mask.filter((ch) => /[\p{L}\p{N}]/u.test(ch) || ch === '_').length;
      mask.innerHTML = `<small>${esc(nameOf(g.drawer))} dessine · ${letters} lettres</small>${g.mask.map((ch) => (ch === ' ' ? '&nbsp;&nbsp;' : esc(ch))).join(' ')}`;
    } else {
      mask.className = 'mask mine';
      mask.innerHTML = '';
    }

    const board = $('g-board');
    board.classList.toggle('drawing', drawing && g.phase === 'draw');
    board.hidden = over;
    const ov = $('g-overlay');
    if (g.phase === 'choose') {
      ov.hidden = false;
      ov.innerHTML = drawing
        ? `<div class="choices"><p><b>Choisis le mot à dessiner</b></p>${g.choices.map((w, i) => `<button class="btn block" data-act="choose" data-i="${i}">${esc(w)}</button>`).join('')}</div>`
        : `<p><b>${esc(nameOf(g.drawer))}</b> choisit un mot…</p>`;
    } else if (g.phase === 'reveal') {
      ov.hidden = false;
      const why = { all: 'Tout le monde a trouvé !', time: 'Temps écoulé.', left: `${esc(nameOf(g.drawer))} est parti.` }[g.reason] || '';
      const gains = g.players.filter((p) => p.gain).sort((a, b) => b.gain - a.gain)
        .map((p) => `<span>${esc(nameOf(p.id))} <b>+${p.gain}</b></span>`).join('');
      ov.innerHTML = `<div><p class="muted">${why} Le mot était</p><div class="word">${esc(g.word || '?')}</div><div class="gains">${gains || '<span>Personne n\'a trouvé</span>'}</div></div>`;
    } else {
      ov.hidden = true;
      ov.innerHTML = '';
    }

    const tools = $('g-tools');
    tools.hidden = !(drawing && g.phase === 'draw');
    if (!tools.hidden) tools.innerHTML = toolsHtml();

    // Champ de réponse : jamais recréé (le clavier reste ouvert), seulement montré ou caché.
    const canType = me && !me.gone && !over && !(drawing && g.phase !== 'reveal') && !(g.phase === 'draw' && me.found);
    $('g-form').hidden = !canType;
    $('guess-in').placeholder = g.phase === 'draw' ? 'Ta réponse…' : 'Un message…';
    const note = $('g-note');
    note.className = 'note';
    if (!me) note.textContent = 'Tu regardes cette partie. Tu joueras à la suivante.';
    else if (g.phase === 'draw' && drawing) note.textContent = 'Dessine ! Pas de lettres ni de chiffres.';
    else if (g.phase === 'draw' && me.found) { note.textContent = 'Tu as trouvé ! Attends les autres.'; note.classList.add('good'); } else note.textContent = '';

    $('g-chat').innerHTML = g.chat.slice(-8).reverse().map(chatLine).join('');
    $('g-ranking').innerHTML = g.players.slice().sort((a, b) => b.score - a.score).map((p, i) => {
      const cls = [p.id === g.drawer && !over ? 'drawer' : '', p.found && g.phase === 'draw' ? 'found' : '', p.gone ? 'gone' : ''].join(' ');
      return `<li class="${cls}"><span class="rank ${i === 0 && p.score ? 'top' : ''}">${i + 1}</span><span class="pname">${esc(nameOf(p.id))}${p.id === S.you ? ' <span class="tag you">toi</span>' : ''}</span>
        ${p.id === g.drawer && !over ? '<span class="tag">dessine</span>' : ''}${p.found && g.phase === 'draw' ? '<span class="tag">trouvé</span>' : ''}<span class="pts">${p.score}</span></li>`;
    }).join('');

    $('g-end').innerHTML = over ? endHtml(g) : '';
    updateTimer();
  }

  function chatLine(m) {
    const who = m.id ? `<b>${esc(nameOf(m.id))}</b> : ` : '';
    if (m.kind === 'close') return `<li class="close">${who}${esc(m.text)} <b>— presque !</b></li>`;
    return `<li class="${m.kind}">${m.kind === 'guess' || m.kind === 'chat' ? who : ''}${frText(m.text)}</li>`;
  }

  function toolsHtml() {
    const sw = PALETTE.map((c, i) => `<button data-act="color" data-i="${i}" class="${!ui.eraser && ui.color === i ? 'on' : ''}" style="background:${c}" aria-label="${COLOR_NAMES[i]}"></button>`).join('');
    const ws = WIDTHS.map((w, i) => `<button data-act="width" data-i="${i}" class="${ui.width === i ? 'on' : ''}" aria-label="Épaisseur ${i + 1}"><i style="width:${DOTS[i]}px;height:${DOTS[i]}px"></i></button>`).join('');
    return `<div class="palette">${sw}</div>
      <div class="widths">${ws}</div>
      <div class="toolrow"><button class="btn ghost ${ui.eraser ? 'on' : ''}" data-act="eraser">Gomme</button>
        <button class="btn ghost" data-act="undo">Annuler</button><button class="btn ghost" data-act="clear">Tout effacer</button></div>`;
  }

  function endHtml(g) {
    const winners = g.winners.map((id) => (id === S.you ? 'Toi' : esc(nameOf(id))));
    const mine = g.winners.includes(S.you);
    return `<div class="result"><h2>${mine && winners.length === 1 ? 'Tu gagnes !' : `Victoire de ${winners.join(' et ')} !`}</h2>
      <p>${g.players.filter((p) => !p.gone).length} joueurs, ${g.rounds} manches.</p></div>
      <div class="section">${isHost() || S.public ? `<button class="btn block" data-act="reset">Nouvelle partie${S.public ? ' publique' : ''}</button>` : '<p class="waiting">L\'hôte peut relancer une partie.</p>'}</div>
      ${resultExtras()}
      <div class="section"><div class="spread"><h3>Classement de la soirée</h3><span class="muted small">victoires / parties</span></div>${scoreboard(g.winners)}</div>`;
  }

  function updateTimer() {
    const el = $('g-timer');
    const g = S?.game;
    if (!el || !g) return;
    if (g.phase !== 'draw' && g.phase !== 'choose') { el.textContent = ''; return; }
    const left = Math.max(0, Math.ceil((g.endsAt - serverNow()) / 1000));
    el.textContent = left;
    el.classList.toggle('low', g.phase === 'draw' && left <= 10);
  }
  setInterval(() => {
    updateTimer();
    const el = $('public-countdown');
    if (el && S?.public && S.phase === 'lobby') el.textContent = publicCountdownText();
  }, 250);

  function render() {
    // On ne redessine pas le salon pendant que l'hôte tape ses mots (le texte et le clavier seraient perdus).
    if (document.activeElement?.id === 'words-in' && S?.phase === 'lobby') { ui.pendingRender = true; return; }
    ui.pendingRender = false;
    const inGame = S && S.phase === 'game';
    if (inGame && $('game')) {
      updateHeader();
      updateGame();
      return;
    }
    const keep = {};
    app.querySelectorAll('input[id]').forEach((el) => { keep[el.id] = el.value; });
    app.innerHTML = S
      ? `<header class="bar" id="bar"></header>${inGame ? gameSkeleton() : lobby()}`
      : home();
    for (const [id, value] of Object.entries(keep)) { const el = $(id); if (el && el.type !== 'checkbox') el.value = value; }
    if (S) updateHeader();
    if (inGame) {
      setupCanvas($('cv'));
      updateGame();
    } else {
      canvas.el = null;
      canvas.ctx = null;
    }
  }

  function updateHeader() {
    $('bar').innerHTML = `<span class="brand">Coup de Crayon</span><span class="code-chip">${esc(S.code)}</span>
      <button class="btn ghost small" data-act="leave">${ui.leaveArmed ? 'Sûr ?' : 'Quitter'}</button>`;
  }

  // À voix haute : messages du système (qui dessine, qui trouve, le mot), une seule fois chacun.
  function narrate() {
    const g = S?.game;
    if (!g) return;
    const fresh = g.chat.filter((m) => m.n > ui.lastChatN && (m.kind === 'system' || m.kind === 'found'));
    const top = g.chat.at(-1)?.n || 0;
    const first = ui.lastChatN === 0;
    ui.lastChatN = Math.max(ui.lastChatN, top);
    if (first || !fresh.length) return;
    voice.speak(fresh.slice(-2).map((m) => m.text).join(' '));
  }

  // ---------- actions ----------
  function readName() {
    const el = $('name-in');
    const v = el?.value.trim();
    if (!v) { toast('Choisis un pseudo.'); el?.focus(); }
    return v;
  }

  function enterRoom(res, name) {
    session.set({ code: res.code, token: res.token, name });
    LS.set('crayon.name', name);
    if (location.pathname !== `/r/${res.code}`) history.replaceState(null, '', `/r/${res.code}`);
  }

  async function doPublic(code) {
    const name = readName();
    if (!name) return;
    const r = await send('room:join-public', code ? { name, code } : { name });
    if (r.ok) { enterRoom(r, name); track('public_joined', { created: !!r.created }); }
    else refreshPublicStatus();
  }

  async function doCreate() {
    const name = readName();
    if (!name) return;
    const r = await send('room:create', { name });
    if (r.ok) { enterRoom(r, name); track('room_created'); }
  }

  async function doJoin(codeArg) {
    const name = readName();
    if (!name) return;
    const code = (codeArg || $('code-in')?.value || '').trim().toUpperCase();
    if (!/^[A-Z]{4}$/.test(code)) return toast('Entre le code à 4 lettres.');
    const s = session.get();
    const r = await send('room:join', { code, name, token: s?.code === code ? s.token : undefined });
    if (r.ok) { enterRoom(r, name); track('player_joined', { via: codeArg ? 'invite' : 'code' }); }
    return undefined;
  }

  async function rejoin(s, quiet) {
    const r = await send('room:join', { code: s.code, name: s.name, token: s.token }, { silent: true });
    if (r.ok) return session.set({ ...s, token: r.token });
    if (r.error.code === 'ROOM_NOT_FOUND') {
      session.clear();
      S = null;
      history.replaceState(null, '', '/');
      if (!quiet) toast("Cette partie n'existe plus.");
      render();
    }
    return undefined;
  }

  function backHome() {
    session.clear();
    S = null;
    ui.leaveArmed = false;
    ui.lastChatN = 0;
    history.replaceState(null, '', '/');
    render();
    refreshPublicStatus();
  }

  async function share() {
    const url = inviteUrl();
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Coup de Crayon', text: `Viens dessiner avec nous (code ${S.code})`, url });
        track('invite_shared', { method: 'share' });
        return;
      }
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
    try {
      await navigator.clipboard.writeText(url);
      track('invite_shared', { method: 'copy' });
      toast('Lien copié !');
    } catch {
      toast(url);
    }
  }

  async function sendGuess() {
    const input = $('guess-in');
    const text = input.value.trim();
    if (!text || ui.busy) return;
    ui.busy = true;
    const r = await send('game:guess', { text });
    ui.busy = false;
    if (!r.ok) return;
    input.value = '';
    if (r.result === 'correct') { toast(`Bravo ! +${r.points}`); navigator.vibrate?.(80); input.blur(); } else if (r.result === 'close') toast('Presque !');
  }

  const handlers = {
    public: () => doPublic(),
    joinPublicRoom: (b) => doPublic(b.dataset.code),
    create: () => doCreate(),
    join: (b) => doJoin(b.dataset.code),
    resume: () => rejoin(session.get(), false),
    share: () => share(),
    leave: async () => {
      if (!ui.leaveArmed) {
        ui.leaveArmed = true;
        updateHeader();
        setTimeout(() => { if (ui.leaveArmed) { ui.leaveArmed = false; if (S) updateHeader(); } }, 3000);
        return;
      }
      await send('room:leave');
      backHome();
    },
    kick: (b) => send('lobby:kick', { playerId: b.dataset.id }),
    setting: (b) => send('lobby:settings', { settings: { [b.dataset.key]: Number(b.dataset.v) } }),
    saveWords: async () => {
      const r = await send('lobby:settings', { settings: { words: $('words-in').value, customOnly: $('custom-only').checked } });
      if (r.ok) toast('Mots enregistrés.');
    },
    start: async () => {
      if (isHost() && $('words-in')) {
        const words = $('words-in').value;
        const customOnly = $('custom-only').checked;
        if (words !== S.settings.words.join(', ') || customOnly !== S.settings.customOnly) {
          const r = await send('lobby:settings', { settings: { words, customOnly } });
          if (!r.ok) return;
        }
      }
      send('game:start');
    },
    choose: (b) => send('game:choose', { index: Number(b.dataset.i) }),
    color: (b) => { ui.color = Number(b.dataset.i); ui.eraser = false; $('g-tools').innerHTML = toolsHtml(); },
    width: (b) => { ui.width = Number(b.dataset.i); $('g-tools').innerHTML = toolsHtml(); },
    eraser: () => { ui.eraser = !ui.eraser; $('g-tools').innerHTML = toolsHtml(); },
    undo: () => {
      if (!canDraw() || !canvas.strokes.length) return;
      canvas.strokes.pop();
      redraw();
      socket.emit('draw', { t: 'undo' });
    },
    clear: () => {
      if (!canDraw()) return;
      canvas.strokes = [];
      redraw();
      socket.emit('draw', { t: 'clear' });
    },
    reset: () => send('game:reset'),
    resetScores: () => send('scores:reset'),
    voiceToggle: () => {
      voice.set(!voice.enabled());
      if (voice.enabled()) voice.speak('Narrateur activé.', { now: true });
      render();
    },
    voiceTest: () => {
      if (!voice.enabled()) voice.set(true);
      toast('Test de la voix…');
      voice.speak('Bienvenue à Coup de Crayon. Sortez vos plus beaux traits !', {
        now: true,
        onResult: (ok) => { if (!ok) toast('Aucun son : monte le volume, désactive le mode silencieux, ou ouvre le lien dans Safari ou Chrome (pas dans WhatsApp).'); },
      });
      render();
    },
  };

  app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    e.preventDefault();
    handlers[b.dataset.act]?.(b);
  });
  app.addEventListener('submit', (e) => {
    e.preventDefault();
    if (e.target.id === 'g-form') return sendGuess();
    if (PATH_CODE) doJoin(PATH_CODE);
    else if ($('code-in')?.value.trim()) doJoin();
    else doPublic();
    return undefined;
  });
  app.addEventListener('focusout', (e) => {
    if (e.target.id === 'words-in' && ui.pendingRender) setTimeout(render, 0);
  });

  // Écran allumé pendant la partie (si le navigateur le permet).
  let wakeLock = null;
  async function keepAwake() {
    if (wakeLock || !S || S.phase === 'lobby' || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch { /* refusé : sans gravité */ }
  }
  document.addEventListener('click', keepAwake);
  document.addEventListener('click', () => voice.unlock()); // après les boutons : rien à faire si un bouton a déjà parlé
  document.addEventListener('visibilitychange', keepAwake);

  // ---------- temps réel ----------
  let connTimer = null;
  socket.on('connect', () => {
    clearTimeout(connTimer);
    connEl.hidden = true;
    const s = session.get();
    if (s && (S || s.code === PATH_CODE)) rejoin(s, !S);
  });
  socket.on('disconnect', () => {
    clearTimeout(connTimer);
    connTimer = setTimeout(() => { if (S) connEl.hidden = false; }, 1500);
  });

  socket.on('state', (st) => {
    const prev = S;
    S = st;
    trackPhase(prev, st);
    clockOffset = st.now - Date.now();
    const g = st.game;
    if (!prev || prev.phase !== st.phase) {
      ui.leaveArmed = false;
      window.scrollTo(0, 0);
    }
    if (g && g.turn !== canvas.turn) {
      canvas.turn = g.turn;
      canvas.strokes = [];
      canvas.mine = null;
      redraw();
    }
    if (!g) ui.lastChatN = 0;
    // C'est à moi de dessiner : on prévient.
    if (g && g.drawer === st.you && g.phase === 'choose' && (prev?.game?.drawer !== st.you || prev?.game?.turn !== g.turn)) {
      navigator.vibrate?.([120, 80, 120]);
      toast('À toi de dessiner !');
    }
    render();
    narrate();
  });

  socket.on('kicked', () => {
    toast("L'hôte t'a retiré de la partie.");
    backHome();
  });

  render();
  refreshPublicStatus();
})();
