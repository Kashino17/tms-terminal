import { v4 as uuidv4 } from 'uuid';
import { createPty } from './terminal.factory';
import { TerminalSession, CreateSessionOptions, PtyLike } from './terminal.types';
import { readProcessCwd, readForegroundProcess } from './cwd.utils';
import { planReattach, wantsSnapshot, CLEAR_SEQUENCE } from './reattach.policy';
import { SessionMirror, type ScreenView, type MirrorState } from './emulator.mirror';
import { parseActivityTitle, sameActivity, type Activity } from './activity';
import { logger } from '../utils/logger';
import { config } from '../config';

type OutputCallback = (sessionId: string, data: string) => void;
type CloseCallback = (sessionId: string, exitCode: number) => void;

const REATTACH_BUFFER_MAX = 300_000; // 300 KB — captured while client is away
const OUTPUT_BUFFER_FLUSH_SIZE = 8192; // 8 KB — flush immediately when buffer exceeds this
const MAX_SESSIONS = 50;
// Tiny chunks are only treated as keystroke echo (→ instant flush) this soon
// after real user input. Outside this window the same tiny chunks are TUI
// spinner frames — an endless stream that would hit the phone as one WS
// message each, keeping its CPU/GPU permanently busy.
const ECHO_WINDOW_MS = 1000;
// Batch interval while the user is NOT typing: latency is invisible when
// merely watching output scroll by, and it cuts the message rate ~3×.
const IDLE_BATCH_MS = 100;

export class TerminalManager {
  private sessions = new Map<string, TerminalSession>();
  private outputCallbacks = new Map<string, OutputCallback>();
  private closeCallbacks = new Map<string, CloseCallback>();
  private outputBuffers = new Map<string, string>();   // output-batching buffer (short-lived)
  private reattachBuffers = new Map<string, string>(); // output captured while detached
  /** Detach-Puffer ist übergelaufen — sein Anfang wurde abgeschnitten. */
  private reattachOverflow = new Set<string>();
  private outputTimers = new Map<string, NodeJS.Timeout>();
  private batchIntervals = new Map<string, number>();  // per-session adaptive batch interval (ms)
  private lastInputAt = new Map<string, number>();     // last real user keystroke — gates the echo fast-path
  private attachGen = new Map<string, number>();       // monotonic generation counter — prevents stale detach
  /** Sessions whose output currently goes to a live client (vs. into the detach buffer). */
  private attachedIds = new Set<string>();
  private resizeTimers = new Map<string, NodeJS.Timeout>();                 // coalesce SIGWINCH-raising resizes
  private appliedDims = new Map<string, { cols: number; rows: number }>();  // last size actually sent to the pty
  /** Spiegel-Emulator pro Session — die Quelle für Snapshot-Reattaches (emulator.mirror.ts). */
  private mirrors = new Map<string, SessionMirror>();
  /** Spiegel, die erst NACH dem Start des Terminals angelegt wurden und dessen
   *  Vergangenheit nicht kennen (übernommen ohne gesicherten Zustand). Ihr
   *  Vollbild darf den Verlauf eines Clients mit Inhalt nie ersetzen. */
  private partialMirrors = new Set<string>();

  /** Woran jedes Terminal arbeitet — aus dem Titel, den das KI-Werkzeug setzt (activity.ts). */
  private activities = new Map<string, Activity>();
  private activityListeners = new Set<(sessionId: string, activity: Activity | null) => void>();

  /** Meldet jeden ECHTEN Wechsel (nicht das Drehzeichen). Rückgabe: abmelden. */
  onActivity(listener: (sessionId: string, activity: Activity | null) => void): () => void {
    this.activityListeners.add(listener);
    return () => { this.activityListeners.delete(listener); };
  }

  getActivities(): Record<string, Activity> {
    return Object.fromEntries(this.activities);
  }

