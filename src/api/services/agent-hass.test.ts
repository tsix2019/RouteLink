import type { UciSection } from '../uci';
import {
  DEFAULT_HASS,
  hassChanges,
  parseHass,
  parseHassStatus,
  topicOk,
  validateHass,
  type HassSettings,
} from './agent-hass';

const section = (values: Record<string, string>): UciSection => ({ '.name': 'mqtt', '.type': 'mqtt', ...values });

describe('agent-hass', () => {
  it('reads defaults when the section is missing (configs from before the feature)', () => {
    expect(parseHass({})).toEqual(DEFAULT_HASS);
  });

  it('parses the mqtt section and falls back on bad values', () => {
    const s = parseHass({
      mqtt: section({
        enabled: '1',
        host: '192.168.1.10',
        port: '99999',
        username: 'rl',
        password: 'p w',
        devices: 'nope',
        base_topic: '',
        node_id: 'home',
      }),
    });
    expect(s).toEqual<HassSettings>({
      enabled: true,
      host: '192.168.1.10',
      port: 1883,
      username: 'rl',
      password: 'p w',
      devices: 'marked',
      baseTopic: 'routelink',
      discoveryPrefix: 'homeassistant',
      nodeId: 'home',
    });
    expect(parseHass({ mqtt: section({ devices: 'all', port: '8883' }) })).toMatchObject({
      devices: 'all',
      port: 8883,
    });
  });

  it('validates like the plugin', () => {
    const ok: HassSettings = { ...DEFAULT_HASS, enabled: true, host: 'homeassistant.lan' };
    expect(validateHass(ok)).toEqual([]);
    expect(validateHass({ ...ok, host: '' })).toEqual(['host']);
    // switched off, the broker may stay empty
    expect(validateHass({ ...ok, enabled: false, host: '' })).toEqual([]);
    expect(validateHass({ ...ok, host: 'fd00::1' })).toEqual([]);
    expect(validateHass({ ...ok, host: 'http://x' })).toEqual(['host']);
    expect(validateHass({ ...ok, port: 0 })).toEqual(['port']);
    expect(validateHass({ ...ok, baseTopic: 'a/#' })).toEqual(['base-topic']);
    expect(validateHass({ ...ok, discoveryPrefix: '/ha' })).toEqual(['prefix']);
    expect(validateHass({ ...ok, nodeId: 'Home Router' })).toEqual(['node-id']);
    expect(topicOk('home/routelink')).toBe(true);
    expect(topicOk('a//b')).toBe(false);
    expect(topicOk('a b')).toBe(false);
  });

  it('adds the named section when it is missing, else sets it', () => {
    const s: HassSettings = { ...DEFAULT_HASS, enabled: true, host: ' 10.0.0.5 ', username: 'rl', password: 'x' };
    const add = hassChanges({}, s);
    expect(add).toHaveLength(1);
    expect(add[0]?.params).toMatchObject({
      config: 'routelink',
      type: 'mqtt',
      name: 'mqtt',
      values: { enabled: '1', host: '10.0.0.5', port: '1883', devices: 'marked' },
    });
    const set = hassChanges({ mqtt: section({}) }, s);
    expect(set[0]?.params).toMatchObject({ config: 'routelink', section: 'mqtt' });
  });

  it('parses mqtt_status', () => {
    expect(
      parseHassStatus({
        enabled: true,
        connected: true,
        since: 100,
        last_error: '',
        last_error_ts: 0,
        node_id: '001122aabbcc',
        devices: 3,
        entities: 30,
        published: 120,
      }),
    ).toEqual({
      enabled: true,
      connected: true,
      since: 100,
      lastError: '',
      lastErrorTs: 0,
      nodeId: '001122aabbcc',
      devices: 3,
      entities: 30,
      published: 120,
    });
    expect(parseHassStatus(null)).toMatchObject({ enabled: false, connected: false, devices: 0 });
  });
});
