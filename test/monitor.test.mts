import { afterEach, describe, expect, it } from 'vitest';
import { type ConnectionStatus, type Flows, flowsFromTelegram, parseSegment, probe } from '../lib/ebus/index.mts';
import { startMonitor } from '../lib/renoventMonitor.mts';
import { OBSERVED, block, fakeAdapter, syn, waitFor } from './helpers.mts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); });

const telegram = (raw: number[]) => {
  const r = parseSegment(raw);
  if (!r.ok) throw new Error(r.reason);
  return r.telegram;
};

describe('flowsFromTelegram', () => {
  it('reads the flows from the observed 40A0 telegrams', () => {
    expect(flowsFromTelegram(telegram(OBSERVED.stand1))).toEqual({ supply: 50, exhaust: 50 });
    expect(flowsFromTelegram(telegram(OBSERVED.stand3))).toEqual({ supply: 300, exhaust: 300 });
  });

  it('ignores a corrupt telegram, another source or another message', () => {
    expect(flowsFromTelegram(telegram([...OBSERVED.stand1.slice(0, -1), 0x00]))).toBeNull();
    expect(flowsFromTelegram(telegram(block([0x31, 0x85, 0x40, 0xa0, 0x04, 0, 0x32, 0, 0x32])))).toBeNull();
    expect(flowsFromTelegram(telegram(block([0x77, 0x85, 0x40, 0xa1, 0x04, 0, 0x32, 0, 0x32])))).toBeNull();
  });
});

describe('probe', () => {
  it('succeeds when the adapter sends bus symbols', async () => {
    const adapter = await fakeAdapter();
    cleanups.push(adapter.close);
    const result = probe(adapter.host, adapter.port);
    await waitFor(() => adapter.clients === 1);
    adapter.send([0xaa]);
    expect(await result).toEqual({ ok: true });
  });

  it('fails when nothing answers', async () => {
    const adapter = await fakeAdapter();
    const { port } = adapter;
    await adapter.close();
    expect(await probe('127.0.0.1', port)).toMatchObject({ ok: false });
  });

  it('fails when the adapter stays silent', async () => {
    const adapter = await fakeAdapter();
    cleanups.push(adapter.close);
    expect(await probe(adapter.host, adapter.port, 100)).toEqual({ ok: false, reason: 'no eBUS data received' });
  });
});

describe('startMonitor', () => {
  it('reports the flows and reconnects after the link drops', async () => {
    const adapter = await fakeAdapter();
    cleanups.push(adapter.close);
    const flows: Flows[] = [];
    const statuses: ConnectionStatus['state'][] = [];
    const monitor = startMonitor({
      host: adapter.host,
      port: adapter.port,
      onFlows: (f) => flows.push(f),
      onStatus: (s) => statuses.push(s.state),
    });
    cleanups.push(() => monitor.stop());

    await waitFor(() => adapter.clients === 1);
    adapter.send(syn(OBSERVED.stand1));
    await waitFor(() => flows.length === 1);
    expect(flows).toEqual([{ supply: 50, exhaust: 50 }]);

    adapter.dropClients();
    await waitFor(() => adapter.connections === 2 && adapter.clients === 1, 3_000);
    adapter.send(syn(OBSERVED.stand3));
    await waitFor(() => flows.length === 2);
    expect(flows[1]).toEqual({ supply: 300, exhaust: 300 });
    expect(statuses).toEqual(['connecting', 'connected', 'disconnected', 'connecting', 'connected']);
  });

  it('is silent after stop()', async () => {
    const adapter = await fakeAdapter();
    cleanups.push(adapter.close);
    const statuses: string[] = [];
    const monitor = startMonitor({ host: adapter.host, port: adapter.port, onFlows: () => {}, onStatus: (s) => statuses.push(s.state) });
    await waitFor(() => adapter.clients === 1);
    monitor.stop();
    await waitFor(() => adapter.clients === 0);
    expect(statuses).toEqual(['connecting', 'connected']);
  });
});
