import { connectHost } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';

type Status = 'idle' | 'starting' | 'live' | 'error';
type Quality = 1 | 2 | 3;
type Source = 'video' | 'snapshots' | null;
type Device = { serial: string; label: string };
type State = { devices: Device[]; selectedSerial: string | null; status: Status; message: string | null; quality: Quality; source: Source };
type Transition = Pick<State, 'selectedSerial' | 'status' | 'message' | 'quality' | 'source'>;
type AgentAccess = { enabled: boolean; target: string | null; serial: string | null; message?: string };
type SimulatorState = { status: 'idle' | 'starting' | 'running' | 'error' | 'stopping'; serial: string | null; runID: string | null; message: string | null };
type Avd = { name: string; runID: string | null; status: 'idle' | 'running' | 'stopping'; serial: string | null };

const host = connectHost();
const dock = document.querySelector<HTMLElement>('.dock')!;
const select = document.querySelector<HTMLSelectElement>('#device')!;
const qualitySelect = document.querySelector<HTMLSelectElement>('#quality')!;
const qualityHint = document.querySelector<HTMLElement>('#quality-hint')!;
const start = document.querySelector<HTMLButtonElement>('#start')!;
const startDescription = document.querySelector<HTMLElement>('#start-description')!;
const refresh = document.querySelector<HTMLButtonElement>('#refresh')!;
const stop = document.querySelector<HTMLButtonElement>('#stop')!;
const mirrorControls = document.querySelector<HTMLElement>('#mirror-controls')!;
const simulatorControls = document.querySelector<HTMLElement>('#simulator-controls')!;
const simulatorStop = document.querySelector<HTMLButtonElement>('#simulator-stop')!;
const navigation = document.querySelectorAll<HTMLButtonElement>('[data-navigation]');
const status = document.querySelector<HTMLElement>('#status')!;
const message = document.querySelector<HTMLElement>('#message')!;
const agentHint = document.querySelector<HTMLElement>('#agent-hint')!;
const avdPower = document.querySelector<HTMLButtonElement>('#avd-power')!;
const avdStatus = document.querySelector<HTMLElement>('#avd-status')!;

let state: State = { devices: [], selectedSerial: null, status: 'idle', message: null, quality: 1, source: null };
let chosen = '';
let chosenQuality: Quality = 1;
let qualityPending = false;
let busy = false;
let loaded = false;
let started = false;
let transitionVersion = 0;
let localError: string | null = null;
let lastHeight = 0;
let sessionID: string | null = null;
let access: AgentAccess | null = null;
let accessError: string | null = null;
let accessVersion = 0;
let directory: string | null = null;
let simulator: SimulatorState | null = null;
let simulatorError: string | null = null;
let simulatorPending = false;
let simulatorPendingMessage = '';
let simulatorVersion = 0;
let simulatorContextVersion = 0;
let refreshPending = false;
let bindBusy = false;
let bindRequested = false;
let bindReady = false;
let bindError: string | null = null;
let avds: Avd[] = [];
let avdLoaded = false;
let avdLoading = false;
let avdPending = false;
let avdError: string | null = null;
let avdVersion = 0;
let autoVersion = 0;
let autoWaiting = '';
const avdKey = (name: string): string => `avd:${name}`;
const deviceKey = (serial: string): string => `device:${serial}`;

function mappedAvd(serial: string): Avd | undefined {
  const matches = avds.filter(avd => avd.serial === serial);
  return matches.length === 1 ? matches[0] : undefined;
}

function selectedAvd(): Avd | undefined {
  return avds.find(avd => avdKey(avd.name) === chosen);
}

function selectedSerial(): string | null {
  const avd = selectedAvd();
  const serial = avd ? (avd.serial && mappedAvd(avd.serial) === avd ? avd.serial : null)
    : state.devices.find(device => deviceKey(device.serial) === chosen)?.serial;
  return serial && state.devices.some(device => device.serial === serial) ? serial : null;
}

function keyForSerial(serial: string): string {
  const avd = mappedAvd(serial);
  return avd ? avdKey(avd.name) : deviceKey(serial);
}

