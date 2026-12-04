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
 *
 * iCloud ("Optimize Mac Storage") leaves files on disk as dataless stubs that
 * download when read — reading thousands of them stalls for minutes. So the
 * store does not use `git add -A`: it lists the files itself, skips stubs
 * (lstat: size > 0 but no blocks on disk) and hands the rest to
 * `git update-index`. A stub that was snapshotted before keeps its entry. One
 * that never was is a "ghost": when it is downloaded later it would look new,
 * so diffs leave out ghosts that appear as added.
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
/** The first snapshot reads every file once. */
const FIRST_TIMEOUT_MS = 180_000;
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
  /** Files skipped as iCloud stubs while not yet in the store (see header). */
  ghosts: Set<string>;
}

/** An iCloud file whose content is not on disk (reading it would download it). */
function isStub(st: fs.Stats): boolean {
  return process.platform === 'darwin' && st.isFile() && st.size > 0 && st.blocks === 0;
}

export class Snapshots {
  private stores = new Map<string, Store>();
  private gitOk: boolean | null = null;

  constructor(private readonly base = path.join(os.homedir(), '.tms-terminal', 'snapshots')) {}

  private run(args: string[], store: Store | null, opts: { timeout?: number; maxBuffer?: number; cwd?: string; input?: string } = {}): Promise<string> {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
    const pre: string[] = ['-c', 'core.quotepath=false', '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false'];
    if (store) { env.GIT_INDEX_FILE = path.join(store.gitDir, 'tms-index'); pre.push('--git-dir', store.gitDir, '--work-tree', store.root); }
    return new Promise((resolve, reject) => {
      const child = execFile('git', [...pre, ...args], { env, cwd: opts.cwd || store?.root, timeout: opts.timeout ?? 60_000, maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024, windowsHide: true },
        (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr: String(stderr || '') })) : resolve(stdout)));
      if (opts.input != null) { child.stdin?.on('error', () => { /* git died; the callback reports it */ }); child.stdin?.end(opts.input); }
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
    let ghosts: string[] = [];
    try { ghosts = JSON.parse(fs.readFileSync(path.join(gitDir, 'tms-ghosts.json'), 'utf8')); } catch { /* none */ }
    s = { root, gitDir, snaps: Array.isArray(snaps) ? snaps : [], lastAt: 0, checked: false, running: null, waiting: null, cost: 0, slowUntil: 0,
      ghosts: new Set(Array.isArray(ghosts) ? ghosts : []) };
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
  }

  /**
   * Bring the store's index up to the folder: every listed file that is on
   * disk, minus iCloud stubs. False = it did not finish in time.
   */
  private async stage(s: Store, timeout: number): Promise<boolean> {
    const slow = (e: { killed?: boolean; signal?: string }): never | null => { if (e && (e.killed || e.signal)) return null; throw e; };
    const out = await this.run(['ls-files', '-z', '--others', '--cached', '--exclude-standard'], s, { timeout }).catch(slow);
    if (out === null) return false;
    const listed = [...new Set(out.split('\0').filter(Boolean))];
    // Too many files: a snapshot would take too long and fill the disk.
    if (listed.length > MAX_FILES) { s.disabled = 'too-big'; return true; }
    const inIndex = await this.run(['ls-files', '-z', '--cached'], s, { timeout }).catch(slow);
    if (inIndex === null) return false;
    const cached = new Set(inIndex.split('\0').filter(Boolean));
    const paths: string[] = [];
    let newGhost = false;
    for (let i = 0; i < listed.length; i += 256) {
      const part = listed.slice(i, i + 256);
      const stats = await Promise.all(part.map((p) => fs.promises.lstat(path.join(s.root, p)).catch(() => null)));
      part.forEach((p, k) => {
        const st = stats[k];
        if (!st) { paths.push(p); return; } // gone: --remove drops it
        if (isStub(st)) { if (!cached.has(p) && !s.ghosts.has(p)) { s.ghosts.add(p); newGhost = true; } return; }
        if (st.isFile() || st.isSymbolicLink()) paths.push(p); // not folders (nested repositories)
      });
    }
    if (newGhost) fs.writeFileSync(path.join(s.gitDir, 'tms-ghosts.json'), JSON.stringify([...s.ghosts]));
    // A path git cannot take (unreadable, odd name) fails the whole call: leave it out and retry.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.run(['update-index', '--add', '--remove', '-z', '--stdin'], s, { timeout, input: paths.join('\0') });
        return true;
      } catch (e) {
        const err = e as { killed?: boolean; signal?: string; stderr?: string };
        if (err.killed || err.signal) return false;
        const bad = /Unable to process path (.+)/.exec(err.stderr || '');
        const at = bad ? paths.indexOf(bad[1].trim()) : -1;
        if (at < 0) throw e;
        paths.splice(at, 1);
      }
    }
    throw new Error('update-index');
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
      // Still too slow (a stub missed, a very slow disk): no tree is written —
      // it would be missing files — and the folder rests.
      const added = await this.stage(s, last ? ADD_TIMEOUT_MS : FIRST_TIMEOUT_MS);
      if (s.disabled) return null;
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
    const get = async (renames: boolean): Promise<FileDiff[]> => {
      const args = ['diff', '--no-color', '--no-ext-diff', renames ? '-M' : '--no-renames', full ? '-U1000000' : '-U3', a, b];
      if (only) args.push('--', only);
      return parseUnified(await this.run(args, s, { timeout: 30_000 }).catch(() => ''), full ? 20_000 : undefined);
    };
    // A ghost that was downloaded in between is not new. Rename detection may
    // have paired it with a deleted file: then compare without renames.
    const ghost = (f: FileDiff): boolean => s.ghosts.has(f.path) && (f.status === 'A' || !!f.from);
    let files = await get(true);
    if (files.some(ghost)) files = await get(false);
    return files.filter((f) => !ghost(f));
  }

  /** Whether a project-relative path was skipped as an iCloud stub (its changes may be missing from diffs). */
  isGhost(root: string, rel: string): boolean { return this.store(root).ghosts.has(rel); }
}

export const snapshots = new Snapshots();
