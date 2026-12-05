/**
 * Rem remembers the conversation across closing the room: the last 40 plain
 * messages (what was said, not the tool traffic in between).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ChatMsg } from './llm';

const KEEP = 40;

export class RemMemory {
  private msgs: ChatMsg[];

  // TMS_REM_HISTORY: test runs (scripts/rem-e2e.ts) keep their chat out of Rem's real memory.
  constructor(private file = process.env.TMS_REM_HISTORY || path.join(os.homedir(), '.tms-terminal', 'rem', 'history.json')) {
    this.msgs = RemMemory.read(file);
  }

  private static read(file: string): ChatMsg[] {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(data) ? data.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').slice(-KEEP) : [];
    } catch {
      return [];
    }
  }

  load(): ChatMsg[] { return this.msgs.map((m) => ({ ...m })); }

  add(...m: ChatMsg[]): void {
    for (const x of m) {
      if ((x.role === 'user' || x.role === 'assistant') && !x.tool_calls?.length && x.content.trim()) this.msgs.push({ role: x.role, content: x.content });
    }
    if (this.msgs.length > KEEP) this.msgs = this.msgs.slice(-KEEP);
  }

  async save(): Promise<void> {
    await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(this.msgs, null, 1));
    await fs.promises.rename(tmp, this.file);
  }
}
