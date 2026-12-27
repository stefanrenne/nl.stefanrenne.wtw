import { afterEach, describe, expect, it } from 'vitest';
import RenoventDevice, {
  CAPABILITIES, FAN_MODE_CONTROL, FAN_MODE_LEVEL, FILTER_DAYS_LEFT, FILTER_USED, FOLLOW_SWITCH, diagnosticsSettings,
  filterLifetime,
} from '../drivers/renovent-excellent/device.mts';
import type { ConnectionStatus } from '../lib/ebus/index.mts';
import type { Diagnostics, MonitorOptions } from '../lib/renoventMonitor.mts';
import { OBSERVED, fakeAdapter, fakeHomey, renoventSlave, syn, waitFor } from './helpers.mts';

type FakeDevice = RenoventDevice & {
  available: boolean,
  warning: string | null,
  settings: Record<string, unknown>,
  unavailableMessage?: string,
  capabilities: string[],
  capabilityWrites: [string, unknown][],
};

const ALL = [...Object.values(CAPABILITIES), FAN_MODE_LEVEL, FAN_MODE_CONTROL, FOLLOW_SWITCH, FILTER_USED, FILTER_DAYS_LEFT];
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); });

const createDevice = (settings: Record<string, unknown>, options: { capabilities?: string[], values?: Record<string, unknown> } = {}) => {
  const homey = fakeHomey();
  const Ctor = RenoventDevice as unknown as new (homey: unknown, options: unknown) => FakeDevice;
  const device = new Ctor(homey, { settings, capabilities: options.capabilities ?? ALL, values: options.values });
  cleanups.push(() => device.onUninit());
  return { device, homey };
};

/** A device whose monitor is a stub: the test drives updates and status. */
const withStubMonitor = async (options: { values?: Record<string, unknown> } = {}) => {
  const { device, homey } = createDevice({ host: '192.168.40.248', port: 9999 }, options);
  let monitor: MonitorOptions | null = null;
  let stops = 0;
  device.startMonitor = (o) => {
    monitor = o;
    return {
      stop: () => { stops++; },
      setFanMode: async () => true,
      boost: async () => true,
      followSwitch: async () => true,
      control: { source: 'switch' },
    };
  };
  await device.onInit();
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return {
    device, homey, settle,
    get monitor() { return monitor!; },
    get stops() { return stops; },
    update: async (u: Parameters<MonitorOptions['onUpdate']>[0]) => { monitor!.onUpdate(u); await settle(); },
    status: async (s: ConnectionStatus) => { monitor!.onStatus(s); await settle(); },
    health: async (ok: number, failed: number) => { monitor!.onHealth!({ ok, failed }); await settle(); },
    diagnostics: async (d: Diagnostics) => { monitor!.onDiagnostics!(d); await settle(); },
  };
};

