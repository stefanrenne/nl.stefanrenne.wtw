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

Only reads are sent: `40 22 <id>` and `40 50 <id>`, approved by the maintainer on 2026-12-05.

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
