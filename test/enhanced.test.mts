import { describe, expect, it } from 'vitest';
import { AdapterCommand, HostCommand, decodeBytes, encode, initialDecoderState } from '../lib/ebus/index.mts';
import { bytes } from './helpers.mts';

const decode = (input: number[]) => decodeBytes(initialDecoderState, input)[1];

describe('enhanced protocol', () => {
  it('decodes the idle stream (c6 aa = RECEIVED SYN)', () => {
    expect(decode(bytes('c6 aa c6 aa'))).toEqual([
      { type: 'received', byte: 0xaa },
      { type: 'received', byte: 0xaa },
    ]);
  });

  it('passes bytes < 0x80 through as received', () => {
    expect(decode([0x77, 0x00, 0x7f])).toEqual([0x77, 0x00, 0x7f].map((byte) => ({ type: 'received', byte })));
  });

  it('encodes per spec', () => {
    expect(encode(AdapterCommand.RECEIVED, 0xaa)).toEqual([0xc6, 0xaa]);
    expect(encode(HostCommand.INIT, 0x01)).toEqual([0xc0, 0x81]);
    expect(encode(HostCommand.START, 0x31)).toEqual([0xc8, 0xb1]);
  });

  it('round-trips every command and data value', () => {
    for (const command of Object.values(AdapterCommand)) {
      for (let data = 0; data < 256; data++) {
        const [event] = decode(encode(command, data));
        expect(event).toBeDefined();
        expect(event.type).not.toBe('framing-error');
      }
    }
    expect(decode(encode(AdapterCommand.STARTED, 0x31))).toEqual([{ type: 'started', master: 0x31 }]);
    expect(decode(encode(AdapterCommand.FAILED, 0x77))).toEqual([{ type: 'failed', master: 0x77 }]);
    expect(decode(encode(AdapterCommand.RESETTED, 0x01))).toEqual([{ type: 'resetted', features: 0x01 }]);
    expect(decode(encode(AdapterCommand.ERROR_EBUS, 0x05))).toEqual([{ type: 'error-ebus', code: 0x05 }]);
  });

  it('keeps a split two-byte sequence across chunks', () => {
    const [state, first] = decodeBytes(initialDecoderState, [0xc6]);
    expect(first).toEqual([]);
    expect(state.pending).toBe(0xc6);
    const [after, second] = decodeBytes(state, [0xaa]);
    expect(second).toEqual([{ type: 'received', byte: 0xaa }]);
    expect(after.pending).toBeNull();
  });

  it('reports a missing second byte and still decodes the next symbol', () => {
    expect(decode(bytes('c6 77'))).toEqual([
      { type: 'framing-error', reason: 'missing second byte', bytes: [0xc6] },
      { type: 'received', byte: 0x77 },
    ]);
    expect(decode(bytes('c6 c6 aa'))).toEqual([
      { type: 'framing-error', reason: 'missing second byte', bytes: [0xc6] },
      { type: 'received', byte: 0xaa },
    ]);
  });

  it('reports a second byte without a first', () => {
    expect(decode([0xaa])).toEqual([{ type: 'framing-error', reason: 'second byte without first', bytes: [0xaa] }]);
  });
});
