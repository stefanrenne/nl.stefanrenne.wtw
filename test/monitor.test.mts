import { afterEach, describe, expect, it } from 'vitest';
import { flowsFromTelegram, parseSegment, probe } from '../lib/ebus/index.mts';
import {
  type Diagnostics, type PollHealth, type RenoventState, STATUS_READS, startMonitor, statsWindow,
} from '../lib/renoventMonitor.mts';
import { OBSERVED, block, fakeAdapter, renoventSlave, syn, waitFor } from './helpers.mts';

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

describe('STATUS_READS', () => {
  const apply = (id: number, data: number[]) => STATUS_READS.find((r) => r.id === id)!.apply(data);
  // Answers read live from the unit on 2026-12-05.
  it('maps the live answers onto the state', () => {
    expect(apply(0x01, [0x00, 0x01])).toEqual({ fanMode: 1 });
    expect(apply(0x07, [0x00, 0xc0])).toEqual({ insideTemperature: 19.2 });
    expect(apply(0x08, [0x00, 0x6c])).toEqual({ outsideTemperature: 10.8 });
    expect(apply(0x0e, [0x00, 0x04])).toEqual({ bypass: 'closed' });
    expect(apply(0x18, [0x00, 0x00])).toEqual({ filterDirty: false });
  });
  it('maps fan speeds, the preheater and frost protection (live answers and the other states)', () => {
    expect(apply(0x02, [0x04, 0x29])).toEqual({ supplyFanSpeed: 1065 });
    expect(apply(0x03, [0x05, 0xa9])).toEqual({ exhaustFanSpeed: 1449 });
    expect(apply(0x0f, [0x00, 0x01])).toEqual({ preheaterOn: false });
    expect(apply(0x0f, [0x00, 0x02])).toEqual({ preheaterOn: true });
    expect(apply(0x16, [0x00, 0x01])).toEqual({ frostProtection: false });
    expect(apply(0x16, [0x00, 0x11])).toEqual({ frostProtection: false }); // 17 = NoFrost too
    expect(apply(0x16, [0x00, 0x00])).toEqual({ frostProtection: false }); // initializing
    expect(apply(0x16, [0x00, 0x03])).toEqual({ frostProtection: true }); // preheater
    expect(apply(0x16, [0x00, 0x0b])).toEqual({ frostProtection: true }); // fan control curve 1
  });

  it('handles negative temperatures, a dirty filter and odd answers', () => {
    expect(apply(0x08, [0xff, 0x9c])).toEqual({ outsideTemperature: -10 });
    expect(apply(0x18, [0x00, 0x01])).toEqual({ filterDirty: true });
    expect(apply(0x01, [0x00, 0x09])).toBeNull();
    expect(apply(0x01, [0x00, 0x04])).toBeNull(); // auto is left out
    expect(apply(0x01, [0x00, 0x00])).toBeNull(); // so is absent
    expect(apply(0x01, [0x01])).toBeNull();
  });
});

