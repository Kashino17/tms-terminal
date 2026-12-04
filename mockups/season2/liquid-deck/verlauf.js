/* ════════════════════════════════════════════════════════════════════
   Verlauf & Änderungen — Erweiterung des Lesemodus (reader.js).
   Drei Reiter je Runde:
     Antwort     — wie bisher, plus Kurzfassung der Änderungen am Ende
     Verlauf     — jeder Schritt der KI: gelesen, gesucht, Befehl (mit
                   Ausgabe), bearbeitet, angelegt, gelöscht, Web
     Änderungen  — geänderte Dateien (diese Runde / ganze Sitzung),
                   ein Tipp öffnet den Diff wie in VS Code
   Gilt für jedes CLI (Claude Code, Codex, Gemini, OpenCode …).
   Daten: reader:answers vom Server (server/src/reader) — je Runde steps und
   changes {files, source, ref}, dazu session (ganze Sitzung) und root.
   ════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const R = document.getElementById('reader');
  if (!R) return;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const say = (m) => { if (typeof toast === 'function') toast(m); };
  const I = {
    read: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
    run: '<path d="m5 8 4 4-4 4M12 16h7"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    create: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 11v6M9 14h6"/>',
    delete: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    web: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18"/>',
    say: '<path d="M5 5h14v10H9l-4 4z"/>',
    answer: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M8.5 7.5h7M8.5 11h5"/>',
    back: '<path d="m15 6-6 6 6 6"/>', up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
    chev: '<path d="m9 6 6 6-6 6"/>', folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    snap: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    wrap: '<path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4"/><path d="m15 16-2 2 2 2M4 18h5"/>',
    expand: '<path d="M12 3v6M9 6l3 3 3-3M12 21v-6M9 18l3-3 3 3M4 12h16"/>',
  };
  const ic = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[n]}</svg>`;
  const CLI = {
    claude: { name: 'Claude Code', c: '#d97757' },
    codex: { name: 'Codex', c: '#e7e9ee' },
    gemini: { name: 'Gemini CLI', c: '#5b8def' },
    opencode: { name: 'OpenCode', c: '#a3a8b4' },
  };
  window.__cliInfo = (k) => CLI[k] || { name: 'KI', c: 'var(--accent)' };

  // ── Hilfen ─────────────────────────────────────────────────────────
  const stats = (f) => {
    let a = 0, d = 0;
    f.hunks.forEach((h) => h.lines.forEach((l) => { if (l[0] === '+') a++; else if (l[0] === '-') d++; }));
    return { a, d };
  };
  const base = (p) => p.split('/').pop();
  const dir = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
  const STATUS = { M: 'Geändert', A: 'Neu', D: 'Gelöscht' };
  const statNums = (s) => `${s.a ? `<em class="vl-add">+${s.a}</em>` : ''}${s.d ? `<em class="vl-del">−${s.d}</em>` : ''}`;
  function bar(s) {
    const t = s.a + s.d || 1; const n = 5;
    const g = Math.round((s.a / t) * n);
    return `<span class="vl-bar">${Array.from({ length: n }, (_, i) => `<i class="${i < g ? 'a' : 'd'}"></i>`).join('')}</span>`;
  }
  const dur = (ms) => (ms == null ? '' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(ms < 10000 ? 1 : 0).replace('.', ',') + ' s');
  const filesOf = (a) => (a && a.changes && a.changes.files) || [];
  /** The changed file an edit step refers to (steps carry paths, the list may be relative). */
  const fileFor = (a, p) => filesOf(a).find((f) => f.path === p || p.endsWith('/' + f.path) || f.path.endsWith('/' + p)) || null;

  // Schlichte Syntax-Farben für den Diff (Schlüsselwörter, Texte, Kommentare, Zahlen)
  const KW = /^(const|let|var|return|if|else|export|async|await|function|import|from|new|throw|class|extends|readonly|try|catch|for|of|in|as|type|interface|true|false|null|undefined|this|super|constructor)$/;
  function hl(src) {
    let out = ''; let i = 0;
    while (i < src.length) {
      const r = src.slice(i);
      let m;
      if ((m = r.match(/^\/\/.*/))) { out += `<span class="tk-c">${esc(m[0])}</span>`; i += m[0].length; continue; }
      if ((m = r.match(/^\/\*\*?.*?(\*\/|$)/))) { out += `<span class="tk-c">${esc(m[0])}</span>`; i += m[0].length; continue; }
      if ((m = r.match(/^(['"`])(?:\\.|(?!\1).)*\1?/))) { out += `<span class="tk-s">${esc(m[0])}</span>`; i += m[0].length; continue; }
      if ((m = r.match(/^\d[\d_.]*/))) { out += `<span class="tk-n">${esc(m[0])}</span>`; i += m[0].length; continue; }
      if ((m = r.match(/^[A-Za-z_$][\w$]*/))) { out += KW.test(m[0]) ? `<span class="tk-k">${m[0]}</span>` : /^[A-Z]/.test(m[0]) ? `<span class="tk-t">${m[0]}</span>` : esc(m[0]); i += m[0].length; continue; }
      out += esc(src[i]); i++;
    }
    return out;
  }
  // Wort-genaue Markierung: was sich innerhalb einer Zeile geändert hat
  function inlinePair(a, b, H) {
    H = H || hl;
    let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
    let s = 0; while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    const mark = (t, from, to, cls) => H(t.slice(0, from)) + (to > from ? `<mark class="${cls}">${esc(t.slice(from, to))}</mark>` : '') + H(t.slice(to));
    return [mark(a, p, a.length - s, 'vl-mdel'), mark(b, p, b.length - s, 'vl-madd')];
  }
  const kindOf = (p) => (/\.(md|markdown)$/i.test(p) ? 'md' : /\.json$/i.test(p) ? 'json' : 'code');
  const hlFor = (kind) => (kind === 'md' ? (t) => (/^#/.test(t) ? `<span class="tk-k">${esc(t)}</span>` : esc(t)) : hl);

  // ── Aufbau ─────────────────────────────────────────────────────────
  const tabs = document.createElement('div');
  tabs.className = 'vl-tabs';
  tabs.innerHTML = `<button data-tab="answer">Antwort</button><button data-tab="steps">Verlauf<b></b></button><button data-tab="files">Änderungen<b></b></button>`;
  R.querySelector('.rd-top').after(tabs);
  const col = R.querySelector('.rd-col');
  const steps = document.createElement('section'); steps.className = 'vl-pane vl-steps'; steps.dataset.pane = 'steps';
  const files = document.createElement('section'); files.className = 'vl-pane vl-files'; files.dataset.pane = 'files';
  const tail = document.createElement('div'); tail.className = 'vl-tail';
  R.querySelector('.rd-body').after(tail, steps, files);
  const diff = document.createElement('div');
  diff.className = 'vl-diff'; diff.hidden = true;
  diff.innerHTML = `
    <div class="vd-top">
      <button class="rd-ic" data-vd="back" aria-label="Zurück">${ic('back')}</button>
      <div class="vd-title"><strong></strong><small></small></div>
      <button class="rd-ic" data-vd="prev" aria-label="Vorige Datei">${ic('up')}</button>
      <span class="vd-pos"></span>
      <button class="rd-ic" data-vd="next" aria-label="Nächste Datei">${ic('down')}</button>
    </div>
    <div class="vd-tools">
      <span class="vd-stat"></span><span class="vd-rounds"></span>
      <span style="flex:1"></span>
      <button class="vd-tog" data-vd="wrap">${ic('wrap')}<span>Umbrechen</span></button>
      <button class="vd-tog" data-vd="all">${ic('expand')}<span>Ganze Datei</span></button>
    </div>
    <div class="vd-scroll"><div class="vd-code"></div></div>
    <div class="vd-bar">
      <button class="rd-main" data-vd="copypath">${ic('copy')}<span>Pfad kopieren</span></button>
      <button class="rd-main rd-main--go" data-vd="explorer">${ic('folder')}<span>Im Explorer öffnen</span></button>
    </div>`;
  R.appendChild(diff);

  let st = { tab: 'answer', scope: 'round', a: null, all: [], list: [], idx: 0, cli: '', fileList: [], fi: 0, wrap: true, full: false };
  try { st.wrap = localStorage.getItem('tms-vl-wrap') !== '0'; } catch (_) {}

  function setTab(t) {
    st.tab = t;
    R.dataset.tab = t;
    tabs.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('is-on', b.dataset.tab === t));
    R.querySelector('.rd-scroll').scrollTop = 0;
    if (t !== 'files') closeDiff(true);
    else if (wide() && st.fileList.length && diff.hidden) openDiff(0);
  }
  const wide = () => R.getBoundingClientRect().width >= 700;

  // ── Verlauf ────────────────────────────────────────────────────────
  function stepHtml(s, a) {
    const f = s.path ? fileFor(a, s.path) : null;
    const row = (kind, verb, main, meta, extra, attrs) => `
      <li class="vl-step vl-step--${kind}"${attrs || ''}>
        <span class="vl-dot">${ic(kind)}</span>
        <div class="vl-sbody"><div class="vl-sline"><b>${verb}</b><span class="vl-main">${main}</span>${meta ? `<span class="vl-meta">${meta}</span>` : ''}</div>${extra || ''}</div>
      </li>`;
    const sub = (t) => (t ? `<div class="vl-sub">${esc(t)}</div>` : '');
    switch (s.k) {
      case 'say': return `<li class="vl-step vl-step--say"><span class="vl-dot">${ic('say')}</span><div class="vl-sbody"><p>${esc(s.text)}</p></div></li>`;
      case 'read': return row('read', 'Gelesen', `<code>${esc(s.path)}</code>`, '', sub(s.info));
      case 'search': return row('search', 'Gesucht', `<code>„${esc(s.q)}“</code>`, '', sub(s.info));
      case 'web': return row('web', 'Im Web', `<code>${esc(s.url)}</code>`, '', sub(s.info));
      case 'run': {
        const ok = s.exit === 0 || s.exit == null;
        const chip = s.exit == null ? '' : `<span class="vl-exit ${ok ? 'ok' : 'bad'}">${ok ? '✓' : '✗ ' + s.exit}</span>`;
        return row('run', 'Befehl', `<code>${esc(s.cmd)}</code>`, chip + dur(s.ms),
          s.out ? `<details class="vl-out"${ok ? '' : ' open'}><summary>Ausgabe ${ic('chev')}</summary><pre>${esc(s.out)}</pre></details>` : '');
      }
      case 'edit': case 'create': case 'delete': {
        const verb = { edit: 'Bearbeitet', create: 'Neu angelegt', delete: 'Gelöscht' }[s.k];
        if (!f) return row(s.k, verb, `<code>${esc(s.path)}</code>`, '', '');
        return row(s.k, verb, `<code>${esc(f.path)}</code>`, statNums(stats(f)) + ic('chev'), '', ` data-open-file="${esc(f.path)}" role="button"`);
      }
    }
    return '';
  }
  function paintSteps(a) {
    const list = a.steps || [];
    steps.innerHTML = list.length ? `
      <ol class="vl-time">${list.map((s) => stepHtml(s, a)).join('')}
        <li class="vl-step vl-step--answer" data-goto="answer" role="button"><span class="vl-dot">${ic('answer')}</span>
          <div class="vl-sbody"><div class="vl-sline"><b>Antwort</b><span class="vl-main vl-plain">${esc((a.md || '').replace(/^\s*([#>|-]+|\d+\.)\s*/gm, '').replace(/[*`|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 90))}…</span><span class="vl-meta">${ic('chev')}</span></div></div></li>
      </ol>` : `<div class="rd-state"><strong>Keine Schritte</strong>In dieser Runde hat die KI nur geantwortet.</div>`;
  }

  // ── Änderungen ─────────────────────────────────────────────────────
  /** Whole session: the server's diff from the first round to now; the rounds a file was touched in. */
  function sessionFiles() {
    const sess = st.res && st.res.session;
    const list = sess ? sess.files || [] : [];
    return list.map((f) => ({ ...f, rounds: st.list.map((r, ri) => (fileFor(r, f.path) ? ri + 1 : 0)).filter(Boolean) }));
  }
  const changesNow = () => (st.scope === 'round' ? (st.a && st.a.changes) : (st.res && st.res.session)) || { files: [], source: 'cli' };
  const SNAP_WHY = {
    'too-slow': 'Schnappschüsse sind für diesen Ordner pausiert (Dateien laden zu langsam, z. B. iCloud).',
    'too-big': 'Der Ordner ist zu groß für Schnappschüsse.',
    'not-a-project': 'Das Terminal steht in keinem Projektordner.',
    'no-git': 'Auf dem Rechner fehlt git für Schnappschüsse.',
  };
  function srcNote() {
    const c = changesNow();
    if (c.source === 'snapshot') return 'Erfasst per Schnappschuss des Projektordners — zeigt auch, was du selbst geändert hast. Unabhängig davon, welches CLI läuft.';
    const why = st.res && SNAP_WHY[st.res.snapshot];
    return 'Aus der Aufzeichnung des CLIs — nur was die KI selbst geändert hat.' + (why ? ' ' + why : '');
  }
  function paintFiles() {
    const a = st.a;
    const list = st.scope === 'round' ? filesOf(a).map((f) => ({ ...f, rounds: [st.idx + 1] })) : sessionFiles();
    st.fileList = list;
    const tot = list.reduce((t, f) => { const s = stats(f); t.a += s.a; t.d += s.d; return t; }, { a: 0, d: 0 });
    const groups = new Map();
    list.forEach((f, i) => { const d = dir(f.path); if (!groups.has(d)) groups.set(d, []); groups.get(d).push([f, i]); });
    const multi = st.list.length > 1;
    files.innerHTML = `
      ${multi ? `<div class="vl-scope"><button data-scope="round" class="${st.scope === 'round' ? 'is-on' : ''}">Diese Runde</button><button data-scope="session" class="${st.scope === 'session' ? 'is-on' : ''}">Ganze Sitzung</button></div>` : ''}
      ${list.length ? `
      <div class="vl-sum"><strong>${list.length} ${list.length === 1 ? 'Datei' : 'Dateien'}</strong>${statNums(tot)}</div>
      <div class="vl-groups">${[...groups].map(([d, fs]) => `
        <div class="vl-group">
          <div class="vl-ghead">${ic('folder')}<span>${esc(d || 'Projektordner')}</span></div>
          ${fs.map(([f, i]) => { const s = stats(f); return `
          <button class="vl-file${st.fi === i && !diff.hidden ? ' is-on' : ''}" data-fi="${i}">
            <span class="vl-st vl-st--${f.status}" title="${STATUS[f.status]}">${f.status === 'M' ? 'M' : f.status === 'A' ? 'N' : 'G'}</span>
            <span class="vl-fname${f.status === 'D' ? ' is-gone' : ''}">${esc(base(f.path))}${f.from ? `<small> ← ${esc(base(f.from))}</small>` : ''}</span>
            ${st.scope === 'session' && multi ? `<span class="vl-rnd">R${f.rounds.join(', R')}</span>` : ''}
            <span class="vl-fstat">${statNums(s)}${bar(s)}</span>
          </button>`; }).join('')}
        </div>`).join('')}</div>`
      : `<div class="rd-state"><strong>Nichts geändert</strong>${st.scope === 'round' ? 'In dieser Runde wurde keine Datei geändert.' : 'In dieser Sitzung wurde keine Datei geändert.'}</div>`}
      <p class="vl-src">${ic('snap')}<span>${esc(srcNote())}</span></p>`;
  }

  // ── Kurzfassung unter der Antwort ──────────────────────────────────
  function paintTail(a) {
    const fs = filesOf(a); const n = (a.steps || []).length;
    if (!fs.length && !n) { tail.innerHTML = ''; return; }
    const tot = fs.reduce((t, f) => { const s = stats(f); t.a += s.a; t.d += s.d; return t; }, { a: 0, d: 0 });
    tail.innerHTML = `<div class="vl-tailcard">
      ${n ? `<button data-goto="steps">${ic('run')}<span><b>${n} Schritte</b><small>Was die KI dafür getan hat</small></span>${ic('chev')}</button>` : ''}
      ${fs.length ? `<button data-goto="files">${ic('edit')}<span><b>${fs.length} ${fs.length === 1 ? 'Datei' : 'Dateien'} geändert</b><small>${statNums(tot)}</small></span>${ic('chev')}</button>` : ''}
    </div>`;
  }

  // ── Diff ───────────────────────────────────────────────────────────
  // Hidden unchanged lines and "Ganze Datei" come from the server: the whole
  // file between the same two snapshots. Only for snapshot diffs — a CLI's own
  // record knows just the changed spot.
  const fullCache = new Map(); // ref|path → { file, byOld } | 'loading' | null
  const canFull = (f) => changesNow().source === 'snapshot' && !!changesNow().ref && f.status === 'M' && !f.binary;
  function loadFull(f, then) {
    const ref = changesNow().ref; const key = ref + '|' + f.path;
    const got = fullCache.get(key);
    if (got && got !== 'loading') return then(got);
    if (got === 'loading') return;
    fullCache.set(key, 'loading');
    const done = (file) => {
      let v = null;
      if (file && file.hunks && file.hunks.length) {
        const byOld = new Map(); let o = file.hunks[0].old;
        file.hunks[0].lines.forEach((l) => { if (l[0] === ' ') byOld.set(o++, l.slice(1)); else if (l[0] === '-') o++; });
        v = { file, byOld };
      }
      fullCache.set(key, v);
      if (!v) say('Die ganze Datei ist nicht verfügbar');
      then(v);
    };
    if (typeof window.__readerFile === 'function') window.__readerFile(st.id, ref, f.path, done); else done(null);
  }
  function fullOf(f) { const v = fullCache.get(changesNow().ref + '|' + f.path); return v && v !== 'loading' ? v : null; }

  function paintDiff() {
    const f = st.fileList[st.fi]; if (!f) return;
    const s = stats(f); const kind = kindOf(f.path); const H = hlFor(kind);
    diff.querySelector('.vd-title strong').textContent = base(f.path);
    diff.querySelector('.vd-title small').textContent = (dir(f.path) || 'Projektordner') + ' · ' + (f.from ? 'umbenannt von ' + base(f.from) : STATUS[f.status].toLowerCase());
    diff.querySelector('.vd-pos').textContent = (st.fi + 1) + ' / ' + st.fileList.length;
    diff.querySelector('[data-vd="prev"]').disabled = st.fi === 0;
    diff.querySelector('[data-vd="next"]').disabled = st.fi >= st.fileList.length - 1;
    diff.querySelector('.vd-stat').innerHTML = statNums(s);
    diff.querySelector('.vd-rounds').textContent = st.scope === 'session' && st.list.length > 1 && f.rounds.length ? 'Runde ' + f.rounds.join(', ') : '';
    diff.querySelector('[data-vd="wrap"]').classList.toggle('is-on', st.wrap);
    diff.querySelector('[data-vd="all"]').classList.toggle('is-on', st.full);
    diff.querySelector('[data-vd="all"]').hidden = !canFull(f);
    diff.classList.toggle('is-wrap', st.wrap);
    const full = st.full ? fullOf(f) : null;
    const hunks = full ? full.file.hunks : f.hunks;
    let html = '';
    if (f.binary) html += `<div class="rd-state"><strong>Binärdatei</strong>Für diese Datei gibt es keinen Textvergleich.</div>`;
    else if (!hunks.length) html += `<div class="rd-state"><strong>Kein Inhalt</strong>${f.from ? 'Die Datei wurde nur umbenannt.' : 'Die Datei ist leer.'}</div>`;
    hunks.forEach((h, hi) => {
      let o = h.old, n = h.neu;
      if (h.gap > 0 && !full) {
        const got = h.open ? fullOf(f) : null;
        if (got) {
          for (let k = h.gap; k >= 1; k--) html += line(' ', o - k, n - k, H(got.byOld.get(o - k) || ''), 'ctx');
        } else if (canFull(f)) {
          html += `<button class="vd-gap" data-gap="${hi}">${ic('expand')}<span>${h.open ? 'lädt …' : h.gap + ' unveränderte ' + (h.gap === 1 ? 'Zeile' : 'Zeilen')}</span></button>`;
        } else html += `<div class="vd-gap vd-gap--off"><span>⋯ ${h.gap} unveränderte ${h.gap === 1 ? 'Zeile' : 'Zeilen'}</span></div>`;
      }
      const L = h.lines;
      for (let i = 0; i < L.length; i++) {
        const c = L[i][0];
        if (c === '-') {
          // Block aus − gefolgt von + gleicher Länge: Zeile für Zeile wortgenau markieren
          let j = i; while (j < L.length && L[j][0] === '-') j++;
          let k = j; while (k < L.length && L[k][0] === '+') k++;
          const dels = L.slice(i, j), adds = L.slice(j, k);
          const pair = dels.length === adds.length;
          dels.forEach((l, x) => { html += line('-', o++, '', pair ? inlinePair(l.slice(1), adds[x].slice(1), H)[0] : H(l.slice(1)), 'del'); });
          adds.forEach((l, x) => { html += line('+', '', n++, pair ? inlinePair(dels[x].slice(1), l.slice(1), H)[1] : H(l.slice(1)), 'add'); });
          i = k - 1; continue;
        }
        if (c === '+') { html += line('+', '', n++, H(L[i].slice(1)), 'add'); continue; }
        html += line(' ', o++, n++, H(L[i].slice(1)), 'ctx');
      }
    });
    if ((full || f).cut || (full && full.file.cut)) html += `<div class="vd-end">Gekürzt — die Datei ist sehr groß</div>`;
    else if (full) html += `<div class="vd-end">Dateiende</div>`;
    diff.querySelector('.vd-code').innerHTML = html;
  }
  function line(m, o, n, code, cls) {
    return `<div class="vd-l vd-l--${cls}"><span class="vd-no">${o === '' || o < 1 ? '' : o}</span><span class="vd-no">${n === '' || n < 1 ? '' : n}</span><span class="vd-m">${m === ' ' ? '' : m === '-' ? '−' : '+'}</span><code>${code || ' '}</code></div>`;
  }
  function openDiff(i) {
    st.fi = i; st.full = false;
    R.style.setProperty('--vl-top', (tabs.getBoundingClientRect().bottom - R.getBoundingClientRect().top) + 'px');
    st.fileList.forEach((f) => f.hunks.forEach((h) => { h.open = false; }));
    diff.hidden = false;
    R.classList.add('vl-diff-open');
    requestAnimationFrame(() => diff.classList.add('is-open'));
    paintDiff();
    diff.querySelector('.vd-scroll').scrollTop = 0;
    files.querySelectorAll('.vl-file').forEach((b) => b.classList.toggle('is-on', Number(b.dataset.fi) === i));
  }
  function closeDiff(now) {
    diff.classList.remove('is-open');
    R.classList.remove('vl-diff-open');
    files.querySelectorAll('.vl-file.is-on').forEach((b) => b.classList.remove('is-on'));
    if (now) diff.hidden = true; else setTimeout(() => { if (!diff.classList.contains('is-open')) diff.hidden = true; }, 260);
  }

  /** Path for the explorer / clipboard: project-relative paths hang off the project folder. */
  const absOf = (p) => (/^([/~]|[A-Za-z]:[\\/])/.test(p) ? p : ((st.res && st.res.root) || '~').replace(/\/$/, '') + '/' + p);

  // ── Anbindung an den Lesemodus ─────────────────────────────────────
  window.TMSVerlauf = {
    paint(a, cur) {
      st.a = a; st.list = cur.list; st.idx = cur.idx; st.cli = cur.cli; st.res = cur.res; st.id = cur.id;
      R.classList.add('vl-on');
      const nSteps = (a.steps || []).length, nFiles = filesOf(a).length;
      tabs.querySelector('[data-tab="steps"] b').textContent = nSteps || '';
      tabs.querySelector('[data-tab="files"] b').textContent = nFiles || '';
      paintTail(a); paintSteps(a);
      if (!diff.hidden) closeDiff(true);
      paintFiles();
      setTab(st.tab);
    },
    bare() { R.classList.remove('vl-on'); closeDiff(true); },
    reset() { st.tab = 'answer'; st.scope = 'round'; fullCache.clear(); },
  };

  // ── Bedienung ──────────────────────────────────────────────────────
  tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });
  R.addEventListener('click', (e) => {
    const go = e.target.closest('[data-goto]');
    if (go) { setTab(go.dataset.goto); return; }
    const sc = e.target.closest('[data-scope]');
    if (sc) { st.scope = sc.dataset.scope; closeDiff(true); paintFiles(); if (wide() && st.fileList.length) openDiff(0); return; }
    const fb = e.target.closest('[data-fi]');
    if (fb) { openDiff(Number(fb.dataset.fi)); return; }
    const of = e.target.closest('[data-open-file]');
    if (of) {
      st.scope = 'round'; paintFiles(); setTab('files');
      const i = st.fileList.findIndex((f) => f.path === of.dataset.openFile);
      if (i >= 0) openDiff(i);
      return;
    }
  });
  diff.addEventListener('click', (e) => {
    const g = e.target.closest('[data-gap]');
    if (g) {
      const f = st.fileList[st.fi]; f.hunks[Number(g.dataset.gap)].open = true;
      const keep = () => { if (st.fileList[st.fi] !== f) return; const y = diff.querySelector('.vd-scroll').scrollTop; paintDiff(); diff.querySelector('.vd-scroll').scrollTop = y; };
      keep(); loadFull(f, keep); return;
    }
    const b = e.target.closest('[data-vd]'); if (!b) return;
    const act = b.dataset.vd;
    if (act === 'back') return closeDiff();
    if (act === 'prev' && st.fi > 0) return openDiff(st.fi - 1);
    if (act === 'next' && st.fi < st.fileList.length - 1) return openDiff(st.fi + 1);
    if (act === 'wrap') { st.wrap = !st.wrap; try { localStorage.setItem('tms-vl-wrap', st.wrap ? '1' : '0'); } catch (_) {} return paintDiff(); }
    if (act === 'all') {
      const f = st.fileList[st.fi];
      st.full = !st.full;
      if (st.full && !fullOf(f)) { b.classList.add('is-on'); loadFull(f, (v) => { if (!v) st.full = false; if (st.fileList[st.fi] === f) paintDiff(); }); return; }
      return paintDiff();
    }
    if (act === 'copypath') { const f = st.fileList[st.fi]; if (f && typeof copyText === 'function') copyText(absOf(f.path)); say('Pfad kopiert'); return; }
    if (act === 'explorer') {
      const f = st.fileList[st.fi]; if (!f) return;
      const p = absOf(f.path);
      if (typeof window.openFilesScreen !== 'function') return;
      if (window.TMSReader) window.TMSReader.close();
      window.openFilesScreen(dir(p) || '~');
      return;
    }
  });
  // Wischen nach rechts schließt den Diff (wie Zurück)
  let sx = null, sy = 0;
  diff.addEventListener('touchstart', (e) => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; }, { passive: true });
  diff.addEventListener('touchend', (e) => {
    if (sx == null) return; const t = e.changedTouches[0];
    if (sx < 40 && t.clientX - sx > 80 && Math.abs(t.clientY - sy) < 60 && !wide()) closeDiff();
    sx = null;
  }, { passive: true });
})();
