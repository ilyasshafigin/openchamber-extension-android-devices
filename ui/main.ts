import { connectHost } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';

type Status = 'idle' | 'starting' | 'live' | 'error';
type Source = 'video' | 'snapshots' | null;
type Device = { serial: string; label: string; transportID: string | null };
type State = { devices: Device[]; selectedSerial: string | null; status: Status; message: string | null; source: Source; gestureMode: 'buffered' | 'live'; rotation?: boolean; screenPower?: boolean; frozen?: boolean; recording?: boolean; recordingMode?: 'waiting' | 'stream' | 'frames' | 'simulator'; recordingStartID?: string };
type Transition = Pick<State, 'selectedSerial' | 'status' | 'message' | 'source' | 'gestureMode' | 'rotation' | 'screenPower' | 'frozen' | 'recording' | 'recordingMode' | 'recordingStartID'>;
type AgentAccess = { enabled: boolean; target: string | null; serial: string | null; message?: string };
type FormFactor = 'phone' | 'wear' | 'tv';
type SimulatorState = { status: 'idle' | 'starting' | 'running' | 'error' | 'stopping'; serial: string | null; runID: string | null; message: string | null; showTaps?: boolean; available?: boolean; formFactor?: FormFactor; transportID?: string };
type Avd = { name: string; runID: string | null; status: 'idle' | 'running' | 'stopping'; serial: string | null; transportID: string | null; externalStopTransportID?: string };

function recordingIsWaiting(current: Pick<State, 'recording' | 'recordingMode'>): boolean {
  return current.recordingMode === 'waiting' || (current.recordingMode === 'simulator' && !current.recording);
}

const host = connectHost();
const dock = document.querySelector<HTMLElement>('.dock')!;
const select = document.querySelector<HTMLSelectElement>('#device')!;
const start = document.querySelector<HTMLButtonElement>('#start')!;
const startDescription = document.querySelector<HTMLElement>('#start-description')!;
const refresh = document.querySelector<HTMLButtonElement>('#refresh')!;
const stop = document.querySelector<HTMLButtonElement>('#stop')!;
const mirrorControls = document.querySelector<HTMLElement>('#mirror-controls')!;
const simulatorControls = document.querySelector<HTMLElement>('#simulator-controls')!;
const simulatorStop = document.querySelector<HTMLButtonElement>('#simulator-stop')!;
const navigation = document.querySelectorAll<HTMLButtonElement>('[data-navigation]');
const screenPower = document.querySelector<HTMLButtonElement>('[data-navigation="screen-power"]')!;
const dpadToggle = document.querySelector<HTMLButtonElement>('#dpad-toggle')!;
const gestureMode = document.querySelector<HTMLButtonElement>('#gesture-mode')!;
const showTaps = document.querySelector<HTMLButtonElement>('#show-taps')!;
const dpadButtons = document.querySelector<HTMLElement>('#dpad-buttons')!;
const screenshot = document.querySelector<HTMLButtonElement>('#screenshot')!;
const freeze = document.querySelector<HTMLButtonElement>('#freeze')!;
const record = document.querySelector<HTMLButtonElement>('#record')!;
const screenshotResult = document.querySelector<HTMLElement>('#screenshot-result')!;
const status = document.querySelector<HTMLElement>('#status')!;
const message = document.querySelector<HTMLElement>('#message')!;
const agentHint = document.querySelector<HTMLElement>('#agent-hint')!;
const avdPower = document.querySelector<HTMLButtonElement>('#avd-power')!;
const avdStatus = document.querySelector<HTMLElement>('#avd-status')!;

let state: State = { devices: [], selectedSerial: null, status: 'idle', message: null, source: null, gestureMode: 'buffered' };
let chosen = '';
let busy = false;
let loaded = false;
let started = false;
let transitionVersion = 0;
let recordingRequestVersion = 0;
let recordingStartPending = false;
let recordingCancelPending = false;
let recordingStopPending = false;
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
let showTapsPending = false;
let showTapsRequestVersion = 0;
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
type ExternalStopTarget = { name: string; serial: string; transportID: string };
let externalStopVersion = 0;
let externalStopTarget: ExternalStopTarget | null = null;
let externalStopConfirmation: { id: string; expiresAt: number } | null = null;
let externalStopTimer: ReturnType<typeof setTimeout> | null = null;
let autoVersion = 0;
let autoWaiting = '';
const avdKey = (name: string): string => `avd:${name}`;
const deviceKey = (serial: string): string => `device:${serial}`;
const simulatorKey = (form: FormFactor): string => `simulator:${form}`;
const simulatorForms: { form: FormFactor; label: string }[] = [
  { form: 'phone', label: 'Phone' }, { form: 'wear', label: 'Watch' }, { form: 'tv', label: 'TV' },
];