  private noteTitle(sessionId: string, title: string): void {
    const next = parseActivityTitle(title);
    const prev = this.activities.get(sessionId) ?? null;
    if (sameActivity(prev, next)) return;
    if (next) this.activities.set(sessionId, next); else this.activities.delete(sessionId);
    for (const l of this.activityListeners) {
      try { l(sessionId, next); } catch { /* ein Zuhörer darf den Terminal-Strom nie stören */ }
    }
  }

  /** Optional callback invoked during detached buffering — allows prompt detector
   *  to keep receiving data for server-side auto-approve and FCM push notifications. */
  public detachFeedCallback: ((sessionId: string, data: string) => void) | null = null;

  /** Get all active PTY pids (for restricting system:kill to managed processes). */
  getManagedPids(): Set<number> {
    const pids = new Set<number>();
    for (const session of this.sessions.values()) {
      pids.add(session.pty.pid);
    }
    return pids;
  }

  /** Get the current attach generation for a session (used by ws.handler to tag detach calls). */
  getAttachGen(sessionId: string): number {
    return this.attachGen.get(sessionId) ?? 0;
  }

  /**
   * Der echte Bildschirm einer Session, nachdem der Spiegel alle bisherigen
   * Bytes verarbeitet hat. `null`, wenn kein Spiegel existiert (dann läuft die
   * Prompt-Erkennung auf dem alten Byte-Weg weiter).
   */
  /** Changes whenever the session's screen may have changed (null: no mirror). */
  screenVersion(sessionId: string): number | null {
    return this.mirrors.get(sessionId)?.version ?? null;
  }

  async getScreen(sessionId: string): Promise<ScreenView | null> {
    const mirror = this.mirrors.get(sessionId);
    if (!mirror) return null;
    await mirror.flushed();
    return mirror.screen();
  }

  /** Die neuesten Zeilen samt Scrollback (Rems Paneel). */
  async getRecent(sessionId: string, max = 400): Promise<{ lines: string[]; cols: number } | null> {
    const mirror = this.mirrors.get(sessionId);
    if (!mirror) return null;
    await mirror.flushed();
    return mirror.recent(max);
  }

  /** Läuft in dieser Session gerade ein Vollbild-Programm? (false ohne Spiegel) */
  async isAltScreen(sessionId: string): Promise<boolean> {
    const mirror = this.mirrors.get(sessionId);
    if (!mirror) return false;
    await mirror.flushed();
    return mirror.altScreen;
  }

  /** Hat diese Session einen Spiegel? Entscheidet, welcher Erkennungsweg gilt. */
  /** Will das Programm in dieser Session Eingefügtes in Bracketed-Paste-Markern? */
  wantsBracketedPaste(sessionId: string): boolean {
    return this.mirrors.get(sessionId)?.bracketedPasteMode ?? false;
  }

  hasMirror(sessionId: string): boolean {
    return this.mirrors.has(sessionId);
  }

  /** Set the adaptive batch interval for a session based on measured RTT. */
  setSessionRtt(sessionId: string, rtt: number): void {
    if (!this.sessions.has(sessionId)) return;
    const interval = Math.max(config.outputBufferMs, Math.min(150, Math.round(rtt * 0.4)));
    this.batchIntervals.set(sessionId, interval);
  }

  createSession(
    options: CreateSessionOptions,
    onOutput: OutputCallback,
    onClose: CloseCallback,
  ): TerminalSession {
    if (this.sessions.size >= MAX_SESSIONS) {
      throw new Error(`Maximum session limit reached (${MAX_SESSIONS}). Close existing sessions first.`);
    }

    // Eine vorgegebene ID kommt nur von der Wiederherstellung nach einem
    // Neustart — die App findet ihre Reiter über genau diese ID wieder.
    const id = options.id ?? uuidv4();
    const pty = createPty(options.cols, options.rows, { TMS_SESSION_ID: id }, options.cwd, id);
    const session = this.wireSession(id, pty, options.cols, options.rows, onOutput, onClose);
    logger.success(`Session created: ${id}`);
    return session;
  }

