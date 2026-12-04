import ExpoModulesCore
import AVFoundation
#if canImport(AlarmKit)
import AlarmKit
import ActivityKit
import SwiftUI
#endif

/// iPhone counterparts of the Android-only native parts.
///
///  - speak / stopSpeaking: reader mode in the phone's own voice (Android: SpeechModule.kt).
///    Event "speech" carries { index } | { done } | { error }, like "TmsSpeech" on Android.
///  - alarm*: the prayer call as a real alarm (iOS 26 AlarmKit) — rings in silent mode and Focus.
public class TMSIosModule: Module {
  private let speaker = Speaker()

  public func definition() -> ModuleDefinition {
    Name("TMSIos")
    Events("speech")

    OnCreate {
      self.speaker.emit = { [weak self] ev in self?.sendEvent("speech", ev) }
    }
    OnDestroy { self.speaker.stop() }

    AsyncFunction("speak") { (parts: [String], german: Bool) -> Bool in
      try self.speaker.speak(parts, german: german)
    }.runOnQueue(.main)

    AsyncFunction("stopSpeaking") { self.speaker.stop() }.runOnQueue(.main)

    // Server tokens. Own serial queue: expo's shared AsyncFunction queue can be held
    // by another module, and then a keychain write behind it never runs.
    AsyncFunction("keychainSet") { (key: String, value: String) -> Int in
      Keychain.set(key, value)
    }.runOnQueue(Keychain.queue)
    AsyncFunction("keychainGet") { (key: String) -> String? in
      Keychain.get(key)
    }.runOnQueue(Keychain.queue)
    AsyncFunction("keychainDelete") { (key: String) -> Int in
      Keychain.delete(key)
    }.runOnQueue(Keychain.queue)

    /// Diagnosis: runs on expo's shared queue. Never answers → that queue is blocked.
    AsyncFunction("ping") { () -> Bool in true }

    /// "unsupported" | "notDetermined" | "denied" | "authorized"
    /// Own queue: on the iPhone 12 mini (iOS 26.1) reading AlarmKit's authorization
    /// state never returned and held expo's shared queue — saving a server then hung.
    AsyncFunction("alarmStatus") { () -> String in PrayerAlarms.status() }.runOnQueue(PrayerAlarms.queue)

    AsyncFunction("alarmRequest") { (promise: Promise) in
      Task { promise.resolve(await PrayerAlarms.request()) }
    }

    /// Replaces every prayer alarm; resolves with how many are really set.
    AsyncFunction("alarmReplaceAll") { (items: [[String: Any]], promise: Promise) in
      Task { promise.resolve(await PrayerAlarms.replaceAll(items)) }
    }

    /// One extra alarm (the "Testen" button) next to the planned ones.
    AsyncFunction("alarmAdd") { (item: [String: Any], promise: Promise) in
      Task { promise.resolve(await PrayerAlarms.add(item)) }
    }
  }
}

// MARK: - Speech

final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
  var emit: (([String: Any]) -> Void)?
  private let synth = AVSpeechSynthesizer()
  /// Utterance → part index. Callbacks of an older run find nothing here and are ignored.
  private var index: [ObjectIdentifier: Int] = [:]
  private var last: AVSpeechUtterance?
  private var keep: [AVSpeechUtterance] = []

  override init() { super.init(); synth.delegate = self }

  func speak(_ parts: [String], german: Bool) throws -> Bool {
    stop()
    let lang = german ? "de-DE" : AVSpeechSynthesisVoice.currentLanguageCode()
    guard let voice = Speaker.best(lang) else {
      throw Exception(name: "NoVoice", description: "no voice for \(lang)", code: "no_voice")
    }
    let s = AVAudioSession.sharedInstance()
    try? s.setCategory(.playback, mode: .spokenAudio)
    try? s.setActive(true)
    for (i, raw) in parts.enumerated() {
      let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      if text.isEmpty { continue }
      let u = AVSpeechUtterance(string: text)
      u.voice = voice
      index[ObjectIdentifier(u)] = i
      keep.append(u)
      last = u
    }
    if keep.isEmpty { emit?(["done": true]); return false }
    for u in keep { synth.speak(u) }
    return true
  }

  func stop() {
    index = [:]; last = nil; keep = []
    if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
  }

  /// The best installed voice: premium, then enhanced, then the default one.
  private static func best(_ lang: String) -> AVSpeechSynthesisVoice? {
    let all = AVSpeechSynthesisVoice.speechVoices().filter { $0.language == lang }
    return all.max { $0.quality.rawValue < $1.quality.rawValue } ?? AVSpeechSynthesisVoice(language: lang)
  }

  func speechSynthesizer(_ s: AVSpeechSynthesizer, didStart u: AVSpeechUtterance) {
    if let i = index[ObjectIdentifier(u)] { emit?(["index": i]) }
  }
  func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
    guard let l = last, l === u else { return }
    index = [:]; last = nil; keep = []
    emit?(["done": true])
  }
}

