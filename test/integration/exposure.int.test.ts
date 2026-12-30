import { getExposure } from '../../src/api/services/exposure';
import {
  applyFirewallChanges,
  deleteSectionChanges,
  getFirewall,
  portForwardChanges,
} from '../../src/api/services/firewall';
import { connect, waitFor } from './router';

describe('exposure on a real router', () => {
  const { conn } = connect();

  it('finds every port the firewall settings open in the live fw4 ruleset', async () => {
    const e = await getExposure(conn);
    // Every CI image runs fw4 with LuCI, whose ACL lets the app list the ruleset.
    expect(e.kernelChecked).toBe(true);
    expect(e.entries.filter((x) => x.origin === 'firewall' && x.state === 'config-only')).toEqual([]);
  });

  it('sees a new port forward in the kernel once the firewall has reloaded', async () => {
    const input = {
      name: 'RL-Exposure',
      protocols: ['tcp' as const],
      srcZone: 'wan',
      externalPort: '18443',
      destZone: 'lan',
      internalIp: '192.0.2.200',
      internalPort: '443',
    };
    await applyFirewallChanges(conn, portForwardChanges(input));
    try {
      const found = await waitFor(async () => {
        const e = await getExposure(conn);
        return e.entries.some((x) => x.name === 'RL-Exposure' && x.state === 'consistent');
      }, 30_000);
      expect(found).toBe(true);
    } finally {
      const added = (await getFirewall(conn)).forwards.find((f) => f.name === 'RL-Exposure');
      if (added) await applyFirewallChanges(conn, deleteSectionChanges(added.section));
    }
  }, 180_000);
});
