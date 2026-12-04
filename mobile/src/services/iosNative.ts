/** The iPhone's own native module (modules/tms-ios). null on Android and in older builds. */
import { Platform } from 'react-native';
import { EventEmitter, requireOptionalNativeModule } from 'expo-modules-core';

export type AlarmAuth = 'unsupported' | 'notDetermined' | 'denied' | 'authorized';
export interface AlarmItem { at: number; title: string; sound: string }

interface TMSIos {
  speak(parts: string[], german: boolean): Promise<boolean>;
  stopSpeaking(): Promise<void>;
  alarmStatus(): Promise<AlarmAuth>;
  alarmRequest(): Promise<AlarmAuth>;
  alarmReplaceAll(items: AlarmItem[]): Promise<number>;
  alarmAdd(item: AlarmItem): Promise<boolean>;
  /** OSStatus, 0 = ok. Own queue, independent of expo's shared one. */
  keychainSet(key: string, value: string): Promise<number>;
  keychainGet(key: string): Promise<string | null>;
  keychainDelete(key: string): Promise<number>;
  /** Answers only if expo's shared native queue is free. */
  ping(): Promise<boolean>;
}

export const iosNative = Platform.OS === 'ios' ? requireOptionalNativeModule<TMSIos>('TMSIos') : null;

/** Reader mode: { index } | { done } | { error } — same events as "TmsSpeech" on Android. */
export function onIosSpeech(fn: (ev: unknown) => void): () => void {
  if (!iosNative) return () => {};
  const sub = new EventEmitter(iosNative as never).addListener('speech', fn);
  return () => sub.remove();
}
