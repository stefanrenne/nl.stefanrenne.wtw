import { describe, expect, it } from 'vitest';
import {
  type AdapterEvent, type Request, type TxStep, HostCommand, crcOfData, decodeBytes, encode,
  escape, hostBytes, initialDecoderState, masterWire, startTransaction, stepTransaction,
} from '../lib/ebus/index.mts';
import { block } from './helpers.mts';

const REQ: Request = { source: 0x31, target: 0x7c, primary: 0x40, secondary: 0x22, data: [0x01] };
const rx = (...bytes: number[]): AdapterEvent[] => bytes.map((byte) => ({ type: 'received', byte }));

/** Runs the machine over events; returns everything it sent (decoded back to symbols) and the result. */
const run = (r: Request, events: AdapterEvent[]) => {
  let step: TxStep = startTransaction(r);
  const sent: number[][] = [step.send];
  for (const e of events) {
    step = stepTransaction(r, step.state, e);
    if (step.send.length) sent.push(step.send);
    if (step.done) break;
  }
  return { sent, step };
};

/** Host bytes → the bus symbols they ask to send (SEND pairs and raw bytes). */
const symbolsOf = (bytes: number[]) => {
  const [, events] = decodeBytes(initialDecoderState, bytes);
  // The decoder speaks adapter→host; SEND (0x1) shares its code with RECEIVED, so this works.
  return events.map((e) => (e.type === 'received' ? e.byte : -1));
};

describe('master transaction', () => {
  it('builds the master part with CRC over QQ..data', () => {
    const wire = masterWire(REQ);
    expect(wire.slice(0, -1)).toEqual([0x7c, 0x40, 0x22, 0x01, 0x01]);
    expect(wire.at(-1)).toBe(crcOfData([0x31, 0x7c, 0x40, 0x22, 0x01, 0x01]));
  });

  it('escapes data and CRC on the way out', () => {
    const r = { ...REQ, data: [0xaa] };
    expect(masterWire(r).slice(0, 5)).toEqual([0x7c, 0x40, 0x22, 0x01, 0xa9]);
    expect(masterWire(r)[5]).toBe(0x01);
    // Always SEND pairs: the adapter ignores the raw short form.
    expect(hostBytes([0x01, 0xaa])).toEqual([...encode(HostCommand.SEND, 0x01), ...encode(HostCommand.SEND, 0xaa)]);
  });

  it('starts with START <own address>', () => {
    expect(startTransaction(REQ).send).toEqual(encode(HostCommand.START, 0x31));
  });

  it('runs a full read: one symbol per echo, ACK, response, our ACK (no SYN)', () => {
    const wire = masterWire(REQ);
    const response = block([0x02, 0x00, 0x02]);
    const { sent, step } = run(REQ, [
      ...rx(0xaa, 0x77), // other traffic before our turn is ignored
      { type: 'started', master: 0x31 },
      ...rx(...wire), // echoes
      ...rx(0x00), // slave ACK
      ...rx(...response),
      ...rx(0x00), // echo of our ACK
    ]);
    expect(step.done).toEqual({ ok: true, data: [0x00, 0x02] });
    // Each write is a single symbol, sent after the echo of the previous one.
    expect(sent.slice(1).every((chunk) => symbolsOf(chunk).length === 1)).toBe(true);
    expect(sent.slice(1).flatMap(symbolsOf)).toEqual([...wire, 0x00]);
  });

  it('reports lost arbitration as retryable', () => {
    const { step } = run(REQ, [{ type: 'failed', master: 0x10 }]);
    expect(step.done).toEqual({ ok: false, error: 'arbitration lost to 10', retryable: true });
  });

  it('detects a collision while sending', () => {
    const { step } = run(REQ, [{ type: 'started', master: 0x31 }, ...rx(0x7c, 0x41)]);
    expect(step.done).toMatchObject({ ok: false, error: 'collision: sent 40, read 41' });
  });

  it('repeats the master part once after a NAK', () => {
    const wire = masterWire(REQ);
    const { sent, step } = run(REQ, [
      { type: 'started', master: 0x31 }, ...rx(...wire), ...rx(0xff),
      ...rx(...wire), ...rx(0x00), ...rx(...block([0x02, 0x00, 0x01])), ...rx(0x00),
    ]);
    expect(step.done).toEqual({ ok: true, data: [0x00, 0x01] });
    expect(sent.slice(1).flatMap(symbolsOf)).toEqual([...wire, ...wire, 0x00]);
  });

  it('sends NAK on a bad response CRC and accepts the repeat', () => {
    const wire = masterWire(REQ);
    const good = block([0x02, 0x00, 0x03]);
    const bad = [...good.slice(0, -1), good.at(-1)! ^ 0x01];
    const { sent, step } = run(REQ, [
      { type: 'started', master: 0x31 }, ...rx(...wire), ...rx(0x00),
      ...rx(...bad), ...rx(0xff), ...rx(...good), ...rx(0x00),
    ]);
    expect(sent.slice(1).flatMap(symbolsOf)).toEqual([...wire, 0xff, 0x00]);
    expect(step.done).toEqual({ ok: true, data: [0x00, 0x03] });
  });

  it('handles an escaped byte in the response', () => {
    const wire = masterWire(REQ);
    const response = [...escape([0x02, 0x00, 0xa9]), ...escape([crcOfData([0x02, 0x00, 0xa9])])];
    const { step } = run(REQ, [{ type: 'started', master: 0x31 }, ...rx(...wire), ...rx(0x00), ...rx(...response), ...rx(0x00)]);
    expect(step.done).toEqual({ ok: true, data: [0x00, 0xa9] });
  });

  it('fails when the slave does not answer before SYN', () => {
    const { step } = run(REQ, [{ type: 'started', master: 0x31 }, ...rx(...masterWire(REQ)), ...rx(0xaa)]);
    expect(step.done).toMatchObject({ ok: false, retryable: true });
  });

  it('fails on an eBUS error', () => {
    const { step } = run(REQ, [{ type: 'error-ebus', code: 0 }]);
    expect(step.done).toMatchObject({ ok: false, error: 'eBUS error 0x00 in arbitrating' });
  });

});
