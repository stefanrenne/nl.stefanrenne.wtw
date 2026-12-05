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
  type ConnectionStatus,
  type Flows,
  BYPASS_STATUS,
  RENOVENT_SLAVE,
  createBus as defaultCreateBus,
  flowsFromTelegram,
} from './ebus/index.mts';

export type FanMode = 0 | 1 | 2 | 3 | 4;

export type RenoventState = {
  supplyFlow: number,
  exhaustFlow: number,
  /** 0 absent/holiday, 1, 2, 3, 4 auto */
  fanMode: FanMode,
  insideTemperature: number,
  outsideTemperature: number,
  bypass: string,
  filterDirty: boolean,
};

type StatusRead = { id: number, apply: (data: number[]) => Partial<RenoventState> | null };

const u16 = (d: number[]) => (d.length >= 2 ? (d[0] << 8) | d[1] : null);
const s16 = (d: number[]) => { const v = u16(d); return v === null ? null : (v & 0x8000 ? v - 0x10000 : v); };
const temperature = (d: number[]) => { const v = s16(d); return v === null ? null : v / 10; };

/** The `40 22` ids the monitor polls, and how each answer maps onto the state. Pure. */
export const STATUS_READS: StatusRead[] = [
  { id: 0x01, apply: (d) => { const v = u16(d); return v !== null && v <= 4 ? { fanMode: v as FanMode } : null; } },
  { id: 0x07, apply: (d) => { const v = temperature(d); return v === null ? null : { insideTemperature: v }; } },
  { id: 0x08, apply: (d) => { const v = temperature(d); return v === null ? null : { outsideTemperature: v }; } },
  { id: 0x0e, apply: (d) => { const v = u16(d); return v === null ? null : { bypass: BYPASS_STATUS[v] ?? 'error' }; } },
  { id: 0x18, apply: (d) => { const v = u16(d); return v === null ? null : { filterDirty: v === 1 }; } },
];

export type MonitorOptions = {
  host: string,
  port: number,
  onUpdate: (update: Partial<RenoventState>) => void,
  onStatus: (status: ConnectionStatus) => void,
  /** Failed reads (after the bus's retries). */
  onError?: (message: string) => void,
  pollIntervalMs?: number,
  /** Delay between a flow change and the extra poll. */
  changeDelayMs?: number,
  /** Injectable for tests. */
  createBus?: (options: BusOptions) => Bus,
};

export type Monitor = { stop(): void };

export const startMonitor = (o: MonitorOptions): Monitor => {
  const pollIntervalMs = o.pollIntervalMs ?? 60_000;
  const changeDelayMs = o.changeDelayMs ?? 1_000;
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let polling = false;
  let pollAgain = false;
  let lastFlows: Flows | null = null;

  const schedule = (ms: number) => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void poll(); }, ms);
  };

  const poll = async () => {
    if (stopped) return;
    if (polling) { pollAgain = true; return; }
    polling = true;
    try {
      for (const read of STATUS_READS) {
        if (stopped || !bus.connected) return;
        const result = await bus.request({ target: RENOVENT_SLAVE, primary: 0x40, secondary: 0x22, data: [read.id] });
        if (stopped) return;
        if (!result.ok) { o.onError?.(`40 22 ${read.id.toString(16).padStart(2, '0')}: ${result.error}`); continue; }
        const update = read.apply(result.data);
        if (update) o.onUpdate(update);
        else o.onError?.(`40 22 ${read.id.toString(16).padStart(2, '0')}: unexpected answer`);
      }
    } finally {
      polling = false;
      if (pollAgain) { pollAgain = false; schedule(0); } else schedule(pollIntervalMs);
    }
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
      o.onStatus(status);
      if (status.state === 'connected') schedule(0);
    },
  });

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      bus.close();
    },
  };
};
