import { afterEach, describe, expect, it } from 'vitest';
import RenoventDevice from '../drivers/renovent-excellent/device.mts';
import { OBSERVED, fakeAdapter, fakeHomey, syn, waitFor } from './helpers.mts';

type FakeDevice = RenoventDevice & {
  available: boolean,
  unavailableMessage?: string,
  capabilityWrites: [string, unknown][],
};

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); });

const createDevice = (settings: Record<string, unknown>): FakeDevice => {
  const Ctor = RenoventDevice as unknown as new (homey: unknown, options: unknown) => FakeDevice;
  const device = new Ctor(fakeHomey(), { settings, capabilities: ['supply_flow', 'exhaust_flow'] });
  cleanups.push(() => device.onUninit());
  return device;
};

describe('Renovent device', () => {
  it('is unavailable without an adapter address', async () => {
    const device = createDevice({ host: '', port: 9999 });
    await device.onInit();
    expect(device.available).toBe(false);
    expect(device.unavailableMessage).toBe('errors.no_host');
  });

  it('connects, becomes available and shows the flows from the bus', async () => {
    const adapter = await fakeAdapter();
    cleanups.push(adapter.close);
    const device = createDevice({ host: adapter.host, port: adapter.port });
    await device.onInit();
    expect(device.unavailableMessage).toBe('errors.connecting');

    await waitFor(() => device.available);
    adapter.send(syn(OBSERVED.stand1, OBSERVED.stand1));
    await waitFor(() => device.getCapabilityValue('supply_flow') === 50);
    expect(device.getCapabilityValue('exhaust_flow')).toBe(50);

    adapter.send(syn(OBSERVED.stand3));
    await waitFor(() => device.getCapabilityValue('supply_flow') === 300);
    // The repeated telegram wrote nothing.
    expect(device.capabilityWrites).toEqual([
      ['supply_flow', 50], ['exhaust_flow', 50], ['supply_flow', 300], ['exhaust_flow', 300],
    ]);
  });

  it('becomes unavailable when the link drops', async () => {
    const adapter = await fakeAdapter();
    cleanups.push(adapter.close);
    const device = createDevice({ host: adapter.host, port: adapter.port });
    await device.onInit();
    await waitFor(() => device.available);
    adapter.dropClients();
    await waitFor(() => !device.available);
    expect(device.unavailableMessage).toMatch(/^errors\.disconnected /);
    await waitFor(() => device.available, 3_000);
  });

  it('reconnects to the new adapter when the address changes', async () => {
    const first = await fakeAdapter();
    const second = await fakeAdapter();
    cleanups.push(first.close, second.close);
    const device = createDevice({ host: first.host, port: first.port });
    await device.onInit();
    await waitFor(() => first.clients === 1);

    await device.onSettings({ newSettings: { host: second.host, port: second.port }, changedKeys: ['port'] });
    await waitFor(() => second.clients === 1 && first.clients === 0);
    await waitFor(() => device.available);

    await device.onSettings({ newSettings: { host: second.host, port: second.port }, changedKeys: [] });
    expect(second.connections).toBe(1);
  });
});
