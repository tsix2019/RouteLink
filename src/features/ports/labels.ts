import type { EthernetPort } from '@/api/services/ports';
import type { AppT as T } from '@/i18n';
import { formatLinkSpeed } from '@/utils/format';

/** Compact speed for a port tile: 10M, 100M, 1G, 2.5G, 10G. */
export function shortSpeed(mbps: number): string {
  return mbps >= 1000 ? `${Number((mbps / 1000).toFixed(1))}G` : `${mbps}M`;
}

/** "WAN", "LAN 2", "LAN", or the device / switch port when the role is unknown. */
export function portLabel(t: T, p: EthernetPort): string {
  if (p.role.kind === 'wan') return t('network:ports.wan');
  if (p.role.kind === 'lan')
    return p.role.index !== undefined ? t('network:ports.lan', { n: p.role.index }) : t('network:ports.lanOnly');
  return p.device ?? (p.switchPort ? t('network:ports.switchPort', { n: p.switchPort.port }) : p.id);
}

/** What the hardware calls the port: the device, or "Port 3" on a swconfig switch. */
export function portDeviceName(t: T, p: EthernetPort): string {
  return p.device ?? (p.switchPort ? t('network:ports.switchPort', { n: p.switchPort.port }) : p.id);
}

/** "1 Gbps · Full duplex", "Connected" (speed unknown), "No cable", "Disabled". */
export function linkSummary(t: T, p: EthernetPort): string {
  if (!p.up) return t('network:ports.disabled');
  if (!p.carrier) return t('network:ports.noLink');
  if (!p.speedMbps) return t('network:ports.linked');
  return [formatLinkSpeed(p.speedMbps), p.duplex ? t(`network:ports.${p.duplex}`) : undefined]
    .filter(Boolean)
    .join(' · ');
}
