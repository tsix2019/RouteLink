import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { openTerminal, type TerminalHandlers } from '@/api/ssh/client';
import { useRouters, type RouterProfile } from '@/state/routers';

import { droppedInBackground, RESUME_GRACE_MS, useTerminalSession } from './useTerminalSession';

jest.mock('@/api/ssh/client', () => ({
  openTerminal: jest.fn(),
  readHostKey: jest.fn(),
}));

const open = openTerminal as jest.MockedFunction<typeof openTerminal>;

const profile: RouterProfile = {
  id: 'r1',
  name: 'Home',
  baseUrl: 'http://192.168.1.1',
  username: 'root',
  savePassword: true,
  order: 0,
  createdAt: 0,
  sshHostKey: 'SHA256:abc',
};

let appState: AppStateStatus = 'active';
let appStateListener: ((s: AppStateStatus) => void) | null = null;
const setAppState = (s: AppStateStatus) => {
  appState = s;
  appStateListener?.(s);
};

let sessions: TerminalHandlers[] = [];

beforeEach(() => {
  sessions = [];
  appState = 'active';
  Object.defineProperty(AppState, 'currentState', { get: () => appState, configurable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListener = listener as (s: AppStateStatus) => void;
    return { remove: () => (appStateListener = null) } as ReturnType<typeof AppState.addEventListener>;
  });
  useRouters.setState({ routers: [profile], getPassword: async () => 'pw' } as never);
  open.mockReset().mockImplementation(async (_o, h) => {
    sessions.push(h);
    return { id: `s${sessions.length}`, send: jest.fn(), resize: jest.fn(), close: jest.fn(async () => undefined) };
  });
});

async function setup() {
  const printed: string[] = [];
  const output = { current: { write: jest.fn(), print: (t: string) => printed.push(t) } };
  const hook = await renderHook(() =>
    useTerminalSession({
      routerId: 'r1',
      demo: false,
      output,
      size: { current: { cols: 80, rows: 24 } },
      closedLine: 'CLOSED',
      reconnectingLine: 'RECONNECTING',
      keepAlive: { channel: 'SSH', title: 'Open', text: 'host', disconnect: 'Stop' },
    }),
  );
  await act(async () => hook.result.current.connect());
  await waitFor(() => expect(hook.result.current.state.step).toBe('connected'));
  return { hook, printed };
}

describe('useTerminalSession', () => {
  it('hands the keep-alive notification texts to sshOpen', async () => {
    await setup();
    expect(open.mock.calls[0][0]).toMatchObject({
      notifyChannel: 'SSH',
      notifyTitle: 'Open',
      notifyText: 'host',
      notifyDisconnect: 'Stop',
    });
  });

  it('reconnects when the app comes back after the system dropped the connection', async () => {
    const { hook, printed } = await setup();
    await act(async () => setAppState('background'));
    await act(async () => sessions[0].onClose('Broken pipe'));
    expect(hook.result.current.state.step).toBe('closed');
    expect(open).toHaveBeenCalledTimes(1);

    await act(async () => setAppState('active'));
    await waitFor(() => expect(hook.result.current.state.step).toBe('connected'));
    expect(open).toHaveBeenCalledTimes(2);
    expect(printed.join('')).toContain('RECONNECTING');
    expect(printed.join('')).not.toContain('CLOSED');
  });

  it('reconnects right away when the drop is reported just after coming back', async () => {
    const { hook } = await setup();
    await act(async () => setAppState('background'));
    await act(async () => setAppState('active'));
    await act(async () => sessions[0].onClose('Connection reset'));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(hook.result.current.state.step).toBe('connected');
  });

  it('tries only once per return to the app', async () => {
    const { hook } = await setup();
    await act(async () => setAppState('background'));
    await act(async () => setAppState('active'));
    await act(async () => sessions[0].onClose('reset'));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    await act(async () => sessions[1].onClose('reset'));
    expect(open).toHaveBeenCalledTimes(2);
    expect(hook.result.current.state.step).toBe('closed');
  });

  it('leaves a drop in front of the user, or a clean exit, closed', async () => {
    const { hook, printed } = await setup();
    await act(async () => sessions[0].onClose('Broken pipe'));
    expect(hook.result.current.state.step).toBe('closed');
    expect(printed.join('')).toContain('CLOSED');

    await act(async () => hook.result.current.connect());
    await waitFor(() => expect(hook.result.current.state.step).toBe('connected'));
    await act(async () => setAppState('background'));
    // `exit` in the shell, or the notification's Disconnect: no error.
    await act(async () => sessions[1].onClose(undefined));
    await act(async () => setAppState('active'));
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('does not reconnect after the user disconnected', async () => {
    const { hook } = await setup();
    await act(async () => setAppState('background'));
    await act(async () => sessions[0].onClose('Broken pipe'));
    await act(async () => hook.result.current.disconnect());
    await act(async () => setAppState('active'));
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('droppedInBackground', () => {
  it('counts the background and a short grace after coming back', () => {
    expect(droppedInBackground('background', 0, 1_000)).toBe(true);
    expect(droppedInBackground('inactive', 0, 1_000)).toBe(true);
    expect(droppedInBackground('active', 0, 1_000)).toBe(false);
    expect(droppedInBackground('active', 1_000, 1_000 + RESUME_GRACE_MS - 1)).toBe(true);
    expect(droppedInBackground('active', 1_000, 1_000 + RESUME_GRACE_MS)).toBe(false);
  });
});
