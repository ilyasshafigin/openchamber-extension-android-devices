# Android Devices for OpenChamber

English · [Русский](README.ru.md)

This extension mirrors Android screens beside the chat, starts saved Android
Studio emulators and blank Android Simulator devices, and can launch a ready APK
in Android Simulator.

<img src="assets/android-devices-mirroring.png" alt="An Android emulator mirrored in the Android Devices panel" width="440">

## Install and start mirroring

In OpenChamber, open **Settings → Extensions**, paste the URL below, and confirm
installation and service launch:

<https://github.com/ilyasshafigin/openchamber-extension-android-devices>

Requires OpenChamber 2.8.0 or later on macOS or Linux. Install required tools on
the machine running OpenChamber and make them available in the service's `PATH`:

- **ADB** — required for mirroring and APK operations. Install with
  `brew install --cask android-platform-tools` on macOS or `sudo apt install adb`
  on Debian/Ubuntu. If the Android SDK already provides ADB, add its
  `platform-tools` directory to `PATH`.

Open **Android Devices**, select a device, and click **Start mirroring**.

Other tools are needed only for these features:

- **FFmpeg** — required for video mirroring and recording. Install with
  `brew install ffmpeg` or `sudo apt install ffmpeg`. Without it, mirroring uses
  PNG snapshots instead of video.
- **Android Emulator** — required to start AVDs. Install it through SDK Manager
  in Android Studio or run `sdkmanager "emulator"` if Android SDK Command-Line
  Tools are installed.
