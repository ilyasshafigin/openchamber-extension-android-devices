# Changelog

## 0.5.0

- Start a blank Phone, Watch, or TV Simulator from the device picker.
- Verified AVD and blank Simulator launches grant the initiating chat and its
  descendants agent access after the first frame.
- Add **Show taps** and automatic MP4 recording at a target of 15 FPS for
  supported Simulator instances launched by the extension.
- Disable **Freeze** while recording; resume a frozen mirror before recording.

## 0.4.1

- Enable the Android Devices panel on mobile.

## 0.4.0

- Save full-resolution PNG screenshots and record MP4 video, preserving raw H.264
  when available or recording sampled frames otherwise.
- Add Freeze, rotation, screen power, D-pad, and opt-in Live drag controls.
- Recover ADB video automatically on the same pinned transport for eligible
  devices and support confirmed shutdown of recognized external AVDs.
- Stop scaling mirror frames before sending them to the panel.

## 0.3.1

- Replace the external package icon asset with the built-in smartphone icon.

## 0.3.0

- Replace the Compose Preview CLI with standalone Android Simulator for APK
  launches; retain launch-chat ownership when the mirror is restarted.
- Read virtual device UI with `uiautomator dump` and buffer taps and swipes when
  motion events are unavailable.

## 0.2.0

- Add physical-device and ordinary AVD screen mirroring with ADB video-to-PNG
  fallback, dock controls, and explicit chat-scoped agent tools.
- Launch named headless AVDs, install APKs separately on ordinary AVDs, and
  launch APKs through the Compose Preview CLI.
