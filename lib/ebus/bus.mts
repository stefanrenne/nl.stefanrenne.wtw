/**
 * An eBUS participant: one adapter connection, the passive receiver for everything on the bus,
 * and an active master that runs queued requests one at a time (master.mts) with timeouts and
 * retries.
 */
import {
  type Connection, type ConnectionOptions, type ConnectionStatus, connect as defaultConnect,
} from './connection.mts';
import type { AdapterEvent } from './enhanced.mts';
import { hex } from './escape.mts';
import { type Request, type TxResult, type TxState, startTransaction, stepTransaction } from './master.mts';
import { type ReceiverEvent, createReceiver } from './receiver.mts';
import { isMasterAddress } from './telegram.mts';

export const DEFAULT_MASTER = 0x31;

export type BusOptions = {
  host: string,
  port: number,
  /** Our master address. Default 0x31; never 0x77 (the Renovent). */
  master?: number,
  onEvent?: (event: ReceiverEvent) => void,
  onStatus?: (status: ConnectionStatus) => void,
  /** Max time from START to STARTED/FAILED (waits for a SYN). Default 1 s. */
  arbitrationTimeoutMs?: number,
  /** Max silence in any later phase of a transaction. Default 300 ms. */
  stepTimeoutMs?: number,
  /** Extra attempts for a retryable failure (lost arbitration, timeout, collision). Default 2. */
  retries?: number,
  connect?: (options: ConnectionOptions) => Connection,
};

export type ReadRequest = Omit<Request, 'source'>;

export type Bus = {
  /** Queue a master-slave request; resolves with the slave's data or a failure. Never rejects. */
  request(r: ReadRequest): Promise<TxResult>,
  close(): void,
  readonly connected: boolean,
};

type Pending = { request: Request, resolve: (r: TxResult) => void, attempt: number };

export const createBus = (o: BusOptions): Bus => {
  const master = o.master ?? DEFAULT_MASTER;
  if (!isMasterAddress(master)) throw new Error(`${hex(master)} is not a master address`);
  if (master === 0x77) throw new Error('0x77 is the Renovent; use another master address');
  const arbitrationTimeoutMs = o.arbitrationTimeoutMs ?? 1_000;
  const stepTimeoutMs = o.stepTimeoutMs ?? 300;
  const retries = o.retries ?? 2;

  const queue: Pending[] = [];
  let current: (Pending & { state: TxState, timer: NodeJS.Timeout | null }) | null = null;
  let closed = false;

  const write = (bytes: number[]) => { if (bytes.length) connection.write(bytes); };

  const armTimer = () => {
    if (!current) return;
    if (current.timer) clearTimeout(current.timer);
    const ms = current.state.phase === 'arbitrating' ? arbitrationTimeoutMs : stepTimeoutMs;
    const phase = current.state.phase;
    current.timer = setTimeout(() => finish({ ok: false, error: `timeout in ${phase}`, retryable: true }), ms);
  };

  const finish = (result: TxResult) => {
    if (!current) return;
    const tx = current;
    if (tx.timer) clearTimeout(tx.timer);
    current = null;
    if (!result.ok && result.retryable && tx.attempt < retries && connection.connected && !closed) {
      queue.unshift({ request: tx.request, resolve: tx.resolve, attempt: tx.attempt + 1 });
    } else {
      tx.resolve(result);
    }
    // Give the bus a moment (and other masters a chance) before the next arbitration.
    setTimeout(next, 0);
  };

  const next = () => {
    if (current || closed || !connection.connected) return;
    const pending = queue.shift();
    if (!pending) return;
    const step = startTransaction(pending.request);
    current = { ...pending, state: step.state, timer: null };
    write(step.send);
    armTimer();
  };

  const onAdapterEvent = (event: AdapterEvent) => {
    if (!current) return;
    const step = stepTransaction(current.request, current.state, event);
    write(step.send);
    if (step.done) { finish(step.done); return; }
    if (step.state !== current.state) {
      current.state = step.state;
      armTimer();
    }
  };

  const receiver = createReceiver((e) => o.onEvent?.(e), onAdapterEvent);

  const connection = (o.connect ?? defaultConnect)({
    host: o.host,
    port: o.port,
    onData: (chunk) => receiver.push(chunk),
    onStatus: (status) => {
      if (status.state !== 'connected') {
        receiver.reset();
        if (current) finish({ ok: false, error: `connection lost (${status.state})`, retryable: false });
      }
      o.onStatus?.(status);
      if (status.state === 'connected') next();
    },
  });

  return {
    request: (r) => new Promise((resolve) => {
      if (closed) { resolve({ ok: false, error: 'bus closed', retryable: false }); return; }
      queue.push({ request: { ...r, source: master }, resolve, attempt: 0 });
      next();
    }),
    close() {
      closed = true;
      if (current) finish({ ok: false, error: 'bus closed', retryable: false });
      queue.splice(0).forEach((p) => p.resolve({ ok: false, error: 'bus closed', retryable: false }));
      connection.close();
    },
    get connected() { return connection.connected; },
  };
};