  /**
   * Take over a terminal that kept running in the terminal keeper daemon
   * while this server was gone (restart, update, crash). Same wiring as a
   * fresh session — the shell and whatever runs in it (Claude) never noticed.
   * Starts detached: output buffers until a client reattaches, exactly like
   * after a disconnect.
   */
  adoptSession(
    id: string,
    pty: PtyLike,
    cols: number,
    rows: number,
    /** Vom vorigen Server gesicherter Spiegel — ohne ihn kennt der neue Spiegel
     *  nur, was ab jetzt kommt (Verlauf wäre beim nächsten Vollbild weg). */
    seed?: MirrorState,
  ): TerminalSession {
    const session = this.wireSession(id, pty, cols, rows, () => {}, () => {});
    const mirror = this.mirrors.get(id);
    // Der Titel gilt unabhängig von der Größe — und eine ruhende Sitzung setzt
    // ihn nicht noch einmal: ohne ihn wüsste die App nach dem Neustart nicht
    // mehr, woran hier gearbeitet wurde.
    if (seed?.title) { mirror?.seedTitle(seed.title); this.noteTitle(id, seed.title); }
    // Nur bei gleicher Größe: der gesicherte Strom gilt exakt für seine Maße,
    // und eine PTY ändert über einen Neustart hinweg ihre Größe nicht.
    let verlauf: string;
    if (mirror && seed && seed.cols === cols && seed.rows === rows && seed.data) {
      mirror.feed(seed.data); // vor jedem PTY-Byte — onData liefert erst später
      if (seed.partial) this.partialMirrors.add(id);
      verlauf = seed.partial ? 'wiederhergestellt, Anfang fehlte schon vorher' : 'wiederhergestellt';
    } else {
      this.partialMirrors.add(id);
      verlauf = seed ? `nicht übernommen (gesichert ${seed.cols}x${seed.rows}, PTY ${cols}x${rows})` : 'unbekannt';
    }
    this.detachSession(id);
    logger.success(`Session adopted: ${id} (pid ${pty.pid}, Verlauf ${verlauf})`);
    return session;
  }

  /** Alle Spiegel für den nächsten Server sichern (beim Herunterfahren). */
  async exportMirrorStates(timeoutMs = 1500): Promise<Record<string, MirrorState>> {
    const entries = [...this.mirrors.entries()];
    const flushed = Promise.all(entries.map(([, m]) => m.flushed()));
    await Promise.race([flushed, new Promise((r) => setTimeout(r, timeoutMs))]);
    const out: Record<string, MirrorState> = {};
    for (const [id, m] of entries) {
      try {
        out[id] = { cols: m.cols, rows: m.rows, data: m.serializeNow(), partial: this.partialMirrors.has(id) || undefined, title: m.title || undefined };
      } catch (e) {
        logger.warn(`Spiegel ${id.slice(0, 8)} nicht gesichert: ${(e as Error).message}`);
      }
    }
    return out;
  }

