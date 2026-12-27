# eBUS layer

## Pipeline

```
TCP (connection.mts) → enhanced decoder (enhanced.mts) → SYN framer → parseSegment (telegram.mts) → decodeTelegram (renovent.mts)
                       └──────────────── receive() / createReceiver() (receiver.mts) ────────────────┘
```

- `connection.mts`: `net` socket, TCP keepalive, idle watchdog (10 s without data → reconnect; a healthy bus sends SYN about 22×/s), exponential backoff 1 s → 30 s. The adapter takes **one client at a time**, so stop the CLI before the Homey app connects and vice versa.
- `enhanced.mts`: pure `decodeByte(state, byte) → [state, events]`. Bytes < 0x80 are raw received symbols; others are 2-byte `11cccc dd / 10dddddd` pairs. A lost second byte gives a `framing-error` event and decoding continues.
- `telegram.mts`: the framer discards everything until the first SYN (we may connect mid-telegram), then emits the symbols between SYNs. `parseSegment` unescapes (A9 00 → A9, A9 01 → AA), checks CRCs, ACK/NAK, the single NAK repeat, and the slave response.
- `crc.mts`: CRC-8 poly 0x9B **over the escaped wire symbols** (eBUS spec; ebusd does the same). Verified against real telegrams without escapes. Not yet seen live on a telegram containing A9/AA.

## Addresses

| Address | Who |
|---|---|
| 0x77 | Renovent master |
| 0x7C | Renovent slave (0x77 + 5); target of the 7c.* ebusd config |
| 0x31 | our master address (slave 0x36) |

Master addresses have both nibbles in {0, 1, 3, 7, F}.

## Messages (from `7c.renovent-excellent-400-english.csv`)

Source: https://github.com/dstrigl/ebusd-config-brink-renovent-excellent-300. `UIR`/`SIR` = 16-bit big-endian unsigned/signed.

| PB SB | Dir | Meaning |
|---|---|---|
| 40 A0 | 77 → rotating | Periodic flows: supply u16, exhaust u16 (m³/h). Seen live. |
| 40 22 `id` | read | Status/sensor value, response u16/s16. Ids: 01 fan mode, 07 inside temp /10, 08 outside temp /10, 0B/0C actual supply/exhaust flow, 0E bypass status, 18 filter (0 clean, 1 dirty), … (see `STATUS_FIELDS`) |
| 40 50 `id` | read | Parameter value with min/max/step/default |
| 40 A1 | **write** | Fan mode: `0x0000`=holiday, `0x00010001`=reduced, `0x00020002`=normal, `0x00030003`=high |
| 40 91 | **write** | Reset notifications (filter/errors) |
| 40 80 `id` | **write, installer** | Installer parameters. Never without explicit approval. |
| 40 FF | **write** | Factory reset. Never. |

## Active master (master.mts, bus.mts)

We are master **0x31** (slave 0x36). `createBus()` owns the connection and the passive receiver,
and runs queued requests one at a time through the pure state machine in `master.mts`:

1. `START 31` → the adapter arbitrates after the next SYN → `STARTED 31` (won) or `FAILED xx`
   (lost, retried). **The adapter never echoes the address byte of an arbitration we started**, so
   the receiver inserts it into the framer after STARTED/FAILED; otherwise our own telegrams would
   start with ZZ.
2. `ZZ PB SB NN data CRC` (escaped), **one symbol per write, each after the echo of the previous
   one**. The adapter (firmware 20261109) drops a SEND that arrives before the previous byte's echo,
   and **ignores the raw short form** the spec allows for bytes < 0x80: every byte goes as a
   `SEND` pair. Each echo is compared (collision → retry).
3. Slave ACK (NAK → the master part once more), then `NN data CRC` (bad CRC → NAK once).
4. We send ACK and stop. **No SYN**: over Wi-Fi our ACK reaches the bus ~5–15 ms after the
   slave's CRC; the Renovent counts it as missing and repeats its response once, unacknowledged.
   A SYN from us would collide with that repeat. The data is already in and CRC-checked; the
   Renovent's SYN generator closes the telegram. `parseSegment` accepts that single repeat.

Timeouts: 1 s for arbitration, 300 ms for any later step. Retryable failures (lost arbitration,
timeout, collision, NAK) are retried twice. Measured live: 130–500 ms per read, ~7–10 ms per symbol
round trip, the bus allows ~41 ms of silence before the SYN generator steps in.

Only reads are sent: `40 22 <id>`, `40 50 <id>` and `40 90`, approved by the maintainer on
2026-12-05.

`MAX_NN` is 32, not the 16 of the eBUS spec: the Renovent answers `40 90` with 18 data bytes.

## Adapter INIT and INFO (adapter only, no bus traffic)

`Bus.init(features)` sends `INIT` and resolves with the features from `RESETTED`; `Bus.info(id)`
sends `INFO` and collects the answer (a length byte, then the data). **INFO is only answered after
`INIT 0x01`** (feature bit 0, additional infos); before that the adapter stays silent. The monitor
sends `INIT 0x01` once per connection, before its first poll (a RESETTED during a transaction
would abort it). Parsers in `adapterInfo.mts`.

| INFO | Live answer | Meaning |
|---|---|---|
| 00 version | 01 01 6B 09 0B 01 6B 09 | version 1, features 1, checksum, jumpers 0x0B (enhanced, high speed, Wi-Fi), bootloader 1 |
| 01 HW id | D4 05 92 14 8F 5C 58 01 00 | |
| 02 HW config | 00 00 3F | |
| 03 temperature | 00 2F | 47 °C |
| 04 supply voltage | 00 00 | unknown |
| 05 bus voltage | F0 8B | max 24.0 V, min 13.9 V |
| 06 reset info | 01 00 | power-on, 0 restarts |
| 07 Wi-Fi | CF | −49 dBm (**one byte**, the spec says two) |

