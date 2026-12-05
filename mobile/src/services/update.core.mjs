// Reine Regeln für den In-App-Updater (ohne React Native, testbar).

/** Regelmäßig nachsehen, solange die App läuft — kein Neustart nötig. */
export const CHECK_EVERY_MS = 15 * 60_000;
/** Beim Zurückholen der App höchstens so oft (GitHub erlaubt 60 Abfragen/h). */
export const RESUME_GAP_MS = 10 * 60_000;

export function shouldCheck(now, lastCheck, minGapMs) {
  return !lastCheck || now - lastCheck >= minGapMs;
}

/** Fortschritt an die Seite: höchstens ~5×/s, das Ende immer. */
export function shouldReport(now, lastSent, received, total) {
  return (total > 0 && received >= total) || now - lastSent >= 200;
}

export function apkFileName(version) {
  const v = String(version).replace(/^v/, '').replace(/[^0-9A-Za-z.-]/g, '').replace(/\.\.+/g, '.').replace(/^\.+/, '');
  return `TMS-Terminal-${v}.apk`;
}

/**
 * Ausweichweg, wenn die GitHub-API nicht antwortet (60 Abfragen/h je IP — im
 * Mobilfunk teilen sich viele Handys eine IP): github.com/<repo>/releases/latest
 * leitet auf …/releases/tag/<version> weiter; die APK heißt wie im CI-Release.
 */
export function releaseFromPageUrl(url, repo) {
  const m = new RegExp(`^https://github\\.com/${repo.replace(/[.]/g, '\\.')}/releases/tag/(v\\d+\\.\\d+\\.\\d+)$`).exec(String(url));
  if (!m) return null;
  const tag = m[1];
  return {
    version: tag,
    downloadUrl: `https://github.com/${repo}/releases/download/${tag}/TMS-Terminal-${tag}.apk`,
    releaseUrl: `https://github.com/${repo}/releases/tag/${tag}`,
  };
}
