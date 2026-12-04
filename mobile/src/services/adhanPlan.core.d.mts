export interface MethodTable { default: string; methods: Record<string, { name: string }>; countries: Record<string, string>; hanafi: string[]; zones: Record<string, string> }
export type PrayerKey = 'Fajr' | 'Sunrise' | 'Dhuhr' | 'Asr' | 'Maghrib' | 'Isha';
export const ALARM_PRAYERS: PrayerKey[];
export function dayTimes(table: MethodTable, lat: number, lon: number, date: Date, zone: string): { method: { id: string; name: string }; country: string | null; times: Record<PrayerKey, Date> };
export function planAhead(table: MethodTable, lat: number, lon: number, now: Date, days: number, zone: string): { name: PrayerKey; at: number }[];
