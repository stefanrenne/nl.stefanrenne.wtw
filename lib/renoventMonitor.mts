/**
 * Keeps an eBUS connection to the Renovent and reports its state. No Homey imports: the device
 * (drivers/renovent-excellent/device.mts) is a thin wrapper around this.
 *
 * - Passive: the actual flows from the periodic `40 A0` telegram (every ~5 s).
 * - Active, read-only: `40 22 <id>` requests as master 0x31 every `pollIntervalMs`, right after
 *   connecting, and shortly after the flows change (a new fan mode shows as new flows first).
 *
 * Nothing here writes a setting to the unit.
 */
import {
  type Bus,
  type BusOptions,
  type BusStats,
  type ConnectionStatus,
  type Flows,
  BYPASS_STATUS,
  InfoId,
  RENOVENT_SLAVE,
  type SettableFanMode,
  createBus as defaultCreateBus,
  fanModeWrite,
  flowsFromTelegram,
  parseBusVoltage,
  parseErrorHistory,
  parseResetInfo,
  parseTemperature,
  parseVersion,
  parseWifiRssi,
} from './ebus/index.mts';

/**
 * Mode 1–3. The unit can also report 0 (absent) and 4 (auto: regulating on a sensor); the app leaves
 * both out (maintainer's choice, 2026-12-06: the household never uses absent, and the unit has no
 * sensor for auto). A 0 or 4 is reported as an unexpected answer.
 */
export type FanMode = 1 | 2 | 3;

export type RenoventState = {
  supplyFlow: number,
  exhaustFlow: number,
  /** 1, 2, 3 */
  fanMode: FanMode,
  insideTemperature: number,
  outsideTemperature: number,
  bypass: string,
  filterDirty: boolean,
  /** Error codes from `40 90` (empty: no error). */
  errors: number[],
  supplyFanSpeed: number,
  exhaustFanSpeed: number,
  preheaterOn: boolean,
  /** Frost protection is doing something (anything but initializing / no frost). */
  frostProtection: boolean,
};

/** FrostStatus values that mean "nothing to do": initializing, no frost (1 and 17). */
const NO_FROST = new Set([0, 1, 17]);

type StatusRead = { id: number, apply: (data: number[]) => Partial<RenoventState> | null };

const u16 = (d: number[]) => (d.length >= 2 ? (d[0] << 8) | d[1] : null);
const s16 = (d: number[]) => { const v = u16(d); return v === null ? null : (v & 0x8000 ? v - 0x10000 : v); };
const temperature = (d: number[]) => { const v = s16(d); return v === null ? null : v / 10; };

/** The `40 22` ids the monitor polls, and how each answer maps onto the state. Pure. */
export const STATUS_READS: StatusRead[] = [
  { id: 0x01, apply: (d) => { const v = u16(d); return v !== null && v >= 1 && v <= 3 ? { fanMode: v as FanMode } : null; } },
  { id: 0x07, apply: (d) => { const v = temperature(d); return v === null ? null : { insideTemperature: v }; } },
  { id: 0x08, apply: (d) => { const v = temperature(d); return v === null ? null : { outsideTemperature: v }; } },
  { id: 0x0e, apply: (d) => { const v = u16(d); return v === null ? null : { bypass: BYPASS_STATUS[v] ?? 'error' }; } },
  { id: 0x18, apply: (d) => { const v = u16(d); return v === null ? null : { filterDirty: v === 1 }; } },
  { id: 0x02, apply: (d) => { const v = u16(d); return v === null ? null : { supplyFanSpeed: v }; } },
  { id: 0x03, apply: (d) => { const v = u16(d); return v === null ? null : { exhaustFanSpeed: v }; } },
  // PreheaterStatus: 0 initializing, 1 off, 2 on.
  { id: 0x0f, apply: (d) => { const v = u16(d); return v === null ? null : { preheaterOn: v === 2 }; } },
  { id: 0x16, apply: (d) => { const v = u16(d); return v === null ? null : { frostProtection: !NO_FROST.has(v) }; } },
];