async function loadAvds(preserveError = false): Promise<void> {
  const version = ++avdVersion;
  avdLoading = true;
  render();
  try {
    const response = await host.serviceRequest({ method: 'GET', path: '/avds' });
    const result = JSON.parse(response.body) as { devices?: Avd[]; message?: string };
    if (response.status < 200 || response.status >= 300) throw new Error(result.message || 'Could not load saved emulators.');
    if (!Array.isArray(result.devices) || !result.devices.every(avd => typeof avd.name === 'string'
      && (avd.runID === null || (typeof avd.runID === 'string' && !!avd.runID))
       && (avd.serial === null || (typeof avd.serial === 'string' && !!avd.serial))
       && ['idle', 'running', 'stopping'].includes(avd.status))) throw new Error('Invalid emulator list.');
    if (version !== avdVersion) return;
    avds = result.devices;
    avdLoaded = true;
    if (result.message) avdError = result.message;
    else if (!preserveError) avdError = null;
  } catch (error) {
    if (version !== avdVersion) return;
    avdError = error instanceof Error ? error.message : 'Could not load saved emulators.';
    avdLoaded = false;
  } finally {
    if (version === avdVersion) {
      avdLoading = false;
      render();
    }
  }
}

function cancelAutoMirror(): void {
  autoVersion++;
  autoWaiting = '';
}

