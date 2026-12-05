import Homey from 'homey';
import type { ConnectionStatus, Flows } from '../../lib/ebus/index.mts';
import { type Monitor, type MonitorOptions, startMonitor } from '../../lib/renoventMonitor.mts';

type Settings = { host?: unknown, port?: unknown };

export default class RenoventDevice extends Homey.Device {
  private monitor: Monitor | null = null;
  /** Injectable for tests. */
  startMonitor: (options: MonitorOptions) => Monitor = startMonitor;

  async onInit() {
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
      onFlows: (flows) => { this.updateFlows(flows).catch((e) => this.error('Updating flows failed:', e)); },
      onStatus: (status) => { this.onStatus(status).catch((e) => this.error('Updating availability failed:', e)); },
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

  private async updateFlows({ supply, exhaust }: Flows) {
    // The telegram repeats every ~5 s; only write changes.
    if (this.getCapabilityValue('supply_flow') !== supply) await this.setCapabilityValue('supply_flow', supply);
    if (this.getCapabilityValue('exhaust_flow') !== exhaust) await this.setCapabilityValue('exhaust_flow', exhaust);
  }
}
