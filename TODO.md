# TODO

Every outstanding bug, cleanup and feature. Finished items move to `COMPLETED.md`.

Labels:
- **[read]**: only read requests (`40 22`, `40 50`) or passive listening. Approved.
- **[read, new]**: a read message we don't send yet (e.g. `40 90`). Check that it is a read in the
  ebusd config, then ask before sending it for the first time.
- **[write]**: needs the maintainer's explicit approval before anything is sent, per message.
- **[installer]**: writes an installer parameter (`40 80`). Never without explicit approval, and
  only for a concrete, approved reason.

Ids refer to `7c.renovent-excellent-400-english.csv` (docs/ebus.md). A negative ebusd divider
means "multiply": `-1000` = ×1000, `-5` = ×5.

## Next up

- [ ] **[write] Set the fan mode** (`40 A1`, `0x0000` absent, `0x000N000N` mode N). Make
  `fan_mode` setable (`uiComponent: picker`) and add the action card "Set fan mode". First a single
  live test from `bin/` with the maintainer watching the unit.
  - Find out how it interacts with the wired switch (RJ12 on X2): does the eBUS mode override the
    switch until the switch moves, or until the next `40 A1`? Read `40 22 06` (SwitchPosition)
    alongside `40 22 01` to tell them apart, and document the result in docs/ebus.md.
  - Verify by reading `40 22 01` right after the write instead of trusting the ACK.
- [ ] **[write] Temporary boost**: action "Boost to mode N for X minutes", then back to the mode
  from before. Keep the end time in the device store so a restart doesn't leave it boosting
  forever. If the mode is changed by hand during the boost, cancel the boost. Trigger "Boost
  ended".

## More from the unit

- [ ] **[read] Filter lifetime.** The filters were replaced on 2026-12-05, which reset `40 50 22`
  (days) and `40 50 23` (×1000 m³) to 0; `40 50 1C` is the notification limit (432 000 m³ =
  ~180 days at 100 m³/h). `40 50 45` (warning days) is not supported. Since 0.3.1 the counters
  show in the "Filter in use" diagnostics label. **Check around 2026-12-08** that both counters
  run; then add the capabilities "Filter used" (%) and "Filter days left" (estimated from the
  average flow), and a trigger "Filter needs replacing within N days".
- [ ] **[write] Reset the filter notification** after a filter change (`40 91`, `0x0100` filter,
  `0x0001` errors): action card plus a maintenance action "Filter replaced". It resets the counter
  in the unit, so only after approval.
- [ ] **Error codes**: `alarm_generic` and "The unit reports an error" exist (0.3.0), but the
  `40 90` format is inferred from an answer without errors. Verify it when the unit shows an error
  (or from the Brink service tool), and add a table of known codes with their meaning to the docs
  and the trigger tokens.
- [ ] **[read] Fan speed and status**: `40 22 02/03` (supply/exhaust fan rpm), `40 22 11`
  (FanStatus) as extra capabilities or diagnostics. Rpm rising at the same flow is an early sign of
  a clogged filter or a failing fan.
- [ ] **[read] Preheater and frost protection**: `40 22 0F/10` (preheater status/power) and
  `40 22 16` (FrostStatus). Capability "Frost protection active" + trigger; explains lower flows
  in winter.
- [ ] **[read] Energy estimate.** Homey energy (`measure_power` with `energy.approximation`):
  estimate the fan power from the flow (Brink datasheet curve for the Excellent 400), plus the
  preheater power when it is on. Mark it as an estimate in the UI.
- [ ] **[read] Operating hours and total airflow**: `40 50 24` (×5 hours), `40 50 25`
  (×1000 m³) as device info or a maintenance view.
- [ ] **[read] Flow per mode as read-only settings labels**: `40 50 21/01/02/03` (now 50 / 100 /
  200 / 300), read once at startup. Shows what "mode 2" means in m³/h.
- [ ] **[read] Model check at pairing**: `40 22 04` (DipswitchValue) reads 29 on this unit,
  which is not in the config's table (5 = Excellent 400 Basic). Not usable as is; find out what
  29 means before relying on it.
- [ ] **[read] CO2**, only when present: `40 22 28–2F` (CO2 sensors 1–4). Humidity is out: `40 22 20`
  answers empty on this unit (no RH sensor).
- [ ] **[read] Pressures**: `40 22 14/15` (inlet/exhaust pressure, Pa /10), diagnostics only.

## Automations (Homey flows, after the fan-mode write)

Document these as example flows in README.md; build app-side logic only where a flow can't do it.

- [ ] **Humidity boost** from Homey humidity sensors (bathroom): boost while the humidity rises
  fast or is above a threshold, back when it drops. Maybe an app setting "Boost on humidity of
  device …", since a rate of change is hard to express in a flow.
- [ ] **CO2 / air quality** from Homey sensors: mode 2 above 1000 ppm, mode 3 above 1400 ppm.
- [ ] **Presence**: absent when everyone has left, mode 1 on return; night mode on a schedule.
- [ ] **Cooking**: boost while the induction hob or extractor hood draws power (energy meter).
- [ ] **Summer night cooling**: mode 3 at night when outside < inside − 2 °C and inside > 22 °C.
  Relies on the automatic bypass (the unit decides open/closed); never write bypass settings.
- [ ] **Niko Zigbee 4-button wall switches**: buttons → absent / mode 1 / mode 2 / mode 3, long
  press = boost. Check how this combines with the wired switch so both stay usable.

## Homey app and UX

- [ ] **Dashboard widget**: airflow, mode buttons (after the write), temperatures, bypass and
  filter at a glance.
- [ ] **Pairing by discovery**: check whether the adapter announces itself over mDNS
  (`ebus-148f5c`); if so, offer it in pairing instead of typing the IP address.
- [ ] **Poll interval setting** (default 60 s, minimum 15 s).
- [ ] **Insights for the fan mode**: enum capabilities have no insights; add a hidden number
  capability, or a "time per mode" statistic.
- [ ] Driver images (`drivers/renovent-excellent/assets/images/`).
- [ ] App images (small/large/xlarge) for publishing.
- [ ] GitHub workflows (validate, version, publish) like the other apps.
- [ ] More languages (`homey-translate` skill) once the texts are stable.
- [ ] App Store publication: `--level publish` / `verified`, README.txt review, community topic.

## eBUS layer and robustness

- [ ] Confirm the CRC over escaped symbols on a live telegram that contains A9/AA, and add it as a
  fixture.
- [ ] Record a live capture that includes our own read requests (`--record` for
  `bin/ebus-read.mts`) and use it as a receiver fixture, including the Renovent's repeated
  response.
- [ ] Retries per hour (now: a running total in the "Reads" diagnostics label), and the
  Renovent's repeated responses, to judge the Wi-Fi link over time.
- [ ] One client at a time: find out whether the adapter offers a second port or a read-only
  mode. Otherwise consider a small TCP relay in the app (for ebusd or the CLIs next to the app),
  only if there's a real need.
- [ ] **Other Brink models**: the ebusd configs in https://github.com/pvyleta/ebusd-brink-hru cover
  Renovent 180/300/450, Elan, Sky and Flair. With the dipswitch check, the same driver could
  support them (other flow limits, maybe other slave addresses such as 0x3C for the 300).

## Not planned (on purpose)

- Writing installer parameters from Homey (`40 80`: flows per mode, bypass temperature,
  imbalance, inputs, Modbus). **[installer]** Possible on request for one approved change, never
  as a generic feature.
- Factory reset (`40 FF`).
- Heat-recovery efficiency: the unit exposes only inside and outside temperature, not the supply
  and exhaust air temperatures that you need for it.
