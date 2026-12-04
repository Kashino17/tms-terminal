import { iosNative } from './iosNative';
import { openNativeCalls } from './nativeQueueTrace';

/** iPhone diagnosis: does expo's shared native queue still answer? */
async function queueNote(): Promise<string> {
  if (!iosNative || typeof iosNative.ping !== 'function') return '';
  const answered = await Promise.race([
    iosNative.ping().then(() => true, () => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), 2000)),
  ]);
  if (answered) return ' · Expo-Warteschlange frei';
  const stuck = openNativeCalls();
  return ' · Expo-Warteschlange blockiert' + (stuck.length ? ` · offen: ${stuck.join(', ')}` : '');
}

/**
 * Runs one named step with a deadline. A step that never settles (a native call
 * that hangs, a response that never arrives) becomes an error that names the
 * step, so the UI stops spinning and the user can tell us where it stuck.
 */
export function step<T>(name: string, work: Promise<T>, ms = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void queueNote().then((note) =>
        reject(new Error(`Hängt bei: ${name} (nach ${Math.round(ms / 1000)} s)${note}`)));
    }, ms);
  });
  return Promise.race([
    work.catch((e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`${name}: ${msg}`);
    }),
    deadline,
  ]).finally(() => clearTimeout(timer));
}
