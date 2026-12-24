import type { RouterConnection } from '../../connection/types';
import {
  advertiseArgs,
  enableChanges,
  findAuthUrl,
  getTailscale,
  isNetworkId,
  isSubnetRoute,
  joinChanges,
  lanSubnets,
  leaveChanges,
  mergeNetworks,
  parseInfo,
  parseNetworks,
  parsePrefs,
  parseTailscaleStatus,
  parseZerotierConfig,
  setTailscaleRoutes,
  tailscaleConnect,
  viaTailscale,
  viaZerotier,
  withLanRoutes,
  type TailscaleStatus,
} from '.';

/** A connection whose `file exec` answers from a table; other calls fail like a router without rc. */
function fakeConn(answers: Record<string, { code?: number; stdout?: string; stderr?: string }>) {
  const calls: { command: string; params: string[] }[] = [];
  const conn = {
    call: jest.fn(async (object: string, method: string, p: { command: string; params: string[] }) => {
      if (object === 'file' && method === 'exec') {
        calls.push(p);
        return answers[[p.command, ...p.params].join(' ')] ?? { code: 127, stderr: 'not found' };
      }
      if (object === 'luci' && method === 'getProcessList') return { result: [{ COMMAND: '/usr/sbin/tailscaled' }] };
      throw new Error('unsupported');
    }),
  } as unknown as RouterConnection;
  return { conn, calls };
}

const STATUS = {
  Version: '1.80.2-t1234567-gabc',
  BackendState: 'Running',
  AuthURL: '',
  TailscaleIPs: ['100.70.1.2', 'fd7a:115c:a1e0::1'],
  Self: {
    HostName: 'router',
    DNSName: 'router.tail1234.ts.net.',
    PrimaryRoutes: ['192.168.1.0/24'],
  },
  Peer: {
    'nodekey:b': { ID: 'b', HostName: 'zeta', DNSName: 'zeta.tail1234.ts.net.', TailscaleIPs: ['100.70.1.9'], Online: true, ExitNodeOption: true },
    'nodekey:a': { ID: 'a', HostName: 'alpha', TailscaleIPs: ['100.70.1.3'], Online: false, LastSeen: '2026-12-01T10:00:00Z' },
    'nodekey:c': { ID: 'c', HostName: '', DNSName: 'beta.tail1234.ts.net.', Online: true, ExitNode: true, LastSeen: '0001-01-01T00:00:00Z', Relay: 'hkg' },
  },
  CurrentTailnet: { Name: 'me@example.com' },
  Health: ['Some peers are advertising routes but --accept-routes is false'],
};