- **[Android CLI](https://developer.android.com/tools/agents/android-cli)** —
  required for the agent to read screen elements on phones and ordinary AVDs.
  Follow the platform-specific installation steps and check
  `android layout --help`.
- **[Android Simulator](https://github.com/yschimke/android-simulator#install)**
  — required to start blank Android Simulator devices or launch APKs in the
  headless simulator. Install it
  separately; the extension looks for `android-simulator` on `PATH` and in
  `~/.local/bin`. It needs an Android SDK platform; its archive distribution
  also needs Java 21. Android Simulator 0.42+ adds simulator tap visualization
  and higher-frame-rate recording; these features are optional.

## Control a mirrored device

The **Back**, **Home**, **Recents**, **Volume Down**, and **Volume Up** buttons
control the displayed device. You can save a full-resolution PNG to
`~/Downloads` on the OpenChamber host; the confirmation includes a copyable
path. When supported, the screen controls can also rotate the display left or
right:

- For ordinary AVDs, rotation changes Android's orientation and turns off
  auto-rotate; turn it back on in Android quick settings.
- For physical devices, auto-rotate must already be off and ADB must support
  rotation.
- For Android Simulator instances launched by the extension, ADB must support a
  rotation command.

If rotation support changes while mirroring, restart mirroring to check again.
Apps that enforce their own orientation may not rotate. The screen power button
is available for physical devices and ordinary AVDs, but not Android Simulator.

**Freeze** holds the latest frame while capture continues; device input is
unavailable until you click **Resume**. Freeze is unavailable while a recording
is starting, active, or stopping. If the mirror is frozen, resume it before
starting a recording. The toolbar's D-pad arrows and **OK**
send directional and select input; the effect depends on the app. With manual
control enabled and the mirror focused, you can type, press **Backspace** and
**Enter**, and paste with **⌘V / Ctrl+V**. Text is sent through
`adb shell input`, not copied to the Android clipboard. Only characters Android
can convert to key presses work reliably; Cyrillic, emoji, and combined
characters may not work. Text containing a literal `%s` is rejected. Multitouch
is not supported, and Android secure windows may not be visible.

Mirroring works with physical devices and emulators. Devices whose
`adb shell input` supports `motionevent` can receive press, movement, and
release separately. This also applies to Android Simulator 0.33.0 and later
when launched by the extension. By default, a click or swipe is sent as
`input tap` or `input swipe` when the mouse button is released. Use **Live drag**
to send press, movement, and release as they happen when supported; otherwise,
input falls back to the buffered behavior. This setting applies only to the
current mirror. In snapshot mode, visual response depends on the snapshot rate.
Mouse-wheel or trackpad scrolling works on physical devices and ordinary
emulators running Android 15 or later, if the app accepts mouse scrolling.

For an active mirror of an Android Simulator launched by the extension, **Show
taps** is available when using Android Simulator 0.42 or later. It toggles the
simulator's touch indicators; they appear in the PNG mirror and screenshots.
This is a display setting, not an agent tool.

### Video, snapshots, and recordings

The **Video** or **Snapshots** status shows the source of the latest frame. The
extension initially requests a PNG without waiting for video; if the ADB video
stream is silent, ends, or FFmpeg is unavailable, it continues with snapshots.
For ordinary devices with a verified ADB transport ID, it retries the video
stream automatically while snapshots remain available. It does not reconnect
to another device if a transport change is detected. Android Simulator
instances launched by the extension remain PNG-only and do not get automatic
video retries. **Restart mirroring** restarts the video stream for the current
device.

The extension sends frames without resizing them; OpenChamber fits them to the
panel. The next snapshot request waits 25 ms after processing the previous one;
this is not a guaranteed frame interval. Agent-requested screenshots remain
full-size.

You can record the mirror as an MP4 in `~/Downloads` on the OpenChamber host.
Recordings have no audio and are limited to 10 minutes. With a usable ADB video
stream, recording saves the original H.264 after waiting for a keyframe; it does
not re-encode or start a second capture. You can cancel while waiting for the
keyframe. Otherwise, it records mirror frames with FFmpeg and requires its
`libx264` encoder.
If the original stream ends or restarts, its recording is finalized rather than
attached to the replacement stream.
Stopping or switching the mirror, or normal service shutdown, finalizes an
active recording. Stopping the mirror also removes its latest frame from the
panel.

For an active mirror of an Android Simulator launched by the extension, the
extension automatically uses its higher-frame-rate recorder when Android
Simulator 0.42+ supports it. This saves an MP4 at a target of 15 FPS; the actual
frame rate is not guaranteed. It records without audio, uses FFmpeg with
`libx264` on the OpenChamber host, and saves to `~/Downloads`. The existing
10-minute limit applies. Otherwise, the standard recording path is used. If a
selected recorder cannot start, recording fails rather than switching to
another path. Higher-frame-rate recording does not add a video stream to the
simulator mirror.

## Start or stop an Android Studio emulator

Install Android Emulator through Android Studio's SDK Manager and create an
AVD. In **Android Devices**, select it and click **Start emulator**. It starts
without a separate window or app installation. When it connects to ADB, the
panel opens its mirror automatically if the AVD is still selected and no other
mirror is open. If you start it from a chat, that chat and its descendants get
screen access after the first frame when the extension can verify the AVD it
launched and its ADB connection. This automatic access is available on macOS
and Linux with the default local ADB setup. Without an open chat, or when the
extension cannot verify the launch and connection, the mirror remains under
manual control. If the mirror does not open, click **Refresh devices**, then
**Start mirroring** from the chat that should get access. Access is tied to the
chat that pressed the power button; changing chats while the emulator starts
does not move it.

**Power off emulator** shuts down the selected AVD. For an AVD started outside
the panel, confirm by pressing the power button again when prompted. External
shutdown is available for recognized AVDs on macOS and Linux with local ADB and
a standard authenticated emulator console. **Stop mirroring** only stops the
display; it does not shut down the emulator. Closing the panel does not shut it
down either. When the extension service stops, it requests shutdown of
emulators it started. An existing extension installation may request new
permission to run `emulator`.

## Start an Android Simulator device

Install Android Simulator. In the device picker, select
**Simulator · Phone**, **Simulator · Watch**, or **Simulator · TV**, then use
the same power button used to start or stop an Android Studio emulator. This
starts a blank device without installing an APK and opens its mirror
automatically. When started from a chat, that chat and its descendants get
screen access after the first frame. Without an open chat, the mirror remains
under manual control. Access is tied to the chat that pressed the power button;
changing chats while the simulator starts does not move it. Only one
extension-owned Android Simulator can run at a time; stop the current mirror
before starting one.

The TV form factor has no touch screen; use the toolbar's D-pad for directional
input. Android Studio can deploy an app to the running device through ADB. The
extension's APK-install tool remains limited to ordinary Android Studio AVDs.

## Launch or install an APK

### Launch a ready APK in Android Simulator

Prepare a trusted, ready APK and install `android-simulator`. The extension
does not build apps or download APKs; a Gradle project is not needed. In the
chat that should have access, open **Android Devices** and ask the agent to
launch the APK. The `android_devices_launch` tool accepts `apkPath`, a relative
path to one existing `.apk` inside the current chat directory. OpenCode checks
launch permission separately.

The extension runs `android-simulator` directly to install the APK in a new
headless Robolectric simulator, open its launcher Activity, and display the
screen. The APK must have a launcher Activity. Android Simulator chooses the
form factor from the APK. After the first frame, the launching chat and its
descendant sessions get screen access.

Android Simulator executes APK code in a JVM on the computer running
OpenChamber; `offline` is not an isolated sandbox. Launch only trusted builds.
This simulator does not replace testing on Android Emulator or a physical
device. **Stop mirroring** stops only the display; use the separate simulator
shutdown button to end the JVM. An existing extension installation may request
new permission to run `android-simulator`.

### Install an APK on a running Android Emulator

In the current chat, ask the agent to install an APK on a specific, running
ordinary AVD. The `android_devices_install` tool accepts a relative `apkPath`
and the exact AVD name. OpenCode checks install permission separately.
Installation targets only the AVD's primary user; physical devices and Android
Simulator devices are not supported. This operation does not launch an Activity
or change mirror access. If the same package is already installed, it is not
replaced (`adb install -R`).

## Share screen access with an agent

In **Settings → Extensions**, allow the OpenCode plugin to run. For a connected
device, click **Start mirroring** or **Restart mirroring** from the chat that
should get access. Once the first frame appears, that chat's agent and agents
in its descendant sessions can use the screen tools; parent and sibling chats
cannot. Starting without an open chat leaves mirroring under manual control.
Agent access to an ordinary connected device requires an ADB transport ID;
devices without one remain under manual control. To give another chat access
to a device with a transport ID, restart mirroring from that chat.

For an AVD or blank Android Simulator launched from a chat with the power
button, access is granted to that chat and its descendants after the first
frame, subject to the AVD verification noted above. **Start mirroring** and
**Restart mirroring** can still grant or switch access from the chat where they
are used. Launching a ready APK directly in Android Simulator continues to
grant access to the launching chat and its descendants once the simulator is
ready. External devices and mirrors started without a chat remain manual until
mirroring is explicitly started from a chat, where agent access is supported.

The agent can read the screen hierarchy, request a screenshot, tap, swipe, and
go back. It can tap by coordinates or find an element by exact text or full
`resource-id`; if there are no matches, multiple matches, or the element cannot
be tapped, it does not tap anything. The simulator's hierarchy is read with
`adb shell uiautomator dump`; other devices require Android CLI on the
OpenChamber host. These tools are available to local OpenCode running on the
same computer and as the same user as OpenChamber.

While manual control is active, the agent can read the screen but cannot send
input. Click **Hand back to agent** to allow input again; a command already sent
to the device cannot be cancelled. Screenshots and hierarchy data are not sent
automatically, but requested results are visible to the model and may remain
in chat history. Stop mirroring or disconnect the device to revoke active
screen access. This access is separate from permission to launch or install an
APK. The extension's restriction does not remove ADB access through a terminal.

## Troubleshooting

If mirroring reports an access-publication error after a crash, close other
OpenChamber instances. Then remove the remaining
`~/.openchamber-android-devices/<sessionID>.json` for that chat only and start
mirroring again.

## Development

Run commands from the extension package root:

```sh
bun install --frozen-lockfile
bun run check
bun run build
bun run guest-check
bun test ./service/apk.test.ts ./service/avds.test.ts ./service/install.test.ts
ANDROID_DEVICES_TEST_BUNDLE=1 bun test ./service/service.test.ts ./plugin/integration.test.js
```

Tests use stub tools and do not require a connected device. When publishing,
keep `package.json` at the repository root and both `main.js` bundles alongside
the source; OpenChamber does not build them at install time.

## License

Android Devices is released under the [MIT License](LICENSE). The bundled
OpenChamber SDK license is in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