async function waitForAvd(name: string, runID: string, version: number): Promise<void> {
  const current = () => version === autoVersion && chosen === avdKey(name)
    && state.status !== 'live' && state.status !== 'starting';
  const deadline = Date.now() + 120_000;
  try {
    while (current() && Date.now() < deadline) {
      const response = await host.serviceRequest({ method: 'GET', path: '/avds' });
      if (!current()) return;
      const result = JSON.parse(response.body) as { devices?: Avd[] };
      if (response.status >= 400 || !Array.isArray(result.devices)) throw new Error('Could not check the emulator.');
      const avd = result.devices.find(item => item.name === name);
      if (!avd || avd.runID !== runID || avd.status !== 'running') return;
      if (avd.serial) {
        await loadAvds();
        if (!current()) return;
        if (busy) throw new Error('Another device request is in progress.');
        await request('/avds/mirror', { runID, quality: chosenQuality });
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    if (current()) avdError = 'Automatic mirroring timed out. Refresh devices, then start mirroring manually.';
  } catch {
    if (current()) avdError = 'Automatic mirroring failed. Refresh devices, then start mirroring manually.';
  } finally {
    if (version === autoVersion) {
      autoWaiting = '';
      render();
    }
  }
}

async function changeAvd(path: string, body: object): Promise<void> {
  if (avdPending) return;
  cancelAutoMirror();
  const version = autoVersion;
  const launchName = path === '/avds/start' && typeof (body as { name?: unknown }).name === 'string'
    ? (body as { name: string }).name : null;
  if (launchName && chosen === avdKey(launchName) && state.status !== 'live' && state.status !== 'starting') autoWaiting = launchName;
  avdPending = true;
  avdError = null;
  ++avdVersion;
  avdLoading = false;
  render();
  try {
    const response = await host.serviceRequest({ method: 'POST', path, body: JSON.stringify(body) });
    const result = JSON.parse(response.body) as { message?: string; runID?: string };
    if (response.status < 200 || response.status >= 300) {
      throw new Error(result.message || 'Could not complete the emulator request.');
    }
    if (launchName && autoWaiting === launchName && version === autoVersion) {
      if (typeof result.runID !== 'string' || !result.runID) throw new Error('Could not identify the emulator run. Start mirroring manually after it boots.');
      void waitForAvd(launchName, result.runID, version);
    }
  } catch (error) {
    avdError = error instanceof Error ? error.message : 'Could not reach the emulator service.';
    if (version === autoVersion) autoWaiting = '';
  } finally {
    avdPending = false;
    void loadAvds(!!avdError);
  }
}

async function bindSimulator(): Promise<void> {
  bindRequested = true;
  if (bindBusy) return;
  bindBusy = true;
  while (bindRequested) {
    bindRequested = false;
    const currentSession = sessionID;
    const currentDirectory = directory;
    const version = simulatorContextVersion;
    if (!currentSession || !currentDirectory) continue;
    bindReady = false;
    bindError = null;
    render();
    try {
      const response = await host.serviceRequest({
        method: 'POST', path: '/simulator/bind',
        body: JSON.stringify({ sessionID: currentSession, directory: currentDirectory }),
      });
      if (response.status >= 400) {
        const result = JSON.parse(response.body) as { message?: string | null };
        throw new Error(result.message || 'Could not connect this chat to Android Devices.');
      }
      if (version === simulatorContextVersion) bindReady = true;
    } catch (error) {
      if (version === simulatorContextVersion) {
        const detail = error instanceof Error ? error.message : 'Could not connect this chat to Android Devices.';
        bindError = `${detail} Click Refresh to retry.`;
      }
    }
  }
  bindBusy = false;
  render();
}

async function loadSimulator(preserveError = false): Promise<void> {
  const version = ++simulatorVersion;
  try {
    const response = await host.serviceRequest({ method: 'GET', path: '/simulator' });
    const result = JSON.parse(response.body) as SimulatorState;
    if (response.status >= 400) throw new Error(result.message || 'Could not load simulator state.');
    if (!['idle', 'starting', 'running', 'error', 'stopping'].includes(result.status)
      || (result.serial !== null && typeof result.serial !== 'string') || (result.runID !== null && (typeof result.runID !== 'string' || !result.runID))
      || (result.message !== null && typeof result.message !== 'string')) {
      throw new Error('Invalid simulator state.');
    }
    if (version !== simulatorVersion) return;
    simulator = result;
    if (!preserveError) simulatorError = null;
    if (result.status === 'running') {
      if (busy) refreshPending = true;
      else void request('/state');
    }
  } catch (error) {
    if (version !== simulatorVersion) return;
    simulator = null;
    simulatorError = error instanceof Error ? error.message : 'Could not load simulator state.';
  } finally {
    if (version === simulatorVersion) render();
  }
}

async function changeSimulator(path: string, body: object): Promise<void> {
  if (simulatorPending) return;
  simulatorPending = true;
  simulatorPendingMessage = 'Stopping simulator…';
  simulatorError = null;
  ++simulatorVersion;
  const actionContext = simulatorContextVersion;
  render();
  try {
    const response = await host.serviceRequest({ method: 'POST', path, body: JSON.stringify(body) });
    if (response.status >= 400) {
      const result = JSON.parse(response.body) as { message?: string | null };
      throw new Error(result.message || 'Could not complete the simulator request.');
    }
  } catch (error) {
    if (actionContext === simulatorContextVersion) {
      simulatorError = error instanceof Error ? error.message : 'Could not reach the simulator service.';
    }
  } finally {
    simulatorPending = false;
    simulatorPendingMessage = '';
    void loadSimulator(!!simulatorError);
    render();
  }
}

function canAccess(): boolean {
  return !!sessionID && state.status === 'live' && !!state.selectedSerial;
}

function invalidateAccess(): void {
  accessVersion++;
  access = null;
  accessError = null;
}

async function loadAccess(): Promise<void> {
  invalidateAccess();
  if (!canAccess()) { render(); return; }
  const version = accessVersion;
  const currentSession = sessionID!;
  const serial = state.selectedSerial;
  render();
  try {
    const response = await host.serviceRequest({ method: 'GET', path: `/agent-access?sessionID=${encodeURIComponent(currentSession)}` });
    const result = JSON.parse(response.body) as AgentAccess;
    if (response.status >= 400) throw new Error(result.message || 'Could not load agent access.');
    if (typeof result.enabled !== 'boolean' || (result.enabled && (typeof result.target !== 'string' || result.serial !== serial))) {
      throw new Error('Agent access is unavailable for this mirror. Try Refresh.');
    }
    if (version === accessVersion) {
      access = result;
      accessError = !result.enabled && result.message ? result.message : null;
    }
  } catch (error) {
    if (version === accessVersion) accessError = error instanceof Error ? error.message : 'Could not load agent access.';
  } finally {
    if (version === accessVersion) render();
  }
}

function setContext(nextSession: string | null, nextDirectory: string | null): boolean {
  if (sessionID === nextSession && directory === nextDirectory) return false;
  cancelAutoMirror();
  const sessionChanged = sessionID !== nextSession;
  sessionID = nextSession;
  directory = nextDirectory;
  simulatorContextVersion++;
  bindReady = false;
  bindError = null;
  simulatorError = null;
  if (sessionChanged) void loadAccess();
  simulator = null;
  void loadSimulator();
  void bindSimulator();
  return true;
}

function updateHeight(): void {
  const height = Math.ceil(dock.getBoundingClientRect().height);
  if (height === lastHeight) return;
  lastHeight = height;
  void host.setHeight(height).catch(() => {});
}

function render(): void {
  const previouslySelectedDevice = state.devices.find(device => deviceKey(device.serial) === chosen);
  if (previouslySelectedDevice && mappedAvd(previouslySelectedDevice.serial)) chosen = keyForSerial(previouslySelectedDevice.serial);
  select.replaceChildren();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = loaded && !state.devices.length && !avds.length ? 'No devices available' : 'Select a device';
  select.append(placeholder);
  for (const avd of avds) {
    const option = document.createElement('option');
    option.value = avdKey(avd.name);
    const connected = !!avd.serial && mappedAvd(avd.serial) === avd;
    option.textContent = `${avd.name} · ${avd.status === 'stopping' ? 'Stopping' : connected ? 'Connected' : avd.status === 'running' ? 'Starting' : 'Emulator'}`;
    select.append(option);
  }
  for (const device of state.devices) {
    if (mappedAvd(device.serial)) continue;
    const option = document.createElement('option');
    option.value = deviceKey(device.serial);
    option.textContent = device.label || device.serial;
    select.append(option);
  }
  if (![...select.options].some(option => option.value === chosen)) chosen = state.selectedSerial ? keyForSerial(state.selectedSerial) : '';
  if (![...select.options].some(option => option.value === chosen)) chosen = '';
  select.value = chosen;
  select.disabled = busy || (!state.devices.length && !avds.length);
  const selected = selectedAvd();
  const serial = selectedSerial();
  const canStartAvd = selected?.status === 'idle' && !selected.serial;
  const canStopAvd = selected?.status === 'running' && !!selected.runID;
  avdPower.hidden = !canStartAvd && !canStopAvd;
  avdPower.disabled = avdLoading || avdPending || !avdLoaded;
  avdPower.dataset.action = canStopAvd ? 'stop' : 'start';
  const avdAction = canStopAvd ? 'Power off emulator' : 'Start emulator';
  avdPower.setAttribute('aria-label', `${avdAction}${selected ? ` (${selected.name})` : ''}`);
  avdPower.title = `${avdAction}${selected ? ` (${selected.name})` : ''}. ${canStopAvd ? 'This powers off the emulator, not just mirroring.' : 'Mirroring starts automatically when Android is ready, if no other mirror is active.'}`;
  avdStatus.classList.toggle('error', !!avdError && !!selected);
  avdStatus.textContent = selected ? (avdError || (avdPending ? 'Sending emulator request…'
    : selected.status === 'stopping' ? 'Powering off emulator…'
    : autoWaiting === selected.name ? 'Waiting for the emulator to connect. Mirroring will start automatically…'
    : selected.status === 'running' && !serial ? 'After Android boots, refresh devices to start mirroring manually.'
    : selected.status === 'idle' && selected.serial ? 'This emulator was started outside this panel. You can mirror it, but cannot power it off here.'
    : '')) : '';
  qualitySelect.value = String(chosenQuality);
  qualitySelect.disabled = busy;
  const restart = state.status === 'live' && serial === state.selectedSerial && !!serial;
  const startLabel = restart ? 'Restart mirroring' : 'Start mirroring';
  const ownedSimulator = !!serial && simulator?.serial === serial && !!simulator.runID;
  const ownershipKnown = !!simulator && (!simulator.runID || !!simulator.serial);
  const startHint = ownedSimulator
    ? 'The chat that launched this simulator and its child sessions can get agent access.'
    : !ownershipKnown
      ? 'Agent access depends on the device and the chat that started the simulator.'
      : sessionID
        ? 'Agents in this chat and its child sessions can read the screen and control the device.'
        : 'No chat is open. Mirroring will be manual only.';
  start.title = `${startLabel}. ${startHint}`;
  start.setAttribute('aria-label', startLabel);
  startDescription.textContent = startHint;
  qualityHint.textContent = qualityPending && restart ? 'Restart mirroring to apply the selected scale.' : '';
  start.disabled = busy || !serial;
  refresh.disabled = busy;
  mirrorControls.hidden = !serial || autoWaiting === selected?.name;
  stop.hidden = !serial || serial !== state.selectedSerial || (state.status !== 'live' && state.status !== 'starting');
  stop.disabled = busy;
  simulatorControls.hidden = !simulator?.runID;
  simulatorStop.hidden = !simulator?.runID;
  const powerLabel = `Power off owned simulator${simulator?.serial ? ` (${simulator.serial})` : ''}`;
  simulatorStop.setAttribute('aria-label', powerLabel);
  simulatorStop.title = `${powerLabel}. This stops the simulator, not just mirroring.`;
  simulatorStop.disabled = simulatorPending || simulator?.status === 'stopping';
  navigation.forEach(button => { button.disabled = busy || state.status !== 'live' || !state.selectedSerial; });
  status.dataset.status = localError ? 'error' : state.status;
  const statusText = localError ? 'Error' : !loaded ? 'Loading devices' : ({
    idle: 'Not mirroring', starting: 'Connecting', live: 'Mirroring', error: 'Error',
  } as const)[state.status];
  const activeSerial = (state.status === 'live' || state.status === 'starting') ? state.selectedSerial : null;
  const activeLabel = state.devices.find(device => device.serial === activeSerial)?.label;
  const activeDevice = activeLabel || activeSerial;
  const sourceText = state.source === 'video' ? 'Video' : state.source === 'snapshots' ? 'Snapshots' : null;
  const displayStatus = sourceText && state.status === 'live' ? `${statusText} · ${sourceText}` : statusText;
  status.textContent = activeDevice && activeSerial !== serial ? `${displayStatus} · ${activeDevice}` : displayStatus;
  status.title = [
    activeDevice ? `${displayStatus} · ${activeDevice}` : displayStatus,
    'Controls: ADB. Video: ADB screenrecord + FFmpeg. Fallback: ADB screenshots.',
  ].join('\n');
  message.classList.toggle('error', !!localError || state.status === 'error' || !!simulatorError || !!bindError || simulator?.status === 'error');
  message.textContent = localError || simulatorError || bindError || (simulator?.status === 'error' ? simulator.message || 'Simulator launch failed.' : null)
    || (simulatorPending ? simulatorPendingMessage : simulator?.status === 'starting' ? 'Starting simulator…' : simulator?.status === 'stopping' ? 'Stopping simulator…' : null)
    || state.message
    || (loaded && !state.devices.length && !avds.length
    ? 'No authorized devices found. Connect and authorize a device, then click Refresh.'
    : state.selectedSerial && !state.devices.some(device => device.serial === state.selectedSerial)
      ? 'The selected device is disconnected. Click Refresh to update the list.'
      : '');
  agentHint.classList.toggle('error', !!accessError);
  agentHint.textContent = accessError ? `Agent access: ${accessError}` : access?.enabled
    ? 'This chat and its child sessions have agent access. While you control the device, agents can only read.'
    : bindReady && simulator?.status === 'idle' && state.status === 'idle'
      ? 'Ask this chat’s agent to launch a simulator.'
      : '';
}

async function request(path: string, body?: object): Promise<void> {
  if (busy) return;
  busy = true;
  localError = null;
  const version = transitionVersion;
  render();
  try {
    const response = await host.serviceRequest({
      method: body ? 'POST' : 'GET',
      path,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const next = JSON.parse(response.body) as State;
    if (response.status >= 400 && !Array.isArray(next.devices)) {
      throw new Error(next.message || 'The Android Devices service could not complete the request.');
    }
    if (!Array.isArray(next.devices) || !['idle', 'starting', 'live', 'error'].includes(next.status)) {
      throw new Error('Invalid service response');
    }
    state = version === transitionVersion ? next : { ...next, selectedSerial: state.selectedSerial, status: state.status, message: state.message, quality: state.quality, source: state.source };
    loaded = true;
    if (!chosen && state.selectedSerial) chosen = keyForSerial(state.selectedSerial);
    if (path === '/select' && response.status < 400) qualityPending = false;
    if (qualityPending && chosenQuality === state.quality) qualityPending = false;
    if (!qualityPending) chosenQuality = state.quality;
    if (response.status >= 400) localError = next.message || (path === '/navigation'
      ? 'Navigation failed. Check the device connection and try again.'
      : 'The Android Devices service could not complete the request.');
  } catch (error) {
    localError = path === '/avds/mirror'
      ? `${error instanceof Error ? error.message : 'Automatic mirroring failed.'} Start mirroring manually.`
      : path === '/navigation'
      ? 'Could not send navigation. Check the device connection and try again.'
      : 'Could not reach the Android Devices service. Try clicking Refresh.';
  } finally {
    busy = false;
    render();
    if (path === '/state' || path === '/select' || path === '/stop') void loadAccess();
    if (refreshPending) { refreshPending = false; void request('/state'); }
  }
}

select.addEventListener('change', () => { cancelAutoMirror(); chosen = select.value; void loadAccess(); });
qualitySelect.addEventListener('change', () => {
  chosenQuality = Number(qualitySelect.value) as Quality;
  qualityPending = chosenQuality !== state.quality;
  render();
});
start.addEventListener('click', () => { const serial = selectedSerial(); if (serial) { cancelAutoMirror(); invalidateAccess(); void request('/select', { serial, quality: chosenQuality, sessionID }); } });
refresh.addEventListener('click', () => { void request('/state'); void loadSimulator(); void bindSimulator(); void loadAvds(); });
stop.addEventListener('click', () => { cancelAutoMirror(); invalidateAccess(); void request('/stop', {}); });
simulatorStop.addEventListener('click', () => {
  const runID = simulator?.runID;
  if (runID) void changeSimulator('/simulator/stop', { runID });
});
avdPower.addEventListener('click', () => {
  const selected = selectedAvd();
  if (!avdLoaded || avdLoading || avdPending) return;
  if (selected?.status === 'running' && selected.runID) void changeAvd('/avds/stop', { runID: selected.runID });
  else if (selected?.status === 'idle' && !selected.serial) void changeAvd('/avds/start', { name: selected.name });
});
navigation.forEach(button => button.addEventListener('click', () => {
  const action = button.dataset.navigation;
  if (state.status === 'live' && state.selectedSerial && (action === 'back' || action === 'home' || action === 'recents' || action === 'volume-down' || action === 'volume-up')) {
    void request('/navigation', { action, serial: state.selectedSerial });
  }
}));

host.onServiceEvent(({ topic, data }) => {
  if (topic === 'android-devices-avds-changed') {
    void loadAvds(!!avdError);
    return;
  }
  if (topic === 'android-devices-simulator-changed') {
    void loadSimulator();
    return;
  }
  if (topic === 'android-devices-agent-access-changed') {
    if (!data || typeof data !== 'object' || !sessionID || (data as { sessionID?: unknown }).sessionID !== sessionID) return;
    void loadAccess();
    return;
  }
  if (topic !== 'android-devices-status' || !data || typeof data !== 'object') return;
  const update = data as Transition;
  if (!['idle', 'starting', 'live', 'error'].includes(update.status)) return;
  const previous = state;
  const transitionChanged = update.selectedSerial !== previous.selectedSerial || update.status !== previous.status || update.message !== previous.message;
  transitionVersion++;
  state = { ...state, selectedSerial: update.selectedSerial, status: update.status, message: update.message, quality: update.quality, source: update.source };
  if (autoWaiting && (update.status === 'live' || update.status === 'starting')) cancelAutoMirror();
  if (qualityPending && chosenQuality === state.quality) qualityPending = false;
  if (!qualityPending) chosenQuality = state.quality;
  if (update.selectedSerial && (!chosen || chosen === keyForSerial(previous.selectedSerial || ''))) chosen = keyForSerial(update.selectedSerial);
  if (transitionChanged) {
    localError = null;
    void loadAccess();
  } else {
    render();
  }
});

host.onSession(session => { setContext(session?.id ?? null, directory); });
host.onDirectory(next => { setContext(sessionID, next); });
host.onReady(ready => {
  applyHostReady(ready, document.documentElement);
  const contextChanged = setContext(ready.session?.id ?? null, ready.directory);
  if (!started) {
    started = true;
    new ResizeObserver(updateHeight).observe(dock);
    updateHeight();
    void request('/state');
    void loadAvds();
    if (!contextChanged) {
      void loadSimulator();
      void bindSimulator();
    }
  }
});

render();
