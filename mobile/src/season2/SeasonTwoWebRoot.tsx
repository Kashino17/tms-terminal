/**
 * Season 2 — the mockup IS the app.
 *
 * The Liquid-Deck design runs as-is inside a WebView (see
 * scripts/build-season2-html.js); this component is the other half of the
 * bridge: it owns the WebSocket, the PTY sessions, the microphone and the
 * clipboard, and speaks to the page through window.TMSBridge.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, BackHandler, Linking, View, Text, Pressable, StyleSheet, Alert, Modal, TextInput, NativeModules, Platform, StatusBar, Keyboard, Dimensions } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system';
import * as WebBrowser from 'expo-web-browser';
import * as LocalAuthentication from 'expo-local-authentication';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * iPhone-only page fixes (WKWebView behaves unlike Android's WebView):
 *  - no zoom: iOS zooms into inputs with text under 16px and on double-tap, and the
 *    page stayed zoomed — input row and ⋮ menus were cut off.
 *  - taps stay taps: rapid taps became iOS double-tap-zoom / text selection, so the
 *    triple-tap rename on the read-only name fields never arrived.
 *  - buttons work while typing: the page cancels pointerdown on buttons so the
 *    input keeps focus (keyboard stays up). Android still sends the click, iOS
 *    WebKit drops it — keys bar, arrows, Esc, Send did nothing with the keyboard
 *    open. Here the click is delivered on pointerup instead, and a native click
 *    that does follow is swallowed, so it never fires twice.
 */
const IOS_PAGE_FIXES = `(function(){function f(){var m=document.querySelector('meta[name=viewport]');if(m)m.content='width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';var s=document.createElement('style');s.textContent='html,body{touch-action:manipulation;-webkit-text-size-adjust:100%}input[readonly],textarea[readonly]{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}';document.head.appendChild(s);}var held=null,sent=null,at=0;window.addEventListener('pointerdown',function(e){var b=e.target.closest&&e.target.closest('button');held=e.defaultPrevented&&b?b:null;});window.addEventListener('pointerup',function(e){var b=e.target.closest&&e.target.closest('button');if(held&&b===held){sent=b;at=Date.now();b.click();}held=null;},true);document.addEventListener('click',function(e){if(e.isTrusted&&sent&&Date.now()-at<700&&e.target.closest&&e.target.closest('button')===sent){e.stopImmediatePropagation();e.preventDefault();sent=null;}},true);if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',f);else f();})();`;
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../types/navigation.types';
import { useSettingsStore } from '../store/settingsStore';
import { useTerminalStore, terminalHydration } from '../store/terminalStore';
import { isUserTitle } from '../store/tabIdentity';
import { useAutoApproveStore } from '../store/autoApproveStore';
import { storageService, getToken } from '../services/storage.service';
import { consumePendingBrowserBridgeUrl, consumePendingPromptSessionId } from '../services/notifications.service';
import { checkForUpdate, getCurrentVersion, downloadApk, installApk, canInstallApk, cleanupApks, checkForPreviousVersion, downloadAndInstall, formatSize } from '../services/updater.service';
import { useLockStore } from '../store/lockStore';
import { phoneSpeech } from '../services/phoneSpeech';
import { adhanNativeAvailable, adhanStatus, adhanPermsForPage, openAdhanPermission } from '../services/adhanNative';
import { clearDurableStorage } from '../services/durableStorage';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CHECK_EVERY_MS, RESUME_GAP_MS, shouldCheck } from '../services/update.core.mjs';
import { getConnection, setConnectionsPingMode, type WebSocketService } from '../services/websocket.service';
import { createDictRelay } from './dictRelay.core.mjs';
import { planAttention, pingMode } from './attention.core.mjs';
import { useS2ConnStore, useS2Connection, type S2Server } from './s2conn/connection';
import {
  setAdhanEnabled, setFajrWecker, setSelectedAdhan, readAdhanSettings,
  previewAdhan, stopAdhan, scheduleTestAdhan, canScheduleExactAdhan,
  requestExactAlarmPermission,
} from '../services/adhan.service';
import { refreshAdhanSchedule } from '../services/adhanScheduler';
import { usePrayerStore, prayerMethodName } from '../store/prayerStore';
import { PRAYER_NAMES, getNextPrayer, type PrayerTimes } from '../services/prayer.service';
import * as Notifications from 'expo-notifications';
import * as ExpoLocation from 'expo-location';
import { useDictation } from './hooks/useDictation';
import { useDeXUsbMonitor } from './hooks/useDeXUsbMonitor';
import { dictationBubble } from '../services/dictationBubble.service';
import { useCloudBridge } from './web/useSeasonTwoBackends';
import { useCloudAuthStore, type CloudPlatform } from '../store/cloudAuthStore';
import { useCloudOrgStore } from '../store/cloudOrgStore';
import { useSheetBridges } from './web/useSheetBridges';
import { useFileExplorer } from './web/useFileExplorer';
import { NativeBrowserLayer, type BrowserRect, type BrowserHandle } from './web/NativeBrowserLayer';
import { ActionSheet, ActionSheetOption } from '../components/ActionSheet';
import { useServerStore } from '../store/serverStore';
import { hydrateScrollback, getScrollback, appendScrollback, dropScrollback, flushScrollback } from './web/scrollbackStore';
import { LIQUID_DECK_HTML } from './web/liquidDeckHtml';
import { deviceAfterCheck, activeDeviceId, dictationDeviceId, speechDeviceId } from './bund/devices.core.mjs';
import { startRemVoice, type RemVoiceRun } from './speech/remVoice';
import { useRemLive } from './rem/useRemLive';
import type { BundDevice } from './bund/devices.core.mjs';
import { clipStore } from './bund/clipboardStore';

// Direktlinks zu den API-Key-/Token-Seiten der Cloud-Anbieter. Getippt in der
// Verbinden-Karte (nur solange nicht verbunden) und geöffnet im geteilten
// System-Browser-Tab (WebBrowser) — dort greift der bestehende Login, und
// Render/Vercel-OAuth (Google/GitHub) läuft nicht im eingebetteten WebView.
const CLOUD_TOKEN_URL: Record<string, string> = {
  render: 'https://dashboard.render.com/settings#api-keys',
  vercel: 'https://vercel.com/account/tokens',
};

// Die Liquid-Serverseite (im Mockup gerendert von renderServers()) hatte weder
// einen "+"-Knopf zum Anlegen noch einen Weg, einen Server zu bearbeiten. Statt
// das grosse Mockup umzubauen (der Build liest es cross-worktree, mit fremden
// uncommitteten Aenderungen — riskant), reichern wir die Seite zur Laufzeit an:
//  • ein "+" in der Titelzeile  → postet server:add
//  • Long-Press / contextmenu auf eine Server-Karte → postet server:menu{id}
//    (natives Aktions-Sheet: Bearbeiten + Löschen)
// Die Karten tragen ihre id im Latenz-Chip ([data-latency-chip]); renderServers
// ist global, also umhuellen wir es, damit das "+" jedes Neurendern ueberlebt.
// Alles ist idempotent und degradiert lautlos, falls das Mockup-DOM sich aendert.
const SERVER_PAGE_MGMT_JS = `(function(){
  if (window.__tmsServerMgmt) return true;
  window.__tmsServerMgmt = true;
  var RN = window.ReactNativeWebView;
  function post(type, payload){ try { RN.postMessage(JSON.stringify({ type: type, payload: payload || {} })); } catch (e) {} }
  function idOf(card){ if (card.dataset && card.dataset.dev) return card.dataset.dev; var el = card.querySelector('[data-latency-chip]'); return el ? el.getAttribute('data-latency-chip') : null; }
  var lpTimer = null, lpId = null, lpMoved = false;
  function cancelLp(){ if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } }
  document.addEventListener('touchstart', function(e){
    var card = e.target && e.target.closest ? e.target.closest('.server-card, .bund-dev') : null;
    if (!card) return;
    lpMoved = false; lpId = idOf(card); cancelLp();
    lpTimer = setTimeout(function(){ lpTimer = null; if (lpId && !lpMoved) post('server:menu', { id: lpId }); }, 500);
  }, { passive: true });
  document.addEventListener('touchmove', function(){ lpMoved = true; cancelLp(); }, { passive: true });
  document.addEventListener('touchend', cancelLp, { passive: true });
  document.addEventListener('touchcancel', cancelLp, { passive: true });
  document.addEventListener('contextmenu', function(e){
    var card = e.target && e.target.closest ? e.target.closest('.server-card, .bund-dev') : null;
    if (!card) return; e.preventDefault(); var id = idOf(card); if (id) post('server:menu', { id: id });
  });
  function addPlus(){
    var host = document.querySelector('[data-screen="servers"]'); if (!host) return;
    if (host.querySelector('.bund-add')) return; // Bund-Karte hat ihren eigenen Hinzufügen-Knopf
    var row = host.querySelector('.screen-title-row'); if (!row || row.querySelector('#tmsAddServerBtn')) return;
    var b = document.createElement('button');
    b.id = 'tmsAddServerBtn'; b.className = 'icon-btn glass'; b.type = 'button';
    b.setAttribute('aria-label', 'Server hinzuf\\u00fcgen'); b.style.marginLeft = 'auto';
    b.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>';
    b.addEventListener('click', function(){ post('server:add', {}); });
    var gear = row.querySelector('#settingsBtn');
    if (gear) row.insertBefore(b, gear); else row.appendChild(b);
  }
  var orig = window.renderServers;
  window.renderServers = function(){ var r; if (typeof orig === 'function') r = orig.apply(this, arguments); addPlus(); return r; };
  addPlus();
  return true;
})();`;

interface BrowserOverlay {
  /** Wird die Seite gezeichnet? (Ein offenes Sheet blendet sie aus, ohne sie abzubauen.) */
  visible: boolean;
  /** Steht der Browser-Bildschirm vorn? Nein = WebView abbauen, sonst läuft seine Seite weiter. */
  onScreen: boolean;
  tabId: string | null;
  url: string;
  rect: BrowserRect | null;
}

interface Props {
  navigation: NativeStackNavigationProp<RootStackParamList, 'SeasonTwo'>;
}

/** Only "not found" means the terminal is gone on the Mac; anything else is passing. */
export function sessionGone(message: unknown): boolean {
  return typeof message !== 'string' || /not found|nicht gefunden/i.test(message);
}

