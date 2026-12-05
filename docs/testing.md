# Testing

vitest, files `test/**/*.test.mts`. `npm test` first type-checks the tests (`test/tsconfig.json`,
which also covers `lib/` and `bin/`), then runs vitest.

## Files

| File | Covers |
|---|---|
| `crc.test.mts` | CRC against the observed telegrams; escaped bytes count as two wire symbols |
| `enhanced.test.mts` | enhanced protocol: encoding, decoding, split chunks, framing errors |
| `telegram.test.mts` | master addresses, the SYN framer, `parseSegment` (ACK/NAK, repeat, escapes, broadcast, malformed input) |
| `renovent.test.mts` | `decodeTelegram` for 40A0 and 40 22 responses |
| `receiver.test.mts` | the whole pipeline from adapter bytes, chunking independence, live captures |
| `manifest.test.mts` | version in three places, locale key parity, en+nl in compose files |

## Helpers and fixtures

`test/helpers.mts`:

- `OBSERVED`: real telegrams from the unit (`77 85 40 A0 …`, `77 7D 40 A0 …`).
- `adapterStream(symbols)`: what the adapter sends for bus symbols (raw < 0x80, else RECEIVED pairs).
- `block(data)`: data + CRC, escaped. For telegrams not yet seen live (requests, responses, escapes).
- `syn(...segments)`: segments separated by SYN.

`test/fixtures/*.bin` are raw adapter captures from `node bin/ebus-listen.mts --record`. Note in
the test when and in which fan mode a capture was made. `capture-idle.bin`: 2026-12-05, mode 2
(100 m³/h), 20 s.

`lib/ebus/` has no Homey imports, so its tests need no Homey mock.
