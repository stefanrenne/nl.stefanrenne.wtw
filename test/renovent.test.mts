import { describe, expect, it } from 'vitest';
import { decodeTelegram, describeDecoded, parseSegment } from '../lib/ebus/index.mts';
import { OBSERVED, block } from './helpers.mts';

const decode = (raw: number[]) => {
  const r = parseSegment(raw);
  if (!r.ok) throw new Error(r.reason);
  return decodeTelegram(r.telegram);
};

describe('Renovent messages', () => {
  it('decodes the 40A0 flows telegram', () => {
    expect(decode(OBSERVED.stand1)).toEqual({ name: 'Flows', values: { supply: '50 m³/h', exhaust: '50 m³/h' } });
    expect(describeDecoded(decode(OBSERVED.stand3)!)).toBe('Flows supply=300 m³/h exhaust=300 m³/h');
  });

  it('decodes 4022 status responses (big-endian, signed temperatures)', () => {
    const read = (id: number, response: number[]) =>
      decode([...block([0x31, 0x7c, 0x40, 0x22, 0x01, id]), 0x00, ...block([response.length, ...response]), 0x00]);
    expect(read(0x08, [0xff, 0x9c])).toEqual({ name: 'OutsideTemperature', values: { value: '-10 °C' } });
    expect(read(0x07, [0x00, 0xd7])).toEqual({ name: 'InsideTemperature', values: { value: '21.5 °C' } });
    expect(read(0x01, [0x00, 0x03])).toEqual({ name: 'FanMode', values: { value: 'high' } });
    expect(read(0x0e, [0x00, 0x04])).toEqual({ name: 'BypassStatus', values: { value: 'closed' } });
    expect(read(0x18, [0x00, 0x01])).toEqual({ name: 'FilterNotification', values: { value: 'dirty' } });
  });

  it('returns null for unknown messages', () => {
    expect(decode(block([0x77, 0xfe, 0x07, 0x00, 0x00]))).toBeNull();
  });
});

describe('fanModeWrite (40 A1)', () => {
  it('encodes the modes as 32-bit big-endian per the ebusd configs', async () => {
    const { fanModeWrite } = await import('../lib/ebus/index.mts');
    expect(fanModeWrite(0)).toEqual({ primary: 0x40, secondary: 0xa1, data: [0, 0, 0, 0] });
    expect(fanModeWrite(1).data).toEqual([0, 1, 0, 1]);
    expect(fanModeWrite(2).data).toEqual([0, 2, 0, 2]);
    expect(fanModeWrite(3).data).toEqual([0, 3, 0, 3]);
    expect(() => fanModeWrite(4 as 0)).toThrow(/can't be set/);
  });
});
