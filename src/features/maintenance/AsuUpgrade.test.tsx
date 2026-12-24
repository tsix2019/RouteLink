import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { DemoConnection } from '@/api/connection/demo/connection';
import type { AsuHttp } from '@/api/services/asu';
import { getFirmwareInfo, type FirmwareInfo } from '@/api/services/firmware';
import { initI18n } from '@/i18n';

import { AsuUpgrade } from './AsuUpgrade';

let mockHttp: AsuHttp;
jest.mock('./asu-http', () => ({ asuSource: () => ({ http: mockHttp, intervalMs: 0 }) }));

const conn = new DemoConnection(2026, () => 1_800_000_000_000, 0);
let info: FirmwareInfo;

beforeAll(async () => {
  initI18n('en');
  info = await getFirmwareInfo(conn);
});

beforeEach(() => {
  mockHttp = jest.requireActual('./asu-http').demoAsuHttp();
});

describe('AsuUpgrade', () => {
  it('checks, shows the versions and packages, builds and hands over the image', async () => {
    const onImage = jest.fn();
    await render(<AsuUpgrade info={info} connection={conn} onImage={onImage} />);
    await fireEvent.press(screen.getByTestId('asu-check'));
    await fireEvent.press(await screen.findByTestId('asu-version-25.12.5'));
    expect(await screen.findByText('24.10.8 → 25.12.5')).toBeTruthy();
    expect(screen.getByTestId('asu-packages')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('asu-build'));
    expect(await screen.findByTestId('asu-step')).toBeTruthy();
    await waitFor(() => expect(onImage).toHaveBeenCalled(), { timeout: 10_000 });
    expect(onImage.mock.calls[0][0]).toMatchObject({
      version: '25.12.5',
      url: expect.stringMatching(/^https:\/\/sysupgrade\.openwrt\.org\/store\/.+sysupgrade\.itb$/),
    });
    expect(onImage.mock.calls[0][0].packages.length).toBeGreaterThan(0);
  }, 20_000);

  it('shows what the server said when the build fails', async () => {
    const demo = mockHttp;
    mockHttp = {
      get: demo.get,
      post: async () => ({
        status: 500,
        body: { detail: 'Error: Impossible package selection', stderr: 'cannot find dependency kmod-foo' },
      }),
    };
    await render(<AsuUpgrade info={info} connection={conn} onImage={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('asu-check'));
    await fireEvent.press(await screen.findByTestId('asu-version-25.12.5'));
    await fireEvent.press(await screen.findByTestId('asu-build'));
    expect((await screen.findByTestId('asu-error')).props.children).toBe('Error: Impossible package selection');
    expect(screen.getByText('cannot find dependency kmod-foo')).toBeTruthy();
  });

  it('explains why a fork cannot be rebuilt, without asking the server', async () => {
    const get = jest.fn();
    mockHttp = { get, post: jest.fn() };
    await render(
      <AsuUpgrade
        info={{ ...info, description: 'iStoreOS 24.10.1 2025050916' }}
        connection={conn}
        onImage={jest.fn()}
      />,
    );
    expect(screen.getByText(/forks such as ImmortalWrt, iStoreOS or Kwrt/)).toBeTruthy();
    expect(screen.queryByTestId('asu-check')).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });
});
