/**
 * Storage & Sharing against the demo router: a USB stick mounted at /mnt/sda1 and shared as "usb", an idle
 * NVMe drive. Navigation chrome is stubbed.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import type { ReactNode } from 'react';

import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import EditMount from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/edit/mount';
import EditShare from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/edit/share';
import Storage from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/storage';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockPush = jest.fn();
const mockBack = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: mockBack, canGoBack: () => true }),
  useNavigation: () => ({ dispatch: jest.fn() }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('expo-router/react-navigation', () => ({ usePreventRemove: jest.fn() }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Screen: ({ children, top }: { children: ReactNode; top?: ReactNode }) => createElement(View, null, top, children),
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
const demo = () => getDemoConnection().state;

beforeAll(() => {
  initI18n('en');
});

beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  mockPush.mockClear();
  mockBack.mockClear();
  mockParams = {};
});

describe('storage page', () => {
  it('lists the disks and the share with its address', async () => {
    await render(wrap(<Storage />));
    await waitFor(() => expect(screen.getByTestId('storage-sda1')).toBeTruthy());
    expect(screen.getByTestId('storage-sda1')).toHaveTextContent(/RL-USB \(sda1\)/);
    expect(screen.getByTestId('storage-sda1')).toHaveTextContent(/mounted at \/mnt\/sda1/);
    expect(screen.getByTestId('storage-nvme0n1p1')).toHaveTextContent(/not mounted/);
    expect(screen.queryByText(/ubiblock/)).toBeNull();
    await waitFor(() => expect(screen.getByTestId('samba-share-usb')).toHaveTextContent(/\\\\192\.168\.8\.1\\usb/));
    expect(screen.getByTestId('samba-workgroup')).toHaveTextContent(/WORKGROUP/);

    await fireEvent(screen.getByTestId('samba-share-usb'), 'longPress');
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('\\\\192.168.8.1\\usb');
  });

  it('unmounts only after confirming, naming the share that stops', async () => {
    await render(wrap(<Storage />));
    await waitFor(() => expect(screen.getByTestId('samba-share-usb')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('storage-sda1'));
    await fireEvent.press(screen.getByText('Unmount'));
    expect(screen.getByText('Unmount RL-USB?')).toBeTruthy();
    expect(screen.getByText(/These shares stop working until it is mounted again: usb/)).toBeTruthy();
    expect(demo().storage.mounted['/dev/sda1']).toBe('/mnt/sda1');
    await fireEvent.press(screen.getAllByText('Unmount').at(-1)!);
    await waitFor(() => expect(demo().storage.mounted['/dev/sda1']).toBeUndefined());
    await waitFor(() => expect(screen.getByTestId('storage-sda1')).toHaveTextContent(/not mounted/));

    // Mounted before: mounting again needs no settings page.
    await fireEvent.press(screen.getByTestId('storage-sda1'));
    await fireEvent.press(screen.getByText('Mount'));
    await waitFor(() => expect(demo().storage.mounted['/dev/sda1']).toBe('/mnt/sda1'));
  });

  it('sends a disk without settings to its settings page', async () => {
    await render(wrap(<Storage />));
    await waitFor(() => expect(screen.getByTestId('storage-nvme0n1p1')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('storage-nvme0n1p1'));
    await fireEvent.press(screen.getByText('Mount'));
    expect(mockPush).toHaveBeenCalledWith('/more/edit/mount?dev=%2Fdev%2Fnvme0n1p1');
  });

  it('asks before turning sharing off', async () => {
    await render(wrap(<Storage />));
    await waitFor(() => expect(screen.getByTestId('samba-enabled')).toBeTruthy());
    await fireEvent(
      within(screen.getByTestId('samba-enabled')).getByLabelText('SMB server (ksmbd)'),
      'valueChange',
      false,
    );
    expect(screen.getByText('Turn off file sharing?')).toBeTruthy();
    expect(demo().services.ksmbd.running).toBe(true);
    await fireEvent.press(screen.getByText('Confirm'));
    await waitFor(() => expect(demo().services.ksmbd).toMatchObject({ running: false, enabled: false }));
  });

  it('points to the packages when block-mount and ksmbd are missing', async () => {
    const files = jest.requireActual('@/api/connection/demo/storage').STORAGE_FILES as Record<string, number>;
    delete files['/sbin/block'];
    const access = jest.spyOn(getDemoConnection(), 'batch');
    access.mockImplementation(async function (this: unknown, calls) {
      const results = await jest
        .requireActual('@/api/connection/demo/connection')
        .DemoConnection.prototype.batch.call(getDemoConnection(), calls);
      return results.map((r: { ok: boolean }, i: number) =>
        calls[i].object === 'session' && /^(ksmbd|samba4)$/.test(String(calls[i].params?.object))
          ? { ok: true, data: { access: false } }
          : r,
      );
    });
    try {
      await render(wrap(<Storage />));
      await waitFor(() => expect(screen.getByText("Disk management isn't installed")).toBeTruthy());
      expect(screen.getByText("File sharing isn't installed")).toBeTruthy();
      await fireEvent.press(screen.getAllByText('Open Packages')[0]);
      expect(mockPush).toHaveBeenCalledWith('/more/packages?q=block-mount');
    } finally {
      files['/sbin/block'] = 64_212;
      access.mockRestore();
    }
  });
});

describe('mount settings', () => {
  it('mounts the NVMe drive where asked', async () => {
    mockParams = { dev: '/dev/nvme0n1p1' };
    await render(wrap(<EditMount />));
    await waitFor(() => expect(screen.getByTestId('mount-target')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('mount-target'), '/etc');
    await fireEvent.press(screen.getByTestId('mount-form-save'));
    expect(screen.getByText('That folder belongs to the system.')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('mount-target'), '/mnt/nas');
    await fireEvent.press(screen.getByTestId('mount-form-save'));
    await waitFor(() => expect(demo().storage.mounted['/dev/nvme0n1p1']).toBe('/mnt/nas'));
    expect(Object.values(demo().uci.fstab).find((s) => s.target === '/mnt/nas')).toMatchObject({ enabled: '1' });
  });
});

describe('share form', () => {
  it('adds a read-only share without asking', async () => {
    await render(wrap(<EditShare />));
    await waitFor(() => expect(screen.getByTestId('share-name')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('share-name'), 'Photos');
    await fireEvent.changeText(screen.getByTestId('share-path'), '/mnt/sda1/photos');
    await fireEvent(within(screen.getByTestId('share-readonly')).getByRole('switch'), 'valueChange', true);
    await fireEvent.press(screen.getByTestId('share-form-save'));
    await waitFor(() =>
      expect(demo().uci.ksmbd.photos).toMatchObject({ name: 'Photos', read_only: 'yes', guest_ok: 'no' }),
    );
  });

  it('refuses a folder outside the mounted disks', async () => {
    await render(wrap(<EditShare />));
    await waitFor(() => expect(screen.getByTestId('share-name')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('share-name'), 'etc');
    await fireEvent.changeText(screen.getByTestId('share-path'), '/etc');
    await fireEvent.press(screen.getByTestId('share-form-save'));
    expect(screen.getByText('Pick a folder on a mounted disk')).toBeTruthy();
  });

  it('confirms opening a share to guests', async () => {
    mockParams = { section: 'usb' };
    await render(wrap(<EditShare />));
    await waitFor(() => expect(screen.getByTestId('share-guest')).toBeTruthy());
    expect(screen.getAllByTestId('share-address').map((n) => n.props.children ?? '')).toHaveLength(2);
    await fireEvent(within(screen.getByTestId('share-guest')).getByRole('switch'), 'valueChange', true);
    await fireEvent.press(screen.getByTestId('share-form-save'));
    expect(screen.getByText('Change who can use usb?')).toBeTruthy();
    expect(screen.getByText(/without a password/)).toBeTruthy();
    expect(demo().uci.ksmbd.usb.guest_ok).toBe('no');
    await fireEvent.press(screen.getByText('Confirm'));
    await waitFor(() => expect(demo().uci.ksmbd.usb.guest_ok).toBe('yes'));
  });
});
