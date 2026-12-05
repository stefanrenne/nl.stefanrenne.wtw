import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type ReceiverEvent, createReceiver, formatEvent, initialReceiverState, receive } from '../lib/ebus/index.mts';
import { OBSERVED, adapterStream, syn } from './helpers.mts';

const collect = (chunks: number[][]): ReceiverEvent[] => {
  const events: ReceiverEvent[] = [];
  const r = createReceiver((e) => events.push(e));
  chunks.forEach((c) => r.push(Uint8Array.from(c)));
  return events;
};

describe('receiver pipeline', () => {
  it('turns an adapter byte stream into telegrams', () => {
    const stream = adapterStream(syn(OBSERVED.stand1, OBSERVED.stand3));
    const events = collect([stream]);
    expect(events.map(formatEvent)).toEqual([
      '77→85 40A0 master-slave  [00 32 00 32] NONE  Flows supply=50 m³/h exhaust=50 m³/h',
      '77→7D 40A0 master-slave  [01 2C 01 2C] NONE  Flows supply=300 m³/h exhaust=300 m³/h',
    ]);
  });

  it('gives the same result however the stream is chunked', () => {
    const stream = adapterStream(syn(OBSERVED.stand1, OBSERVED.stand3));
    const whole = collect([stream]);
    expect(collect(stream.map((b) => [b]))).toEqual(whole);
    expect(collect([stream.slice(0, 7), stream.slice(7, 8), stream.slice(8)])).toEqual(whole);
  });

  it('passes adapter events through', () => {
    const [, events] = receive(initialReceiverState, [0xc0, 0x81]);
    expect(events).toEqual([{ type: 'adapter', event: { type: 'resetted', features: 0x01 } }]);
  });

  // Recorded with `node bin/ebus-listen.mts --record` on 2026-12-05, unit in stand 2.
  it('decodes a live capture without errors', () => {
    const capture = fs.readFileSync(new URL('./fixtures/capture-idle.bin', import.meta.url));
    const events = collect([[...capture]]);
    const telegrams = events.flatMap((e) => (e.type === 'telegram' && e.result.ok ? [e.result.telegram] : []));
    expect(events.length).toBe(telegrams.length);
    expect(telegrams.length).toBeGreaterThanOrEqual(4);
    for (const t of telegrams) {
      expect(t).toMatchObject({ source: 0x77, primary: 0x40, secondary: 0xa0, master: { crcOk: true, data: [0x00, 0x64, 0x00, 0x64] } });
    }
  });
});