describe('Renovent device', () => {
  it('is unavailable without an adapter address', async () => {
    const { device } = createDevice({ host: '', port: 9999 });
    await device.onInit();
    expect(device.available).toBe(false);
    expect(device.unavailableMessage).toBe('errors.no_host');
  });

  it('adds the capabilities that devices paired with 0.1.0 lack', async () => {
    const { device } = createDevice({ host: '' }, { capabilities: ['supply_flow', 'exhaust_flow'] });
    await device.onInit();
    expect([...device.capabilities].sort()).toEqual([...ALL].sort());
  });

  it('follows the connection for availability', async () => {
    const t = await withStubMonitor();
    expect(t.device.unavailableMessage).toBe('errors.connecting');
    await t.status({ state: 'connected' });
    expect(t.device.available).toBe(true);
    await t.status({ state: 'disconnected', reason: 'no data for 10000 ms', retryInMs: 1000 });
    expect(t.device.unavailableMessage).toBe('errors.disconnected {"reason":"no data for 10000 ms"}');
  });

  it('maps every state field onto its capability and writes only changes', async () => {
    const t = await withStubMonitor();
    t.device.capabilityWrites.length = 0; // fan_mode_control is set on start
    const state = {
      fanMode: 1 as const, supplyFlow: 100, exhaustFlow: 100, insideTemperature: 19.2,
      outsideTemperature: 10.8, bypass: 'closed', filterDirty: false, errors: [],
      supplyFanSpeed: 1065, exhaustFanSpeed: 1449, preheaterOn: false, frostProtection: false,
    };
    await t.update(state);
    await t.update(state);
    expect(Object.fromEntries(t.device.capabilityWrites)).toEqual({
      fan_mode: '1', supply_flow: 100, exhaust_flow: 100, 'measure_temperature.inside': 19.2,
      'measure_temperature.outside': 10.8, bypass_status: 'closed', filter_dirty: false, alarm_generic: false,
      fan_speed_supply: 1065, fan_speed_exhaust: 1449, preheater: false, frost_protection: false, fan_mode_level: 1,
    });
    expect(t.device.capabilityWrites).toHaveLength(13);
  });

  it('fires "fan mode changed" on a change, not on the first value', async () => {
    const t = await withStubMonitor();
    await t.update({ fanMode: 1 });
    expect(t.homey.triggered).toEqual([]);
    await t.update({ fanMode: 3 });
    await t.update({ fanMode: 3 });
    expect(t.homey.triggered).toEqual([['fan_mode_changed', { mode: 3, name: 'fan_mode.3' }]]);
  });

  it('fires "fan mode changed" for a change while the app was off', async () => {
    const t = await withStubMonitor({ values: { fan_mode: '2' } });
    await t.update({ fanMode: 3 });
    expect(t.homey.triggered).toEqual([['fan_mode_changed', { mode: 3, name: 'fan_mode.3' }]]);
  });

  it('fires "filter dirty" when the filter goes from clean to dirty', async () => {
    const t = await withStubMonitor();
    await t.update({ filterDirty: false });
    await t.update({ filterDirty: true });
    await t.update({ filterDirty: true });
    await t.update({ filterDirty: false });
    expect(t.homey.triggered).toEqual([['filter_dirty', undefined]]);
  });

  it('restarts the monitor only when host, port or the read interval change', async () => {
    const t = await withStubMonitor();
    expect(t.monitor.pollIntervalMs).toBe(60_000);
    await t.device.onSettings({ newSettings: { host: '10.0.0.2', port: 9999 }, changedKeys: ['host'] });
    expect(t.stops).toBe(1);
    expect(t.monitor.host).toBe('10.0.0.2');
    await t.device.onSettings({ newSettings: { host: '10.0.0.2', port: 9999, poll_interval: 30 }, changedKeys: ['poll_interval'] });
    expect(t.stops).toBe(2);
    expect(t.monitor.pollIntervalMs).toBe(30_000);
    await t.device.onSettings({ newSettings: { host: '10.0.0.2', port: 9999 }, changedKeys: ['adapter_wifi'] });
    expect(t.stops).toBe(2);
  });

  it('keeps the hidden fan-mode number in step, also for a device that only had the enum', async () => {
    const t = await withStubMonitor({ values: { fan_mode: '2' } });
    await t.update({ fanMode: 2 });
    expect(t.device.getCapabilityValue(FAN_MODE_LEVEL)).toBe(2);
    await t.update({ fanMode: 1 });
    expect(t.device.getCapabilityValue(FAN_MODE_LEVEL)).toBe(1);
  });

  it('fires "frost protection started" when it becomes active', async () => {
    const t = await withStubMonitor();
    await t.update({ frostProtection: false });
    await t.update({ frostProtection: true });
    await t.update({ frostProtection: true });
    expect(t.homey.triggered).toEqual([['frost_protection_started', undefined]]);
  });

  it('works end to end against a fake adapter and slave', async () => {
    const adapter = await fakeAdapter({ slave: renoventSlave({ 0x01: 2, 0x07: 0xd7, 0x08: 0xff9c, 0x0e: 3, 0x18: 1 }) });
    cleanups.push(adapter.close);
    const { device } = createDevice({ host: adapter.host, port: adapter.port });
    await device.onInit();
    await waitFor(() => device.available);
    await waitFor(() => device.getCapabilityValue('filter_dirty') === true);
    adapter.send(syn(OBSERVED.stand3));
    await waitFor(() => device.getCapabilityValue('supply_flow') === 300);
    expect(device.getCapabilityValue('fan_mode')).toBe('2');
    expect(device.getCapabilityValue('measure_temperature.inside')).toBe(21.5);
    expect(device.getCapabilityValue('measure_temperature.outside')).toBe(-10);
    expect(device.getCapabilityValue('bypass_status')).toBe('open');
  });
});

