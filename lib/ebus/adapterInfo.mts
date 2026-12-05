/**
 * Parsing the adapter's own INFO answers (enhanced protocol, docs/enhanced_proto.md in ebusd).
 * Pure. The data is what `Bus.info()` returns: the bytes after the length byte.
 */

export const InfoId = {
  VERSION: 0x00,
  HW_ID: 0x01,
  HW_CONFIG: 0x02,
  HW_TEMPERATURE: 0x03,
  SUPPLY_VOLTAGE: 0x04,
  BUS_VOLTAGE: 0x05,
  RESET_INFO: 0x06,
  WIFI: 0x07,
} as const;

const RESET_CAUSES: Record<number, string> = {
  1: 'power-on', 2: 'brown-out', 3: 'watchdog', 4: 'clear', 5: 'reset', 6: 'stack', 7: 'memory',
};

const signed8 = (b: number) => (b & 0x80 ? b - 0x100 : b);

/** `version.features` plus the jumpers byte when present. */
export const parseVersion = (d: readonly number[]) =>
  d.length >= 2 ? { version: d[0], features: d[1], jumpers: d.length >= 5 ? d[4] : null } : null;

/** Wi-Fi signal strength in dBm, or null when unknown (0). */
export const parseWifiRssi = (d: readonly number[]) => (d.length >= 1 && d[0] !== 0 ? signed8(d[0]) : null);

/** eBUS voltage range in volts (the adapter reports tenths), or null when unknown (0). */
export const parseBusVoltage = (d: readonly number[]) =>
  d.length >= 2 && (d[0] || d[1]) ? { max: d[0] / 10, min: d[1] / 10 } : null;

export const parseResetInfo = (d: readonly number[]) =>
  d.length >= 2 ? { cause: RESET_CAUSES[d[0]] ?? `unknown(${d[0]})`, restarts: d[1] } : null;

export const parseTemperature = (d: readonly number[]) => (d.length >= 2 ? signed8(d[0]) * 256 + d[1] : null);
