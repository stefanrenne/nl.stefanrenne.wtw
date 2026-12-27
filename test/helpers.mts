import net from 'node:net';
import {
  AdapterCommand, SYN, crcOfData, decodeBytes, encode, escape, initialDecoderState, readResponseBlock,
} from '../lib/ebus/index.mts';

export const bytes = (s: string): number[] => s.trim().split(/\s+/).map((h) => parseInt(h, 16));

/** What the adapter sends for these bus symbols: raw when < 0x80, else RECEIVED pairs. */
export const adapterStream = (symbols: readonly number[]): number[] =>
  symbols.flatMap((b) => (b < 0x80 ? [b] : encode(AdapterCommand.RECEIVED, b)));

/** Unescaped bytes + CRC, escaped for the wire. */
export const block = (data: readonly number[]): number[] => [...escape(data), ...escape([crcOfData(data)])];

export const syn = (...segments: number[][]): number[] => [SYN, ...segments.flatMap((s) => [...s, SYN])];

/** Real telegrams observed from the Renovent Excellent 400 (master 0x77). */
export const OBSERVED = {
  stand1: bytes('77 85 40 A0 04 00 32 00 32 E3'),
  stand3: bytes('77 7D 40 A0 04 01 2C 01 2C B1'),
};

/** `homey.__` that returns the key plus its tokens, and a flow manager that records triggers. */
export const fakeHomey = () => {
  const triggered: [string, unknown][] = [];
  /** The state passed with each trigger, in the same order as `triggered`. */
  const triggerStates: unknown[] = [];
  const triggerListeners = new Map<string, (args: unknown, state: unknown) => Promise<boolean>>();
  const conditions = new Map<string, (args: unknown) => Promise<boolean>>();
  const actions = new Map<string, (args: unknown) => Promise<unknown>>();
  /** Realtime events (`homey.api.realtime`), in order. */
  const realtime: [string, unknown][] = [];
  /** What `homey.drivers.getDriver(id).getDevices()` returns, per driver id. */
  const devices = new Map<string, unknown[]>();
  /** Autocomplete listeners of widget settings, by `<widget>.<setting>`. */
  const widgetAutocomplete = new Map<string, (query: string) => Promise<unknown>>();
  return {
    realtime,
    devices,
    widgetAutocomplete,
    api: { realtime: async (event: string, data: unknown) => { realtime.push([event, data]); } },
    drivers: { getDriver: (id: string) => ({ getDevices: () => devices.get(id) ?? [] }) },
    dashboards: {
      getWidget: (widget: string) => ({
        registerSettingAutocompleteListener: (setting: string, listener: (query: string) => Promise<unknown>) => {
          widgetAutocomplete.set(`${widget}.${setting}`, listener);
        },
      }),
    },
    triggered,
    triggerStates,
    triggerListeners,
    conditions,
    actions,
    __: (key: string, tokens?: Record<string, unknown>) => (tokens ? `${key} ${JSON.stringify(tokens)}` : key),
    flow: {
      getDeviceTriggerCard: (id: string) => ({
        trigger: async (_device: unknown, tokens?: unknown, state?: unknown) => { triggered.push([id, tokens]); triggerStates.push(state); },
        registerRunListener: (listener: (args: unknown, state: unknown) => Promise<boolean>) => { triggerListeners.set(id, listener); },
      }),
      getConditionCard: (id: string) => ({
        registerRunListener: (listener: (args: unknown) => Promise<boolean>) => { conditions.set(id, listener); },
      }),
      getActionCard: (id: string) => ({
        registerRunListener: (listener: (args: unknown) => Promise<unknown>) => { actions.set(id, listener); },
      }),
    },
  };
};

export type SlaveRequest = { source: number, target: number, primary: number, secondary: number, data: number[] };
/** Answer for a request: the slave's data bytes, `'nak'`, or null for no answer at all. */
export type Slave = (r: SlaveRequest) => number[] | 'nak' | null;

/**
 * A fake eBUS adapter: a TCP server on 127.0.0.1 speaking the enhanced protocol.
 * - `send(symbols)` puts bus symbols on the "bus" (as RECEIVED).
 * - With `slave`, it also plays the arbitration (START → STARTED) and a slave: it echoes every
 *   SEND, and when a master part is complete it sends ACK + the response, like the Renovent.
 * - `arbitration` can make the next START fail (`'lose'`) to test retries.
 */
/** INFO answers recorded live from the adapter on 2026-12-05 (data without the length byte). */
export const LIVE_INFO: Record<number, number[]> = {
  0x00: [0x01, 0x01, 0x6b, 0x09, 0x0b, 0x01, 0x6b, 0x09],
  0x03: [0x00, 0x2f],
  0x05: [0xf0, 0x8b],
  0x06: [0x01, 0x00],
  0x07: [0xcf],
};

