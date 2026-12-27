import Homey from 'homey';
import type { ConnectionStatus, SettableFanMode } from '../../lib/ebus/index.mts';
import {
  type Diagnostics, type FanModeControl, type FilterUsage, type Monitor, type MonitorOptions, type PollHealth, type ReleaseReason,
  type RenoventState, startMonitor,
} from '../../lib/renoventMonitor.mts';

type Settings = { host?: unknown, port?: unknown, poll_interval?: unknown };

/** Settings that need a new connection when they change. */
const RESTART_KEYS = ['host', 'port', 'poll_interval'];
export const DEFAULT_POLL_SECONDS = 60;
type TriggerCard = { trigger(device: unknown, tokens?: object, state?: object): Promise<unknown> };
/** State passed to `filter_replace_soon`; the driver's run listener compares it with the card's `days`. */
export type FilterReplaceSoonState = { daysLeft: number, previous: number };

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
/** Who decides the fan mode: `switch`, `homey` or `boost`. */
export const FAN_MODE_CONTROL = 'fan_mode_control';
/** Button that hands the fan mode back to the wall switch. */
export const FOLLOW_SWITCH = 'follow_switch';

/** Filter percentage used and estimated days left (from the 40 50 counters in the diagnostics). */
export const FILTER_USED = 'filter_used';
export const FILTER_DAYS_LEFT = 'filter_days_left';

/**
 * How far the filter is, from the unit's counters. `usedPercent` is the used flow against the
 * unit's limit, capped at 100. `daysLeft` is the flow still left divided by the average flow per
 * day since the filter change: null until there is a full day and some flow to average (right
 * after a change), and 0 once the limit is reached. Pure.
 */
export const filterLifetime = (f: FilterUsage): { usedPercent: number | null, daysLeft: number | null } => {
  const usedPercent = f.limitM3 > 0 ? Math.min(100, Math.round((100 * f.usedM3) / f.limitM3)) : null;
  if (f.limitM3 <= 0 || f.days < 1 || f.usedM3 <= 0) return { usedPercent, daysLeft: null };
  const perDay = f.usedM3 / f.days;
  return { usedPercent, daysLeft: Math.max(0, Math.round((f.limitM3 - f.usedM3) / perDay)) };
};

/** Absent (0) is left out on purpose (maintainer's choice); only modes 1–3 can be chosen. */
const isSettable = (mode: number): mode is SettableFanMode => [1, 2, 3].includes(mode);

