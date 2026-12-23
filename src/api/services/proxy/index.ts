import { isAvailable, type Capabilities, type Feature } from '../../capabilities';
import { openclash } from './openclash';
import { passwall } from './passwall';
import { ssrplus } from './ssrplus';
import { PROXY_PLUGINS, type ProxyPlugin, type ProxyService } from './types';

export * from './types';

export const PROXY_SERVICES: Record<ProxyPlugin, ProxyService> = { openclash, ssrplus, passwall };

export const PROXY_FEATURES: Record<ProxyPlugin, Feature> = {
  openclash: 'proxy.openclash',
  ssrplus: 'proxy.ssrplus',
  passwall: 'proxy.passwall',
};

export const isProxyPlugin = (v: unknown): v is ProxyPlugin => PROXY_PLUGINS.includes(v as ProxyPlugin);

/** The plugins this router has (installed and usable with this login). */
export const detectedPlugins = (caps: Capabilities | undefined): ProxyPlugin[] =>
  PROXY_PLUGINS.filter((p) => isAvailable(caps, PROXY_FEATURES[p]));
