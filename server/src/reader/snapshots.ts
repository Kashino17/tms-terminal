/**
 * Snapshots of a project folder, so the reader can show what changed in each
 * round — whichever CLI made the change, and changes made by hand too.
 *
 * A hidden git store per project under ~/.tms-terminal/snapshots/<key>.git:
 * `git add -A` + `write-tree` against the project folder as work tree, with
 * the store's OWN index. The project's own .git, index and history are never
 * touched; its .gitignore rules apply. Only trees are written (no commits).
 *
 * Folders that are not projects (the home folder, the disk root) and folders
 * with too many files are not snapshotted.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { parseUnified } from './diff';
import type { FileDiff } from './types';

export interface Snap { at: number; tree: string }

const MAX_FILES = 25_000;
const MAX_SNAPS = 800;
const ADD_TIMEOUT_MS = 30_000;
const SLOW_PAUSE_MS = 30 * 60_000;
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const EXCLUDE = [
  '.git/', 'node_modules/', '.next/', '.nuxt/', '.turbo/', '.cache/', 'dist/', 'build/', 'out/', 'target/', 'coverage/',
  'Pods/', 'DerivedData/', '.gradle/', '.venv*/', 'venv/', '__pycache__/', '.mypy_cache/', '.pytest_cache/',
  '*.log', '.DS_Store', '*.apk', '*.aab', '*.ipa', '*.zip', '*.tar', '*.tgz', '*.gz', '*.dmg', '*.mp4', '*.mov', '*.mp3', '*.wav',
  '*.sqlite', '*.db', '*.db-*', '*.keystore', '.env', '.env.*',
].join('\n') + '\n';

interface Store {
  root: string; gitDir: string; snaps: Snap[]; disabled?: string; lastAt: number; checked: boolean;
  /** The snapshot being taken, and at most one waiting behind it (requests in between share it). */
  running: Promise<Snap | null> | null; waiting: Promise<Snap | null> | null;
  /** How long the last snapshot took: slow folders are snapshotted less often. */
  cost: number;
  /** A snapshot did not finish (e.g. iCloud files that download on read): pause until then. */
  slowUntil: number;
}

export class Snapshots {
  private stores = new Map<string, Store>();
  private gitOk: boolean | null = null;

  constructor(private readonly base = path.join(os.homedir(), '.tms-terminal', 'snapshots')) {}

  private run(args: string[], store: Store | null, opts: { timeout?: number; maxBuffer?: number; cwd?: string } = {}): Promise<string> {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
    const pre: string[] = ['-c', 'core.quotepath=false', '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false'];
    if (store) { env.GIT_INDEX_FILE = path.join(store.gitDir, 'tms-index'); pre.push('--git-dir', store.gitDir, '--work-tree', store.root); }
    return new Promise((resolve, reject) => {
      execFile('git', [...pre, ...args], { env, cwd: opts.cwd || store?.root, timeout: opts.timeout ?? 60_000, maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024, windowsHide: true },
        (err, stdout) => (err ? reject(err) : resolve(stdout)));
    });
  }

  private async hasGit(): Promise<boolean> {
    if (this.gitOk === null) this.gitOk = await this.run(['--version'], null, { cwd: os.homedir(), timeout: 5000 }).then(() => true, () => false);
    return this.gitOk;
  }

  /** The project a folder belongs to: its git top level, or the folder itself. */
  async projectRoot(dir: string): Promise<string> {
    const top = await this.run(['rev-parse', '--show-toplevel'], null, { cwd: dir, timeout: 5000 }).catch(() => '');
    return path.resolve(top.trim() || dir);
  }

  private keyOf(root: string): string { return crypto.createHash('sha1').update(root).digest('hex').slice(0, 20); }

  private store(root: string): Store {
    let s = this.stores.get(root);
    if (s) return s;
    const gitDir = path.join(this.base, this.keyOf(root) + '.git');
    let snaps: Snap[] = [];
    try { snaps = JSON.parse(fs.readFileSync(path.join(gitDir, 'tms-snaps.json'), 'utf8')); } catch { /* new */ }
    s = { root, gitDir, snaps: Array.isArray(snaps) ? snaps : [], lastAt: 0, checked: false, running: null, waiting: null, cost: 0, slowUntil: 0 };
    const home = path.resolve(os.homedir());
    if (root === home || root === path.parse(root).root) s.disabled = 'not-a-project';
    this.stores.set(root, s);
    return s;
  }

  /** Why a folder is not snapshotted ('' = it is). */
  status(root: string): string {
    const s = this.stores.get(root);
    if (!s) return '';
    return s.disabled || (s.slowUntil > Date.now() ? 'too-slow' : '');
  }