function selectedSimulatorForm(): FormFactor | null {
  return simulatorForms.find(item => simulatorKey(item.form) === chosen)?.form ?? null;
}

function blankSimulatorSerial(): string | null {
  return simulator?.formFactor && simulator.runID && simulator.serial ? simulator.serial : null;
}

function mappedAvd(serial: string): Avd | undefined {
  const matches = avds.filter(avd => avd.serial === serial);
  return matches.length === 1 ? matches[0] : undefined;
}

function selectedAvd(): Avd | undefined {
  return avds.find(avd => avdKey(avd.name) === chosen);
}

function selectedSerial(): string | null {
  const form = selectedSimulatorForm();
  if (form) {
    const serial = simulator?.formFactor === form && simulator.runID ? simulator.serial : null;
    return serial && state.devices.some(device => device.serial === serial) ? serial : null;
  }
  const avd = selectedAvd();
  const serial = avd ? (avd.serial && mappedAvd(avd.serial) === avd ? avd.serial : null)
    : state.devices.find(device => deviceKey(device.serial) === chosen)?.serial;
  return serial && state.devices.some(device => device.serial === serial) ? serial : null;
}

function selectedMirrorTarget(): { serial: string; transportID: string | null } | null {
  const serial = selectedSerial();
  if (!serial) return null;
  const matches = state.devices.filter(device => device.serial === serial);
  if (matches.length !== 1) return null;
  if (selectedSimulatorForm()) {
    const transportID = simulator?.transportID;
    return typeof transportID === 'string' && !!transportID && matches[0].transportID === transportID
      ? { serial, transportID } : null;
  }
  const avd = selectedAvd();
  if (avd) {
    const transportID = avd.transportID;
    return typeof transportID === 'string' && !!transportID && matches[0].transportID === transportID
      ? { serial, transportID } : null;
  }
  const transportID = matches[0].transportID;
  return transportID === null || (typeof transportID === 'string' && !!transportID)
    ? { serial, transportID } : null;
}

function keyForSerial(serial: string): string {
  if (serial === blankSimulatorSerial() && simulator?.formFactor) return simulatorKey(simulator.formFactor);
  const avd = mappedAvd(serial);
  return avd ? avdKey(avd.name) : deviceKey(serial);
}

function externalTarget(avd: Avd | undefined): ExternalStopTarget | null {
  if (!avd || avd.runID || avd.status === 'stopping' || !avd.serial
    || selectedSerial() !== avd.serial || !avd.externalStopTransportID) return null;
  return { name: avd.name, serial: avd.serial, transportID: avd.externalStopTransportID };
}

function sameExternalTarget(a: ExternalStopTarget | null, b: ExternalStopTarget | null): boolean {
  return !!a && !!b && a.name === b.name && a.serial === b.serial && a.transportID === b.transportID;
}

function cancelExternalStop(): void {
  externalStopVersion++;
  externalStopTarget = null;
  externalStopConfirmation = null;
  if (externalStopTimer !== null) clearTimeout(externalStopTimer);
  externalStopTimer = null;
}

async function prepareExternalStop(target: ExternalStopTarget): Promise<void> {
  cancelExternalStop();
  externalStopTarget = target;
  const version = externalStopVersion;
  const startedAt = Date.now();
  avdPending = true;
  avdError = null;
  render();
  try {
    const response = await host.serviceRequest({ method: 'POST', path: '/avds/prepare-stop', body: JSON.stringify(target) });
    if (version !== externalStopVersion || !sameExternalTarget(target, externalTarget(selectedAvd()))) return;
    const result = JSON.parse(response.body) as { confirmationID?: unknown; expiresInMs?: unknown; message?: string };
    if (response.status < 200 || response.status >= 300) throw new Error(result.message || 'Could not prepare emulator power off.');
    if (typeof result.confirmationID !== 'string' || !result.confirmationID
      || typeof result.expiresInMs !== 'number' || !Number.isFinite(result.expiresInMs) || result.expiresInMs <= 0) {
      throw new Error('Invalid emulator confirmation.');
    }
    const expiresAt = startedAt + result.expiresInMs;
    if (expiresAt <= Date.now()) throw new Error('Confirmation expired. Try again.');
    externalStopConfirmation = { id: result.confirmationID, expiresAt };
    externalStopTimer = setTimeout(() => {
      if (version !== externalStopVersion) return;
      cancelExternalStop();
      render();
    }, expiresAt - Date.now());
  } catch (error) {
    if (version === externalStopVersion) {
      cancelExternalStop();
      avdError = error instanceof Error ? error.message : 'Could not prepare emulator power off.';
    }
  } finally {
    avdPending = false;
    render();
  }
}

