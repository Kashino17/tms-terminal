/**
 * Rem remembers the conversation across closing the room: the last 40 plain
 * messages (what was said, not the tool traffic in between).
 *
 * The file is stamped with the persona it was spoken under. A new persona starts
 * with an empty memory: the model copies its own earlier sentences, so an old
 * "ich bin nur Bits und Bytes" kept her a machine under the new character (05.12.).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ChatMsg } from './llm';
import { logger } from '../utils/logger';
import { PERSONA_ID } from './persona';

const KEEP = 40;

export class RemMemory {
  private msgs: ChatMsg[];
  private saveTimer: NodeJS.Timeout | null = null;

  // TMS_REM_HISTORY: test runs (scripts/rem-e2e.ts) keep their chat out of Rem's real memory.
  // Every change reaches the disk saveDelayMs later (one write for a whole turn).
  constructor(private file = process.env.TMS_REM_HISTORY || path.join(os.homedir(), '.tms-terminal', 'rem', 'history.json'), private saveDelayMs = 1000, private persona = PERSONA_ID) {
    this.msgs = RemMemory.read(file, persona);
  }

  private static read(file: string, persona: string): ChatMsg[] {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      // Older files are a bare array (no persona) — they belong to an old character.
      if (!data || Array.isArray(data) || data.persona !== persona || !Array.isArray(data.msgs)) {
        logger.info('[rem] memory from another persona — starting fresh');
        return [];
      }
      return data.msgs.filter((m: ChatMsg) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').slice(-KEEP);
    } catch {
      return [];
    }
  }

  /** Drops the last message when it is `role`'s (a sentence that was not meant for her). */
  dropLast(role: 'user' | 'assistant'): void {
    if (this.msgs[this.msgs.length - 1]?.role !== role) return;
    this.msgs.pop();
    this.scheduleSave();
  }

  /** Forget everything (the app's "Leeren" in Rem's history). */
  clear(): void {
    this.msgs = [];
    this.scheduleSave();
  }

  load(): ChatMsg[] { return this.msgs.map((m) => ({ ...m })); }

  add(...m: ChatMsg[]): void {
    for (const x of m) {
      if ((x.role === 'user' || x.role === 'assistant') && !x.tool_calls?.length && x.content.trim()) this.msgs.push({ role: x.role, content: x.content });
    }
    if (this.msgs.length > KEEP) this.msgs = this.msgs.slice(-KEEP);
    this.scheduleSave();
  }

  /** Replaces the last message when it is `role`'s (an interrupted answer keeps only what was said). */
  amendLast(role: 'user' | 'assistant', content: string): void {
    const last = this.msgs[this.msgs.length - 1];
    if (!last || last.role !== role || !content.trim()) return;
    last.content = content;
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (!this.saveTimer) {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = null;
        this.save().catch((e) => logger.warn(`[rem] memory not saved: ${(e as Error).message}`));
      }, this.saveDelayMs);
      this.saveTimer.unref?.();
    }
  }

  async save(): Promise<void> {
    await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify({ persona: this.persona, msgs: this.msgs }, null, 1));
    await fs.promises.rename(tmp, this.file);
  }
}
