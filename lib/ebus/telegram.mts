/**
 * Splits the received bus symbol stream on SYN and parses each segment into a
 * telegram. Everything here is pure; the stream state is threaded explicitly.
 *
 * Segment layout (wire symbols, escaped):
 *   QQ ZZ PB SB NN D1..Dn CRC                      broadcast (ZZ = FE)
 *   QQ ZZ PB SB NN D1..Dn CRC ACK                  master-master
 *   QQ ZZ PB SB NN D1..Dn CRC ACK NN D1..Dn CRC ACK master-slave
 * A NAK (FF) makes the sender repeat its part once, inside the same segment.
 */
import { crcOfWire } from './crc.mts';
import { ESC, SYN, hexs } from './escape.mts';

export const BROADCAST = 0xfe;
export const ACK = 0x00;
export const NAK = 0xff;
/**
 * Upper bound for NN. The eBUS spec says 16, but the Renovent answers `40 90` with 18 data bytes,
 * so this is only a sanity limit.
 */
export const MAX_NN = 32;

const MASTER_NIBBLES = new Set([0x0, 0x1, 0x3, 0x7, 0xf]);
export const isMasterAddress = (a: number): boolean =>
  MASTER_NIBBLES.has(a >> 4) && MASTER_NIBBLES.has(a & 0x0f);
/** The slave address that belongs to a master: QQ + 5 (0x77 → 0x7C). */
export const slaveOf = (master: number): number => (master + 5) & 0xff;

// ---------------------------------------------------------------------------
// Framing on SYN

/**
 * Framer state. Until the first SYN is seen the position in the stream is unknown
 * (we may have connected mid-telegram), so symbols are discarded.
 */
export type FramerState = { readonly synced: boolean, readonly symbols: readonly number[] };
export const initialFramerState: FramerState = { synced: false, symbols: [] };

/** Feed one received symbol. Returns a completed segment when a SYN closes one. */
export const frameSymbol = (state: FramerState, symbol: number): [FramerState, number[] | null] => {
  if (symbol === SYN) return [{ synced: true, symbols: [] }, state.synced && state.symbols.length ? [...state.symbols] : null];
  return state.synced ? [{ synced: true, symbols: [...state.symbols, symbol] }, null] : [state, null];
};

// ---------------------------------------------------------------------------
// Parsing a segment

export type TelegramKind = 'broadcast' | 'master-master' | 'master-slave';
/** `none`: the segment ended where an ACK/NAK was expected (nobody answered). */
export type Ack = 'ack' | 'nak' | 'none';

export type Part = {
  /** Unescaped data bytes (without NN and CRC). */
  data: number[],
  crc: number,
  crcOk: boolean,
  /** ACK/NAK the other side sent for this part (always `none` for a broadcast). */
  ack: Ack,
};

export type Telegram = {
  kind: TelegramKind,
  source: number,
  target: number,
  primary: number,
  secondary: number,
  /** The master part as finally accepted (or the last attempt). */
  master: Part,
  /** Slave response, when ZZ is a slave and the slave answered. */
  response?: Part,
  /** Number of NAK-triggered repeats seen in the segment. */
  repeats: number,
  /** The segment as received on the wire (escaped), for logging. */
  raw: number[],
};

export type ParseResult =
  | { ok: true, telegram: Telegram }
  | { ok: false, reason: string, raw: number[] };

/** One logical byte plus the wire symbols it was sent as (1, or 2 when escaped). */
type Token = { value: number, wire: number[] };

const tokenize = (symbols: readonly number[]): Token[] | string => {
  const tokens: Token[] = [];
  for (let i = 0; i < symbols.length; i++) {
    const s = symbols[i];
    if (s !== ESC) {
      tokens.push({ value: s, wire: [s] });
      continue;
    }
    const next = symbols[i + 1];
    if (next !== 0x00 && next !== 0x01) return `invalid escape at symbol ${i}`;
    tokens.push({ value: next === 0x00 ? ESC : SYN, wire: [ESC, next] });
    i++;
  }
  return tokens;
};

type Cursor = { tokens: Token[], pos: number };