  private wireSession(
    id: string,
    pty: PtyLike,
    cols: number,
    rows: number,
    onOutput: OutputCallback,
    onClose: CloseCallback,
  ): TerminalSession {
    const options = { cols, rows };
    const session: TerminalSession = {
      id,
      pty,
      cols,
      rows,
      createdAt: new Date(),
    };

    this.outputCallbacks.set(id, onOutput);
    this.closeCallbacks.set(id, onClose);

    // Der Spiegel ist Komfort, kein Muss: schlägt er fehl, laufen Reattaches
    // über den alten Replay/Clear-Weg weiter.
    try {
      const mirror = new SessionMirror(options.cols, options.rows);
      mirror.onTitle((title) => this.noteTitle(id, title));
      this.mirrors.set(id, mirror);
    } catch (e) {
      logger.error(`Session mirror creation failed for ${id}: ${(e as Error).message}`);
    }

    pty.onData((data: string) => {
      // Zuerst in den Spiegel — dieselben Bytes in derselben Reihenfolge wie
      // zum Client. Nur so ist ein späteres Snapshot byte-genau äquivalent.
      this.mirrors.get(id)?.feed(data);

      const existing = this.outputBuffers.get(id) || '';
      const combined = existing + data;
      this.outputBuffers.set(id, combined);

      const sinceInput = Date.now() - (this.lastInputAt.get(id) ?? 0);

      // Small buffer = keystroke echo → flush immediately, but ONLY while the
      // user is actually typing. TUI spinners emit identical tiny chunks
      // forever; without this gate every frame became its own WS message.
      if (combined.length <= 32 && sinceInput < ECHO_WINDOW_MS) {
        const pendingTimer = this.outputTimers.get(id);
        if (pendingTimer) { clearTimeout(pendingTimer); this.outputTimers.delete(id); }
        this.outputCallbacks.get(id)?.(id, combined);
        this.outputBuffers.delete(id);
        return;
      }

      // Flush immediately if buffer exceeds 8 KB (large outputs like `cat` of a big file)
      if (combined.length >= OUTPUT_BUFFER_FLUSH_SIZE) {
        const pendingTimer = this.outputTimers.get(id);
        if (pendingTimer) { clearTimeout(pendingTimer); this.outputTimers.delete(id); }
        this.outputCallbacks.get(id)?.(id, combined);
        this.outputBuffers.delete(id);
        return;
      }

      // Medium buffer (> 32 bytes, < 8 KB) = bulk output → batch with timer.
      // While nobody is typing, batch coarser: watching output scroll can't
      // tell 32 ms from 100 ms, but the phone pays per message.
      if (!this.outputTimers.has(id)) {
        const batchMs = sinceInput < ECHO_WINDOW_MS
          ? (this.batchIntervals.get(id) ?? config.outputBufferMs)
          : Math.max(IDLE_BATCH_MS, this.batchIntervals.get(id) ?? config.outputBufferMs);
        const timer = setTimeout(() => {
          const buffered = this.outputBuffers.get(id);
          if (buffered) {
            this.outputCallbacks.get(id)?.(id, buffered);
            this.outputBuffers.delete(id);
          }
          this.outputTimers.delete(id);
        }, batchMs);
        this.outputTimers.set(id, timer);
      }
    });

    pty.onExit(({ exitCode }) => {
      const remaining = this.outputBuffers.get(id);
      if (remaining) {
        this.outputCallbacks.get(id)?.(id, remaining);
        this.outputBuffers.delete(id);
      }
      const timer = this.outputTimers.get(id);
      if (timer) { clearTimeout(timer); this.outputTimers.delete(id); }

      logger.info(`Session ${id} exited with code ${exitCode}`);
      this.closeCallbacks.get(id)?.(id, exitCode);
      this._cleanup(id);
    });

    this.sessions.set(id, session);
    this.attachedIds.add(id);
    // Die Startgröße IST schon angewandt — sonst hebt der erste identische
    // Resize des Clients ein unnötiges SIGWINCH (und damit einen Voll-Repaint).
    this.appliedDims.set(id, { cols: options.cols, rows: options.rows });
    return session;
  }