const DIAGNOSTICS: Diagnostics = {
  unitFirmware: 'S1.04.02 0001', filter: { days: 12, usedM3: 29_000, limitM3: 432_000 },
  flowPerMode: [50, 100, 200, 300], operatingHours: 122_295, totalFlowM3: 12_802_000, adapterFirmware: 1, wifiRssi: -49, busVoltage: { max: 24, min: 13.9 },
  adapterTemperature: 47, adapterReset: { cause: 'power-on', restarts: 0 }, stats: { ok: 120, failed: 1, retries: 4 },
  statsLastHour: { ok: 60, failed: 0, retries: 2 },
};

describe('Renovent device: errors, warnings and diagnostics', () => {
  it('raises the alarm and fires "unit error" when error codes appear or change', async () => {
    const t = await withStubMonitor();
    await t.update({ errors: [] });
    expect(t.device.getCapabilityValue('alarm_generic')).toBe(false);
    await t.update({ errors: [12] });
    await t.update({ errors: [12] });
    await t.update({ errors: [12, 18] });
    await t.update({ errors: [] });
    expect(t.device.getCapabilityValue('alarm_generic')).toBe(false);
    expect(t.homey.triggered).toEqual([['unit_error', { codes: '12' }], ['unit_error', { codes: '12, 18' }]]);
  });

  it('does not fire for an error that was already there before a restart', async () => {
    const t = await withStubMonitor({ values: { alarm_generic: true } });
    await t.update({ errors: [12] });
    expect(t.homey.triggered).toEqual([]);
  });

  it('warns, but stays available, when the unit answers no read at all', async () => {
    const t = await withStubMonitor();
    await t.status({ state: 'connected' });
    await t.health(4, 1);
    expect(t.device.warning).toBeNull();
    await t.health(0, 5);
    expect(t.device.warning).toBe('warnings.no_answer');
    expect(t.device.available).toBe(true);
    await t.health(5, 0);
    expect(t.device.warning).toBeNull();
  });

  it('shows the diagnostics as settings and warns on a weak Wi-Fi signal', async () => {
    const t = await withStubMonitor();
    await t.diagnostics(DIAGNOSTICS);
    expect(t.device.settings).toMatchObject({
      unit_firmware: 'S1.04.02 0001',
      filter_usage: 'diagnostics.filter {"days":12,"used":29000,"limit":432000,"percent":7}',
      flow_per_mode: '50 / 100 / 200 / 300 m³/h',
      operating_time: 'diagnostics.operating_time {"hours":122295,"years":"14.0"}',
      total_flow: '12802000 m³',
      reads_last_hour: '60 / 0 / 2',
      adapter_wifi: '-49 dBm', adapter_bus_voltage: '13.9–24.0 V',
      adapter_temperature: '47 °C', adapter_firmware: '1', adapter_reset: 'power-on (0)', reads: '120 / 1 / 4',
    });
    expect(t.device.warning).toBeNull();
    await t.diagnostics({ ...DIAGNOSTICS, wifiRssi: -85 });
    expect(t.device.warning).toBe('warnings.weak_wifi {"rssi":-85}');
    await t.health(0, 5);
    expect(t.device.warning).toBe('warnings.no_answer warnings.weak_wifi {"rssi":-85}');
  });

  it('shows unknown diagnostics as such', () => {
    const none: Diagnostics = {
      unitFirmware: null, filter: null, flowPerMode: null, operatingHours: null, totalFlowM3: null,
      adapterFirmware: null, wifiRssi: null, busVoltage: null, adapterTemperature: null, adapterReset: null,
      stats: { ok: 0, failed: 0, retries: 0 }, statsLastHour: { ok: 0, failed: 0, retries: 0 },
    };
    expect(diagnosticsSettings(none, (k) => k)).toMatchObject({ adapter_wifi: 'diagnostics.unknown', unit_firmware: 'diagnostics.unknown' });
  });
});