async function confirmExternalStop(): Promise<void> {
  const confirmation = externalStopConfirmation;
  if (!confirmation || confirmation.expiresAt <= Date.now()
    || !sameExternalTarget(externalStopTarget, externalTarget(selectedAvd()))) {
    cancelExternalStop();
    render();
    return;
  }
  cancelExternalStop();
  cancelAutoMirror();
  avdPending = true;
  avdError = null;
  ++avdVersion;
  avdLoading = false;
  render();
  try {
    const response = await host.serviceRequest({ method: 'POST', path: '/avds/stop-external', body: JSON.stringify({ confirmationID: confirmation.id }) });
    const result = JSON.parse(response.body) as { ok?: boolean; message?: string };
    if (response.status < 200 || response.status >= 300 || result.ok !== true) throw new Error(result.message || 'Could not power off emulator.');
    void request('/state');
  } catch (error) {
    avdError = error instanceof Error ? error.message : 'Could not power off emulator.';
  } finally {
    avdPending = false;
    void loadAvds(!!avdError);
  }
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
       && ['idle', 'running', 'stopping'].includes(avd.status)
       && (avd.externalStopTransportID === undefined || (typeof avd.externalStopTransportID === 'string' && !!avd.externalStopTransportID)))) throw new Error('Invalid emulator list.');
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
        await request('/avds/mirror', { runID });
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
      || (result.message !== null && typeof result.message !== 'string')
      || (result.showTaps !== undefined && typeof result.showTaps !== 'boolean')
      || (result.available !== undefined && typeof result.available !== 'boolean')
      || (result.transportID !== undefined && (typeof result.transportID !== 'string' || !/^[0-9]+$/.test(result.transportID)))
      || (result.formFactor !== undefined && !['phone', 'wear', 'tv'].includes(result.formFactor))) {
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

async function changeShowTaps(serial: string, runID: string, enabled: boolean): Promise<void> {
  if (showTapsPending || busy) return;
  const version = ++showTapsRequestVersion;
  const context = simulatorContextVersion;
  let actionError: string | null = null;
  showTapsPending = true;
  localError = null;
  // Discard a state read started before this change.
  ++simulatorVersion;
  render();
  try {
    const response = await host.serviceRequest({
      method: 'POST', path: '/mirror/show-taps', body: JSON.stringify({ serial, enabled }),
    });
    const result = JSON.parse(response.body) as { ok?: boolean; message?: string };
    if (response.status < 200 || response.status >= 300 || result.ok !== true) {
      throw new Error(result.message || 'Could not change show taps.');
    }
  } catch (error) {
    actionError = error instanceof Error ? error.message : 'Could not change show taps.';
  } finally {
    if (version === showTapsRequestVersion && context === simulatorContextVersion) {
      // The POST only acknowledges the request; the simulator remains the source of truth.
      await loadSimulator(!!simulatorError);
      if (version === showTapsRequestVersion && context === simulatorContextVersion) {
        if (actionError && simulator?.runID === runID && simulator.serial === serial
          && state.status === 'live' && state.selectedSerial === serial) localError = actionError;
        showTapsPending = false;
        render();
      }
    }
  }
}

async function changeSimulator(path: string, body: object): Promise<void> {
  if (simulatorPending) return;
  simulatorPending = true;
  simulatorPendingMessage = path === '/simulator/start' ? 'Starting simulator…' : 'Stopping simulator…';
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
    await loadSimulator(!!simulatorError);
    simulatorPending = false;
    simulatorPendingMessage = '';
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
  cancelExternalStop();
  cancelAutoMirror();
  const sessionChanged = sessionID !== nextSession;
  sessionID = nextSession;
  directory = nextDirectory;
  simulatorContextVersion++;
  showTapsRequestVersion++;
  showTapsPending = false;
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
  if (previouslySelectedDevice && (mappedAvd(previouslySelectedDevice.serial) || previouslySelectedDevice.serial === blankSimulatorSerial())) chosen = keyForSerial(previouslySelectedDevice.serial);
  select.replaceChildren();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Select a device';
  select.append(placeholder);
  for (const item of simulatorForms) {
    const option = document.createElement('option');
    option.value = simulatorKey(item.form);
    option.textContent = `Simulator · ${item.label}`;
    select.append(option);
  }
  for (const avd of avds) {
    if (avd.serial && avd.serial === blankSimulatorSerial()) continue;
    const option = document.createElement('option');
    option.value = avdKey(avd.name);
    const connected = !!avd.serial && mappedAvd(avd.serial) === avd;
    option.textContent = `${avd.name} · ${avd.status === 'stopping' ? 'Stopping' : connected ? 'Connected' : avd.status === 'running' ? 'Starting' : 'Emulator'}`;
    select.append(option);
  }
  for (const device of state.devices) {
    if (mappedAvd(device.serial) || device.serial === blankSimulatorSerial()) continue;
    const option = document.createElement('option');
    option.value = deviceKey(device.serial);
    option.textContent = device.label || device.serial;
    select.append(option);
  }
  if (![...select.options].some(option => option.value === chosen)) chosen = state.selectedSerial ? keyForSerial(state.selectedSerial) : '';
  if (![...select.options].some(option => option.value === chosen)) chosen = '';
  select.value = chosen;
  select.disabled = busy;
  const selected = selectedAvd();
  const selectedForm = selectedSimulatorForm();
  const serial = selectedSerial();
  const mirrorTarget = selectedMirrorTarget();
  const external = externalTarget(selected);
  if (externalStopTarget && !sameExternalTarget(externalStopTarget, external)) cancelExternalStop();
  if (externalStopConfirmation && externalStopConfirmation.expiresAt <= Date.now()) cancelExternalStop();
  const confirmingExternalStop = !!externalStopConfirmation;
  const canStartAvd = selected?.status === 'idle' && !selected.serial;
  const canStopAvd = selected?.status === 'running' && !!selected.runID;
  const matchingSimulator = !!selectedForm && simulator?.formFactor === selectedForm && !!simulator.runID;
  const simulatorCanStart = !!selectedForm && simulator?.available === true && !simulator.runID
    && (simulator.status === 'idle' || simulator.status === 'error')
    && (state.status === 'idle' || state.status === 'error');
  avdPower.hidden = !selectedForm && !canStartAvd && !canStopAvd && !external;
  avdPower.disabled = selectedForm
    ? simulatorPending || !simulator || (matchingSimulator ? simulator.status === 'stopping' : !simulatorCanStart)
    : avdLoading || avdPending || !avdLoaded;
  avdPower.dataset.action = (selectedForm ? matchingSimulator : canStopAvd || external) ? 'stop' : 'start';
  const avdAction = selectedForm ? (matchingSimulator ? 'Power off simulator' : 'Start simulator')
    : confirmingExternalStop ? 'Confirm power off emulator' : canStopAvd || external ? 'Power off emulator' : 'Start emulator';
  const powerName = selectedForm ? `Simulator · ${simulatorForms.find(item => item.form === selectedForm)!.label}` : selected?.name;
  avdPower.setAttribute('aria-label', `${avdAction}${powerName ? ` (${powerName})` : ''}`);
  const startAccessHint = sessionID
    ? 'After mirroring starts and the first frame arrives, this chat and its child sessions get agent access where supported; otherwise mirroring is manual.'
    : 'No chat is open. Mirroring will be manual only.';
  avdPower.title = selectedForm
    ? `${avdAction}. ${matchingSimulator ? 'This powers off the simulator, not just mirroring.' : simulator?.available !== true ? 'Android Simulator is not available. Install it, then refresh.' : simulator?.runID ? 'Power off the current simulator first.' : state.status === 'live' || state.status === 'starting' ? 'Stop mirroring before starting a simulator.' : `Starts a blank simulator and mirroring. ${startAccessHint}`}`
    : `${avdAction}${selected ? ` (${selected.name})` : ''}. ${canStopAvd || external ? 'This powers off the emulator, not just mirroring.' : `Mirroring starts automatically when Android is ready, if no other mirror is active. ${startAccessHint}`}`;
  avdStatus.classList.toggle('error', !!selected && !!avdError);
  avdStatus.textContent = selectedForm ? (simulatorPending
    || (matchingSimulator && (simulator?.status === 'starting' || simulator?.status === 'stopping')) ? ''
    : !simulator ? 'Simulator status unavailable. Click Refresh to retry.'
    : simulator.available !== true && !matchingSimulator ? 'Android Simulator is not available. Install it, then click Refresh.'
    : simulator.runID && !matchingSimulator ? 'Power off the current simulator before starting another.'
    : matchingSimulator && !serial ? 'Waiting for the simulator to connect. Click Refresh if needed.'
    : matchingSimulator ? (sessionID && !(access?.enabled && access.serial === serial) ? 'Agent access is granted after the first frame when supported. Start or restart mirroring to grant access to this chat.' : '')
    : state.status === 'live' || state.status === 'starting' ? 'Stop mirroring before starting a simulator.' : '')
    : selected ? (avdError || (confirmingExternalStop ? `Power off ${selected.name}? Press the power button again to confirm, or select another device to cancel.`
    : avdPending ? 'Sending emulator request…'
    : selected.status === 'stopping' ? 'Powering off emulator…'
    : autoWaiting === selected.name ? 'Waiting for the emulator to connect. Mirroring will start automatically…'
    : selected.status === 'running' && !serial ? 'After Android boots, refresh devices to start mirroring manually.'
    : selected.status === 'idle' && selected.serial && !external ? 'This emulator was started outside this panel. You can mirror it, but cannot power it off here.'
    : '')) : '';
  const restart = state.status === 'live' && serial === state.selectedSerial && !!serial;
  const startLabel = restart ? 'Restart mirroring' : 'Start mirroring';
  const ownedSimulator = !!serial && simulator?.serial === serial && !!simulator.runID;
  const ownershipKnown = !!simulator && (!simulator.runID || !!simulator.serial);
  const startHint = serial && !mirrorTarget
    ? 'Device connection changed or is ambiguous. Click Refresh before starting mirroring.'
    : mirrorTarget?.transportID === null
      ? 'Manual mirroring only. This device does not report an ADB transport ID.'
      : selectedForm && ownedSimulator
        ? sessionID ? 'Start or restart mirroring to give this chat and its child sessions agent access.' : 'No chat is open. Mirroring will be manual only.'
      : ownedSimulator
        ? 'The chat that launched this simulator and its child sessions can get agent access.'
        : !ownershipKnown
          ? 'Agent access depends on the device and the chat that started the simulator.'
          : sessionID
            ? 'Agents in this chat and its child sessions can read the screen and control the device.'
            : 'No chat is open. Mirroring will be manual only.';
  start.title = `${startLabel}. ${startHint}`;
  start.setAttribute('aria-label', startLabel);
  start.querySelector('[data-start-icon]')!.toggleAttribute('hidden', restart);
  start.querySelector('[data-restart-icon]')!.toggleAttribute('hidden', !restart);
  startDescription.textContent = startHint;
  start.disabled = busy || !mirrorTarget;
  refresh.disabled = busy;
  const targetControlsVisible = !!serial && autoWaiting !== selected?.name;
  const activeMirror = state.status === 'live' && !!state.selectedSerial;
  mirrorControls.hidden = !targetControlsVisible && !activeMirror;
  start.hidden = !targetControlsVisible;
  freeze.hidden = !targetControlsVisible && !activeMirror;
  stop.hidden = !targetControlsVisible || serial !== state.selectedSerial || (state.status !== 'live' && state.status !== 'starting');
  stop.disabled = busy;
  simulatorControls.hidden = !simulator?.runID || !!simulator.formFactor;
  simulatorStop.hidden = !simulator?.runID || !!simulator.formFactor;
  const powerLabel = `Power off owned simulator${simulator?.serial ? ` (${simulator.serial})` : ''}`;
  simulatorStop.setAttribute('aria-label', powerLabel);
  simulatorStop.title = `${powerLabel}. This stops the simulator, not just mirroring.`;
  simulatorStop.disabled = simulatorPending || simulator?.status === 'stopping';
  const navigationUnavailable = state.status !== 'live' || !state.selectedSerial || state.frozen === true;
  navigation.forEach(button => { button.disabled = busy || navigationUnavailable; });
  gestureMode.disabled = busy || navigationUnavailable;
  gestureMode.setAttribute('aria-pressed', String(state.gestureMode === 'live'));
  const showTapsAvailable = state.status === 'live' && !!state.selectedSerial
    && simulator?.status === 'running' && !!simulator.runID
    && simulator.serial === state.selectedSerial && typeof simulator.showTaps === 'boolean';
  showTaps.hidden = !showTapsAvailable;
  showTaps.disabled = busy || !loaded || showTapsPending || simulatorPending || navigationUnavailable;
  showTaps.setAttribute('aria-pressed', String(simulator?.showTaps === true));
  screenPower.hidden = state.status !== 'live' || state.screenPower !== true;
  dpadToggle.disabled = busy || navigationUnavailable;
  if (navigationUnavailable) {
    dpadButtons.hidden = true;
    dpadToggle.setAttribute('aria-expanded', 'false');
  }
  document.querySelectorAll<HTMLButtonElement>('[data-rotation]').forEach(button => { button.hidden = state.status !== 'live' || state.rotation !== true; });
  screenshot.disabled = busy || state.status !== 'live' || !state.selectedSerial || state.frozen === true;
  const recordingWaiting = recordingIsWaiting(state);
  const recordingInProgress = recordingStartPending || recordingCancelPending || recordingStopPending || recordingWaiting || !!state.recording;
  freeze.disabled = busy || state.status !== 'live' || !state.selectedSerial || (!state.frozen && recordingInProgress);
  freeze.toggleAttribute('data-frozen', !!state.frozen);
  const freezeLabel = state.frozen ? 'Resume mirror' : 'Freeze mirror';
  freeze.setAttribute('aria-label', freezeLabel);
  freeze.title = !state.frozen && recordingInProgress ? 'Freeze unavailable while recording.' : freezeLabel;
  freeze.querySelector('[data-freeze-icon]')!.toggleAttribute('hidden', !!state.frozen);
  freeze.querySelector('[data-resume-icon]')!.toggleAttribute('hidden', !state.frozen);
  const recordingStartFrozen = !!state.frozen && !recordingWaiting && !state.recording;
  record.disabled = busy || state.status !== 'live' || !state.selectedSerial || recordingCancelPending || recordingStopPending
    || recordingStartFrozen || (recordingWaiting ? !state.recordingStartID : recordingStartPending);
  const recordLabel = recordingWaiting ? 'Cancel recording start' : state.recording ? 'Stop recording' : 'Start recording';
  record.setAttribute('aria-label', recordLabel);
  record.title = recordingStartFrozen ? 'Resume the mirror before starting a recording.'
    : state.recordingMode === 'simulator'
    ? `${recordLabel}. MP4. Requires FFmpeg with libx264.`
    : `${recordLabel}. Video is saved to ~/Downloads on the OpenChamber host, without audio. Requires FFmpeg.`;
  record.setAttribute('aria-pressed', String(!!state.recording));
  record.dataset.active = String(!!state.recording);
  record.dataset.waiting = String(recordingWaiting);
  record.querySelector('[data-cancel-recording]')!.toggleAttribute('hidden', !recordingWaiting);
  status.dataset.status = localError ? 'error' : state.status;
  const statusText = localError ? 'Error' : !loaded ? 'Loading devices' : ({
    idle: 'Not mirroring', starting: 'Connecting', live: 'Mirroring', error: 'Error',
  } as const)[state.status];
  const activeSerial = (state.status === 'live' || state.status === 'starting') ? state.selectedSerial : null;
  const activeLabel = state.devices.find(device => device.serial === activeSerial)?.label;
  const activeDevice = activeLabel || activeSerial;
  const sourceText = state.source === 'video' ? 'Video' : state.source === 'snapshots' ? 'Snapshots' : null;
  const recordingStatus = recordingWaiting ? (state.recordingMode === 'simulator' ? 'Preparing Simulator recording' : 'Waiting for video keyframe') : state.recording
    ? state.recordingMode === 'stream' ? 'Recording · live stream' : state.recordingMode === 'frames' ? 'Recording · frame fallback' : state.recordingMode === 'simulator' ? 'Recording · higher frame rate' : 'Recording'
    : recordingStartPending ? 'Preparing recording' : null;
  const displayStatus = [statusText, ...(state.status === 'live' ? [sourceText, state.frozen ? 'Frozen' : null, recordingStatus] : [])].filter(Boolean).join(' · ');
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
      ? 'Select a simulator to start a blank device, or ask this chat’s agent to launch an APK.'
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
      if ((path === '/mirror/freeze' || path === '/mirror/gesture-mode' || path === '/navigation') && typeof next.message === 'string' && next.message) {
        localError = next.message;
        return;
      }
      throw new Error(next.message || 'The Android Devices service could not complete the request.');
    }
    if (!Array.isArray(next.devices) || !['idle', 'starting', 'live', 'error'].includes(next.status)) {
      throw new Error('Invalid service response');
    }
    state = version === transitionVersion ? next : { ...next, selectedSerial: state.selectedSerial, status: state.status, message: state.message, source: state.source, gestureMode: state.gestureMode, rotation: state.rotation, screenPower: state.screenPower, frozen: state.frozen, recording: state.recording, recordingMode: state.recordingMode, recordingStartID: state.recordingStartID };
    loaded = true;
    if (!chosen && state.selectedSerial) chosen = keyForSerial(state.selectedSerial);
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

async function saveScreenshot(serial: string): Promise<void> {
  if (busy) return;
  busy = true;
  localError = null;
  screenshotResult.textContent = '';
  render();
  try {
    const response = await host.serviceRequest({ method: 'POST', path: '/mirror/screenshot', body: JSON.stringify({ serial }) });
    const result = JSON.parse(response.body) as { path?: unknown; message?: string };
    if (response.status < 200 || response.status >= 300) throw new Error(result.message || 'Could not save screenshot.');
    if (typeof result.path !== 'string' || !result.path) throw new Error('Invalid screenshot response.');
    await host.toast({ kind: 'success', message: `Screenshot saved: ${result.path}`, copy: { text: result.path }, persistent: true })
      .catch(() => { screenshotResult.textContent = `Screenshot saved: ${result.path}`; });
  } catch (error) {
    localError = error instanceof Error ? error.message : 'Could not save screenshot.';
  } finally {
    busy = false;
    render();
    if (refreshPending) { refreshPending = false; void request('/state'); }
  }
}

async function changeRecording(serial: string, action: 'start' | 'stop' | 'cancel', startID?: string): Promise<void> {
  if (busy || recordingCancelPending || recordingStopPending || (action === 'start' && recordingStartPending) || (action === 'cancel' && !startID)) return;
  const version = ++recordingRequestVersion;
  if (action === 'start') recordingStartPending = true;
  else if (action === 'cancel') {
    recordingStartPending = false;
    recordingCancelPending = true;
  }
  else {
    recordingStopPending = true;
    busy = true;
  }
  localError = null;
  screenshotResult.textContent = '';
  render();
  try {
    const response = await host.serviceRequest({ method: 'POST', path: '/mirror/recording', body: JSON.stringify({ serial, action, ...(action === 'cancel' ? { startID } : {}) }) });
    const result = JSON.parse(response.body) as { ok?: boolean; path?: unknown; message?: string };
    if (response.status < 200 || response.status >= 300) throw new Error(result.message || 'Could not change recording.');
    if (action !== 'stop' && result.ok !== true) throw new Error('Invalid recording response.');
    if (action === 'stop') {
      if (typeof result.path !== 'string' || !result.path) throw new Error('Invalid recording response.');
      await host.toast({ kind: 'success', message: `Recording saved: ${result.path}`, copy: { text: result.path }, persistent: true })
        .catch(() => { screenshotResult.textContent = `Recording saved: ${result.path}`; });
    }
  } catch (error) {
    if (version === recordingRequestVersion && state.status === 'live' && state.selectedSerial === serial) {
      localError = error instanceof Error ? error.message : 'Could not change recording.';
    }
  } finally {
    if (action === 'start') {
      if (version === recordingRequestVersion) recordingStartPending = false;
    }
    else if (action === 'cancel') recordingCancelPending = false;
    else {
      recordingStopPending = false;
      busy = false;
    }
    render();
    if (action === 'stop' && refreshPending) { refreshPending = false; void request('/state'); }
  }
}

select.addEventListener('change', () => { cancelExternalStop(); cancelAutoMirror(); chosen = select.value; void loadAccess(); });
start.addEventListener('click', () => { const target = selectedMirrorTarget(); if (target) { cancelAutoMirror(); invalidateAccess(); void request('/select', { ...target, sessionID }); } });
refresh.addEventListener('click', () => { cancelExternalStop(); void request('/state'); void loadSimulator(); void bindSimulator(); void loadAvds(); });
stop.addEventListener('click', () => { cancelAutoMirror(); invalidateAccess(); void request('/stop', {}); });
simulatorStop.addEventListener('click', () => {
  const runID = simulator?.runID;
  if (runID) void changeSimulator('/simulator/stop', { runID });
});
avdPower.addEventListener('click', () => {
  const startSessionID = sessionID;
  const form = selectedSimulatorForm();
  if (form) {
    if (avdPower.disabled || simulatorPending || !simulator) return;
    if (simulator.formFactor === form && simulator.runID) {
      void changeSimulator('/simulator/stop', { runID: simulator.runID });
    } else if (simulator.available === true && !simulator.runID
      && (simulator.status === 'idle' || simulator.status === 'error')
      && (state.status === 'idle' || state.status === 'error')) {
      void changeSimulator('/simulator/start', { formFactor: form, ...(startSessionID ? { sessionID: startSessionID } : {}) });
    }
    return;
  }
  const selected = selectedAvd();
  if (!avdLoaded || avdLoading || avdPending) return;
  if (selected?.status === 'running' && selected.runID) void changeAvd('/avds/stop', { runID: selected.runID });
  else if (selected?.status === 'idle' && !selected.serial) void changeAvd('/avds/start', { name: selected.name, ...(startSessionID ? { sessionID: startSessionID } : {}) });
  else {
    const target = externalTarget(selected);
    if (target) {
      if (externalStopConfirmation) void confirmExternalStop();
      else void prepareExternalStop(target);
    }
  }
});
dpadToggle.addEventListener('click', () => {
  dpadButtons.hidden = !dpadButtons.hidden;
  dpadToggle.setAttribute('aria-expanded', String(!dpadButtons.hidden));
});
navigation.forEach(button => button.addEventListener('click', () => {
  const action = button.dataset.navigation;
  if (state.status === 'live' && state.selectedSerial && !state.frozen && (action === 'back' || action === 'home' || action === 'recents' || action === 'volume-down' || action === 'volume-up' || (action === 'screen-power' && state.screenPower === true) || action === 'dpad-up' || action === 'dpad-down' || action === 'dpad-left' || action === 'dpad-right' || action === 'dpad-center' || ((action === 'rotate-left' || action === 'rotate-right') && state.rotation === true))) {
    void request('/navigation', { action, serial: state.selectedSerial });
  }
}));
screenshot.addEventListener('click', () => {
  if (state.status === 'live' && state.selectedSerial && !state.frozen) void saveScreenshot(state.selectedSerial);
});
freeze.addEventListener('click', () => {
  if (!freeze.disabled && state.status === 'live' && state.selectedSerial) void request('/mirror/freeze', { serial: state.selectedSerial, frozen: !state.frozen });
});
gestureMode.addEventListener('click', () => {
  if (state.status === 'live' && state.selectedSerial && !state.frozen) {
    void request('/mirror/gesture-mode', { serial: state.selectedSerial, mode: state.gestureMode === 'live' ? 'buffered' : 'live' });
  }
});
showTaps.addEventListener('click', () => {
  if (!showTaps.disabled && state.status === 'live' && state.selectedSerial && !state.frozen
    && simulator?.status === 'running' && simulator.runID && simulator.serial === state.selectedSerial
    && typeof simulator.showTaps === 'boolean') {
    void changeShowTaps(state.selectedSerial, simulator.runID, !simulator.showTaps);
  }
});
record.addEventListener('click', () => {
  if (!record.disabled && state.status === 'live' && state.selectedSerial) {
    if (recordingIsWaiting(state)) void changeRecording(state.selectedSerial, 'cancel', state.recordingStartID);
    else void changeRecording(state.selectedSerial, state.recording ? 'stop' : 'start');
  }
});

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
  if (update.selectedSerial !== previous.selectedSerial || update.status !== previous.status
    || (recordingIsWaiting(previous) && recordingIsWaiting(update)
      && !!previous.recordingStartID && !!update.recordingStartID && update.recordingStartID !== previous.recordingStartID)) {
    recordingRequestVersion++;
    recordingStartPending = false;
  }
  transitionVersion++;
  state = { ...state, selectedSerial: update.selectedSerial, status: update.status, message: update.message, source: update.source, gestureMode: update.gestureMode, rotation: update.rotation, screenPower: update.screenPower, frozen: update.frozen, recording: update.recording, recordingMode: update.recordingMode, recordingStartID: update.recordingStartID };
  if (autoWaiting && (update.status === 'live' || update.status === 'starting')) cancelAutoMirror();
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
