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
- [ ] **Conditions**: "Fan mode is …", "Bypass is open", "Filter is dirty" (from the existing
  capabilities; no bus traffic).

## More from the unit

- [ ] **[read] Filter lifetime.** `40 50 22` (TotalFilterDays, days in use) and `40 50 45`
  (FilterDaysBeforeWarning, default 90) → capability "Filter days left", and a trigger "Filter
  needs replacing within N days" (argument N). `40 50 23` (TotalFilterFlow, ×1000 m³) as extra
  info. The Renovent 300 notes in the dstrigl repo show the format (4 days used of 90).
- [ ] **[write] Reset the filter notification** after a filter change (`40 91`, `0x0100` filter,
  `0x0001` errors): action card plus a maintenance action "Filter replaced". It resets the counter
  in the unit, so only after approval.
- [ ] **[read, new] Errors.** `40 90` (ErrorHistory, read): `alarm_generic` + trigger "The unit
  reports an error" with the code, and a table of known codes in docs. Needs a live sample to learn
  the format (the Renovent 300 notes show 18 bytes, all zero when there is no error).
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
- [ ] **[read] Unit identity**: `40 22 00` (SoftwareVersion) and `40 22 04` (DipswitchValue:
  5 = Excellent 400 Basic, 4 = Plus) as settings labels. At pairing: read the dipswitch and warn
  when it isn't a model the app knows.
- [ ] **[read] Humidity and CO2**, only when present: `40 22 20/21` (relative humidity, humidity
  boost state; `40 50 32` says whether an RH sensor is installed) and `40 22 28–2F` (CO2 sensors
  1–4). Add the capabilities dynamically when the unit reports a sensor. The 400 Basic probably
  has none; check once.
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
- [ ] **Adapter diagnostics** with the enhanced-protocol `INFO` request (adapter only, no bus
  traffic): firmware version (0x00), Wi-Fi RSSI (0x07), bus voltage (0x05), reset cause (0x06).
  Settings labels, and a device warning (`setWarning`) for a weak Wi-Fi signal.
- [ ] **Warning instead of unavailable** when reads keep failing while the `40 A0` telegram still
  arrives (bus reachable, slave not answering), so the flows stay visible.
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
- [ ] Count retries, timeouts and repeated responses per hour and expose them (log or a
  diagnostics label) to judge the Wi-Fi link. If they're high: Ethernet, or a better spot for the
  adapter.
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