describe('Renovent device: setting the fan mode', () => {
  type Control = { source: string, mode?: number, until?: number };
  const withControls = async () => {
    const t = await withStubMonitor();
    const calls: string[] = [];
    let ok = true;
    const monitor = t.monitor;
    // The stub monitor gets the control methods the device calls.
    const stub = {
      setFanMode: async (mode: number) => { calls.push(`set ${mode}`); return ok; },
      boost: async (mode: number, ms: number) => { calls.push(`boost ${mode} ${ms}`); return ok; },
      followSwitch: async () => { calls.push('follow'); return ok; },
    };
    Object.assign((t.device as unknown as { monitor: object }).monitor, stub);
    await t.status({ state: 'connected' });
    return {
      ...t, calls, monitor,
      fail: () => { ok = false; },
      control: async (c: Control, released?: string) => { monitor.onControl!(c as never, released as never); await t.settle(); },
    };
  };

  it('starts with the wall switch in control', async () => {
    const t = await withControls();
    expect(t.device.getCapabilityValue('fan_mode_control')).toBe('switch');
  });

  it('sets through the picker, hands back with the button, and boosts', async () => {
    const t = await withControls();
    const listeners = (t.device as unknown as { capabilityListeners: Map<string, (v: unknown) => Promise<unknown>> })
      .capabilityListeners;
    await listeners.get('fan_mode')!('3');
    await listeners.get('follow_switch')!(true);
    await t.device.boost(2, 30);
    expect(t.calls).toEqual(['set 3', 'follow', 'boost 2 1800000']);
  });

  it('refuses an unknown mode, a bad duration, and reports a refused write', async () => {
    const t = await withControls();
    await expect(t.device.setFanMode(4)).rejects.toThrow('errors.mode_not_settable');
    await expect(t.device.setFanMode(0)).rejects.toThrow('errors.mode_not_settable'); // absent is left out
    await expect(t.device.boost(2, 0)).rejects.toThrow('errors.invalid_duration');
    t.fail();
    await expect(t.device.setFanMode(2)).rejects.toThrow('errors.write_failed');
  });

  it('refuses while not connected', async () => {
    const t = await withControls();
    await t.status({ state: 'disconnected', reason: 'x', retryInMs: 1000 });
    await expect(t.device.setFanMode(2)).rejects.toThrow('errors.not_connected');
  });

  it('shows who controls the mode and fires "boost ended" only when the time ran out', async () => {
    const t = await withControls();
    await t.control({ source: 'boost', mode: 3, until: 1 });
    expect(t.device.getCapabilityValue('fan_mode_control')).toBe('boost');
    await t.control({ source: 'switch' }, 'switch');
    await t.control({ source: 'boost', mode: 3, until: 1 });
    await t.control({ source: 'switch' }, 'boost-ended');
    expect(t.device.getCapabilityValue('fan_mode_control')).toBe('switch');
    expect(t.homey.triggered).toEqual([['boost_ended', undefined]]);
  });
});

describe('filterLifetime', () => {
  it('estimates from the live counters three days after the filter change (2026-12-08)', () => {
    // filter_usage read on the unit: "3 dagen, 9000 van 432000 m³ (2%)" → 3000 m³/day, 423 000 m³ left.
    expect(filterLifetime({ days: 3, usedM3: 9_000, limitM3: 432_000 })).toEqual({ usedPercent: 2, daysLeft: 141 });
  });

  it('gives no estimate right after a change, before there is a day and some flow to average', () => {
    expect(filterLifetime({ days: 0, usedM3: 0, limitM3: 432_000 })).toEqual({ usedPercent: 0, daysLeft: null });
    expect(filterLifetime({ days: 0, usedM3: 1_000, limitM3: 432_000 })).toEqual({ usedPercent: 0, daysLeft: null });
    expect(filterLifetime({ days: 2, usedM3: 0, limitM3: 432_000 })).toEqual({ usedPercent: 0, daysLeft: null });
  });

  it('caps at 100% and 0 days past the limit, and knows nothing without a limit', () => {
    expect(filterLifetime({ days: 200, usedM3: 450_000, limitM3: 432_000 })).toEqual({ usedPercent: 100, daysLeft: 0 });
    expect(filterLifetime({ days: 3, usedM3: 9_000, limitM3: 0 })).toEqual({ usedPercent: null, daysLeft: null });
  });
});

