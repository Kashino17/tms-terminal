/** The phone's own voice (reader mode): Android SpeechModule.kt, iPhone modules/tms-ios. */
import { DeviceEventEmitter, NativeModules } from 'react-native';
import { iosNative, onIosSpeech } from './iosNative';

type AndroidSpeech = { speak?: (parts: string[], german: boolean) => Promise<boolean>; stop?: () => void };
const android = () => NativeModules.TmsSpeech as AndroidSpeech | undefined;

export const phoneSpeech = {
  get available(): boolean { return !!iosNative || !!android()?.speak; },
  speak(parts: string[], german: boolean): Promise<boolean> {
    if (iosNative) return iosNative.speak(parts, german);
    return android()?.speak?.(parts, german) ?? Promise.reject(new Error('unavailable'));
  },
  stop(): void {
    if (iosNative) void iosNative.stopSpeaking().catch(() => {});
    else android()?.stop?.();
  },
  onEvent(fn: (ev: unknown) => void): () => void {
    if (iosNative) return onIosSpeech(fn);
    const sub = DeviceEventEmitter.addListener('TmsSpeech', fn);
    return () => sub.remove();
  },
};
