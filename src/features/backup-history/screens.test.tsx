/**
 * Smoke tests of the backup history and comparison screens in demo mode: the seeded history shows, and a
 * comparison with the current configuration lists the changed configs. Files live in memory.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { resetDemoConnection } from '@/api/connection/manager';
import BackupDiff from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/backup-diff';
import BackupHistory from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/backup-history';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n, setLanguage } from '@/i18n';
import { useSettings } from '@/state/settings';

import type { HistoryEntry } from './retention';

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: mockPush }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Screen: ({ children }: { children: ReactNode }) => createElement(View, null, children) };
});

const mockFiles: (HistoryEntry & { bytes: Uint8Array })[] = [];
jest.mock('./store', () => {
  const list = (routerId: string) =>
    mockFiles.filter((e) => e.routerId === routerId).sort((a, b) => b.createdAt - a.createdAt);
  return {
    listHistory: list,
    saveToHistory: (
      routerId: string,
      bytes: Uint8Array,
      reason: HistoryEntry['reason'],
      _keep: number,
      createdAt: number,
    ) => {
      const entry = {
        id: `${createdAt}-${reason}.tar.gz`,
        routerId,
        uri: `${createdAt}`,
        size: bytes.length,
        createdAt,
        reason,
        bytes,
      };
      mockFiles.push(entry);
      return entry;
    },
    pruneHistory: () => undefined,
    deleteFromHistory: () => undefined,
    readHistoryEntry: async (e: { uri: string }) => mockFiles.find((f) => f.uri === e.uri)!.bytes,
    shareHistoryEntry: async () => undefined,
  };
});

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{ui}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

beforeAll(() => initI18n('en'));
beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  mockPush.mockClear();
});

describe('backup history', () => {
  it('shows the demo history and compares one with the current configuration', async () => {
    await render(wrap(<BackupHistory />));
    await waitFor(() => expect(screen.getByText('Backups (3)')).toBeTruthy());
    expect(screen.getAllByText(/^Weekly · /)).toHaveLength(1);
    expect(screen.getAllByText(/^Before a change · /)).toHaveLength(1);

    await fireEvent.press(screen.getByTestId(`history-${mockFiles.find((f) => f.reason === 'weekly')!.id}`));
    await fireEvent.press(screen.getByText('Compare with the Current Configuration'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/more/backup-diff',
      params: { a: expect.stringMatching(/-weekly\.tar\.gz$/), b: 'current' },
    });
  });

  it('lists what changed since the weekly backup, file by file', async () => {
    mockParams = { a: mockFiles.find((f) => f.reason === 'weekly')!.id, b: 'current' };
    await render(wrap(<BackupDiff />));
    await waitFor(() => expect(screen.getByText(/files changed$/)).toBeTruthy(), { timeout: 8_000 });
    expect(screen.getByText(/: 3 files changed$/)).toBeTruthy();
    for (const name of ['dhcp', 'firewall', 'wireless']) expect(screen.getByTestId(`diff-${name}`)).toBeTruthy();
    expect(screen.getByText("− \toption leasetime '24h'".replace('\t', '  '))).toBeTruthy();
    expect(screen.getByText("+   option leasetime '12h'")).toBeTruthy();
  });

  it('writes the backups’ dates in the app’s language', async () => {
    await act(() => setLanguage('zh-CN'));
    try {
      await render(wrap(<BackupHistory />));
      // "2026年10月5日 09:07", not the US "10/5/2026, 9:07:00 AM".
      const zhDate = /\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}/;
      await waitFor(() => expect(screen.getAllByText(zhDate)).toHaveLength(3));
      expect(screen.queryByText(/AM|PM|\d+\/\d+\/\d{4}/)).toBeNull();

      mockParams = { a: mockFiles.find((f) => f.reason === 'weekly')!.id, b: 'current' };
      await render(wrap(<BackupDiff />));
      await waitFor(() => expect(screen.getByText(/个文件/)).toBeTruthy(), { timeout: 8_000 });
      expect(screen.getByText(/个文件/).props.children).toMatch(zhDate);
    } finally {
      await act(() => setLanguage('en'));
    }
  });
});