describe('Renovent device: filter lifetime', () => {
  const at = (days: number, usedM3: number): Diagnostics => ({ ...DIAGNOSTICS, filter: { days, usedM3, limitM3: 432_000 } });

  it('shows the percentage and days left from the diagnostics, writing only changes', async () => {
    const t = await withStubMonitor();
    await t.diagnostics(at(3, 9_000));
    expect(t.device.getCapabilityValue(FILTER_USED)).toBe(2);
    expect(t.device.getCapabilityValue(FILTER_DAYS_LEFT)).toBe(141);
    const writes = t.device.capabilityWrites.length;
    await t.diagnostics(at(3, 9_000));
    expect(t.device.capabilityWrites.length).toBe(writes);
  });

  it('keeps the values when the counters could not be read', async () => {
    const t = await withStubMonitor();
    await t.diagnostics(at(3, 9_000));
    await t.diagnostics({ ...DIAGNOSTICS, filter: null });
    expect(t.device.getCapabilityValue(FILTER_DAYS_LEFT)).toBe(141);
  });

  it('fires "replace soon" with the old and new estimate when it drops, not on the first value', async () => {
    const t = await withStubMonitor();
    await t.diagnostics(at(3, 9_000));
    expect(t.homey.triggered).toEqual([]);
    await t.diagnostics(at(170, 420_000)); // 2470.6 m³/day, 12 000 m³ left → 5 days
    expect(t.homey.triggered).toEqual([['filter_replace_soon', { days_left: 5 }]]);
    expect(t.homey.triggerStates).toEqual([{ daysLeft: 5, previous: 141 }]);
  });

  it('stays quiet after a filter change and after a restart', async () => {
    const t = await withStubMonitor({ values: { [FILTER_DAYS_LEFT]: 5 } });
    await t.diagnostics(at(0, 0)); // just replaced: no estimate yet
    expect(t.device.getCapabilityValue(FILTER_DAYS_LEFT)).toBeNull();
    await t.diagnostics(at(1, 3_000));
    await t.diagnostics(at(2, 5_000)); // estimate rises (143 → 171): no trigger
    expect(t.homey.triggered).toEqual([]);
  });
});

describe('Renovent device: the dashboard widget', () => {
  it('gives the state the widget shows, null for what is unknown', async () => {
    const t = await withStubMonitor();
    expect(t.device.widgetState()).toMatchObject({
      deviceId: 'DEVICE-1', available: false, mode: null, control: 'switch', boostUntil: null, supplyFlow: null, error: false,
    });
    await t.status({ state: 'connected' });
    await t.update({ fanMode: 2, supplyFlow: 100, exhaustFlow: 95, insideTemperature: 19.2, bypass: 'closed', filterDirty: false, errors: [12] });
    expect(t.device.widgetState()).toMatchObject({
      available: true, mode: 2, supplyFlow: 100, exhaustFlow: 95, insideTemperature: 19.2, outsideTemperature: null,
      bypass: 'closed', filterDirty: false, error: true,
    });
  });

  it('shows when a boost ends', async () => {
    const { device } = createDevice({ host: '192.168.40.248' });
    device.startMonitor = () => ({
      stop: () => {}, setFanMode: async () => true, boost: async () => true, followSwitch: async () => true,
      control: { source: 'boost', mode: 3, until: 1234 },
    });
    await device.onInit();
    expect(device.widgetState()).toMatchObject({ control: 'boost', boostUntil: 1234 });
  });

  it('sends the state to open widgets when it changes, and only then', async () => {
    const t = await withStubMonitor();
    await t.status({ state: 'connected' });
    t.homey.realtime.length = 0;
    await t.update({ fanMode: 3 });
    await t.update({ fanMode: 3 });
    await t.update({ supplyFanSpeed: 1065 }); // not in the widget
    expect(t.homey.realtime).toEqual([['renovent.updated', t.device.widgetState()]]);
    await t.status({ state: 'disconnected', reason: 'x', retryInMs: 1000 });
    expect(t.homey.realtime.at(-1)).toEqual(['renovent.updated', expect.objectContaining({ available: false })]);
  });
});
