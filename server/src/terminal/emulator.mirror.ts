/**
 * Server-seitiger Spiegel-Emulator pro Session (tmux-Prinzip).
 *
 * Warum: Beim Wiederanhängen wurde bisher der rohe Detach-Puffer (bis 300 KB
 * ANSI) in das Client-Terminal nachgespielt. Diese Bytes sind cursor-relative
 * Frames, gemalt für GENAU die Breite von damals — nach Falten/Drehen oder
 * mitten im Frame abgespielt erzeugen sie die verklebten, verschränkten und
 * gedoppelten Zeilen. Ein Replay kann das prinzipbedingt nicht sauber lösen.
 *
 * Stattdessen konsumiert dieser Spiegel denselben Byte-Strom wie der Client
 * und hält damit den WAHREN Bildschirm + Historie. Beim Wiederanhängen bekommt
 * der Client kein Replay mehr, sondern ein fertiges, in seiner aktuellen
 * Breite serialisiertes Vollbild (inkl. Scrollback) — korrekt per Konstruktion,
 * egal was während der Abwesenheit passiert ist.
 */
import { Terminal } from '@xterm/headless';
import { SerializeAddon } from '@xterm/addon-serialize';

/**
 * Der WAHRE Bildschirm einer Session: was ein Mensch sähe, nicht was durch die
 * Leitung kam. Die Prompt-Erkennung arbeitet ausschließlich hierauf — der
 * ANSI-gestrippte Byte-Strom kennt keine Bildschirmzeilen (Cursor-Sprünge
 * verschwinden beim Strippen, Zeilen werden falsch geschnitten, alte Frames
 * bleiben stehen).
 */
export interface ScreenView {
  /** Sichtbare Zeilen, oben nach unten. Nachlaufende Leerzeichen entfernt. */
  rows: string[];
  cursorX: number;
  /** Index in `rows` — nicht im Scrollback. */
  cursorY: number;
  cols: number;
}

/** Historie im Spiegel. Muss >= dem sein, was der Client anzeigen kann
 *  (Season-2-DOM-Fenster: 800 Zeilen), klein genug für 50 Sessions im RAM. */
const MIRROR_SCROLLBACK = 1500;
/** So viele Historie-Zeilen wandern maximal ins Snapshot. */
const SNAPSHOT_SCROLLBACK = 1000;

/** Gesicherter Spiegel (Bildschirm + Historie) — überlebt so einen Server-Neustart. */
export interface MirrorState {
  cols: number;
  rows: number;
  /** serializeNow()-Ausgabe, gültig für genau cols×rows. */
  data: string;
  /** Schon dieser Spiegel kannte nicht die ganze Vergangenheit. */
  partial?: boolean;
  /** Der Fenstertitel, den das Programm zuletzt gesetzt hat (steckt nicht in `data`). */
  title?: string;
}

export class SessionMirror {
  private term: Terminal;
  private serializer: SerializeAddon;

  constructor(cols: number, rows: number) {
    this.term = new Terminal({
      cols,
      rows,
      scrollback: MIRROR_SCROLLBACK,
      allowProposedApi: true,
    });
    this.serializer = new SerializeAddon();
    this.term.loadAddon(this.serializer);
    this.term.onTitleChange((title) => {
      this.lastTitle = title;
      this.titleListener?.(title);
    });
  }

  private lastTitle = '';
  private titleListener: ((title: string) => void) | null = null;
  /** Der Fenstertitel (OSC 0/2), den das Programm im Terminal zuletzt gesetzt hat. */
  get title(): string { return this.lastTitle; }
  /** Titel aus einem gesicherten Zustand übernehmen (löst keine Meldung aus). */
  seedTitle(title: string): void { this.lastTitle = title; }
  /** Meldet jede Titeländerung — KI-Werkzeuge schreiben dort, woran sie arbeiten (activity.ts). */
  onTitle(listener: (title: string) => void): void { this.titleListener = listener; }

  /** Denselben Byte-Strom füttern, der auch zum Client geht (Reihenfolge zählt). */
  /** Goes up with every byte fed and every resize: an unchanged number means an unchanged screen. */
  version = 0;

  feed(data: string): void {
    this.version++;
    this.term.write(data);
  }

  /** Im Gleichschritt mit der PTY halten — sofort, ohne Debounce (reflowt nur den Spiegel). */
  resize(cols: number, rows: number): void {
    this.version++;
    if (this.term.cols === cols && this.term.rows === rows) return;
    this.term.resize(cols, rows);
  }

