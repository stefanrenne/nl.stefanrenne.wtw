import { describe, expect, it, vi } from 'vitest';
import WtwApp from '../app.mts';
import widgetApi from '../widgets/renovent/api.mts';
import { fakeHomey } from './helpers.mts';

type Request = Parameters<typeof widgetApi.getState>[0];
const DRIVER = 'renovent-excellent';

const fakeUnit = (id: string, name = id) => ({
  getData: () => ({ id }),
  getName: () => name,
  widgetState: () => ({ deviceId: id }),
  setFanMode: vi.fn(async (_mode: number) => {}),
  followSwitch: vi.fn(async () => {}),
});

const setup = (...units: ReturnType<typeof fakeUnit>[]) => {
  const homey = fakeHomey();
  homey.devices.set(DRIVER, units);
  return { homey, request: (r: object) => ({ homey, ...r }) as unknown as Request };
};

describe('widget API', () => {
  it('returns the state of the chosen unit', async () => {
    const { request } = setup(fakeUnit('A'), fakeUnit('B'));
    expect(await widgetApi.getState(request({ query: { device: 'B' } }))).toEqual({ deviceId: 'B' });
  });

  it('uses the only unit when none is chosen', async () => {
    const { request } = setup(fakeUnit('A'));
    expect(await widgetApi.getState(request({ query: {} }))).toEqual({ deviceId: 'A' });
  });

  it('asks to choose between several units, and reports a removed one', async () => {
    const several = setup(fakeUnit('A'), fakeUnit('B'));
    await expect(widgetApi.getState(several.request({ query: {} }))).rejects.toThrow('widget.choose_device');
    await expect(widgetApi.getState(several.request({ query: { device: 'GONE' } }))).rejects.toThrow('widget.no_device');
    await expect(widgetApi.getState(setup().request({ query: {} }))).rejects.toThrow('widget.no_device');
  });

  it('sets the mode and goes back to the wall switch on the chosen unit only', async () => {
    const [a, b] = [fakeUnit('A'), fakeUnit('B')];
    const { request } = setup(a, b);
    expect(await widgetApi.setMode(request({ body: { device: 'B', mode: 3 } }))).toEqual({ deviceId: 'B' });
    expect(await widgetApi.followSwitch(request({ body: { device: 'B' } }))).toEqual({ deviceId: 'B' });
    expect(b.setFanMode).toHaveBeenCalledWith(3);
    expect(b.followSwitch).toHaveBeenCalledOnce();
    expect(a.setFanMode).not.toHaveBeenCalled();
    expect(a.followSwitch).not.toHaveBeenCalled();
  });

  it('passes on why the mode was not set', async () => {
    const unit = fakeUnit('A');
    unit.setFanMode.mockRejectedValue(new Error('errors.write_failed'));
    await expect(widgetApi.setMode(setup(unit).request({ body: { mode: 2 } }))).rejects.toThrow('errors.write_failed');
  });
});

describe('widget device setting', () => {
  it('lists the units by name, filtered by the query', async () => {
    const { homey } = setup(fakeUnit('2', 'Zolder'), fakeUnit('1', 'Berging'));
    await new (WtwApp as unknown as new (homey: unknown) => WtwApp)(homey).onInit();
    const autocomplete = homey.widgetAutocomplete.get('renovent.device')!;
    expect(await autocomplete('')).toEqual([{ name: 'Berging', id: '1' }, { name: 'Zolder', id: '2' }]);
    expect(await autocomplete(' zol ')).toEqual([{ name: 'Zolder', id: '2' }]);
  });
});
