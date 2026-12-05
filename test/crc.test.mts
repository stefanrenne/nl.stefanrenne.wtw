import { describe, expect, it } from 'vitest';
import { crcOfData, crcOfWire } from '../lib/ebus/index.mts';
import { OBSERVED } from './helpers.mts';

describe('crc', () => {
  it('matches the CRC of real Renovent telegrams', () => {
    expect(crcOfWire(OBSERVED.stand1.slice(0, -1))).toBe(0xe3);
    expect(crcOfWire(OBSERVED.stand3.slice(0, -1))).toBe(0xb1);
  });

  it('is 0 for no input', () => {
    expect(crcOfWire([])).toBe(0);
  });

  it('crcOfData equals crcOfWire when nothing needs escaping', () => {
    const data = OBSERVED.stand1.slice(0, -1);
    expect(crcOfData(data)).toBe(crcOfWire(data));
  });

  // Per the eBUS spec and ebusd, the CRC covers the escaped wire symbols.
  // Not yet confirmed against a live telegram that contains A9/AA.
  it('covers both wire symbols of an escaped byte', () => {
    expect(crcOfData([0x10, 0xa9])).toBe(crcOfWire([0x10, 0xa9, 0x00]));
    expect(crcOfData([0x10, 0xaa])).toBe(crcOfWire([0x10, 0xa9, 0x01]));
    expect(crcOfData([0x10, 0xa9])).not.toBe(crcOfWire([0x10, 0xa9]));
  });
});
