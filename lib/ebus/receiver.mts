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

/** Pure: process one chunk of adapter bytes. */
export const receive = (state: ReceiverState, chunk: Iterable<number>): [ReceiverState, ReceiverEvent[]] => {
  const [decoder, adapterEvents] = decodeBytes(state.decoder, chunk);
  let framer = state.framer;
  const out: ReceiverEvent[] = [];
  for (const event of adapterEvents) {
    if (event.type !== 'received') {
      out.push({ type: 'adapter', event });
      continue;
    }
    const [next, segment] = frameSymbol(framer, event.byte);
    framer = next;
    if (segment) out.push({ type: 'telegram', result: parseSegment(segment) });
  }
  return [{ decoder, framer }, out];
};

/** Stateful convenience wrapper for event-driven callers (socket 'data' handlers). */
export const createReceiver = (onEvent: (e: ReceiverEvent) => void) => {
  let state = initialReceiverState;
  return {
    push(chunk: Uint8Array) {
      const [next, events] = receive(state, chunk);
      state = next;
      events.forEach(onEvent);
    },
    /** Drop partial state, e.g. after a reconnect. */
    reset() { state = initialReceiverState; },
  };
};
