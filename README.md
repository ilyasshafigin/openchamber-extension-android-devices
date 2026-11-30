# Android Devices for OpenChamber

English · [Русский](README.ru.md)

This extension displays a live Android device screen beside the chat and starts
saved Android Studio emulators.

<img src="assets/android-devices-mirroring.png" alt="An Android emulator mirrored in the Android Devices panel" width="440">

## Installation and use

In OpenChamber, open **Settings → Extensions**, paste the URL below, and
confirm installation and service launch:

<https://github.com/ilyasshafigin/openchamber-extension-android-devices>

Requires OpenChamber 2.8.0 or later on macOS or Linux and `adb`. Install tools
on the machine running OpenChamber and make them available in the service’s
`PATH`.

- **ADB** — for mirroring and APK operations. Install with `brew install --cask android-platform-tools`
  on macOS or `sudo apt install adb` on Debian/Ubuntu. If the Android SDK
  already provides `adb`, add its `platform-tools` directory to `PATH`.
- **FFmpeg** — for video. Install with `brew install ffmpeg` or `sudo apt install ffmpeg`.
  Without FFmpeg, the extension displays snapshots instead of video.
- **Android Emulator** — for starting AVDs. Install it from SDK Manager in
  Android Studio, or run `sdkmanager "emulator"` if Android SDK Command-Line
  Tools are installed.
