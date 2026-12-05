import Homey from 'homey';
import type { ConnectionStatus } from '../../lib/ebus/index.mts';
import { type Monitor, type MonitorOptions, type RenoventState, startMonitor } from '../../lib/renoventMonitor.mts';

type Settings = { host?: unknown, port?: unknown };
type TriggerCard = { trigger(device: unknown, tokens?: object, state?: object): Promise<unknown> };

/** Capability per state field, in the order they are added to devices paired before they existed. */
export const CAPABILITIES: Record<keyof RenoventState, string> = {
  fanMode: 'fan_mode',
  supplyFlow: 'supply_flow',
  exhaustFlow: 'exhaust_flow',
  insideTemperature: 'measure_temperature.inside',
  outsideTemperature: 'measure_temperature.outside',
  bypass: 'bypass_status',
  filterDirty: 'filter_dirty',
};

export default class RenoventDevice extends Homey.Device {
  private monitor: Monitor | null = null;
  /** Injectable for tests. */
  startMonitor: (options: MonitorOptions) => Monitor = startMonitor;

  async onInit() {
    // Devices paired with 0.1.0 only had the two flow capabilities.
    for (const id of Object.values(CAPABILITIES)) {
      if (!this.hasCapability(id)) await this.addCapability(id);
    }
    await this.start(this.getSettings());
  }

  async onSettings({ newSettings, changedKeys }: { newSettings: Settings, changedKeys: string[] }) {
    if (changedKeys.includes('host') || changedKeys.includes('port')) await this.start(newSettings);
  }

  async onDeleted() {
    this.stop();
  }

  async onUninit() {
    this.stop();
  }

  private stop() {
    this.monitor?.stop();
    this.monitor = null;
  }

  private async start(settings: Settings) {
    this.stop();
    const host = String(settings.host ?? '').trim();
    if (!host) {
      await this.setUnavailable(this.homey.__('errors.no_host'));
      return;
    }
    await this.setUnavailable(this.homey.__('errors.connecting'));
    this.monitor = this.startMonitor({
      host,
      port: Number(settings.port) || 9999,
      onUpdate: (update) => { this.applyUpdate(update).catch((e) => this.error('Updating capabilities failed:', e)); },
      onStatus: (status) => { this.onStatus(status).catch((e) => this.error('Updating availability failed:', e)); },
      onError: (message) => this.log(`Read failed: ${message}`),
    });
  }

  private async onStatus(status: ConnectionStatus) {
    if (status.state === 'connected') {
      this.log('Connected to the eBUS adapter');
      await this.setAvailable();
    } else if (status.state === 'disconnected') {
      this.log(`Disconnected from the eBUS adapter: ${status.reason}`);
      await this.setUnavailable(this.homey.__('errors.disconnected', { reason: status.reason }));
    }
  }

  private trigger(id: string, tokens?: object) {
    const card = this.homey.flow.getDeviceTriggerCard(id) as unknown as TriggerCard;
    card.trigger(this, tokens).catch((e: unknown) => this.error(`Trigger ${id} failed:`, e));
  }

  /** Writes changed values only; fires the triggers on a real change (not on the first value). */
  private async applyUpdate(update: Partial<RenoventState>) {
    for (const [key, raw] of Object.entries(update) as [keyof RenoventState, RenoventState[keyof RenoventState]][]) {
      const id = CAPABILITIES[key];
      const value = key === 'fanMode' ? String(raw) : raw;
      const previous = this.getCapabilityValue(id);
      if (previous === value) continue;
      await this.setCapabilityValue(id, value);

      if (key === 'fanMode' && previous !== null) {
        this.trigger('fan_mode_changed', { mode: Number(raw), name: this.homey.__(`fan_mode.${raw}`) });
      }
      if (key === 'filterDirty' && raw === true && previous === false) {
        this.trigger('filter_dirty');
      }
    }
  }
}
