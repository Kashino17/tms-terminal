Pod::Spec.new do |s|
  s.name           = 'TMSIos'
  s.version        = '1.0.0'
  s.summary        = 'iPhone counterparts of the Android-only native parts (speech, prayer alarm)'
  s.description    = 'Reads answers aloud with the system voice and rings the prayer call with AlarmKit.'
  s.author         = 'TMS Terminal'
  s.homepage       = 'https://github.com/Kashino17/tms-terminal'
  s.license        = 'UNLICENSED'
  s.platforms      = { :ios => '13.4' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files   = '**/*.swift'
  # Copied into the app's main folder: alarm and notification sounds are looked up there.
  s.resources      = 'sounds/*.caf'
  s.swift_version  = '5.9'
end
