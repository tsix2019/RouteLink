import { render, screen } from '@testing-library/react-native';

import type { ResourcePoint } from '@/api/services/resources';
import { parseSystem, type SystemSnapshot } from '@/api/services/system';
import { initI18n } from '@/i18n';

import { ResourcesView } from './ResourcesCard';

jest.mock('expo-router', () => ({ useIsFocused: () => true, useRouter: () => ({ push: jest.fn() }) }));

const MB = 1024 * 1024;
const system: SystemSnapshot = {
  ...parseSystem(
    {},
    {
      load: [0.42, 0.3, 0.2].map((l) => l * 65536),
      memory: { total: 512 * MB, available: 200 * MB },
      root: { total: 100 * 1024, used: 25 * 1024 },
    },
  ),
  cpuCores: 2,
};

const point = (i: number, cpu: number | null): ResourcePoint => ({
  t: i * 2_000,
  cpu,
  cores: cpu === null ? [] : [cpu, cpu / 2],
  memory: 312 / 512,
  memUsed: 312 * MB,
  memTotal: 512 * MB,
  load: [0.5, 0.4, 0.3],
});

beforeAll(() => {
  initI18n('en');
});

it('draws CPU, memory and load charts with the latest values', async () => {
  const series = [point(0, 0.2), point(1, 0.34)];
  await render(
    <ResourcesView system={system} temperature={47.25} history={{ series, latest: series[1], cpuAvailable: true }} />,
  );
  expect(screen.getByLabelText('CPU 34%, Per core: 34% · 17%')).toBeTruthy();
  expect(screen.getByLabelText('Memory 61%, 312 MB / 512 MB')).toBeTruthy();
  expect(screen.getByLabelText('Load 0.50, Load 1/5/15 min: 0.50 / 0.40 / 0.30')).toBeTruthy();
  expect(screen.getByText('25.0 MB of 100 MB used')).toBeTruthy();
  expect(screen.getByText('47.3 °C')).toBeTruthy();
  expect(screen.getByText('2 cores')).toBeTruthy();
  expect(screen.queryByTestId('resources-load-fallback')).toBeNull();
  expect(screen.queryByText('Collecting samples…')).toBeNull();
});

it('shows load in place of CPU when /proc/stat is not readable', async () => {
  const series = [point(0, null)];
  await render(<ResourcesView system={system} history={{ series, latest: series[0], cpuAvailable: false }} />);
  expect(screen.queryByTestId('resources-cpu')).toBeNull();
  expect(screen.getByTestId('resources-load')).toBeTruthy();
  expect(screen.getByTestId('resources-load-fallback')).toBeTruthy();
  expect(screen.getByText('Collecting samples…')).toBeTruthy();
});

it('falls back to the system snapshot before the first poll', async () => {
  await render(<ResourcesView system={system} history={{ series: [], cpuAvailable: null }} />);
  expect(screen.getByLabelText('Memory 61%, 312 MB / 512 MB')).toBeTruthy();
  expect(screen.getByLabelText(/^Load 0\.42,/)).toBeTruthy();
});

it('shows a dash, not 0, for memory and load the router did not report', async () => {
  const bare = parseSystem({}, {});
  const blind: ResourcePoint = { t: 0, cpu: 0.2, cores: [], memory: null };
  await render(<ResourcesView system={bare} history={{ series: [blind], latest: blind, cpuAvailable: false }} />);
  expect(screen.getByLabelText('Memory —')).toBeTruthy();
  expect(screen.getByLabelText('Load —')).toBeTruthy();
});

it('shows a skeleton without system data', async () => {
  await render(<ResourcesView history={{ series: [], cpuAvailable: null }} />);
  expect(screen.queryByTestId('card-resources')).toBeNull();
});