/** What the dashboard widget shows (widgets/renovent); null is unknown. */
export type WidgetState = {
  deviceId: string,
  available: boolean,
  mode: number | null,
  control: FanModeControl['source'],
  /** End of a running boost (epoch ms). */
  boostUntil: number | null,
  supplyFlow: number | null,
  exhaustFlow: number | null,
  insideTemperature: number | null,
  outsideTemperature: number | null,
  bypass: string | null,
  filterDirty: boolean | null,
  filterUsed: number | null,
  filterDaysLeft: number | null,
  error: boolean,
};
/** Realtime event with the `WidgetState`, sent when it changes. */
export const WIDGET_EVENT = 'renovent.updated';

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
        percent: filterLifetime(d.filter).usedPercent ?? 0,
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
    for (const id of [...Object.values(CAPABILITIES), FAN_MODE_LEVEL, FAN_MODE_CONTROL, FOLLOW_SWITCH, FILTER_USED, FILTER_DAYS_LEFT]) {
      if (!this.hasCapability(id)) await this.addCapability(id);
    }
    // A mode set from Homey is not restored after a restart: the wall switch decides again.
    await this.setCapabilityValue(FAN_MODE_CONTROL, 'switch');
    this.registerCapabilityListener('fan_mode', async (value: string) => this.setFanMode(Number(value)));
    this.registerCapabilityListener(FOLLOW_SWITCH, async () => this.followSwitch());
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
      this.notifyWidget();
      return;
    }
    await this.setUnavailable(this.homey.__('errors.connecting'));
    if (this.hasCapability(FAN_MODE_CONTROL)) await this.setCapabilityValue(FAN_MODE_CONTROL, 'switch');
    this.notifyWidget();
    const run = (what: string, p: Promise<unknown>) => {
      p.then(() => this.notifyWidget()).catch((e) => this.error(`${what} failed:`, e));
    };
    this.monitor = this.startMonitor({
      host,
      port: Number(settings.port) || 9999,
      pollIntervalMs: (Number(settings.poll_interval) || DEFAULT_POLL_SECONDS) * 1000,
      onUpdate: (update) => run('Updating capabilities', this.applyUpdate(update)),
      onStatus: (status) => run('Updating availability', this.onStatus(status)),
      onError: (message) => this.log(`Read failed: ${message}`),
      onHealth: (health) => run('Updating warning', this.onHealth(health)),
      onDiagnostics: (diagnostics) => run('Updating diagnostics', this.onDiagnostics(diagnostics)),
      onControl: (control, released) => run('Updating fan mode control', this.onControl(control, released)),
    });
  }

  /** The state the dashboard widget shows, from the capabilities and the monitor's hold. */
  widgetState(): WidgetState {
    const value = <T,>(id: string) => (this.hasCapability(id) ? this.getCapabilityValue(id) as T | null : null);
    const control = this.monitor?.control ?? { source: 'switch' as const };
    const mode = value<string>(CAPABILITIES.fanMode);
    return {
      deviceId: String(this.getData().id),
      available: this.getAvailable(),
      mode: mode === null ? null : Number(mode),
      control: control.source,
      boostUntil: control.source === 'boost' ? control.until : null,
      supplyFlow: value(CAPABILITIES.supplyFlow),
      exhaustFlow: value(CAPABILITIES.exhaustFlow),
      insideTemperature: value(CAPABILITIES.insideTemperature),
      outsideTemperature: value(CAPABILITIES.outsideTemperature),
      bypass: value(CAPABILITIES.bypass),
      filterDirty: value(CAPABILITIES.filterDirty),
      filterUsed: value(FILTER_USED),
      filterDaysLeft: value(FILTER_DAYS_LEFT),
      error: value<boolean>(CAPABILITIES.errors) === true,
    };
  }

  private lastWidgetState = '';

  /** Tells open widgets about a change; quiet when nothing they show changed. */
  private notifyWidget() {
    const state = this.widgetState();
    const json = JSON.stringify(state);
    if (json === this.lastWidgetState) return;
    this.lastWidgetState = json;
    Promise.resolve(this.homey.api.realtime(WIDGET_EVENT, state)).catch((e) => this.error('Updating the widget failed:', e));
  }

  private requireMonitor(): Monitor {
    if (!this.monitor || !this.getAvailable()) throw new Error(this.homey.__('errors.not_connected'));
    return this.monitor;
  }

  /** Flow action and picker: hold `mode` until the wall switch moves or something else is chosen. */
  async setFanMode(mode: number) {
    if (!isSettable(mode)) throw new Error(this.homey.__('errors.mode_not_settable'));
    if (!(await this.requireMonitor().setFanMode(mode))) throw new Error(this.homey.__('errors.write_failed'));
  }

  /** Flow action: `mode` for `minutes`, then back to the wall switch. */
  async boost(mode: number, minutes: number) {
    if (!isSettable(mode)) throw new Error(this.homey.__('errors.mode_not_settable'));
    if (!(minutes > 0)) throw new Error(this.homey.__('errors.invalid_duration'));
    if (!(await this.requireMonitor().boost(mode, minutes * 60_000))) throw new Error(this.homey.__('errors.write_failed'));
  }

  /** Flow action and picker: stop holding; the wall switch decides again. */
  async followSwitch() {
    if (!(await this.requireMonitor().followSwitch())) throw new Error(this.homey.__('errors.write_failed'));
  }

  private async onControl(control: FanModeControl, released?: ReleaseReason) {
    if (released) this.log(`Fan mode released: ${released}`);
    await this.setCapabilityValue(FAN_MODE_CONTROL, control.source);
    if (released === 'boost-ended') this.trigger('boost_ended');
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
    if (d.filter) await this.applyFilter(d.filter);
    const weak = d.wifiRssi !== null && d.wifiRssi < WEAK_WIFI_DBM;
    await this.setWarnings({ ...this.warnings, wifi: weak ? this.homey.__('warnings.weak_wifi', { rssi: d.wifiRssi }) : undefined });
  }

  /**
   * Filter capabilities, only on change. A read that failed (`filter: null`) keeps the old values.
   * `filter_replace_soon` gets the new and previous estimate; it fires only when the estimate drops,
   * not on the first value, so a restart or the first reading after a filter change stays quiet.
   */
  private async applyFilter(filter: FilterUsage) {
    const { usedPercent, daysLeft } = filterLifetime(filter);
    if (this.getCapabilityValue(FILTER_USED) !== usedPercent) await this.setCapabilityValue(FILTER_USED, usedPercent);
    const previous = this.getCapabilityValue(FILTER_DAYS_LEFT) as number | null;
    if (previous === daysLeft) return;
    await this.setCapabilityValue(FILTER_DAYS_LEFT, daysLeft);
    if (daysLeft !== null && previous !== null && daysLeft < previous) {
      const state: FilterReplaceSoonState = { daysLeft, previous };
      this.trigger('filter_replace_soon', { days_left: daysLeft }, state);
    }
  }

  private async setWarnings(warnings: { reads?: string, wifi?: string }) {
    const before = [this.warnings.reads, this.warnings.wifi].filter(Boolean).join(' ');
    const after = [warnings.reads, warnings.wifi].filter(Boolean).join(' ');
    this.warnings = warnings;
    if (before === after) return;
    if (after) await this.setWarning(after);
    else await this.unsetWarning();
  }

  private trigger(id: string, tokens?: object, state?: object) {
    const card = this.homey.flow.getDeviceTriggerCard(id) as unknown as TriggerCard;
    card.trigger(this, tokens, state).catch((e: unknown) => this.error(`Trigger ${id} failed:`, e));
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