/** Reads `NN data CRC` (preceded by `header` tokens that are part of the CRC). */
const readBlock = (c: Cursor, headerLength: number):
  { data: number[], crc: number, crcOk: boolean } | string => {
  const start = c.pos;
  const nnIndex = start + headerLength;
  if (nnIndex >= c.tokens.length) return 'truncated before NN';
  const nn = c.tokens[nnIndex].value;
  const crcIndex = nnIndex + 1 + nn;
  if (nn > MAX_NN) return `NN ${nn} > ${MAX_NN}`;
  if (crcIndex >= c.tokens.length) return `truncated: NN=${nn}, have ${c.tokens.length - nnIndex - 1} bytes after NN`;
  const covered = c.tokens.slice(start, crcIndex);
  const crc = c.tokens[crcIndex].value;
  c.pos = crcIndex + 1;
  return {
    data: c.tokens.slice(nnIndex + 1, crcIndex).map((t) => t.value),
    crc,
    crcOk: crcOfWire(covered.flatMap((t) => t.wire)) === crc,
  };
};

const readAck = (c: Cursor): Ack | string => {
  if (c.pos >= c.tokens.length) return 'none';
  const v = c.tokens[c.pos++].value;
  if (v === ACK) return 'ack';
  if (v === NAK) return 'nak';
  return `expected ACK/NAK, got ${hexs([v])}`;
};

/** Read a part; on NAK, read the single allowed repeat. */
const readPartWithRepeat = (c: Cursor, headerLength: number, expectAck: boolean):
  { part: Part, repeats: number } | string => {
  let repeats = 0;
  for (;;) {
    const block = readBlock(c, headerLength);
    if (typeof block === 'string') return block;
    const ack = expectAck ? readAck(c) : 'none';
    if (ack !== 'none' && ack !== 'ack' && ack !== 'nak') return ack;
    const part: Part = { ...block, ack };
    if (ack !== 'nak' || repeats >= 1 || c.pos >= c.tokens.length) return { part, repeats };
    repeats++;
  }
};

export const parseSegment = (raw: readonly number[]): ParseResult => {
  const fail = (reason: string): ParseResult => ({ ok: false, reason, raw: [...raw] });
  const tokens = tokenize(raw);
  if (typeof tokens === 'string') return fail(tokens);
  if (tokens.length < 6) return fail(`too short (${tokens.length} bytes)`);

  const [source, target, primary, secondary] = tokens.map((t) => t.value);
  if (!isMasterAddress(source)) return fail(`source ${hexs([source])} is not a master address`);
  const kind: TelegramKind = target === BROADCAST
    ? 'broadcast'
    : isMasterAddress(target) ? 'master-master' : 'master-slave';

  const c: Cursor = { tokens, pos: 0 };
  const master = readPartWithRepeat(c, 4, kind !== 'broadcast');
  if (typeof master === 'string') return fail(master);

  let response: Part | undefined;
  let repeats = master.repeats;
  if (kind === 'master-slave' && master.part.ack === 'ack' && c.pos < tokens.length) {
    const start = c.pos;
    const slave = readPartWithRepeat(c, 0, true);
    if (typeof slave === 'string') return fail(`response: ${slave}`);
    response = slave.part;
    repeats += slave.repeats;
    // A slave that saw our (late) ACK as missing repeats its response once, unacknowledged.
    const length = c.pos - start - 1;
    const again = tokens.slice(c.pos).map((t) => t.value);
    const first = tokens.slice(start, start + length).map((t) => t.value);
    if (again.length === length && again.every((v, i) => v === first[i])) {
      c.pos = tokens.length;
      repeats++;
    }
  }
  if (c.pos < tokens.length) {
    return fail(`${tokens.length - c.pos} trailing byte(s): ${hexs(tokens.slice(c.pos).map((t) => t.value))}`);
  }

  return {
    ok: true,
    telegram: { kind, source, target, primary, secondary, master: master.part, response, repeats, raw: [...raw] },
  };
};

// ---------------------------------------------------------------------------
// Reading a slave response as it arrives (used by the active master)

export type BlockProgress =
  | { complete: false }
  | { complete: true, data: number[], crc: number, crcOk: boolean }
  | { error: string };

/**
 * Wire symbols of `NN D1..Dn CRC` received so far → still incomplete, complete, or invalid.
 * Extra symbols after the CRC are an error.
 */
export const readResponseBlock = (raw: readonly number[]): BlockProgress => {
  if (raw.length && raw[raw.length - 1] === ESC) return { complete: false };
  const tokens = tokenize(raw);
  if (typeof tokens === 'string') return { error: tokens };
  if (!tokens.length) return { complete: false };
  const nn = tokens[0].value;
  if (nn > MAX_NN) return { error: `NN ${nn} > ${MAX_NN}` };
  if (tokens.length < nn + 2) return { complete: false };
  if (tokens.length > nn + 2) return { error: 'extra bytes after CRC' };
  const block = readBlock({ tokens, pos: 0 }, 0);
  return typeof block === 'string' ? { error: block } : { complete: true, ...block };
};