## Setting the fan mode: `40 A1` (tested live 2026-12-06)

Approved by the maintainer on 2026-12-06 (modes 0–3 only), tested with `bin/ebus-set-mode.mts`
with the maintainer at the unit.

- Data: 32-bit big-endian, `00 0N 00 0N` for mode N, `00 00 00 00` for absent
  (`fanModeWrite()`). The slave answers with ACK and 2 data bytes `20 00` (meaning unknown).
- The new mode is active within ~1–3 s (`40 22 01` and the `40 A0` flows follow).
- **It lasts ~60 s.** Then the unit returns to the wired switch position (measured: 62 s after
  the last write, twice).
- **The highest demand wins** (measured 2026-12-27): the unit runs at the higher of the wired switch
  and the eBUS mode. With the switch on 2, writing mode 1 is ACKed with the same `20 00` but
  `40 22 01` stays 2 (also when held for 90 s); mode 3 gives 3; mode 1 after that gives 2. So eBUS can
  only raise the mode above the switch, never lower it. The first tests missed this: the switch was
  on 1.
- Resending every 30 s holds the mode reliably (5 writes, 48 requests in total, no failures).
- While the mode is being resent, **moving the wired switch has no effect** (`40 22 06` shows the
  new position, `40 22 01` stays). ~60 s after the last write the unit takes the **current**
  switch position, not the mode from before.

So the app must keep resending to hold a mode, and stopping is always safe: the unit falls back
to the switch on its own.

## Live readings (2026-12-05)

| Request | Answer | Meaning |
|---|---|---|
| 40 22 01 FanMode | 00 01 | mode 1 |
| 40 22 05 Perilex / 06 SwitchPosition | 00 01 / 00 01 | wired switch in position 1 |
| 40 22 07 / 08 | 00 C0 / 00 6C | inside 19.2 °C, outside 10.8 °C |
| 40 22 09–0C | 00 64 ×4 | supply/exhaust setpoint and actual 100 m³/h |
| 40 22 0E | 00 04 | bypass closed |
| 40 22 18 | 00 00 | filter clean |
| 40 50 21 / 01 / 02 / 03 | 50 / 100 / 200 / 300 (+ min, max, step, default) | flow per mode (absent, 1, 2, 3): factory defaults |
| 40 22 00 SoftwareVersion | `S1.04.02 0001` (ASCII) | unit firmware |
| 40 22 02 / 03 | 04 29 / 05 A9 | supply 1065 rpm, exhaust 1449 rpm |
| 40 22 04 DipswitchValue | 00 1D | 29: **not in the config's model table**, so no model check |
| 40 22 0F / 10 / 11 / 16 | 01 / 00 / 01 / 01 | preheater off, 0 %, constant flow, no frost |
| 40 22 20 RelativeHumidity | (empty) | no humidity sensor |
| 40 50 1C FilterMaximumFlow | 01 B0 … | 432 (×1000 m³) |
| 40 50 22 / 23 TotalFilterDays / Flow | 00 00 … | 0 days, 0 m³: the filters were replaced that day, which resets the counters |
| 40 50 24 / 25 | 5F 8B … / 32 02 … | operating time 24459 (×5 h?), total flow 12802 (×1000 m³?): units unverified |
| 40 50 45 FilterDaysBeforeWarning | FF ×10 | not supported on this unit |
| 40 90 ErrorHistory | 03 + 17 × 00 | no errors (same as the Renovent 300 notes) |

### Notes from the other configs

- https://github.com/pvyleta/ebusd-brink-hru has a config per firmware range, made from the Brink
  Service Tool. For this unit (`S1.04.02`) the file is `Excellent400.10401.10403.csv`. It has no
  `40 50 45` (FilterDaysBeforeWarning) and no humidity values, which matches the FF and empty
  answers above.
- Operating time `40 50 24` is ×5 hours and total flow `40 50 25` ×1000 m³ in both configs.
  Live: 24459 × 5 = 122 295 h (~14 years) and 12.8 million m³, which comes to ~105 m³/h on
  average. Plausible together, not verified against the unit's age.
- `40 91` (ResetNotifications): dstrigl has `0x0001` = errors and `0x0100` = filter, pvyleta the
  other way round. Find out which is right before ever sending it.
- DipswitchValue 29 (`0b11101`) is in neither table. Its low three bits are 5 (Excellent 400
  Basic); the upper bits may be other dip switches. A guess, not confirmed.
- No table of `40 90` error codes in either repo.

`40 50` answers are 10 bytes: value, min, max, step, default (u16 BE each).

## Observations on the live bus (2026-12-05)

- Only traffic: `77 → xx 40 A0 04 <supply> <exhaust> CRC`, every ~5 s, target rotating 82, 83, 85, 86, …; never ACKed (no cascade slaves).
- Idle stream from the adapter is `c6 aa` repeated (RECEIVED SYN).
- CRCs of all observed telegrams are correct.

## CLI

Both CLIs need the adapter to themselves: disable the Homey app first
(`homey api apps disable-app --id nl.stefanrenne.wtw`, `enable-app` afterwards).

```
node bin/ebus-listen.mts [--host 192.168.40.248] [--port 9999] [--changes] [--raw]
                         [--stats 60] [--duration 0] [--record file.bin] [--replay file.bin]
```

`--record` appends the raw adapter bytes to a file; `--replay` decodes such a file offline. Recorded files make good test fixtures.

```
node bin/ebus-read.mts [--pbsb 4022|4050] [--quiet] 01 07 08 ...
```

Sends read requests as master 0x31 to 0x7C and prints the answers. It refuses any PB/SB other
than `4022` and `4050`.
