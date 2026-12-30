import { parseStations } from './agent-wifi';

describe('parseStations (plugin)', () => {
  it('falls back to the average signal, and leaves it unset without either', () => {
    const r = parseStations({
      stations: [
        { mac: 'aa:00:00:00:00:01', ifname: 'phy1-ap0', signal: -50, signal_avg: -52 },
        { mac: 'aa:00:00:00:00:02', ifname: 'phy1-ap0', signal_avg: -58 },
        { mac: 'aa:00:00:00:00:03', ifname: 'phy1-ap0' },
      ],
    });
    expect(r.stations.map((s) => s.signal)).toEqual([-50, -58, undefined]);
  });
});
