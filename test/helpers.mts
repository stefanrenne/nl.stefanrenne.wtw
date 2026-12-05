import { AdapterCommand, SYN, crcOfData, encode, escape } from '../lib/ebus/index.mts';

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
