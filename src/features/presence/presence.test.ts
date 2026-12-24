import { comparePresence, type PresenceAlert, type PresenceMemory } from './presence';

const PHONE = 'AA:BB:CC:DD:EE:01';
const MIN = 60_000;
const both: PresenceAlert = { arrive: true, leave: true, leaveAfter: 10 };
const seen = (online: boolean) => [{ mac: PHONE.toLowerCase(), name: "Ming's phone", online }];

/** Runs readings 15 minutes apart (one background round each), returning every notice. */
function rounds(alert: PresenceAlert, readings: (boolean | undefined)[], gap = 15 * MIN) {
  let memory: Record<string, PresenceMemory> | undefined;
  const notices: string[] = [];
  readings.forEach((online, i) => {
    const r = comparePresence(memory, online === undefined ? undefined : seen(online), { [PHONE]: alert }, i * gap);
    notices.push(...r.notices.map((n) => `${i}:${n.kind}:${n.name}`));
    memory = r.next;
  });
  return { notices, memory };
}

describe('comparePresence', () => {
  it('only learns on the first reading', () => {
    expect(rounds(both, [true]).notices).toEqual([]);
    expect(rounds(both, [false]).notices).toEqual([]);
  });

  it('tells when the device comes home after being away', () => {
    expect(rounds(both, [false, true]).notices).toEqual([`1:arrive:Ming's phone`]);
  });

  it('needs two offline readings the leave delay apart before the device left', () => {
    // one reading offline: maybe the phone's Wi-Fi napped right then
    expect(rounds(both, [true, false, true]).notices).toEqual([]);
    expect(rounds(both, [true, false, false]).notices).toEqual([`2:leave:Ming's phone`]);
    // back home afterwards: an arrival
    expect(rounds(both, [true, false, false, true]).notices).toEqual([
      `2:leave:Ming's phone`,
      `3:arrive:Ming's phone`,
    ]);
  });

  it('waits for the delay when checks come more often', () => {
    const r = rounds({ ...both, leaveAfter: 30 }, [true, false, false, false], 15 * MIN);
    expect(r.notices).toEqual([`3:leave:Ming's phone`]);
  });

  it('keeps quiet about the half that is off, but still follows the state', () => {
    expect(rounds({ ...both, leave: false }, [true, false, false, true]).notices).toEqual([`3:arrive:Ming's phone`]);
    expect(rounds({ ...both, arrive: false }, [true, false, false, true]).notices).toEqual([`2:leave:Ming's phone`]);
  });

  it('changes nothing while the device list cannot be read', () => {
    expect(rounds(both, [false, undefined, true]).notices).toEqual([`2:arrive:Ming's phone`]);
  });

  it('forgets devices whose notices were turned off', () => {
    const r = comparePresence({ [PHONE]: { home: true } }, seen(true), {}, 0);
    expect(r.notices).toEqual([]);
    expect(r.next).toEqual({});
    const off = comparePresence({ [PHONE]: { home: false } }, seen(true), { [PHONE]: { ...both, arrive: false, leave: false } }, 0);
    expect(off).toEqual({ notices: [], next: {} });
  });

  it('names a device that left the list by its last known name', () => {
    let memory = comparePresence(undefined, seen(true), { [PHONE]: both }, 0).next;
    memory = comparePresence(memory, [], { [PHONE]: both }, 15 * MIN).next;
    const gone = comparePresence(memory, [], { [PHONE]: both }, 30 * MIN);
    expect(gone.notices).toEqual([{ kind: 'leave', mac: PHONE, name: "Ming's phone" }]);
  });

  it('counts a device missing from the list as offline and names it by its MAC', () => {
    const first = comparePresence(undefined, [], { [PHONE]: both }, 0);
    const back = comparePresence(first.next, [{ mac: PHONE, name: '', online: true }], { [PHONE]: both }, MIN);
    expect(back.notices).toEqual([{ kind: 'arrive', mac: PHONE, name: PHONE }]);
  });
});
