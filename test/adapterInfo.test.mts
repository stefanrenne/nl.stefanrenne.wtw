import { describe, expect, it } from 'vitest';
import {
  parseBusVoltage, parseErrorHistory, parseResetInfo, parseTemperature, parseVersion, parseWifiRssi, parseSegment,
} from '../lib/ebus/index.mts';
import { LIVE_INFO, block } from './helpers.mts';

describe('adapter INFO (live answers 2026-12-05)', () => {
  it('parses version, Wi-Fi, bus voltage, temperature and reset info', () => {
    expect(parseVersion(LIVE_INFO[0x00])).toEqual({ version: 1, features: 1, jumpers: 0x0b });
    expect(parseWifiRssi(LIVE_INFO[0x07])).toBe(-49);
    expect(parseBusVoltage(LIVE_INFO[0x05])).toEqual({ max: 24, min: 13.9 });
    expect(parseTemperature(LIVE_INFO[0x03])).toBe(47);
    expect(parseResetInfo(LIVE_INFO[0x06])).toEqual({ cause: 'power-on', restarts: 0 });
  });

  it('returns null for unknown values', () => {
    expect(parseWifiRssi([0x00])).toBeNull();
    expect(parseBusVoltage([0x00, 0x00])).toBeNull();
    expect(parseVersion([])).toBeNull();
  });
});

describe('40 90 error history', () => {
  it('reads the live answer (no errors) and codes after the header byte', () => {
    expect(parseErrorHistory([0x03, ...Array(17).fill(0)])).toEqual([]);
    expect(parseErrorHistory([0x03, 0x0c, 0, 0x12, ...Array(14).fill(0)])).toEqual([0x0c, 0x12]);
    expect(parseErrorHistory([])).toBeNull();
  });

  it('accepts the 18-byte response (more than the 16 the eBUS spec allows)', () => {
    const raw = [...block([0x31, 0x7c, 0x40, 0x90, 0x00]), 0x00, ...block([18, 0x03, ...Array(17).fill(0)]), 0x00];
    expect(parseSegment(raw)).toMatchObject({ ok: true, telegram: { response: { crcOk: true } } });
  });
});
