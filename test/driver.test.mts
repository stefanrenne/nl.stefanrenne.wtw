import { describe, expect, it } from 'vitest';
import RenoventDriver, { filterReplaceSoonMatches, parseAdapter } from '../drivers/renovent-excellent/driver.mts';
import type { ProbeResult } from '../lib/ebus/index.mts';
import { fakeHomey } from './helpers.mts';

type Handler = (data?: unknown) => Promise<unknown>;

const pair = async (probeResult: ProbeResult) => {
  const Ctor = RenoventDriver as unknown as new (homey: unknown) => RenoventDriver;
  const driver = new Ctor(fakeHomey());
  const probed: [string, number][] = [];
  driver.probe = async (host, port) => { probed.push([host, port]); return probeResult; };
  const handlers = new Map<string, Handler>();
  await driver.onPair({ setHandler: (event: string, handler: Handler) => handlers.set(event, handler) } as never);
  return { handlers, probed };
};

describe('parseAdapter', () => {
  it('accepts an address, with the default port', () => {
    expect(parseAdapter({ host: ' 192.168.40.248 ', port: '' })).toEqual({ host: '192.168.40.248', port: 9999 });
    expect(parseAdapter({ host: 'ebus-148f5c.local', port: '1234' })).toEqual({ host: 'ebus-148f5c.local', port: 1234 });
  });
  it('rejects a bad host or port', () => {
    expect(parseAdapter({ host: '' })).toBe('pair.invalid_host');
    expect(parseAdapter({ host: 'http://x' })).toBe('pair.invalid_host');
    expect(parseAdapter({ host: '1.2.3.4', port: '70000' })).toBe('pair.invalid_port');
  });
});

describe('pairing', () => {
  it('probes the adapter and offers one device with its address as settings', async () => {
    const { handlers, probed } = await pair({ ok: true });
    expect(await handlers.get('connect')!({ host: '192.168.40.248', port: '9999' })).toBe(true);
    expect(probed).toEqual([['192.168.40.248', 9999]]);
    const devices = await handlers.get('list_devices')!() as { data: { id: string }, settings: unknown }[];
    expect(devices).toHaveLength(1);
    expect(devices[0].settings).toEqual({ host: '192.168.40.248', port: 9999 });
    expect(devices[0].data.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('reports an adapter that does not answer', async () => {
    const { handlers } = await pair({ ok: false, reason: 'connection timed out' });
    await expect(handlers.get('connect')!({ host: '192.168.40.248' }))
      .rejects.toThrow('pair.unreachable {"address":"192.168.40.248:9999","reason":"connection timed out"}');
    await expect(handlers.get('list_devices')!()).rejects.toThrow('pair.not_connected');
  });

  it('rejects invalid input without probing', async () => {
    const { handlers, probed } = await pair({ ok: true });
    await expect(handlers.get('connect')!({ host: '' })).rejects.toThrow('pair.invalid_host');
    expect(probed).toEqual([]);
  });
});

describe('flow conditions', () => {
  it('checks fan mode, bypass and filter on the device', async () => {
    const homey = fakeHomey();
    const Ctor = RenoventDriver as unknown as new (homey: unknown) => RenoventDriver;
    await new Ctor(homey).onInit();
    const values: Record<string, unknown> = { fan_mode: '2', bypass_status: 'open', filter_dirty: false };
    const device = { getCapabilityValue: (id: string) => values[id] };
    const run = (id: string, args: object = {}) => homey.conditions.get(id)!({ device, ...args });
    expect(await run('fan_mode_is', { mode: '2' })).toBe(true);
    expect(await run('fan_mode_is', { mode: '3' })).toBe(false);
    expect(await run('bypass_is_open')).toBe(true);
    expect(await run('filter_is_dirty')).toBe(false);
    values.bypass_status = 'closing';
    expect(await run('bypass_is_open')).toBe(false);
  });
});

describe('flow actions', () => {
  it('passes set, boost and back-to-switch to the device', async () => {
    const homey = fakeHomey();
    const Ctor = RenoventDriver as unknown as new (homey: unknown) => RenoventDriver;
    await new Ctor(homey).onInit();
    const calls: string[] = [];
    const device = {
      setFanMode: async (m: number) => { calls.push(`set ${m}`); },
      boost: async (m: number, min: number) => { calls.push(`boost ${m} ${min}`); },
      followSwitch: async () => { calls.push('follow'); },
    };
    await homey.actions.get('set_fan_mode')!({ device, mode: '2' });
    await homey.actions.get('boost')!({ device, mode: '3', minutes: 15 });
    await homey.actions.get('follow_switch')!({ device });
    expect(calls).toEqual(['set 2', 'boost 3 15', 'follow']);
  });
});

describe('flow trigger "filter needs replacing within N days"', () => {
  it('matches once, when the estimate crosses N from above', async () => {
    const homey = fakeHomey();
    const Ctor = RenoventDriver as unknown as new (homey: unknown) => RenoventDriver;
    await new Ctor(homey).onInit();
    const run = (days: number, previous: number, daysLeft: number) =>
      homey.triggerListeners.get('filter_replace_soon')!({ days }, { previous, daysLeft });
    expect(await run(14, 15, 14)).toBe(true);
    expect(await run(14, 20, 9)).toBe(true);
    expect(await run(14, 14, 13)).toBe(false); // already at or below N before
    expect(await run(14, 30, 20)).toBe(false); // not there yet
    expect(filterReplaceSoonMatches(7, { previous: 8, daysLeft: 0 })).toBe(true);
  });
});