describe('startMonitor', () => {
  const LIVE = { 0x01: 1, 0x07: 0xc0, 0x08: 0x6c, 0x0e: 4, 0x18: 0, 0x02: 0x0429, 0x03: 0x05a9, 0x0f: 1, 0x16: 1 };

  const setup = async (values: Record<number, number> = LIVE, pollIntervalMs = 60_000, errorCodes: number[] = []) => {
    const slaveValues = { ...values };
    const adapter = await fakeAdapter({ slave: renoventSlave(slaveValues, errorCodes) });
    cleanups.push(adapter.close);
    const state: Partial<RenoventState> = {};
    const statuses: string[] = [];
    const errors: string[] = [];
    const health: PollHealth[] = [];
    const diagnostics: Diagnostics[] = [];
    const monitor = startMonitor({
      host: adapter.host,
      port: adapter.port,
      pollIntervalMs,
      changeDelayMs: 10,
      onUpdate: (u) => Object.assign(state, u),
      onStatus: (s) => statuses.push(s.state),
      onError: (m) => errors.push(m),
      onHealth: (h) => health.push(h),
      onDiagnostics: (d) => diagnostics.push(d),
    });
    cleanups.push(() => monitor.stop());
    return { adapter, state, statuses, errors, monitor, slaveValues, health, diagnostics };
  };

  it('sends INIT, polls all values, then the error list, firmware and adapter info', async () => {
    const { adapter, state, diagnostics, health } = await setup();
    await waitFor(() => diagnostics.length === 1);
    expect(adapter.inits).toBe(1);
    expect(state).toEqual({
      fanMode: 1, insideTemperature: 19.2, outsideTemperature: 10.8, bypass: 'closed', filterDirty: false, errors: [],
      supplyFanSpeed: 1065, exhaustFanSpeed: 1449, preheaterOn: false, frostProtection: false,
    });
    const hex = (n: number) => n.toString(16).padStart(2, '0');
    expect(adapter.requests.map((r) => `${hex(r.secondary)} ${r.data.map(hex).join(',')}`)).toEqual([
      '22 01', '22 07', '22 08', '22 0e', '22 18', '22 02', '22 03', '22 0f', '22 16', // every poll
      '90 ', '22 00', // error list; firmware once per monitor
      '50 21', '50 01', '50 02', '50 03', // flow per mode, once per connection
      '50 24', '50 25', '50 22', '50 23', '50 1c', // hours, total flow, filter
    ]);
    expect(health).toEqual([{ ok: 9, failed: 0 }]);
    expect(diagnostics[0]).toEqual({
      unitFirmware: 'S1.04.02 0001',
      filter: { days: 0, usedM3: 3000, limitM3: 432_000 },
      flowPerMode: [50, 100, 200, 300],
      operatingHours: 122_295,
      totalFlowM3: 12_802_000,
      adapterFirmware: 1,
      wifiRssi: -49,
      busVoltage: { max: 24, min: 13.9 },
      adapterTemperature: 47,
      adapterReset: { cause: 'power-on', restarts: 0 },
      stats: { ok: 20, failed: 0, retries: 0 },
      statsLastHour: { ok: 20, failed: 0, retries: 0 },
    });
  });

  it('reports error codes from 40 90', async () => {
    const { state } = await setup(LIVE, 60_000, [0x0c]);
    await waitFor(() => state.errors !== undefined);
    expect(state.errors).toEqual([0x0c]);
  });

  it('reads the slow values only every slowIntervalMs', async () => {
    const { adapter } = await setup(LIVE, 30);
    await waitFor(() => adapter.requests.filter((r) => r.secondary === 0x22 && r.data[0] === 0x01).length >= 3);
    expect(adapter.requests.filter((r) => r.secondary === 0x90)).toHaveLength(1);
  });

  it('reports the flows from 40A0 and polls again when they change', async () => {
    const { adapter, state, slaveValues, diagnostics } = await setup();
    await waitFor(() => diagnostics.length === 1);
    const before = adapter.requests.length;
    adapter.send(syn(OBSERVED.stand1));
    await waitFor(() => state.supplyFlow === 50);
    adapter.send(syn(OBSERVED.stand1)); // same flows: no extra poll
    await new Promise((r) => setTimeout(r, 50));
    expect(adapter.requests).toHaveLength(before);

    slaveValues[0x01] = 3;
    adapter.send(syn(OBSERVED.stand3));
    await waitFor(() => state.fanMode === 3);
    expect(state.supplyFlow).toBe(300);
  });

  it('polls on the interval', async () => {
    const { adapter } = await setup(LIVE, 50);
    await waitFor(() => adapter.requests.length >= 10);
  });

  it('reports failed reads and carries on', async () => {
    const { state, errors, health } = await setup({ ...LIVE, 0x18: undefined as unknown as number });
    await waitFor(() => health.length === 1, 3_000);
    expect(errors[0]).toBe('40 22 18: timeout in ack');
    expect(health).toEqual([{ ok: 8, failed: 1 }]);
    expect(state.fanMode).toBe(1);
  });

  it('is silent after stop()', async () => {
    const { adapter, statuses, monitor } = await setup();
    await waitFor(() => adapter.clients === 1);
    monitor.stop();
    await waitFor(() => adapter.clients === 0);
    expect(statuses).toEqual(['connecting', 'connected']);
  });
});

describe('statsWindow', () => {
  const HOUR = 60 * 60_000;
  it('counts since the oldest snapshot within the hour', () => {
    let snapshots = [{ at: 0, stats: { ok: 0, failed: 0, retries: 0 } }];
    ({ snapshots } = statsWindow(snapshots, 10 * 60_000, { ok: 10, failed: 0, retries: 2 }));
    const later = statsWindow(snapshots, HOUR + 5 * 60_000, { ok: 70, failed: 1, retries: 9 });
    // The start snapshot is older than an hour now; the one at 10 min is the base.
    expect(later.delta).toEqual({ ok: 60, failed: 1, retries: 7 });
    expect(later.snapshots.map((x) => x.at)).toEqual([10 * 60_000, HOUR + 5 * 60_000]);
  });
});