export const fakeAdapter = async (options: { slave?: Slave, info?: Record<number, number[]> } = {}) => {
  const info = options.info ?? LIVE_INFO;
  const clients = new Set<net.Socket>();
  let connections = 0;
  const requests: SlaveRequest[] = [];
  let inits = 0;
  const control = { loseNext: 0 };
  const toClient = (socket: net.Socket, events: [number, number][]) =>
    socket.write(Uint8Array.from(events.flatMap(([cmd, data]) => encode(cmd, data))));

  const server = net.createServer((socket) => {
    connections++;
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    socket.on('error', () => {});
    let decoder = initialDecoderState;
    let master: number | null = null;
    let wire: number[] = []; // symbols after QQ

    // Host→adapter uses the same encoding: SEND (0x1) decodes as 'received', START (0x2) as 'started'.
    socket.on('data', (chunk: Buffer) => {
      const [next, events] = decodeBytes(decoder, chunk);
      decoder = next;
      for (const e of events) {
        // Host→adapter INIT (0x0) decodes as 'resetted', INFO (0x3) as 'info'.
        if (e.type === 'resetted') {
          inits++;
          setImmediate(() => toClient(socket, [[AdapterCommand.RESETTED, e.features]]));
          continue;
        }
        if (e.type === 'info') {
          const data = inits > 0 ? info[e.byte] : undefined; // INFO needs INIT with feature bit 0
          if (data) setImmediate(() => toClient(socket, [data.length, ...data].map((b): [number, number] => [AdapterCommand.INFO, b])));
          continue;
        }
        if (e.type === 'started') {
          if (control.loseNext > 0) {
            control.loseNext--;
            setImmediate(() => toClient(socket, [[AdapterCommand.FAILED, 0x10]]));
            continue;
          }
          master = e.master;
          wire = [];
          setImmediate(() => toClient(socket, [[AdapterCommand.STARTED, e.master]]));
        } else if (e.type === 'received' && master !== null) {
          const symbol = e.byte;
          wire.push(symbol);
          const replies: [number, number][] = [[AdapterCommand.RECEIVED, symbol]];
          const progress = wire.length > 3 ? readResponseBlock(wire.slice(3)) : { complete: false as const };
          if ('complete' in progress && progress.complete && options.slave) {
            const request = {
              source: master, target: wire[0], primary: wire[1], secondary: wire[2], data: progress.data,
            };
            requests.push(request);
            const answer = options.slave(request);
            if (answer === 'nak') replies.push([AdapterCommand.RECEIVED, 0xff]);
            else if (answer) {
              const body = [answer.length, ...answer];
              const response = [0x00, ...escape(body), ...escape([crcOfData(body)])];
              replies.push(...response.map((b): [number, number] => [AdapterCommand.RECEIVED, b]));
            }
            master = null; // the rest (our ACK) is only echoed
          }
          setImmediate(() => toClient(socket, replies));
        } else if (e.type === 'received') {
          setImmediate(() => toClient(socket, [[AdapterCommand.RECEIVED, e.byte]]));
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    host: '127.0.0.1',
    port,
    requests,
    control,
    get inits() { return inits; },
    get clients() { return clients.size; },
    get connections() { return connections; },
    send: (symbols: number[]) => clients.forEach((c) => c.write(Uint8Array.from(adapterStream(symbols)))),
    dropClients: () => clients.forEach((c) => c.destroy()),
    close: () => new Promise<void>((resolve) => {
      clients.forEach((c) => c.destroy());
      server.close(() => resolve());
    }),
  };
};

/** A Renovent slave answering 40 22 reads from a table of id → u16 value. */
/**
 * `40 50` values read live on 2026-12-05 (first u16 of the answer): flow per mode, operating time
 * (×5 h), total flow (×1000 m³), and the filter counters just after the filter replacement (with
 * 3 instead of 0 for the used flow, so the test sees the multiplier).
 */
export const LIVE_PARAMETERS: Record<number, number> = {
  0x21: 50, 0x01: 100, 0x02: 200, 0x03: 300, 0x24: 24459, 0x25: 12802, 0x22: 0, 0x23: 3, 0x1c: 432,
};

export const renoventSlave = (values: Record<number, number>, errors: number[] = []): Slave => (r) => {
  if (r.target !== 0x7c || r.primary !== 0x40) return null;
  if (r.secondary === 0xa1) {
    // Fan mode write: the unit takes it over and answers 20 00 (live 2026-12-06).
    values[0x01] = r.data[1];
    return [0x20, 0x00];
  }
  if (r.secondary === 0x90) return [0x03, ...errors, ...Array(17 - errors.length).fill(0)];
  if (r.secondary === 0x50) {
    const v = LIVE_PARAMETERS[r.data[0]];
    return v === undefined ? null : [(v >> 8) & 0xff, v & 0xff, 0, 0, 0x7f, 0xff, 0, 1, 0, 0]; // value, min, max, step, default
  }
  if (r.secondary !== 0x22) return null;
  if (r.data[0] === 0x00) return [...'S1.04.02 0001'].map((c) => c.charCodeAt(0)); // live firmware
  const v = values[r.data[0]];
  return v === undefined ? null : [(v >> 8) & 0xff, v & 0xff];
};

export const waitFor = async (check: () => boolean, timeoutMs = 2_000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};