// MARK: - Prayer alarms

enum PrayerAlarms {
  static let queue = DispatchQueue(label: "tms.alarms", qos: .utility)

  static func status() -> String {
    #if canImport(AlarmKit)
    if #available(iOS 26.0, *) {
      switch AlarmManager.shared.authorizationState {
      case .authorized: return "authorized"
      case .denied: return "denied"
      default: return "notDetermined"
      }
    }
    #endif
    return "unsupported"
  }

  static func request() async -> String {
    #if canImport(AlarmKit)
    if #available(iOS 26.0, *) {
      _ = try? await AlarmManager.shared.requestAuthorization()
    }
    #endif
    return status()
  }

  static func replaceAll(_ items: [[String: Any]]) async -> Int {
    #if canImport(AlarmKit)
    if #available(iOS 26.0, *) {
      for a in (try? AlarmManager.shared.alarms) ?? [] { try? AlarmManager.shared.cancel(id: a.id) }
      var n = 0
      for item in items where await add(item) { n += 1 }
      return n
    }
    #endif
    return 0
  }

  /// item: { at: ms, title: String, sound: String (file in the app bundle) }
  static func add(_ item: [String: Any]) async -> Bool {
    #if canImport(AlarmKit)
    if #available(iOS 26.0, *) {
      guard AlarmManager.shared.authorizationState == .authorized,
            let at = (item["at"] as? NSNumber)?.doubleValue,
            let title = item["title"] as? String else { return false }
      let date = Date(timeIntervalSince1970: at / 1000)
      if date.timeIntervalSinceNow < 1 { return false }
      let stop = AlarmButton(text: "Beenden", textColor: .white, systemImageName: "stop.fill")
      let alert = AlarmPresentation.Alert(title: LocalizedStringResource(stringLiteral: title), stopButton: stop)
      let attrs = AlarmAttributes<PrayerAlarmData>(
        presentation: AlarmPresentation(alert: alert), metadata: PrayerAlarmData(),
        tintColor: Color(red: 0.06, green: 0.72, blue: 0.51))
      let sound: AlertConfiguration.AlertSound = (item["sound"] as? String).map { .named($0) } ?? .default
      let cfg = AlarmManager.AlarmConfiguration<PrayerAlarmData>.alarm(
        schedule: .fixed(date), attributes: attrs, sound: sound)
      do { _ = try await AlarmManager.shared.schedule(id: UUID(), configuration: cfg); return true } catch { return false }
    }
    #endif
    return false
  }
}

#if canImport(AlarmKit)
@available(iOS 26.0, *)
struct PrayerAlarmData: AlarmMetadata {}
#endif

/// Generic-password items for the server tokens. Returns OSStatus codes (0 = ok).
enum Keychain {
  static let queue = DispatchQueue(label: "tms.keychain", qos: .userInitiated)
  private static let service = "tms.terminal.tokens"

  private static func base(_ key: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword,
     kSecAttrService as String: service,
     kSecAttrAccount as String: key]
  }

  static func set(_ key: String, _ value: String) -> Int {
    SecItemDelete(base(key) as CFDictionary)
    var q = base(key)
    q[kSecValueData as String] = Data(value.utf8)
    q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    return Int(SecItemAdd(q as CFDictionary, nil))
  }

  static func get(_ key: String) -> String? {
    var q = base(key)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
    return String(data: d, encoding: .utf8)
  }

  static func delete(_ key: String) -> Int {
    Int(SecItemDelete(base(key) as CFDictionary))
  }
}
