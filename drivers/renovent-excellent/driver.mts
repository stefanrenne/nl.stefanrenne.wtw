import { randomUUID } from 'node:crypto';
import Homey from 'homey';
import type RenoventDevice from './device.mts';
import type { FilterReplaceSoonState } from './device.mts';
import { probe } from '../../lib/ebus/index.mts';

export type PairSession = Parameters<Homey.Driver['onPair']>[0];
type Adapter = { host: string, port: number };

export const DEFAULT_PORT = 9999;

/** Validates the pair form. Returns the adapter, or the locale key of the error. */
export const parseAdapter = (data: { host?: unknown, port?: unknown }): Adapter | string => {
  const host = String(data.host ?? '').trim();
  const port = data.port === undefined || data.port === '' ? DEFAULT_PORT : Number(data.port);
  if (!/^[A-Za-z0-9.-]+$/.test(host)) return 'pair.invalid_host';
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'pair.invalid_port';
  return { host, port };
};

/** Run listener of `filter_replace_soon`: true once, when the estimate goes from above `days` to `days` or below. */
export const filterReplaceSoonMatches = (days: number, state: FilterReplaceSoonState): boolean =>
  state.previous > days && state.daysLeft <= days;

export default class RenoventDriver extends Homey.Driver {
  /** Injectable for tests. */
  probe = probe;

  async onInit() {
    type Args = { device: Homey.Device, mode?: string };
    const condition = (id: string, check: (device: Homey.Device, args: Args) => boolean) =>
      this.homey.flow.getConditionCard(id).registerRunListener(async (args: Args) => check(args.device, args));
    condition('fan_mode_is', (device, args) => device.getCapabilityValue('fan_mode') === args.mode);
    condition('bypass_is_open', (device) => device.getCapabilityValue('bypass_status') === 'open');
    condition('filter_is_dirty', (device) => device.getCapabilityValue('filter_dirty') === true);
    // Matches when the estimate crosses the card's number: from above it to it or below.
    (this.homey.flow.getDeviceTriggerCard('filter_replace_soon') as unknown as {
      registerRunListener(listener: (args: { days: number }, state: FilterReplaceSoonState) => Promise<boolean>): unknown,
    }).registerRunListener(async (args, state) => filterReplaceSoonMatches(Number(args.days), state));
    type ActionArgs = { device: RenoventDevice, mode?: string, minutes?: number };
    const action = (id: string, run: (args: ActionArgs) => Promise<void>) =>
      this.homey.flow.getActionCard(id).registerRunListener(async (args: ActionArgs) => { await run(args); return true; });
    action('set_fan_mode', ({ device, mode }) => device.setFanMode(Number(mode)));
    action('boost', ({ device, mode, minutes }) => device.boost(Number(mode), Number(minutes)));
    action('follow_switch', ({ device }) => device.followSwitch());
    this.log('Renovent Excellent driver initialized');
  }

  async onPair(session: PairSession) {
    let adapter: Adapter | null = null;

    // From pair/connect.html: check that an eBUS adapter answers before offering the device.
    session.setHandler('connect', async (data: { host?: unknown, port?: unknown }) => {
      const parsed = parseAdapter(data);
      if (typeof parsed === 'string') throw new Error(this.homey.__(parsed));
      const result = await this.probe(parsed.host, parsed.port);
      if (!result.ok) {
        throw new Error(this.homey.__('pair.unreachable', { address: `${parsed.host}:${parsed.port}`, reason: result.reason }));
      }
      adapter = parsed;
      return true;
    });

    session.setHandler('list_devices', async () => {
      if (!adapter) throw new Error(this.homey.__('pair.not_connected'));
      return [{
        name: 'Brink Renovent Excellent',
        data: { id: randomUUID() },
        settings: { host: adapter.host, port: adapter.port },
      }];
    });
  }
}
