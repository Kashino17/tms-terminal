/**
 * iPhone diagnosis: on Expo 50 all modules share ONE serial native queue for
 * their async functions. When one call never returns, every later call waits
 * forever. This wraps the async functions of the modules on that queue and
 * remembers which calls are still open, so a timeout can name the culprit.
 */
import { Platform } from 'react-native';

type Open = { name: string; at: number };
const open = new Map<number, Open>();
let seq = 0;

const MODULES = [
  'ExpoFileSystem', 'ExponentFileSystem', 'ExpoSecureStore', 'ExpoClipboard', 'ExpoKeepAwake',
  'ExpoLocalAuthentication', 'ExpoApplication', 'ExpoCrypto', 'ExpoHaptics', 'ExpoImagePicker',
  'ExpoSharing', 'ExpoWebBrowser', 'ExpoBackgroundFetch', 'ExponentAV', 'ExpoVideo',
  'ExponentConstants', 'TMSIos', 'TMSUsbRelay',
];

function wrap(modName: string, mod: Record<string, unknown>) {
  for (const key of Object.keys(mod)) {
    const fn = mod[key];
    if (typeof fn !== 'function' || key === 'addListener' || key === 'removeListeners') continue;
    try {
      mod[key] = function (this: unknown, ...args: unknown[]) {
        const out = (fn as (...a: unknown[]) => unknown).apply(this, args);
        if (out && typeof (out as Promise<unknown>).then === 'function') {
          const id = ++seq;
          open.set(id, { name: `${modName}.${key}`, at: Date.now() });
          (out as Promise<unknown>).then(() => open.delete(id), () => open.delete(id));
        }
        return out;
      };
    } catch {
      // read-only property: leave it
    }
  }
}

if (Platform.OS === 'ios') {
  const mods = (globalThis as { expo?: { modules?: Record<string, Record<string, unknown>> } }).expo?.modules;
  for (const name of MODULES) {
    try {
      const m = mods?.[name];
      if (m) wrap(name, m);
    } catch {
      // module missing in this build
    }
  }
}

/** Calls still waiting for the native side, oldest first, e.g. "ExpoClipboard.getStringAsync 42s". */
export function openNativeCalls(limit = 3): string[] {
  const now = Date.now();
  return [...open.values()]
    .sort((a, b) => a.at - b.at)
    .slice(0, limit)
    .map((c) => `${c.name} ${Math.round((now - c.at) / 1000)}s`);
}
