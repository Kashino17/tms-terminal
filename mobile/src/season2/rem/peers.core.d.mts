export interface RemPeerTerminal {
  id: string; name: string; device: string; cli: string | null;
  state: 'working' | 'done' | 'waiting' | 'asking' | 'idle'; line: string;
  prompt?: { kind: string; question: string; options: string[] };
}
export interface PeerBook {
  note(srvId: string, m: unknown): void;
  hasPrompt(sessionId: string): boolean;
  forget(sessionId: string): void;
  list(srvId: string, device: string, sessionIds: string[]): RemPeerTerminal[];
}
export function readPrompt(snippet: string): { question: string; options: string[] };
export function createPeerBook(): PeerBook;
