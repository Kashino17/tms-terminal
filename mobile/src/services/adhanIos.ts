/**
 * The prayer call on the iPhone. Times are calculated on the phone (no network);
 * ringing is a real alarm where iOS offers it (iOS 26 AlarmKit: rings in silent
 * mode, shows over the lock screen) and a notification with sound otherwise.
 *
 * iOS does not let the app wake up to set the next alarm, so several days are set
 * ahead on every start: the near ones as alarms, the later ones as notifications
 * (iOS keeps at most 64 of those per app).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import * as ExpoLocation from 'expo-location';
import { Linking } from 'react-native';
import { iosNative, type AlarmItem } from './iosNative';
import { dayTimes, planAhead, type MethodTable } from './adhanPlan.core.mjs';
import type { AdhanConfig, AdhanStatus, DayTimes } from './adhanNative';

/**
 * AlarmKit calls get a deadline: on the iPhone 12 mini the authorization query
 * never answered. A missing answer counts as "no alarms" — the prayer call then
 * falls back to notifications instead of the whole app waiting.
 */
function withDeadline<T>(p: Promise<T> | undefined, fallback: T, ms = 4000): Promise<T> {
  if (!p) return Promise.resolve(fallback);
  return Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}


const table = require('../../android/app/src/main/assets/prayer_methods.json') as MethodTable;
const STORE = 'tms-adhan-ios';
const ALARM_DAYS = 3;
const TOTAL_DAYS = 12;
const ARABIC: Record<string, string> = { Fajr: 'الفجر', Dhuhr: 'الظهر', Asr: 'العصر', Maghrib: 'المغرب', Isha: 'العشاء' };

interface Saved { enabled: boolean; wecker: boolean; reciter: string; lat: number | null; lon: number | null; label: string; locationAt: number; nextName: string; nextAt: number; nextExact: boolean }
const EMPTY: Saved = { enabled: true, wecker: false, reciter: 'mishary', lat: null, lon: null, label: '', locationAt: 0, nextName: '', nextAt: 0, nextExact: false };

async function load(): Promise<Saved> {
  try { return { ...EMPTY, ...JSON.parse((await AsyncStorage.getItem(STORE)) ?? '{}') }; } catch { return { ...EMPTY }; }
}
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Bundled sounds (modules/tms-ios/sounds), cut to the 30 s iOS allows. */
const soundFile = (reciter: string) => `adhan_${reciter}.caf`;
const title = (name: string) => `Gebetszeit: ${name} · ${ARABIC[name] ?? ''}`;

async function notify(name: string, at: number, sound: string): Promise<void> {
  await Notifications.scheduleNotificationAsync({
    content: { title: `🕌 Gebetszeit: ${name}`, body: ARABIC[name] ?? '', sound, data: { type: 'adhan', prayerName: name } },
    trigger: { date: new Date(at) },
  });
}

export async function iosConfigure(cfg: AdhanConfig): Promise<AdhanStatus> {
  const s = await load();
  if (cfg.enabled !== undefined) s.enabled = cfg.enabled;
  if (cfg.wecker !== undefined) s.wecker = cfg.wecker;
  if (cfg.reciter) s.reciter = cfg.reciter;
  if (cfg.lat !== undefined && cfg.lon !== undefined) {
    s.lat = cfg.lat; s.lon = cfg.lon; s.label = cfg.label ?? s.label; s.locationAt = Date.now();
  }
  await replan(s);
  await AsyncStorage.setItem(STORE, JSON.stringify(s));
  return statusOf(s);
}

