/**
 * ebusd "enhanced protocol" between client and adapter.
 * https://github.com/john30/ebusd/blob/master/docs/enhanced_proto.md
 *
 * A received bus byte < 0x80 may be sent raw. Everything else is two bytes:
 *   byte1 = 0b11cc_ccdd  (0xC0 | cmd << 2 | data >> 6)
 *   byte2 = 0b10dd_dddd  (0x80 | data & 0x3F)
 */

export const HostCommand = {
  INIT: 0x0,
  SEND: 0x1,
  START: 0x2,
  INFO: 0x3,
} as const;

export const AdapterCommand = {
  RESETTED: 0x0,
  RECEIVED: 0x1,
  STARTED: 0x2,
  INFO: 0x3,
  FAILED: 0xa,
  ERROR_EBUS: 0xb,
  ERROR_HOST: 0xc,
} as const;

export type AdapterEvent =
  | { type: 'resetted', features: number }
  | { type: 'received', byte: number }
  | { type: 'started', master: number }
  | { type: 'info', byte: number }
  | { type: 'failed', master: number }
  | { type: 'error-ebus', code: number }
  | { type: 'error-host', code: number }
  | { type: 'unknown', command: number, data: number }
  /** Protocol violation in the stream from the adapter (not a bus error). */
  | { type: 'framing-error', reason: string, bytes: number[] };

export const encode = (command: number, data: number): [number, number] => [
  0xc0 | ((command & 0x0f) << 2) | ((data & 0xff) >> 6),
  0x80 | (data & 0x3f),
];

const toEvent = (command: number, data: number): AdapterEvent => {
  switch (command) {
    case AdapterCommand.RESETTED: return { type: 'resetted', features: data };
    case AdapterCommand.RECEIVED: return { type: 'received', byte: data };
    case AdapterCommand.STARTED: return { type: 'started', master: data };
    case AdapterCommand.INFO: return { type: 'info', byte: data };
    case AdapterCommand.FAILED: return { type: 'failed', master: data };
    case AdapterCommand.ERROR_EBUS: return { type: 'error-ebus', code: data };
    case AdapterCommand.ERROR_HOST: return { type: 'error-host', code: data };
    default: return { type: 'unknown', command, data };
  }
};

/** Decoder state: the pending first byte of a two-byte sequence, if any. */
export type DecoderState = { readonly pending: number | null };
export const initialDecoderState: DecoderState = { pending: null };

/**
 * Pure step function: feed one byte, get the new state and the events it completes
 * (usually zero or one; two when a dangling first byte is followed by a new symbol).
 */
export const decodeByte = (state: DecoderState, byte: number): [DecoderState, AdapterEvent[]] => {
  const { pending } = state;
  const isByte1 = (byte & 0xc0) === 0xc0;
  const isByte2 = (byte & 0xc0) === 0x80;

  if (pending !== null) {
    if (isByte2) {
      const command = (pending >> 2) & 0x0f;
      const data = ((pending & 0x03) << 6) | (byte & 0x3f);
      return [initialDecoderState, [toEvent(command, data)]];
    }
    // The second byte never came: report it and interpret this byte afresh.
    const [next, events] = decodeByte(initialDecoderState, byte);
    return [next, [{ type: 'framing-error', reason: 'missing second byte', bytes: [pending] }, ...events]];
  }
  if (byte < 0x80) return [initialDecoderState, [{ type: 'received', byte }]];
  if (isByte1) return [{ pending: byte }, []];
  return [initialDecoderState, [{ type: 'framing-error', reason: 'second byte without first', bytes: [byte] }]];
};

/** Decode a chunk, threading the state. Returns all events in order. */
export const decodeBytes = (
  state: DecoderState,
  bytes: Iterable<number>,
): [DecoderState, AdapterEvent[]] =>
  Array.from(bytes).reduce<[DecoderState, AdapterEvent[]]>(
    ([s, acc], byte) => {
      const [next, events] = decodeByte(s, byte);
      return [next, events.length ? acc.concat(events) : acc];
    },
    [state, []],
  );
