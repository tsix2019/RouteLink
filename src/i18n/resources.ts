import enAgent from './locales/en/agent.json';
import enApplock from './locales/en/applock.json';
import enAssistant from './locales/en/assistant.json';
import enCommon from './locales/en/common.json';
import enControl from './locales/en/control.json';
import enDevices from './locales/en/devices.json';
import enDiagnostics from './locales/en/diagnostics.json';
import enErrors from './locales/en/errors.json';
import enLive from './locales/en/live.json';
import enMore from './locales/en/more.json';
import enNetcheck from './locales/en/netcheck.json';
import enNetwork from './locales/en/network.json';
import enOnboarding from './locales/en/onboarding.json';
import enOverview from './locales/en/overview.json';
import enProxy from './locales/en/proxy.json';
import enRemote from './locales/en/remote.json';
import enRisk from './locales/en/risk.json';
import enRoaming from './locales/en/roaming.json';
import enRouters from './locales/en/routers.json';
import enSettings from './locales/en/settings.json';
import enStorage from './locales/en/storage.json';
import enTerminal from './locales/en/terminal.json';
import enTimeline from './locales/en/timeline.json';
import enTraffic from './locales/en/traffic.json';
import enWifitools from './locales/en/wifitools.json';
import enWireless from './locales/en/wireless.json';
import zhAgent from './locales/zh-CN/agent.json';
import zhApplock from './locales/zh-CN/applock.json';
import zhAssistant from './locales/zh-CN/assistant.json';
import zhCommon from './locales/zh-CN/common.json';
import zhControl from './locales/zh-CN/control.json';
import zhDevices from './locales/zh-CN/devices.json';
import zhDiagnostics from './locales/zh-CN/diagnostics.json';
import zhErrors from './locales/zh-CN/errors.json';
import zhLive from './locales/zh-CN/live.json';
import zhMore from './locales/zh-CN/more.json';
import zhNetcheck from './locales/zh-CN/netcheck.json';
import zhNetwork from './locales/zh-CN/network.json';
import zhOnboarding from './locales/zh-CN/onboarding.json';
import zhOverview from './locales/zh-CN/overview.json';
import zhProxy from './locales/zh-CN/proxy.json';
import zhRemote from './locales/zh-CN/remote.json';
import zhRisk from './locales/zh-CN/risk.json';
import zhRoaming from './locales/zh-CN/roaming.json';
import zhRouters from './locales/zh-CN/routers.json';
import zhSettings from './locales/zh-CN/settings.json';
import zhStorage from './locales/zh-CN/storage.json';
import zhTerminal from './locales/zh-CN/terminal.json';
import zhTimeline from './locales/zh-CN/timeline.json';
import zhTraffic from './locales/zh-CN/traffic.json';
import zhWifitools from './locales/zh-CN/wifitools.json';
import zhWireless from './locales/zh-CN/wireless.json';

export const namespaces = [
  'common',
  'onboarding',
  'routers',
  'overview',
  'devices',
  'wireless',
  'network',
  'more',
  'settings',
  'errors',
  'risk',
  'traffic',
  'agent',
  'terminal',
  'assistant',
  'diagnostics',
  'wifitools',
  'control',
  'live',
  'proxy',
  'remote',
  'netcheck',
  'storage',
  'roaming',
  'applock',
  'timeline',
] as const;

export type Namespace = (typeof namespaces)[number];

export const resources = {
  'zh-CN': {
    common: zhCommon,
    onboarding: zhOnboarding,
    routers: zhRouters,
    overview: zhOverview,
    devices: zhDevices,
    wireless: zhWireless,
    network: zhNetwork,
    more: zhMore,
    settings: zhSettings,
    errors: zhErrors,
    risk: zhRisk,
    traffic: zhTraffic,
    agent: zhAgent,
    terminal: zhTerminal,
    assistant: zhAssistant,
    diagnostics: zhDiagnostics,
    wifitools: zhWifitools,
    control: zhControl,
    live: zhLive,
    proxy: zhProxy,
    remote: zhRemote,
    netcheck: zhNetcheck,
    storage: zhStorage,
    roaming: zhRoaming,
    applock: zhApplock,
    timeline: zhTimeline,
  },
  en: {
    common: enCommon,
    onboarding: enOnboarding,
    routers: enRouters,
    overview: enOverview,
    devices: enDevices,
    wireless: enWireless,
    network: enNetwork,
    more: enMore,
    settings: enSettings,
    errors: enErrors,
    risk: enRisk,
    traffic: enTraffic,
    agent: enAgent,
    terminal: enTerminal,
    assistant: enAssistant,
    diagnostics: enDiagnostics,
    wifitools: enWifitools,
    control: enControl,
    live: enLive,
    proxy: enProxy,
    remote: enRemote,
    netcheck: enNetcheck,
    storage: enStorage,
    roaming: enRoaming,
    applock: enApplock,
    timeline: enTimeline,
  },
} as const;
