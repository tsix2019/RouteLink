export * from './tailscale';
export * from './zerotier';
export type { DaemonState } from './common';

/** Whether the app reaches the router through this VPN (so switching it off may cut the app off). */
export { viaTailscale, viaZerotier } from './via';