describe('Tailscale status', () => {
  it('parses status --json', () => {
    const s = parseTailscaleStatus(STATUS);
    expect(s).toMatchObject({
      state: 'running',
      version: '1.80.2',
      tailnet: 'me@example.com',
      hostName: 'router',
      dnsName: 'router.tail1234.ts.net',
      ips: ['100.70.1.2', 'fd7a:115c:a1e0::1'],
      approvedRoutes: ['192.168.1.0/24'],
      health: ['Some peers are advertising routes but --accept-routes is false'],
    });
    expect(s.authUrl).toBeUndefined();
    // online first, then by name; a peer without a host name is named after its DNS name
    expect(s.peers.map((p) => p.name)).toEqual(['beta', 'zeta', 'alpha']);
    expect(s.peers[0]).toMatchObject({ exitNode: true, relay: 'hkg', dnsName: 'beta.tail1234.ts.net' });
    expect(s.peers[0].lastSeen).toBeUndefined();
    expect(s.peers[1]).toMatchObject({ exitNodeOption: true, ips: ['100.70.1.9'] });
    expect(s.peers[2]).toMatchObject({ online: false, lastSeen: '2026-12-01T10:00:00Z' });
  });

  it('maps backend states and keeps a pending login URL', () => {
    expect(parseTailscaleStatus({ BackendState: 'NeedsLogin', AuthURL: 'https://login.tailscale.com/a/x' })).toMatchObject({
      state: 'needs-login',
      authUrl: 'https://login.tailscale.com/a/x',
      peers: [],
      ips: [],
    });
    expect(parseTailscaleStatus({ BackendState: 'NeedsMachineAuth' }).state).toBe('needs-approval');
    expect(parseTailscaleStatus({ BackendState: 'Stopped' }).state).toBe('off');
    expect(parseTailscaleStatus({ BackendState: 'Weird' }).state).toBe('unknown');
    expect(parseTailscaleStatus(null).state).toBe('unknown');
  });

  it('splits advertised routes from the exit node', () => {
    expect(parsePrefs({ AdvertiseRoutes: ['192.168.1.0/24', '0.0.0.0/0', '::/0'] })).toEqual({
      advertiseRoutes: ['192.168.1.0/24'],
      advertiseExitNode: true,
    });
    expect(parsePrefs({ AdvertiseRoutes: null })).toEqual({ advertiseRoutes: [], advertiseExitNode: false });
    expect(parsePrefs({ AdvertiseRoutes: ['0.0.0.0/0'] })?.advertiseExitNode).toBe(false);
    expect(parsePrefs(undefined)).toBeUndefined();
  });

  it('finds the login URL in the CLI output', () => {
    expect(findAuthUrl('\nTo authenticate, visit:\n\n\thttps://login.tailscale.com/a/abc123\n\n')).toBe(
      'https://login.tailscale.com/a/abc123',
    );
    expect(findAuthUrl('Success.')).toBeUndefined();
  });

  it('reports a stopped daemon', async () => {
    const { conn } = fakeConn({
      '/usr/sbin/tailscale status --json': { code: 1, stderr: "failed to connect to local tailscaled; it doesn't appear to be running" },
    });
    expect(await getTailscale(conn)).toMatchObject({ state: 'daemon-stopped', running: false, peers: [] });
  });
});

describe('Tailscale routes', () => {
  it('accepts only subnet prefixes without host bits', () => {
    expect(isSubnetRoute('192.168.1.0/24')).toBe(true);
    expect(isSubnetRoute('10.0.0.0/8')).toBe(true);
    expect(isSubnetRoute('fd00:1::/64')).toBe(true);
    for (const bad of ['192.168.1.1/24', '192.168.1.0', '0.0.0.0/0', '::/0', '300.1.1.0/24', '1.2.3.0/33', '', '1.2.3.0/24,1.2.4.0/24', '1.2.3.0/24 --reset', '$(reboot)']) {
      expect(isSubnetRoute(bad)).toBe(false);
    }
  });

  it('builds the flags, refusing anything else', () => {
    expect(advertiseArgs(['192.168.1.0/24', '10.8.0.0/16'], true)).toEqual([
      '--advertise-routes=192.168.1.0/24,10.8.0.0/16',
      '--advertise-exit-node=true',
    ]);
    expect(advertiseArgs([], false)).toEqual(['--advertise-routes=', '--advertise-exit-node=false']);
    expect(() => advertiseArgs(['192.168.1.0/24;reboot'], false)).toThrow(expect.objectContaining({ code: 'remote-route' }));
  });

  it('finds the LAN subnets and toggles them among the other routes', () => {
    const lan = lanSubnets([
      { name: 'wan', ipv4: [{ address: '203.0.113.5', mask: 24 }] },
      { name: 'lan', ipv4: [{ address: '192.168.8.1', mask: 24 }, { address: '10.10.0.1', mask: 16 }] },
    ] as never);
    expect(lan).toEqual(['192.168.8.0/24', '10.10.0.0/16']);
    expect(withLanRoutes(['172.16.0.0/12'], lan, true)).toEqual(['172.16.0.0/12', '192.168.8.0/24', '10.10.0.0/16']);
    expect(withLanRoutes(['172.16.0.0/12', '192.168.8.0/24'], lan, false)).toEqual(['172.16.0.0/12']);
    expect(lanSubnets([])).toEqual([]);
  });

  it('runs tailscale set with an argv array (no shell)', async () => {
    const { conn, calls } = fakeConn({
      '/usr/sbin/tailscale set --advertise-routes=192.168.1.0/24 --advertise-exit-node=false': { code: 0 },
    });
    await setTailscaleRoutes(conn, ['192.168.1.0/24'], false);
    expect(calls).toEqual([
      { command: '/usr/sbin/tailscale', params: ['set', '--advertise-routes=192.168.1.0/24', '--advertise-exit-node=false'] },
    ]);
    await expect(setTailscaleRoutes(conn, ['1.2.3.4/8'], false)).rejects.toMatchObject({ code: 'remote-route' });
  });

  it('login: keeps the advertisements and returns the URL', async () => {
    const current = { state: 'needs-login', advertiseRoutes: ['192.168.1.0/24'], advertiseExitNode: false } as TailscaleStatus;
    const { conn, calls } = fakeConn({
      '/usr/sbin/tailscale login --advertise-routes=192.168.1.0/24 --advertise-exit-node=false --timeout=10s': {
        code: 1,
        stdout: 'To authenticate, visit:\n\n\thttps://login.tailscale.com/a/zz9\n',
        stderr: 'timeout waiting for Tailscale service to enter a Running state',
      },
    });
    expect(await tailscaleConnect(conn, current)).toBe('https://login.tailscale.com/a/zz9');
    expect(calls).toHaveLength(1);
  });

  it('reconnect after `tailscale down` uses up and surfaces errors', async () => {
    const current = { state: 'off', advertiseRoutes: [], advertiseExitNode: true } as unknown as TailscaleStatus;
    const { conn } = fakeConn({
      '/usr/sbin/tailscale up --advertise-routes= --advertise-exit-node=true --timeout=10s': { code: 1, stderr: 'boom' },
      '/usr/sbin/tailscale status --json': { code: 0, stdout: JSON.stringify({ BackendState: 'Stopped' }) },
    });
    await expect(tailscaleConnect(conn, current)).rejects.toMatchObject({ code: 'remote-command', message: 'boom' });
  });
});

