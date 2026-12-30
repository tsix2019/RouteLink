import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseNftExposure } from './nft';
import type { KernelItem } from './types';

const RULESET = JSON.parse(
  readFileSync(join(__dirname, '../../../../test/fixtures/handmade/nft-ruleset-fw4.json'), 'utf8'),
) as unknown;

const brief = (items: KernelItem[]) =>
  items
    .map(
      (i) =>
        `${i.origin} ${i.kind} ${i.proto} ${i.extPort}→${i.target}:${i.intPort}` +
        `${i.restricted ? ' restricted' : ''}${i.name ? ` "${i.name}"` : ''}`,
    )
    .sort();

type Expr = Record<string, unknown>;
const fw4 = (rules: { chain: string; expr: Expr[] }[]) => ({
  nftables: [
    { table: { family: 'inet', name: 'fw4', handle: 1 } },
    ...rules.map((r, i) => ({ rule: { family: 'inet', table: 'fw4', chain: r.chain, handle: 100 + i, expr: r.expr } })),
  ],
});
const dport = (protocol: string, right: unknown, op = '=='): Expr => ({
  match: { op, left: { payload: { protocol, field: 'dport' } }, right },
});
const saddr = (addr: string): Expr => ({ match: { op: '==', left: { payload: { protocol: 'ip', field: 'saddr' } }, right: addr } });
const ACCEPT: Expr = { accept: null };

