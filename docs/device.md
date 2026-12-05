# The Renovent Excellent device

Driver `renovent-excellent` (`drivers/renovent-excellent/`), class `fan`, connectivity `lan`.

## Pairing

1. `pair/connect.html` (custom view) asks for the adapter's IP address/host name and port
   (default 9999). On submit it emits `connect`.
2. `driver.mts` validates the input (`parseAdapter`), then `probe()`s the adapter: connect and
   wait up to 3 s for the first received bus symbol. Read-only; the socket is closed again.
   Errors are shown with `Homey.alert` (locale keys `pair.invalid_host`, `pair.invalid_port`,
   `pair.unreachable`).
3. `list_devices` offers one "Brink Renovent Excellent" with `data.id` a random UUID (the unit has
   no serial we can read yet) and the adapter as its settings.

## Settings

`host` (text) and `port` (number, 9999). Changing either restarts the connection with the new
values (`onSettings`); other changes don't touch it.

## Runtime

The device wraps `startMonitor()` (`lib/renoventMonitor.mts`, no Homey imports). The monitor owns
a `createBus()` (connection with reconnect and 10 s idle watchdog, passive receiver, active master
0x31) and:

- passes on the flows of every `40 A0` telegram (every ~5 s);
- reads the `40 22` values in `STATUS_READS` (fan mode, inside and outside temperature, bypass,
  filter) right after connecting, every 60 s, and 1 s after the flows change (a new fan mode
  shows up as new flows first, so a mode change reaches Homey within a few seconds);
- reports failed reads through `onError` (the device logs them) and carries on.

| Monitor event | Device |
|---|---|
| start | unavailable `errors.connecting` (or `errors.no_host` without a host, and no connection) |
| `connected` | available |
| `disconnected` (reason) | unavailable `errors.disconnected`; the monitor retries by itself |
| update | the capabilities in `CAPABILITIES`, written only when the value changes; triggers below |

`onDeleted` / `onUninit` stop the monitor; after `stop()` it reports nothing more. `onInit` adds
capabilities a device lacks (devices paired with 0.1.0 had only the two flows).

The device holds the adapter's only client connection for as long as it exists. To use the CLIs,
disable the app first.

## Capabilities

| Id | Type | Source |
|---|---|---|
| `fan_mode` | enum `0` absent, `1`–`3`, `4` auto; read-only | `40 22 01` |
| `supply_flow` | number, m³/h, insights | `40 A0` bytes 0–1 |
| `exhaust_flow` | number, m³/h, insights | `40 A0` bytes 2–3 |
| `measure_temperature.inside` | °C | `40 22 07` / 10 |
| `measure_temperature.outside` | °C | `40 22 08` / 10 |
| `bypass_status` | enum: initializing, opening, closing, open, closed, error, calibrating | `40 22 0E` |
| `filter_dirty` | boolean, insights | `40 22 18` |

Custom capability icons are in `assets/capabilities/` (filled shapes only).

## Flow cards

| Card | Fires | Tokens |
|---|---|---|
| `fan_mode_changed` (trigger) | the fan mode capability changes to another value; not for the first value of a new device, but yes for a change while the app was off | `mode` (0–4), `name` (locale `fan_mode.<n>`) |
| `filter_dirty` (trigger) | `filter_dirty` goes from false to true | none |

## Known issues

- The fan mode can't be set yet: that needs the `40 A1` write, which waits for the maintainer's
  approval. No boost action yet either.