describe('ZeroTier', () => {
  const s = (name: string, type: string, values: Record<string, unknown>, index = 0) => ({
    '.name': name,
    '.type': type,
    '.anonymous': false,
    '.index': index,
    ...values,
  });

  it('validates network ids', () => {
    expect(isNetworkId('8056c2e21c000001')).toBe(true);
    expect(isNetworkId(' 8056C2E21C000001 ')).toBe(true);
    for (const bad of ['8056c2e21c00001', '8056c2e21c0000011', '8056c2e21c00000g', '8056c2e21c000001;reboot', '']) {
      expect(isNetworkId(bad)).toBe(false);
    }
  });

  it('reads the 24.10 layout and builds its changes', () => {
    const config = parseZerotierConfig({
      global: s('global', 'zerotier', { enabled: '1' }),
      earth: s('earth', 'network', { id: '8056C2E21C000001' }, 1),
      broken: s('broken', 'network', { id: 'nope' }, 2),
    } as never);
    expect(config).toEqual({
      legacy: false,
      main: 'global',
      enabled: true,
      networks: [{ id: '8056c2e21c000001', section: 'earth' }],
    });
    expect(joinChanges(config, '8056c2e21c000001')).toEqual([]);
    expect(joinChanges(config, 'A09ACF02330CCC61')).toEqual([
      {
        object: 'uci',
        method: 'add',
        params: { config: 'zerotier', type: 'network', values: { id: 'a09acf02330ccc61', allow_managed: '1' }, name: 'net_a09acf02330ccc61' },
      },
    ]);
    expect(leaveChanges(config, '8056c2e21c000001')).toEqual([
      { object: 'uci', method: 'delete', params: { config: 'zerotier', section: 'earth' } },
    ]);
    expect(enableChanges(config, false)).toEqual([
      { object: 'uci', method: 'set', params: { config: 'zerotier', section: 'global', values: { enabled: '0' } } },
    ]);
    expect(() => joinChanges(config, 'x; rm -rf /')).toThrow(expect.objectContaining({ code: 'remote-network-id' }));
  });

  it('reads the old `list join` layout and builds its changes', () => {
    const config = parseZerotierConfig({
      sample_config: s('sample_config', 'zerotier', { enabled: '0', join: ['8056c2e21c000001', 'a09acf02330ccc61'] }),
    } as never);
    expect(config).toMatchObject({ legacy: true, main: 'sample_config', enabled: false });
    expect(config.networks.map((n) => n.id)).toEqual(['8056c2e21c000001', 'a09acf02330ccc61']);
    expect(joinChanges(config, '1c33c1ced015ab12')[0].params).toEqual({
      config: 'zerotier',
      section: 'sample_config',
      values: { join: ['8056c2e21c000001', 'a09acf02330ccc61', '1c33c1ced015ab12'] },
    });
    expect(leaveChanges(config, '8056c2e21c000001')[0].params).toEqual({
      config: 'zerotier',
      section: 'sample_config',
      values: { join: ['a09acf02330ccc61'] },
    });
  });

  it('creates the main section on an empty config', () => {
    const config = parseZerotierConfig({});
    expect(config).toEqual({ legacy: false, enabled: false, networks: [] });
    expect(enableChanges(config, true)[0]).toEqual({
      object: 'uci',
      method: 'add',
      params: { config: 'zerotier', type: 'zerotier', values: { enabled: '1' }, name: 'global' },
    });
  });

  it('parses zerotier-cli -j output and merges it with the config', () => {
    expect(parseInfo({ address: 'C3F2A9E018', online: true, version: '1.14.1' })).toEqual({
      nodeId: 'c3f2a9e018',
      online: true,
      version: '1.14.1',
    });
    expect(parseInfo('garbage')).toEqual({});
    const live = parseNetworks([
      { nwid: '8056c2e21c000001', name: 'earth', status: 'OK', type: 'PUBLIC', assignedAddresses: ['10.147.17.5/24'], portDeviceName: 'ztabc' },
      { id: 'a09acf02330ccc61', status: 'REQUESTING_CONFIGURATION', assignedAddresses: [] },
      { nwid: 'bad' },
    ]);
    expect(live).toEqual([
      { id: '8056c2e21c000001', name: 'earth', status: 'ok', type: 'PUBLIC', addresses: ['10.147.17.5/24'], device: 'ztabc' },
      { id: 'a09acf02330ccc61', status: 'requesting', addresses: [] },
    ]);
    expect(parseNetworks({})).toEqual([]);
    const merged = mergeNetworks(
      { legacy: false, enabled: true, networks: [{ id: '8056c2e21c000001', section: 'e' }, { id: '1c33c1ced015ab12', section: 'x' }] },
      live,
    );
    expect(merged.map((n) => [n.id, n.status, n.configured])).toEqual([
      ['8056c2e21c000001', 'ok', true],
      ['a09acf02330ccc61', 'requesting', false],
      ['1c33c1ced015ab12', 'pending', true],
    ]);
  });
});

describe('connected through the VPN', () => {
  it('Tailscale: tailnet addresses and MagicDNS names', () => {
    expect(viaTailscale('https://100.70.1.2/')).toBe(true);
    expect(viaTailscale('http://[fd7a:115c:a1e0::1]:8080')).toBe(true);
    expect(viaTailscale('https://router.tail1234.ts.net')).toBe(true);
    expect(viaTailscale('http://192.168.1.1')).toBe(false);
    expect(viaTailscale('http://router.example', { ips: [], dnsName: 'router.example' })).toBe(true);
    expect(viaTailscale('not a url')).toBe(false);
  });

  it('ZeroTier: the network whose subnet holds the router address', () => {
    const nets = [
      { id: 'a', addresses: ['10.147.17.5/24'] },
      { id: 'b', addresses: ['172.22.0.1/16'] },
    ];
    expect(viaZerotier('http://10.147.17.5', nets)).toEqual(['a']);
    expect(viaZerotier('http://192.168.1.1', nets)).toEqual([]);
  });
});