describe('startMonitor: holding a fan mode (40 A1)', () => {
  const LIVE = { 0x01: 1, 0x06: 1, 0x07: 0xc0, 0x08: 0x6c, 0x0e: 4, 0x18: 0, 0x02: 0x0429, 0x03: 0x05a9, 0x0f: 1, 0x16: 1 };

  const setup = async (options: { resendIntervalMs?: number, changeDelayMs?: number } = {}) => {
    const values: Record<number, number> = { ...LIVE };
    const adapter = await fakeAdapter({ slave: renoventSlave(values) });
    cleanups.push(adapter.close);
    const controls: [string, string | undefined][] = [];
    const state: Partial<RenoventState> = {};
    const monitor = startMonitor({
      host: adapter.host,
      port: adapter.port,
      resendIntervalMs: 40,
      switchCheckMs: 20,
      changeDelayMs: 5,
      onUpdate: (u) => Object.assign(state, u),
      onStatus: () => {},
      onControl: (c, released) => controls.push([c.source, released]),
      ...options,
    });
    cleanups.push(() => monitor.stop());
    await waitFor(() => state.errors !== undefined); // first full poll done
    const writes = () => adapter.requests.filter((r) => r.secondary === 0xa1).map((r) => r.data.join(','));
    return { adapter, values, monitor, controls, state, writes };
  };

  it('writes the mode, keeps writing it, and reads it back', async () => {
    const t = await setup();
    expect(await t.monitor.setFanMode(3)).toBe(true);
    expect(t.monitor.control).toEqual({ source: 'homey', mode: 3 });
    await waitFor(() => t.writes().length >= 3);
    expect(t.writes()[0]).toBe('0,3,0,3');
    await waitFor(() => t.state.fanMode === 3);
    expect(t.controls).toEqual([['homey', undefined]]);
  });

  it('reads a new mode back soon when it is chosen during a poll (regression 43171ae)', async () => {
    // setup() returns while the slow part of the first poll still runs. The poll ends before the
    // read-back is due, and must not push it back to the next regular poll (60 s).
    const t = await setup({ changeDelayMs: 150 });
    await t.monitor.setFanMode(3);
    await waitFor(() => t.state.fanMode === 3, 1_000);
  });

  it('lets the wall switch win: a moved switch ends the hold', async () => {
    const t = await setup();
    await t.monitor.setFanMode(3);
    await waitFor(() => t.writes().length >= 2);
    t.values[0x06] = 2; // someone moves the switch
    await waitFor(() => t.monitor.control.source === 'switch');
    expect(t.controls.at(-1)).toEqual(['switch', 'switch']);
    // Its position is written once, right away: the unit itself would take up to a minute.
    await waitFor(() => t.writes().at(-1) === '0,2,0,2');
    await waitFor(() => t.state.fanMode === 2);
    const count = t.writes().length;
    await new Promise((r) => setTimeout(r, 120));
    expect(t.writes()).toHaveLength(count); // no more writes
  });

  it('lets the last change win: switch to 2, Homey to 1, switch to 3, switch to 1', async () => {
    const t = await setup();
    t.values[0x06] = 2;
    await t.monitor.setFanMode(1);
    await waitFor(() => t.state.fanMode === 1);
    t.values[0x06] = 3;
    await waitFor(() => t.state.fanMode === 3);
    expect(t.monitor.control.source).toBe('switch');
    // The unit still holds our write and ignores the switch: a next move is passed on as well.
    t.values[0x06] = 1;
    await waitFor(() => t.state.fanMode === 1);
  });

  it('lets a choice in Homey win over a switch move just before it', async () => {
    const t = await setup();
    await t.monitor.setFanMode(3);
    t.values[0x06] = 2;
    await t.monitor.setFanMode(1);
    const from = t.controls.length;
    await new Promise((r) => setTimeout(r, 120));
    expect(t.monitor.control).toEqual({ source: 'homey', mode: 1 });
    expect(t.controls).toHaveLength(from);
    expect(t.writes().at(-1)).toBe('0,1,0,1');
  });

  it('checks the switch more often than it writes the mode', async () => {
    const t = await setup({ resendIntervalMs: 60_000 });
    await t.monitor.setFanMode(3);
    const reads = () => t.adapter.requests.filter((r) => r.secondary === 0x22 && r.data[0] === 0x06).length;
    const before = reads();
    await waitFor(() => reads() >= before + 3);
    expect(t.writes()).toHaveLength(1);
  });

  it('ends a boost after its time and says so', async () => {
    const t = await setup();
    await t.monitor.boost(3, 100);
    expect(t.monitor.control).toMatchObject({ source: 'boost', mode: 3 });
    await waitFor(() => t.monitor.control.source === 'switch', 3_000);
    expect(t.controls).toEqual([['boost', undefined], ['switch', 'boost-ended']]);
  });

  it('replaces one hold with another', async () => {
    const t = await setup();
    await t.monitor.setFanMode(2);
    await t.monitor.boost(3, 60_000);
    expect(t.controls).toEqual([['homey', undefined], ['boost', 'replaced']]);
    await waitFor(() => t.writes().length >= 3);
    expect(t.writes().slice(-1)[0]).toBe('0,3,0,3');
  });

  it('goes back to the wall switch position right away on followSwitch', async () => {
    const t = await setup();
    await t.monitor.setFanMode(3);
    t.values[0x06] = 2;
    expect(await t.monitor.followSwitch()).toBe(true);
    expect(t.controls.at(-1)).toEqual(['switch', 'requested']);
    expect(t.writes().at(-1)).toBe('0,2,0,2');
    await waitFor(() => t.state.fanMode === 2);
  });
});
