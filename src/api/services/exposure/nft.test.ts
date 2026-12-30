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
});
