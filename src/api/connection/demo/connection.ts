import { NativeError } from '../../http/errors';
import { UbusError } from '../../ubus/errors';
import type { CallOptions } from '../../ubus/session';
import { callKey, type UbusCall, type UbusResult } from '../../ubus/types';
import type { BulkTransfer, RouterConnection } from '../types';
import { NFT, NFT_ARGS } from '../../services/exposure';
import { demoBulk } from './bulk';
import { demoBackup } from './maintenance';
import { demoNftRuleset } from './exposure';
import { demoPackageHelper } from './packages';
import { apHandlers } from './ap';
import { handlers, hostapdHandler } from './handlers';
import { createDemoState, tick, type DemoState } from './state';
import { DEMO_AP_ID, hostapdHandler as wifiHostapd } from './wifi';

export const DEMO_ROUTER_ID = 'demo';
export { DEMO_AP_ID };
export { DEMO_AP_NAME } from './wifi';

/** A simulated OpenWrt router; writes mutate in-memory state and are lost on restart. */
export class DemoConnection implements RouterConnection {
  readonly kind = 'demo' as const;
  readonly routerId = DEMO_ROUTER_ID;
  readonly state: DemoState;
  readonly bulk: BulkTransfer;

  constructor(
    seed = 2026,
    private readonly clock: () => number = Date.now,
    /** Package installs take a moment on a real router; tests pass 0. */
    private readonly cgiLatencyMs = 700,
  ) {
    this.state = createDemoState(seed, clock());
    this.bulk = demoBulk({ now: clock });
  }

  async call<T>(object: string, method: string, params?: Record<string, unknown>, options?: CallOptions): Promise<T> {
    const [r] = await this.batch([{ object, method, params }], options);
    if (!r.ok) throw r.error;
    return r.data as T;
  }

  async batch(calls: UbusCall[], _options?: CallOptions): Promise<UbusResult[]> {
    const now = this.clock();
    this.checkReboot(now);
    tick(this.state, now);
    return calls.map((call) => {
      const handler = handlers[callKey(call)] ?? hostapdHandler(call.object, call.method);
      if (!handler) return { ok: false, error: new UbusError('METHOD_NOT_FOUND', callKey(call)) };
      try {
        return { ok: true, data: handler(this.state, call.params ?? {}, now) };
      } catch (error) {
        if (error instanceof UbusError) return { ok: false, error };
        throw error;
      }
    });
  }

  /** The app runs LuCI's package helper and nft (the security checkup) through cgi-exec. */
  async cgiExec(argv: string[]): Promise<string> {
    // Listing the ruleset is instant on a router; only package installs take a while.
    if (argv[0] === NFT) {
      this.checkReboot(this.clock());
      // rpcd grants this one command line only, as on a stock router.
      if (argv.join(' ') !== [NFT, ...NFT_ARGS].join(' ')) throw new UbusError('PERMISSION_DENIED', `cgi-exec ${argv.join(' ')}`);
      return demoNftRuleset(this.state);
    }
    if (this.cgiLatencyMs) await new Promise((resolve) => setTimeout(resolve, this.cgiLatencyMs));
    this.checkReboot(this.clock());
    if (argv[0] !== '/usr/libexec/package-manager-call')
      throw new UbusError('PERMISSION_DENIED', `cgi-exec ${argv[0]}`);
    return demoPackageHelper(this.state, argv);
  }

  /** Files the app reads through cgi-download: served like `file read`. */
  async cgiRead(path: string): Promise<string> {
    const [r] = await this.batch([{ object: 'file', method: 'read', params: { path } }]);
    if (!r.ok) throw r.error;
    return String((r.data as { data?: unknown }).data ?? '');
  }

  async downloadBackup(): Promise<Uint8Array> {
    this.checkReboot(this.clock());
    return demoBackup(this.state, this.clock());
  }

  async ping(): Promise<boolean> {
    return !this.state.rebootingUntil || this.state.rebootingUntil <= this.clock();
  }

  /** The demo clock (shared with the demo AP). */
  now(): number {
    return this.clock();
  }

  /** While "rebooting" every call fails like an unreachable router; afterwards uptime restarts. */
  private checkReboot(now: number) {
    const until = this.state.rebootingUntil;
    if (!until) return;
    if (now < until) throw new NativeError('ERR_UNREACHABLE', 'demo router is rebooting');
    this.state.rebootingUntil = undefined;
    this.state.bootTime = until;
    this.state.lastTick = now;
  }
}

/**
 * The demo access point of the demo router's network group (P2). It shares the gateway's state (devices,
 * the plugin) and clock; its own config lives in `state.ap`.
 */
export class DemoApConnection implements RouterConnection {
  readonly kind = 'demo' as const;
  readonly routerId = DEMO_AP_ID;

  constructor(private readonly gateway: DemoConnection) {}

  /** The phone reaches the AP over the same simulated LAN. */
  get bulk(): BulkTransfer {
    return this.gateway.bulk;
  }

  get state(): DemoState {
    return this.gateway.state;
  }

  async call<T>(object: string, method: string, params?: Record<string, unknown>, options?: CallOptions): Promise<T> {
    const [r] = await this.batch([{ object, method, params }], options);
    if (!r.ok) throw r.error;
    return r.data as T;
  }

  async batch(calls: UbusCall[], _options?: CallOptions): Promise<UbusResult[]> {
    const now = this.gateway.now();
    tick(this.state, now);
    return calls.map((call) => {
      const handler = apHandlers[callKey(call)] ?? wifiHostapd(call.object, 'ap', call.method);
      if (!handler) return { ok: false, error: new UbusError('METHOD_NOT_FOUND', callKey(call)) };
      try {
        return { ok: true, data: handler(this.state, call.params ?? {}, now) };
      } catch (error) {
        if (error instanceof UbusError) return { ok: false, error };
        throw error;
      }
    });
  }

  async ping(): Promise<boolean> {
    return true;
  }
}