  /** Detach callbacks without killing the PTY — session stays alive.
   *  Captures CWD + foreground process at the moment of detach.
   *  Installs a buffer callback so any PTY output while detached is captured. */
  /** Detach a session. If `expectedGen` is provided and doesn't match the current
   *  attach generation, the detach is stale (a newer reattach already happened) and is skipped. */
  /** `undelivered`: output this connection's pacer still held back (see
   *  websocket/output.pacer.ts). The client never saw it — it starts the
   *  missed-output buffer, so the next reattach knows the client is behind. */
  detachSession(sessionId: string, expectedGen?: number, undelivered = ''): void {
    if (!this.sessions.has(sessionId)) return;
    // If a generation is specified, only proceed if it matches the current one.
    // This prevents an old connection's close handler from overwriting a newer reattach's callbacks.
    const currentGen = this.attachGen.get(sessionId) ?? 0;
    if (expectedGen !== undefined && expectedGen !== currentGen) {
      logger.info(`Stale detach skipped for ${sessionId} (gen ${expectedGen} vs ${currentGen})`);
      return;
    }
    this.closeCallbacks.delete(sessionId);
    this.attachedIds.delete(sessionId);
    if (undelivered) this.reattachBuffers.set(sessionId, (this.reattachBuffers.get(sessionId) || '') + undelivered);

    // Snapshot CWD and foreground process before the client goes away (async, best-effort)
    const session = this.sessions.get(sessionId)!;
    const pid = session.pty.pid;
    void Promise.all([readProcessCwd(pid), readForegroundProcess(pid)]).then(([cwd, processName]) => {
      if (cwd) session.cwd = cwd;
      if (processName) session.processName = processName;
    });

    // Replace the send-to-client callback with a local buffer + prompt detector feed.
    // The prompt detector must keep receiving data so server-side auto-approve and
    // FCM push notifications continue to work while the client is backgrounded/disconnected.
    this.outputCallbacks.set(sessionId, (_id, data) => {
      const existing = this.reattachBuffers.get(sessionId) || '';
      const combined = existing + data;
      if (combined.length >= REATTACH_BUFFER_MAX) this.reattachOverflow.add(sessionId);
      this.reattachBuffers.set(
        sessionId,
        combined.length >= REATTACH_BUFFER_MAX
          ? combined.slice(combined.length - REATTACH_BUFFER_MAX)
          : combined,
      );
      // Keep prompt detector alive for server-side auto-approve + FCM notifications
      this.detachFeedCallback?.(sessionId, data);
    });
    // No idle timeout any more. A detached terminal used to be killed after
    // four hours without a reconnect — overnight, with the phone asleep, that
    // took every terminal and the Claude session inside it down at once
    // (update.log: 20 such kills, five in the same second on 2026-08-01).
    // A terminal now ends only when the user closes it.
  }

  /** Get a summary of missed output for a detached session. */
  getMissedOutputSummary(sessionId: string): { byteCount: number; lineCount: number } | null {
    const buffered = this.reattachBuffers.get(sessionId);
    if (!buffered) return null;
    const lineCount = (buffered.match(/\n/g) || []).length;
    return { byteCount: buffered.length, lineCount };
  }

  /** Reattach new callbacks to an existing session.
   *
   *  Mit Spiegel-Emulator (Normalfall): weicht der Client-Stand vom
   *  Server-Stand ab (verpasste Ausgabe, andere Breite, Puffer-Überlauf),
   *  bekommt der Client KEIN Replay des rohen Detach-Puffers mehr, sondern
   *  Clear + ein in seiner Breite serialisiertes Vollbild inkl. Historie.
   *  Cursor-relative Frames aus der Abwesenheit können so nie wieder gegen
   *  falsche Breiten oder mitten im Frame abgespielt werden.
   *
   *  Ohne Spiegel (Anlage fehlgeschlagen): alter Weg — Replay, bei
   *  Breitenwechsel/Überlauf Clear (siehe reattach.policy.ts). */
  reattachSession(
    sessionId: string,
    onOutput: OutputCallback,
    onClose: CloseCallback,
    clientCols?: number,
    clientRows?: number,
    /** Das Terminal des Clients ist leer (App-Kaltstart) → immer Vollbild schicken. */
    clientFresh = false,
  ): TerminalSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;

    // Advance the attach generation — any pending detach with the old gen becomes a no-op
    const nextGen = (this.attachGen.get(sessionId) ?? 0) + 1;
    this.attachGen.set(sessionId, nextGen);

    // Set callbacks BEFORE flushing the reattach buffer so that any PTY output
    // arriving during the flush goes to the new client instead of being dropped.
    this.outputCallbacks.set(sessionId, onOutput);
    this.closeCallbacks.set(sessionId, onClose);
    this.attachedIds.add(sessionId);

    const buffered = this.reattachBuffers.get(sessionId);
    const overflowed = this.reattachOverflow.has(sessionId);
    const mirror = this.mirrors.get(sessionId);

