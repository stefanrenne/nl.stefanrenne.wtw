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

`host` (text), `port` (number, 9999) and `poll_interval` (seconds, 15–600, default 60). Changing
one of these restarts the connection with the new values (`onSettings`); other changes don't touch
it.

Group "Diagnostics", read-only labels written by the device: `unit_firmware`, `filter_usage`
(days in use, m³ used of the notification limit, %), `flow_per_mode`, `operating_time` (counter
×5 h, with years), `total_flow`, `adapter_wifi`,
`adapter_bus_voltage`, `adapter_temperature`, `adapter_firmware`, `adapter_reset`, `reads` (ok /
failed / retries since the app started), `reads_last_hour` (the same over the last hour).

## Runtime

The device wraps `startMonitor()` (`lib/renoventMonitor.mts`, no Homey imports). The monitor owns
a `createBus()` (connection with reconnect and 10 s idle watchdog, passive receiver, active master
0x31) and:

- passes on the flows of every `40 A0` telegram (every ~5 s);
- reads the `40 22` values in `STATUS_READS` (fan mode, inside and outside temperature, bypass,
  filter, fan speeds, preheater, frost protection) right after connecting, every `poll_interval`
  seconds (default 60), and 1 s after the flows change (a new fan mode
  shows up as new flows first, so a mode change reaches Homey within a few seconds);
- reports failed reads through `onError` (the device logs them) and carries on, and after each
  poll how many reads succeeded (`onHealth`);
- every 10 min (and right after connecting) also reads `40 90` (error list), once `40 22 00`
  (unit firmware), once per connection the flow per mode (`40 50 21/01/02/03`), the operating
  time and total flow (`40 50 24/25`), the filter counters `40 50 22/23/1C`, and asks the adapter for INFO (firmware, Wi-Fi, bus voltage, temperature, last
  restart), reported with the bus statistics through `onDiagnostics`. Before the first poll of a
  connection it sends `INIT 0x01`, without which the adapter doesn't answer INFO.

| Monitor event | Device |
|---|---|
| start | unavailable `errors.connecting` (or `errors.no_host` without a host, and no connection) |
| `connected` | available |
| `disconnected` (reason) | unavailable `errors.disconnected`; the monitor retries by itself |
| update | the capabilities in `CAPABILITIES`, written only when the value changes; triggers below |
| health: 0 ok, ≥ 1 failed | warning `warnings.no_answer` (stays available: the flows still arrive); cleared by the next poll with an answer |
| diagnostics | the label settings in the "Diagnostics" group (`diagnosticsSettings()`); warning `warnings.weak_wifi` below −80 dBm |

Warnings from both sources are shown together.

`onDeleted` / `onUninit` stop the monitor; after `stop()` it reports nothing more. `onInit` adds
capabilities a device lacks (devices paired with 0.1.0 had only the two flows).

The device holds the adapter's only client connection for as long as it exists. To use the CLIs,
disable the app first.

## Setting the fan mode

The unit drops a fan mode written over eBUS after ~60 s and then follows the wall switch
(docs/ebus.md). So the monitor **holds** a mode chosen in Homey: it writes `40 A1` right away and
then every `resendIntervalMs` (30 s). Meanwhile it reads the switch position (`40 22 06`) every
`switchCheckMs` (3 s).

| Monitor call | Device entry points | Ends when |
|---|---|---|
| `setFanMode(mode)` | picker `fan_mode` (1–3), action `set_fan_mode` (1–3) | the switch moves, another choice, `followSwitch` |
| `boost(mode, ms)` | action `boost` (mode 1–3, minutes) | the time is up (trigger `boost_ended`), the switch moves, another choice |
| `followSwitch()` | button `follow_switch`, action `follow_switch` | (ends a hold; writes the switch position right away) |

- **The last change wins**: a switch position different from the one at the last choice in Homey ends
  the hold (reason `switch`), and its position is written once, so the unit follows within seconds.
  A choice in Homey takes the current switch position as its new baseline.
- The unit ignores the switch until it drops that last write (~60 s), so for `followMs` (70 s) after
  it the monitor keeps reading the switch and passes on another move. The same goes for the end of
  a boost and `followSwitch`. After that nothing extra is read.
- **Not below the switch**: the unit runs at the higher of the switch and the held mode (docs/ebus.md),
  so a lower choice in Homey is held but has no effect.
- A switch that isn't moved can't win: with the switch on 2 and Homey on 1, going back to 2 takes a
  move away and back, or a choice in Homey.
- `onControl(control, released)` reports the state (`switch` / `homey` / `boost`) and why the
  previous hold ended (`switch`, `boost-ended`, `requested`, `replaced`). The device shows it in
  `fan_mode_control` and logs the reason.
