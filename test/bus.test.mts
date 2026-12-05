import { afterEach, describe, expect, it } from 'vitest';
import { type ReceiverEvent, createBus, formatEvent } from '../lib/ebus/index.mts';
import { fakeAdapter, renoventSlave, waitFor } from './helpers.mts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); });

const READ_FAN_MODE = { target: 0x7c, primary: 0x40, secondary: 0x22, data: [0x01] };

const setup = async (slave = renoventSlave({ 0x01: 2, 0x08: 0xff9c })) => {
  const adapter = await fakeAdapter({ slave });
  cleanups.push(adapter.close);
  const events: ReceiverEvent[] = [];
  const bus = createBus({ host: adapter.host, port: adapter.port, onEvent: (e) => events.push(e), stepTimeoutMs: 100 });
  cleanups.push(() => bus.close());
  await waitFor(() => bus.connected && adapter.clients === 1);
  adapter.send([0xaa]); // a real bus is never silent: the framer syncs on the first SYN
  return { adapter, bus, events };
};

describe('bus', () => {
  it('reads a value from the slave as master 0x31', async () => {
    const { adapter, bus } = await setup();
    expect(await bus.request(READ_FAN_MODE)).toEqual({ ok: true, data: [0x00, 0x02] });
    expect(adapter.requests).toEqual([{ source: 0x31, ...READ_FAN_MODE }]);
  });

  it('runs queued requests one after another', async () => {
    const { bus } = await setup();
    const results = await Promise.all([
      bus.request(READ_FAN_MODE),
      bus.request({ ...READ_FAN_MODE, data: [0x08] }),
    ]);
    expect(results).toEqual([{ ok: true, data: [0x00, 0x02] }, { ok: true, data: [0xff, 0x9c] }]);
  });

  it('logs its own exchange as a normal telegram (our QQ is inserted after STARTED)', async () => {
    const { adapter, bus, events } = await setup();
    await bus.request(READ_FAN_MODE);
    adapter.send([0xaa]); // the SYN generator closes the telegram
    await waitFor(() => events.some((e) => e.type === 'telegram'));
    const lines = events.filter((e) => e.type === 'telegram').map(formatEvent);
    expect(lines).toEqual(['31→7C 4022 master-slave  [01] ⇒ [00 02]  FanMode value=normal']);
  });

  it('retries after losing arbitration', async () => {
    const { adapter, bus } = await setup();
    adapter.control.loseNext = 1;
    expect(await bus.request(READ_FAN_MODE)).toEqual({ ok: true, data: [0x00, 0x02] });
  });

  it('gives up after the retries when the slave never answers', async () => {
    const { adapter, bus } = await setup(() => null);
    const result = await bus.request(READ_FAN_MODE);
    expect(result).toMatchObject({ ok: false, error: 'timeout in ack' });
    expect(adapter.requests).toHaveLength(3);
  });

  it('refuses the Renovent master address and non-master addresses', () => {
    expect(() => createBus({ host: 'x', port: 1, master: 0x77 })).toThrow(/Renovent/);
    expect(() => createBus({ host: 'x', port: 1, master: 0x7c })).toThrow(/not a master/);
  });

  it('fails pending requests on close', async () => {
    const { bus } = await setup(() => null);
    const pending = bus.request(READ_FAN_MODE);
    bus.close();
    expect(await pending).toMatchObject({ ok: false, error: 'bus closed' });
  });
});

describe('bus: adapter INIT and INFO', () => {
  it('asks INFO after INIT, without bus traffic', async () => {
    const { adapter, bus } = await setup();
    expect(await bus.init(0x01)).toBe(0x01);
    expect(await bus.info(0x07)).toEqual([0xcf]);
    expect(await bus.info(0x05)).toEqual([0xf0, 0x8b]);
    expect(adapter.requests).toEqual([]);
  });

  it('times out on an INFO the adapter does not answer', async () => {
    const adapter = await fakeAdapter({ slave: renoventSlave({}) });
    cleanups.push(adapter.close);
    const bus = createBus({ host: adapter.host, port: adapter.port, arbitrationTimeoutMs: 50 });
    cleanups.push(() => bus.close());
    await waitFor(() => bus.connected);
    expect(await bus.info(0x07)).toBeNull(); // no INIT yet
  });

  it('counts ok, failed and retried requests', async () => {
    const { adapter, bus } = await setup();
    adapter.control.loseNext = 1;
    await bus.request(READ_FAN_MODE);
    await bus.request({ ...READ_FAN_MODE, data: [0x55] });
    expect(bus.stats).toEqual({ ok: 1, failed: 1, retries: 3 });
  });
});