/** About the unit and the adapter; refreshed every `slowIntervalMs`. Fields are null when unknown. */
/**
 * Filter counters (`40 50` parameters, first u16 of the answer). Reset by the unit when the filter
 * is replaced (2026-12-05). The flow values are in m³ (the unit counts in units of 1000 m³).
 */
export type FilterUsage = { days: number, usedM3: number, limitM3: number };

export type Diagnostics = {
  unitFirmware: string | null,
  filter: FilterUsage | null,
  /** Configured flow (m³/h) for absent, mode 1, 2, 3 (`40 50 21/01/02/03`). */
  flowPerMode: number[] | null,
  /** `40 50 24` ×5 hours; consistent with the total flow, not otherwise verified. */
  operatingHours: number | null,
  /** `40 50 25` ×1000 m³. */
  totalFlowM3: number | null,
  adapterFirmware: number | null,
  wifiRssi: number | null,
  busVoltage: { min: number, max: number } | null,
  adapterTemperature: number | null,
  adapterReset: { cause: string, restarts: number } | null,
  stats: BusStats,
  /** The same counters over roughly the last hour (or since connecting, when shorter). */
  statsLastHour: BusStats,
};

/**
 * Who decides the fan mode. `switch`: the wall switch (the unit's own state). `homey`: a mode set
 * from Homey, held until the switch moves or something else is chosen. `boost`: the same, until
 * `until` (ms since epoch).
 */
export type FanModeControl =
  | { source: 'switch' }
  | { source: 'homey', mode: SettableFanMode }
  | { source: 'boost', mode: SettableFanMode, until: number };

/** Why a hold ended. */
export type ReleaseReason = 'switch' | 'boost-ended' | 'requested' | 'replaced';

/** Per fast poll: how many of the `STATUS_READS` succeeded. */
export type PollHealth = { ok: number, failed: number };

export type MonitorOptions = {
  host: string,
  port: number,
  onUpdate: (update: Partial<RenoventState>) => void,
  onStatus: (status: ConnectionStatus) => void,
  /** Failed reads (after the bus's retries). */
  onError?: (message: string) => void,
  onHealth?: (health: PollHealth) => void,
  onDiagnostics?: (diagnostics: Diagnostics) => void,
  /**
   * The fan-mode control changed (set, boost, released). `released` says why the previous hold
   * ended: also given with a new hold that replaces one.
   */
  onControl?: (control: FanModeControl, released?: ReleaseReason) => void,
  pollIntervalMs?: number,
  /**
   * How often a held fan mode is written again. The unit drops an eBUS fan mode after ~60 s
   * (measured 2026-12-06), so this must stay well below that. Default 30 s.
   */
  resendIntervalMs?: number,
  /** How often the wall switch is read while a mode is held, or was until just now. Default 3 s. */
  switchCheckMs?: number,
  /**
   * How long the switch is still followed after writing its position: until the unit has surely
   * dropped that write (~60 s) and follows the switch by itself. Default 70 s.
   */
  followMs?: number,
  /** Error history, firmware and adapter info. Default 10 min. */
  slowIntervalMs?: number,
  /** Delay between a flow change and the extra poll. */
  changeDelayMs?: number,
  /** Injectable for tests. */
  createBus?: (options: BusOptions) => Bus,
};

export type Monitor = {
  /** Hold `mode`, from now until the wall switch moves or something else is chosen. */
  setFanMode(mode: SettableFanMode): Promise<boolean>,
  /** Hold `mode` for `durationMs`, then hand back to the wall switch. */
  boost(mode: SettableFanMode, durationMs: number): Promise<boolean>,
  /** Stop holding and go to the wall switch's position right away. */
  followSwitch(): Promise<boolean>,
  readonly control: FanModeControl,
  stop(): void,
};

