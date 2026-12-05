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
| `monitor.test.mts` | `flowsFromTelegram`, `probe` and `startMonitor` against a fake adapter (reconnect, silence after stop) |
| `device.test.mts` | the device against a fake adapter: availability, flows only on change, settings change |
| `driver.test.mts` | `parseAdapter` and the pair handlers (probe stubbed) |
| `manifest.test.mts` | version in three places, locale key parity, en+nl in compose files, capability icons, driver capabilities defined |

## Helpers and fixtures

`test/helpers.mts`:

- `OBSERVED`: real telegrams from the unit (`77 85 40 A0 …`, `77 7D 40 A0 …`).
- `adapterStream(symbols)`: what the adapter sends for bus symbols (raw < 0x80, else RECEIVED pairs).
- `block(data)`: data + CRC, escaped. For telegrams not yet seen live (requests, responses, escapes).
- `syn(...segments)`: segments separated by SYN.

`test/fixtures/*.bin` are raw adapter captures from `node bin/ebus-listen.mts --record`. Note in
the test when and in which fan mode a capture was made. `capture-idle.bin`: 2026-12-05, mode 2
(100 m³/h), 20 s.

- `fakeAdapter()`: a TCP server on 127.0.0.1 that plays the adapter. `send(symbols)` writes bus
  symbols in the enhanced protocol; `dropClients()` simulates a lost link. The device and monitor
  tests run the real `connection.mts` against it.
- `fakeHomey()`: `homey.__` returning the key plus its tokens.
- `waitFor(check)`: polls until a condition holds (2 s default).

`test/mocks/homey.mts` stands in for the `homey` module (aliased in `vitest.config.mjs`): `Device`
records capability writes and availability. `lib/` has no Homey imports, so its tests need no mock.
