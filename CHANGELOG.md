# Changelog

## 0.6.1

### Fixed

- Make the `android_devices_install` tool schema compatible with XGrammar by
  removing the regex lookahead from the `avd` parameter without changing which
  AVD names are accepted.

## 0.6.0

### Added

- Show setup hints when Android Simulator cannot find Java 21 or newer, or an
  Android SDK platform with `android.jar`.

### Fixed

- Include the simulator process's exit code or signal in unexpected-exit
  messages when available. Do not display raw stderr or report requested stops
  as failures.

## 0.5.0

### Added

- Start a blank Phone, Watch, or TV Simulator from the device picker.
- Add **Show taps** and automatic MP4 recording at a target of 15 FPS for
  supported Simulator instances launched by the extension.

### Changed

- Grant the initiating chat and its descendants agent access after the first
  frame of a verified AVD or blank Simulator launch.
- Disable **Freeze** while recording; resume a frozen mirror before recording.

## 0.4.1

### Added

- Enable the Android Devices panel on mobile.

## 0.4.0

### Added

- Save full-resolution PNG screenshots and record MP4 video, preserving raw H.264
  when available or recording sampled frames otherwise.
- Add Freeze, rotation, screen power, D-pad, and opt-in Live drag controls.
- Support confirmed shutdown of recognized external AVDs.

### Fixed

- Recover interrupted ADB video automatically on the same pinned transport for
  eligible devices.

### Removed

- Stop scaling mirror frames before sending them to the panel.

## 0.3.1

### Changed

- Replace the external package icon asset with the built-in smartphone icon.

## 0.3.0

### Added

- Read virtual device UI with `uiautomator dump` and buffer taps and swipes when
  motion events are unavailable.

### Changed

- Replace the Compose Preview CLI with standalone Android Simulator for APK
  launches; retain launch-chat ownership when the mirror is restarted.

## 0.2.0

### Added

- Add physical-device and ordinary AVD screen mirroring with ADB video-to-PNG
  fallback, dock controls, and explicit chat-scoped agent tools.
- Launch named headless AVDs, install APKs separately on ordinary AVDs, and
  launch APKs through the Compose Preview CLI.
