import {
  IP_SOURCES,
  LATENCY_TIMEOUT_MS,
  SITES,
  type IpResult,
  type IpSource,
  type LatencyResult,
  type Site,
} from './checks';

export type Fetch = typeof fetch;

/** fetch() that gives up after `timeoutMs` (the AbortController cancels the request). */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = LATENCY_TIMEOUT_MS,
  doFetch: Fetch = fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await doFetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** One lookup service; a failure (network, timeout, unexpected body) marks only its own tile. */
export async function lookupIp(source: IpSource, doFetch: Fetch = fetch): Promise<IpResult> {
  try {
    const res = await fetchWithTimeout(
      source.url,
      { headers: { Accept: 'application/json' }, cache: 'no-store' },
      LATENCY_TIMEOUT_MS,
      doFetch,
    );
    if (!res.ok) return { id: source.id, ok: false };
    const info = source.parse(await res.json());
    return info ? { id: source.id, ok: true, info } : { id: source.id, ok: false };
  } catch {
    return { id: source.id, ok: false };
  }
}

export const checkPublicIps = (doFetch: Fetch = fetch, sources: readonly IpSource[] = IP_SOURCES) =>
  Promise.all(sources.map((s) => lookupIp(s, doFetch)));

/** Time to the response headers of a small GET; any HTTP status means the site answered. */
export async function measureSite(
  site: Site,
  doFetch: Fetch = fetch,
  now: () => number = Date.now,
): Promise<LatencyResult> {
  const start = now();
  try {
    await fetchWithTimeout(site.url, { method: 'GET', cache: 'no-store' }, LATENCY_TIMEOUT_MS, doFetch);
    return { id: site.id, ms: Math.max(1, Math.round(now() - start)) };
  } catch {
    return { id: site.id, ms: null };
  }
}

export const measureSites = (doFetch: Fetch = fetch, sites: readonly Site[] = SITES) =>
  Promise.all(sites.map((s) => measureSite(s, doFetch)));
