/**
 * Message definitions for the Brink Renovent Excellent 400 (slave 0x7C, master 0x77).
 *
 * Source: https://github.com/dstrigl/ebusd-config-brink-renovent-excellent-300,
 * file 7c.renovent-excellent-400-english.csv. ebusd type UIR/SIR = unsigned/signed
 * 16-bit big-endian ("reversed").
 *
 * Read-only for now: this module only decodes. Writes (4080 = installer parameters,
 * 40A1 = fan mode) are deliberately absent.
 */
import { hexs } from './escape.mts';
import type { Telegram } from './telegram.mts';

export const RENOVENT_MASTER = 0x77;
export const RENOVENT_SLAVE = 0x7c;

const u16 = (d: readonly number[], i = 0): number | undefined =>
  d.length >= i + 2 ? (d[i] << 8) | d[i + 1] : undefined;
const s16 = (d: readonly number[], i = 0): number | undefined => {
  const v = u16(d, i);
  return v === undefined ? undefined : (v & 0x8000 ? v - 0x10000 : v);
};

type Value = number | string | undefined;
type Field = { name: string, unit?: string, decode: (d: readonly number[]) => Value };

const enumOf = (labels: Record<number, string>) => (d: readonly number[]): Value => {
  const v = u16(d);
  return v === undefined ? undefined : (labels[v] ?? `unknown(${v})`);
};
const scaled = (divider: number) => (d: readonly number[]): Value => {
  const v = s16(d);
  return v === undefined ? undefined : v / divider;
};
const plain = (d: readonly number[]): Value => u16(d);

export const FAN_MODES: Record<number, string> = { 0: 'holiday', 1: 'reduced', 2: 'normal', 3: 'high', 4: 'auto' };
export const BYPASS_STATUS: Record<number, string> = {
  0: 'initializing', 1: 'opening', 2: 'closing', 3: 'open', 4: 'closed', 5: 'error', 6: 'calibrating', 255: 'error',
};

/** 40 22 <id>: current state and sensors. Response is a big-endian 16-bit value. */
export const STATUS_FIELDS: Record<number, Field> = {
  0x01: { name: 'FanMode', decode: enumOf(FAN_MODES) },
  0x02: { name: 'InletFanSpeed', unit: 'rpm', decode: plain },
  0x03: { name: 'ExhaustFanSpeed', unit: 'rpm', decode: plain },
  0x06: { name: 'SwitchPosition', decode: plain },
  0x07: { name: 'InsideTemperature', unit: '°C', decode: scaled(10) },
  0x08: { name: 'OutsideTemperature', unit: '°C', decode: scaled(10) },
  0x09: { name: 'InletFlowSetting', unit: 'm³/h', decode: plain },
  0x0a: { name: 'ExhaustFlowSetting', unit: 'm³/h', decode: plain },
  0x0b: { name: 'ActualInletFlow', unit: 'm³/h', decode: plain },
  0x0c: { name: 'ActualExhaustFlow', unit: 'm³/h', decode: plain },
  0x0e: { name: 'BypassStatus', decode: enumOf(BYPASS_STATUS) },
  0x0f: { name: 'PreheaterStatus', decode: enumOf({ 0: 'initializing', 1: 'off', 2: 'on' }) },
  0x10: { name: 'PreheaterPower', unit: '%', decode: plain },
  0x11: { name: 'FanStatus', decode: plain },
  0x14: { name: 'InletPressure', unit: 'Pa', decode: scaled(10) },
  0x15: { name: 'ExhaustPressure', unit: 'Pa', decode: scaled(10) },
  0x16: { name: 'FrostStatus', decode: plain },
  0x18: { name: 'FilterNotification', decode: enumOf({ 0: 'clean', 1: 'dirty' }) },
};

export type Decoded = { name: string, values: Record<string, Value> };

const format = (v: Value, unit?: string): string =>
  v === undefined ? '?' : unit ? `${v} ${unit}` : String(v);

/** Best-effort decoding of a parsed telegram into named values. */
export const decodeTelegram = (t: Telegram): Decoded | null => {
  const pbsb = (t.primary << 8) | t.secondary;
  const d = t.master.data;

  if (pbsb === 0x40a0 && d.length === 4) {
    // Periodic "flows" telegram from the Renovent to cascade addresses; nobody ACKs it.
    return { name: 'Flows', values: { supply: format(u16(d, 0), 'm³/h'), exhaust: format(u16(d, 2), 'm³/h') } };
  }
  if (pbsb === 0x4022 && d.length >= 1) {
    const field = STATUS_FIELDS[d[0]];
    const name = field?.name ?? `Status[${hexs([d[0]])}]`;
    if (!t.response) return { name: `${name}?`, values: {} };
    const value = field ? field.decode(t.response.data) : u16(t.response.data);
    return { name, values: { value: format(value, field?.unit) } };
  }
  if (pbsb === 0x40a1 && d.length === 4) {
    return { name: 'FanMode:write', values: { mode: FAN_MODES[u16(d, 0) ?? -1] ?? hexs(d) } };
  }
  return null;
};

export const describeDecoded = (x: Decoded): string =>
  `${x.name} ${Object.entries(x.values).map(([k, v]) => `${k}=${v ?? '?'}`).join(' ')}`.trim();

export type Flows = { supply: number, exhaust: number };

/**
 * The actual supply/exhaust flow from the Renovent's periodic `40 A0` telegram
 * (every ~5 s), or null for any other telegram or a corrupt one.
 */
export const flowsFromTelegram = (t: Telegram): Flows | null => {
  const d = t.master.data;
  if (t.source !== RENOVENT_MASTER || t.primary !== 0x40 || t.secondary !== 0xa0) return null;
  if (!t.master.crcOk || d.length !== 4) return null;
  return { supply: (d[0] << 8) | d[1], exhaust: (d[2] << 8) | d[3] };
};

/**
 * `40 90` (ErrorHistory): 18 bytes. Live with no error: `03` followed by 17 zero bytes, the same
 * as the Renovent 300 notes ("no error, no filter message"). Taken as: a header byte, then error
 * codes, 0 = empty slot. Not yet confirmed with a real error.
 */
export const parseErrorHistory = (d: readonly number[]): number[] | null =>
  d.length >= 2 ? d.slice(1).filter((b) => b !== 0) : null;

/** Fan modes that can be set with `40 A1` (4 = auto can only be read). */
export type SettableFanMode = 0 | 1 | 2 | 3;

/**
 * `40 A1` (FanMode, write, ULR = 32-bit big-endian): `0x00000000` absent, `0x000N000N` mode N.
 * Per the pvyleta config the unit treats it as temporary and returns after a few minutes.
 * Writing needs the maintainer's approval (CLAUDE.md "Safety").
 */
export const fanModeWrite = (mode: SettableFanMode): { primary: number, secondary: number, data: number[] } => {
  if (![0, 1, 2, 3].includes(mode)) throw new Error(`fan mode ${mode} can't be set`);
  return { primary: 0x40, secondary: 0xa1, data: mode === 0 ? [0, 0, 0, 0] : [0, mode, 0, mode] };
};
