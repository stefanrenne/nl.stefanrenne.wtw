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

The device wraps `startMonitor()` (`lib/renoventMonitor.mts`, no Homey imports), which owns the
`connection.mts` socket (reconnect with backoff, 10 s idle watchdog) and the receiver pipeline.

| Monitor event | Device |
|---|---|
| start | unavailable `errors.connecting` (or `errors.no_host` without a host, and no connection) |
| `connected` | available |
| `disconnected` (reason) | unavailable `errors.disconnected`; the monitor retries by itself |
| flows from `40 A0` | `supply_flow` / `exhaust_flow`, written only when the value changes |

`onDeleted` / `onUninit` stop the monitor; after `stop()` it reports nothing more.

The device holds the adapter's only client connection for as long as it exists. To use
`bin/ebus-listen.mts`, disable the app (or delete the device) first.

## Capabilities

| Id | Type | Source |
|---|---|---|
| `supply_flow` | number, m³/h, insights | `40 A0` bytes 0–1, every ~5 s |
| `exhaust_flow` | number, m³/h, insights | `40 A0` bytes 2–3, every ~5 s |

Icons in `assets/capabilities/` (filled shapes only).

## Known issues

- Fan mode, temperatures, bypass and filter status need active reading (`40 22`), not built yet.
- No flow cards yet.
