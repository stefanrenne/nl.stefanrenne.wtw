/**
 * One master-slave transaction as a pure state machine over adapter events.
 *
 *   START QQ → STARTED QQ (our address is on the bus; the adapter does not echo it)
 *   → send ZZ PB SB NN data CRC (escaped), check every echo
 *   → slave ACK (on NAK: repeat once)
 *   → slave NN data CRC (on bad CRC: NAK once, slave repeats)
 *   → we send ACK. No SYN: see below.
 *
 * The adapter takes one SEND at a time and drops anything sent before the previous byte's echo,
 * so every symbol is sent after the echo of the one before (measured: ~7–10 ms per symbol over
 * Wi-Fi; the bus allows ~41 ms of silence before the SYN generator ends the telegram).
 *
 * Over Wi-Fi our ACK reaches the bus ~5–15 ms after the slave's CRC. The Renovent treats that as
 * missing and repeats its response once; a SYN from us would collide with that repeat. The data is
 * already in and CRC-checked, so we stop after our ACK and the Renovent's SYN generator closes the
 * telegram.
 *
 * `stepTransaction` returns the adapter bytes to write and, at the end, the result. Timeouts are
 * the caller's job (bus.mts).
 */
import { crcOfData } from './crc.mts';
import { type AdapterEvent, HostCommand, encode } from './enhanced.mts';
import { SYN, escape, hex } from './escape.mts';
import { ACK, NAK, readResponseBlock } from './telegram.mts';

export type Request = { source: number, target: number, primary: number, secondary: number, data: number[] };

export type TxResult =
  | { ok: true, data: number[] }
  | { ok: false, error: string, retryable: boolean };

export type TxState =
  | { phase: 'arbitrating' }
  | { phase: 'sending', expect: number[], repeated: boolean }
  | { phase: 'ack', repeated: boolean }
  | { phase: 'response', raw: number[], nakSent: boolean }
  | { phase: 'nak-echo' }
  /** Our ACK is out; its echo completes the transaction. */
  | { phase: 'closing', data: number[] };

export type TxStep = { state: TxState, send: number[], done?: TxResult };


/**
 * Host bytes for bus symbols, always as SEND pairs: this adapter ignores the raw short form the
 * spec allows for bytes < 0x80.
 */
export const hostBytes = (symbols: readonly number[]): number[] =>
  symbols.flatMap((b) => encode(HostCommand.SEND, b));

/** The wire symbols we send after winning arbitration (everything except QQ), escaped, with CRC. */
export const masterWire = (r: Request): number[] => {
  const body = [r.target, r.primary, r.secondary, r.data.length, ...r.data];
  return [...escape(body), ...escape([crcOfData([r.source, ...body])])];
};

export const startTransaction = (r: Request): TxStep => ({
  state: { phase: 'arbitrating' },
  send: encode(HostCommand.START, r.source),
});

const fail = (state: TxState, error: string, retryable = true, send: number[] = []): TxStep =>
  ({ state, send, done: { ok: false, error, retryable } });

export const stepTransaction = (r: Request, state: TxState, event: AdapterEvent): TxStep => {
  const idle: TxStep = { state, send: [] };

  if (event.type === 'error-ebus') return fail(state, `eBUS error 0x${hex(event.code)} in ${state.phase}`);
  if (event.type === 'error-host') return fail(state, `host error 0x${hex(event.code)} in ${state.phase}`);
  if (event.type === 'resetted') return fail(state, 'adapter reset');

  switch (state.phase) {
    case 'arbitrating': {
      if (event.type === 'failed') return fail(state, `arbitration lost to ${hex(event.master)}`);
      if (event.type !== 'started') return idle; // other traffic before our turn
      if (event.master !== r.source) return fail(state, `started with unexpected master ${hex(event.master)}`);
      const wire = masterWire(r);
      return { state: { phase: 'sending', expect: wire, repeated: false }, send: hostBytes([wire[0]]) };
    }
    case 'sending': {
      if (event.type !== 'received') return idle;
      const [expected, ...rest] = state.expect;
      if (event.byte !== expected) return fail(state, `collision: sent ${hex(expected)}, read ${hex(event.byte)}`);
      return rest.length
        ? { state: { ...state, expect: rest }, send: hostBytes([rest[0]]) }
        : { state: { phase: 'ack', repeated: state.repeated }, send: [] };
    }
    case 'ack': {
      if (event.type !== 'received') return idle;
      if (event.byte === ACK) return { state: { phase: 'response', raw: [], nakSent: false }, send: [] };
      if (event.byte === NAK && !state.repeated) {
        const wire = masterWire(r);
        return { state: { phase: 'sending', expect: wire, repeated: true }, send: hostBytes([wire[0]]) };
      }
      if (event.byte === NAK) return fail(state, 'slave sent NAK twice');
      if (event.byte === SYN) return fail(state, 'no answer from slave (SYN)', true);
      return fail(state, `expected ACK, read ${hex(event.byte)}`);
    }
    case 'response': {
      if (event.type !== 'received') return idle;
      if (event.byte === SYN) return fail(state, 'response cut off by SYN');
      const raw = [...state.raw, event.byte];
      const progress = readResponseBlock(raw);
      if ('error' in progress) return fail(state, `bad response: ${progress.error}`);
      if (!progress.complete) return { state: { ...state, raw }, send: [] };
      if (progress.crcOk) return { state: { phase: 'closing', data: progress.data }, send: hostBytes([ACK]) };
      // Leave the bus to the SYN generator rather than queueing a second byte.
      if (state.nakSent) return fail(state, 'response CRC wrong twice', true, hostBytes([NAK]));
      return { state: { phase: 'nak-echo' }, send: hostBytes([NAK]) };
    }
    case 'nak-echo': {
      if (event.type !== 'received') return idle;
      if (event.byte !== NAK) return fail(state, `collision on NAK, read ${hex(event.byte)}`);
      return { state: { phase: 'response', raw: [], nakSent: true }, send: [] };
    }
    case 'closing': {
      if (event.type !== 'received') return idle;
      if (event.byte !== ACK) return fail(state, `collision on ACK, read ${hex(event.byte)}`);
      return { state, send: [], done: { ok: true, data: state.data } };
    }
  }
};