    // Ein Spiegel ohne Vorgeschichte (übernommen ohne gesicherten Zustand) kennt
    // nur den Rest seit dem Server-Start: sein Vollbild würde einem Client mit
    // Inhalt den ganzen Verlauf wegnehmen. Dann lieber der Replay-Weg unten.
    if (mirror && this.partialMirrors.has(sessionId) && mirror.historyFull) this.partialMirrors.delete(sessionId);
    const mirrorUsable = mirror && (clientFresh || !this.partialMirrors.has(sessionId));
    if (mirror && mirrorUsable && wantsSnapshot(session.cols, clientCols, buffered?.length ?? 0, overflowed, clientFresh)) {
      this.reattachBuffers.delete(sessionId);
      this.reattachOverflow.delete(sessionId);
      // In Client-Größe reflowen, BEVOR serialisiert wird — das Snapshot muss
      // exakt für die Breite gelten, in der der Client es anzeigen wird.
      if (clientCols && clientRows) mirror.resize(clientCols, clientRows);
      // Bis zum Schnittpunkt schlucken: alles, was der Batcher jetzt noch
      // flusht, ist bereits im Spiegel und damit gleich im Snapshot enthalten.
      this.outputCallbacks.set(sessionId, () => {});
      void mirror.flushed().then(() => {
        // Direkt nach flushed() (Microtask) kann kein neues PTY-Ereignis
        // dazwischengelaufen sein — dies ist der exakte Schnittpunkt.
        if (this.attachGen.get(sessionId) !== nextGen) return; // neuerer Attach übernahm
        if (!this.sessions.has(sessionId)) return;             // Session starb währenddessen
        // Batch-Reste sind Schnittpunkt-Vergangenheit → stecken im Snapshot.
        const pending = this.outputTimers.get(sessionId);
        if (pending) { clearTimeout(pending); this.outputTimers.delete(sessionId); }
        this.outputBuffers.delete(sessionId);
        onOutput(sessionId, CLEAR_SEQUENCE + mirror.serializeNow());
        this.outputCallbacks.set(sessionId, onOutput);
      });
      logger.success(
        `Session reattached via snapshot: ${sessionId.slice(0, 8)} ` +
        `(cols ${session.cols}→${clientCols ?? '?'}, missed=${buffered?.length ?? 0}B, overflow=${overflowed}, fresh=${clientFresh})`,
      );
      this.healPtyDims(sessionId, session, clientCols, clientRows);
      return session;
    }

    // ── Fallback ohne Spiegel: Rückstand abspielen — oder bei Breitenwechsel/
    // Überlauf erst leeren; das frische Bild malt die TUI dann selbst, sobald
    // der auf den Reattach folgende Resize SIGWINCH hebt.
    const plan = planReattach(session.cols, clientCols, overflowed);
    if (plan.clear) {
      logger.info(
        `Reattach ${sessionId.slice(0, 8)}: clearing client (cols ${session.cols}→${clientCols ?? '?'}, ` +
        `overflow=${overflowed}, buffered=${buffered?.length ?? 0}B)`,
      );
      onOutput(sessionId, CLEAR_SEQUENCE);
    }
    if (buffered) {
      if (plan.replay) {
        const trimmed = this.trimToLineBoundary(buffered);
        if (trimmed.length > 0) {
          onOutput(sessionId, trimmed);
        }
      }
      this.reattachBuffers.delete(sessionId);
    }
    this.reattachOverflow.delete(sessionId);