- A hold is not restored after an app restart or a new connection to the device (`start()`):
  the wall switch decides again. If the app stops, the unit returns to the switch by itself within
  a minute, so a boost can never get stuck.
- Errors to the flow: `errors.not_connected`, `errors.mode_not_settable`, `errors.invalid_duration`,
  `errors.write_failed`.
- The fan modes "absent" (0) and "auto" (4) are left out on purpose (see the capability table).

## Capabilities

| Id | Type | Source |
|---|---|---|
| `fan_mode` | enum `1`–`3`, setable (picker). No absent (0) and no auto (4), maintainer's choice: absent is never used, and the unit has no sensor for auto. A reported 0 or 4 is logged as unexpected and the value stays | `40 22 01` |
| `supply_flow` | number, m³/h, insights | `40 A0` bytes 0–1 |
| `exhaust_flow` | number, m³/h, insights | `40 A0` bytes 2–3 |
| `measure_temperature.inside` | °C | `40 22 07` / 10 |
| `measure_temperature.outside` | °C | `40 22 08` / 10 |
| `bypass_status` | enum: initializing, opening, closing, open, closed, error, calibrating | `40 22 0E` |
| `filter_dirty` | boolean, insights | `40 22 18` |
| `filter_used` | number 0–100 %, insights | `filterLifetime()`: used / limit from `40 50 23` / `1C`, capped at 100. Every 10 min with the diagnostics; a failed read keeps the value |
| `filter_days_left` | number, days, insights; null without an estimate | `filterLifetime()`: (limit − used) ÷ (used ÷ `40 50 22` days), 0 past the limit. Null until there is ≥ 1 day and > 0 m³ (right after a filter change). Coarse at first: `40 50 23` counts per 1000 m³ |
| `alarm_generic` (title "Error") | boolean | `40 90`: true when the list has codes |
| `fan_speed_supply` / `fan_speed_exhaust` | number, rpm, insights | `40 22 02` / `03` |
| `preheater` | boolean, insights | `40 22 0F` = 2 (on) |
| `frost_protection` | boolean, insights | `40 22 16` not 0, 1 or 17 (initializing / no frost) |
| `fan_mode_control` | enum `switch` / `homey` / `boost` | the monitor's hold state |
| `follow_switch` | button (`uiComponent: button`, not getable) | calls `followSwitch()` |
| `fan_mode_level` | number 0–4, **hidden** (`uiComponent: null`), insights | copy of `fan_mode`: enum capabilities get no Insights graph |

Custom capability icons are in `assets/capabilities/` (filled shapes only).

## Flow cards

| Card | Fires | Tokens |
|---|---|---|
| `fan_mode_changed` (trigger) | the fan mode capability changes to another value; not for the first value of a new device, but yes for a change while the app was off | `mode` (0–4), `name` (locale `fan_mode.<n>`) |
| `filter_dirty` (trigger) | `filter_dirty` goes from false to true | none |
| `filter_replace_soon` (trigger, arg `days` ≥ 1) | `filter_days_left` drops from above `days` to `days` or below. The device fires on every drop with state `{ daysLeft, previous }`; the run listener in `driver.mts` (`filterReplaceSoonMatches`) picks the crossing. Not on the first value (new device, or the first estimate after a filter change), not when the estimate rises | `days_left` |
| `frost_protection_started` (trigger) | `frost_protection` goes from false to true | none |
| `boost_ended` (trigger) | a boost ran its full time (not when the switch or another choice ended it) | none |
| `set_fan_mode` (action) | mode 1–3 | |
| `boost` (action) | mode 1–3, minutes 1–480 | |
| `follow_switch` (action) | back to the wall switch | |
| `unit_error` (trigger) | the error list goes from empty to codes, or the codes change; not for errors already there before an app restart | `codes` ("12, 18") |
| `fan_mode_is` (condition) | `fan_mode` equals the chosen mode (dropdown 0–4) | |
| `bypass_is_open` (condition) | `bypass_status` is `open` (not opening/closing) | |
| `filter_is_dirty` (condition) | `filter_dirty` is true | |

Condition run listeners, and the run listener of `filter_replace_soon`, are registered in `driver.mts` `onInit`.

## Dashboard widget

`widgetState()` gives the widget its data, and `notifyWidget()` sends it as `renovent.updated` when it
changes. See docs/widget.md.

## Known issues

- Choosing a mode below the wall switch position has no effect and says nothing (TODO.md).
- The `40 90` format is inferred from an answer without errors; the meaning of the codes is not
  verified yet.