describe('parseNftExposure', () => {
  it('collects what fw4 lets in from the WAN and the DNAT rules of other tables', () => {
    const r = parseNftExposure(RULESET, ['wan']);
    expect(r.checked).toBe(true);
    expect(brief(r.items)).toEqual(
      [
        // src '*' rules live in fw4's hook chains
        'firewall rule tcp 8080→router:8080 "Allow-Web-Any"',
        'firewall rule udp 68→router:68 "Allow-DHCP-Renew"',
        'firewall rule udp 546→router:546 "Allow-DHCPv6"',
        'firewall rule tcp 22→router:22 restricted "Allow-SSH-Office"',
        // added by hand: no fw4 comment
        'firewall rule tcp 2222→router:2222',
        'firewall rule udp 500→zone:lan:500 "Allow-ISAKMP"',
        'firewall forward tcp 8443→192.0.2.20:443 "NAS-HTTPS"',
        // tcpudp, and no inside port: the same as outside
        'firewall forward tcp 27015→192.0.2.30:27015 "Game-Server"',
        'firewall forward udp 27015→192.0.2.30:27015 "Game-Server"',
        // miniupnpd's DNAT rules; its filter rules repeat them and are not listed again
        'upnp upnp udp 3074→192.0.2.30:3074',
        'upnp upnp tcp 6881→192.0.2.50:6881',
        // another program's table: its DNAT counts, its input accept does not get past fw4
        'other forward tcp 51413→192.0.2.20:51413',
      ].sort(),
    );
  });

  it('cannot check anything without fw4', () => {
    expect(parseNftExposure({ nftables: [{ table: { family: 'ip', name: 'filter', handle: 1 } }] }, ['wan'])).toEqual({
      checked: false,
      items: [],
    });
    expect(parseNftExposure('nft: command not found', ['wan'])).toEqual({ checked: false, items: [] });
    expect(parseNftExposure(null, ['wan'])).toEqual({ checked: false, items: [] });
  });

  it('reads port sets and ranges', () => {
    const r = parseNftExposure(fw4([{ chain: 'input_wan', expr: [dport('tcp', { set: [80, { range: [8000, 8100] }] }), ACCEPT] }]), ['wan']);
    // brief() sorts as text, so the range sorts before the single port
    expect(brief(r.items)).toEqual(['firewall rule tcp 8000-8100→router:8000-8100', 'firewall rule tcp 80→router:80']);
  });

  it('skips negated port matches and rules without a port or protocol', () => {
    const r = parseNftExposure(
      fw4([
        { chain: 'input_wan', expr: [dport('tcp', 22, '!='), ACCEPT] },
        { chain: 'input_wan', expr: [{ match: { op: 'in', left: { ct: { key: 'status' } }, right: 'dnat' } }, ACCEPT] },
      ]),
      ['wan'],
    );
    expect(r.items).toEqual([]);
  });

  it('opens every port when a rule names only the protocol', () => {
    const r = parseNftExposure(
      fw4([{ chain: 'input_wan', expr: [{ match: { op: '==', left: { meta: { key: 'l4proto' } }, right: 'tcp' } }, ACCEPT] }]),
      ['wan'],
    );
    expect(brief(r.items)).toEqual(['firewall rule tcp 1-65535→router:1-65535']);
  });

  it('carries conditions into the chains a rule jumps to, and stops at cycles', () => {
    const r = parseNftExposure(
      fw4([
        { chain: 'input_wan', expr: [dport('tcp', 443), { jump: { target: 'custom' } }] },
        { chain: 'custom', expr: [{ jump: { target: 'input_wan' } }] },
        { chain: 'custom', expr: [saddr('198.51.100.7'), ACCEPT] },
      ]),
      ['wan'],
    );
    expect(brief(r.items)).toEqual(['firewall rule tcp 443→router:443 restricted']);
  });

  it('counts a port as open when one copy of a rule (one per address family) is unrestricted', () => {
    const r = parseNftExposure(
      fw4([
        { chain: 'input_wan', expr: [saddr('198.51.100.7'), dport('tcp', 80), ACCEPT] },
        { chain: 'input_wan', expr: [dport('tcp', 80), ACCEPT] },
      ]),
      ['wan'],
    );
    expect(brief(r.items)).toEqual(['firewall rule tcp 80→router:80']);
  });
  describe('interfaces and protocol selectors', () => {
    const iif = (name: string | string[], op = '=='): Expr => ({
      match: { op, left: { meta: { key: 'iifname' } }, right: Array.isArray(name) ? { set: name } : name },
    });
    const dnat = (addr: string, port: number): Expr => ({ dnat: { addr, port } });
    const withOther = (otherRules: Expr[][], fw4Rules: { chain: string; expr: Expr[] }[]) => ({
      nftables: [
        ...fw4(fw4Rules).nftables,
        { table: { family: 'ip', name: 'hijack', handle: 2 } },
        { chain: { family: 'ip', table: 'hijack', name: 'pre', type: 'nat', hook: 'prerouting', prio: -100 } },
        ...otherRules.map((expr, i) => ({ rule: { family: 'ip', table: 'hijack', chain: 'pre', handle: 200 + i, expr } })),
      ],
    });
    const wanDispatch = { chain: 'dstnat', expr: [iif('eth1'), { jump: { target: 'dstnat_wan' } }] };

    it("lists another program's DNAT only when it can come from the WAN", () => {
      const r = parseNftExposure(
        withOther(
          [
            [iif('br-lan'), dport('udp', 53), dnat('192.0.2.2', 5353)],
            [iif('eth1'), dport('tcp', 8081), dnat('192.0.2.21', 8081)],
            [dport('tcp', 8082), dnat('192.0.2.22', 8082)],
            [iif('br-lan', '!='), dport('tcp', 8083), dnat('192.0.2.23', 8083)],
          ],
          [wanDispatch],
        ),
        ['wan'],
      );
      expect(brief(r.items)).toEqual(
        [
          'other forward tcp 8081→192.0.2.21:8081',
          'other forward tcp 8082→192.0.2.22:8082',
          'other forward tcp 8083→192.0.2.23:8083',
        ].sort(),
      );
    });

    it('reads a WAN device fw4 names with a wildcard (eth*) as a prefix', () => {
      const r = parseNftExposure(
        withOther(
          [
            [iif('eth1'), dport('tcp', 8081), dnat('192.0.2.21', 8081)],
            [iif('br-lan'), dport('udp', 53), dnat('192.0.2.2', 5353)],
          ],
          [{ chain: 'dstnat', expr: [iif(['eth*', 'wwan0']), { jump: { target: 'dstnat_wan' } }] }],
        ),
        ['wan'],
      );
      expect(brief(r.items)).toEqual(['other forward tcp 8081→192.0.2.21:8081']);
    });

    it("does not list another program's redirect (a transparent proxy or DNS redirect)", () => {
      const r = parseNftExposure(
        withOther(
          [
            [iif('eth1'), dport('tcp', 80), { redirect: { port: 3128 } }],
            [dport('udp', 53), { redirect: null }],
          ],
          [wanDispatch],
        ),
        ['wan'],
      );
      expect(r.items).toEqual([]);
    });

    it('keeps an interface-matched DNAT when fw4 shows no WAN device', () => {
      const r = parseNftExposure(withOther([[iif('br-lan'), dport('udp', 53), dnat('192.0.2.2', 5353)]], []), ['wan']);
      expect(brief(r.items)).toEqual(['other forward udp 53→192.0.2.2:5353']);
    });

    const upnpRule = (extra: Expr[] = []): Expr[] => [
      { match: { op: '==', left: { meta: { key: 'nfproto' } }, right: 'ipv4' } },
      ...extra,
      { match: { op: '==', left: { payload: { protocol: 'ip', field: 'protocol' } }, right: 'tcp' } },
      dport('tcp', 3074),
      dnat('192.0.2.30', 3074),
    ];

    it('reads an ip protocol match as the protocol', () => {
      const own = parseNftExposure(withOther([upnpRule()], []), ['wan']);
      expect(brief(own.items)).toEqual(['other forward tcp 3074→192.0.2.30:3074']);
    });

    /** `iif "eth1" @nh,72,8 <proto> th dport <port> dnat ip to <addr>:<port>`, as miniupnpd writes it. */
    const nhProto = (right: unknown, op = '=='): Expr => ({
      match: { op, left: { payload: { base: 'nh', offset: 72, len: 8 } }, right },
    });
    const miniupnpd = (proto: unknown, port: number, addr: string, op = '=='): Expr[] => [
      { match: { op: '==', left: { meta: { key: 'iif' } }, right: 'eth1' } },
      nhProto(proto, op),
      dport('th', port),
      { dnat: { family: 'ip', addr, port } },
    ];
    const upnpChains = (rules: Expr[][]) =>
      fw4([
        wanDispatch,
        { chain: 'dstnat', expr: [{ jump: { target: 'upnp_prerouting' } }] },
        ...rules.map((expr) => ({ chain: 'upnp_prerouting', expr })),
      ]);

    it("follows fw4's dstnat chain into miniupnpd's chain and reads its rules as unrestricted", () => {
      const r = parseNftExposure(
        upnpChains([
          miniupnpd(6, 3074, '192.0.2.30'),
          miniupnpd(17, 3075, '192.0.2.31'),
          miniupnpd({ set: [6, 17] }, 3076, '192.0.2.32'),
        ]),
        ['wan'],
      );
      expect(brief(r.items)).toEqual(
        [
          'upnp upnp tcp 3074→192.0.2.30:3074',
          'upnp upnp udp 3075→192.0.2.31:3075',
          'upnp upnp tcp 3076→192.0.2.32:3076',
          'upnp upnp udp 3076→192.0.2.32:3076',
        ].sort(),
      );
    });

    it('skips a raw protocol byte that is not tcp/udp, or negated, and other raw payloads', () => {
      const r = parseNftExposure(
        upnpChains([
          miniupnpd(1, 3077, '192.0.2.33'),
          miniupnpd(6, 3078, '192.0.2.34', '!='),
          [
            { match: { op: '==', left: { payload: { base: 'th', offset: 16, len: 16 } }, right: 3079 } },
            { dnat: { family: 'ip', addr: '192.0.2.35', port: 3079 } },
          ],
        ]),
        ['wan'],
      );
      expect(r.items).toEqual([]);
    });

    it("does not follow other jumps from fw4's hook chains (miniupnpd's forward chain, custom chains)", () => {
      const r = parseNftExposure(
        fw4([
          { chain: 'forward', expr: [{ jump: { target: 'upnp_forward' } }] },
          {
            chain: 'upnp_forward',
            expr: [
              { match: { op: '==', left: { payload: { protocol: 'ip', field: 'daddr' } }, right: '192.0.2.30' } },
              nhProto(6),
              dport('th', 3074),
              ACCEPT,
            ],
          },
          { chain: 'dstnat', expr: [{ jump: { target: 'custom' } }] },
          { chain: 'custom', expr: [dport('tcp', 8090), { dnat: { family: 'ip', addr: '192.0.2.36', port: 80 } }] },
        ]),
        ['wan'],
      );
      expect(r.items).toEqual([]);
    });

    it('reads ip6 nexthdr as a protocol and a negated or non-tcp/udp one as no port', () => {
      const nexthdr = (op: string, right: unknown): Expr => ({
        match: { op, left: { payload: { protocol: 'ip6', field: 'nexthdr' } }, right },
      });
      const r = parseNftExposure(
        fw4([
          { chain: 'input_wan', expr: [nexthdr('==', { set: ['tcp', 'udp'] }), dport('th', 99), ACCEPT] },
          { chain: 'input_wan', expr: [nexthdr('!=', 'tcp'), dport('th', 98), ACCEPT] },
          { chain: 'input_wan', expr: [nexthdr('==', 'icmpv6'), ACCEPT] },
        ]),
        ['wan'],
      );
      expect(brief(r.items)).toEqual(['firewall rule tcp 99→router:99', 'firewall rule udp 99→router:99']);
    });

    it('still marks a remote-host restricted mapping as restricted', () => {
      const r = parseNftExposure(withOther([upnpRule([saddr('198.51.100.7')])], []), ['wan']);
      expect(brief(r.items)).toEqual(['other forward tcp 3074→192.0.2.30:3074 restricted']);
    });
  });

  it('reads a redirect in dstnat as a DNAT to the router, to the same port when it names none', () => {
    const r = parseNftExposure(
      fw4([
        { chain: 'dstnat_wan', expr: [dport('tcp', 8081), { redirect: { port: 80 } }] },
        { chain: 'dstnat_wan', expr: [dport('tcp', 2200), { redirect: null }] },
        { chain: 'dstnat_wan', expr: [dport('udp', { range: [5000, 5010] }), { redirect: {} }] },
      ]),
      ['wan'],
    );
    expect(brief(r.items)).toEqual(
      [
        'firewall forward tcp 8081→router:80',
        'firewall forward tcp 2200→router:2200',
        'firewall forward udp 5000-5010→router:5000-5010',
      ].sort(),
    );
  });

  it('reads a DNAT without a port match (DMZ) as every port', () => {
    const r = parseNftExposure(
      fw4([
        {
          chain: 'dstnat_wan',
          expr: [{ match: { op: '==', left: { meta: { key: 'l4proto' } }, right: 'tcp' } }, { dnat: { family: 'ip', addr: '192.0.2.60' } }],
        },
      ]),
      ['wan'],
    );
    expect(brief(r.items)).toEqual(['firewall forward tcp 1-65535→192.0.2.60:1-65535']);
  });

  describe('restrictions and bad input', () => {
    it('marks limit and ether saddr as restricted', () => {
      const r = parseNftExposure(
        fw4([
          { chain: 'input_wan', expr: [dport('tcp', 81), { limit: { rate: 5, per: 'second' } }, ACCEPT] },
          {
            chain: 'input_wan',
            expr: [{ match: { op: '==', left: { payload: { protocol: 'ether', field: 'saddr' } }, right: '02:00:00:00:00:01' } }, dport('tcp', 82), ACCEPT],
          },
        ]),
        ['wan'],
      );
      expect(brief(r.items)).toEqual(['firewall rule tcp 81→router:81 restricted', 'firewall rule tcp 82→router:82 restricted']);
    });

    it('skips a negated meta l4proto', () => {
      const r = parseNftExposure(
        fw4([{ chain: 'input_wan', expr: [{ match: { op: '!=', left: { meta: { key: 'l4proto' } }, right: 'tcp' } }, dport('th', 83), ACCEPT] }]),
        ['wan'],
      );
      expect(r.items).toEqual([]);
    });

    it('does not throw on garbage entries or a rule without expr', () => {
      const base = fw4([{ chain: 'input_wan', expr: [dport('tcp', 84), ACCEPT] }]);
      const r = parseNftExposure(
        {
          nftables: [
            ...base.nftables,
            null,
            'x',
            7,
            [],
            { rule: { family: 'inet', table: 'fw4', chain: 'input_wan', handle: 999 } },
            { rule: { family: 'inet', table: 'fw4', chain: 'input_wan', expr: [null, 'x', {}] } },
          ],
        },
        ['wan'],
      );
      expect(brief(r.items)).toEqual(['firewall rule tcp 84→router:84']);
    });
  });
});