  private async init(s: Store): Promise<void> {
    if (s.checked) return;
    s.checked = true;
    if (!(await this.hasGit())) { s.disabled = 'no-git'; return; }
    if (!fs.existsSync(path.join(s.gitDir, 'HEAD'))) {
      fs.mkdirSync(this.base, { recursive: true });
      await this.run(['init', '-q', '--bare', s.gitDir], null, { cwd: this.base });
      await this.run(['config', 'core.bare', 'false'], s);
      await this.run(['config', 'gc.auto', '0'], s);
      fs.writeFileSync(path.join(s.gitDir, 'tms-root'), s.root);
    }
    fs.mkdirSync(path.join(s.gitDir, 'info'), { recursive: true });
    fs.writeFileSync(path.join(s.gitDir, 'info', 'exclude'), EXCLUDE);
    // Too many files: a snapshot would take too long and fill the disk.
    const list = await this.run(['ls-files', '-z', '--others', '--cached', '--exclude-standard'], s, { timeout: 30_000 }).catch(() => null);
    if (list === null) { s.disabled = 'error'; return; }
    let n = 0; for (let i = 0; i < list.length; i++) if (list.charCodeAt(i) === 0) n++;
    if (n > MAX_FILES) s.disabled = 'too-big';
  }

  /**
   * Take a snapshot (one at a time per project). Returns the newest snapshot,
   * or null. With `minGapMs` (the periodic one) nothing is done when the last
   * snapshot is recent — "recent" grows with how slow the folder is.
   */
  snapshot(root: string, minGapMs = 0): Promise<Snap | null> {
    const s = this.store(root);
    if (s.disabled) return Promise.resolve(null);
    if (s.slowUntil > Date.now()) return Promise.resolve(s.snaps[s.snaps.length - 1] || null);
    if (minGapMs && s.running) return s.running;
    if (s.waiting) return s.waiting;
    const take = (): Promise<Snap | null> => this.take(s, minGapMs);
    if (!s.running) {
      s.running = take().finally(() => { s.running = null; });
      return s.running;
    }
    s.waiting = s.running.catch(() => null).then(() => {
      s.waiting = null;
      s.running = take().finally(() => { s.running = null; });
      return s.running;
    });
    return s.waiting;
  }

  private async take(s: Store, minGapMs: number): Promise<Snap | null> {
    await this.init(s);
    if (s.disabled) return null;
    const last = s.snaps[s.snaps.length - 1] || null;
    if (minGapMs && last && Date.now() - s.lastAt < Math.max(minGapMs, s.cost * 10)) return last;
    const at = Date.now();
    try {
      // A file that cannot be read in time (iCloud downloads on read) stalls git:
      // then no tree is written — it would be missing files — and the folder rests.
      const added = await this.run(['add', '-A', '--ignore-errors', '.'], s, { timeout: ADD_TIMEOUT_MS }).then(() => true, (e: { killed?: boolean; signal?: string }) => !(e && (e.killed || e.signal)));
      if (!added) { s.slowUntil = Date.now() + SLOW_PAUSE_MS; s.lastAt = at; return last; }
      const tree = (await this.run(['write-tree'], s, { timeout: 30_000 })).trim();
      s.lastAt = at;
      s.cost = Date.now() - at;
      if (!/^[0-9a-f]{40,64}$/.test(tree) || tree === EMPTY_TREE) return last;
      if (last && last.tree === tree) return last;
      const snap = { at, tree };
      s.snaps.push(snap);
      if (s.snaps.length > MAX_SNAPS) s.snaps.splice(0, s.snaps.length - MAX_SNAPS);
      fs.writeFileSync(path.join(s.gitDir, 'tms-snaps.json'), JSON.stringify(s.snaps));
      return snap;
    } catch { s.lastAt = at; s.cost = Date.now() - at; return last; }
  }

  /** The newest snapshot there is. */
  latest(root: string): Snap | null { const snaps = this.store(root).snaps; return snaps[snaps.length - 1] || null; }

  /** The newest snapshot taken at or before `t`. */
  before(root: string, t: number): Snap | null {
    const snaps = this.store(root).snaps;
    let best: Snap | null = null;
    for (const s of snaps) { if (s.at <= t) best = s; else break; }
    return best;
  }

  /** Changed files between two snapshots. `full` = every line of the file (one path). */
  async diff(root: string, a: string, b: string, only?: string, full = false): Promise<FileDiff[]> {
    if (a === b) return [];
    const s = this.store(root);
    const args = ['diff', '--no-color', '--no-ext-diff', '-M', full ? '-U1000000' : '-U3', a, b];
    if (only) args.push('--', only);
    const out = await this.run(args, s, { timeout: 30_000 }).catch(() => '');
    return parseUnified(out, full ? 20_000 : undefined);
  }
}

export const snapshots = new Snapshots();
