import type { RouterConnection } from '../connection/types';
import type { Client } from './clients';
import { collectReach } from './reach';

const mockGetClients = jest.fn();
const mockGetDeviceConntrack = jest.fn();
const mockRunTool = jest.fn();
const mockHttpProbe = jest.fn();
const mockQuotas = jest.fn();

jest.mock('./clients', () => ({ getClients: (...a: unknown[]) => mockGetClients(...a) }));
jest.mock('./conntrack', () => ({
  getDeviceConntrack: (...a: unknown[]) => mockGetDeviceConntrack(...a),
  getConnections: jest.fn(async () => null),
}));
jest.mock('./diag', () => ({
  runTool: (...a: unknown[]) => mockRunTool(...a),
  httpProbe: (...a: unknown[]) => mockHttpProbe(...a),
}));
jest.mock('./network', () => ({ getInterfaces: jest.fn(async () => []), pickWan: jest.fn(() => undefined) }));
jest.mock('./agent-control', () => ({
  agentQuotas: (...a: unknown[]) => mockQuotas(...a),
  agentDnsLog: jest.fn(async () => ({ records: [] })),
}));
jest.mock('./agent-rules', () => ({ getRules: jest.fn(async () => ({ limits: [] })), WEEKDAYS: [] }));
jest.mock('../uci', () => ({ uci: { get: jest.fn(async () => ({})) } }));

const conn = {
  call: jest.fn(async () => {
    throw new Error('no');
  }),
} as unknown as RouterConnection;
const client = { mac: '02:00:00:00:00:01', name: 'phone', ipv4: '192.0.2.10', online: true, isBlocked: false } as Client;

beforeEach(() => {
  jest.clearAllMocks();
  mockGetClients.mockResolvedValue([client]);
  mockHttpProbe.mockResolvedValue({ ran: false });
  mockGetDeviceConntrack.mockResolvedValue([]);
  mockQuotas.mockResolvedValue([]);
  mockRunTool.mockImplementation(async (_c: unknown, tool: string) =>
    tool === 'nslookup'
      ? { tool: 'nslookup', summary: { answers: [{ address: '198.51.100.9' }] } }
      : { tool: 'ping', summary: null },
  );
});

const agent = { modules: ['quotas'], capabilities: [], dnsEnabled: false } as never;

describe('collectReach concurrency', () => {
  it('reads the connections while the egress probes are still running', async () => {
    let release!: () => void;
    mockHttpProbe.mockReturnValue(new Promise((r) => (release = () => r({ ran: false }))));
    const done = collectReach(conn, { mac: client.mac, host: 'example.com', agent: null, proxies: [] });
    await new Promise((r) => setTimeout(r, 20));
    expect(mockGetDeviceConntrack).toHaveBeenCalledWith(conn, '192.0.2.10');
    release();
    const facts = await done;
    expect(facts.connections.targets).toEqual(['198.51.100.9']);
  });
});

describe('collectReach quotas', () => {
  it('matches a quota whose MAC is written differently', async () => {
    mockQuotas.mockResolvedValue([{ mac: '02-00-00-00-00-01', state: 'over', action: 'block', pct: 120 }]);
    const facts = await collectReach(conn, { mac: '02:00:00:00:00:01', host: 'example.com', agent, proxies: [] });
    expect(facts.device.quota).toEqual({ state: 'over', action: 'block', pct: 120 });
  });
});
