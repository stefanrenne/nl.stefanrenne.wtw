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
| `master.test.mts` | the transaction state machine: one symbol per echo, SEND pairs, NAK repeats, bad CRC, collisions, lost arbitration |
| `bus.test.mts` | `createBus` against the fake adapter and slave: reads, queueing, retries, timeouts, own telegram in the log |
| `adapterInfo.test.mts` | INFO parsers and `40 90` with the live answers, the 18-byte response |
| `monitor.test.mts` | `flowsFromTelegram`, `probe`, `STATUS_READS` (live answers), `startMonitor` polling and flow-change polling |
| `device.test.mts` | the device with a stub monitor (availability, capability mapping, triggers, migration, settings) and once end to end |
| `driver.test.mts` | `parseAdapter` and the pair handlers (probe stubbed) |
| `widget.test.mts` | the widget API (chosen, only, missing unit; setting the mode) and the unit picker in `app.mts` |
| `manifest.test.mts` | version in three places, locale key parity, en+nl in compose files, capability icons, driver capabilities defined, image sizes, widget in `app.json` with page and previews, and its locale keys |

## Helpers and fixtures

`test/helpers.mts`:

- `OBSERVED`: real telegrams from the unit (`77 85 40 A0 …`, `77 7D 40 A0 …`).
- `adapterStream(symbols)`: what the adapter sends for bus symbols (raw < 0x80, else RECEIVED pairs).
- `block(data)`: data + CRC, escaped. For telegrams not yet seen live (requests, responses, escapes).
- `syn(...segments)`: segments separated by SYN.

`test/fixtures/*.bin` are raw adapter captures from `node bin/ebus-listen.mts --record`. Note in
the test when and in which fan mode a capture was made. `capture-idle.bin`: 2026-12-05, mode 2
(100 m³/h), 20 s.

- `fakeAdapter({ slave })`: a TCP server on 127.0.0.1 that plays the adapter. `send(symbols)` writes
  bus symbols in the enhanced protocol; `dropClients()` simulates a lost link. With `slave` it also
  plays arbitration and a slave: START → STARTED, an echo per SEND, then ACK + the slave's answer
  (`renoventSlave(values, errorCodes)` answers `40 22` reads, the firmware `40 22 00`, `40 90`,
  `40 50` with `LIVE_PARAMETERS`, and takes `40 A1` writes into `values[0x01]`; a test moves the
  wall switch by changing `values[0x06]`).
  It answers INIT and, after an INIT, INFO with `LIVE_INFO`. `control.loseNext` makes arbitration
  fail.
  `requests` lists what the slave was asked. Remember to `send([0xaa])` once: the framer only starts
  after a SYN.
- `fakeHomey()`: `homey.__` returning the key plus its tokens, `flow.getDeviceTriggerCard`
  recording into `triggered`, and `flow.getConditionCard` collecting run listeners in `conditions`.
  `realtime` records `api.realtime` events, `devices` feeds `drivers.getDriver(id).getDevices()`, and
  `widgetAutocomplete` holds the widget setting listeners.
- `waitFor(check)`: polls until a condition holds (2 s default).

`test/mocks/homey.mts` stands in for the `homey` module (aliased in `vitest.config.mjs`): `Device`
records capability writes and availability. `lib/` has no Homey imports, so its tests need no mock.
