import type { RouterConnection } from '../connection/types';
import type { UbusCall } from '../ubus/types';
import { uci, type UciSection } from '../uci';
import { bool, num, obj, str } from './agent-parse';

/**
 * Home Assistant over MQTT (docs/superpowers/specs/2026-12-25-home-assistant-integration-design.md):
 * routelinkd's `config mqtt 'mqtt'` section and its `mqtt_status`. The plugin publishes the router and
 * the chosen devices through MQTT discovery; nothing is needed in Home Assistant besides the MQTT
 * integration.
 */

/** Which LAN devices get entities; a device section's `option ha` overrides it. */
export const HASS_DEVICE_CHOICES = ['marked', 'watched', 'all', 'selected'] as const;
export type HassDevices = (typeof HASS_DEVICE_CHOICES)[number];

export interface HassSettings {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  password: string;
  devices: HassDevices;
  baseTopic: string;
  discoveryPrefix: string;
  /** Empty: from the LAN's MAC address. */
  nodeId: string;
}

export interface HassStatus {
  enabled: boolean;
  connected: boolean;
  /** Epoch seconds: connected since, or trying since. */
  since: number;
  lastError: string;
  lastErrorTs: number;
  nodeId: string;
  devices: number;
  entities: number;
  published: number;
}

export const DEFAULT_HASS: HassSettings = {
  enabled: false,
  host: '',
  port: 1883,
  username: '',
  password: '',
  devices: 'marked',
  baseTopic: 'routelink',
  discoveryPrefix: 'homeassistant',
  nodeId: '',
};

const flag = (v: unknown) => v === '1' || v === 'true' || v === 'on' || v === 'yes';

export function parseHass(values: Record<string, UciSection>): HassSettings {
  const s = values.mqtt;
  if (!s) return { ...DEFAULT_HASS };
  const port = Number.parseInt(String(s.port ?? ''), 10);
  const devices = HASS_DEVICE_CHOICES.find((d) => d === s.devices) ?? 'marked';
  const text = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
  return {
    enabled: flag(s.enabled),
    host: text(s.host),
    port: Number.isFinite(port) && port > 0 && port < 65536 ? port : DEFAULT_HASS.port,
    username: text(s.username),
    password: text(s.password),
    devices,
    baseTopic: text(s.base_topic) || DEFAULT_HASS.baseTopic,
    discoveryPrefix: text(s.discovery_prefix) || DEFAULT_HASS.discoveryPrefix,
    nodeId: text(s.node_id),
  };
}

export type HassIssue = 'host' | 'port' | 'base-topic' | 'prefix' | 'node-id';

/** As routelinkd's rl_ha_topic_ok: no wildcards, spaces, empty levels or leading / trailing '/'. */
export const topicOk = (s: string) =>
  s.length > 0 && s.length <= 60 && !/[#+\s]/.test(s) && !s.startsWith('/') && !s.endsWith('/') && !s.includes('//');

const HOST_RE = /^(?:[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*|\[?[0-9a-fA-F:]+\]?)$/;

export function validateHass(s: HassSettings): HassIssue[] {
  const issues: HassIssue[] = [];
  if (s.enabled && !HOST_RE.test(s.host.trim())) issues.push('host');
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) issues.push('port');
  if (!topicOk(s.baseTopic.trim())) issues.push('base-topic');
  if (!topicOk(s.discoveryPrefix.trim())) issues.push('prefix');
  if (s.nodeId.trim() && !/^[a-z0-9_-]{1,23}$/.test(s.nodeId.trim())) issues.push('node-id');
  return issues;
}

/** uci calls saving the settings; the section may not exist on configs from before 1.1. */
export function hassChanges(current: Record<string, UciSection>, s: HassSettings): UbusCall[] {
  const values = {
    enabled: s.enabled ? '1' : '0',
    host: s.host.trim(),
    port: String(s.port),
    username: s.username.trim(),
    password: s.password,
    devices: s.devices,
    base_topic: s.baseTopic.trim(),
    discovery_prefix: s.discoveryPrefix.trim(),
    node_id: s.nodeId.trim(),
  };
  return current.mqtt ? [uci.set('routelink', 'mqtt', values)] : [uci.add('routelink', 'mqtt', values, 'mqtt')];
}

export function parseHassStatus(raw: unknown): HassStatus {
  const r = obj(raw);
  return {
    enabled: bool(r.enabled),
    connected: bool(r.connected),
    since: num(r.since),
    lastError: str(r.last_error),
    lastErrorTs: num(r.last_error_ts),
    nodeId: str(r.node_id),
    devices: num(r.devices),
    entities: num(r.entities),
    published: num(r.published),
  };
}

export async function hassStatus(conn: RouterConnection): Promise<HassStatus> {
  return parseHassStatus(await conn.call('routelink', 'mqtt_status', {}));
}

export async function getHass(conn: RouterConnection): Promise<HassSettings> {
  return parseHass(await uci.get(conn, 'routelink'));
}
