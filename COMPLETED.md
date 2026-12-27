# Completed

Finished items from `TODO.md`, with the context worth keeping.

## eBUS layer

- **Read-only listener** (2026-12-05). `lib/ebus/` decodes the enhanced protocol, frames on SYN,
  parses telegrams with CRC/ACK/NAK, and decodes the Renovent messages; `bin/ebus-listen.mts`
  prints them live, with `--record`/`--replay`.
  - Verified live: `77 → xx 40 A0` every ~5 s (not every second as first assumed), target rotating
    82, 83, 85, 86, 87, …, never ACKed. All CRCs correct. Nothing else on the bus.
  - Gotcha: after a (re)connect the stream starts mid-telegram, so the framer drops everything
    before the first SYN.
  - Slave address 0x7C is confirmed by the `7c.renovent-excellent-400*.csv` files in the dstrigl
    ebusd config (the 300 uses 0x3C).

## Homey app

- **Driver and device `renovent-excellent`, read-only** (2026-12-05). Custom pair view with adapter
  probe, host/port settings, availability from the connection, `supply_flow`/`exhaust_flow` from
  the `40 A0` telegram. See docs/device.md.
  - The device holds the adapter's only client connection: the CLI listener can't connect while
    the app runs.

- **Active reading and the remaining read-only capabilities** (2026-12-05, 0.2.0). Master 0x31
  reads `40 22` (fan mode, temperatures, bypass, filter) every 60 s and right after the flows
  change; triggers "fan mode changed" and "filter dirty". See docs/ebus.md "Active master".
  - Gotchas found live: the adapter does not echo our arbitration byte; it ignores the raw short
    form for bytes < 0x80 (always SEND pairs); it drops a SEND sent before the previous echo
    (send one symbol at a time); our ACK is late over Wi-Fi, so the Renovent repeats its response
    once, and we must not send a SYN after our ACK.
  - The maintainer's "stand 1 = 50 m³/h" from the first observation was position 0 (absent): the
    flows per mode are 50 / 100 / 200 / 300.

- **Conditions, warnings, diagnostics and the error alarm** (2026-12-05, 0.3.0).
  - Conditions "Fan mode is", "Bypass is open", "Filter is dirty".
  - Warning (instead of unavailable) when the unit answers no read while the flows still come in;
    warning for Wi-Fi below −80 dBm.
  - Adapter diagnostics with INIT + INFO. Gotcha: **the adapter answers INFO only after
    `INIT 0x01`** (feature bit 0); the Wi-Fi answer is one byte, not two.
  - `40 90` error list → `alarm_generic` + trigger "The unit reports an error". Gotcha: the answer
    has 18 data bytes, more than the 16 the eBUS spec allows, so `MAX_NN` is 32.
  - Explored live but not built: the filter counters read 0 and the warning-days parameter is not
    supported (see TODO); the model code reads 29, which the config doesn't know; no humidity
    sensor.

- **More read-only values, images and workflows** (2026-12-05, 0.4.0).
  - Fan speeds, preheater and frost protection (with a trigger), flow per mode, operating hours
    and total flow in the diagnostics, an adjustable read interval, reads per hour, and a hidden
    number copy of the fan mode for Insights.
  - App, device and store images from `scripts/images.mjs`; GitHub workflows copied from
    mahlkonig-sync; `homey app validate --level verified` passes.
  - Research in the pvyleta configs: the matching file for firmware 1.04.02, units of operating
    time and total flow, the `40 91` disagreement, no error-code table (docs/ebus.md).

- **Setting the fan mode** (2026-12-06, 0.5.0). Write `40 A1` approved for modes 0–3 and tested
  live with the maintainer at the unit: a mode lasts ~60 s, so the monitor holds it by writing
  every 30 s; moving the wall switch ends the hold (maintainer's choice); boost with a time;
  "back to the wall switch" (picker value and action). `fan_mode_control` shows who's in control.
  - The fan modes "auto" and "absent" were removed on request: auto can't be set and needs a
    sensor this unit doesn't have; absent is never used (the household leaves it in mode 1).
  - Debugged a hold that seemed to end too early: the live log (`homey app run --remote`) showed
    reason `requested`, i.e. "Wall switch" chosen in the picker, not a bug.

- **Filter lifetime** (2026-12-09, 0.6.0). Capabilities `filter_used` (%) and `filter_days_left`,
  and the trigger "The filter needs replacing within N days", from the `40 50 22/23/1C` counters
  in the 10-minute diagnostics.
  - Verified live on 2026-12-08, three days after the filter change of 2026-12-05: `filter_usage`
    read "3 dagen, 9000 van 432000 m³ (2%)", so both counters run (they read 0 right after the
    change). That is ~3000 m³/day (~125 m³/h), an estimate of 141 days left.
  - The estimate averages over the whole filter period, so the first days are coarse (the flow
    counter steps per 1000 m³). It is null until there is a day and some flow.
  - The trigger fires on the crossing only (run listener with the previous estimate as state), so
    a restart or the first estimate after a filter change never fires it.

- **Dashboard widget "Ventilation"** (2026-12-27, 0.7.0). Mode buttons 1–3,
  flows, temperatures, bypass and filter; live through the realtime event `renovent.updated`. See
  docs/widget.md.
  - The fan mode is read back only after the write, so the page keeps the tapped button highlighted
    until the new mode arrives.
  - Verified on the Homey (dark theme): mode 3 from the widget gave 300 m³/h. The remaining checks
    are in `TODO.md`.

- **The last change wins, within seconds** (2026-12-27, 0.7.1). A wall switch move already ended a
  hold, but it took up to 30 s to notice and another ~60 s before the unit dropped the last `40 A1`.
  Now the switch is read every 3 s during a hold and its position is written once when it moves.
  - Gotcha: that write itself makes the unit ignore the switch for ~60 s, so the monitor keeps
    following the switch for 70 s after it.
  - Found live: the unit runs at the higher of the switch and the eBUS mode, so Homey can't go below
    the wired switch (docs/ebus.md). See `TODO.md`.

- **A new mode could show up a minute late** (2026-12-27, 0.7.1; bug since 0.5.0, 43171ae). A mode
  chosen during a poll planned a read-back after 1 s, and the end of that poll replaced it with the
  next regular poll (60 s). Found through a failing CI run that only looked flaky.