export type StatsSnapshot = { at: number, stats: BusStats };

/**
 * Pure: add a snapshot of the running bus counters, drop the ones older than `windowMs`, and
 * return the counters over that window (from the oldest snapshot kept to now).
 */
export const statsWindow = (
  snapshots: readonly StatsSnapshot[],
  now: number,
  stats: BusStats,
  windowMs = 60 * 60_000,
): { snapshots: StatsSnapshot[], delta: BusStats } => {
  const kept = [...snapshots.filter((x) => now - x.at <= windowMs), { at: now, stats }];
  const base = kept[0].stats;
  return {
    snapshots: kept,
    delta: { ok: stats.ok - base.ok, failed: stats.failed - base.failed, retries: stats.retries - base.retries },
  };
};

const hexId = (pbsb: string, id?: number) => `${pbsb}${id === undefined ? '' : ` ${id.toString(16).padStart(2, '0')}`}`;
const ascii = (d: number[]) => String.fromCharCode(...d.filter((b) => b >= 0x20 && b < 0x7f)).trim();

export const startMonitor = (o: MonitorOptions): Monitor => {
  const pollIntervalMs = o.pollIntervalMs ?? 60_000;
  const slowIntervalMs = o.slowIntervalMs ?? 10 * 60_000;
  const changeDelayMs = o.changeDelayMs ?? 1_000;
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let polling = false;
  let pollAgain = false;
  let lastFlows: Flows | null = null;
  /** INIT (feature bit 0, for INFO) is sent once per connection, before the first poll. */
  let initialized = false;
  let lastSlowAt = -Infinity;
  const resendIntervalMs = o.resendIntervalMs ?? 30_000;
  const switchCheckMs = o.switchCheckMs ?? 3_000;
  const followMs = o.followMs ?? 70_000;
  let lastWriteAt = -Infinity;
  let followTimer: NodeJS.Timeout | null = null;
  let control: FanModeControl = { source: 'switch' };
  /** Switch position when the hold started; a different position releases the hold. */
  let holdSwitch: number | null = null;
  let holdTimer: NodeJS.Timeout | null = null;
  let unitFirmware: string | null = null;
  let flowPerMode: number[] | null = null;
  /** Bus stats over time, to report the last hour. */
  let snapshots: StatsSnapshot[] = [{ at: Date.now(), stats: { ok: 0, failed: 0, retries: 0 } }];

  const schedule = (ms: number) => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void poll(); }, ms);
  };

  const read = async (secondary: number, data: number[]) =>
    bus.request({ target: RENOVENT_SLAVE, primary: 0x40, secondary, data });

  const fastPoll = async () => {
    const health: PollHealth = { ok: 0, failed: 0 };
    for (const status of STATUS_READS) {
      if (stopped || !bus.connected) return;
      const result = await read(0x22, [status.id]);
      if (stopped) return;
      const update = result.ok ? status.apply(result.data) : null;
      if (update) { health.ok++; o.onUpdate(update); continue; }
      health.failed++;
      o.onError?.(`${hexId('40 22', status.id)}: ${result.ok ? 'unexpected answer' : result.error}`);
    }
    o.onHealth?.(health);
  };

  const slowPoll = async () => {
    const errors = await read(0x90, []);
    if (stopped) return;
    const codes = errors.ok ? parseErrorHistory(errors.data) : null;
    if (codes) o.onUpdate({ errors: codes });
    else o.onError?.(`${hexId('40 90')}: ${errors.ok ? 'unexpected answer' : errors.error}`);

    if (unitFirmware === null) {
      const firmware = await read(0x22, [0x00]);
      if (stopped) return;
      if (firmware.ok) unitFirmware = ascii(firmware.data) || null;
    }

    const parameter = async (id: number) => {
      const r = await read(0x50, [id]);
      return r.ok && r.data.length >= 2 ? (r.data[0] << 8) | r.data[1] : null;
    };
    if (flowPerMode === null) {
      const modes: (number | null)[] = [];
      for (const id of [0x21, 0x01, 0x02, 0x03]) modes.push(await parameter(id));
      if (stopped) return;
      if (modes.every((m) => m !== null)) flowPerMode = modes as number[];
    }
    const hours = await parameter(0x24);
    const total = await parameter(0x25);
    const days = await parameter(0x22);
    const used = await parameter(0x23);
    const limit = await parameter(0x1c);
    if (stopped) return;
    const filter = days !== null && used !== null && limit !== null
      ? { days, usedM3: used * 1000, limitM3: limit * 1000 }
      : null;

    const info = async <T,>(id: number, parse: (d: number[]) => T | null) => {
      const data = await bus.info(id);
      return data ? parse(data) : null;
    };
    const version = await info(InfoId.VERSION, parseVersion);
    const wifiRssi = await info(InfoId.WIFI, parseWifiRssi);
    const busVoltage = await info(InfoId.BUS_VOLTAGE, parseBusVoltage);
    const adapterTemperature = await info(InfoId.HW_TEMPERATURE, parseTemperature);
    const adapterReset = await info(InfoId.RESET_INFO, parseResetInfo);
    if (stopped) return;
    const stats = bus.stats;
    const window = statsWindow(snapshots, Date.now(), stats);
    snapshots = window.snapshots;
    o.onDiagnostics?.({
      unitFirmware,
      filter,
      flowPerMode,
      operatingHours: hours === null ? null : hours * 5,
      totalFlowM3: total === null ? null : total * 1000,
      adapterFirmware: version?.version ?? null,
      wifiRssi,
      busVoltage,
      adapterTemperature,
      adapterReset,
      stats,
      statsLastHour: window.delta,
    });
  };

  const poll = async () => {
    if (stopped) return;
    if (polling) { pollAgain = true; return; }
    polling = true;
    try {
      if (!bus.connected) return;
      if (!initialized) {
        initialized = true;
        if ((await bus.init(0x01)) === null) o.onError?.('INIT: no answer from the adapter');
      }
      await fastPoll();
      if (!stopped && bus.connected && Date.now() - lastSlowAt >= slowIntervalMs) {
        lastSlowAt = Date.now();
        await slowPoll();
      }
    } finally {
      polling = false;
      if (pollAgain) { pollAgain = false; schedule(0); }
      // An extra poll planned during this one (a mode change) stays: it is due sooner.
      else if (!timer) schedule(pollIntervalMs);
    }
  };

  const readSwitch = async (): Promise<number | null> => {
    const r = await read(0x22, [0x06]);
    return r.ok && r.data.length >= 2 ? (r.data[0] << 8) | r.data[1] : null;
  };

  const writeMode = async (mode: SettableFanMode): Promise<boolean> => {
    const { primary, secondary, data } = fanModeWrite(mode);
    const r = await bus.request({ target: RENOVENT_SLAVE, primary, secondary, data });
    lastWriteAt = Date.now();
    if (!r.ok) o.onError?.(`40 a1 (fan mode ${mode}): ${r.error}`);
    return r.ok;
  };

  const setControl = (next: FanModeControl, released?: ReleaseReason) => {
    control = next;
    o.onControl?.(next, released);
  };

  const release = (reason: ReleaseReason) => {
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = null;
    holdSwitch = null;
    if (control.source !== 'switch') setControl({ source: 'switch' }, reason);
  };

  /**
   * Go to the switch position now instead of waiting up to a minute for the unit to drop the last
   * write. The unit ignores the switch until it has dropped this write too, so keep following it.
   */
  const goToSwitch = async (position: number | null): Promise<boolean> => {
    const mine = control;
    const ok = position !== null && position >= 0 && position <= 3
      ? await writeMode(position as SettableFanMode)
      : true;
    schedule(changeDelayMs);
    follow(mine, position, Date.now() + followMs);
    return ok;
  };

  const follow = (mine: FanModeControl, position: number | null, until: number) => {
    if (stopped || control !== mine) return;
    if (followTimer) clearTimeout(followTimer);
    followTimer = null;
    if (Date.now() >= until) return;
    followTimer = setTimeout(() => {
      void (async () => {
        if (stopped || control !== mine) return;
        const now = bus.connected ? await readSwitch() : null;
        if (stopped || control !== mine) return;
        if (now !== null && now !== position) await goToSwitch(now);
        else follow(mine, position, until);
      })();
    }, switchCheckMs);
  };

  /** Delay until the next hold cycle: the switch check, or the end of a boost if sooner. */
  const nextCycleIn = (c: Exclude<FanModeControl, { source: 'switch' }>) =>
    c.source === 'boost' ? Math.min(switchCheckMs, Math.max(0, c.until - Date.now())) : switchCheckMs;

  /**
   * One hold cycle: check the switch, end a finished boost, otherwise write the mode again when it is due. It only
   * goes on while its own hold is current: a new choice during an await replaces it.
   */
  const holdCycle = async (mine: Exclude<FanModeControl, { source: 'switch' }>) => {
    holdTimer = null;
    const current = () => !stopped && control === mine;
    if (!current()) return;
    if (bus.connected) {
      const position = await readSwitch();
      if (!current()) return;
      if (position !== null && holdSwitch === null) holdSwitch = position;
      if (position !== null && position !== holdSwitch) {
        // Someone moved the wall switch: the last change wins.
        release('switch');
        await goToSwitch(position);
        return;
      }
      if (mine.source === 'boost' && Date.now() >= mine.until) {
        release('boost-ended');
        await goToSwitch(position);
        return;
      }
      if (Date.now() - lastWriteAt >= resendIntervalMs) await writeMode(mine.mode);
      if (!current()) return;
    }
    holdTimer = setTimeout(() => { void holdCycle(mine); }, nextCycleIn(mine));
  };

  const hold = async (next: Exclude<FanModeControl, { source: 'switch' }>): Promise<boolean> => {
    if (stopped) return false;
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = null;
    // Where the switch is now: only a move after this choice may end the hold.
    const position = await readSwitch();
    if (stopped) return false;
    if (position !== null) holdSwitch = position;
    setControl(next, control.source !== 'switch' ? 'replaced' : undefined);
    const ok = await writeMode(next.mode);
    if (stopped || control !== next) return ok;
    schedule(changeDelayMs);
    holdTimer = setTimeout(() => { void holdCycle(next); }, nextCycleIn(next));
    return ok;
  };

  const bus = (o.createBus ?? defaultCreateBus)({
    host: o.host,
    port: o.port,
    onEvent: (event) => {
      if (stopped || event.type !== 'telegram' || !event.result.ok) return;
      const flows = flowsFromTelegram(event.result.telegram);
      if (!flows) return;
      o.onUpdate({ supplyFlow: flows.supply, exhaustFlow: flows.exhaust });
      const changed = lastFlows !== null && (lastFlows.supply !== flows.supply || lastFlows.exhaust !== flows.exhaust);
      lastFlows = flows;
      if (changed) schedule(changeDelayMs);
    },
    onStatus: (status) => {
      if (stopped) return;
      if (status.state !== 'connected') { initialized = false; lastSlowAt = -Infinity; }
      o.onStatus(status);
      if (status.state === 'connected') schedule(0);
    },
  });

  return {
    setFanMode: (mode) => hold({ source: 'homey', mode }),
    boost: (mode, durationMs) => hold({ source: 'boost', mode, until: Date.now() + durationMs }),
    async followSwitch() {
      if (stopped) return false;
      release('requested');
      return goToSwitch(await readSwitch());
    },
    get control() { return control; },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (holdTimer) clearTimeout(holdTimer);
      if (followTimer) clearTimeout(followTimer);
      bus.close();
    },
  };
};