export function SeasonTwoWebRoot({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  // iOS lays the keyboard OVER the WebView (Android resizes the window). Shrink the
  // WebView by the keyboard height instead, so the page sees the same resize as on
  // Android and the input row stays above the keyboard.
  const [iosKeyboard, setIosKeyboard] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const show = Keyboard.addListener('keyboardWillChangeFrame', (e) => {
      // Visible keyboard = screen height minus the keyboard's top edge (0 when it slides away).
      setIosKeyboard(Math.max(0, Dimensions.get('screen').height - e.endCoordinates.screenY));
    });
    const hide = Keyboard.addListener('keyboardWillHide', () => setIosKeyboard(0));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const webRef = useRef<WebView>(null);
  const [ready, setReady] = useState(false);
  /** Incremented for every fresh page: a reloaded bridge starts without cards. */
  const [pageEpoch, setPageEpoch] = useState(0);
  // Restore only after the persisted tabs are in memory; otherwise an empty
  // store is mistaken for "this server has no terminals" and never retried.
  const [tabsHydrated, setTabsHydrated] = useState(terminalHydration.isDone);
  useEffect(() => terminalHydration.subscribe(() => setTabsHydrated(true)), []);
  /** Letzte Gebetszeiten — der Testknopf braucht sie, um einen Alarm zu stellen. */
  const prayerTimesRef = useRef<PrayerTimes | null>(null);
  const { server, token, wsService, state, rtt } = useS2Connection();
  const setServer = useS2ConnStore((s) => s.setServer);

  /** FIFO der terminal:create-Anfragen — der Server antwortet in Reihenfolge.
   *  Ein Einzelwert ordnete bei mehreren gleichzeitigen Creates falsch zu. */
  const pendingCards = useRef<Record<string, Array<{ cardId: string; name?: string; custom?: boolean }>>>({});
  /** Jeder Server antwortet nur auf SEINE terminal:create-Anfragen — eine FIFO pro Server. */
  const pendingFor = (srvId: string) => {
    if (!pendingCards.current[srvId]) pendingCards.current[srvId] = [];
    return pendingCards.current[srvId];
  };
  /** Mehrere Geräte gleichzeitig: zu welchem Server gehört welche Sitzung. Eingaben,
   *  Größen, Schließen usw. gehen über die Verbindung GENAU dieses Servers. */
  const sessionServer = useRef<Record<string, string>>({});
  /** Rem Live (rem/useRemLive.ts): sees every device's messages and the room's page messages first. */
  const remLiveRef = useRef<ReturnType<typeof useRemLive> | null>(null);
  /** Weitere erreichbare Geräte neben dem Hauptserver — ihre Terminals stehen mit in der Leiste. */
  const [peers, setPeers] = useState<S2Server[]>([]);
  const peersRef = useRef<S2Server[]>([]);
  /** The last attach per terminal: a transient error (busy server) retries it, never drops the card. */
  const lastAttach = useRef<Record<string, { payload: { cols: number; rows: number; fresh: boolean }; tries: number }>>({});
  const restoredPeers = useRef<Set<string>>(new Set());
  /** Sitzung des Terminals, das in der Seite gerade vorne ist (term:active). */
  const activeSidRef = useRef<string | null>(null);
  /** Gerät dieses Terminals — Dateien-Leiste und -Explorer folgen ihm. */
  const [filesSrvId, setFilesSrvId] = useState<string | null>(null);
  const peerPrevState = useRef<Record<string, string>>({});
  // ── Bund: alle Geräte gleichberechtigt. Gerätebezogenes (Dateien, Upload,
  // Ports, Prozesse) folgt dem Gerät des Terminals vorne — es gibt keinen
  // Hauptserver. `server` aus dem Store ist nur noch der technische Anker für
  // den Verbindungsaufbau (erstes gespeichertes Gerät).
  const [devices, setDevices] = useState<BundDevice[]>([]);
  const devicesRef = useRef<BundDevice[]>([]);
  const [activeDev, setActiveDev] = useState<string | null>(null);
  const activeDevRef = useRef<string | null>(null);
  const [activeSid, setActiveSid] = useState<string | null>(null);
  const recomputeActive = useCallback(() => {
    const id = activeDeviceId(activeSidRef.current, sessionServer.current, devicesRef.current)
      ?? useS2ConnStore.getState().server?.id ?? null;
    if (id !== activeDevRef.current) { activeDevRef.current = id; setActiveDev(id); }
  }, []);
  // ── Aufmerksamkeit → Server (Sparmodus). Jedes Gerät erfährt, ob die App zu
  // sehen ist und welches Terminal vorne liegt; es bündelt danach die Ausgabe
  // verdeckter Terminals und hält sie ganz zurück, solange niemand hinsieht.
  // Am Fold gemessen liefen sonst ~13 Nachrichten/s durch — auch im Hintergrund.
  const focusRef = useRef<string | null>(null);
  /** Ist irgendwo ein Ping-Wert zu sehen? Sonst genügt ein seltener Ping. */
  const latencyVisibleRef = useRef(false);
  const attentionSent = useRef<Record<string, string>>({});
  const syncAttention = useCallback(() => {
    const anchor = useS2ConnStore.getState().server?.id;
    const ids = new Set<string>(peersRef.current.map((p) => p.id));
    if (anchor) ids.add(anchor);
    const foreground = AppState.currentState === 'active';
    setConnectionsPingMode(pingMode(foreground, latencyVisibleRef.current));
    const plan = planAttention(
      [...ids].map((id) => ({ id, connected: getConnection(id).state === 'connected' })),
      attentionSent.current, foreground, focusRef.current,
    );
    attentionSent.current = plan.sent;
    for (const id of plan.send) {
      getConnection(id).send({ type: 'client:attention', payload: { foreground, focus: focusRef.current } } as never);
    }
  }, []);
  /** Browser-Bridge: Gerät, dessen Terminal den Login geöffnet hat. */
  const pendingLoginSrv = useRef<string | null>(null);
  /** cardId whose mic is currently recording. */
  const micCard = useRef<string | null>(null);
  /** Set when the user cancels: the recording still stops, its text is dropped. */
  const micDiscard = useRef(false);
  // Gemeinsame Zwischenablage: der zuletzt abgeglichene Text. Was die App selbst
  // aufs Handy gelegt hat (vom Mac kommend), darf beim nächsten Lesen nicht als
  // „am Handy kopiert“ zurück in den Verlauf.
  const clipSynced = useRef('');
  const restored = useRef(false);
  /** Per-session "is it still producing output" timers — the server has no
   *  status event, so the state has to be derived from the stream itself. */
  const idleTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  /** Zeitpunkt des letzten Zurück auf dem Startbildschirm — für „nochmal zum Beenden". */
  const lastBackAt = useRef(0);
  const [browser, setBrowser] = useState<BrowserOverlay>({ visible: false, onScreen: false, tabId: null, url: '', rect: null });
  // Long-Press auf eine Server-Karte öffnet dieses native Aktions-Sheet
  // (Bearbeiten + Löschen).
  const [serverSheet, setServerSheet] = useState<{ title: string; subtitle: string; options: ActionSheetOption[] } | null>(null);
  /** Fingerabdruck-Relay pro Gerät: eingerichtet? und kann der Server das überhaupt (nur macOS)? */
  const macUnlock = useRef<Record<string, { configured: boolean; supported: boolean }>>({});
  const [macPasswordModal, setMacPasswordModal] = useState<{ visible: boolean; mode: 'remote' | 'sudo'; sessionId?: string; serverId?: string } | null>(null);
  const [macPasswordInput, setMacPasswordInput] = useState('');
  /** Griff auf den nativen Browser — Neuladen und Cache-Leeren gehen nur über ihn. */
  const browserRef = useRef<BrowserHandle>(null);
  // Browser-Bridge: session that triggered the current login-open, so its
  // localhost callback can be tagged when relayed back to the server.
  const pendingLoginSessionId = useRef<string | null>(null);

  // Die gesicherte Historie muss da sein, BEVOR das erste Terminal anhängt.
  const scrollbackReady = useRef(false);
  const [scrollbackTick, setScrollbackTick] = useState(0);
  useEffect(() => {
    hydrateScrollback().then(() => {
      scrollbackReady.current = true;
      setScrollbackTick((n) => n + 1); // stößt das Wiederherstellen an
    });
  }, []);

  const call = useCallback((fn: string, ...args: unknown[]) => {
    const js = `window.TMSBridge && window.TMSBridge.${fn}(${args.map((a) => JSON.stringify(a)).join(',')});true;`;
    webRef.current?.injectJavaScript(js);
  }, []);

  // Lesemodus „Vorlesen": die Sprachausgabe meldet, welches Stück sie gerade
  // spricht und wann sie fertig ist (android: SpeechModule.kt).
  useEffect(() => {
    const off = phoneSpeech.onEvent((ev) => call('readerSpeech', ev));
    return () => {
      off();
      phoneSpeech.stop();
    };
  }, [call]);

  // Vorlesen in der geklonten Stimme: der Mac erzeugt Satz für Satz und schickt
  // jedes Stück sofort (speech:audio) — hier wird es der Reihe nach gespielt.
  // Kann es kein Gerät (oder antwortet es nicht), spricht das Handy selbst.
  const speechDevRef = useRef<string | null>(null);
  // Wörterbuch + Tempo liegen auf dem Rechner, der diktiert (server/src/audio/dictionary.ts).
  const dictDevRef = useRef<string | null>(null);
  const dictRelayRef = useRef<ReturnType<typeof createDictRelay> | null>(null);
  const rem = useRef<{ run: RemVoiceRun; dev: string; parts: string[]; german: boolean; heard: boolean; watchdog: ReturnType<typeof setTimeout> | null } | null>(null);
  const speakOnPhone = useCallback((parts: string[], german: boolean) => {
    if (!phoneSpeech.available) { call('readerSpeech', { error: 'Vorlesen ist auf diesem Gerät nicht verfügbar' }); return; }
    phoneSpeech.speak(parts, german).catch((e: { code?: string }) => {
      call('readerSpeech', { error: e?.code === 'no_voice'
        ? 'Dem Handy fehlt die Stimme für diese Sprache (Einstellungen › Sprachausgabe)'
        : 'Die Sprachausgabe des Handys ließ sich nicht starten' });
    });
  }, [call]);
  const stopRem = useCallback((tellServer: boolean) => {
    const r = rem.current;
    if (!r) return;
    rem.current = null;
    if (r.watchdog) clearTimeout(r.watchdog);
    r.run.stop();
    if (tellServer) getConnection(r.dev)?.send({ type: 'speech:stop', payload: { reqId: r.run.reqId } } as never);
  }, []);
  /** Die Stimme vom Mac kommt nicht (mehr): war noch nichts zu hören, übernimmt das Handy. */
  const remFailed = useCallback((reqId: string) => {
    const r = rem.current;
    if (!r || r.run.reqId !== reqId) return;
    const { parts, german, heard } = r;
    stopRem(true);
    if (heard) call('readerSpeech', { error: 'Die Stimme vom Mac ist abgebrochen' });
    else speakOnPhone(parts, german);
  }, [call, stopRem, speakOnPhone]);
  useEffect(() => () => stopRem(true), [stopRem]);

  // Browser-Bridge: tell the server whether terminal browser-opens should be
  // routed here. Fires on connect and whenever the toggle changes (incl. after
  // a server switch, which re-connects). See docs/superpowers/specs/2026-07-17-terminal-browser-sync-design.md
  const browserBridgeEnabled = useSettingsStore((s) => s.browserBridgeEnabled);
  useEffect(() => {
    // Jedes Gerät im Bund: der Login kann aus jedem Terminal kommen.
    for (const d of devices) {
      if (!d.online) continue;
      const c = getConnection(d.id);
      if (c.state === 'connected') c.send({ type: 'browserbridge:toggle', payload: { enabled: browserBridgeEnabled } } as never);
    }
  }, [devices, state, browserBridgeEnabled]);
  // Die Seite kennt das Gerät vorne nur über das Terminal vorne — ohne eins
  // (oder ohne Zuordnung) gilt, was wir hier entscheiden.
  useEffect(() => { if (ready) call('setActiveDevice', activeDev); }, [ready, pageEpoch, activeDev, call]);
  const {
    loadProjects: loadCloud, loadDetail: loadCloudDetail,
    connect: cloudConnect, disconnect: cloudDisconnect, reveal: cloudReveal, pushAccounts: pushCloudAccounts, pushOrg: pushCloudOrg,
  } = useCloudBridge(ready, call);
  const storeSessionId = useTerminalStore((s) =>
    server ? (s.tabs[server.id] ?? []).find((t) => t.active)?.sessionId ?? (s.tabs[server.id] ?? [])[0]?.sessionId : undefined,
  );
  const activeSessionId = activeSid ?? storeSessionId;
  /** Server + Token eines Geräts im Bund (Anker oder mitverbundenes Gerät). */
  const devInfo = (id: string | null | undefined): { server: S2Server; token: string | null } | null => {
    if (!id) return null;
    if (server && id === server.id) return { server, token };
    const p = peers.find((x) => x.id === id);
    return p ? { server: p, token: p.token ?? null } : null;
  };
  const activeInfo = devInfo(activeDev) ?? (server ? { server, token } : null);
  const activeWs = useMemo(() => (activeDev ? getConnection(activeDev) : wsService), [activeDev, wsService]);
  const sheets = useSheetBridges({
    ready, call, wsService: activeWs ?? null, server: activeInfo?.server ?? null, token: activeInfo?.token ?? null, activeSessionId, prayerTimesRef,
  });
  // Die Empfänger der Server-Nachrichten leben länger als ein Render — über eine
  // Ref sehen sie trotzdem immer die aktuellen Sheet-Funktionen.
  const sheetsRef = useRef(sheets);
  sheetsRef.current = sheets;
  // Dateien zeigen das Gerät des Terminals, das vorne ist — nicht stur den Hauptserver.
  const filesInfo = devInfo(filesSrvId) ?? activeInfo;
  const fileExplorer = useFileExplorer({ ready, call, server: filesInfo?.server ?? null, token: filesInfo?.token ?? null });

  // ── Pick up the saved server (the WebView has no server picker of its own).
  // `checkedServers` gates the native onboarding overlay so it only appears once
  // we KNOW there is no saved server — never as a flash during the initial read.
  const [checkedServers, setCheckedServers] = useState(false);
  const loadServer = useCallback(async (): Promise<boolean> => {
    const servers = await storageService.getServers().catch(() => []);
    setCheckedServers(true);
    if (!servers.length) return false;
    const s = servers[0];
    const tok = s.token ?? (await getToken(s.id).catch(() => null)) ?? null;
    setServer({ id: s.id, name: s.name, host: s.host, port: s.port, token: tok }, tok);
    return true;
  }, [setServer]);

  useEffect(() => {
    if (server) return;
    let cancelled = false;
    (async () => { if (!cancelled) await loadServer(); })();
    return () => { cancelled = true; };
  }, [server, loadServer]);

  // Adding a server happens on the native Add-Server screen (navigated to from
  // the onboarding overlay / the server page); its goBack() lands here. Re-read on focus
  // so a freshly added server is picked up and connects without a manual reload.
  useEffect(() => {
    const unsub = navigation.addListener('focus', () => {
      if (!useS2ConnStore.getState().server) void loadServer();
    });
    return unsub;
  }, [navigation, loadServer]);

  // Reichert die Liquid-Serverseite mit "+" (hinzufügen) und Long-Press (bearbeiten)
  // an, sobald die WebView bereit ist. Idempotent — der Script no-opt beim 2. Mal.
  useEffect(() => {
    if (ready) webRef.current?.injectJavaScript(SERVER_PAGE_MGMT_JS);
  }, [ready]);

  // Verbindet (oder verbindet NEU), sobald Server+Token da sind — Grundlage der
  // Vordergrund-Selbstheilung unten. conn.connect() ist ein No-Op auf einem
  // gesunden offenen Socket und baut einen toten Socket neu auf.
  const ensureConnected = useCallback(async () => {
    let srv = useS2ConnStore.getState().server;
    let tok = useS2ConnStore.getState().token;
    // Fehlt der Token (z. B. weil der Keychain beim Kaltstart kurz nicht lesbar
    // war), einmal frisch aus dem Speicher nachladen, bevor wir verbinden.
    if (!srv || !tok) {
      await loadServer();
      srv = useS2ConnStore.getState().server;
      tok = useS2ConnStore.getState().token;
    }
    if (!srv || !tok) return;
    getConnection(srv.id).connect({ host: srv.host, port: srv.port, token: tok });
  }, [loadServer]);

  useEffect(() => {
    if (server && token) getConnection(server.id).connect({ host: server.host, port: server.port, token });
  }, [server, token]);

  // ── Selbstheilung bei RÜCKKEHR IN DEN VORDERGRUND. Android killt den Socket im
  //    Hintergrund lautlos; Season 2 trennt bewusst NICHT (der Server streamt für
  //    Benachrichtigungen weiter), also bemerkt niemand den Tod — und ohne einen
  //    aktiven connect() blieb die App auf „Getrennt" stehen. Das baut ihn neu auf.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void ensureConnected();
    });
    return () => sub.remove();
  }, [ensureConnected]);

  /** Letzter in die Seite gemeldeter Status pro Session — jeder Output-Chunk
   *  meldete früher stumpf 'running' (30×/s): zwei Bridge-Übertritte plus ein
   *  DOM-Update pro Häppchen. Gemeldet wird nur noch ein echter Wechsel. */
  const sessionStatus = useRef<Record<string, string>>({});
  const setSessionStatus = useCallback((sessionId: string, status: string) => {
    if (sessionStatus.current[sessionId] === status) return;
    sessionStatus.current[sessionId] = status;
    call('setSessionStatus', sessionId, status);
  }, [call]);

  /** Output means the tool is working; silence for a while means it is done. */
  const markBusy = useCallback((sessionId: string) => {
    setSessionStatus(sessionId, 'running');
    clearTimeout(idleTimers.current[sessionId]);
    idleTimers.current[sessionId] = setTimeout(() => {
      setSessionStatus(sessionId, 'idle');
    }, 2500);
  }, [setSessionStatus]);

  // ── Server → page. Ein Empfänger pro Gerät: der Hauptserver bedient alles
  //    (Zwischenablage, Mac-Entsperren, Browser-Brücke …), jedes weitere
  //    Gerät nur seine Terminals (terminal:*). So stehen die Terminals aller
  //    Geräte nebeneinander in einer Leiste.
  /** Was die Seite über das Wörterbuch erfährt, wenn die Antwort ausbleibt (dictRelay.core.mjs). */
  const dictRelay = useCallback(() => {
    if (!dictRelayRef.current) {
      dictRelayRef.current = createDictRelay({ show: (data) => call('setDictionary', data), later: (fn, ms) => { setTimeout(fn, ms); } });
    }
    return dictRelayRef.current;
  }, [call]);
  const makeHandler = useCallback((srvId: string, conn: WebSocketService, primary: boolean) => {
    /** Titel vom Server in den Speicher UND auf die Karte. */
    const applyServerTitle = (sessionId: string, title: string) => {
      const st = useTerminalStore.getState();
      const tab = st.getTabs(srvId).find((t) => t.sessionId === sessionId);
      if (tab && (tab.title !== title || !tab.customTitle)) st.updateTab(srvId, tab.id, { title, customTitle: true });
      call('setCardTitle', sessionId, title);
    };

    return (m: any) => {
      if (remLiveRef.current?.onServer(srvId, m)) return;
      // ── Wörterbuch + Tempo: nur vom Rechner, der diktiert ──
      if (m?.type === 'dict:state') { dictRelay().state(srvId, dictDevRef.current, m.payload ?? {}); return; }
      // ── Gemeinsame Zwischenablage (server/src/clipboard) ──
      // Der Verlauf liegt auf dem Handy (bund/clipboardStore). Jedes Gerät meldet
      // seine Kopien; den alten Server-Verlauf übernehmen wir genau einmal.
      if (m?.type === 'clipboard:history') { void clipStore.importOnce(srvId, m.payload?.items ?? []); return; }
      if (m?.type === 'clipboard:removed') return;
      if (m?.type === 'clipboard:added' && m.payload?.item) {
        const item = m.payload.item;
        // 'phone' = von uns selbst hingeschickt — kommt nur als Echo zurück.
        if (item.source !== 'phone' && typeof item.text === 'string') {
          clipStore.add({ text: item.text, src: srvId, at: Date.now() });
          // Am Gerät kopiert → liegt sofort auch auf dem Handy (nur solange die
          // App vorne ist; im Hintergrund lässt Android das ohnehin nicht zu).
          if (AppState.currentState === 'active') {
            clipSynced.current = item.text;
            Clipboard.setStringAsync(item.text).catch(() => {});
          }
        }
        return;
      }
      if (m?.type === 'terminal:output' && m.sessionId && m.payload?.data) {
        appendScrollback(m.sessionId, m.payload.data);
        call('output', m.sessionId, m.payload.data);
        markBusy(m.sessionId);
        return;
      }
      if (m?.type === 'terminal:cwd' && m.sessionId && typeof m.payload?.cwd === 'string') {
        call('setSessionCwd', m.sessionId, m.payload.cwd);
        return;
      }
      // Eine Vollbild-TUI ist gestartet (Server meldet das Vordergrundprogramm).
      // Für OpenCode erzwingt die Seite damit den Maus-Modus — nötig unter
      // Windows, wo ConPTY die Maus-Einschaltsequenzen des Programms schluckt.
      if (m?.type === 'terminal:process' && m.sessionId && typeof m.payload?.processName === 'string') {
        call('setProcessName', m.sessionId, m.payload.processName);
        return;
      }
      if (m?.type === 'terminal:reattached' && m.sessionId) {
        // Der Snapshot des Servers enthaelt keine DECSET-Modi. Der Prozessname
        // sagt der Seite, ob sie Maus-Reporting lokal wiederherstellen muss
        // (opencode), sonst blieben Tipp und Wheel nach jedem Kaltstart tot.
        call('setProcessName', m.sessionId, m.payload?.processName ?? '');
        // Die Seite bestätigt ihre echten xterm-Maße (settle-geschützter
        // Resize-Weg). Heilt eine unterwegs verlorene Breite, ohne den
        // unzuverlässigen Attach-Maßen zu vertrauen — die haben als
        // Server-Heal die Doppel-Absätze erzeugt (SIGWINCH-Repaints).
        call('assertDims', m.sessionId);
        return;
      }
      // ── Titel: der Server ist die Quelle der Wahrheit (titles.store.ts) ──
      if (m?.type === 'terminal:titles') {
        // Kommt bei jedem (Wieder-)Verbinden: eine liegengebliebene Wörterbuch-Anfrage jetzt nachholen.
        dictRelay().connected(srvId, dictDevRef.current, (msg) => conn.send(msg as never));
        const serverTitles: Record<string, string> = m.payload?.titles ?? {};
        for (const [sid, title] of Object.entries(serverTitles)) applyServerTitle(sid, title);
        // Einmaliges Hochladen: Titel, die bisher nur auf diesem Handy lagen
        // (vor dem Server-Speicher vergeben), gehen so nicht verloren.
        for (const tab of useTerminalStore.getState().getTabs(srvId)) {
          if (tab.sessionId && !(tab.sessionId in serverTitles) && isUserTitle(tab)) {
            conn.send({ type: 'terminal:rename', sessionId: tab.sessionId, payload: { title: tab.title } } as never);
          }
        }
        return;
      }
      if (m?.type === 'terminal:activity') {
        // Woran die Terminals arbeiten (Server liest den Titel des KI-Werkzeugs).
        const activities: Record<string, unknown> = { ...(m.payload?.activities ?? {}) };
        if (m.payload?.full) {
          // Der ganze Stand dieses Geräts: was fehlt, hat keine Aufgabe mehr.
          for (const [sid, owner] of Object.entries(sessionServer.current)) {
            if (owner === srvId && !(sid in activities)) activities[sid] = null;
          }
        }
        call('setActivities', activities);
        return;
      }
      if (m?.type === 'speech:audio') {
        const r = rem.current;
        if (r && r.run.reqId === m.payload?.reqId) {
          if (r.watchdog) { clearTimeout(r.watchdog); r.watchdog = null; }
          r.run.push(m.payload);
        }
        return;
      }
      if (m?.type === 'speech:error') {
        if (m.payload?.reqId) remFailed(m.payload.reqId);
        return;
      }
      if (m?.type === 'reader:answers' && m.sessionId) {
        call('readerAnswers', m.sessionId, m.payload);
        return;
      }
      if (m?.type === 'reader:file' && m.sessionId) {
        call('readerFile', m.sessionId, m.payload);
        return;
      }
      if (m?.type === 'terminal:cli') {
        // Welches KI-CLI in welchem Terminal läuft (Buch-Knopf auf der Karte).
        const clis: Record<string, unknown> = { ...(m.payload?.clis ?? {}) };
        if (m.payload?.full) {
          for (const [sid, owner] of Object.entries(sessionServer.current)) {
            if (owner === srvId && !(sid in clis)) clis[sid] = null;
          }
        }
        call('setClis', clis);
        return;
      }
      if (m?.type === 'terminal:title' && m.sessionId) {
        if (typeof m.payload?.title === 'string' && m.payload.title) applyServerTitle(m.sessionId, m.payload.title);
        return;
      }
      // Started on the watch: add the card like a restored one (it attaches itself).
      if (m?.type === 'terminal:spawned' && m.sessionId) {
        if (useTerminalStore.getState().getTabs(srvId).some((t) => t.sessionId === m.sessionId)) return;
        const name = (typeof m.payload?.title === 'string' && m.payload.title) || 'Terminal';
        sessionServer.current[m.sessionId] = srvId;
        useTerminalStore.getState().addTab(srvId, {
          id: m.sessionId, sessionId: m.sessionId, title: name, serverId: srvId, active: false,
        });
        call('restoreSessions', [{ sessionId: m.sessionId, name, serverId: srvId }]);
        return;
      }
      if (m?.type === 'terminal:created' && m.sessionId) {
        sessionServer.current[m.sessionId] = srvId;
        const pending = pendingFor(srvId).shift();
        const cardId = pending?.cardId ?? null;
        // Reiter-ID = Sitzungs-ID, NIE die Karten-ID der Seite: die zaehlt nach
        // jedem App-Start wieder ab t1 und kollidierte mit gespeicherten Reitern
        // (vertauschte, doppelte, verlorene Titel — siehe store/tabIdentity.ts).
        useTerminalStore.getState().addTab(srvId, {
          id: m.sessionId,
          sessionId: m.sessionId,
          title: pending?.name ?? 'Terminal',
          customTitle: pending?.custom || undefined,
          serverId: srvId,
          active: true,
        });
        // Vor dem Anlegen schon umbenannt: jetzt, wo die Sitzung existiert, zum Server.
        if (pending?.custom && pending.name) {
          conn.send({ type: 'terminal:rename', sessionId: m.sessionId, payload: { title: pending.name } } as never);
        }
        if (cardId) {
          call('bindSession', cardId, m.sessionId);
          sheetsRef.current.pushNotes(cardId);
          const on = useAutoApproveStore.getState().enabled[m.sessionId] ?? true; // Standard: an
          useAutoApproveStore.getState().setEnabled(m.sessionId, on);
          conn.send({ type: 'client:set_auto_approve', sessionId: m.sessionId, payload: { enabled: on } });
          call('setAutoApprove', cardId, on);
        }
        return;
      }
      if (m?.type === 'terminal:closed' && m.sessionId) {
        const tab = useTerminalStore.getState().getTabs(srvId).find((t) => t.sessionId === m.sessionId);
        if (tab) useTerminalStore.getState().removeTab(srvId, tab.id);
        dropScrollback(m.sessionId);
        delete sessionStatus.current[m.sessionId];
        clearTimeout(idleTimers.current[m.sessionId]);
        call('sessionClosed', m.sessionId); // die Seite räumt die Karte weg
        return;
      }
      // Ein fehlgeschlagenes terminal:create antwortet mit sessionId 'none' —
      // das wurde bisher stumm verworfen. Die Karte, die auf diese PTY wartete,
      // blieb dann für immer leer, kam nie in den Store und war beim nächsten
      // Wiederherstellen spurlos weg. Jetzt: Grund zeigen und die Karte freigeben.
      if (m?.type === 'terminal:error' && m.sessionId === 'none') {
        const waiting = pendingFor(srvId).shift();
        call('toast', `Terminal konnte nicht erstellt werden: ${m.payload?.message ?? 'unbekannter Fehler'}`);
        if (waiting) call('sessionCreateFailed', waiting.cardId);
        return;
      }
      if (m?.type === 'terminal:error' && m.sessionId && m.sessionId !== 'none' && !sessionGone(m.payload?.message)) {
        // Ein anderer Fehler (z. B. „Zu viele Anfragen“) heißt NICHT, dass das Terminal weg
        // ist: Karte behalten, gleich nochmal anhängen. Früher wurde hier jedes Terminal
        // verworfen und neu gestartet — das echte lief unsichtbar weiter (Feld 05.12.).
        const sid = m.sessionId as string;
        const last = lastAttach.current[sid];
        if (last && last.tries < 3) {
          last.tries++;
          setTimeout(() => conn.send({ type: 'terminal:reattach', sessionId: sid, payload: last.payload } as never), 1500);
        } else {
          call('toast', `Terminal: ${m.payload?.message ?? 'Fehler'}`);
        }
        return;
      }
      if (m?.type === 'terminal:error' && m.sessionId && m.sessionId !== 'none') {
        // "Session not found": die gespeicherte Session gibt es nicht mehr. Wie
        // die klassische App: toten Tab austragen und die Karte neu bestücken —
        // die Seite fordert daraufhin eine frische PTY für dieselbe Karte an.
        const dead = useTerminalStore.getState().getTabs(srvId).find((t) => t.sessionId === m.sessionId);
        if (dead) useTerminalStore.getState().removeTab(srvId, dead.id);
        dropScrollback(m.sessionId);
        delete sessionStatus.current[m.sessionId];
        clearTimeout(idleTimers.current[m.sessionId]);
        call('sessionExpired', m.sessionId);
        return;
      }
      if (m?.type === 'mac:unlock_status') {
        // Ältere Server kennen `supported` noch nicht — dann wie bisher annehmen, dass es geht.
        macUnlock.current[srvId] = { configured: !!m.payload?.configured, supported: m.payload?.supported !== false };
        return;
      }
      if (m?.type === 'mac:biometric_unlock_result') {
        if (m.payload?.ok) {
          call('toast', 'Mac entsperrt / bestätigt ✓');
        } else if (m.payload?.error === 'not_configured') {
          macUnlock.current[srvId] = { supported: macUnlock.current[srvId]?.supported ?? true, configured: false };
          setMacPasswordInput('');
          setMacPasswordModal({ visible: true, mode: 'remote', serverId: srvId });
        } else {
          call('toast', `Fehler: ${m.payload?.error ?? 'Unbekannt'}`);
        }
        return;
      }
      if (m?.type === 'terminal:prompt_detected' && m.sessionId) {
        // Auto-Approve führt der SERVER aus (chooseApprovalKey: Enter für
        // nummerierte Prompts, 'y' bei [y/N], nie automatisch bei Freitext).
        // Er meldet nur, was er nicht selbst beantworten konnte oder durfte.
        const sid = m.sessionId as string;
        const info = describePrompt(m.payload?.snippet ?? '');

        // Frage-/Umfrage-Dialoge wurden auf Wunsch entfernt: erkannte
        // Mehrfachauswahl-/Umfrage-Prompts (z. B. Claude Codes
        // "How is Claude doing this session?" oder ein AskUserQuestion-Menü)
        // lösen KEIN Auswahl-Sheet, keine Tab-Benachrichtigung und keinen
        // Warte-Status mehr aus. Solche Prompts beantwortet der Nutzer direkt
        // im Terminal. Nur reine Berechtigungs-Prompts erscheinen weiterhin.
        // Der Server stuft ein (prompt.classifier.ts) — auf dem echten
        // Bildschirm, nicht auf einem Textschnipsel. `describePrompt` bleibt
        // nur noch für die Darstellung (Werkzeug, Ziel, Optionen) zuständig.
        const kind = (m.payload as { kind?: string } | undefined)?.kind ?? info.kind;
        if (kind === 'question') return;

        setSessionStatus(sid, 'waiting');

        if (kind === 'sudo') {
          useTerminalStore.getState().setTabNotification(srvId, sid);
          call('prompt', sid, {
            ...info,
            kind: 'sudo',
            tool: 'sudo / Passwort',
            target: info.target || 'Terminal',
            question: 'Mit Fingerabdruck bestätigen?',
          });
          return;
        }

        const autoOn = useAutoApproveStore.getState().enabled[sid] ?? true;

        // Reine Berechtigung bei aktivem Auto-Approve: kein Fenster. Genau das
        // soll Auto-Approve ja ersparen — der Server hat es entweder schon
        // bestätigt oder bewusst pausiert (etwa weil gerade getippt wird).
        if (autoOn) return;

        useTerminalStore.getState().setTabNotification(srvId, sid);
        call('prompt', sid, info);
        return;
      }

      // Browser-Bridge: a terminal opened a browser and the server routed it here.
      if (m?.type === 'browserbridge:open') {
        pendingLoginSessionId.current = m.payload.sessionId;
        pendingLoginSrv.current = srvId;
        // Foreground: open the in-app browser immediately. Backgrounded: the FCM
        // push surfaces it and the pending-URL consumer opens it on return.
        if (AppState.currentState === 'active') call('openBrowser', m.payload.url);
        return;
      }
      // Browser-Bridge: the server delivered the OAuth callback to the CLI. The
      // WebView still shows the provider's post-login page (we cancelled the
      // localhost nav), so a toast is the right confirmation.
      if (m?.type === 'browserbridge:callback_result') {
        const ok = m.payload.status >= 200 && m.payload.status < 400;
        call('toast', ok ? 'Login abgeschlossen ✓' : 'Login fehlgeschlagen — im Terminal prüfen');
        return;
      }
    };
  }, [call, markBusy, setSessionStatus]);

  useEffect(() => {
    if (!wsService || !server || !ready) return;
    // Frisch geladene Seite kennt keine Stati — das Dedupe-Gedächtnis leeren,
    // sonst unterdrückt es die erste Meldung nach einem Reload.
    sessionStatus.current = {};
    const unsub = wsService.addMessageListener(makeHandler(server.id, wsService, true));
    // Die Titelliste schickt der Server schon beim Verbinden — womöglich bevor
    // dieser Empfänger stand (Kaltstart: Seite lädt langsamer als der Socket).
    wsService.send({ type: 'terminal:titles_get' } as never);
    wsService.send({ type: 'clipboard:list' } as never);
    wsService.send({ type: 'mac:unlock_status' } as never);
    return unsub;
  }, [wsService, server, ready, makeHandler]);

  // Zwischenablage (auf dem Handy) → Seite, bei jeder Änderung.
  useEffect(() => {
    if (!ready) return;
    void clipStore.load();
    return clipStore.subscribe((l) => call('setClips', l));
  }, [ready, call]);

  // Browser-Bridge: open the login URL stashed by a tapped "Login öffnen" push —
  // on cold start (ready) and whenever the app returns to the foreground.
  useEffect(() => {
    if (!ready) return;
    const open = () => {
      const u = consumePendingBrowserBridgeUrl();
      if (u) call('openBrowser', u);
    };
    open();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') open(); });
    return () => sub.remove();
  }, [ready, call]);

  // Eine angetippte Umfrage-Meldung springt in ihr Terminal — beim Start und
  // jedes Mal, wenn die App wieder in den Vordergrund kommt. Der Server pusht
  // nur bei Fragen, die er bewusst nicht beantwortet; hier landet man also
  // immer vor einer offenen Auswahl.
  useEffect(() => {
    if (!ready) return;
    const jump = (): void => {
      const sid = consumePendingPromptSessionId();
      if (sid) call('focusSession', sid);
    };
    jump();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') jump(); });
    return () => sub.remove();
  }, [ready, call]);

  // Fernzugriff: im Hintergrund ist die Aufnahme reine Verschwendung — sie kostet
  // auf dem PC Rechenzeit und hier Akku. Das browserseitige visibilitychange ist
  // im Android-WebView dafür unzuverlässig (feuert nicht sicher, wenn nur die
  // Activity pausiert), darum hier über AppState statt auf der Seite selbst.
  // window.TMSRemote sitzt bewusst NICHT unter window.TMSBridge (die Seite ruft
  // es auch selbst auf, siehe index.html) — deshalb hier direkt statt über
  // call() angesprochen.
  //
  // I7: hier NICHT start()/stop() rufen. Nach einem expliziten "Trennen" auf
  // der Seite bleiben remoteTarget (die Zugangsdaten) gesetzt — die Kommentar-
  // Annahme "start()/stop() sind ohne Ziel ein No-op" stimmt dann nicht mehr,
  // start() baut eine echte neue Verbindung auf. Kommt die App danach aus dem
  // Hintergrund zurück, würde ein unbedingtes start() also eine NEUE Aufnahme
  // samt Energie-Assertion auf dem PC anwerfen, obwohl der Nutzer die Sitzung
  // langst beendet hat und nirgends in der Nähe des Fernzugriffs-Bildschirms
  // ist. suspend()/resume() (bridge.js) machen dieselbe Pause/Fortsetzung,
  // aber resume() setzt nur fort, was VORHER tatsächlich lief (wantRunning).
  useEffect(() => {
    if (!ready) return;
    const sub = AppState.addEventListener('change', (s) => {
      const js = s === 'active'
        ? 'window.TMSRemote && window.TMSRemote.resume(); true;'
        : 'window.TMSRemote && window.TMSRemote.suspend(); true;';
      webRef.current?.injectJavaScript(js);
    });
    return () => sub.remove();
  }, [ready]);

  useEffect(() => () => {
    Object.values(idleTimers.current).forEach(clearTimeout);
  }, []);

  // ── Connection state → the Dynamic Island + latency chips.
  useEffect(() => {
    if (!ready) return;
    const label = state === 'connected' ? 'Verbunden' : state === 'connecting' ? 'Verbinde…' : 'Getrennt';
    const kind = state === 'connected' ? 'ok' : state === 'connecting' ? 'warn' : 'idle';
    // Nur im verbundenen Zustand einen Ping zeigen — sonst hing die alte,
    // eingefrorene Latenz sichtbar, obwohl längst getrennt.
    call('setStatus', { kind, label, latency: state === 'connected' ? rtt : null, name: server?.name ?? '' });
  }, [ready, state, rtt, server, call]);

  // ── Server-Liste mit ECHTEM Status. Vorher galt pauschal: der verbundene
  // Server ist online, alle anderen offline — ungeprüft. Ein laufender zweiter
  // Server (z. B. Windows) stand deshalb immer auf „offline". Jetzt fragt jeder
  // Server seinen /health-Endpunkt, mit kurzem Timeout, damit ein echt toter
  // Server die Liste nicht sekundenlang blockiert.
  const pushServers = useCallback(async () => {
    const servers = await storageService.getServers().catch(() => []);
    const checked = await Promise.all(servers.map(async (s) => {
      // /health liefert Erreichbarkeit UND Fähigkeiten (caps) + Plattform.
      // 4s-Deckel: ein offline-Gerät hängt sonst am fetch-Default.
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      try {
        const res = await fetch(`http://${s.host}:${s.port}/health`, { signal: ctrl.signal });
        const h: any = res.ok ? await res.json().catch(() => ({})) : {};
        if (!res.ok) throw new Error(`health ${res.status}`);
        return { s, ...deviceAfterCheck({ ok: true, caps: Array.isArray(h.caps) ? (h.caps as string[]) : [] }, true, undefined), platform: String(h.platform ?? '') };
      } catch {
        // Die offene Verbindung zählt auch dann, wenn /health kurz hakt — mit den zuletzt bekannten Fähigkeiten.
        const live = getConnection(s.id).state === 'connected';
        const prev = devicesRef.current.find((d) => d.id === s.id);
        return { s, ...deviceAfterCheck(null, live, prev), platform: '' };
      } finally {
        clearTimeout(timer);
      }
    }));
    // Jedes erreichbare Gerät mit Anmeldung wird mitverbunden. Einmal
    // aufgenommen bleibt es — ein kurzer Aussetzer der /health-Prüfung soll seine
    // Karten nicht abhängen; nur gelöschte Server fallen wieder raus.
    const known = new Set(servers.map((s) => s.id));
    const nextPeers = peersRef.current.filter((p) => known.has(p.id) && p.id !== server?.id);
    for (const { s, online } of checked) {
      if (!online || s.id === server?.id || nextPeers.some((p) => p.id === s.id)) continue;
      const tok = s.token ?? (await getToken(s.id).catch(() => null)) ?? null;
      if (tok) nextPeers.push({ id: s.id, name: s.name, host: s.host, port: s.port, token: tok });
    }
    const samePeers = nextPeers.length === peersRef.current.length
      && nextPeers.every((p, i) => p.id === peersRef.current[i]?.id);
    if (!samePeers) { peersRef.current = nextPeers; setPeers(nextPeers); }
    const peerIds = new Set(nextPeers.map((p) => p.id));
    const nextDevices: BundDevice[] = checked.map(({ s, online, caps }) => ({ id: s.id, online, caps }));
    const sameDevices = JSON.stringify(nextDevices) === JSON.stringify(devicesRef.current);
    if (!sameDevices) { devicesRef.current = nextDevices; setDevices(nextDevices); }
    recomputeActive();
    call('setServers', checked.map(({ s, online, caps, platform }) => ({
      id: s.id, name: s.name, host: s.host, port: s.port,
      status: online ? 'online' : 'offline',
      // verbunden = im Bund mitverbunden (alle Geräte gleichberechtigt)
      active: s.id === server?.id || peerIds.has(s.id),
      caps,
      sessions: useTerminalStore.getState().getTabs(s.id).length,
      os: platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : '',
      latency: null, // die Seite pflegt die Latenz selbst (setStatus / setServerLatency)
    })));
  }, [server, state, call, recomputeActive]);

  // Server-Profil löschen (aus dem Long-Press-Aktions-Sheet). Ist es der gerade
  // verbundene Server, wird erst getrennt: Karten abräumen, Restore-/Status-Refs
  // zurücksetzen und setServer(null) baut den wsService ab. Danach das Profil
  // entfernen und die Liste neu prüfen/reinschieben.
  const deleteServerNow = useCallback(async (id: string) => {
    if (peersRef.current.some((p) => p.id === id)) {
      // Ein mitverbundenes Gerät: seine Karten gehen, alle anderen kommen neu.
      call('clearAllTerminals');
      restored.current = false;
      restoredPeers.current.clear();
      peerPrevState.current = {};
      peersRef.current = peersRef.current.filter((p) => p.id !== id);
      setPeers(peersRef.current);
    }
    if (server && id === server.id) {
      call('clearAllTerminals');
      restored.current = false;
      restoredPeers.current.clear();
      peerPrevState.current = {};
      sessionStatus.current = {};
      Object.values(idleTimers.current).forEach(clearTimeout);
      idleTimers.current = {};
      setServer(null, null);
    }
    await useServerStore.getState().deleteServer(id).catch(() => {});
    call('toast', 'Server gelöscht');
    pushServers();
  }, [server, call, setServer, pushServers]);

  // Beim Start, bei jeder Verbindungsänderung und danach alle 20s neu prüfen —
  // so wird ein Server, den man nebenbei hochfährt, von selbst wieder „online".
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    // SPARMODUS: die /health-Abfragen aller Geräte nur, solange die App zu sehen
    // ist — jede davon weckt das Funkmodul. Bei der Rückkehr wird sofort nachgeholt.
    const run = () => { if (!cancelled && AppState.currentState === 'active') pushServers(); };
    run();
    const t = setInterval(run, 20_000);
    const sub = AppState.addEventListener('change', (next) => { if (next === 'active') run(); });
    return () => { cancelled = true; clearInterval(t); sub.remove(); };
  }, [ready, pushServers]);

  // ── Update-Banner, getrennt vom Server-Status.
  //    GitHub ist auch erreichbar, wenn der TMS-Server gerade offline ist —
  //    die frühere Bedingung `state === 'connected'` verhinderte dann jeden
  //    Update-Check. Und die Seite startete mit Mockup-Daten (1.4.2/2.0.0),
  //    wodurch "Über" eine falsche Version und ein Fake-Update zeigte.
  // In-App-Updater: sucht beim Start, alle 15 min und beim Zurückholen der App
  // (kein Neustart nötig), lädt die APK in der App und öffnet den Installer.
  const upd = useRef({ status: 'none' as 'none' | 'available' | 'downloading' | 'ready' | 'installing' | 'error',
    current: '', latest: '', notes: '', size: 0, received: 0, error: '', url: '', file: '', note: '' });
  const pushUpd = useCallback((patch: Partial<typeof upd.current>) => {
    Object.assign(upd.current, patch);
    const u = upd.current;
    call('setUpdateState', { status: u.status, current: u.current, latest: u.latest, notes: u.notes, size: u.size, received: u.received, error: u.error, note: u.note });
  }, [call]);
  const lastUpdCheck = useRef(0);
  const runUpdCheck = useCallback(async (manual: boolean) => {
    lastUpdCheck.current = Date.now();
    let failed = '';
    const up = await checkForUpdate().catch((e: Error) => { failed = e?.message || 'unbekannter Fehler'; return null; });
    if (failed) {
      // Never "up to date" when GitHub could not be asked.
      if (manual) call('toast', `Update-Prüfung fehlgeschlagen: ${failed}`);
      return;
    }
    if (!up) {
      if (manual) call('toast', `Du bist auf dem neuesten Stand (v${getCurrentVersion()})`);
      return;
    }
    const u = upd.current;
    // Läuft schon ein Download / liegt die Datei bereit für DIESE Version: nichts zurücksetzen
    const sameBusy = u.latest === up.version && (u.status === 'downloading' || u.status === 'ready' || u.status === 'installing');
    if (!sameBusy) pushUpd({ status: 'available', latest: up.version, notes: up.changelog, size: up.size, received: 0, error: '', url: up.downloadUrl, file: '' });
    if (manual) call('toast', `Update ${up.version.replace(/^v/, '')} verfügbar`);
  }, [call, pushUpd]);
  useEffect(() => {
    if (!ready) return;
    if (!upd.current.current) {
      upd.current.current = getCurrentVersion();
      void cleanupApks(); // alte, schon installierte APKs weg
    }
    pushUpd({}); // Seite (auch nach Neuladen) auf den Stand bringen
    if (shouldCheck(Date.now(), lastUpdCheck.current, RESUME_GAP_MS)) void runUpdCheck(false);
    const t = setInterval(() => { void runUpdCheck(false); }, CHECK_EVERY_MS);
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active' && shouldCheck(Date.now(), lastUpdCheck.current, RESUME_GAP_MS)) void runUpdCheck(false);
    });
    return () => { clearInterval(t); sub.remove(); };
  }, [ready, pageEpoch, pushUpd, runUpdCheck]);
  /** Installer öffnen — genau einmal, mit sichtbarem Warten. Android braucht
   *  ein paar Sekunden (Datei prüfen, Play Protect), bis der Installer
   *  erscheint; weitere Tipps öffneten ihn früher mehrfach übereinander.
   *  Kommt die App danach zurück, wurde nicht installiert (sonst startet sie neu). */
  const installing = useRef(false);
  const openInstaller = useCallback(async (file: string) => {
    if (installing.current) return;
    installing.current = true;
    const attempt = async (afterPermission: boolean): Promise<void> => {
      pushUpd({ status: 'installing', note: '' });
      let res: 'opened' | 'permission';
      try {
        res = await installApk(file);
      } catch (e: any) {
        installing.current = false;
        pushUpd({ status: 'ready', note: `Installer ließ sich nicht öffnen (${e?.message ? String(e.message).slice(0, 80) : 'unbekannt'}) — nochmal tippen` });
        return;
      }
      if (res === 'permission') {
        if (afterPermission) {
          installing.current = false;
          pushUpd({ status: 'ready', note: 'Ohne „Apps installieren“ kann TMS nicht installieren — erlauben, dann nochmal tippen' });
          return;
        }
        // Android-Seite „Unbekannte Apps installieren“ ist offen. Zurück in der
        // App: erlaubt → gleich weiter zum Installer, ohne nochmal zu tippen.
        pushUpd({ status: 'installing', note: 'Erlaube „Apps installieren“ für TMS — danach geht es von selbst weiter' });
        let gone = false;
        const sub = AppState.addEventListener('change', (st) => {
          if (st !== 'active') { gone = true; return; }
          if (!gone) return;
          sub.remove();
          clearTimeout(t);
          void canInstallApk().then((ok) => {
            if (ok) void attempt(true);
            else { installing.current = false; pushUpd({ status: 'ready', note: 'Noch nicht erlaubt — „Apps installieren“ für TMS einschalten, dann nochmal tippen' }); }
          });
        });
        const t = setTimeout(() => { if (!gone) { sub.remove(); installing.current = false; pushUpd({ status: 'ready', note: 'Die Android-Seite kam nicht — nochmal tippen' }); } }, 20_000);
        return;
      }
      // Installer ist unterwegs. Kommt die App zurück, wurde nicht installiert
      // (sonst startet sie neu).
      let left = false;
      let done = false;
      const finish = (note: string) => {
        if (done) return;
        done = true;
        installing.current = false;
        sub.remove();
        clearTimeout(timer);
        pushUpd({ status: 'ready', note });
      };
      const sub = AppState.addEventListener('change', (st) => {
        if (st !== 'active') { left = true; return; }
        if (left) finish('Nicht installiert? Nochmal tippen');
      });
      const timer = setTimeout(() => { if (!left) finish('Der Installer kam nicht — nochmal tippen'); }, 20_000);
    };
    await attempt(false);
  }, [pushUpd]);
  const startUpdDownload = useCallback(async () => {
    if (!upd.current.url) { await runUpdCheck(true); if (!upd.current.url) return; }
    const u = upd.current;
    if (u.status === 'downloading') return;
    pushUpd({ status: 'downloading', received: 0, error: '' });
    try {
      const file = await downloadApk(u.url, u.latest, u.size, (received, total) => pushUpd({ received, size: total || u.size }));
      pushUpd({ status: 'ready', file, received: upd.current.size, note: '' });
      await openInstaller(file); // Installer gleich öffnen
    } catch (e: any) {
      pushUpd({ status: 'error', error: e?.message ? String(e.message) : 'Laden fehlgeschlagen' });
    }
  }, [pushUpd, runUpdCheck, openInstaller]);

  // ── Nach jedem RECONNECT neu anhängen. Der Server hängt Sessions beim
  //    Verbindungsabriss ab und puffert ihren Output — ohne Reattach bliebe
  //    jede Karte für immer beim letzten Frame stehen, während der Kopf
  //    "Verbunden" zeigt. Genau so sah eine gesendete Nachricht "nicht
  //    abgeschickt" aus. (Der Erst-Anlauf läuft über restoreSessions unten.)
  const prevConnState = useRef(state);
  useEffect(() => {
    if (ready && restored.current && state === 'connected' && prevConnState.current !== 'connected') {
      call('reattachAll');
    }
    prevConnState.current = state;
  }, [ready, state, call]);

  // ── … und nach jeder RÜCKKEHR AUS DEM HINTERGRUND. Android friert die App ein
  //    und der Socket stirbt lautlos; der Server hängt daraufhin ab und puffert.
  //    Kommt der Socket dann still zurück, sieht React nie einen Zustandswechsel
  //    — und die Karten blieben eingefroren stehen, während man nur zuschaut.
  //    Anhängen ist billig (der Server flusht nur den Rückstand), Nichtstun teuer.
  useEffect(() => {
    if (!ready) return;
    const sub = AppState.addEventListener('change', (next) => {
      // WÄRME: Im Hintergrund malt die Seite nicht mehr. Der Server streamt weiter
      // (Benachrichtigungen brauchen das), der Emulator-Puffer füllt sich weiter —
      // aber Rendern, Scrollen und Compositing ruhen, bis das Display wieder da ist.
      // document.hidden allein reicht auf Android-WebViews nicht: es feuert nicht
      // zuverlässig, wenn die Activity nur pausiert (Bildschirm aus, App im Hintergrund).
      call('setAppActive', next === 'active');
      // SPARMODUS: unsichtbar → der Server hält die Ausgabe zurück, die
      // Verbindungen prüfen sich nur noch selten. Sichtbar → alles sofort.
      if (next === 'active') attentionSent.current = {}; // sicher neu melden (stiller Socket-Tausch)
      syncAttention();
      // Die Historie wird jetzt erst geschrieben, wenn der Strom zur Ruhe kommt —
      // beim Verlassen der App darf sie nicht im Ruhe-Fenster hängen bleiben.
      if (next !== 'active') flushScrollback();
      if (next !== 'active' || !restored.current) return;
      // Kurz warten: der Socket braucht nach dem Aufwachen einen Moment.
      setTimeout(() => call('reattachAll'), 350);
    });
    return () => sub.remove();
  }, [ready, call, syncAttention]);

  // ── Once connected, hand the page the sessions that already exist.
  useEffect(() => {
    if (!ready || !tabsHydrated || !server || state !== 'connected' || restored.current) return;
    if (!scrollbackReady.current) return; // sonst hingen die Karten leer da
    restored.current = true;
    const live = useTerminalStore
      .getState()
      .getTabs(server.id)
      .filter((t) => t.sessionId)
      .map((t) => ({ sessionId: t.sessionId as string, name: t.title, serverId: server.id }));
    live.forEach((t) => { sessionServer.current[t.sessionId] = server.id; });
    if (!live.length) return;
    // Karten-ID, Notizen und Auto-Approve meldet die Seite pro Karte zurück
    // (terminal:restored): mit mehreren Geräten ist "t1..tN" kein Verlass mehr.
    call('restoreSessions', live);
  }, [ready, pageEpoch, tabsHydrated, server, state, call, sheets, scrollbackTick, wsService]);

  // ── Weitere Geräte: mitverbinden und ihre Terminal-Nachrichten empfangen.
  useEffect(() => {
    if (!ready || !server) return;
    const unsubs = peers.filter((p) => p.id !== server.id && p.token).map((p) => {
      const conn = getConnection(p.id);
      conn.connect({ host: p.host, port: p.port, token: p.token as string });
      return conn.addMessageListener(makeHandler(p.id, conn, false));
    });
    return () => unsubs.forEach((u) => u());
  }, [ready, server, peers, makeHandler]);

  // ── … ihre Terminals in die Leiste holen, nach Abrissen neu anhängen, Ping melden.
  //    Unabhängig vom Hauptserver: schläft der Mac, sind die Windows-Terminals trotzdem da.
  useEffect(() => {
    if (!ready || !server || !tabsHydrated) return;
    let n = 0;
    const tick = () => {
      if (!scrollbackReady.current) return;
      // Auch nach einem Verbindungsaufbau (dort beginnt der Server bei „alles live").
      syncAttention();
      n += 1;
      const lat: Record<string, number | null> = {};
      for (const p of peers) {
        if (p.id === server.id) continue;
        const conn = getConnection(p.id);
        const st = conn.state;
        const prev = peerPrevState.current[p.id];
        peerPrevState.current[p.id] = st;
        const r = conn.getRtt?.();
        lat[p.id] = st === 'connected' && typeof r === 'number' && r > 0 ? Math.round(r) : null;
        if (st !== 'connected') continue;
        if (!restoredPeers.current.has(p.id)) {
          restoredPeers.current.add(p.id);
          const live = useTerminalStore.getState().getTabs(p.id)
            .filter((t) => t.sessionId)
            .map((t) => ({ sessionId: t.sessionId as string, name: t.title, serverId: p.id }));
          live.forEach((t) => { sessionServer.current[t.sessionId] = p.id; });
          if (live.length) call('restoreSessions', live);
          conn.send({ type: 'terminal:titles_get' } as never);
          conn.send({ type: 'mac:unlock_status' } as never);
        } else if (prev && prev !== 'connected') {
          // Der Server hängt beim Abriss ab und puffert — ohne Reattach froren die Karten ein.
          call('reattachAll');
        }
        if (prev !== 'connected') {
          // Frisch verbunden (auch nach Server-Neustart): Browser-Bridge neu setzen —
          // der Server startet mit "aus", der Login aus diesem Terminal käme sonst nicht aufs Handy.
          conn.send({ type: 'browserbridge:toggle', payload: { enabled: useSettingsStore.getState().browserBridgeEnabled } } as never);
        }
      }
      // Niemand sieht den Ping, solange die App unsichtbar ist.
      if (n % 3 === 1 && Object.keys(lat).length && AppState.currentState === 'active') call('setServerLatency', lat);
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [ready, server, peers, tabsHydrated, call, syncAttention]);

  /** Verbindung des Servers, zu dem diese Sitzung gehört (sonst der Hauptserver). */
  const connFor = useCallback((sessionId?: string) => {
    // Jede Sitzung über IHR Gerät; ohne Zuordnung das Gerät des Terminals vorne.
    const owner = (sessionId ? sessionServer.current[sessionId] : undefined)
      ?? activeDevRef.current ?? useS2ConnStore.getState().server?.id;
    return owner ? getConnection(owner) : null;
  }, []);

  // ── Diktat läuft über das Gerät, das es kann (caps.dictation — mlx-whisper,
  // also der Mac). Ist es offline, gibt es kein Diktat: das Mikro wird
  // ausgeblendet. Der Text geht trotzdem ins Terminal vorne, egal auf welchem Gerät.
  const dictDev = dictationDeviceId(devices);
  dictDevRef.current = dictDev ?? null;
  speechDevRef.current = speechDeviceId(devices);
  const dictInfo = devInfo(dictDev);
  const dictWs = useMemo(() => (dictDev ? getConnection(dictDev) : null), [dictDev]);
  useEffect(() => {
    if (ready) call('setDictationAvailable', !!dictDev);
  }, [ready, dictDev, call]);
  // Rem Live lives on the device that dictates and speaks (the Mac).
  remLiveRef.current = useRemLive({
    call,
    remDev: dictDev ?? null,
    remConn: dictWs,
    listens: () => !!devicesRef.current.find((d) => d.id === dictDevRef.current)?.caps?.includes('rem-listen'),
    peers: () => devicesRef.current
      .filter((d) => d.online && d.id !== dictDevRef.current)
      .map((d) => ({
        id: d.id,
        name: devInfo(d.id)?.server.name || 'Gerät',
        sessionIds: Object.entries(sessionServer.current).filter(([, owner]) => owner === d.id).map(([sid]) => sid),
      })),
    connOf: (id) => getConnection(id),
  });
  // Android-Diktat-Bubble: streamt selbst (eigener Bedienungshilfe-Dienst) —
  // an genau dieses Gerät.
  const dictHost = dictInfo?.server.host, dictPort = dictInfo?.server.port, dictToken = dictInfo?.token;
  useEffect(() => {
    if (!dictHost || !dictToken || !dictationBubble.available) return;
    // Letzter Wert: früher „KI-Prompt“ — der Server kennt das nicht mehr.
    dictationBubble.configure(dictHost, Number(dictPort), dictToken, false);
  }, [dictHost, dictPort, dictToken]);
  // Rem's bubble outside TMS was tapped (com.tms.terminal://rem): open the room once the page is up.
  // Rem showed a terminal outside TMS (com.tms.terminal://terminal?id=…): jump to it.
  const remLinkRef = useRef(false);
  const termLinkRef = useRef<string | null>(null);
  useEffect(() => {
    const take = (url: string | null) => {
      if (!url) return;
      if (/^com\.tms\.terminal:\/\/rem\b/.test(url)) remLinkRef.current = true;
      const m = /^com\.tms\.terminal:\/\/terminal\?id=([^&]+)/.exec(url);
      if (m) termLinkRef.current = decodeURIComponent(m[1]);
    };
    Linking.getInitialURL().then(take).catch(() => {});
    const sub = Linking.addEventListener('url', ({ url }) => take(url));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!ready) return;
    const t = setInterval(() => {
      if (termLinkRef.current) { const sid = termLinkRef.current; termLinkRef.current = null; call('focusSession', sid); }
      if (!remLinkRef.current) return;
      remLinkRef.current = false;
      call('remCall', 'open', []);
    }, 300);
    return () => clearInterval(t);
  }, [ready, call]);

  const pushBubbleStatus = useCallback(() => {
    if (!ready || !dictationBubble.available) return;
    dictationBubble.status().then((st) => { if (st) call('bubbleStatus', st); });
  }, [ready, call]);
  /** Gebetsruf: nächster Alarm, Methode, Erlaubnisse — vom Handy in die Seite. */
  const pushAdhanStatus = useCallback(async () => {
    if (!ready) return;
    const st = await adhanStatus().catch(() => null);
    if (st) call('setAdhanStatus', { ...st, perms: adhanPermsForPage(st) });
  }, [ready, call]);
  useEffect(() => {
    if (!ready) return;
    const sub = AppState.addEventListener('change', (s2) => { if (s2 === 'active') void pushAdhanStatus(); });
    return () => sub.remove();
  }, [ready, pushAdhanStatus]);
  // ── Einstellungen (settings.js): nur was in Season 2 wirklich wirkt ──
  const prevVer = useRef<{ version: string; downloadUrl: string; size: number } | null>(null);
  const pushSettings = useCallback(() => {
    if (!ready) return;
    const st = useSettingsStore.getState();
    const pv = prevVer.current;
    call('setSettings', {
      browserBridge: st.browserBridgeEnabled,
      persistent: st.persistentConnection,
      appLock: useLockStore.getState().isEnabled,
      lockGrace: st.lockGraceSeconds,
      version: getCurrentVersion(),
      prevVersion: pv ? { version: pv.version.replace(/^v/, ''), size: formatSize(pv.size) } : null,
    });
  }, [ready, call]);
  useEffect(() => {
    if (!ready) return;
    pushSettings();
    // Ändert sich etwas (auch über PinSetup): Seite nachziehen.
    const a = useSettingsStore.subscribe(pushSettings);
    const b = useLockStore.subscribe(pushSettings);
    checkForPreviousVersion().then((pv) => { prevVer.current = pv; pushSettings(); }).catch(() => {});
    return () => { a(); b(); };
  }, [ready, pageEpoch, pushSettings]);
  // „Verbindung im Hintergrund“: der Dienst läuft, solange der Schalter an ist.
  useEffect(() => {
    if (useSettingsStore.getState().persistentConnection) { try { NativeModules.ConnectionService?.start(); } catch {} }
  }, []);

  const dexUsb = useDeXUsbMonitor(ready, call);
  const applySetting = useCallback((key: string, value: unknown) => {
    const st = useSettingsStore.getState();
    switch (key) {
      case 'browserBridge': st.setBrowserBridgeEnabled(!!value); break;
      case 'persistent':
        st.setPersistentConnection(!!value);
        try { if (value) NativeModules.ConnectionService?.start(); else NativeModules.ConnectionService?.stop(); } catch {}
        break;
      case 'lockGrace': st.setLockGrace(Number(value) || 0); break;
      case 'appLock': {
        // Ein/Aus nur mit PIN (Einrichten bzw. alte PIN).
        const on = useLockStore.getState().isEnabled;
        if (!!value !== on) navigation.navigate('PinSetup', { mode: value ? 'setup' : 'disable' });
        pushSettings();
        break;
      }
      default: break;
    }
  }, [navigation, pushSettings]);
  // Switched on but stopped by Android (no rebind until the switch is toggled): say so
  // on every app start / return — otherwise the bubble is just silently gone.
  const warnIfBubbleStopped = useCallback(() => {
    if (!ready || !dictationBubble.available) return;
    dictationBubble.status().then((st) => {
      if (st && st.serviceOn && st.enabled && st.bound === false) {
        call('toast', 'Diktat-Bubble von Android gestoppt — Einstellungen → Diktat-Bubble → Beheben');
      }
    });
  }, [ready, call]);
  // Keep-alive (Wispr-style foreground service): started from the foreground on every
  // app start / return, because Samsung may refuse the start from the background.
  useEffect(() => { dictationBubble.startKeepAlive(); }, []);
  useEffect(() => {
    const t = setTimeout(warnIfBubbleStopped, 2500); // a normal rebind takes ~1 s
    return () => clearTimeout(t);
  }, [warnIfBubbleStopped]);
  useEffect(() => {
    // Back in TMS (e.g. from the accessibility / notification settings): restart the
    // keep-alive if needed and show the new state — again once the service is up.
    let warn: ReturnType<typeof setTimeout> | undefined;
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active') return;
      dictationBubble.startKeepAlive();
      pushBubbleStatus();
      setTimeout(pushBubbleStatus, 1200);
      clearTimeout(warn);
      warn = setTimeout(warnIfBubbleStopped, 2500);
    });
    return () => { sub.remove(); clearTimeout(warn); };
  }, [pushBubbleStatus, warnIfBubbleStopped]);

  // ── Dictation: the page shows the mic states, the recorder lives here.
  const { micState, toggle: toggleMic, cancel: cancelMic } = useDictation({
    wsService: dictWs,
    // Without this the hook returns immediately and nothing is ever recorded.
    sessionId: activeSessionId,
    onText: (text: string) => {
      const card = micCard.current;
      micCard.current = null;
      if (micDiscard.current) { micDiscard.current = false; return; } // abgebrochen
      // Fernzugriff-Diktat geht nicht über TMSBridge (window.TMSRemote sitzt
      // bewusst daneben, siehe bridge.js) — direkt in die Seite injiziert.
      if (card === REMOTE_MIC) {
        webRef.current?.injectJavaScript(
          `window.TMSRemote && window.TMSRemote.input(${JSON.stringify({ t: 'x', s: text })}); true;`
        );
      } else call('dictationResult', card ?? '', text);
    },
    onError: (msg: string) => {
      const card = micCard.current;
      micCard.current = null;
      micDiscard.current = false;
      if (card === REMOTE_MIC) { /* Seite zeigt ohnehin nur den Mikro-Zustand, kein eigener Reset noetig */ }
      else call('dictationResult', card ?? '', '');
      call('toast', msg);
    },
    // Wie Claude: die Worte laufen während der Aufnahme in der Leiste mit, die Spur folgt der Stimme.
    onPartial: (text: string) => { if (micCard.current !== REMOTE_MIC) call('dictationPartial', text); },
    onLevel: (v: number) => { if (micCard.current !== REMOTE_MIC) call('dictationLevel', Math.round(v * 100) / 100); },
  });

  useEffect(() => {
    if (ready && micState === 'processing') call('dictationTranscribing');
  }, [ready, micState, call]);

  // ── Page → app.
  const onMessage = useCallback((event: WebViewMessageEvent) => {
    let msg: { type: string; payload: any };
    try { msg = JSON.parse(event.nativeEvent.data); } catch { return; }
    const { type, payload } = msg;

    if (type === 'bridge:ready') remLiveRef.current?.pageReset();
    if (remLiveRef.current?.onPage(type, payload ?? {})) return;

    if (type === 'bridge:ready') {
      // A native WebView recreation (Fold unfold, Activity relaunch) loads a
      // fresh page while this React component — and `restored` — survives.
      // Without resetting it, the new page never gets its cards back.
      restored.current = false;
      restoredPeers.current.clear();
      peerPrevState.current = {};
      sessionStatus.current = {};
      setReady(true);
      setPageEpoch((n) => n + 1);
      return;
    }

    // Server-Verwaltung muss IMMER gehen — auch ohne aktive Verbindung (der Guard
    // unten würde sie sonst verschlucken). Bearbeiten nutzt den nativen
    // Add-/Bearbeiten-Screen; der Focus-Listener liest danach neu ein.
    if (type === 'server:add') { navigation.navigate('AddServer'); return; }
    if (type === 'server:menu') {
      const menuId = payload?.id;
      (async () => {
        const list = await storageService.getServers().catch(() => []);
        const target = list.find((x) => x.id === menuId);
        if (!target) return;
        setServerSheet({
          title: target.name,
          subtitle: `${target.host}:${target.port}`,
          options: [
            { label: 'Bearbeiten', icon: 'edit-2', onPress: () => navigation.navigate('AddServer', { server: target as any }) },
            {
              label: 'Server löschen', icon: 'trash-2', destructive: true,
              // Zweite Bestätigung, weil Löschen nicht rückgängig ist.
              onPress: () => Alert.alert(`„${target.name}" löschen?`, `${target.host}:${target.port}`, [
                { text: 'Abbrechen', style: 'cancel' },
                { text: 'Löschen', style: 'destructive', onPress: () => { void deleteServerNow(target.id); } },
              ]),
            },
          ],
        });
      })();
      return;
    }

    // Der Fernzugriff-Knopf kann auf einer Karte stehen, die pushServers() über
    // ihre eigene Gesundheitsabfrage bereits als "online" markiert hat, obwohl
    // hier unten noch keine Verbindung steht (z. B. direkt nach Kaltstart,
    // server === null). Ohne diesen Hinweis drückt man ihn und es passiert
    // sichtbar nichts. Nur dieser eine Fall — die allgemeine Wächterzeile
    // darunter bleibt für alle anderen Nachrichten unverändert.
    // Beenden (⋮-Menü) braucht keine Terminal-Verbindung: die Seite spricht
    // den Rechner direkt an, hier werden nur die Zugangsdaten nachgeschlagen.
    if (type === 'remote:open' && !payload?.closing && (!wsService || !server)) {
      call('toast', 'Erst mit dem Server verbinden, dann Fernzugriff öffnen');
      return;
    }

    // ── Updates. Brauchen keinen Server: GitHub ist auch erreichbar, wenn die
    //    TMS-Verbindung gerade weg ist. Vor dem Guard, sonst wäre der Knopf
    //    ausgerechnet dann tot, wenn man ihn braucht.
    if (type === 'update:download') { void startUpdDownload(); return; }
    if (type === 'update:install') {
      const f = upd.current.file;
      if (f) void openInstaller(f);
      else void startUpdDownload();
      return;
    }
    if (type === 'update:check') {
      call('toast', 'Suche nach Updates …');
      void runUpdCheck(true);
      return;
    }

    // ── Gebetszeiten. Brauchen keinen Server: Standort, Zeiten und Alarme sind
    //    alle lokal. Sie stehen deshalb VOR dem Guard unten — dahinter waeren
    //    sie ohne Verbindung stillschweigend weg, und genau das war der Grund,
    //    warum das neue Layout nie einen Adan klingeln liess, obwohl der
    //    Bildschirm die richtigen Zeiten anzeigte.
    switch (type) {
      case 'adhan:toggle': {
        void (async () => {
          await setAdhanEnabled(!!payload.enabled);
          // Sofort neu planen: der Nutzer will nach dem Schalter keine Minute
          // auf einen Alarm warten, der erst beim naechsten App-Start kaeme.
          await refreshAdhanSchedule('v2-toggle');
          call('setAdhanSettings', await readAdhanSettings());
          void pushAdhanStatus();
        })();
        return;
      }
      case 'adhan:wecker': {
        void (async () => {
          await setFajrWecker(!!payload.enabled);
          await refreshAdhanSchedule('v2-wecker');
          call('setAdhanSettings', await readAdhanSettings());
          void pushAdhanStatus();
        })();
        return;
      }
      case 'adhan:reciter': {
        void (async () => {
          await setSelectedAdhan(String(payload.id ?? 'mishary'));
          await refreshAdhanSchedule('v2-reciter'); // das Handy spielt ihn selbst ab
          call('setAdhanSettings', await readAdhanSettings());
          call('toast', 'Rezitateur gespeichert');
        })();
        return;
      }
      case 'adhan:method': {
        void (async () => {
          const m = Number(payload.method);
          if (!Number.isFinite(m)) return;
          usePrayerStore.getState().setMethod(m);
          // useSheetBridges laeuft ueber den Store mit und laedt neu.
          call('toast', `Berechnung: ${prayerMethodName(m)}`);
        })();
        return;
      }
      case 'adhan:location': {
        void (async () => {
          const store = usePrayerStore.getState();
          if (payload.clear) {
            store.setLocation(null);
            call('toast', 'Ort zurückgesetzt — wieder GPS');
          } else {
            const lat = Number(payload.lat);
            const lon = Number(payload.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
            store.setLocation({
              latitude: lat,
              longitude: lon,
              label: String(payload.label || `${lat.toFixed(2)} / ${lon.toFixed(2)}`),
            });
            call('toast', 'Ort gespeichert');
          }
          // Die Zeiten kommen ueber den Store zurueck; die Alarme sofort neu.
          await refreshAdhanSchedule('location-change');
          void pushAdhanStatus();
        })();
        return;
      }
      case 'adhan:preview': {
        if (payload.on === false) void stopAdhan();
        else void previewAdhan(String(payload.id ?? 'mishary'));
        return;
      }
      case 'adhan:test': {
        void (async () => {
          const times = prayerTimesRef.current;
          const next = times ? getNextPrayer(times) : null;
          const info = next ? PRAYER_NAMES[next.name] : null;
          await scheduleTestAdhan(
            info?.de ?? 'Asr',
            next?.time ?? '15:30',
            info?.ar ?? 'العصر',
            10,
            false,
          );
          call('toast', 'Azān kommt in 10 Sekunden');
        })();
        return;
      }
      case 'adhan:perms': {
        void (async () => {
          const which = String(payload.which ?? '');
          if (which === 'backgroundLocation') {
            // Erst Standort überhaupt, dann „Immer erlauben“ (Android öffnet dafür die Einstellung).
            const fg = await ExpoLocation.requestForegroundPermissionsAsync().catch(() => null);
            if (fg?.status === 'granted') await ExpoLocation.requestBackgroundPermissionsAsync().catch(() => null);
          } else if (which === 'notifications') {
            const cur = await Notifications.getPermissionsAsync();
            if (!cur.granted && cur.canAskAgain) await Notifications.requestPermissionsAsync();
            else await openAdhanPermission('notifications');
          } else if (which === 'battery') {
            await openAdhanPermission('battery');
            call('toast', 'TMS suchen → „Nicht eingeschränkt“ / „Nicht optimieren“');
          } else if (which === 'exact' && !adhanNativeAvailable) {
            await requestExactAlarmPermission();
          } else {
            await openAdhanPermission(which);
          }
          // Zurück in der App: AppState → active zieht den Stand nach (pushAdhanStatus).
          setTimeout(() => { void pushAdhanStatus(); }, 800);
        })();
        return;
      }
    }

    // ── Einstellungen: brauchen keinen Server ──
    if (type === 'nav:screen' && payload?.screen === 'settings') { pushSettings(); pushBubbleStatus(); pushCloudAccounts(); void pushAdhanStatus(); }
    if (type === 'settings:set') { applySetting(String(payload?.key ?? ''), payload?.value); return; }
    // ── Wörterbuch: die Seite spricht mit dem Rechner, der diktiert — wir reichen nur durch ──
    if (type === 'dict:get' || type === 'dict:add' || type === 'dict:update' || type === 'dict:remove') {
      const dev = dictDevRef.current;
      dictRelay().ask(type, payload ?? {}, dev, (msg) => (dev ? getConnection(dev).send(msg as never) : false));
      return;
    }
    if (type === 'bubble:snooze') { dictationBubble.snooze(); setTimeout(pushBubbleStatus, 300); return; }
    if (type === 'lock:pin') { navigation.navigate('PinSetup', { mode: 'change' }); return; }
    if (type === 'lock:now') {
      const l = useLockStore.getState();
      if (l.isEnabled) l.lock(); else call('toast', 'Die App-Sperre ist aus');
      return;
    }
    if (type === 'update:previous') {
      void (async () => {
        const pv = prevVer.current ?? await checkForPreviousVersion().catch(() => null);
        if (!pv) { call('toast', 'Keine vorherige Version gefunden'); return; }
        Alert.alert('Version wiederherstellen', `Wirklich auf ${pv.version} zurücksetzen?\n\nDie APK (${formatSize(pv.size)}) wird heruntergeladen und installiert.`, [
          { text: 'Abbrechen', style: 'cancel' },
          { text: 'Wiederherstellen', onPress: () => { void downloadAndInstall(pv.downloadUrl); } },
        ]);
      })();
      return;
    }
    if (type === 'app:wipe') {
      void (async () => {
        await AsyncStorage.clear();
        await clearDurableStorage();
        Alert.alert('Alles gelöscht', 'Bitte die App jetzt schließen und neu öffnen.');
      })();
      return;
    }

    // ── Samsung DeX USB-C Monitor & Host-Steuerung (läuft vor dem Server-Guard,
    //    damit Fold 7 ↔ iPad auch komplett offline ohne PC-Server funktioniert).
    switch (type) {
      case 'dex:openTether':
        void dexUsb.openTetherSettings();
        return;
      case 'dex:startEngine':
        void dexUsb.startHostEngine();
        return;
      case 'dex:manualStop':
        dexUsb.notifyManualStop();
        return;
    }

    // Kein Hauptserver: Standard-Gerät ist das des Terminals vorne.
    const anchorId = activeDevRef.current ?? server?.id ?? '';
    const ws = anchorId ? getConnection(anchorId) : wsService;
    if (!ws || !anchorId) return;
    if (sheets.handle(type, payload)) return;
    // Fernzugriff → Dateien: der Explorer folgt dann dem Fernzugriff-Gerät.
    if (type === 'files:openOn' && payload?.id) setFilesSrvId(String(payload.id));
    if (fileExplorer.handle(type, payload)) return;

    switch (type) {
      case 'terminal:create': {
        // Neues Terminal auf dem gewählten Gerät (Insel "+"), sonst auf dem Hauptserver.
        const wanted = payload.serverId as string | undefined;
        const createOn = wanted && devicesRef.current.some((d) => d.id === wanted) ? wanted : anchorId;
        pendingFor(createOn).push({ cardId: payload.cardId, name: payload.name });
        // Mit den echten Maßen der Karte, nicht mit 80x24: sonst muss die Shell
        // beim ersten Resize alles neu zeichnen — und genau das erzeugt die
        // doppelten und zerrissenen Zeilen.
        getConnection(createOn).send({
          type: 'terminal:create',
          payload: { cols: payload.cols || 80, rows: payload.rows || 24 },
        });
        break;
      }

      // Ein anderes Terminal ist nach vorne gekommen (Tipp in der Leiste, Wischen …).
      // Was die Seite gerade zeigt — der Server taktet die Ausgabe danach.
      case 'reader:speak': {
        const parts = Array.isArray(payload?.parts) ? (payload.parts as unknown[]).filter((x): x is string => typeof x === 'string') : [];
        const german = !!payload?.german;
        stopRem(true);
        phoneSpeech.stop();
        if (!parts.length) { call('readerSpeech', { done: true }); break; }
        const dev = speechDevRef.current;
        const conn = dev ? getConnection(dev) : null;
        if (!dev || !conn) { speakOnPhone(parts, german); break; } // kein Gerät mit der Stimme: das Handy spricht
        const reqId = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const run = startRemVoice({
          reqId,
          onPart: (index) => call('readerSpeech', { index }),
          onPlayed: (seq) => {
            if (rem.current?.run.reqId === reqId) rem.current.heard = true;
            conn.send({ type: 'speech:played', payload: { reqId, seq } } as never);
          },
          onDone: () => { if (rem.current?.run.reqId === reqId) rem.current = null; call('readerSpeech', { done: true }); },
          onError: () => remFailed(reqId),
        });
        // Kommt das erste Stück nicht (Modell lädt sonst in ~3 s), übernimmt das Handy.
        rem.current = { run, dev, parts, german, heard: false, watchdog: setTimeout(() => remFailed(reqId), 20_000) };
        conn.send({ type: 'speech:speak', payload: { reqId, parts } } as never);
        break;
      }
      case 'reader:speakStop':
        stopRem(true);
        phoneSpeech.stop();
        break;

      case 'reader:get':
        // Lesemodus: die letzten Antworten der Sitzung — vom Gerät, auf dem sie läuft.
        if (payload?.sessionId) connFor(payload.sessionId)?.send({ type: 'reader:get', sessionId: payload.sessionId } as never);
        break;

      case 'reader:file':
        // Verlauf & Änderungen: alle Zeilen einer Datei eines Diffs.
        if (payload?.sessionId) {
          connFor(payload.sessionId)?.send({ type: 'reader:file', sessionId: payload.sessionId, payload: { ref: String(payload.ref ?? ''), path: String(payload.path ?? '') } } as never);
        }
        break;

      case 'term:focus': {
        const f = payload?.focus;
        focusRef.current = typeof f === 'string' ? f : null;
        latencyVisibleRef.current = !!payload?.latency;
        syncAttention();
        break;
      }

      case 'term:active': {
        const sid = (payload?.sessionId as string | null) || null;
        activeSidRef.current = sid;
        setActiveSid(sid);
        recomputeActive();
        setFilesSrvId(null); // Dateien folgen wieder dem Terminal vorne
        break;
      }

      // Die Seite hat eine gespeicherte Sitzung wieder auf eine Karte gelegt.
      case 'terminal:restored': {
        if (!payload?.cardId || !payload?.sessionId) break;
        sheets.pushNotes(payload.cardId);
        const restoredOn = useAutoApproveStore.getState().enabled[payload.sessionId] ?? true;
        call('setAutoApprove', payload.cardId, restoredOn);
        // ... und dem SERVER sagen. `setAutoApprove` setzt nur den Schalter in der
        // Seite. Nach einem Server-Neustart erfuhr er den Wert sonst nie: das
        // Terminal kam zurueck, die App zeigte "an", der Server drueckte nichts.
        connFor(payload.sessionId)?.send({ type: 'client:set_auto_approve', sessionId: payload.sessionId, payload: { enabled: restoredOn } } as never);
        break;
      }

      case 'terminal:attach': {
        // `?? 80` would let a 0 through — the server rejects that and the
        // terminal would never receive a single byte.
        // `fresh`: leeres Seiten-Terminal (Kaltstart) → Server schickt Vollbild.
        const attach = { cols: payload.cols || 80, rows: payload.rows || 24, fresh: payload.fresh === true };
        lastAttach.current[payload.sessionId] = { payload: attach, tries: 0 };
        connFor(payload.sessionId)?.send({ type: 'terminal:reattach', sessionId: payload.sessionId, payload: attach });
        break;
      }

      case 'terminal:input':
        useAutoApproveStore.getState().markTyping(payload.sessionId);
        connFor(payload.sessionId)?.send({ type: 'terminal:input', sessionId: payload.sessionId, payload: { data: payload.data } });
        break;

      case 'terminal:resize':
        connFor(payload.sessionId)?.send({
          type: 'terminal:resize',
          sessionId: payload.sessionId,
          payload: { cols: payload.cols, rows: payload.rows },
        });
        break;

      case 'terminal:close':
        if (payload.sessionId) connFor(payload.sessionId)?.send({ type: 'terminal:close', sessionId: payload.sessionId });
        break;

      case 'autoapprove:set':
        if (payload.sessionId) {
          const on = !!payload.enabled;
          useAutoApproveStore.getState().setEnabled(payload.sessionId, on);
          // ENTSCHEIDEND: der Server führt Auto-Approve aus, nicht wir. Er kennt
          // die Prompt-Varianten ([y/N] braucht 'y', nicht Enter!), blockt bei
          // ungesendetem Text und läuft auch, wenn die App im Hintergrund ist.
          // Ohne diese Zeile war der Schalter reine Dekoration.
          connFor(payload.sessionId)?.send({ type: 'client:set_auto_approve', sessionId: payload.sessionId, payload: { enabled: on } });
        }
        break;

      case 'mic:start': {
        // Fernzugriff-Diktat (window.TMSRemote.dictate() in bridge.js) schickt
        // { target: 'remote' } statt einer cardId — der erkannte Text geht dann
        // an die Seite zurueck statt in ein Terminal.
        const wantsTarget = payload?.target === 'remote' ? REMOTE_MIC : payload.cardId;
        // Es gibt nur EINEN Aufnehmer — toggleMic() ist ein echter Umschalter,
        // kein "start". Laeuft schon eine Aufnahme (recording ODER processing,
        // also auch waehrend des Hochladens) fuer ein ANDERES Ziel, wuerde
        // toggleMic() sie stoppen, aber micCard.current stuende hier drunter
        // schon auf dem NEUEN Ziel — der transkribierte Text landete beim
        // falschen Empfaenger (im schlimmsten Fall als Tastatureingabe auf
        // dem PC). Darum abweisen statt umschalten.
        //
        // I14: die Fernzugriffs-Tastatur hat nur einen Mikrofon-Knopf, der
        // IMMER mic:start schickt (kein eigenes mic:stop) — ohne diese
        // Unterscheidung machte der obige Wächter jeden zweiten Druck zu
        // einer bloßen "läuft schon"-Meldung, mit keinem Weg, die eigene
        // Aufnahme wieder zu beenden. Ein zweiter Druck auf denselben Knopf
        // ist also "stop", nicht "start" — nur ein wirklich anderes Ziel
        // (z.B. ein Terminal-Mikro waehrend des Fernzugriffs-Diktats) wird
        // weiterhin abgewiesen.
        if (micState !== 'idle') {
          if (micCard.current === wantsTarget) { toggleMic(); break; } // stop -> upload -> Whisper
          call('toast', 'Es läuft schon eine Aufnahme');
          break;
        }
        micCard.current = wantsTarget;
        micDiscard.current = false;
        toggleMic(); // start
        break;
      }

      case 'mic:stop':
        // The bar shows "Transkribiere…" until onText lands.
        toggleMic(); // stop -> upload -> Whisper
        break;

      case 'bubble:status':
        pushBubbleStatus();
        break;
      case 'bubble:open':
        dictationBubble.openSettings();
        break;
      case 'bubble:toggle':
        dictationBubble.setEnabled(payload?.enabled === true);
        pushBubbleStatus();
        break;
      case 'bubble:wake':
        dictationBubble.wake();
        pushBubbleStatus();
        break;
      case 'bubble:rem':
        // Settings › Diktat › Bubble: "Rem überall" / "Meldungen vorlesen".
        if (payload?.key === 'remEverywhere') dictationBubble.setRemEverywhere(payload?.value === true);
        else if (payload?.key === 'remAnnounce') dictationBubble.setRemAnnounce(payload?.value === true);
        setTimeout(pushBubbleStatus, 300);
        break;
      case 'bubble:copytrace':
        void dictationBubble.copyTrace().then((n) => {
          call('toast', n === null ? 'Protokoll nicht verfügbar' : `Protokoll kopiert (${n} Einträge) — jetzt im Chat einfügen`);
        });
        break;
      case 'bubble:keepalive':
        dictationBubble.startKeepAlive();
        setTimeout(pushBubbleStatus, 1200); // the service reports running once it is foreground
        break;
      case 'bubble:notify':
        void (async () => {
          const cur = await Notifications.getPermissionsAsync();
          let granted = cur.granted;
          if (!granted && cur.canAskAgain) granted = (await Notifications.requestPermissionsAsync()).granted;
          dictationBubble.startKeepAlive(); // re-post the notification now that it may show
          const st = await dictationBubble.status();
          if (!granted || (st && st.notifications === false)) dictationBubble.openNotificationSettings();
          setTimeout(pushBubbleStatus, 800);
        })();
        break;

      case 'mic:cancel':
        // ✕ — recording OR still transcribing: throw it away and free the mic
        // right now. (Before, ✕ during "Transkribiere…" only set a discard
        // flag; the mic stayed locked until the server answered or timed out.)
        micCard.current = null;
        micDiscard.current = false;
        cancelMic();
        break;

      case 'clipboard:write':
        // In der App kopiert: aufs Handy, in den Verlauf und aufs Gerät vorne.
        clipSynced.current = payload.text ?? '';
        Clipboard.setStringAsync(payload.text ?? '').then(() => call('toast', 'Kopiert'));
        if (payload.text) {
          clipStore.add({ text: payload.text, src: 'phone', at: Date.now() });
          ws.send({ type: 'clipboard:push', payload: { text: payload.text } } as never);
        }
        break;

      case 'clipboard:open':
        // Android lässt Apps die Zwischenablage nur im Vordergrund lesen — also
        // hier, beim Öffnen des Verlaufs: was zuletzt in einer anderen App am
        // Handy kopiert wurde, kommt jetzt dazu.
        void clipStore.load().then(() => Clipboard.getStringAsync()).then((t) => {
          if (t && t.trim() && t !== clipSynced.current) {
            clipSynced.current = t;
            clipStore.add({ text: t, src: 'phone', at: Date.now() });
          }
        }).catch(() => {}).finally(() => call('setClips', clipStore.get()));
        break;

      case 'clipboard:use': {
        // Eintrag gewählt: aufs Handy und aufs Gerät des Terminals vorne.
        const text = String(payload.text ?? clipStore.get().find((c) => c.id === payload.id)?.text ?? '');
        if (!text) break;
        clipSynced.current = text;
        Clipboard.setStringAsync(text).catch(() => {});
        clipStore.add({ text, src: clipStore.get().find((c) => c.text === text)?.src ?? 'phone', at: Date.now() });
        ws.send({ type: 'clipboard:push', payload: { text } } as never);
        break;
      }

      case 'clipboard:pin':
        if (payload.id) clipStore.pin(String(payload.id));
        break;

      case 'clipboard:delete':
        if (payload.id) clipStore.remove(String(payload.id));
        break;

      case 'clipboard:clear':
        clipStore.clear();
        break;

      case 'cloud:open':
        loadCloudDetail(payload.projectId);
        break;

      case 'cloud:connect':
        cloudConnect(payload.provider, payload.token);
        break;

      case 'cloud:disconnect':
        cloudDisconnect(payload.provider);
        break;

      case 'cloud:revealKey':
        cloudReveal(payload.provider);
        break;

      case 'cloud:org:update':
        useCloudOrgStore.getState().setOrg(payload.org);
        break;

      case 'cloud:copyKey': {
        const key = useCloudAuthStore.getState().tokens[payload.provider as CloudPlatform];
        if (key) Clipboard.setStringAsync(key).then(() => call('toast', 'Key kopiert'));
        break;
      }

      case 'cloud:openTokenPage': {
        // Öffnet die API-Key-Seite des Anbieters im geteilten Login-Tab, damit
        // der Nutzer den Key direkt erstellen kann (statt im Dashboard zu suchen).
        const url = CLOUD_TOKEN_URL[payload.provider];
        if (url) WebBrowser.openBrowserAsync(url).catch(() => {});
        break;
      }

      case 'nav:screen':
        if (payload.screen === 'cloud') { pushCloudOrg(); pushCloudAccounts(); loadCloud(); }
        break;

      case 'browser:sync':
        // Ein reines { visible: false } (Bildschirmwechsel, offenes Sheet) darf
        // Tab, Adresse und Rechteck NICHT vergessen — sonst hängt der WebView
        // aus und die Seite lädt beim Zurückkommen komplett neu.
        setBrowser((b) => ({
          visible: !!payload.visible,
          onScreen: !!payload.onBrowserScreen,
          tabId: payload.tabId ?? (payload.rect ? null : b.tabId),
          url: payload.url ?? (payload.rect ? '' : b.url),
          rect: payload.rect ?? b.rect,
        }));
        break;

      case 'browser:closeTab':
        setBrowser((b) => (b.tabId === payload.tabId ? { ...b, visible: false, tabId: null } : b));
        break;

      // Diese beiden Befehle wurden bisher ins Leere geschickt: die Seite postete
      // sie, hier gab es keinen Fall dafür. "Hart neu laden" tat also NICHTS (und
      // meldete trotzdem Erfolg), und "Cache leeren" hat den nativen WebView nie
      // erreicht — es setzte nur Attrappen-Flags im Entwurf zurück.
      case 'browser:reload':
        browserRef.current?.reload();
        break;

      case 'browser:clearCache':
        browserRef.current?.clearCache();
        break;

      // Zurück/vor steuern die ECHTE WebView-Historie (Link-Klicks inklusive),
      // nicht die Deck-Attrappe — sonst blieben die Knöpfe bei jeder Navigation
      // innerhalb einer Seite wirkungslos.
      case 'browser:back':
        browserRef.current?.goBack();
        break;

      case 'browser:forward':
        browserRef.current?.goForward();
        break;

      case 'terminal:rename': {
        // Über die sessionId suchen, nicht über die Karten-ID: die vergibt die
        // Seite bei jedem Laden neu (t1, t2, …), während der Reiter im Store
        // seine ID vom Anlegen behält. Nach einem Wiederherstellen zeigten
        // beide auf verschiedene Terminals, und die Beschriftung landete auf
        // dem falschen. Die Karten-ID bleibt nur als Rückfall für eine noch
        // nicht gebundene, brandneue Karte.
        if (payload.field !== 'name' || !payload.value) break;
        const renameSrv = (payload.sessionId && sessionServer.current[payload.sessionId]) || anchorId;
        const tabs = useTerminalStore.getState().getTabs(renameSrv);
        const tab = payload.sessionId ? tabs.find((t) => t.sessionId === payload.sessionId) : undefined;
        if (tab) {
          // Nur eine ECHTE Aenderung zaehlt. Die Seite meldet beim Wiederherstellen
          // jede Karte mit ihrem gespeicherten Namen als "umbenannt" — das darf
          // einen neueren Titel auf dem Server (z. B. vom anderen Geraet) nicht
          // mit dem alten lokalen ueberschreiben.
          if (tab.title === payload.value) break;
          useTerminalStore.getState().updateTab(renameSrv, tab.id, { title: payload.value, customTitle: true });
          // Dauerhaft auf dem Server — ueberlebt Neuinstallation, gilt auf jedem Geraet.
          connFor(payload.sessionId)?.send({ type: 'terminal:rename', sessionId: payload.sessionId, payload: { title: payload.value } } as never);
        } else {
          // Karte noch ohne Sitzung (gerade angelegt): der Name gehoert an die
          // WARTENDE Karte, nicht an einen gespeicherten Reiter, der zufaellig
          // dieselbe Karten-Nummer von einem frueheren App-Start traegt.
          const allPending = ([] as Array<{ cardId: string; name?: string; custom?: boolean }>).concat(...Object.values(pendingCards.current));
          const waiting = allPending.find((p) => p.cardId === payload.cardId);
          if (waiting) { waiting.name = payload.value; waiting.custom = true; }
        }
        break;
      }

      // Auf eine Server-Karte getippt: die WebSocket-Verbindung auf DIESEN Server
      // umschalten. Season 2 verband sich bisher fest mit dem ersten gespeicherten
      // Server; ein zweiter (z. B. Windows) war nie erreichbar.
      case 'server:switch': {
        // Bund: es gibt nichts umzuschalten — alle Geräte sind verbunden.
        call('goToTerminals');
        break;
      }

      // Fernzugriff-Knopf auf einer Geraetekarte angetippt: die Seite baut ihre
      // eigene Bildverbindung zum Server auf (siehe window.TMSRemote in bridge.js)
      // — wir reichen nur Host/Port/Token durch, Bilddaten sieht React Native nie.
      // Ton vom Rechner läuft (Fernzugriff mit Ton): nur dann das Handy wach halten.
      case 'remote:sound': {
        try { NativeModules.ConnectionService?.setKeepAwake?.(!!payload?.on); } catch {}
        break;
      }

      case 'remote:open': {
        const targetId = payload.id as string;
        (async () => {
          let host: string, port: number, name: string, tok: string | null;
          if (server && targetId === server.id) {
            ({ host, port, name } = server);
            tok = token;
          } else {
            const servers = await storageService.getServers().catch(() => []);
            const target = servers.find((x) => x.id === targetId);
            if (!target) return;
            ({ host, port, name } = target);
            tok = target.token ?? (await getToken(target.id)) ?? null;
          }
          if (!tok) {
            call('toast', `Für „${name}" fehlt die Anmeldung — Gerät lange drücken, „Bearbeiten“, Passwort neu eingeben`);
            return;
          }
          call('setRemoteTarget', { id: targetId, host, port, token: tok });
        })();
        break;
      }

      case 'biometric:unlock': {
        const mode: 'remote' | 'sudo' = payload?.mode === 'sudo' ? 'sudo' : 'remote';
        const targetSid = (payload?.sessionId as string | undefined) || activeSidRef.current || activeSessionId;
        // sudo gehört zum Gerät des Terminals, Entsperren zum Gerät im Fernzugriff.
        const unlockOn = mode === 'sudo'
          ? ((targetSid && sessionServer.current[targetSid]) || anchorId)
          : ((payload?.serverId as string | undefined) || anchorId);
        if (macUnlock.current[unlockOn]?.supported === false) {
          call('toast', 'Fingerabdruck-Bestätigung gibt es nur auf dem Mac');
          break;
        }
        void (async () => {
          try {
            const hasHw = await LocalAuthentication.hasHardwareAsync();
            const isEnrolled = await LocalAuthentication.isEnrolledAsync();
            if (!hasHw || !isEnrolled) {
              call('toast', 'Kein Fingerabdruck / Biometrie auf dem Handy eingerichtet');
              return;
            }
            const auth = await LocalAuthentication.authenticateAsync({
              promptMessage: mode === 'sudo' ? 'Terminal-Passwort mit Fingerabdruck bestätigen' : 'Mac mit Fingerabdruck entsperren',
              cancelLabel: 'Abbrechen',
              disableDeviceFallback: false,
            });
            if (!auth.success) return;

            if (!macUnlock.current[unlockOn]?.configured) {
              setMacPasswordInput('');
              setMacPasswordModal({ visible: true, mode, sessionId: targetSid, serverId: unlockOn });
              return;
            }
            getConnection(unlockOn).send({
              type: 'mac:biometric_unlock',
              payload: { mode, sessionId: targetSid },
            } as never);
          } catch {
            call('toast', 'Biometrie-Fehler');
          }
        })();
        break;
      }

      // Die Seite hat nichts mehr zum Zurückgehen. Beenden wird trotzdem nicht
      // einfach durchgewinkt: erst der zweite Druck innerhalb von zwei Sekunden.
      case 'nav:exit':
        if (Date.now() - lastBackAt.current < 2000) BackHandler.exitApp();
        else {
          lastBackAt.current = Date.now();
          call('toast', 'Nochmal zurück zum Beenden');
        }
        break;
    }
  }, [wsService, server, token, activeSessionId, micState, toggleMic, cancelMic, pushBubbleStatus, call, navigation, setServer, loadCloud, loadCloudDetail, cloudConnect, cloudDisconnect, cloudReveal, pushCloudAccounts, pushCloudOrg, sheets, fileExplorer, deleteServerNow, connFor, startUpdDownload, openInstaller, runUpdCheck, pushSettings, applySetting, pushAdhanStatus]);

  // Android-Zurück (Geste wie Taste) gehört uns, nicht dem System: sonst
  // schließt ein Wisch aus dem Browser heraus die ganze App. Was „zurück"
  // bedeutet, entscheidet die Seite (offenes Sheet? Insel? vorheriger
  // Bildschirm?) — siehe TMSBridge.handleBack im Bridge.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      call('handleBack');
      return true; // immer abgefangen — beendet wird nur über nav:exit
    });
    return () => sub.remove();
  }, [call]);

  return (
    <View style={[styles.root, dexUsb.dexActive
      // DeX monitor: edge to edge, so the stage gets the iPad's real 4:3 and no side bars.
      ? { paddingTop: 0, paddingBottom: 0 }
      : { paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, iosKeyboard) }]}>
      {Platform.OS === 'ios' ? <StatusBar hidden={dexUsb.dexActive} animated /> : null}
      <WebView
        ref={webRef}
        // Fehlersuche am echten Gerät: nur über ein per Kopplungscode
        // freigegebenes ADB erreichbar. Ohne das ließ sich das Flackern am Fold
        // nicht untersuchen — der Emulator zeichnet anders als das Gerät.
        webviewDebuggingEnabled
        // https, nicht http: WebCodecs (VideoDecoder) gibt es nur in einem
        // "sicheren Kontext". Unter http://tms.local fehlte er — der Fernzugriff
        // bekam Bilder, konnte sie aber nicht dekodieren ("Dieses Geraet kann den
        // Bildstrom nicht anzeigen"). Nachgewiesen im selben Chrome: http://tms.local
        // → VideoDecoder undefined, https://tms.local → vorhanden.
        // iOS: WKWebView has no mixedContentMode, so from https:// every ws:// (Fernzugriff, DeX
        // cable monitor on ws://127.0.0.1) was blocked — black screen. http://localhost is still a
        // secure context (VideoDecoder present) and, being http itself, has no mixed content.
        source={{ html: LIQUID_DECK_HTML, baseUrl: Platform.OS === 'ios' ? 'http://localhost' : 'https://tms.local' }}
        // Der Server spricht bewusst ws:// und http:// (Tailscale verschluesselt).
        // Von einer https-Seite aus ist das "gemischter Inhalt" und ohne diese
        // Freigabe blockiert — der Fernzugriff baute seine Verbindung nicht auf.
        mixedContentMode="always"
        originWhitelist={['*']}
        injectedJavaScriptBeforeContentLoaded={`window.TMS_PLATFORM=${JSON.stringify(Platform.OS)};${Platform.OS === 'ios' ? IOS_PAGE_FIXES : ''}true;`}
        // iOS: the page lays itself out inside the safe area we pad — no second inset from WebKit.
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        javaScriptEnabled
        domStorageEnabled
        // Android skaliert WebView-Text sonst mit der System-Schriftgröße —
        // die Spalten-Vermessung und die echte Textbreite laufen dann
        // auseinander (Terminal-Schrift regelt der In-App-Slider).
        textZoom={100}
        onMessage={onMessage}
        keyboardDisplayRequiresUserAction={false}
        // Fernzugriff "Ton aufs Handy": Web Audio darf ohne vorherige
        // Berührung spielen — sonst blieb der Ton bis zum ersten Tipp stumm.
        mediaPlaybackRequiresUserAction={false}
        hideKeyboardAccessoryView
        // The page brings its own scrolling, gestures and pull-to-spotlight.
        scrollEnabled={false}
        overScrollMode="never"
        bounces={false}
        setSupportMultipleWindows={false}
        style={styles.web}
      />
      <NativeBrowserLayer
        ref={browserRef}
        visible={browser.visible}
        onScreen={browser.onScreen}
        tabId={browser.tabId}
        url={browser.url}
        rect={browser.rect}
        serverHost={server?.host}
        onNav={(tabId, title, url, canGoBack, canGoForward) =>
          call('browserTitle', tabId, title, url, canGoBack, canGoForward)}
        onLoopbackCallback={(loopbackUrl) =>
          getConnection(pendingLoginSrv.current ?? activeDevRef.current ?? server?.id ?? '').send({ type: 'browserbridge:callback', payload: { url: loopbackUrl, sessionId: pendingLoginSessionId.current ?? '' } } as never)}
      />
      {/* Onboarding / rescue: the Liquid page has no server picker, so with no
          saved server there was NO way to add one — the app looked dead. This
          native overlay guarantees an add path independent of the WebView. */}
      {checkedServers && !server && (
        <View style={styles.onboard}>
          <Text style={styles.onboardTitle}>Kein Server verbunden</Text>
          <Text style={styles.onboardSub}>
            Füge deinen PC hinzu, um Liquid zu nutzen.
          </Text>
          <Pressable
            style={styles.onboardBtn}
            onPress={() => navigation.navigate('AddServer')}
            accessibilityRole="button"
          >
            <Text style={styles.onboardBtnText}>+ Server hinzufügen</Text>
          </Pressable>
        </View>
      )}
      {/* Long-Press-Aktions-Sheet der Server-Karten (Bearbeiten + Löschen). */}
      <ActionSheet
        visible={!!serverSheet}
        title={serverSheet?.title}
        subtitle={serverSheet?.subtitle}
        options={serverSheet?.options ?? []}
        onClose={() => setServerSheet(null)}
      />
      {/* Einmalige Einrichtung für Mac-Touch-ID-Relay (speichert im macOS-Schlüsselbund). */}
      <Modal
        visible={!!macPasswordModal?.visible}
        transparent
        animationType="fade"
        onRequestClose={() => setMacPasswordModal(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>🔓 Mac-Fingerabdruck einrichten</Text>
            <Text style={styles.modalSub}>
              Einmalig dein Mac-Passwort eingeben. Es wird verschlüsselt im macOS-Schlüsselbund auf deinem Mac gespeichert — danach reicht dein Handy-Fingerabdruck zum Entsperren und für Passwort-Dialoge.
            </Text>
            <TextInput
              style={styles.modalInput}
              placeholder="Mac-Passwort"
              placeholderTextColor="#6B7280"
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              value={macPasswordInput}
              onChangeText={setMacPasswordInput}
            />
            <View style={styles.modalRow}>
              <Pressable
                style={[styles.modalBtn, styles.modalBtnCancel]}
                onPress={() => { setMacPasswordInput(''); setMacPasswordModal(null); }}
              >
                <Text style={styles.modalBtnCancelText}>Abbrechen</Text>
              </Pressable>
              <Pressable
                style={[styles.modalBtn, styles.modalBtnConfirm]}
                onPress={() => {
                  const pw = macPasswordInput;
                  const target = macPasswordModal;
                  setMacPasswordInput('');
                  setMacPasswordModal(null);
                  const unlockSrv = target?.serverId ?? server?.id;
                  if (!pw || !target || !unlockSrv) return;
                  const unlockConn = getConnection(unlockSrv);
                  macUnlock.current[unlockSrv] = { supported: true, configured: true };
                  unlockConn.send({ type: 'mac:unlock_setup', payload: { password: pw } } as never);
                  setTimeout(() => {
                    unlockConn.send({
                      type: 'mac:biometric_unlock',
                      payload: { mode: target.mode, sessionId: target.sessionId, password: pw },
                    } as never);
                  }, 150);
                }}
              >
                <Text style={styles.modalBtnConfirmText}>Speichern & Entsperren</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}


/** Sentinel cardId: the mic that dictates into the Fernzugriff-Verbindung (der PC), nicht in ein Terminal. */
const REMOTE_MIC = '__remote__';

/**
 * The server reports a detected prompt as a raw text snippet; the permission
 * sheet wants a tool, a target and a question. Pull those out of the snippet —
 * and when they are not in there, show the snippet rather than an empty sheet.
 */
interface PromptOption { id: string; label: string; description?: string }

/**
 * Der Server meldet eine Rückfrage nur als rohen Textausschnitt. Hier wird
 * entschieden, WAS es ist — und danach, welches Fenster erscheint:
 *
 *   kind 'question'  -> Auswahl-Sheet (Optionen, Mehrfachauswahl, Freitext).
 *                       Von Auto-Approve grundsätzlich ausgenommen.
 *   sonst            -> Berechtigungs-Sheet (Erlauben / Ablehnen).
 *
 * Die Erkennung spiegelt bewusst chooseApprovalKey des Servers: nur was der
 * Server NICHT selbst beantworten würde, landet als echte Frage beim Nutzer.
 */
function describePrompt(snippet: string): {
  tool: string; target: string; question: string; kind?: string;
  options?: PromptOption[]; multiSelect?: boolean;
} {
  const clean = snippet.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
  const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean);
  const flat = clean.replace(/\s+/g, ' ');

  const tool = clean.match(/\b(Bash|Edit|MultiEdit|Write|Read|WebFetch|WebSearch|Task|Grep|Glob|NotebookEdit)\b/)?.[1] ?? 'Berechtigung';
  const target =
    clean.match(/`([^`]{1,80})`/)?.[1] ??
    clean.match(/(?:in|to|from)\s+([\w./-]+\.[a-z]{1,5})/i)?.[1] ??
    '';

  // Optionen: "❯ 1. Ja", "2) Nein", auch ANSI-verklebt ("1.Yes").
  const options: PromptOption[] = [];
  for (const l of lines) {
    const m = l.match(/^(?:❯|>)?\s*([1-9])[.)]\s*(?:\[[ xX]\]\s*)?(.+)$/);
    if (m && m[2].length > 1) options.push({ id: m[1], label: m[2].trim() });
  }

  // Eine reine Ja/Nein-Berechtigung erkennt man an der Ja-Option bzw. an [y/N].
  // Alles andere mit >= 2 Optionen ist eine ECHTE Frage (Multiple Choice).
  const looksLikePermission =
    /1\.?\s*(Yes|Ja)\b/i.test(flat) || /\[y\/n\]/i.test(flat) || /Esc\s*to\s*cancel/i.test(flat);
  // Freitext-Prompt ("Frage? ›") ohne Optionen: auch eine echte Frage.
  // ABER: "[y/N]" endet ebenfalls auf "? [" — das ist eine Berechtigung, keine
  // Frage. Deshalb wird sie hier ausdrücklich ausgenommen.
  const freeText =
    !looksLikePermission && options.length === 0 && /\?\s*(›|>|\[|\()/.test(flat);

  const isQuestion = (options.length >= 2 && !looksLikePermission) || freeText;
  const multiSelect = /\[[ xX]\]/.test(clean);

  const question =
    lines.find((l) => l.endsWith('?')) ??
    lines.find((l) => !/^[1-9❯>]/.test(l)) ??
    lines[0] ?? 'Erlauben?';

  return {
    tool,
    target,
    question,
    kind: isQuestion ? 'question' : undefined,
    options: isQuestion && options.length ? options : undefined,
    multiSelect,
  };
}


const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1e2126' },
  web: { flex: 1, backgroundColor: 'transparent' },
  onboard: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#1e2126',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    gap: 10,
  },
  onboardTitle: { color: '#E7ECF3', fontSize: 20, fontWeight: '700' },
  onboardSub: { color: '#93A1B5', fontSize: 14, textAlign: 'center', marginBottom: 12 },
  onboardBtn: {
    backgroundColor: '#60A5FA',
    paddingVertical: 13,
    paddingHorizontal: 26,
    borderRadius: 999,
  },
  onboardBtnText: { color: '#0B1220', fontSize: 15, fontWeight: '700' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.68)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#1e232d',
    borderRadius: 20,
    padding: 22,
    borderWidth: 1,
    borderColor: 'rgba(138, 184, 255, 0.25)',
    gap: 12,
  },
  modalTitle: { color: '#E7ECF3', fontSize: 17, fontWeight: '700' },
  modalSub: { color: '#93A1B5', fontSize: 13, lineHeight: 19 },
  modalInput: {
    backgroundColor: '#13171f',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    color: '#F3F4F6',
    fontSize: 15,
  },
  modalRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 4 },
  modalBtn: { paddingVertical: 10, paddingHorizontal: 16, borderRadius: 12 },
  modalBtnCancel: { backgroundColor: 'rgba(255,255,255,0.08)' },
  modalBtnCancelText: { color: '#D1D5DB', fontSize: 14, fontWeight: '600' },
  modalBtnConfirm: { backgroundColor: '#60A5FA' },
  modalBtnConfirmText: { color: '#0B1220', fontSize: 14, fontWeight: '700' },
});
