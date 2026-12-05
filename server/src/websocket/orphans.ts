/**
 * Terminals that run on the Mac but sit on no app's screen. They come from a lost tab
 * (an app that thought its terminal had died and started a new one): the shell — often
 * with Claude inside — kept running unseen, and only Rem still listed it (field 05.12.).
 * A connected app is told about them like about a terminal started on the watch, so they
 * show up as cards again and can be used or closed.
 */
export function orphanSessions(all: string[], owners: Iterable<ReadonlySet<string>>): string[] {
  const owned = new Set<string>();
  for (const set of owners) for (const id of set) owned.add(id);
  return all.filter((id) => !owned.has(id));
}

/** How long after connecting an app has to reattach its own tabs before the rest counts as lost. */
export const ORPHAN_CHECK_MS = 6000;
