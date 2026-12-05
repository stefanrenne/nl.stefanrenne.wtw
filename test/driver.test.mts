import { describe, expect, it } from 'vitest';
import RenoventDriver, { parseAdapter } from '../drivers/renovent-excellent/driver.mts';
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
