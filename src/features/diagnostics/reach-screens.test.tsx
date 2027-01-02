/**
 * Smoke tests of the site access check against the demo router: the result page opened from a device,
 * the form, the entry in the Network tab and the row in the device sheet.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { Share } from 'react-native';

import { DEMO_REACH } from '@/api/connection/demo/control';
import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import { getClients } from '@/api/services/clients';
import ReachCheck from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/diagnostics/reach';
import { DeviceContent } from '@/features/devices/DeviceDetail';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

import { DiagnosticsSection } from './DiagnosticsSection';

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: mockPush }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/features/navigation/tabs', () => ({
  ...jest.requireActual('@/features/navigation/tabs'),
  useOpenPage: () => mockPush,
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { Text, View } = jest.requireActual('react-native');
  return {
    Screen: ({ children, headerRight }: { children: ReactNode; headerRight?: ReactNode }) =>
      createElement(View, null, headerRight, children),
    HeaderButton: ({ onPress, accessibilityLabel }: { onPress(): void; accessibilityLabel: string }) =>
      createElement(Text, { onPress }, `header:${accessibilityLabel}`),
  };
});

function wrap(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{ui}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

const macOf = (hostname: string) => getDemoConnection().state.devices.find((d) => d.hostname === hostname)!.mac;

beforeAll(() => {
  initI18n('en');
});

beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  mockPush.mockClear();
  mockParams = {};
});

describe('site access check', () => {
  it('checks at once when opened from a device, shows the evidence and shares the text', async () => {
    mockParams = { mac: macOf(DEMO_REACH.blocked), host: 'www.example.com' };
    await render(wrap(<ReachCheck />));
    await waitFor(() => expect(screen.getByText('The problem may be at: DNS lookup')).toBeTruthy(), {
      timeout: 8_000,
    });
    expect(screen.getAllByText(/^The name is blocked/).length).toBeGreaterThan(0);
    const step = screen.getByTestId('reach-step-dns');
    expect(step.props.accessibilityLabel).toMatch(/^DNS lookup: Problem\. The name is blocked/);
    expect(step.props.accessibilityHint).toBe('Shows the evidence');
    await fireEvent.press(step);
    expect(screen.getByTestId('reach-step-dns').props.accessibilityHint).toBe('Hides the evidence');
    expect(screen.getAllByText(/looked up www\.example\.com \(A\): 0\.0\.0\.0$/).length).toBeGreaterThan(0);

    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    share.mockClear();
    await fireEvent.press(screen.getByText('header:Share the results'));
    expect(share.mock.calls[0][0]).toMatchObject({
      message: expect.stringMatching(/^RouteLink site access check · Pixel-9 → www\.example\.com · Demo router · /),
    });
  }, 20_000);

  it('asks for a device and a site, then checks', async () => {
    await render(wrap(<ReachCheck />));
    await fireEvent.press(screen.getByTestId('reach-run'));
    expect(screen.getByText('Choose a device first')).toBeTruthy();
    expect(screen.getByText('Enter a domain name such as www.example.com')).toBeTruthy();

    await waitFor(() => expect(screen.getByTestId('reach-device')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('reach-device'));
    await waitFor(() => expect(screen.getByText(DEMO_REACH.ok)).toBeTruthy());
    await fireEvent.press(screen.getByText(DEMO_REACH.ok));
    await fireEvent.changeText(screen.getByTestId('reach-host'), 'https://www.example.com/page');
    await fireEvent.press(screen.getByTestId('reach-run'));
    await waitFor(() => expect(screen.getByText('Nothing wrong found')).toBeTruthy(), { timeout: 8_000 });
    // Editing the form afterwards: the result still says what it was for.
    await fireEvent.changeText(screen.getByTestId('reach-host'), 'www.example.org');
    expect(screen.getByText(`Device and site: ${DEMO_REACH.ok} → www.example.com`)).toBeTruthy();
    expect(screen.queryByText(/→ www\.example\.org/)).toBeNull();
  }, 20_000);

  it('says the check failed instead of showing no result', async () => {
    mockParams = { mac: '02:00:00:00:00:99', host: 'www.example.com' };
    await render(wrap(<ReachCheck />));
    await waitFor(() => expect(screen.getByText("Couldn't run the check")).toBeTruthy(), { timeout: 8_000 });
    expect(screen.queryByText('No result yet')).toBeNull();
    expect(screen.getByText(/^The check could not finish: /)).toBeTruthy();
  }, 20_000);

  it('has an entry in the Network tab', async () => {
    await render(wrap(<DiagnosticsSection />));
    await fireEvent.press(screen.getByText('Site access check'));
    expect(mockPush).toHaveBeenCalledWith('/network/diagnostics/reach');
  });

  it('opens from the device sheet with the typed site', async () => {
    const clients = await getClients(getDemoConnection());
    const pixel = clients.find((c) => c.mac === macOf(DEMO_REACH.blocked))!;
    await render(wrap(<DeviceContent client={pixel} clients={clients} />));
    await fireEvent.press(screen.getByTestId('device-reach'));
    await fireEvent.changeText(screen.getByTestId('prompt-input'), 'not a site');
    await fireEvent.press(screen.getByText('Check'));
    expect(screen.getByText('Enter a domain name such as www.example.com')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('prompt-input'), 'https://WWW.example.com/watch?v=1');
    await fireEvent.press(screen.getByText('Check'));
    expect(mockPush).toHaveBeenCalledWith(
      `/network/diagnostics/reach?mac=${encodeURIComponent(pixel.mac)}&host=www.example.com`,
    );
  });
});