    logger.success(`Session reattached: ${sessionId}`);
    this.healPtyDims(sessionId, session, clientCols, clientRows);
    return session;
  }

  /** DIAGNOSIS ONLY — never resizes. An earlier version healed the PTY to the
   *  reattach dims; terminal-history evidence killed it: the client's attach
   *  dims are unreliable (rows measured mid-animation — 9 rows with the
   *  keyboard open —, widths bleeding across cards: four sessions all
   *  reattached as 39x32). Every heal raised SIGWINCH, Claude Code repainted
   *  its whole live region, and the repaint landed BELOW the old copy — the
   *  duplicated/overlapping paragraphs users reported. The client re-asserts
   *  its true xterm dims through the settle-protected resize path instead;
   *  this log line stays so a real stale-width case remains visible. */
  private healPtyDims(
    sessionId: string,
    session: TerminalSession,
    clientCols?: number,
    clientRows?: number,
  ): void {
    if (!clientCols || !clientRows) return;
    if (session.cols !== clientCols) {
      logger.info(
        `Reattach ${sessionId.slice(0, 8)}: client cols differ ` +
        `(pty ${session.cols}x${session.rows}, client ${clientCols}x${clientRows}) — not healing, awaiting client resize`,
      );
    }
  }

  /** Trim a buffer to a clean boundary at the start (skip any partial line and
   *  incomplete ANSI escape sequences that could corrupt the terminal display). */
  private trimToLineBoundary(buf: string): string {
    // If the buffer was already captured from the start (not sliced), it's clean
    if (buf.length < REATTACH_BUFFER_MAX) return buf;

    // The buffer was sliced from a larger stream — the start may be mid-ANSI-sequence
    // or mid-line. Skip to the first complete line after any partial ANSI sequences.
    const firstNewline = buf.indexOf('\n');
    if (firstNewline === -1) return buf; // no newlines at all, send as-is

    let start = firstNewline + 1;

    // After skipping the first partial line, check if we're still inside an incomplete
    // ANSI escape sequence. An incomplete sequence looks like: \x1b followed by [ and
    // then digits/semicolons but no terminating letter (A-Z, a-z).
    // Scan up to 32 chars to find the end of any stale partial sequence.
    const chunk = buf.slice(start, start + 32);
    if (/^[0-9;]*[A-Za-z]/.test(chunk)) {
      // Looks like the tail of a split CSI sequence (e.g., "27;200mText")
      // Skip past the terminating letter
      const match = chunk.match(/^[0-9;]*[A-Za-z]/);
      if (match) start += match[0].length;
    }

    return buf.slice(start);
  }

  write(sessionId: string, data: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    this.lastInputAt.set(sessionId, Date.now());
    session.pty.write(data);
    return true;
  }

  resize(sessionId: string, cols: number, rows: number): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    // Record the requested dims immediately so reattach / status reflect intent.
    session.cols = cols;
    session.rows = rows;
    // ── Coalesce SIGWINCH-raising pty.resize calls ──────────────────────────
    // A keyboard/layout/pane animation — and several mounted WebViews resizing
    // in lockstep — fires dozens of resizes with oscillating row counts
    // (47x53→52→50→33→29…). Each pty.resize raises SIGWINCH, making Claude
    // Code's Ink renderer reprint its whole live region; when the anchor shifts
    // the reprint is APPENDED rather than overwritten → the duplicated /
    // overlapping scrollback the user sees after reconnecting. Only the FINAL
    // stable size matters, so debounce: wait until the resizes stop, then raise
    // exactly ONE SIGWINCH — and skip it entirely if the real pty size is
    // unchanged (the common reattach case: client re-sends the current dims).
    //
    // 60 ms statt 200 ms: Ein Sturm feuert im 16-ms-Takt und hält den Timer
    // ohnehin zurück, bis Ruhe ist — für den EINZELNEN echten Resize aber war
    // jede Wartemilli ein Fenster, in dem die TUI für die alte Breite in einen
    // Client malt, der schon auf die neue umgebrochen hat (die verschränkten
    // Zeilen). Der Client debounct seit dem Spalten-Freeze selbst sauber.
    const existing = this.resizeTimers.get(sessionId);
    if (existing) clearTimeout(existing);
    this.resizeTimers.set(sessionId, setTimeout(() => {
      this.resizeTimers.delete(sessionId);
      const s = this.sessions.get(sessionId);
      if (!s) return;
      const applied = this.appliedDims.get(sessionId);
      if (applied && applied.cols === s.cols && applied.rows === s.rows) return; // real size unchanged → no SIGWINCH
      s.pty.resize(s.cols, s.rows);
      // Der Spiegel folgt der PTY — nur so gilt sein Snapshot für die Breite,
      // in der die TUI wirklich malt.
      this.mirrors.get(sessionId)?.resize(s.cols, s.rows);
      this.appliedDims.set(sessionId, { cols: s.cols, rows: s.rows });
    }, 60));
    return true;
  }

  closeSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    this.sessions.delete(sessionId); // prevent reattach
    session.pty.kill(); // onExit will handle full cleanup
    logger.info(`Session closed: ${sessionId}`);
    return true;
  }

  closeAllSessions(): void {
    for (const [id] of this.sessions) {
      this.closeSession(id);
    }
  }

  /**
   * Server shutdown while the terminal keeper holds the terminals: forget them
   * here WITHOUT killing anything — the next server adopts them. (Without the
   * keeper, shutdown still has to closeAllSessions(): the PTYs are our children.)
   */
  releaseAllSessions(): void {
    for (const id of [...this.sessions.keys()]) this._cleanup(id);
  }

  detachAllSessions(): void {
    for (const [id] of this.sessions) {
      this.detachSession(id);
    }
  }

  /** Läuft diese Session, ohne dass ihre Ausgabe bei einem Client landet?
   *  Dann wandert alles in den Puffer — der Nutzer tippt ins Leere und sieht nichts. */
  isDetached(sessionId: string): boolean {
    return this.sessions.has(sessionId) && !this.attachedIds.has(sessionId);
  }

  getSession(sessionId: string): TerminalSession | undefined {
    return this.sessions.get(sessionId);
  }

  /** All live sessions — the snapshotter needs pid, dims and cwd of each. */
  listSessions(): TerminalSession[] {
    return [...this.sessions.values()];
  }

  /**
   * Push a line into the OUTPUT stream of a session, as if the pty had printed it.
   *
   * Used for the restore marker. Writing into the shell instead would EXECUTE the
   * text and leave it in the shell history — this only shows it.
   *
   * Feeds the mirror first and then the client, in the same order as real pty
   * data, so a later snapshot reattach stays byte-equivalent. While detached it
   * goes into the reattach buffer, exactly like real output would.
   */
  injectOutput(sessionId: string, text: string): void {
    if (!this.sessions.has(sessionId)) return;
    // Dim, on its own line, so it cannot be mistaken for program output.
    const line = `\r\n\x1b[2m${text}\x1b[0m\r\n`;
    this.mirrors.get(sessionId)?.feed(line);
    if (this.attachedIds.has(sessionId)) {
      this.outputCallbacks.get(sessionId)?.(sessionId, line);
    } else {
      this.reattachBuffers.set(sessionId, (this.reattachBuffers.get(sessionId) ?? '') + line);
    }
  }

  getSessionCount(): number {
    return this.sessions.size;
  }

  private _cleanup(sessionId: string): void {
    this.sessions.delete(sessionId); // tolerate already-deleted
    this.outputCallbacks.delete(sessionId);
    this.closeCallbacks.delete(sessionId);
    this.outputBuffers.delete(sessionId);
    this.reattachBuffers.delete(sessionId);
    this.reattachOverflow.delete(sessionId);
    this.batchIntervals.delete(sessionId);
    this.lastInputAt.delete(sessionId);
    this.attachGen.delete(sessionId);
    this.attachedIds.delete(sessionId);
    const t = this.outputTimers.get(sessionId);
    if (t) { clearTimeout(t); this.outputTimers.delete(sessionId); }
    const r = this.resizeTimers.get(sessionId);
    if (r) { clearTimeout(r); this.resizeTimers.delete(sessionId); }
    this.appliedDims.delete(sessionId);
    this.activities.delete(sessionId);
    this.mirrors.get(sessionId)?.dispose();
    this.mirrors.delete(sessionId);
    this.partialMirrors.delete(sessionId);
  }
}

// Global singleton — sessions survive WebSocket disconnects
export const globalManager = new TerminalManager();
