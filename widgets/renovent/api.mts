import type Homey from 'homey';
import type RenoventDevice from '../../drivers/renovent-excellent/device.mts';
import type { WidgetState } from '../../drivers/renovent-excellent/device.mts';

type Request = {
  homey: Homey.App['homey'],
  query?: Record<string, string>,
  body?: { device?: string, mode?: unknown },
};

/** The device chosen in the widget settings; without a choice, the only device there is. */
const findDevice = (homey: Request['homey'], id?: string): RenoventDevice => {
  const devices = homey.drivers.getDriver('renovent-excellent').getDevices() as RenoventDevice[];
  const device = id ? devices.find((d) => d.getData().id === id) : devices.length === 1 ? devices[0] : undefined;
  if (device) return device;
  throw new Error(homey.__(id || devices.length === 0 ? 'widget.no_device' : 'widget.choose_device'));
};

export default {
  /** `GET /state?device=<data.id>` */
  async getState({ homey, query }: Request): Promise<WidgetState> {
    return findDevice(homey, query?.device).widgetState();
  },

  /** `POST /mode { device, mode }`: hold mode 1–3, like the picker on the device. */
  async setMode({ homey, body }: Request): Promise<WidgetState> {
    const device = findDevice(homey, body?.device);
    await device.setFanMode(Number(body?.mode));
    return device.widgetState();
  },

  /** `POST /follow-switch { device }`: back to the wall switch. */
  async followSwitch({ homey, body }: Request): Promise<WidgetState> {
    const device = findDevice(homey, body?.device);
    await device.followSwitch();
    return device.widgetState();
  },
};
