import Homey from 'homey';
import type { ConnectionStatus } from '../../lib/ebus/index.mts';
import {
  type Diagnostics, type Monitor, type MonitorOptions, type PollHealth, type RenoventState, startMonitor,
} from '../../lib/renoventMonitor.mts';

type Settings = { host?: unknown, port?: unknown, poll_interval?: unknown };

/** Settings that need a new connection when they change. */
const RESTART_KEYS = ['host', 'port', 'poll_interval'];
export const DEFAULT_POLL_SECONDS = 60;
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
  errors: 'alarm_generic',
  supplyFanSpeed: 'fan_speed_supply',
  exhaustFanSpeed: 'fan_speed_exhaust',
  preheaterOn: 'preheater',
  frostProtection: 'frost_protection',
};

/** Hidden number copy of the fan mode: enum capabilities get no Insights graph, numbers do. */
export const FAN_MODE_LEVEL = 'fan_mode_level';

/** Below this the device shows a weak Wi-Fi warning. */
export const WEAK_WIFI_DBM = -80;

/** Diagnostics → read-only label settings (driver.settings.compose.json). Pure. */
export const diagnosticsSettings = (
  d: Diagnostics,
  t: (key: string, tokens?: Record<string, unknown>) => string,
): Record<string, string> => {
  const unknown = t('diagnostics.unknown');
  return {
    unit_firmware: d.unitFirmware ?? unknown,
    flow_per_mode: d.flowPerMode ? `${d.flowPerMode.join(' / ')} m³/h` : unknown,
    operating_time: d.operatingHours === null
      ? unknown
      : t('diagnostics.operating_time', { hours: d.operatingHours, years: (d.operatingHours / 8766).toFixed(1) }),
    total_flow: d.totalFlowM3 === null ? unknown : `${d.totalFlowM3} m³`,
    filter_usage: d.filter
      ? t('diagnostics.filter', {
        days: d.filter.days,
        used: d.filter.usedM3,
        limit: d.filter.limitM3,
        percent: d.filter.limitM3 ? Math.round((100 * d.filter.usedM3) / d.filter.limitM3) : 0,
      })
      : unknown,
    adapter_wifi: d.wifiRssi === null ? unknown : `${d.wifiRssi} dBm`,
    adapter_bus_voltage: d.busVoltage ? `${d.busVoltage.min.toFixed(1)}–${d.busVoltage.max.toFixed(1)} V` : unknown,
    adapter_temperature: d.adapterTemperature === null ? unknown : `${d.adapterTemperature} °C`,
    adapter_firmware: d.adapterFirmware === null ? unknown : String(d.adapterFirmware),
    adapter_reset: d.adapterReset ? `${d.adapterReset.cause} (${d.adapterReset.restarts})` : unknown,
    reads: `${d.stats.ok} / ${d.stats.failed} / ${d.stats.retries}`,
    reads_last_hour: `${d.statsLastHour.ok} / ${d.statsLastHour.failed} / ${d.statsLastHour.retries}`,
  };
};

export default class RenoventDevice extends Homey.Device {
  private monitor: Monitor | null = null;
  /** Active warnings by source; shown together. */
  private warnings: { reads?: string, wifi?: string } = {};
  /** Injectable for tests. */
  startMonitor: (options: MonitorOptions) => Monitor = startMonitor;

  async onInit() {
    // Devices paired with an older version lack the newer capabilities.
    for (const id of [...Object.values(CAPABILITIES), FAN_MODE_LEVEL]) {
      if (!this.hasCapability(id)) await this.addCapability(id);
    }
    await this.start(this.getSettings());
  }

  async onSettings({ newSettings, changedKeys }: { newSettings: Settings, changedKeys: string[] }) {
    if (changedKeys.some((key) => RESTART_KEYS.includes(key))) await this.start(newSettings);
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
    this.warnings = {};
    await this.unsetWarning();
    const host = String(settings.host ?? '').trim();
    if (!host) {
      await this.setUnavailable(this.homey.__('errors.no_host'));
      return;
    }
    await this.setUnavailable(this.homey.__('errors.connecting'));
    const run = (what: string, p: Promise<unknown>) => { p.catch((e) => this.error(`${what} failed:`, e)); };
    this.monitor = this.startMonitor({
      host,
      port: Number(settings.port) || 9999,
      pollIntervalMs: (Number(settings.poll_interval) || DEFAULT_POLL_SECONDS) * 1000,
      onUpdate: (update) => run('Updating capabilities', this.applyUpdate(update)),
      onStatus: (status) => run('Updating availability', this.onStatus(status)),
      onError: (message) => this.log(`Read failed: ${message}`),
      onHealth: (health) => run('Updating warning', this.onHealth(health)),
      onDiagnostics: (diagnostics) => run('Updating diagnostics', this.onDiagnostics(diagnostics)),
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

  /** The bus works (flows keep coming) but the unit didn't answer a single read: warn, stay available. */
  private async onHealth({ ok, failed }: PollHealth) {
    await this.setWarnings({ ...this.warnings, reads: failed > 0 && ok === 0 ? this.homey.__('warnings.no_answer') : undefined });
  }

  private async onDiagnostics(d: Diagnostics) {
    await this.setSettings(diagnosticsSettings(d, (key, tokens) => this.homey.__(key, tokens)));
    const weak = d.wifiRssi !== null && d.wifiRssi < WEAK_WIFI_DBM;
    await this.setWarnings({ ...this.warnings, wifi: weak ? this.homey.__('warnings.weak_wifi', { rssi: d.wifiRssi }) : undefined });
  }

  private async setWarnings(warnings: { reads?: string, wifi?: string }) {
    const before = [this.warnings.reads, this.warnings.wifi].filter(Boolean).join(' ');
    const after = [warnings.reads, warnings.wifi].filter(Boolean).join(' ');
    this.warnings = warnings;
    if (before === after) return;
    if (after) await this.setWarning(after);
    else await this.unsetWarning();
  }

  private trigger(id: string, tokens?: object) {
    const card = this.homey.flow.getDeviceTriggerCard(id) as unknown as TriggerCard;
    card.trigger(this, tokens).catch((e: unknown) => this.error(`Trigger ${id} failed:`, e));
  }

  private lastErrorCodes: string | null = null;

  /** Writes changed values only; fires the triggers on a real change (not on the first value). */
  private async applyUpdate(update: Partial<RenoventState>) {
    for (const [key, raw] of Object.entries(update) as [keyof RenoventState, RenoventState[keyof RenoventState]][]) {
      const id = CAPABILITIES[key];

      if (key === 'errors') {
        const codes = (raw as number[]).join(', ');
        const alarm = codes !== '';
        const previous = this.getCapabilityValue(id);
        if (previous !== alarm) await this.setCapabilityValue(id, alarm);
        const changedCodes = this.lastErrorCodes !== null && this.lastErrorCodes !== codes;
        if (alarm && (previous === false || (previous === true && changedCodes))) {
          this.trigger('unit_error', { codes });
        }
        this.lastErrorCodes = codes;
        continue;
      }

      if (key === 'fanMode' && this.getCapabilityValue(FAN_MODE_LEVEL) !== raw) {
        await this.setCapabilityValue(FAN_MODE_LEVEL, raw);
      }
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
      if (key === 'frostProtection' && raw === true && previous === false) {
        this.trigger('frost_protection_started');
      }
    }
  }
}