async function replan(s: Saved): Promise<void> {
  for (const n of await Notifications.getAllScheduledNotificationsAsync()) {
    if ((n.content.data as { type?: string } | null)?.type === 'adhan') await Notifications.cancelScheduledNotificationAsync(n.identifier);
  }
  s.nextName = ''; s.nextAt = 0; s.nextExact = false;
  if (!s.enabled || s.lat === null || s.lon === null) { await withDeadline(iosNative?.alarmReplaceAll([]), 0); return; }

  const now = new Date();
  const plan = planAhead(table, s.lat, s.lon, now, TOTAL_DAYS, zone());
  const sound = soundFile(s.reciter);
  const horizon = now.getTime() + ALARM_DAYS * 86_400_000;
  const near = plan.filter((p) => p.at <= horizon);
  let alarms = 0;
  if (iosNative && (await withDeadline(iosNative.alarmStatus(), 'unsupported' as const)) === 'authorized') {
    const items: AlarmItem[] = near.map((p) => ({ at: p.at, title: title(p.name), sound }));
    alarms = await withDeadline(iosNative.alarmReplaceAll(items), 0, 15000);
  }
  // Every alarm that could not be set still comes as a notification.
  const perm = await Notifications.getPermissionsAsync();
  if (perm.granted) for (const p of plan.slice(alarms)) await notify(p.name, p.at, sound);
  const next = plan[0];
  if (next && (alarms > 0 || perm.granted)) { s.nextName = next.name; s.nextAt = next.at; s.nextExact = true; }
}

async function statusOf(s: Saved): Promise<AdhanStatus> {
  const [perm, fg, alarm] = await Promise.all([
    Notifications.getPermissionsAsync(), ExpoLocation.getForegroundPermissionsAsync().catch(() => null), withDeadline(iosNative?.alarmStatus(), 'unsupported' as const),
  ]);
  const day = s.lat !== null && s.lon !== null ? dayTimes(table, s.lat, s.lon, new Date(), zone()) : null;
  return {
    enabled: s.enabled, nextName: s.nextName, nextAt: s.nextAt, nextExact: s.nextExact,
    location: s.label, locationAt: s.locationAt, hasLocation: s.lat !== null,
    country: day?.country ?? null, method: day?.method.name ?? '',
    perms: {
      // Only what exists on iOS: the settings page shows a row per permission it gets.
      ...(alarm === 'unsupported' ? {} : { fullscreen: alarm === 'authorized' }),
      notifications: perm.granted, location: !!fg?.granted,
    },
  };
}

export async function iosStatus(): Promise<AdhanStatus> {
  const s = await load();
  return statusOf(s);
}

export async function iosTimesFor(lat: number, lon: number): Promise<DayTimes> {
  const d = dayTimes(table, lat, lon, new Date(), zone());
  const f = (x: Date) => `${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`;
  return {
    timings: { Fajr: f(d.times.Fajr), Sunrise: f(d.times.Sunrise), Dhuhr: f(d.times.Dhuhr), Asr: f(d.times.Asr), Maghrib: f(d.times.Maghrib), Isha: f(d.times.Isha) },
    method: d.method.name, methodId: d.method.id, country: d.country,
  };
}

/** "fullscreen" = iOS alarm permission; anything iOS no longer asks for opens the settings. */
export async function iosOpenPermission(which: string): Promise<void> {
  if (which === 'fullscreen' && iosNative && (await withDeadline(iosNative.alarmStatus(), 'unsupported' as const)) === 'notDetermined') {
    await withDeadline(iosNative.alarmRequest(), 'unsupported' as const, 60000);
  } else await Linking.openSettings();
  await replanNow();
}

async function replanNow(): Promise<void> {
  const s = await load();
  await replan(s);
  await AsyncStorage.setItem(STORE, JSON.stringify(s));
}

/** "Testen": the same way as a real one, in `delaySec` seconds. */
export async function iosTest(name: string, delaySec: number): Promise<string> {
  const s = await load();
  const at = Date.now() + delaySec * 1000;
  const sound = soundFile(s.reciter);
  if (iosNative) {
    let st = await withDeadline(iosNative.alarmStatus(), 'unsupported' as const);
    if (st === 'notDetermined') st = await withDeadline(iosNative.alarmRequest(), 'unsupported' as const, 60000);
    if (st === 'authorized' && (await withDeadline(iosNative.alarmAdd({ at, title: title(name), sound }), false))) return 'alarm';
  }
  const { granted } = await Notifications.requestPermissionsAsync();
  if (!granted) return '';
  await notify(name, at, sound);
  return 'notification';
}
