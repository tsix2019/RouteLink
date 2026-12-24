import { FakeHttpClient, ubusEndpoint } from '../http/fake';
import { UbusError } from '../ubus/errors';
import { LiveConnection, uploadBody } from './live';

let logins = 0;
const endpoint = ubusEndpoint({
  'session.login': () => [0, { ubus_rpc_session: `S${++logins}`, expires: 300 }],
});

interface Sent {
  url: string;
  init?: RequestInit;
}

function fakeFetch(answers: { status: number; text?: string; chunks?: number[] }[]) {
  const sent: Sent[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    sent.push({ url, init });
    const a = answers.shift() ?? { status: 200 };
    const chunks = [...(a.chunks ?? [])];
    return {
      ok: a.status >= 200 && a.status < 300,
      status: a.status,
      text: async () => a.text ?? '',
      arrayBuffer: async () => new ArrayBuffer(0),
      body: a.chunks
        ? {
            getReader: () => ({
              read: async () => {
                const n = chunks.shift();
                return n === undefined ? { done: true, value: undefined } : { done: false, value: new Uint8Array(n) };
              },
            }),
          }
        : null,
    } as unknown as Response;
  }) as typeof fetch;
  return { f, sent };
}

const make = (fetch?: typeof globalThis.fetch, baseUrl = 'http://192.168.1.1', tlsSha256?: string) =>
  new LiveConnection({
    routerId: 'r1',
    baseUrl,
    username: 'root',
    password: 'p',
    tlsSha256,
    http: new FakeHttpClient().on(`POST ${baseUrl}/ubus`, endpoint),
    fetch,
  });

beforeEach(() => {
  logins = 0;
});

describe('bulk transfers for the LAN test', () => {
  it('exists only with a fetch that can check the certificate', () => {
    expect(make(fakeFetch([]).f).bulk).toBeDefined();
    expect(make(undefined).bulk).toBeUndefined();
    expect(make(fakeFetch([]).f, 'https://r', 'ab'.repeat(32)).bulk).toBeUndefined();
    // Moved and forked connections keep it.
    expect(make(fakeFetch([]).f).fork().bulk).toBeDefined();
  });

  it('downloads a static file without caching, counting the bytes as they come', async () => {
    const { f, sent } = fakeFetch([{ status: 200, chunks: [1000, 2000, 500] }]);
    const counted: number[] = [];
    await make(f).bulk!.download('/luci-static/resources/ui.js', (n) => counted.push(n));
    expect(counted).toEqual([1000, 2000, 500]);
    expect(sent[0].url).toMatch(/^http:\/\/192\.168\.1\.1\/luci-static\/resources\/ui\.js\?rl=\w+$/);
    expect(sent[0].init?.cache).toBe('no-store');
  });

  it('fails on an error page instead of counting it', async () => {
    const { f } = fakeFetch([{ status: 404 }]);
    await expect(make(f).bulk!.download('/x.js', () => undefined)).rejects.toThrow('HTTP 404');
  });

  it('uploads with the session, logging in again once when it expired', async () => {
    const { f, sent } = fakeFetch([{ status: 403, text: 'Session expired' }, { status: 200, text: '{"size":3}' }]);
    await make(f).bulk!.upload('/tmp/upload.ipk', new Uint8Array([1, 2, 3]));
    expect(sent.map((s) => s.url)).toEqual(['http://192.168.1.1/cgi-bin/cgi-upload', 'http://192.168.1.1/cgi-bin/cgi-upload']);
    const body = new TextDecoder().decode(sent[1].init!.body as Uint8Array);
    expect(body).toContain('name="sessionid"\r\n\r\nS2\r\n');
    expect(body.indexOf('sessionid')).toBeLessThan(body.indexOf('name="filename"'));
    expect(body).toContain('name="filename"\r\n\r\n/tmp/upload.ipk\r\n');
  });

  it('reports an ACL denial as a permission error', async () => {
    const { f, sent } = fakeFetch([{ status: 403, text: 'Access to path denied by ACL' }]);
    await expect(make(f).bulk!.upload('/tmp/upload.ipk', new Uint8Array(1))).rejects.toBeInstanceOf(UbusError);
    expect(sent).toHaveLength(1);
  });
});

it('builds the multipart body around the data', () => {
  const body = uploadBody('SID', '/tmp/upload.apk', new Uint8Array([0x41, 0x42]));
  const text = new TextDecoder().decode(body);
  expect(text).toMatch(/filename="speedtest\.bin"\r\nContent-Type: application\/octet-stream\r\n\r\nAB\r\n--[-\w]+--\r\n$/);
});
