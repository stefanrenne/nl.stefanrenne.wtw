/**
 * eBUS CRC-8, polynomial 0x9B, initial value 0.
 *
 * Per the eBUS spec the CRC covers the symbols as they travel on the wire, so
 * an escaped byte (0xA9 → A9 00, 0xAA → A9 01) contributes both wire symbols.
 * `crcOfData` takes unescaped bytes and escapes them first.
 */
import { escape } from './escape.mts';

const step = (crc: number, byte: number): number => {
  let x = crc;
  for (let i = 0; i < 8; i++) {
    x = (x & 0x80) ? ((x << 1) ^ 0x9b) & 0xff : (x << 1) & 0xff;
  }
  return x ^ byte;
};

/** CRC over symbols exactly as given (already escaped wire symbols). */
export const crcOfWire = (symbols: Iterable<number>): number =>
  Array.from(symbols).reduce(step, 0);

/** CRC over unescaped data bytes, as they would be sent on the wire. */
export const crcOfData = (bytes: Iterable<number>): number =>
  crcOfWire(escape(Array.from(bytes)));
