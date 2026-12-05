/* ==========================================================================
   Rem Live — Fokusraum mit Rem (Mockup).
   Avatar: Live2D „Mao“ (Free Material License), Stimme: echte Rem-Stimme
   (Qwen3-TTS, vorab aufgenommen in voice/*.mp3). Mund folgt dem Ton.
   Der Ablauf ist ein Drehbuch; Karten-Knöpfe und der Orb greifen echt ein.
   ========================================================================== */
(() => {
  'use strict';
  const BASE = '../rem-live/';
  // In the app the room is driven by real data (window.RemRoom) instead of the demo script.
  const LIVE = window.__REM_LIVE === true;
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- Icons (Lucide-Stil, wie in der App) ---------- */
  const P = {
    down: '<path d="m6 9 6 6 6-6"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    micOff: '<path d="m3 3 18 18M9 9v2a3 3 0 0 0 5 2.2M15 9.3V6a3 3 0 0 0-5.7-1.3M19 11a7 7 0 0 1-1.1 3.8M5 11a7 7 0 0 0 10.5 6M12 18v3"/>',
    kb: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    end: '<path d="M18 6 6 18M6 6l12 12"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    check: '<path d="m5 12 5 5 9-10"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    term: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3M13 15h4"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.9 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.9-3.8-9S9.5 5.6 12 3Z"/>',
    alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
    quote: '<path d="M7 7h4v4c0 3-2 5-4 6M15 7h4v4c0 3-2 5-4 6"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    ext: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
    play: '<path d="M7 4v16l13-8z"/>',
    pause: '<path d="M7 4h3v16H7zM14 4h3v16h-3z"/>',
    next: '<path d="M5 4v16l10-8zM17 4h2v16h-2z"/>',
    redo: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8"/>',
    cloud: '<path d="M17.5 19a4.5 4.5 0 1 0-1.4-8.78A6 6 0 0 0 5 12.5 4 4 0 0 0 6.5 19z"/>',
    send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
    edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4z"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    rem: '<path d="M12 21s-7-4.4-9.3-9A5.4 5.4 0 0 1 12 6a5.4 5.4 0 0 1 9.3 6c-2.3 4.6-9.3 9-9.3 9Z"/>',
    chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/><path d="M8.5 10.5h7M8.5 13.8h4.5"/>',
    min: '<path d="M6 12h12"/>',
  };
  const ic = (n, w = 1.9) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n]}</svg>`;

  /* ---------- Demo-Welt: dieselben Terminals wie in der App (shared/data.js) ---------- */
  const T = {
    P: { L: 'P', name: 'Pinterest Scraper', c: '#e8590c', dev: 'MAC', cli: 'Claude Code', st: 'running' },
    T: { L: 'T', name: 'TMS Server', c: '#1971c2', dev: 'MAC', cli: 'Claude Code', st: 'running' },
    D: { L: 'D', name: 'Deploy Watch', c: '#2f9e44', dev: 'MAC', cli: 'Codex', st: 'running' },
    W: { L: 'T', name: 'Terminal 7', c: '#9c36b5', dev: 'WIN', cli: 'PowerShell', st: 'idle' },
    G: { L: 'G', name: 'Game Build', c: '#c2255c', dev: 'WIN', cli: 'Gemini', st: 'running' },
  };
  const SOURCES = [
    { fav: 'M', c: '#0f62fe', t: 'Qwen-Audio-3.1-Live: Full-Duplex Voice', d: 'marktechpost.com' },
    { fav: 'A', c: '#ff6a00', t: 'qwen-audio-3.1-live · Model Studio', d: 'alibabacloud.com' },
    { fav: 'D', c: '#7c3aed', t: 'Qianwen startet Full-Duplex-Modell', d: 'dataconomy.com' },
    { fav: 'V', c: '#0891b2', t: 'Full-duplex voice model erklärt', d: 'voiceaispace.com' },
    { fav: 'H', c: '#eab308', t: 'Qwen-Audio-3.1-Jev-Tiny', d: 'huggingface.co' },
  ];

  /* ---------- DOM ---------- */
  const room = el('div', 'rl');
  room.dataset.state = 'listen';
  room.innerHTML = `
    <div class="rl-sky"><div class="rl-sky__stars"></div></div>
    <header class="rl-top">
      <button class="rl-iconbtn" data-act="min" aria-label="Minimieren — Rem bleibt da">${ic('down', 2.2)}</button>
      <div class="rl-brand">
        <div class="rl-brand__name"><b>Rem</b> <span class="rl-brand__live">LIVE</span></div>
        <div class="rl-state"><i></i><span class="rl-state__txt">hört zu</span></div>
      </div>
      <button class="rl-iconbtn rl-top__hist" data-act="history" aria-label="Verlauf">${ic('chat', 2.1)}</button>
      <button class="rl-radar" data-act="overview" aria-label="Alle Terminals"></button>
    </header>
    <div class="rl-cards"></div>
    <section class="rl-stage">
      <div class="rl-glow"></div>
      <div class="rl-ava"><canvas></canvas><div class="rl-ava__fade"></div></div>
      <div class="rl-think" hidden><span class="rl-think__dots"><i></i><i></i><i></i></span><span class="rl-think__txt"></span></div>
      <div class="rl-mode" hidden>${ic('book', 2)}<span>Lernen · Russisch</span></div>
      <div class="rl-hearts"></div>
    </section>
    <section class="rl-cap">
      <div class="rl-you" hidden>${ic('mic', 2).replace('<svg', '<svg class="rl-you__mic"')}<p></p></div>
      <div class="rl-say"></div>
      <div class="rl-chips"></div>
      <div class="rl-srcs"></div>
    </section>
    <section class="rl-panel">
      <header class="rl-panel__head"><div class="rl-panel__title"></div><div class="rl-panel__acts"></div><button class="rl-iconbtn" data-act="closePanel" aria-label="Schließen">${ic('x', 2.2)}</button></header>
      <div class="rl-panel__body"></div>
      <footer class="rl-panel__foot"></footer>
    </section>
    <div class="rl-sub"></div>
    <footer class="rl-ctrl">
      <button class="rl-iconbtn" data-act="kb" aria-label="Tippen statt sprechen">${ic('kb')}</button>
      <button class="rl-iconbtn" data-act="mute" aria-label="Mikro stumm">${ic('mic')}</button>
      <button class="rl-orb" data-act="orb" aria-label="Mit Rem sprechen – zum Sprechen halten"><span class="rl-orb__ring"></span>${ic('mic', 2.2)}<span class="rl-orb__bars">${'<i></i>'.repeat(5)}</span><span class="rl-orb__hint" hidden></span></button>
      <button class="rl-iconbtn" data-act="overview" aria-label="Übersicht">${ic('grid')}</button>
      <button class="rl-iconbtn" data-act="end" aria-label="Gespräch beenden">${ic('end', 2.2)}</button>
    </footer>
    <div class="rl-demo"><button data-act="demoToggle" aria-label="Pause">${ic('pause', 2.4)}</button><span class="rl-demo__n">1/11</span><button data-act="demoNext" aria-label="Weiter">${ic('next', 2.4)}</button><button data-act="demoRestart" aria-label="Neu starten">${ic('redo', 2.4)}</button><button class="rl-demo__voice" data-act="voice" aria-label="Stimme wählen">${ic('mic', 2.4)} Stimme</button></div>
    <div class="rl-start is-gone"><button class="rl-start__btn" data-act="start">${ic('mic', 2.4)} Mit Rem sprechen</button><p>Demo-Ablauf mit Rems echter Stimme. Ton an! Karten-Knöpfe und der Orb funktionieren, ⏭ springt weiter.</p></div>`;
  if (LIVE) room.dataset.live = '1';
  document.body.appendChild(room);

  const bubble = el('div', 'rl-bubble');
  const toast = el('div', 'rl-toast');
  const endcard = el('div', 'rl-endcard', `<h3>Ende der Demo</h3><p>Rem bleibt im Hintergrund, bis du das Gespräch beendest.</p>
    <button class="rl-btn rl-btn--rem" data-act="back">${ic('rem', 2)} Zurück zu Rem</button><button class="rl-btn" data-act="demoRestart">${ic('redo', 2)} Nochmal</button>`);
  const fab = el('button', 'rl-fab', `<span class="rl-fab__img"><img alt="" src="${window.__REM_FACE || BASE + 'rem-face.png'}"></span><span class="rl-fab__label">REM LIVE</span><span class="rl-fab__badge">2</span>`);
  fab.setAttribute('aria-label', 'Rem Live öffnen');
  document.body.append(bubble, toast, endcard, fab);

  /* ---------- Rem-Kreis frei verschieben (Knopf + Blase teilen sich den Platz) ---------- */
  // Stored as the circle's centre in fractions of the screen, so it survives folding/unfolding.
  const POS_KEY = 'rem-circle-pos';
  let circlePos = null;
  try { const v = JSON.parse(localStorage.getItem(POS_KEY) || 'null'); if (v && Number.isFinite(v.fx) && Number.isFinite(v.fy)) circlePos = v; } catch (e) { /* no storage */ }
  const DEFAULT_SIZE = { 'rl-fab': 58, 'rl-bubble': 78 };
  function placeCircle(node, cx, cy) {
    const w = node.offsetWidth || DEFAULT_SIZE[node.className.split(' ')[0]] || 64, m = 6;
    const left = Math.max(m, Math.min(innerWidth - w - m, cx - w / 2));
    const top = Math.max(m, Math.min(innerHeight - w - m, cy - w / 2));
    Object.assign(node.style, { left: left + 'px', top: top + 'px', right: 'auto', bottom: 'auto' });
    return { cx: left + w / 2, cy: top + w / 2 };
  }
  function applyCirclePos() {
    if (!circlePos) return;
    for (const n of [fab, bubble]) placeCircle(n, circlePos.fx * innerWidth, circlePos.fy * innerHeight);
  }
  /** Holding the circle = talking to Rem (set below: demo or app). */
  let onCircleHold = () => {};
  const CIRCLE_HOLD_MS = 250;
  function draggableCircle(node) {
    let st = null, swallowClick = false;
    node.style.touchAction = 'none';
    node.addEventListener('contextmenu', (e) => e.preventDefault());
    node.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      const r = node.getBoundingClientRect();
      st = { id: e.pointerId, x: e.clientX, y: e.clientY, cx: r.left + r.width / 2, cy: r.top + r.height / 2, moved: false, held: false, timer: 0 };
      try { node.setPointerCapture(e.pointerId); } catch (err) { /* already gone */ }
      // Still after 250 ms (and not moved): a hold — talk until released.
      const mine = st;
      mine.timer = setTimeout(() => {
        if (st !== mine || mine.moved) return;
        mine.held = true; node.classList.add('is-holding');
        onCircleHold(true, node);
      }, CIRCLE_HOLD_MS);
    }, true);
    node.addEventListener('pointermove', (e) => {
      if (!st || e.pointerId !== st.id || st.held) return;
      const dx = e.clientX - st.x, dy = e.clientY - st.y;
      if (!st.moved) {
        if (Math.hypot(dx, dy) < 8) return;   // below this it is a tap
        st.moved = true; clearTimeout(st.timer); node.classList.add('is-drag');
        try { node.setPointerCapture(e.pointerId); } catch (err) { /* already gone */ }
      }
      placeCircle(node, st.cx + dx, st.cy + dy);
      // The speech bubble travels with the circle (it used to jump there after letting go).
      if (talk.classList.contains('is-on')) { talk.classList.add('is-drag'); placeTalk(); }
    }, true);
    const end = (e) => {
      if (!st || e.pointerId !== st.id) return;
      clearTimeout(st.timer);
      if (st.held) {
        node.classList.remove('is-holding');
        onCircleHold(false, node);
        swallowClick = true; setTimeout(() => { swallowClick = false; }, 400);
      } else if (st.moved) {
        node.classList.remove('is-drag');
        const r = node.getBoundingClientRect();
        circlePos = { fx: (r.left + r.width / 2) / innerWidth, fy: (r.top + r.height / 2) / innerHeight };
        try { localStorage.setItem(POS_KEY, JSON.stringify(circlePos)); } catch (err) { /* no storage */ }
        applyCirclePos();
        // The speech bubble follows the circle (it must never end up on top of it).
        talk.classList.remove('is-drag');
        if (talk.classList.contains('is-on')) placeTalk();
        swallowClick = true; setTimeout(() => { swallowClick = false; }, 400);
      }
      st = null;
    };
    node.addEventListener('pointerup', end, true);
    node.addEventListener('pointercancel', end, true);
    // Registered first: a drag never counts as a tap (the open handlers come later).
    node.addEventListener('click', (e) => { if (swallowClick) { swallowClick = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  }
  draggableCircle(fab); draggableCircle(bubble);
  applyCirclePos();
  addEventListener('resize', applyCirclePos);

  /* ---------- Sprechblase am Kreis: deine Worte, Rems Antwort, Senden-Countdown ---------- */
  const talk = el('div', 'rl-talk', `<button class="rl-talk__hide" aria-label="Blase einklappen">${ic('min', 2.6)}</button><div class="rl-talk__you"><span class="rl-talk__who">Du</span><p></p></div><div class="rl-talk__rem"><span class="rl-talk__who">Rem</span><p></p></div><div class="rl-talk__confirm" hidden></div><button class="rl-talk__chip" aria-label="Blase aufklappen">${ic('chat', 2.2)}<span></span></button>`);
  document.body.appendChild(talk);
  const tq = { you: $('.rl-talk__you', talk), youP: $('.rl-talk__you p', talk), rem: $('.rl-talk__rem', talk), remP: $('.rl-talk__rem p', talk), conf: $('.rl-talk__confirm', talk), chip: $('.rl-talk__chip span', talk) };

  /* ---------- Verlauf: alles, was ihr euch gesagt habt (auf dem Handy, letzte 200) ---------- */
  const HIST_KEY = 'rem-history', HIST_MAX = 200;
  let hist = [];
  try { const v = JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); if (Array.isArray(v)) hist = v.slice(-HIST_MAX); } catch (e) { /* no storage */ }
  let histSave = 0;
  function histKeep() { clearTimeout(histSave); histSave = setTimeout(() => { try { localStorage.setItem(HIST_KEY, JSON.stringify(hist.slice(-HIST_MAX))); } catch (e) { /* full */ } }, 800); if (histSheet.classList.contains('is-on')) renderHist(); }
  /** His words (final only). */
  function histYou(text) {
    if (!text || text === '…') return;
    const last = hist[hist.length - 1];
    if (last && last.who === 'you' && last.t === text && Date.now() - last.at < 5000) return;
    hist.push({ who: 'you', t: text, at: Date.now() }); histKeep();
  }
  /** Her words, piece by piece: one entry per answer (turn). */
  function histRem(text, turn) {
    if (!text) return;
    const last = hist[hist.length - 1];
    if (last && last.who === 'rem' && last.turn === turn) last.t += ' ' + text;
    else hist.push({ who: 'rem', t: text, turn, at: Date.now() });
    histKeep();
  }
  const histSheet = el('div', 'rl-hist', `<div class="rl-hist__card"><header class="rl-hist__head"><b>Verlauf mit Rem</b><button class="rl-hist__clear">Leeren</button><button class="rl-iconbtn" data-h="close" aria-label="Schließen">${ic('x', 2.2)}</button></header><div class="rl-hist__list"></div></div>`);
  document.body.appendChild(histSheet);
  const histList = $('.rl-hist__list', histSheet);
  const hhmm = (t) => { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  function renderHist() {
    histList.innerHTML = hist.length
      ? hist.map((m) => `<div class="rl-hist__m is-${m.who}"><p>${esc(m.t)}</p><time>${hhmm(m.at)}</time></div>`).join('')
      : '<p class="rl-hist__empty">Noch nichts gesagt. Halt Rem gedrückt und sprich.</p>';
    histList.scrollTop = histList.scrollHeight;
  }
  function openHist() { renderHist(); histSheet.classList.add('is-on'); requestAnimationFrame(() => { histList.scrollTop = histList.scrollHeight; }); }
  histSheet.addEventListener('click', (e) => {
    if (e.target === histSheet || e.target.closest('[data-h="close"]')) histSheet.classList.remove('is-on');
    // Leeren = also Rem's own memory on the Mac (she starts fresh, not only this list).
    else if (e.target.closest('.rl-hist__clear')) { hist = []; histKeep(); renderHist(); try { window.__remOut && window.__remOut('forget', {}); } catch (err) { /* noop */ } }
  });

  /* Blase ein-/ausklappen: eingeklappt bleibt nur ein kleiner Hinweis am Kreis (gemerkt). */
  const TALK_KEY = 'rem-talk-mini';
  let talkMini = false;
  try { talkMini = localStorage.getItem(TALK_KEY) === '1'; } catch (e) { /* no storage */ }
  function setTalkMini(on) {
    talkMini = on; talk.classList.toggle('is-mini', on);
    try { localStorage.setItem(TALK_KEY, on ? '1' : '0'); } catch (e) { /* no storage */ }
    if (talk.classList.contains('is-on')) placeTalk();
  }
  talk.classList.toggle('is-mini', talkMini);
  talk.addEventListener('click', (e) => {
    if (e.target.closest('.rl-talk__x')) return;            // the send countdown's own ✕
    e.stopPropagation();
    if (e.target.closest('.rl-talk__hide')) setTalkMini(true);
    else if (e.target.closest('.rl-talk__chip')) setTalkMini(false);
    else openHist();                                         // the words: the whole conversation
  });
  let talkHide = 0;
  /** The circle on screen right now (the button, or the bubble while the room is minimized). */
  const shownCircle = () => (bubble.classList.contains('is-on') ? bubble : fab);
  /** Beside the circle, on the side away from the screen edge. */
  function placeTalk() {
    const r = shownCircle().getBoundingClientRect(), gap = 10;
    const right = r.left + r.width / 2 > innerWidth / 2;
    const below = r.top + r.height / 2 < innerHeight * 0.3;
    Object.assign(talk.style, {
      left: right ? 'auto' : r.right + gap + 'px', right: right ? innerWidth - r.left + gap + 'px' : 'auto',
      top: below ? r.top + 'px' : 'auto', bottom: below ? 'auto' : innerHeight - r.bottom + 'px',
      maxWidth: Math.min(250, (right ? r.left : innerWidth - r.right) - gap - 12) + 'px',
    });
    talk.classList.toggle('is-right', right);
  }
  function talkShow() { clearTimeout(talkHide); placeTalk(); talk.classList.add('is-on'); }
  function talkFade(ms) { clearTimeout(talkHide); talkHide = setTimeout(() => { talk.classList.remove('is-on'); }, ms); }
  /**
   * Outside the room: what he said (live grey → final bright) and what Rem answers.
   * you: a new utterance replaces the old exchange. rem: her words, piece by piece. done: fades 4 s later.
   */
  /** Answers outside the room have no turn number here: counted per utterance. */
  let outsideTurn = 0;
  /** Her whole answer; the bubble shows only its end (it grew over half the screen, 05.12.). */
  let remFull = '';
  /** The last ~n characters, cut at a word: "… und dann ist alles fertig." */
  function tail(t, n) {
    if (t.length <= n) return t;
    const cut = t.slice(-n); const sp = cut.indexOf(' ');
    return '… ' + (sp > 0 && sp < 25 ? cut.slice(sp + 1) : cut);
  }
  function talkSay({ you, youFinal, rem, done, note } = {}) {
    talkShow();
    if (typeof note === 'string') {
      // A short hint on its own (too short, old Mac, no connection).
      tq.you.hidden = false; tq.you.classList.remove('is-live'); tq.you.classList.add('is-note'); tq.youP.textContent = note;
      tq.rem.hidden = true; tq.remP.textContent = ''; remFull = ''; tq.conf.hidden = true;
      talkFade(4000);
      return;
    }
    if (typeof you === 'string') tq.you.classList.remove('is-note');
    if (typeof you === 'string') {
      tq.you.hidden = false; tq.youP.textContent = tail(you || '…', 60); tq.you.classList.toggle('is-live', !youFinal);
      if (!youFinal) { tq.rem.hidden = true; tq.remP.textContent = ''; remFull = ''; tq.conf.hidden = true; }
      else { histYou(you); outsideTurn++; }
      tq.chip.textContent = youFinal ? you : 'hört zu …';
    }
    if (typeof rem === 'string' && rem) {
      remFull = remFull ? remFull + ' ' + rem : rem;
      tq.rem.hidden = false; tq.remP.textContent = tail(remFull, 100);
      histRem(rem, 'o' + outsideTurn); tq.chip.textContent = tail(remFull, 28);
    }
    if (done) talkFade(4000);
  }
  /** Verbatim words about to go to a terminal: 3 s to stop them with ✕. */
  function talkConfirm({ name, text, secs = 3 }, onDone) {
    talkShow();
    tq.conf.hidden = false;
    tq.conf.innerHTML = `<div class="rl-talk__to">${ic('quote', 2.2)} an ${esc(name)}</div><div class="rl-talk__text">${esc(text)}</div><div class="rl-talk__bar"><i style="--t:${secs}s"></i></div><button class="rl-talk__x" aria-label="Nicht senden">${ic('x', 2.4)}</button>`;
    let settled = false;
    // The send countdown is never folded away: its ✕ must be reachable.
    const wasMini = talkMini; if (wasMini) talk.classList.remove('is-mini');
    const done = (ok) => { if (settled) return; settled = true; clearTimeout(t); tq.conf.classList.toggle('is-stopped', !ok); if (wasMini) talk.classList.toggle('is-mini', talkMini); onDone(ok); };
    const t = setTimeout(() => done(true), secs * 1000);
    $('.rl-talk__x', tq.conf).addEventListener('click', (e) => { e.stopPropagation(); done(false); });
    return () => done(false);
  }
  addEventListener('resize', () => { if (talk.classList.contains('is-on')) placeTalk(); });

  const q = {
    cards: $('.rl-cards', room), stage: $('.rl-stage', room), ava: $('.rl-ava', room), canvas: $('canvas', room),
    think: $('.rl-think', room), thinkTxt: $('.rl-think__txt', room), mode: $('.rl-mode', room), hearts: $('.rl-hearts', room),
    you: $('.rl-you', room), youP: $('.rl-you p', room), say: $('.rl-say', room), chips: $('.rl-chips', room), srcs: $('.rl-srcs', room),
    panel: $('.rl-panel', room), pTitle: $('.rl-panel__title', room), pBody: $('.rl-panel__body', room), pFoot: $('.rl-panel__foot', room), pActs: $('.rl-panel__acts', room),
    sub: $('.rl-sub', room), stateTxt: $('.rl-state__txt', room), radar: $('.rl-radar', room), orbBars: [...room.querySelectorAll('.rl-orb__bars i')],
    demoN: $('.rl-demo__n', room), demoToggle: $('[data-act="demoToggle"]', room), start: $('.rl-start', room), glow: $('.rl-glow', room),
  };

  // Sterne + Funken
  (() => {
    const s = $('.rl-sky__stars', room), sky = $('.rl-sky', room);
    for (let i = 0; i < 46; i++) { const e = el('i'); e.style.cssText = `left:${Math.random() * 100}%;top:${Math.random() * 62}%;--d:${3 + Math.random() * 4}s;--dl:${-Math.random() * 6}s;transform:scale(${.5 + Math.random()})`; s.appendChild(e); }
    for (let i = 0; i < 14; i++) { const e = el('span', 'rl-sky__spark'); e.style.cssText = `left:${Math.random() * 100}%;--d:${10 + Math.random() * 10}s;--dl:${-Math.random() * 18}s;--dx:${(Math.random() - .5) * 80}px`; sky.appendChild(e); }
  })();

  /* ---------- Zustand ---------- */
  const STATE_TXT = { listen: 'hört zu', think: 'denkt nach', speak: 'spricht', wait: 'wartet auf dich', sleep: 'schläft' };
  function setState(s, txt) {
    room.dataset.state = s; q.stateTxt.textContent = txt || STATE_TXT[s];
    document.documentElement.style.setProperty('--rl-mood', getComputedStyle(room).getPropertyValue('--rl-' + ({ listen: 'listen', think: 'think', speak: 'speak', wait: 'wait', sleep: 'faint' }[s] || 'listen')));
  }

  /* ---------- Radar ---------- */
  function renderRadar() {
    const mac = ['P', 'T', 'D'].map((k) => `<span class="rl-dot" data-k="${k}" data-st="${T[k].st}" style="--c:${T[k].c}">${T[k].L}</span>`).join('');
    const win = ['W', 'G'].map((k) => `<span class="rl-dot" data-k="${k}" data-st="${T[k].st}" style="--c:${T[k].c}">${T[k].L}</span>`).join('');
    q.radar.innerHTML = mac + '<span class="rl-radar__sep"></span>' + win;
    const waiting = Object.values(T).filter((t) => t.st === 'wait' || t.st === 'ask').length;
    $('.rl-fab__badge', fab).textContent = waiting || '';
    $('.rl-fab__badge', fab).style.display = waiting ? '' : 'none';
  }
  function setSt(k, st) { T[k].st = st; renderRadar(); if (panelKind === 'overview') showOverview(true); const d = q.radar.querySelector(`[data-k="${k}"]`); if (d) { d.classList.add('is-ping'); setTimeout(() => d.classList.remove('is-ping'), 900); } }

  /* ==========================================================================
     Avatar (Live2D)
     ========================================================================== */
  let app = null, model = null, baseH = 1, baseW = 1, frameMode = 'full', hearing = false;
  /** In the app: the model3.json settings with every file as a blob: URL (the page may not fetch). */
  let avatarSource = null;
  const lip = { level: 0, target: 0, vowel: [1, 0, 0, 0, 0], vt: 0 };
  const VOWELS = ['ParamA', 'ParamI', 'ParamU', 'ParamE', 'ParamO'];

  /**
   * She is drawn only while she can be seen: the room open, or the bubble on screen, and the
   * app in front. The render loop used to run forever after the first open — ~24 000 draw
   * calls a second behind a closed room made the whole app stutter (field 05.12.).
   */
  let renderOffTimer = 0;
  function syncRender() {
    if (!app) return;
    const on = !document.hidden && (room.classList.contains('is-open') || bubble.classList.contains('is-on'));
    const tickers = [app.ticker, PIXI.Ticker && PIXI.Ticker.shared].filter(Boolean);
    clearTimeout(renderOffTimer);
    if (on) { tickers.forEach((t) => { if (!t.started) t.start(); }); return; }
    // Off after the closing fade, so she does not freeze mid-transition.
    renderOffTimer = setTimeout(() => {
      if (!document.hidden && (room.classList.contains('is-open') || bubble.classList.contains('is-on'))) return;
      tickers.forEach((t) => { if (t.started) t.stop(); });
    }, 650);
  }
  function watchRender() {
    const mo = new MutationObserver(syncRender);
    mo.observe(room, { attributes: true, attributeFilter: ['class'] });
    mo.observe(bubble, { attributes: true, attributeFilter: ['class'] });
    document.addEventListener('visibilitychange', syncRender);
    syncRender();
  }

  async function initAvatar() {
    if (!window.PIXI || !PIXI.live2d) return;
    app = new PIXI.Application({ view: q.canvas, backgroundAlpha: 0, antialias: true, resolution: Math.min(window.devicePixelRatio || 1, 2), autoDensity: true, resizeTo: q.ava });
    // Rem is never tapped through pixi: without this it swallows the finger in the bubble (no click on Android).
    if (app.renderer.plugins && app.renderer.plugins.interaction) app.renderer.plugins.interaction.autoPreventDefault = false;
    model = await PIXI.live2d.Live2DModel.from(avatarSource || BASE + 'models/Mao/Mao.model3.json', { autoInteract: false });
    baseW = model.width; baseH = model.height;
    app.stage.addChild(model);
    model.internalModel.on('beforeModelUpdate', () => {
      const cm = model.internalModel.coreModel;
      VOWELS.forEach((p, i) => cm.setParameterValueById(p, Math.min(1, lip.vowel[i] * lip.level * 1.25)));
      // The heart drawn by the magic motions renders as a black outline in pixi — hide it.
      cm.setPartOpacityById('PartHeart', 0);
    });
    let lastLvl = '';
    app.ticker.add(() => {
      lip.level += (lip.target - lip.level) * 0.45;
      if (lip.target > 0.05) {
        lip.vt += app.ticker.deltaMS;
        if (lip.vt > 95) { lip.vt = 0; const v = [0, 0, 0, 0, 0]; v[Math.random() < .45 ? 0 : 1 + Math.floor(Math.random() * 4)] = 1; v[0] = Math.max(v[0], .35); lip.vowel = v; }
      }
      if (hearing) return;
      // Only real changes: every write restyles the room and the bubble.
      const l = lip.level.toFixed(2);
      if (l === lastLvl) return;
      lastLvl = l;
      room.style.setProperty('--lvl', l); bubble.style.setProperty('--lvl', l);
    });
    watchRender();
    new ResizeObserver(() => { if (q.canvas.parentElement === q.ava) { app.resize(); fit(frameMode, true); } }).observe(q.ava);
    fit('full', true);
  }

  // Bildausschnitt: frac = sichtbarer Anteil der Figur (von oben), Rem steht mittig.
  const FRAMES = { full: { frac: .56, top: .02 }, close: { frac: .30, top: .03 }, wide: { frac: .62, top: .03 }, bubble: { frac: .23, top: -.02 } };
  let tween = null;
  function fit(mode, instant) {
    frameMode = mode;
    if (!model || !app || q.canvas.parentElement !== q.ava) return;
    const box = q.ava.getBoundingClientRect();
    let W = box.width, H = box.height;
    if (mode === 'close') H = Math.max(140, panelTopPx() - box.top);
    if (W < 2 || H < 2) return;
    const f = FRAMES[mode === 'full' && W >= 640 ? 'wide' : mode];
    let s = (H / f.frac) / baseH;
    s = Math.min(s, (W * 1.5) / baseW);
    const tx = (W - baseW * s) / 2, ty = H * f.top;
    if (tween) cancelAnimationFrame(tween);
    if (instant) { model.scale.set(s); model.position.set(tx, ty); return; }
    const s0 = model.scale.x, x0 = model.x, y0 = model.y, t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 650), e = 1 - Math.pow(1 - k, 3);
      model.scale.set(s0 + (s - s0) * e); model.position.set(x0 + (tx - x0) * e, y0 + (ty - y0) * e);
      if (k < 1) tween = requestAnimationFrame(step);
    };
    tween = requestAnimationFrame(step);
  }
  let panelTopVal = 0;
  function panelTopPx() { return (panelTopVal || q.panel.getBoundingClientRect().top) - 6; }

  const EXP = { neutral: 'exp_01', smile: 'exp_02', calm: 'exp_03', sparkle: 'exp_04', worried: 'exp_05', shy: 'exp_06', surprised: 'exp_07', pout: 'exp_08' };
  function face(name) { try { model && model.expression(EXP[name] || name); } catch (e) { /* noop */ } }
  // TapBody: 0–2 ruhige Gesten, 3 Funkeln, 4 Herz-Zauberstab, 5 Lichtstrahl
  function gesture(i) { try { model && model.motion('TapBody', i, 3); } catch (e) { /* noop */ } }
  function lookAt(target) {
    if (!model) return;
    const c = q.canvas.getBoundingClientRect();
    if (!target) { model.focus(c.width / 2, c.height * .3); return; }
    const r = target.getBoundingClientRect ? target.getBoundingClientRect() : target;
    model.focus(r.left + r.width / 2 - c.left, r.top + r.height / 2 - c.top);
  }
  function hearts(n = 7) {
    for (let i = 0; i < n; i++) {
      const h = el('i', '', ['💗', '✨', '💖', '⭐'][i % 4]);
      h.style.cssText = `left:${38 + Math.random() * 24}%;--dx:${(Math.random() - .5) * 160}px;--r:${(Math.random() - .5) * 50}deg;animation-delay:${i * 90}ms;font-size:${16 + Math.random() * 12}px`;
      q.hearts.appendChild(h); setTimeout(() => h.remove(), 2400);
    }
  }

  /* ==========================================================================
     Ton: Rems Stimme + Lippen + Karaoke-Untertitel
     ========================================================================== */
  let ctx = null, analyser = null, data = null, timing = {}, current = null;
  const buffers = {};
  const VOICES = [
    { id: 'p', name: 'Kuschelig', desc: 'süß, verschlafen, neckend' },
    { id: 'm', name: 'Nachtsamt hell', desc: 'echt, atmend, etwas höher' },
    { id: 'n', name: 'Nachtsamt heller', desc: 'echt, atmend, noch höher' },
    { id: 'o', name: 'Süß & nah', desc: 'hell, gehaucht, flirtend' },
  ];
  let VOICE = new URLSearchParams(location.search).get('voice') || localStorage.getItem('rem-voice') || 'p';
  if (!VOICES.some((v) => v.id === VOICE)) VOICE = 'p';
  async function initAudio() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      analyser = ctx.createAnalyser(); analyser.fftSize = 512; data = new Uint8Array(analyser.fftSize);
      analyser.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') await ctx.resume();
    try { timing = await (await fetch(BASE + `voice/${VOICE}/timing.json`)).json(); } catch (e) { timing = {}; }
    Object.keys(timing).forEach((id) => loadBuf(id));
  }
  function loadBuf(id) {
    const key = VOICE + '/' + id;
    if (!buffers[key]) buffers[key] = fetch(BASE + `voice/${key}.mp3`).then((r) => r.arrayBuffer()).then((a) => ctx.decodeAudioData(a)).catch(() => null);
    return buffers[key];
  }

  // Wörter → <span>, mit Zeitfenstern aus timing.json (Sätze) bzw. geschätzt
  function wordsFor(id, text) {
    const t = timing[id];
    const sents = t ? t.sentences : [{ text, start: 0, end: text.length * 0.065 }];
    const words = [];
    sents.forEach((s) => {
      const ws = s.text.split(/\s+/).filter(Boolean);
      const total = ws.reduce((a, w) => a + w.length + 1, 0);
      let acc = 0;
      ws.forEach((w) => { const a = s.start + (s.end - s.start) * (acc / total); acc += w.length + 1; words.push({ w, a, b: s.start + (s.end - s.start) * (acc / total) }); });
    });
    return { words, secs: t ? t.secs : sents[0].end };
  }
  function renderWords(target, words) { target.innerHTML = words.map((x) => `<span class="rl-w">${esc(x.w)}</span> `).join(''); return [...target.querySelectorAll('.rl-w')]; }

  // Rem spricht: Ton abspielen, Mund + Untertitel folgen; resolved am Ende.
  const guard = (my) => (v) => { if (my !== epoch) throw new Error('abort'); return v; };
  function say(id, text, opts = {}) {
    const my = epoch;
    return new Promise(async (resolve) => {
      stopSpeech();
      if (FAST.on) { const { words } = wordsFor(id, text); [q.say, q.sub].forEach((t) => renderWords(t, words).forEach((s) => s.classList.add('on'))); return resolve(); }
      setState('speak');
      const { words, secs } = wordsFor(id, text);
      const targets = [];
      if (opts.toast) { toast.innerHTML = '<span class="rl-toast__who">REM</span><span class="rl-toast__t"></span>'; toast.classList.add('is-on'); targets.push(renderWords($('.rl-toast__t', toast), words)); }
      else {
        targets.push(renderWords(q.say, words));
        q.sub.className = 'rl-sub is-on'; q.sub.innerHTML = '<span class="rl-sub__who">Rem</span><span class="rl-sub__t"></span>';
        targets.push(renderWords($('.rl-sub__t', q.sub), words));
      }
      const buf = ctx ? await loadBuf(id) : null;
      const job = { done: false, src: null, raf: 0 };
      current = job;
      const finish = () => { if (job.done) return; job.done = true; cancelAnimationFrame(job.raf); lip.target = 0; targets.forEach((ws) => ws.forEach((s) => { s.classList.add('on'); s.classList.remove('now'); })); if (current === job) current = null; resolve(); };
      job.finish = finish;
      let t0;
      if (buf && ctx) {
        const src = ctx.createBufferSource(); src.buffer = buf; src.connect(analyser); job.src = src;
        src.onended = finish; t0 = ctx.currentTime; src.start();
      } else { t0 = performance.now() / 1000; setTimeout(finish, secs * 1000 + 200); }
      const tick = () => {
        if (job.done) return;
        const now = (buf && ctx) ? ctx.currentTime - t0 : performance.now() / 1000 - t0;
        if (buf && analyser) {
          analyser.getByteTimeDomainData(data);
          let sum = 0; for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
          lip.target = Math.min(1, Math.sqrt(sum / data.length) * 5.5);
        } else { lip.target = (Math.sin(now * 18) * .5 + .5) * .8 * (Math.random() * .4 + .6); }
        targets.forEach((ws) => ws.forEach((s, i) => { const w = words[i]; s.classList.toggle('on', now >= w.a); s.classList.toggle('now', now >= w.a && now < w.b); }));
        job.raf = requestAnimationFrame(tick);
      };
      tick();
    }).then(guard(my)).then(() => { if (!FAST.on && room.dataset.state === 'speak') setState('listen'); });
  }
  function stopSpeech() { if (current) { try { current.src && current.src.stop(); } catch (e) { /* noop */ } current.finish && current.finish(); current = null; } lip.target = 0; }

  // Du sprichst: Live-Transkript Wort für Wort, Orb zeigt Pegel.
  function you(text, opts = {}) {
    const my = epoch;
    return new Promise((resolve) => {
      q.you.hidden = false; q.you.classList.remove('is-gone');
      const ws = text.split(/\s+/);
      const spans = renderWords(q.youP, ws.map((w) => ({ w })));
      q.sub.className = 'rl-sub is-you is-on'; q.sub.innerHTML = '<span class="rl-sub__who">Du</span><span class="rl-sub__t"></span>';
      const subSpans = renderWords($('.rl-sub__t', q.sub), ws.map((w) => ({ w })));
      if (FAST.on) { spans.concat(subSpans).forEach((s) => s.classList.add('on')); return resolve(); }
      setState('listen'); room.classList.add('is-hearing'); hearing = true;
      let i = 0;
      const iv = setInterval(() => {
        q.orbBars.forEach((b) => b.style.setProperty('--h', Math.random().toFixed(2)));
        room.style.setProperty('--lvl', (Math.random() * .6).toFixed(2));
      }, 90);
      const step = () => {
        if (FAST.on || i >= ws.length) {
          spans.concat(subSpans).forEach((s) => s.classList.add('on'));
          clearInterval(iv); hearing = false; room.classList.remove('is-hearing'); q.orbBars.forEach((b) => b.style.setProperty('--h', 0)); room.style.setProperty('--lvl', 0);
          return later(opts.hold ?? 350).then(resolve, resolve);
        }
        if (my !== epoch) { clearInterval(iv); hearing = false; room.classList.remove('is-hearing'); return resolve(); }
        spans[i].classList.add('on'); subSpans[i].classList.add('on'); i++;
        setTimeout(step, 150 + Math.random() * 120);
      };
      setTimeout(step, 250);
    }).then(guard(my));
  }
  function fadeYou() { q.you.classList.add('is-gone'); }

  async function think(txt, ms = 900) {
    if (FAST.on) return;
    setState('think'); q.think.hidden = false; q.thinkTxt.textContent = txt;
    await later(ms);
    q.think.hidden = true;
  }

  /* ---------- Karten ---------- */
  function card(k, opts) {
    const t = T[k];
    const c = el('div', 'rl-card');
    c.style.setProperty('--c', t.c);
    c.innerHTML = `<div class="rl-card__head"><span class="rl-card__letter">${t.L}</span><span class="rl-card__title">${esc(opts.title || t.name)} <small>${t.dev}</small></span><span class="rl-card__tag rl-card__tag--${opts.tagKind}">${opts.tag}</span></div><div class="rl-card__more">${opts.body || ''}</div>`;
    q.cards.prepend(c);
    syncCards();
    c.addEventListener('click', (e) => { if (c.classList.contains('is-mini') && !e.target.closest('button')) { c.classList.remove('is-mini'); syncCards(); } });
    return c;
  }
  function dropCard(c) { if (!c || !c.isConnected) return; c.classList.add('is-out'); setTimeout(() => { c.remove(); syncCards(); }, 450); }
  function miniAll(except) { q.cards.querySelectorAll('.rl-card').forEach((c) => { if (c !== except) c.classList.add('is-mini'); }); syncCards(); }
  function syncCards() {
    room.classList.toggle('has-cards', !!q.cards.children.length);
    // offen bleibt nur die neueste (bzw. die, um die es gerade geht); ältere werden einzeilig
    const max = isWide() ? 3 : 1;
    const kids = [...q.cards.children];
    const focus = kids.find((c) => c.classList.contains('is-focus'));
    kids.forEach((c, i) => { if (focus ? c !== focus : i >= max) c.classList.add('is-mini'); else if (!room.classList.contains('has-panel') || isWide()) c.classList.remove('is-mini'); });
    requestAnimationFrame(placePanel);
  }

  /* ---------- Paneel ---------- */
  let panelKind = null;
  const isWide = () => window.innerWidth >= 700;
  function placePanel() {
    if (isWide()) return;
    const cardsBottom = q.cards.getBoundingClientRect().bottom;
    const minTop = cardsBottom + 170; // Platz für Rems Gesicht
    panelTopVal = Math.max(window.innerHeight * .34, Math.min(minTop, window.innerHeight * .5));
    room.style.setProperty('--rl-panel-top', panelTopVal + 'px');
    if (panelKind && frameMode === 'close') setTimeout(() => fit('close'), 30);
  }
  /** Font size so one terminal row fills the panel's width exactly (like the real terminal card). */
  let termRatio = 0;
  function fitTermPanel(toBottom) {
    const el = q.pBody.querySelector('.rl-term.is-live');
    if (!el) return;
    const lines = [...el.querySelectorAll('.ln')];
    const cols = Number(el.dataset.cols) || Math.max(20, ...lines.map((l) => l.textContent.length));
    if (!termRatio) {
      const c = document.createElement('canvas').getContext('2d');
      c.font = '500 100px ui-monospace, "SF Mono", Menlo, monospace';
      termRatio = c.measureText('0'.repeat(50)).width / 50 / 100;
    }
    const cs = getComputedStyle(el);
    const avail = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
    const size = Math.max(6, Math.min(12.5, avail / (cols * termRatio)));
    el.style.fontSize = size.toFixed(2) + 'px';
    if (toBottom) {
      // The body scrolls smoothly: a jump to the newest line must not animate (it restarted each frame).
      q.pBody.style.scrollBehavior = 'auto';
      q.pBody.scrollTop = q.pBody.scrollHeight;
      q.pBody.style.scrollBehavior = '';
    }
  }
  window.addEventListener('resize', () => fitTermPanel(false));

  function openPanel(kind, title, body, foot = '') {
    panelKind = kind;
    q.pTitle.innerHTML = title; q.pBody.innerHTML = body; q.pFoot.innerHTML = foot; q.pActs.innerHTML = foot; q.pBody.scrollTop = 0;
    room.classList.add('has-panel');
    if (!isWide()) { miniAll(q.cards.querySelector('.is-focus')); placePanel(); setTimeout(() => fit('close'), 60); }
  }
  function closePanel() {
    if (isWide()) { showOverview(true); return; }
    panelKind = null; room.classList.remove('has-panel'); q.sub.className = 'rl-sub';
    setTimeout(() => fit('full'), 80);
  }

  const panelHead = (k, title, extra = '') => `<span class="rl-card__letter" style="background:${T[k].c}">${T[k].L}</span><span>${esc(title)}</span>${extra}`;

  function showTerminalT() {
    const t = T.T;
    openPanel('term', panelHead('T', t.name, `<span class="rl-cli">${t.cli}</span><span class="rl-devtag">${t.dev}</span>`), `
      <div class="rl-term">
        <div class="ln"><span class="dim">~/Desktop/tms-terminal $</span> claude</div>
        <div class="ln"><span class="acc">●</span> Ich ergänze die Bild-Kompression für Uploads.</div>
        <div class="ln"><span class="acc">●</span> <span class="bold">Read</span> server/src/upload/upload.handler.ts <span class="dim">(212 Zeilen)</span></div>
        <div class="ln"><span class="acc">●</span> <span class="bold">Update</span> server/src/upload/upload.handler.ts</div>
        <div class="ln"><span class="ok">   + import sharp from 'sharp';</span></div>
        <div class="ln"><span class="ok">   + const small = await sharp(buf).resize(2048).webp().toBuffer();</span></div>
        <div class="ln" data-m="cmd"><span class="warn">●</span> <span class="bold">Bash</span> npm install sharp@0.34.2</div>
        <div class="box" data-m="box">
          <div class="ln bold">Befehl ausführen?</div>
          <div class="ln">  npm install sharp@0.34.2</div>
          <div class="ln dim">  Neues Paket für die Bild-Kompression</div>
          <div class="ln">&nbsp;</div>
          <span class="opt" data-o="1">  1  Ja</span>
          <span class="opt" data-o="2">  2  Ja, npm install nicht mehr nachfragen</span>
          <span class="opt" data-o="3">  3  Nein, anders lösen</span>
        </div>
      </div>`, `<button class="rl-btn">${ic('term', 2)} Im Terminal öffnen</button>`);
    setTimeout(() => { q.pBody.querySelector('[data-m="cmd"]').classList.add('is-mark'); q.pBody.querySelector('[data-m="box"]').classList.add('is-mark'); }, 500);
    setTimeout(() => { q.pBody.scrollTop = q.pBody.scrollHeight; }, 700);
  }

  function showRecapP() {
    openPanel('recap', panelHead('P', 'Pinterest Scraper', '<small>letzte 14 Min</small>'), `
      <div class="rl-recap">
        <div class="rl-sum"><b class="ok">27/27 Tests grün</b> · 2 Dateien · 14 Min</div>
        <div class="rl-steps">
          <div class="rl-step"><i>1</i><span>Parser warf bei 404 einen Fehler</span></div>
          <div class="rl-step"><i>2</i><span>Repariert: 404 gibt jetzt eine leere Liste</span></div>
          <div class="rl-step"><i>3</i><span>Test ergänzt, alles grün</span></div>
        </div>
        <div class="rl-next"><b>Als Nächstes:</b> Preview-Deployment prüfen</div>
      </div>`, `<button class="rl-btn">${ic('eye', 2)} Verlauf</button><button class="rl-btn">${ic('term', 2)} Terminal</button>`);
  }
  async function revealSteps(total) {
    const steps = [...q.pBody.querySelectorAll('.rl-step')];
    for (let i = 0; i < steps.length; i++) { steps[i].classList.add('on'); await later(total / steps.length); }
  }

  const VERLAUF_PAGE = `
    <div class="pg">
      <div class="pg__hero"><h1>Verlauf &amp; Änderungen</h1><p>Mockup · TMS Terminal · Lesemodus für alle CLIs</p></div>
      <div class="pg__sec"><h2>Runden</h2>
        <div class="pg__round"><b>„Mach den Lesemodus für Codex fertig“</b>Codex · 6 Schritte · 3 Dateien</div>
        <div class="pg__round"><b>„Diff wie in VS Code zeigen“</b>Claude · 11 Schritte · 5 Dateien</div>
        <div class="pg__round"><b>„iCloud-Stubs überspringen“</b>Claude · 4 Schritte · 1 Datei</div>
        <div class="pg__ph"></div><div class="pg__ph"></div>
      </div>
      <div class="pg__sec" id="pgChanges"><h2>Änderungen</h2>
        <div class="pg__diff" id="pgDiff1"><header>server/src/reader/snapshots.ts <span>+24 −3</span></header>
          <div>  const stubs = list.filter(isDataless);</div>
          <div class="d">- execSync('git add -A', { cwd });</div>
          <div class="a">+ for (const f of real) index.add(f);</div>
          <div class="a">+ ghosts.save(stubs);</div>
          <div>  return commitTree(index);</div>
        </div>
        <div class="pg__diff"><header>liquid-deck/verlauf.js <span>+61 −12</span></header>
          <div class="a">+ function renderDiff(patch) {</div>
          <div class="a">+   return hunks(patch).map(row).join('');</div>
          <div class="a">+ }</div>
        </div>
        <div class="pg__ph"></div><div class="pg__ph"></div><div class="pg__ph"></div>
      </div>
    </div>`;
  function showBrowser() {
    openPanel('browser', `<span class="rl-chip__fav" style="--c:#1971c2;background:#1971c2">${ic('globe', 2.4).replace('<svg', '<svg width="11" height="11"')}</span><span>Browser</span><small>Tabs nach Sitzung</small>`, `
      <div class="rl-br">
        <div class="rl-br__groups">
          <div class="rl-grp is-focus" style="--c:${T.T.c}"><span class="rl-grp__lbl"><i style="--c:${T.T.c}">T</i>TMS</span><span class="rl-tab is-on" style="--c:${T.T.c}">Verlauf <span class="rl-live">LIVE</span></span><span class="rl-tab">:4321</span></div>
          <div class="rl-grp" style="--c:${T.P.c}"><span class="rl-grp__lbl"><i style="--c:${T.P.c}">P</i>Pinterest</span><span class="rl-tab">Preview</span></div>
          <div class="rl-grp" style="--c:${T.G.c}"><span class="rl-grp__lbl"><i style="--c:${T.G.c}">G</i>Arena</span><span class="rl-tab">:5173</span></div>
        </div>
        <div class="rl-br__url"><span><b>macbook-pro-2</b>.ts.net:8541/verlauf/</span><span class="rl-live">LIVE · vor 2 Min</span></div>
        <div class="rl-br__view"><div class="rl-br__page">${VERLAUF_PAGE}</div><div class="rl-pointer"><span>Rem zeigt</span></div></div>
      </div>`, `<button class="rl-btn">${ic('ext', 2)} Groß öffnen</button><button class="rl-btn">${ic('term', 2)} Zur Sitzung</button>`);
  }
  async function browserTour() {
    const br = q.pBody.querySelector('.rl-br');
    if (!br) return;
    await later(900); br.classList.add('is-focus');
    await later(2600);
    const page = q.pBody.querySelector('.rl-br__page'), target = q.pBody.querySelector('#pgDiff1'), ptr = q.pBody.querySelector('.rl-pointer');
    page.scrollTo({ top: target.offsetTop - 60, behavior: FAST.on ? 'auto' : 'smooth' });
    await later(900);
    const view = q.pBody.querySelector('.rl-br__view').getBoundingClientRect(), r = target.getBoundingClientRect();
    ptr.style.transform = `translate(${view.width * .5}px, ${view.height * .85}px)`;
    ptr.classList.add('on');
    await later(60);
    ptr.style.transform = `translate(${r.left - view.left + r.width * .62}px, ${r.top - view.top + 52}px)`;
    target.classList.add('pg-hl');
  }

  // Schlicht: eine Zeile je Terminal, sonst nichts.
  function showOverview(silent) {
    const INFO = {
      P: () => T.P.st === 'done' ? ['Parser repariert, Tests grün', 'fertig', 'var(--rl-ok)'] : ['repariert den Parser', 'arbeitet', 'var(--rl-listen)'],
      T: () => T.T.st === 'wait' ? ['will sharp installieren', 'wartet', 'var(--rl-wait)'] : ['Bild-Kompression', 'arbeitet', 'var(--rl-listen)'],
      D: () => T.D.st === 'ask' ? ['fragt nach der Domain', 'fragt', 'var(--rl-wait)'] : ['deployt Preview', 'arbeitet', 'var(--rl-listen)'],
      G: () => T.G.st === 'done' ? ['Build fertig, 60+ FPS', 'fertig', 'var(--rl-ok)'] : ['baut mit neuem Shader', '~2 Min', 'var(--rl-pink)'],
      W: () => ['PowerShell', 'ruht', 'var(--rl-faint)'],
    };
    openPanel('overview', `<span>Terminals</span><small>5 · Mac + Windows</small>`, `<div class="rl-ov">${['P', 'G', 'T', 'D', 'W'].map((k) => {
      const [txt, st, col] = INFO[k]();
      return `<div class="rl-tl" data-k="${k}"><span class="rl-dot" data-st="${T[k].st}" style="--c:${T[k].c}">${T[k].L}</span><span class="rl-tl__t"><b>${esc(T[k].name)}</b><small>${txt}</small></span><span class="rl-tl__st" style="color:${col}">${st}</span></div>`;
    }).join('')}</div>`, '');
    [...q.pBody.querySelectorAll('.rl-tl')].forEach((p, i) => setTimeout(() => p.classList.add('on'), silent ? 0 : 100 + i * 90));
  }

  function showLearn() {
    openPanel('learn', `<span class="rl-chip__fav" style="background:#ff8fc8">${ic('book', 2.4).replace('<svg', '<svg width="11" height="11"')}</span><span>Russisch mit Rem</span><small>Lektion 1 · Begrüßung</small>`, `
      <div class="rl-learn">
        <div class="rl-flash"><span class="rl-flash__n">1 / 8</span><div class="rl-flash__ru">Привет</div><div class="rl-flash__tr">priwjet</div><div class="rl-flash__de">Hallo (locker, unter Freunden)</div></div>
        <div class="rl-syl"><span data-s="1">При</span><span data-s="2">вет</span></div>
        <div class="rl-meter">
          <div class="rl-meter__row"><b>Aussprache</b><span class="rl-meter__bar"><i data-m="a"></i></span><span data-v="a">–</span></div>
        </div>
      </div>`, `<button class="rl-btn">${ic('mic', 2)} Nochmal</button><button class="rl-btn rl-btn--rem">${ic('next', 2)} Nächstes Wort</button>`);
  }
  function rateLearn() {
    const set = (k, v) => { const b = q.pBody.querySelector(`[data-m="${k}"]`); if (b) { b.style.width = v + '%'; q.pBody.querySelector(`[data-v="${k}"]`).textContent = v + ' %'; } };
    set('a', 86);
    const s1 = q.pBody.querySelector('[data-s="1"]'), s2 = q.pBody.querySelector('[data-s="2"]');
    s1 && s1.classList.add('ok'); s2 && s2.classList.add('hm');
  }

  /* ==========================================================================
     Drehbuch
     ========================================================================== */
  const FAST = { on: false };
  let epoch = 0;
  const pend = new Set();
  function later(ms) {
    if (FAST.on) return Promise.resolve();
    return new Promise((res, rej) => { const o = { res, rej }; o.t = setTimeout(() => { pend.delete(o); res(); }, ms); pend.add(o); });
  }
  function flushLater() { pend.forEach((o) => { clearTimeout(o.t); o.res(); }); pend.clear(); }
  function abortLater() { pend.forEach((o) => { clearTimeout(o.t); o.rej(new Error('abort')); }); pend.clear(); }
  let orbWaiter = null;
  // Wartet auf einen Klick ODER Zeitablauf (dann „sagt“ der Nutzer es per Stimme)
  function waitFor(btn, ms) {
    if (FAST.on) return Promise.resolve('auto');
    const my = epoch;
    return new Promise((res) => {
      let done = false;
      const fin = (how) => { if (done) return; done = true; res(how); };
      btn && btn.addEventListener('click', () => fin('tap'), { once: true });
      orbWaiter = () => fin('voice');
      later(ms).then(() => fin('voice'), () => fin('abort'));
    });
  }

  let permCard = null, doneCardP = null, askCard = null;

  const STEPS = [
    { n: 'Begrüßung', run: async () => {
      setState('listen'); renderRadar();
      gesture(3); face('sparkle'); hearts(4);
      await later(900);
      setSt('P', 'done');
      doneCardP = card('P', { tag: 'fertig', tagKind: 'done', body: `<div class="rl-card__body">27/27 Tests grün</div>` });
      lookAt(doneCardP);
      await later(600);
      setSt('T', 'wait');
      permCard = card('T', { tag: 'wartet', tagKind: 'wait', body: `<div class="rl-card__body"><code class="rl-code">npm install sharp@0.34.2</code><div class="rl-why">${ic('alert', 2)}<span>Neues Paket – Auto-Approve greift nicht</span></div></div><div class="rl-card__acts"><button class="rl-btn rl-btn--rem" data-yes>${ic('check', 2.4)} Ja drücken</button><button class="rl-btn">Nein</button></div>` });
      await later(400); lookAt(null); face('smile');
      await say('greet', 'Привет! Na, da bist du ja endlich. Fünf Terminals laufen. Eins ist gerade fertig geworden, und eins wartet auf dich.');
    } },
    { n: 'Recap', run: async () => {
      await you('Was ist bei Pinterest passiert?');
      fadeYou();
      await think('liest den Verlauf von P …', 1100);
      showRecapP(); lookAt(q.panel); face('neutral');
      const p = say('recap', 'Claude hat den Parser repariert, alle Tests sind grün. Als Nächstes will es das Preview-Deployment prüfen.');
      revealSteps(6500).catch(() => {});
      gesture(1);
      await p;
      lookAt(null);
    } },
    { n: 'Freigabe', run: async () => {
      if (permCard) { permCard.classList.remove('is-mini'); permCard.classList.add('is-focus'); syncCards(); }
      showTerminalT(); lookAt(permCard); face('worried');
      await say('perm_ask', 'Beim TMS Server will Claude ein neues Paket installieren. Das Auto-Approve greift hier nicht. Soll ich für dich Ja drücken?');
      setState('wait', 'wartet auf dich'); face('neutral');
      const yes = permCard && permCard.querySelector('[data-yes]');
      const how = await waitFor(yes, 2600);
      if (how === 'voice') { await you('Ja, mach.', { hold: 200 }); fadeYou(); }
      if (yes) yes.classList.add('is-pressed');
      const opt = q.pBody.querySelector('[data-o="1"]'); opt && opt.classList.add('is-sel');
      await later(500);
      if (permCard) {
        permCard.classList.remove('is-focus');
        permCard.querySelector('.rl-card__tag').className = 'rl-card__tag rl-card__tag--done'; permCard.querySelector('.rl-card__tag').textContent = 'erledigt';
        const acts = permCard.querySelector('.rl-card__acts'); acts && acts.remove();
        permCard.querySelector('.rl-card__more').insertAdjacentHTML('beforeend', `<div class="rl-card__done">${ic('check', 2.6)} Ja gedrückt</div>`);
      }
      setSt('T', 'running');
      gesture(5); face('smile'); hearts(4);
      await say('perm_done', 'Erledigt. Siehst du, ohne mich geht\'s eben nicht.');
      await later(400);
      dropCard(permCard); dropCard(doneCardP);
      closePanel();
    } },
    { n: 'Quellen', run: async () => {
      face('smile');
      q.chips.innerHTML = `<button class="rl-chip rl-chip--src" data-act="srcs">${ic('link', 2.2)} 5 Quellen · Qwen Live</button>`;
      const p = say('sources', 'Ich hab dir fünf Quellen zu Qwen Live rausgesucht. Die liegen unten, vorlesen muss ich die Links ja nicht.');
      await later(2600);
      openSources();
      await p;
    } },
    { n: 'Wörtlich senden', run: async () => {
      closeSources();
      const words = 'Bau das nochmal mit dem neuen Shader und prüf, ob die Framerate über sechzig bleibt.';
      await you('Schreib an Game Build: ' + words, { hold: 300 });
      fadeYou();
      const c = card('G', { tag: 'wörtlich', tagKind: 'send', body: `<div class="rl-verb"><div class="rl-verb__label">${ic('quote', 2.2)} Wörtlich</div><div class="rl-verb__text">${esc(words)}</div><div class="rl-verb__bar"><svg class="rl-ring" viewBox="0 0 26 26" style="--t:3s"><circle class="bg" cx="13" cy="13" r="11"/><circle class="fg" cx="13" cy="13" r="11"/></svg><span class="rl-verb__hint">sendet in 3 s …</span><button class="rl-btn" data-stop>${ic('stop', 2)} Stopp</button></div></div>` });
      lookAt(c);
      await later(80); c.querySelector('.rl-ring').classList.add('is-run');
      await later(3000);
      c.querySelector('.rl-verb__bar').outerHTML = `<div class="rl-card__done">${ic('send', 2.2)} Gesendet</div>`;
      c.querySelector('.rl-card__tag').className = 'rl-card__tag rl-card__tag--done'; c.querySelector('.rl-card__tag').textContent = 'gesendet';
      setSt('G', 'running');
      lookAt(null);
      await say('verbatim_done', 'Ist raus, Wort für Wort. Ich hab nichts verändert, versprochen.');
      await later(1400); dropCard(c);
    } },
    { n: 'Browser', run: async () => {
      await you('Zeig mir das Mockup vom Verlauf.');
      fadeYou();
      await think('sucht offene Mockups …', 900);
      showBrowser(); lookAt(q.panel); face('sparkle');
      const p = say('browser', 'Hier ist das Verlauf-Mockup, live über Tailscale. Ich scroll dir zu den Änderungen.');
      browserTour().catch(() => {});
      await p;
      await later(900);
    } },
    { n: 'Rückfrage', run: async () => {
      setSt('D', 'ask');
      askCard = card('D', { tag: 'fragt', tagKind: 'ask', body: `<div class="rl-card__body"><b>Wohin deployen?</b></div><div class="rl-opts"><div class="rl-opt" data-o="1"><i>1</i>Preview</div><div class="rl-opt" data-o="2"><i>2</i>Produktion</div></div>` });
      askCard.classList.add('is-focus'); syncCards();
      lookAt(askCard); gesture(0); face('surprised');
      await later(500);
      await say('interrupt', 'Oh, kurz dazwischen! Deploy Watch fragt: Preview oder Produktion?');
      setState('wait', 'wartet auf dich'); face('neutral');
      const opt1 = askCard.querySelector('[data-o="1"]');
      const how = await waitFor(opt1, 2200);
      if (how === 'voice') { await you('Preview.', { hold: 150 }); fadeYou(); }
      opt1.classList.add('is-chosen'); askCard.classList.remove('is-focus');
      askCard.querySelector('.rl-card__tag').className = 'rl-card__tag rl-card__tag--done'; askCard.querySelector('.rl-card__tag').textContent = 'beantwortet';
      setSt('D', 'running'); face('smile');
      await say('answer_done', 'Gemacht, Preview ist raus.');
      await later(900); dropCard(askCard);
    } },
    { n: 'Übersicht', run: async () => {
      await you('Was läuft gerade alles?');
      fadeYou();
      await think('fragt 5 Terminals auf 2 Geräten ab …', 900);
      showOverview(); lookAt(q.panel); face('neutral'); gesture(2);
      const hl = async (k, ms) => { await later(ms); q.pBody.querySelectorAll('.rl-tl').forEach((p) => p.classList.toggle('is-hl', p.dataset.k === k)); };
      const p = say('overview', 'Pinterest ist fertig, Game Build braucht noch etwa zwei Minuten. Der Rest läuft ruhig.');
      hl('P', 900).then(() => hl('G', 1500)).then(() => hl('', 2600)).catch(() => {});
      await p;
      lookAt(null);
    } },
    { n: 'Russisch', run: async () => {
      await you('Lass uns ein bisschen Russisch üben.');
      fadeYou();
      q.mode.hidden = false; face('sparkle'); gesture(3); hearts(4);
      showLearn();
      await say('learn', 'Sehr gern! Erstes Wort: Привет. Das heißt Hallo. Sag mal nach!');
      setState('wait', 'wartet auf dich');
      await later(500);
      await you('Привет.', { hold: 200 });
      fadeYou();
      rateLearn(); face('smile'); gesture(5); hearts(4);
      await say('learn_good', 'Молодец! Noch ein bisschen weicher am Ende. So wie ich es sage.');
      await later(800);
    } },
    { n: 'Hintergrund', run: async () => {
      q.mode.hidden = true; closePanel();
      await later(500);
      minimize();
      await later(1200);
      setSt('G', 'done');
      face('sparkle'); gesture(3);
      await say('bg', 'Ich bin noch da, auch wenn du mich nicht siehst. Game Build ist fertig, alles stabil über sechzig Bildern pro Sekunde.', { toast: true });
      await later(1200);
      toast.classList.remove('is-on');
    } },
    { n: 'Ende', run: async () => { endcard.classList.add('is-on'); } },
  ];

  function openSources() {
    q.srcs.innerHTML = SOURCES.map((s, i) => `<div class="rl-src" style="animation-delay:${i * 70}ms"><span class="rl-chip__fav" style="--c:${s.c};background:${s.c}">${s.fav}</span><span class="rl-src__t">${esc(s.t)}<small>${s.d}</small></span>${ic('ext', 2)}</div>`).join('');
  }
  function closeSources() { q.srcs.innerHTML = ''; q.chips.innerHTML = ''; }

  /* ---------- Stimme wählen ---------- */
  const picker = el('div', 'rl-picker');
  room.appendChild(picker);
  function renderPicker() {
    picker.innerHTML = `<div class="rl-picker__card"><div class="rl-picker__h"><b>Rems Stimme</b><span>Russisch, spricht auch Deutsch</span><button class="rl-iconbtn" data-pk="close" aria-label="Schließen">${ic('x', 2.2)}</button></div>
      ${VOICES.map((v) => `<div class="rl-voice${v.id === VOICE ? ' is-on' : ''}" data-v="${v.id}">
        <div class="rl-voice__t"><b>${v.name}</b><small>${v.desc}</small></div>
        <button class="rl-btn" data-pk="de" data-v="${v.id}">${ic('play', 2.2)} DE</button>
        <button class="rl-btn" data-pk="ru" data-v="${v.id}">${ic('play', 2.2)} RU</button>
        <button class="rl-btn ${v.id === VOICE ? 'rl-btn--go' : ''}" data-pk="pick" data-v="${v.id}">${v.id === VOICE ? ic('check', 2.6) : 'Nehmen'}</button>
      </div>`).join('')}</div>`;
  }
  async function playSample(url) {
    await initAudio().catch(() => {});
    stopSpeech(); epoch++; abortLater(); orbWaiter = null; running = false; updDemo();
    const buf = await fetch(url).then((r) => r.arrayBuffer()).then((a) => ctx.decodeAudioData(a)).catch(() => null);
    if (!buf) return;
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(analyser);
    const job = { done: false, src }; current = job; setState('speak'); face('smile');
    job.finish = () => { job.done = true; lip.target = 0; if (current === job) current = null; setState('listen'); };
    src.onended = job.finish; src.start();
    const tick = () => { if (job.done) return; analyser.getByteTimeDomainData(data); let sum = 0; for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; } lip.target = Math.min(1, Math.sqrt(sum / data.length) * 5.5); requestAnimationFrame(tick); };
    tick();
  }
  picker.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pk]');
    if (!b) { if (e.target === picker) picker.classList.remove('is-on'); return; }
    const v = b.dataset.v;
    if (b.dataset.pk === 'close') picker.classList.remove('is-on');
    else if (b.dataset.pk === 'de' || b.dataset.pk === 'ru') playSample(BASE + `voices/${v}_${b.dataset.pk}.mp3`);
    else if (b.dataset.pk === 'pick') {
      VOICE = v; localStorage.setItem('rem-voice', v); renderPicker();
      await initAudio().catch(() => {});
      setTimeout(() => { picker.classList.remove('is-on'); resetScene(); runFrom(0); }, 450);
    }
  });

  /* ---------- Ablaufsteuerung ---------- */
  let stepIdx = 0, running = false, auto = true;
  function updDemo() { q.demoN.textContent = `${Math.min(stepIdx + 1, STEPS.length)}/${STEPS.length}`; q.demoToggle.innerHTML = ic(auto ? 'pause' : 'play', 2.4); }
  async function runFrom(i) {
    const my = ++epoch; stepIdx = i; running = true; updDemo();
    while (stepIdx < STEPS.length && my === epoch) {
      updDemo();
      try { await STEPS[stepIdx].run(); } catch (e) { if (e.message !== 'abort') console.error(e); }
      FAST.on = false;
      if (my !== epoch) return;
      stepIdx++;
      if (stepIdx >= STEPS.length) break;
      if (!auto) { running = false; updDemo(); return; }
      try { await later(900); } catch (e) { return; }
    }
    running = false; updDemo();
  }
  function skip() {
    if (running) { FAST.on = true; stopSpeech(); flushLater(); if (orbWaiter) { const w = orbWaiter; orbWaiter = null; w(); } }
    else if (stepIdx < STEPS.length) runFrom(stepIdx);
  }
  function resetScene() {
    epoch++; FAST.on = false; stopSpeech(); abortLater(); orbWaiter = null;
    Object.assign(T.P, { st: 'running' }); Object.assign(T.T, { st: 'running' }); Object.assign(T.D, { st: 'running' }); Object.assign(T.G, { st: 'running' }); Object.assign(T.W, { st: 'idle' });
    q.cards.innerHTML = ''; q.say.innerHTML = ''; q.you.hidden = true; q.mode.hidden = true; q.think.hidden = true; closeSources();
    panelKind = null; room.classList.remove('has-panel', 'has-cards', 'is-hearing'); q.sub.className = 'rl-sub';
    endcard.classList.remove('is-on'); toast.classList.remove('is-on');
    renderRadar(); setState('listen'); face('neutral');
    if (isWide()) showOverview(true);
  }

  /* ---------- Öffnen / Minimieren / Beenden ---------- */
  function open() {
    document.body.classList.add('rl-open'); document.body.classList.remove('rl-bg');
    room.classList.add('is-open'); bubble.classList.remove('is-on'); endcard.classList.remove('is-on');
    if (q.canvas.parentElement !== q.ava) { q.ava.prepend(q.canvas); if (app) { app.resizeTo = q.ava; app.resize(); } }
    setTimeout(() => fit(panelKind && !isWide() ? 'close' : 'full', true), 30);
  }
  function minimize() {
    room.classList.remove('is-open'); document.body.classList.remove('rl-open'); document.body.classList.add('rl-bg');
    bubble.appendChild(q.canvas); bubble.classList.add('is-on'); applyCirclePos();
    if (app) { app.resizeTo = bubble; app.resize(); }
    setTimeout(() => fitBubble(), 30);
  }
  // Gesicht füllt die Blase (gleicher Ausschnitt wie rem-face.png)
  function fitBubble() {
    if (!model) return;
    if (tween) cancelAnimationFrame(tween);
    frameMode = 'bubble';
    const W = bubble.clientWidth || 78, s = (W * 4.2) / baseH;
    model.scale.set(s); model.position.set((W - baseW * s) / 2, -0.47 * W);
  }
  function endCall() { resetScene(); room.classList.remove('is-open'); document.body.classList.remove('rl-open', 'rl-bg'); bubble.classList.remove('is-on'); stepIdx = 0; updDemo(); q.start.classList.remove('is-gone'); }

  let started = false;
  async function start() {
    q.start.classList.add('is-gone');
    await initAudio().catch(() => {});
    if (!started) { started = true; resetScene(); runFrom(0); }
  }
  async function enter() {
    open();
    if (!started) { await start(); }
  }

  /* ---------- Klicks ---------- */
  room.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const a = b.dataset.act;
    if (a === 'history') { openHist(); return; }
    if (a === 'min') minimize();
    else if (a === 'overview') { showOverview(); }
    else if (a === 'closePanel') closePanel();
    // Live, the real handler owns the button (it ran first and read the old state: mute sent "on").
    else if (a === 'mute' && !liveInstalled) { b.classList.toggle('is-off'); b.innerHTML = ic(b.classList.contains('is-off') ? 'micOff' : 'mic'); }
    else if (a === 'orb') { if (orbWaiter) { const w = orbWaiter; orbWaiter = null; w(); } else if (current) { stopSpeech(); setState('listen'); } }
    else if (a === 'end') endCall();
    else if (a === 'start') start();
    else if (a === 'srcs') { q.srcs.innerHTML ? (q.srcs.innerHTML = '') : openSources(); }
    else if (a === 'demoToggle') { auto = !auto; updDemo(); if (auto && !running && stepIdx < STEPS.length) runFrom(stepIdx); }
    else if (a === 'demoNext') skip();
    else if (a === 'demoRestart') { resetScene(); runFrom(0); }
    else if (a === 'voice') { renderPicker(); picker.classList.add('is-on'); }
  });
  endcard.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'back') { endcard.classList.remove('is-on'); open(); }
    if (b.dataset.act === 'demoRestart') { endcard.classList.remove('is-on'); open(); resetScene(); runFrom(0); }
  });
  bubble.addEventListener('click', open);
  fab.addEventListener('click', () => { initAudio().catch(() => {}); enter(); });
  window.addEventListener('resize', () => { if (room.classList.contains('is-open')) { placePanel(); fit(panelKind && !isWide() ? 'close' : 'full', true); if (isWide() && !panelKind) showOverview(true); } });

  /* ---------- Die App-eigene Rückfrage-Simulation übernimmt hier Rem ---------- */
  if (!LIVE && window.TMSSim && window.TMS_DATA) {
    const orig = TMSSim.createSession;
    TMSSim.createSession = (script, o) => (script === TMS_DATA.demo.questionScript ? { state: 'idle', on() { return this; }, start() {}, respond() {}, reset() {} } : orig(script, o));
  }


  /* ==========================================================================
     LIVE: the real room. React Native drives it through window.RemRoom; what
     the user does goes out through window.__remOut(type, payload).
     ========================================================================== */
  let liveInstalled = false;
  function installLive() {
    liveInstalled = true;
    const out = (type, payload) => { try { window.__remOut && window.__remOut(type, payload || {}); } catch (e) { /* noop */ } };
    // Holding the circle (outside the room) = talk; the bubble shows "…" at once, RN fills it.
    onCircleHold = (down) => { if (down) talkSay({ you: '' }); out('hold', { down, where: 'circle' }); };
    let terms = [];
    let avatarReady = null;
    const PALETTE = ['#e8590c', '#1971c2', '#2f9e44', '#9c36b5', '#c2255c', '#0c8599', '#e67700', '#5f3dc4'];
    const colorOf = (s) => { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; };
    const letterOf = (name) => (String(name).trim()[0] || 'T').toUpperCase();
    const devTag = (d) => (/win/i.test(d) ? 'WIN' : /mac/i.test(d) ? 'MAC' : String(d || '').slice(0, 6).toUpperCase());
    const ST = { working: ['arbeitet', 'var(--rl-listen)'], done: ['fertig', 'var(--rl-ok)'], waiting: ['wartet', 'var(--rl-wait)'], asking: ['fragt', 'var(--rl-wait)'], idle: ['ruht', 'var(--rl-faint)'] };
    const dotSt = { working: 'running', done: 'done', waiting: 'wait', asking: 'ask', idle: 'idle' };

    function radar() {
      const byDev = {};
      terms.forEach((t) => { (byDev[t.device] = byDev[t.device] || []).push(t); });
      q.radar.innerHTML = Object.values(byDev).map((list) => list.map((t) => `<span class="rl-dot" data-k="${esc(t.id)}" data-st="${dotSt[t.state] || 'idle'}" style="--c:${colorOf(t.name)}">${esc(letterOf(t.name))}</span>`).join('')).join('<span class="rl-radar__sep"></span>');
      const waiting = terms.filter((t) => t.state === 'waiting' || t.state === 'asking').length;
      $('.rl-fab__badge', fab).textContent = waiting || '';
      $('.rl-fab__badge', fab).style.display = waiting ? '' : 'none';
    }
    function overview(silent) {
      openPanel('overview', `<span>Terminals</span><small>${terms.length} · ${[...new Set(terms.map((t) => devTag(t.device)))].join(' + ')}</small>`, `<div class="rl-ov">${terms.map((t) => {
        const [st, col] = ST[t.state] || ST.idle;
        return `<div class="rl-tl on" data-k="${esc(t.id)}"><span class="rl-dot" data-st="${dotSt[t.state] || 'idle'}" style="--c:${colorOf(t.name)}">${esc(letterOf(t.name))}</span><span class="rl-tl__t"><b>${esc(t.name)}</b><small>${esc(t.prompt ? t.prompt.question : t.line || t.cli || devTag(t.device))}</small></span><span class="rl-tl__st" style="color:${col}">${st}</span></div>`;
      }).join('') || '<p class="rl-empty">Keine Terminals offen.</p>'}</div>`, '');
      if (!silent) [...q.pBody.querySelectorAll('.rl-tl')].forEach((p, i) => { p.classList.remove('on'); setTimeout(() => p.classList.add('on'), 60 + i * 70); });
    }
    // Overview button in the header and the control bar uses the live list.
    showOverview = overview; // eslint-disable-line no-func-assign

    /* ---- cards ---- */
    const byTerminal = new Map();
    function liveCard(c) {
      const old = byTerminal.get(c.terminal);
      if (old && old.isConnected) old.remove();
      const el_ = document.createElement('div');
      el_.className = 'rl-card';
      el_.style.setProperty('--c', colorOf(c.name));
      const kind = { ok: 'done', wait: 'wait', ask: 'ask', info: 'send' }[c.tagKind] || 'done';
      let body = '';
      if (c.done) body = `${c.body ? `<div class="rl-card__body">${esc(c.body)}</div>` : ''}<div class="rl-card__done">${ic('check', 2.6)} ${esc(c.done)}</div>`;
      else if (c.tagKind === 'wait') body = `<div class="rl-card__body">${c.body ? `<code class="rl-code">${esc(c.body)}</code>` : ''}<div class="rl-why">${ic('alert', 2)}<span>Auto-Approve greift nicht</span></div></div><div class="rl-card__acts"><button class="rl-btn rl-btn--rem" data-yes>${ic('check', 2.4)} Ja drücken</button><button class="rl-btn" data-no>Nein</button></div>`;
      else if (c.tagKind === 'ask') body = `<div class="rl-card__body"><b>${esc(c.body)}</b></div>${(c.options || []).length ? `<div class="rl-opts">${c.options.map((o, i) => `<div class="rl-opt" data-o="${i + 1}"><i>${i + 1}</i>${esc(o)}</div>`).join('')}</div>` : ''}`;
      else body = c.body ? `<div class="rl-card__body">${esc(c.body)}</div>` : '';
      el_.innerHTML = `<div class="rl-card__head"><span class="rl-card__letter">${esc(letterOf(c.name))}</span><span class="rl-card__title">${esc(c.name)} <small>${esc(devTag(c.device))}</small></span><span class="rl-card__tag rl-card__tag--${kind}">${esc(c.tag)}</span></div><div class="rl-card__more">${body}</div>`;
      el_.addEventListener('click', (e) => {
        if (e.target.closest('[data-yes]')) { e.target.closest('[data-yes]').classList.add('is-pressed'); out('type', { text: `Ja, drück bei ${c.name} für mich.` }); return; }
        if (e.target.closest('[data-no]')) { dropCard(el_); return; }
        const opt = e.target.closest('[data-o]');
        if (opt) { opt.classList.add('is-sel'); out('type', { text: `Nimm bei ${c.name} Option ${opt.dataset.o}.` }); return; }
        if (el_.classList.contains('is-mini')) { el_.classList.remove('is-mini'); syncCards(); }
      });
      q.cards.prepend(el_);
      byTerminal.set(c.terminal, el_);
      while (q.cards.children.length > 4) q.cards.lastElementChild.remove();
      syncCards();
      if (c.done) setTimeout(() => dropCard(el_), 9000);
      if (c.tagKind === 'wait' || c.tagKind === 'ask') { face('worried'); lookAt(el_); setTimeout(() => lookAt(null), 1800); }
      else if (c.tagKind === 'ok') { face('smile'); }
      return el_;
    }

    /* ---- panels ---- */
    function livePanel(p) {
      if (!p || p.kind === 'close') { panelKind = null; room.classList.remove('has-panel'); setTimeout(() => fit('full'), 80); return; }
      if (p.kind === 'overview') return overview();
      const head = (name, extra = '') => `<span class="rl-card__letter" style="background:${colorOf(name)}">${esc(letterOf(name))}</span><span>${esc(name)}</span>${extra}`;
      if (p.kind === 'recap') openPanel('recap', head(p.name, '<small>Verlauf</small>'), `<div class="rl-recap"><div class="rl-recap__text">${esc(p.text || 'Kein Verlauf gefunden.')}</div></div>`, '');
      else if (p.kind === 'terminal') {
        // The terminal as it is: every line at its full width (scaled to fit, never re-wrapped),
        // the recent history above, opened at the bottom (06.12.: cut off and wrapped wrong).
        openPanel('term', head(p.name), `<div class="rl-term is-live" data-cols="${Number(p.cols) || 0}">${(p.lines || []).map((l) => `<div class="ln">${esc(l) || '&nbsp;'}</div>`).join('')}</div>`, '');
        fitTermPanel(true);
        // The panel still grows (animation) after opening: stay at the newest line meanwhile,
        // unless he scrolls up himself.
        const body = q.pBody, t0 = performance.now();
        let touched = false;
        body.addEventListener('touchstart', () => { touched = true; }, { once: true, passive: true });
        const keep = () => { if (touched || panelKind !== 'term') return; fitTermPanel(true); if (performance.now() - t0 < 900) requestAnimationFrame(keep); };
        requestAnimationFrame(keep);
      }
      else if (p.kind === 'learn') {
        openPanel('learn', `<span class="rl-chip__fav" style="background:#ff8fc8">${ic('book', 2.4).replace('<svg', '<svg width="11" height="11"')}</span><span>Russisch mit Rem</span>`, `<div class="rl-learn"><div class="rl-flash"><div class="rl-flash__ru">${esc(p.word)}</div><div class="rl-flash__de">${esc(p.meaning)}</div></div></div>`, '');
        q.mode.hidden = false;
      }
      if (p.kind === 'term') setTimeout(() => { q.pBody.scrollTop = q.pBody.scrollHeight; }, 60);
      lookAt(q.panel); setTimeout(() => lookAt(null), 1500);
    }

    /* ---- Rem speaks: one piece at a time, mouth from the server's envelope ---- */
    let turnShown = -1, piece = null;
    function speakPiece(pc) {
      if (pc.turn !== turnShown) { turnShown = pc.turn; q.say.innerHTML = ''; }
      if (!pc.text) return;
      if (pc.turn >= 0) histRem(pc.text, pc.turn);
      setState('speak'); fadeYou();
      const ws = pc.text.split(/\s+/).filter(Boolean);
      const total = ws.reduce((a, w) => a + w.length + 1, 0) || 1;
      const secs = (pc.ms || pc.text.length * 65) / 1000;
      let acc = 0;
      const words = ws.map((w) => { const a = secs * acc / total; acc += w.length + 1; return { w, a, b: secs * acc / total }; });
      const holder = document.createElement('span');
      q.say.appendChild(holder);
      const spans = [renderWords(holder, words)];
      q.sub.className = 'rl-sub is-on'; q.sub.innerHTML = '<span class="rl-sub__who">Rem</span><span class="rl-sub__t"></span>';
      spans.push(renderWords($('.rl-sub__t', q.sub), words));
      // The piece before is over: all its words count as said.
      if (piece) { cancelAnimationFrame(piece.raf); piece.spans.forEach((ss) => ss.forEach((x) => { x.classList.add('on'); x.classList.remove('now'); })); }
      q.say.querySelectorAll('.rl-w').forEach((x) => { if (!holder.contains(x)) { x.classList.add('on'); x.classList.remove('now'); } });
      const me = { raf: 0, t0: pc.startAt || performance.now(), env: pc.envelope || [], secs, spans };
      piece = me;
      const tick = () => {
        if (piece !== me) return;
        const now = (performance.now() - me.t0) / 1000;
        const i = Math.floor(now * 50);
        lip.target = me.env.length ? (me.env[i] || 0) : (now < secs ? 0.5 : 0);
        spans.forEach((ss) => ss.forEach((s, k) => { s.classList.toggle('on', now >= words[k].a); s.classList.toggle('now', now >= words[k].a && now < words[k].b); }));
        if (now < secs + 0.3) me.raf = requestAnimationFrame(tick);
        else { lip.target = 0; spans.forEach((ss) => ss.forEach((s) => { s.classList.add('on'); s.classList.remove('now'); })); }
      };
      tick();
    }
    function stopPiece() { if (piece) { cancelAnimationFrame(piece.raf); piece = null; } lip.target = 0; }

    /* ---- the user's words while speaking ---- */
    function liveYou(text, final) {
      if (!text) { fadeYou(); return; }
      q.you.hidden = false; q.you.classList.remove('is-gone');
      // While he speaks the words come grey (live, may still change); the final text is bright.
      q.you.classList.toggle('is-live', !final);
      const words = text.split(/\s+/).filter(Boolean).map((w) => ({ w }));
      renderWords(q.youP, words).forEach((s) => s.classList.add('on'));
      q.sub.className = 'rl-sub is-you is-on'; q.sub.innerHTML = '<span class="rl-sub__who">Du</span><span class="rl-sub__t"></span>';
      renderWords($('.rl-sub__t', q.sub), words).forEach((s) => s.classList.add('on'));
      q.sub.classList.toggle('is-live', !final);
      if (final) { setState('think'); histYou(text); }
    }

    /* ---- before sending: his exact words (3 s) or her own wording (longer, to read) — Stopp holds it ---- */
    function liveConfirm(c) {
      const secs = Math.max(2, Math.min(15, Number(c.secs) || 3));
      const label = c.own ? 'Von Rem formuliert' : 'Wörtlich';
      if (!room.classList.contains('is-open')) {
        // Outside the room: the bar sits at the circle's speech bubble.
        talkConfirm({ name: c.target.name, text: c.text, secs }, (ok) => out('confirm', { id: c.id, ok }));
        return;
      }
      const el_ = liveCard({ terminal: c.target.id, name: c.target.name, device: c.target.device, tag: c.own ? 'formuliert' : 'wörtlich', tagKind: 'info', body: '' });
      el_.querySelector('.rl-card__more').innerHTML = `<div class="rl-verb"><div class="rl-verb__label">${ic('quote', 2.2)} ${label}</div><div class="rl-verb__text">${esc(c.text)}</div><div class="rl-verb__bar"><svg class="rl-ring" viewBox="0 0 26 26" style="--t:${secs}s"><circle class="bg" cx="13" cy="13" r="11"/><circle class="fg" cx="13" cy="13" r="11"/></svg><span class="rl-verb__hint">sendet in ${secs} s …</span><button class="rl-btn" data-stop>${ic('stop', 2)} Stopp</button></div></div>`;
      el_.classList.add('is-focus'); syncCards();
      let settled = false;
      const done = (ok) => {
        if (settled) return; settled = true; clearTimeout(timer);
        out('confirm', { id: c.id, ok });
        el_.classList.remove('is-focus');
        const bar = el_.querySelector('.rl-verb__bar');
        if (bar) bar.outerHTML = ok ? `<div class="rl-card__done">${ic('send', 2.2)} Gesendet</div>` : `<div class="rl-card__done">${ic('stop', 2.2)} Gestoppt</div>`;
        setTimeout(() => dropCard(el_), 6000);
      };
      const timer = setTimeout(() => done(true), secs * 1000);
      el_.querySelector('[data-stop]').addEventListener('click', (e) => { e.stopPropagation(); done(false); });
    }

    function liveSources(urls) {
      q.srcs.innerHTML = (urls || []).map((u, i) => {
        let host = u; try { host = new URL(/^https?:/.test(u) ? u : 'https://' + u).hostname.replace(/^www\./, ''); } catch (e) { /* keep */ }
        return `<div class="rl-src" data-url="${esc(u)}" style="animation-delay:${i * 70}ms"><span class="rl-chip__fav" style="background:${colorOf(host)}">${esc(host[0] || '?').toUpperCase()}</span><span class="rl-src__t">${esc(host)}<small>${esc(u.replace(/^https?:\/\//, '').slice(0, 60))}</small></span>${ic('ext', 2)}</div>`;
      }).join('');
    }
    q.srcs.addEventListener('click', (e) => { const s = e.target.closest('[data-url]'); if (s) out('openUrl', { url: s.dataset.url }); });

    /* ---- typing instead of speaking ---- */
    const typeBox = document.createElement('form');
    typeBox.className = 'rl-type';
    typeBox.innerHTML = `<input type="text" enterkeyhint="send" placeholder="Schreib Rem etwas …" autocomplete="off"><button class="rl-btn rl-btn--rem" type="submit">${ic('send', 2.2)}</button>`;
    room.appendChild(typeBox);
    typeBox.addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = typeBox.querySelector('input'); const text = inp.value.trim();
      if (!text) return;
      inp.value = ''; typeBox.classList.remove('is-on'); inp.blur();
      liveYou(text, true); out('type', { text });
    });

    /* ---- hold the orb to talk (a short tap stays a tap) ---- */
    const orb = $('[data-act="orb"]', room);
    const hint = $('.rl-orb__hint', room);
    const HOLD_MS = 250;
    let holdTimer = null, held = false, swallowClick = false;
    function showHint(text, ms) {
      hint.textContent = text; hint.hidden = false;
      clearTimeout(showHint.t); if (ms) showHint.t = setTimeout(() => { hint.hidden = true; }, ms);
    }
    orb.addEventListener('pointerdown', (e) => {
      held = false; clearTimeout(holdTimer);
      try { orb.setPointerCapture(e.pointerId); } catch (err) { /* gone */ }
      holdTimer = setTimeout(() => { holdTimer = null; held = true; out('hold', { down: true, where: 'orb' }); }, HOLD_MS);
    });
    const releaseOrb = () => {
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
      if (!held) return;
      held = false; swallowClick = true;
      out('hold', { down: false, where: 'orb' });
    };
    orb.addEventListener('pointerup', releaseOrb);
    orb.addEventListener('pointercancel', releaseOrb);
    orb.addEventListener('contextmenu', (e) => e.preventDefault());
    function liveHolding(on) {
      room.classList.toggle('is-holding', !!on);
      if (on) showHint('Loslassen zum Senden', 0); else hint.hidden = true;
    }
    /** Once: tell him the orb can be held. */
    function holdHintOnce() {
      try { if (localStorage.getItem('rem-hold-hint')) return; localStorage.setItem('rem-hold-hint', '1'); } catch (e) { return; }
      setTimeout(() => showHint('Halten zum Sprechen', 4000), 1200);
    }

    /* ---- controls ---- */
    let muted = false;
    // Mute holds for this visit only: back in the room she listens again (06.12.: muted to dictate in a
    // terminal, the mute outlived three reopenings — "sie hört mich nicht mehr").
    function unmute() {
      if (!muted) return;
      muted = false;
      const m = $('[data-act="mute"]', room); if (m) { m.classList.remove('is-off'); m.innerHTML = ic('mic'); }
      out('mic', { muted });
    }
    room.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const a = b.dataset.act;
      if (a === 'orb' && swallowClick) { swallowClick = false; return; }
      if (a === 'orb') { if (room.dataset.state === 'speak' || room.dataset.state === 'think') { stopPiece(); out('stop'); setState('listen'); } else if (muted) { muted = false; const m = $('[data-act="mute"]', room); m.classList.remove('is-off'); m.innerHTML = ic('mic'); out('mic', { muted }); } }
      // Its own state, not the icon's: the icon is replaced on every tap (field 05.12.: mute sent "on").
      else if (a === 'mute') { muted = !muted; b.classList.toggle('is-off', muted); b.innerHTML = ic(muted ? 'micOff' : 'mic'); out('mic', { muted }); }
      else if (a === 'kb') { typeBox.classList.toggle('is-on'); if (typeBox.classList.contains('is-on')) typeBox.querySelector('input').focus(); }
      else if (a === 'min') out('minimize');
      else if (a === 'end') { liveClose(); out('close'); }
    }, true);

    let wantAvatar = false;
    function startAvatar() {
      avatarReady = initAvatar().then(() => { setTimeout(() => fit(panelKind && !isWide() ? 'close' : 'full', true), 30); face('smile'); gesture(3); hearts(4); }).catch((e) => { avatarReady = null; console.error('rem avatar', e); });
    }
    function liveOpen() {
      unmute();
      open();
      // The avatar files come from React Native on demand (the page may not fetch).
      if (avatarReady === null && !avatarSource) { wantAvatar = true; out('needAvatar'); }
      else if (avatarReady === null) startAvatar();
      else face('smile');
      if (isWide()) overview(true);
      holdHintOnce();
      out('open');
    }
    function liveClose() {
      stopPiece();
      room.classList.remove('is-open'); document.body.classList.remove('rl-open', 'rl-bg'); bubble.classList.remove('is-on');
      q.cards.innerHTML = ''; q.say.innerHTML = ''; q.you.hidden = true; q.mode.hidden = true; q.srcs.innerHTML = '';
      panelKind = null; room.classList.remove('has-panel', 'has-cards'); q.sub.className = 'rl-sub';
    }
    fab.addEventListener('click', (e) => { e.stopImmediatePropagation(); liveOpen(); }, true);
    bubble.addEventListener('click', (e) => { e.stopImmediatePropagation(); unmute(); open(); out('open'); }, true);

    window.RemRoom = {
      open: liveOpen,
      close: liveClose,
      minimize,
      setState: (st) => { q.think.hidden = st !== 'think'; if (st === 'think') q.thinkTxt.textContent = 'denkt nach …'; setState(st); if (st === 'listen') face('neutral'); if (st === 'sleep') face('calm'); },
      speak: speakPiece,
      stop: stopPiece,
      text: (turn, t) => speakPiece({ turn, text: t, ms: t.length * 60, envelope: [] }),
      you: liveYou,
      holding: liveHolding,
      /** Outside the room: the speech bubble beside the circle. */
      say: talkSay,
      level: (v) => { if (room.dataset.state !== 'listen') return; room.classList.toggle('is-hearing', v > 0.08); q.orbBars.forEach((b, i) => b.style.setProperty('--h', Math.min(1, v * (0.6 + ((i * 37) % 10) / 12)).toFixed(2))); },
      card: liveCard,
      panel: livePanel,
      sources: liveSources,
      confirm: liveConfirm,
      setTerminals: (list) => { terms = Array.isArray(list) ? list : []; radar(); if (panelKind === 'overview') overview(true); },
      /**
       * files: path (relative to models/Mao/) → base64. Handed to the loader as File objects
       * (its own file loader makes the object URLs), so the page never fetches anything.
       */
      avatar: (files) => {
        avatarSource = Object.entries(files).map(([p, b64]) => {
          const bin = atob(b64); const u8 = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
          const type = /\.png$/.test(p) ? 'image/png' : /\.json$/.test(p) ? 'application/json' : 'application/octet-stream';
          const f = new File([u8], p.split('/').pop(), { type });
          Object.defineProperty(f, 'webkitRelativePath', { value: 'Mao/' + p });
          return f;
        });
        if (wantAvatar && avatarReady === null) { wantAvatar = false; startAvatar(); }
      },
    };
    radar();
  }

  /* ---------- Start der Seite: echte App entsperrt, Terminals offen ---------- */
  window.RemLive = { open: enter, minimize, step: (i) => { resetScene(); runFrom(i); }, skip, get stepIdx() { return stepIdx; }, get model() { return model; }, fit };
  if (LIVE) { installLive(); return; }

  /* ---------- Demo: den Kreis halten (der Mac wird nachgespielt) ---------- */
  const HOLD_DEMOS = [
    { you: 'Was macht Game Build gerade?', rem: ['Game Build baut noch,', 'die Tests laufen gerade.', 'Ich sag dir Bescheid, wenn es fertig ist.'] },
    { you: 'Schreib an Pinterest: Mach mit dem Export weiter.', send: { name: 'Pinterest', text: 'Mach mit dem Export weiter.' } },
    { you: 'Ist bei Improve LP was offen?', rem: ['Ja, Improve LP wartet auf eine Freigabe:', 'Er will die Datei package.json ändern.', 'Soll ich Ja drücken?'] },
  ];
  let holdDemo = 0, holdTimers = [], holdWords = 0, holdCase = null, cancelSend = null;
  const holdLater = (ms, f) => holdTimers.push(setTimeout(f, ms));
  function stopHoldDemo() { holdTimers.forEach(clearTimeout); holdTimers = []; }
  onCircleHold = (down) => {
    if (down) {
      stopHoldDemo(); if (cancelSend) { cancelSend(); cancelSend = null; }
      holdCase = HOLD_DEMOS[holdDemo++ % HOLD_DEMOS.length]; holdWords = 0;
      talkSay({ you: '' });
      // While held, the live words come in like the Mac's partials (~every 350 ms).
      const words = holdCase.you.split(' ');
      const tick = () => { if (holdWords >= words.length) return; holdWords++; talkSay({ you: words.slice(0, holdWords).join(' ') }); holdLater(320, tick); };
      holdLater(450, tick);
      return;
    }
    stopHoldDemo();
    const c = holdCase;
    if (!c || holdWords < 2) {
      // Released too early: nothing heard.
      talkSay({ note: 'Zu kurz – halt mich gedrückt, solange du sprichst.' });
      return;
    }
    talkSay({ you: c.you, youFinal: true });
    if (c.send) {
      holdLater(500, () => {
        talkSay({ rem: 'Okay, ich schick ihm genau das:' });
        cancelSend = talkConfirm(c.send, (ok) => {
          cancelSend = null;
          holdLater(250, () => talkSay({ rem: ok ? `Erledigt, ${c.send.name} hat deine Antwort.` : 'Okay, ich hab nichts geschickt.', done: true }));
        });
      });
      return;
    }
    c.rem.forEach((piece, i) => holdLater(700 + i * 1300, () => talkSay({ rem: piece, done: i === c.rem.length - 1 })));
  };
  setTimeout(() => {
    try { window.unlockApp && unlockApp(); window.goToTerminals && goToTerminals(); window.setDockPage && setDockPage('term'); } catch (e) { /* noop */ }
    initAvatar().then(() => { renderRadar(); if (/[?&]room=1/.test(location.search)) { open(); q.start.classList.remove('is-gone'); } });
  }, 400);
  renderRadar(); updDemo();
})();
