// Prayer times + alarm plan in JS — what PrayerEngine.kt/PrayerScheduler.kt do on
// Android. Same numbers (prayer_methods.json), same calculation (adhan).
import { Coordinates, CalculationParameters, HighLatitudeRule, Madhab, PrayerTimes } from 'adhan';
import { countryForZone, methodFor, paramsFor } from './prayerMethods.core.mjs';

export const ALARM_PRAYERS = ['Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'];

/** The times of one calendar day as Date objects, plus the method used. */
export function dayTimes(table, lat, lon, date, zone) {
  const country = countryForZone(table.zones, zone);
  const p = paramsFor(table, country);
  const cp = new CalculationParameters('Other', p.fajr, p.isha, p.ishaInterval);
  cp.madhab = p.hanafi ? Madhab.Hanafi : Madhab.Shafi;
  cp.highLatitudeRule = HighLatitudeRule.TwilightAngle;
  cp.methodAdjustments = p.adjust;
  const pt = new PrayerTimes(new Coordinates(lat, lon), new Date(date.getFullYear(), date.getMonth(), date.getDate()), cp);
  return {
    method: methodFor(table, country), country,
    times: { Fajr: pt.fajr, Sunrise: pt.sunrise, Dhuhr: pt.dhuhr, Asr: pt.asr, Maghrib: pt.maghrib, Isha: pt.isha },
  };
}

/**
 * Every prayer from now on, for `days` days. iOS lets no app wake up to plan the
 * next one, so the alarms of several days are set ahead each time the app runs.
 */
export function planAhead(table, lat, lon, now, days, zone) {
  const out = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const { times } = dayTimes(table, lat, lon, day, zone);
    for (const name of ALARM_PRAYERS) {
      const at = times[name]?.getTime();
      if (Number.isFinite(at) && at > now.getTime() + 1000) out.push({ name, at });
    }
  }
  return out;
}
