import { describe, expect, it } from 'vitest';
import {
  type FramerState, frameSymbol, initialFramerState, isMasterAddress, parseSegment, slaveOf,
} from '../lib/ebus/index.mts';
import { OBSERVED, block, bytes } from './helpers.mts';

const frameAll = (symbols: number[]): number[][] => {
  let s: FramerState = initialFramerState;
  const out: number[][] = [];
  for (const sym of symbols) {
    const [next, seg] = frameSymbol(s, sym);
    s = next;
    if (seg) out.push(seg);
  }
  return out;
};

const parsed = (raw: number[]) => {
  const r = parseSegment(raw);
  if (!r.ok) throw new Error(r.reason);
  return r.telegram;
};

describe('addresses', () => {
  it('recognises master addresses', () => {
    expect([0x00, 0x10, 0x31, 0x77, 0xff, 0x33].every(isMasterAddress)).toBe(true);
    expect([0x7c, 0x7d, 0x85, 0xfe, 0x08, 0x15].some(isMasterAddress)).toBe(false);
  });
  it('derives the slave of a master', () => {
    expect(slaveOf(0x77)).toBe(0x7c);
    expect(slaveOf(0x31)).toBe(0x36);
  });
});

describe('framer', () => {
  it('splits on SYN and drops empty segments', () => {
    expect(frameAll(bytes('aa aa 01 02 aa aa aa 03 aa'))).toEqual([[1, 2], [3]]);
  });
  it('discards symbols before the first SYN (connected mid-telegram)', () => {
    expect(frameAll(bytes('00 32 E3 aa 01 02 aa'))).toEqual([[1, 2]]);
  });
  it('holds an unterminated segment', () => {
    expect(frameAll(bytes('aa 01 02'))).toEqual([]);
  });
});

describe('parseSegment', () => {
  it('parses the observed 40A0 telegrams (no ACK, nobody listens)', () => {
    const t = parsed(OBSERVED.stand1);
    expect(t).toMatchObject({
      kind: 'master-slave', source: 0x77, target: 0x85, primary: 0x40, secondary: 0xa0, repeats: 0,
      master: { data: [0x00, 0x32, 0x00, 0x32], crc: 0xe3, crcOk: true, ack: 'none' },
    });
    expect(t.response).toBeUndefined();
    expect(parsed(OBSERVED.stand3).master).toMatchObject({ data: [0x01, 0x2c, 0x01, 0x2c], crcOk: true });
  });

  it('flags a CRC mismatch', () => {
    const raw = [...OBSERVED.stand1.slice(0, -1), 0xe4];
    expect(parsed(raw).master.crcOk).toBe(false);
  });

  it('parses a full master-slave exchange', () => {
    // 31 → 7C 40 22 01 [09] (OutsideTemperature?) ⇒ 02 00 C8
    const raw = [...block([0x31, 0x7c, 0x40, 0x22, 0x01, 0x08]), 0x00, ...block([0x02, 0x00, 0xc8]), 0x00];
    const t = parsed(raw);
    expect(t.kind).toBe('master-slave');
    expect(t.master).toMatchObject({ data: [0x08], crcOk: true, ack: 'ack' });
    expect(t.response).toMatchObject({ data: [0x00, 0xc8], crcOk: true, ack: 'ack' });
  });

  it('unescapes data and checks the CRC over the escaped symbols', () => {
    const data = [0x31, 0x7c, 0x40, 0x22, 0x02, 0xa9, 0xaa];
    const raw = [...block(data), 0x00, ...block([0x01, 0xaa]), 0x00];
    expect(raw).toContain(0xa9);
    expect(raw).not.toContain(0xaa);
    const t = parsed(raw);
    expect(t.master).toMatchObject({ data: [0xa9, 0xaa], crcOk: true });
    expect(t.response).toMatchObject({ data: [0xaa], crcOk: true });
  });

  it('follows a NAK and the single repeat', () => {
    const req = block([0x31, 0x7c, 0x40, 0x22, 0x01, 0x07]);
    const raw = [...req, 0xff, ...req, 0x00, ...block([0x02, 0x00, 0xd2]), 0x00];
    const t = parsed(raw);
    expect(t.repeats).toBe(1);
    expect(t.master.ack).toBe('ack');
    expect(t.response?.data).toEqual([0x00, 0xd2]);
  });

  it('parses a broadcast without expecting an ACK', () => {
    const t = parsed(block([0x77, 0xfe, 0x07, 0x00, 0x02, 0x12, 0x34]));
    expect(t.kind).toBe('broadcast');
    expect(t.master).toMatchObject({ data: [0x12, 0x34], crcOk: true, ack: 'none' });
  });

  it('parses master-master with ACK and no response', () => {
    const t = parsed([...block([0x77, 0x31, 0x40, 0x22, 0x00]), 0x00]);
    expect(t.kind).toBe('master-master');
    expect(t.master.ack).toBe('ack');
    expect(t.response).toBeUndefined();
  });

  it('rejects malformed segments', () => {
    expect(parseSegment([0x31])).toMatchObject({ ok: false, reason: 'too short (1 bytes)' });
    expect(parseSegment(bytes('77 85 40 A0 04 00 32'))).toMatchObject({ ok: false });
    expect(parseSegment(bytes('77 85 40 A0 04 00 A9 05 00 32 E3'))).toMatchObject({ ok: false, reason: 'invalid escape at symbol 6' });
    expect(parseSegment(bytes('7C 85 40 A0 04 00 32 00 32 E3'))).toMatchObject({ ok: false });
    expect(parseSegment([...OBSERVED.stand1, 0x00, 0x05])).toMatchObject({ ok: false });
  });
});

describe('parseSegment with our own (late) ACK', () => {
  // Live 2026-12-05: 31 → 7C 40 22 01 [01] ⇒ [00 01]; our ACK came late over Wi-Fi, so the
  // Renovent repeated its response once without anyone ACKing it.
  it('accepts the single unacknowledged repeat of the response', () => {
    const raw = bytes('31 7C 40 22 01 01 0E 00 02 00 01 2D 00 02 00 01 2D');
    const r = parseSegment(raw);
    expect(r).toMatchObject({ ok: true, telegram: { repeats: 1, response: { data: [0x00, 0x01], crcOk: true, ack: 'ack' } } });
  });

  it('still rejects other trailing bytes', () => {
    expect(parseSegment(bytes('31 7C 40 22 01 01 0E 00 02 00 01 2D 00 02 00 02 2D'))).toMatchObject({ ok: false });
  });
});
