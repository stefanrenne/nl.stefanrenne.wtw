/**
 * Composes the pure stages into one stream processor:
 *   adapter bytes → enhanced decoder → SYN framer → telegram parser.
 * The only state is the two small reducer states, held in a closure.
 */
import { type AdapterEvent, type DecoderState, decodeBytes, initialDecoderState } from './enhanced.mts';
import { type FramerState, type ParseResult, frameSymbol, initialFramerState, parseSegment } from './telegram.mts';

export type ReceiverEvent =
  | { type: 'telegram', result: ParseResult }
  /** Any adapter event other than a received byte (resetted, started, errors, ...). */
  | { type: 'adapter', event: Exclude<AdapterEvent, { type: 'received' }> };

export type ReceiverState = { decoder: DecoderState, framer: FramerState };
export const initialReceiverState: ReceiverState = { decoder: initialDecoderState, framer: initialFramerState };

/**
 * Pure: process one chunk of adapter bytes. Returns the receiver events and, for an active
 * master, every decoded adapter event in order (received bytes included).
 */
export const receive = (
  state: ReceiverState,
  chunk: Iterable<number>,
): [ReceiverState, ReceiverEvent[], AdapterEvent[]] => {
  const [decoder, adapterEvents] = decodeBytes(state.decoder, chunk);
  let framer = state.framer;
  const out: ReceiverEvent[] = [];
  const push = (symbol: number) => {
    const [next, segment] = frameSymbol(framer, symbol);
    framer = next;
    if (segment) out.push({ type: 'telegram', result: parseSegment(segment) });
  };
  for (const event of adapterEvents) {
    if (event.type === 'received') {
      push(event.byte);
      continue;
    }
    // The adapter never echoes the address byte of an arbitration started by the host. It is on
    // the bus though: as the first byte of our telegram (STARTED) or the winner's (FAILED).
    if (event.type === 'started' || event.type === 'failed') push(event.master);
    out.push({ type: 'adapter', event });
  }
  return [{ decoder, framer }, out, adapterEvents];
};

/** Stateful convenience wrapper for event-driven callers (socket 'data' handlers). */
export const createReceiver = (
  onEvent: (e: ReceiverEvent) => void,
  onAdapterEvent?: (e: AdapterEvent) => void,
) => {
  let state = initialReceiverState;
  return {
    push(chunk: Uint8Array) {
      const [next, events, adapterEvents] = receive(state, chunk);
      state = next;
      if (onAdapterEvent) adapterEvents.forEach(onAdapterEvent);
      events.forEach(onEvent);
    },
    /** Drop partial state, e.g. after a reconnect. */
    reset() { state = initialReceiverState; },
  };
};
