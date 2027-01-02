import { FixtureConnection, fail, ok } from '../../../test/fixture-connection';
import type { UbusResult } from '../ubus/types';
import { httpProbe, runTool } from './diag';

describe('runTool', () => {
  it('execs the tool with a long timeout and parses stdout and stderr together', async () => {
    const conn = new FixtureConnection().override(
      'file.exec',
      ok({
        code: 0,
        stderr: 'traceroute to 1.1.1.1 (1.1.1.1), 20 hops max, 46 byte packets\n',
        stdout: ' 1  192.168.8.1  0.5 ms\n 2  1.1.1.1  9.1 ms\n',
      }),
    );
    let t = 0;
    const r = await runTool(conn, 'traceroute', '1.1.1.1', {}, () => (t += 250));
    expect(conn.calls.at(-1)).toMatchObject({
      object: 'file',
      method: 'exec',
      params: { command: '/bin/traceroute', params: ['-n', '-w', '1', '-q', '1', '-m', '20', '1.1.1.1'] },
    });
    expect(r).toMatchObject({ tool: 'traceroute', code: 0, ms: 250 });
    expect(r.summary).toHaveLength(2);
  });

  it('refuses targets that are not host names or addresses', async () => {
    await expect(runTool(new FixtureConnection(), 'ping', '-f 1.1.1.1')).rejects.toThrow('target-invalid');
  });
});

describe('httpProbe', () => {
  /** Answers `file exec` by command; commands not listed are refused like a missing ACL. */
  const exec = (answers: Record<string, UbusResult>) =>
    new FixtureConnection('none').override(
      'file.exec',
      (call) => answers[String(call.params?.command)] ?? fail('PERMISSION_DENIED', 'file.exec'),
    );
  const clock = () => {
    let t = 0;
    return () => (t += 100);
  };

  it('asks curl for the status code of the site', async () => {
    const conn = exec({ '/usr/bin/curl': ok({ code: 0, stdout: '301' }) });
    expect(await httpProbe(conn, 'www.example.com', clock())).toEqual({
      ran: true,
      tool: 'curl',
      ok: true,
      status: 301,
      ms: 100,
    });
    expect(conn.calls[0].params).toEqual({
      command: '/usr/bin/curl',
      params: ['-sI', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '8', 'https://www.example.com/'],
    });
  });

  it('names curl’s failures', async () => {
    const conn = exec({ '/usr/bin/curl': ok({ code: 28, stdout: '000' }) });
    expect(await httpProbe(conn, 'www.example.com', clock())).toEqual({
      ran: true,
      tool: 'curl',
      ok: false,
      error: 'timeout',
      detail: 'curl exit 28',
      ms: 100,
    });
  });

  it('falls back to uclient-fetch without curl; an HTTP error still means the site answered', async () => {
    const conn = exec({
      '/usr/bin/curl': ok({ code: 127, stdout: '' }),
      '/bin/uclient-fetch': ok({ code: 8, stderr: 'Connecting to 198.51.100.7:443\nHTTP error 404\n' }),
    });
    expect(await httpProbe(conn, 'www.example.com', clock())).toEqual({
      ran: true,
      tool: 'uclient-fetch',
      ok: true,
      status: 404,
      ms: 100,
    });
    expect(conn.calls[1].params).toEqual({
      command: '/bin/uclient-fetch',
      params: ['--spider', '-T', '8', 'https://www.example.com/'],
    });
  });

  it('reports what uclient-fetch says when the site does not answer', async () => {
    const conn = exec({
      '/bin/uclient-fetch': ok({
        code: 4,
        stderr: 'Connecting to 198.51.100.7:443\nConnection error: Connection timed out\n',
      }),
    });
    expect(await httpProbe(conn, 'www.example.com', clock())).toEqual({
      ran: true,
      tool: 'uclient-fetch',
      ok: false,
      error: 'timeout',
      detail: 'Connection error: Connection timed out',
      ms: 100,
    });
  });

  it('did not run when the router has no TLS support: that says nothing about the site', async () => {
    const noTls = ok({
      code: 1,
      stderr:
        'SSL support not available, please install one of the libustream-.*[ssl|tls] packages as well as the ca-bundle and ca-certificates packages.\n',
    });
    expect(await httpProbe(exec({ '/bin/uclient-fetch': noTls }), 'www.example.com', clock())).toEqual({ ran: false });
    // curl without a readable CA bundle (exit 77) is no usable curl: uclient-fetch is next, else nothing ran.
    const caMissing = ok({ code: 77, stdout: '000' });
    expect(await httpProbe(exec({ '/usr/bin/curl': caMissing }), 'www.example.com', clock())).toEqual({ ran: false });
    const fetched = exec({ '/usr/bin/curl': caMissing, '/bin/uclient-fetch': ok({ code: 0, stderr: '' }) });
    expect(await httpProbe(fetched, 'www.example.com', clock())).toEqual({
      ran: true,
      tool: 'uclient-fetch',
      ok: true,
      ms: 100,
    });
  });

  it('did not run without either tool, and refuses bad hosts', async () => {
    expect(await httpProbe(exec({}), 'www.example.com')).toEqual({ ran: false });
    await expect(httpProbe(exec({}), '-k example.com')).rejects.toThrow('target-invalid');
  });
});