  get cols(): number { return this.term.cols; }
  /** Läuft gerade ein Vollbild-Programm (alternativer Bildschirm, z. B. OpenCode, vim)? */
  get altScreen(): boolean { return this.term.buffer.active.type === 'alternate'; }
  /** Hat das Programm Bracketed Paste eingeschaltet (DECSET 2004)? Siehe paste.policy.ts. */
  get bracketedPasteMode(): boolean { return this.term.modes.bracketedPasteMode; }
  get rows(): number { return this.term.rows; }
  /** Hält der Spiegel so viel Verlauf, wie ein Snapshot überhaupt mitnimmt?
   *  Dann ist eine fehlende Vorgeschichte egal — sie wäre ohnehin abgeschnitten. */
  get historyFull(): boolean { return this.term.buffer.normal.length >= SNAPSHOT_SCROLLBACK + this.term.rows; }

  /**
   * Wartet den Parser-Rückstand ab (write ist asynchron): ein leeres write
   * reiht sich hinter alle offenen Häppchen ein. Löst die Promise im
   * Write-Callback auf — die anschließende Microtask läuft, BEVOR ein neues
   * PTY-Ereignis dazwischenkommen kann. Wer im `.then` sofort serialisiert,
   * bekommt also einen exakten Schnittpunkt: alles davor Gefütterte ist im
   * Snapshot, alles danach läuft als normale Live-Ausgabe hinterher.
   */
  flushed(): Promise<void> {
    return new Promise((resolve) => this.term.write('', () => resolve()));
  }

  /**
   * Vollbild + Historie als ANSI-Strom, gültig für die AKTUELLE Spiegel-Größe.
   * Synchron — direkt nach `flushed()` aufrufen (siehe dort).
   *
   * Das Ergebnis stellt auch die Eingabe-Modi wieder her, die eine TUI vor dem
   * Abriss eingeschaltet hatte: ohne DECCKM kämen z. B. Pfeiltasten in Claudes
   * Auswahlmenü nach einem Reattach falsch kodiert an.
   */
  serializeNow(): string {
    let out = this.serializer.serialize({ scrollback: SNAPSHOT_SCROLLBACK });
    const modes = this.term.modes;
    if (modes.applicationCursorKeysMode) out += '\x1b[?1h';
    if (modes.bracketedPasteMode) out += '\x1b[?2004h';
    if (modes.applicationKeypadMode) out += '\x1b=';
    if (!modes.wraparoundMode) out += '\x1b[?7l';
    return out;
  }

  /**
   * Der sichtbare Bildschirm als Text. Synchron — wie `serializeNow()` direkt
   * nach `flushed()` aufrufen, sonst fehlen noch nicht verarbeitete Bytes.
   */
  screen(): ScreenView {
    const buf = this.term.buffer.active;
    const rows: string[] = [];
    for (let y = 0; y < this.term.rows; y++) {
      const line = buf.getLine(buf.viewportY + y);
      rows.push(line ? line.translateToString(true) : '');
    }
    // Die App gibt der PTY eine virtuelle Höhe (200 Zeilen, siehe bridge.js) —
    // darunter liegen oft 170 Leerzeilen, die kein Mensch sieht. Wer „die
    // letzten N Zeilen" liest (Prompt-Erkennung, Auto-Approve), muss beim
    // Inhaltsende landen, nicht in der Leere. Nie über den Cursor hinaus kürzen.
    let n = rows.length;
    while (n > buf.cursorY + 1 && rows[n - 1] === '') n--;
    rows.length = n;
    return { rows, cursorX: buf.cursorX, cursorY: buf.cursorY, cols: this.term.cols };
  }

  /**
   * The newest `max` lines including the scrollback, up to where the content ends
   * (Rem's panel: the whole recent conversation, not only the visible 30 lines — 06.12.).
   */
  recent(max: number): { lines: string[]; cols: number } {
    const buf = this.term.buffer.active;
    const end = buf.viewportY + buf.cursorY;   // last line with content (the cursor's)
    let last = buf.length - 1;
    while (last > end && !(buf.getLine(last)?.translateToString(true) ?? '')) last--;
    const from = Math.max(0, last - max + 1);
    const lines: string[] = [];
    for (let y = from; y <= last; y++) lines.push(buf.getLine(y)?.translateToString(true) ?? '');
    while (lines.length && !lines[0].trim()) lines.shift();
    return { lines, cols: this.term.cols };
  }

  dispose(): void {
    this.term.dispose();
  }
}