- **[Android CLI](https://developer.android.com/tools/agents/android-cli)** —
  lets the agent read screen elements on phones and ordinary AVDs. Follow the
  platform-specific install steps at the link, then check `android layout --help`.
- **[Android Simulator](https://github.com/yschimke/android-simulator#install)**
  — only for launching APKs in the headless simulator. Install it separately;
  the extension looks for `android-simulator` on `PATH` and in `~/.local/bin`.
  The simulator needs an Android SDK platform, and its archive distribution
  needs Java 21.

To see the screen, open **Android Devices**, select a device, and click
**Start mirroring**. Click **Stop mirroring** when you're done.

Mirroring supports physical Android devices and emulators. On devices that
list `motionevent` in `adb shell input` help, a swipe sends a press, movement,
and release separately, so the device receives movement before the mouse
button is released. On devices without that command, a click or swipe is sent
as `input tap` or `input swipe` when you release the button. In PNG mode,
visual response is limited by the snapshot rate. On Android 15 and later,
you can scroll with a mouse wheel or trackpad if the app accepts mouse scrolling.

The **Back**, **Home**, **Recents**, **Volume Down**, and **Volume Up** buttons
control the device currently being mirrored. With manual control enabled and the
mirror focused, you can type, press **Backspace** and **Enter**, and paste text
with **⌘V / Ctrl+V**. The extension sends text through `adb shell input` without
writing it to the Android clipboard. This works only for characters Android can
convert to key presses; Cyrillic, emoji, and combined characters may not work.
Text containing a literal `%s` is rejected because the Android command would
replace it with a space. Multitouch is not supported. Android secure windows may
not be visible.

### How mirroring works

**ADB** lists devices and sends control commands. **FFmpeg** converts H.264 from
`adb screenrecord` into JPEG frames for the OpenChamber Shared Surface. On
startup, the service requests a PNG through `adb screencap` without waiting for
video. If the video stream is silent, has ended, or FFmpeg is unavailable, the
screen is refreshed with PNG snapshots, with a 100 ms pause after processing
each snapshot.

The **Video** or **Snapshots** status indicates the source of the latest frame.
The **1:1** (default), **1:2**, or **1:3** scale applies to video and snapshots
when mirroring starts or restarts. ADB captures full-size PNGs; at **1:2** and
**1:3**, FFmpeg reduces a snapshot before sending it to the mirror panel. If
resizing fails or does not reduce the file size, the panel receives the
original PNG and scales it when rendering. Agent-requested snapshots remain
full-size. Click **Restart mirroring** to restart the video stream for the
current device.

The latest frame is kept in memory only and disappears from the panel when
mirroring stops. There is no separate port for viewing or recording the screen
to a file. The panel's status hint lists the tools in use.

### Starting an Android Studio emulator

Install Android Emulator through SDK Manager and create a virtual device (AVD)
in Android Studio. In **Android Devices**, select an AVD from the device list
and click the **Start emulator** icon. The emulator starts without a separate
window and without installing an app. Once the AVD connects to ADB, the panel
automatically opens its mirror if that AVD is still selected and no other
mirror is open. Automatic startup does not give the agent screen access. If the
mirror does not open, click **Refresh devices** beside the list, then
**Start mirroring**.

**Power off emulator** shuts down only an instance started from the panel.
**Stop mirroring** stops the display but does not shut down the emulator.
Closing the panel does not shut it down either; when the extension service
stops, it requests shutdown of emulators it started. An existing installation
of the extension may request new permission to run `emulator`.

### Launching a ready APK with Android Simulator

Install `android-simulator` and prepare an APK. The extension does not build the
app or download an APK. No Gradle project or build is required for launching;
only a ready APK is needed. An example relative path is
`app/build/outputs/apk/debug/app-debug.apk`; this is an example, not a required
path.

1. Open **Android Devices** in the chat from which the agent should be allowed
   to launch the APK.
2. Ask the agent to launch the ready APK. The `android_devices_launch` tool
   accepts `apkPath`, a relative path to one APK inside the current chat
   directory. It must point to an existing `.apk` file, and OpenCode checks
   launch permission separately.
3. The extension runs `android-simulator` directly to install the APK in a new
   headless Robolectric simulator, then opens the app's launcher Activity and
   displays its screen. After the first frame, the launching chat and its
   descendant sessions get screen access.

Launch only trusted builds. Android Simulator executes APK code in a JVM on the
computer running OpenChamber; `offline` is not an isolated sandbox. The
simulator does not replace testing on an Android Emulator or physical device.
**Stop mirroring** stops only the display. Use the separate simulator shutdown
button to end the JVM. An existing installation of the extension may request
permission to run `android-simulator`.

### Installing an APK on a running Android Emulator

Open **Android Devices** in the current chat and ask the agent to install an APK
on a specific, running ordinary AVD. The `android_devices_install` tool accepts
a relative `apkPath` and the exact `avd` name. OpenCode checks install
permission separately. Installation is limited to the AVD's primary user;
physical devices and `android-simulator` devices are not targets for this tool.
The tool does not launch an Activity or change mirror access. If an app with the
same package identifier is already installed on the AVD, this operation does
not replace that app (`adb install -R`).

### Sharing control with an agent

In **Settings → Extensions**, allow the OpenCode plugin to run. For a connected
device, click **Start mirroring** or **Restart mirroring** from the chat that
should have access. Once the first frame appears, that chat's agent and agents
in all descendant sessions get access. Parent and sibling chats do not. Starting
without an open chat leaves mirroring under manual control. To give another chat
access, restart mirroring from that chat. Mirror access is inherited; permission
to launch or install an APK is not.

For a simulator launched by the extension, restarting the display does not
transfer access: it remains with the launching chat and its descendants.
Stopping the display or disconnecting the device revokes the active grant.

Tools are available to local OpenCode running on the same computer and as the
same user as OpenChamber. The agent can read the screen hierarchy, request a
screenshot, tap, swipe, and go back. A tap can use coordinates, or the agent can
find an element by exact text or full `resource-id`. If there are no matches,
multiple matches, or the element cannot be tapped, the tool does not tap
anything. For a simulator launched by the extension, the element list is read
with `adb shell uiautomator dump` over the pinned ADB transport. Other devices
require the `android` command from Android CLI on the computer running OpenChamber.

While you control the screen, the agent can read it but cannot send input. To
allow input again, release control with **Hand back to agent**. A command
already sent to the device cannot be cancelled.

Screenshots and hierarchy data are not sent automatically. If the agent requests
them, the result is visible to the model and may remain in chat history. Stop
mirroring before opening sensitive information if you do not want to give the
agent access. This restriction applies only to the extension tools; it does not
remove ADB access through a terminal.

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

Tests use stub `adb`, `ffmpeg`, `android`, `emulator`, and `android-simulator`
commands; no device needs to be connected. When publishing, keep `package.json`
at the repository root and both `main.js` bundles alongside the source:
OpenChamber does not build them at install time.

## License

Android Devices is released under the [MIT License](LICENSE). The bundled
OpenChamber SDK license is in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
