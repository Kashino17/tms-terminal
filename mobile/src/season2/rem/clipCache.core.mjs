/**
 * Rem's reaction clips kept on the phone: which to load and which to free when the Mac
 * sends its list (at room open). Loaded clips stay prepared — playing one costs nothing.
 */

/** @param {string[]} known @param {Array<{ id: string }>} incoming */
export function planClips(known, incoming) {
  const want = [...new Set(incoming.map((c) => c.id))];
  const have = new Set(known);
  return { load: want.filter((id) => !have.has(id)), release: known.filter((id) => !want.includes(id)) };
}

/** @param {string} id */
export function clipFileName(id) {
  return `rem-clip-${id.replace(/[^A-Za-z0-9_-]/g, '_')}.mp3`;
}
