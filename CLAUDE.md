# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

A Homey Pro app that reads and controls a **Brink Renovent Excellent 400** heat-recovery
ventilation unit (identical to the Wolf CWL Excellent 400, so Wolf documentation and ebusd configs
apply). The app talks **eBUS directly** to an eBUS Adapter Shield C6 on the LAN, over TCP port 9999
with the ebusd **enhanced protocol**. No ebusd, MQTT or Docker in between. The adapter accepts one
client at a time. One driver (`renovent-excellent`), one dashboard widget (`renovent`), no settings page. TypeScript as ES
modules (`.mts`, imported with **`.mts` extensions**, see below), Node 22, `platforms: ["local"]`.

Status: the device shows the flows it hears on the bus, reads fan mode, temperatures, bypass,
filter and more with read requests as master 0x31, and sets the fan mode (`40 A1`, held by
resending; the wall switch wins). See `TODO.md` for what's left.

## Commands

```bash
npm run build                                   # tsc into .homeybuild/
npm run lint                                    # eslint (flat config, typescript-eslint)
npm test                                        # type-check the tests, then vitest run
npm run test:watch
npx vitest run test/telegram.test.mts           # one file
npx vitest run -t "NAK"                         # tests by name
homey app validate --level verified             # what CI runs, after lint and test
homey app run                                   # run on a Homey Pro in debug mode
npm run listen -- --changes                     # read-only live bus listener (docs/ebus.md)
node bin/ebus-listen.mts --record cap.bin       # also save the raw adapter bytes (test fixture)
node bin/ebus-listen.mts --replay cap.bin       # decode a capture offline
node bin/ebus-read.mts 01 07 08                 # read requests 40 22 <id> (or --pbsb 4050); nothing else
homey api apps disable-app --id nl.stefanrenne.wtw   # free the adapter for the CLIs (enable-app after)
npm install --no-save sharp && node scripts/images.mjs  # regenerate every icon and image (docs/images.md)
```

Node ≥ 22.18 runs the `.mts` sources directly (type stripping), so `bin/` needs no build. That is
why the code uses **erasable TypeScript only** (no `enum`, parameter properties or namespaces;
`erasableSyntaxOnly` enforces it) and relative imports with the `.mts` extension, which
`rewriteRelativeImportExtensions` turns into `.mjs` in the build.

## Safety: what may go on the bus

- **Read requests are approved** (2026-12-05): `40 22 <id>`, `40 50 <id>` and `40 90` as master
  0x31. `bin/ebus-read.mts` refuses any other PB/SB; keep it that way. Adapter-only commands
  (`INIT`, `INFO`) put nothing on the bus and are fine.
- **The fan-mode write `40 A1` is approved** (2026-12-06) for modes 0–3, and only that write.
  `bin/ebus-set-mode.mts` can send nothing else. `40 91` (reset notifications) and every `40 80`
  installer parameter still need their own approval. The listener
  (`bin/ebus-listen.mts`) never writes, not even to the adapter.
- **Never send installer-parameter writes** (PB/SB `40 80`: flows, bypass settings, addresses,
  Modbus, …) or a factory reset (`40 FF`) without the maintainer's **explicit approval** for that
  specific write. The fan mode (`40 A1`) and the filter-notification reset (`40 91`) are the only
  writes the app is meant to send, and only once approved.
- The app's own master address is `0x31` (slave `0x36`). Never use `0x77` (the Renovent).
- The adapter takes one client: stop the CLI before the Homey app connects, and vice versa.

## Tests are required

**Every feature and every bug fix must come with new unit tests, or extend the existing ones, in
the same change.** A change is not done until `npm test` and `npm run lint` pass. For a bug fix,
add a test that fails without the fix and name it with the regression commit, for example
`(regression <hash>)`. When you fix a bug that has an `it.todo(...)`, replace the todo with a real
test. Put tests in the file that matches the layer you changed: `test/crc.test.mts` (CRC),
`test/master.test.mts` (the transaction state machine), `test/adapterInfo.test.mts` (INFO and
`40 90` parsers), `test/bus.test.mts` (`createBus` against
the fake adapter and slave),
`test/enhanced.test.mts` (enhanced protocol), `test/telegram.test.mts` (framer, addresses,
`parseSegment`), `test/renovent.test.mts` (message decoding), `test/receiver.test.mts` (the whole
pipeline and live captures), `test/monitor.test.mts` (`flowsFromTelegram`, `probe`, `STATUS_READS`, `startMonitor`),
`test/device.test.mts` (the device with a stub monitor, and once end to end), `test/driver.test.mts` (pairing), `test/widget.test.mts` (widget API and unit picker), `test/manifest.test.mts` (compose files, translations, versions).
Only change existing assertions when the behaviour change is intended, and say so in the commit.
See docs/testing.md.

Fixtures are **real bus traffic** from this unit: the telegrams in `test/helpers.mts` (`OBSERVED`)
and raw adapter captures in `test/fixtures/*.bin` (made with `--record`). Prefer a real capture
over a hand-built telegram; when a test has to build one (`block()`), say why. Bus traffic holds no
personal data, but never commit the adapter's credentials or Wi-Fi details.

## Outstanding work

**`TODO.md` (repo root) is the single source of truth for what's left to do.** Check it at the
start of each session. Finished items are archived with their full context (root causes, gotchas,
verification notes) in `COMPLETED.md`. Check there before re-investigating anything that sounds
familiar.

When you find a bug or loose end that you're not fixing right now, add it to `TODO.md`. When you
finish an item, move it to `COMPLETED.md` in the same change. The "Known issues" sections in
`docs/` describe current behaviour; `TODO.md` tracks the fix. Update both.

## Reference docs

- `docs/ebus.md`: the eBUS layer: the pipeline, the enhanced protocol, framing, CRC, addresses,
  the Renovent message table (PB/SB, ids, types), what was observed on the live bus, and the CLI.
  Read it before touching `lib/ebus/`.
- `docs/device.md`: the `renovent-excellent` device: pairing and the adapter probe, settings,
  availability, capabilities, and the one-client limit.
- `docs/widget.md`: the Ventilation dashboard widget: what it shows, its API, live updates and page.
- `docs/requirements.md`: what the app must do, including the maintainer's decisions.
- `docs/testing.md`: test setup, helpers, fixtures and conventions.
- `docs/images.md`: the app icon, device icon and store images, and how `scripts/images.mjs`
  generates them.

**Every change must update `docs/`.** In the same change as the code, update the affected
`docs/*.md`. If the change introduces an area that no existing file covers (the device, flow cards,
images, …), create a new `docs/<topic>.md` and add it to the list above. Docs describe current
behaviour, not history (history goes in `.homeychangelog.json`). A change is not done until the
docs match the code.

## User-facing docs: keep them in sync with feature changes

The files below describe the app to end users. They **must be updated whenever a user-visible
feature changes** (a new flow card or token, capability, device setting, supported unit, changed
polling or boost behaviour):

- `README.md` is the full GitHub-facing doc (hardware, installation, every value, card, token and
  setting, limitations, disclaimer, credits). `docs/` is the developer reference; README.md is the
  user-facing explanation.
- `README.txt` is the Homey App Store description, and `README.nl.txt` is its translation. Plain
  text, no markdown, non-technical, and consistent with README.md. **Keep it very short: two
  paragraphs on the core value proposition, then the closing community/GitHub pointer.** Do NOT
  grow it into feature lists: no per-card breakdowns, settings detail, requirements or how-to
  steps. All of that belongs in README.md. App Store Guidelines 1.3 reject descriptions that
  accumulate those sections. When a new feature lands, update README.md and leave the README*.txt
  files alone unless the core pitch itself changed. If it did, update both languages together.

The README must keep the disclaimer that the app is not made by Brink or Wolf, and the credit to
the ebusd project and the ebusd configuration by dstrigl it takes the message definitions from.

When finishing a feature, check both before committing.

## Homey Compose: never edit `app.json` directly

`app.json` is generated by `homey app build` from:

- `.homeycompose/app.json` (id, version, name, images, contributors)
- `.homeycompose/capabilities/*.json` (custom capabilities, each with an `icon` in
  `assets/capabilities/<id>.svg`: filled shapes only; Homey fills every shape and ignores strokes,
  `fill="none"` and masks, so lines are drawn as thin filled capsules and holes as `evenodd`)
- `drivers/<id>/driver.compose.json` (class, capabilities, pairing views; the custom pair view is
  `drivers/<id>/pair/connect.html`)
- `drivers/<id>/driver.settings.compose.json` (device settings: adapter host and port)
- `drivers/<id>/driver.flow.compose.json` (flow cards: device cards, so the device argument is
  added automatically). Card ids are app-wide.
- `widgets/<id>/widget.compose.json` (widget settings and api routes)

## Architecture

- **`lib/ebus/`** is the only code that talks to the adapter and has **no Homey imports**, so it
  runs and is tested on its own (`lib/ebus/index.mts` is its public surface). The stages are pure
  reducers with the state threaded explicitly; only `connection.mts` does I/O.
  - `enhanced.mts`: `decodeByte(state, byte) → [state, events]` for the adapter's byte stream
    (raw bytes < 0x80, otherwise `0xC0|cmd<<2|data>>6` + `0x80|data&0x3F`), and `encode()` for
    host commands. A lost second byte gives a `framing-error` event; decoding continues.
  - `telegram.mts`: the SYN framer (discards everything before the first SYN, since we may connect
    mid-telegram) and `parseSegment()`: unescaping, CRC per part, ACK/NAK, the single repeat after
    a NAK, the slave response. Results are `{ ok: true, telegram } | { ok: false, reason, raw }`;
    it never throws on bus data.
  - `crc.mts`: CRC-8, polynomial 0x9B, over the **escaped** wire symbols.
  - `receiver.mts`: chains decoder → framer → parser (`receive()` pure, `createReceiver()` for
    socket callbacks). It inserts our master address after STARTED/FAILED, because the adapter
    doesn't echo it.
  - `connection.mts`: the TCP socket with keepalive, an idle watchdog (10 s without data means a
    dead link: a healthy bus sends SYN about 22 times a second) and reconnect with exponential
    backoff 1 s → 30 s. It never logs; it reports status through a callback.
  - `renovent.mts`: the message table (`40 A0` flows, `40 22 <id>` status, `40 A1` fan mode) and
    `decodeTelegram()`. Only decodes; there is no write code yet.
  - `master.mts`: one master-slave transaction as a pure state machine over adapter events:
    `START`, one `SEND` pair per symbol after the previous echo, slave ACK/NAK, response with CRC,
    our ACK, and **no SYN** (docs/ebus.md "Active master" explains each of these live findings).
  - `bus.mts`: `createBus()`: connection + receiver + a queue of requests run through
    `master.mts`, with timeouts (1 s arbitration, 300 ms per step) and two retries. Refuses 0x77
    and non-master addresses as its own address. Also `init()` / `info()` for the adapter itself
    (INFO needs `INIT 0x01` first) and `stats` (ok / failed / retries).
  - `adapterInfo.mts`: parsers for the INFO answers (version, Wi-Fi RSSI, bus voltage, …).
- **`scripts/images.mjs`**: generates every icon and image (docs/images.md).
  - `format.mts`: one-line rendering of events for the CLI and logs.
- **`bin/ebus-listen.mts`**: the read-only listener CLI on top of `lib/ebus/`.
- **`lib/renoventMonitor.mts`** (no Homey imports) owns one `createBus()` and turns the bus into
  `RenoventState` updates: flows from `40 A0`, and the `STATUS_READS` (`40 22`: fan mode,
  temperatures, bypass, filter, fan speeds, preheater, frost) right after connecting, every
  `poll_interval` (60 s) and 1 s after the flows change; every 10 min the error list (`40 90`),
  the unit firmware, flow per mode, operating hours, total flow, filter counters and the adapter
  diagnostics (after `INIT 0x01`), with read statistics over the last hour (`statsWindow`). After `stop()` it reports
  nothing. It also holds a fan mode chosen in Homey (`setFanMode`, `boost`, `followSwitch`):
  `40 A1` every 30 s, released when the switch position (`40 22 06`, read every 3 s) changes, a boost
  ends or something else is chosen (the last change wins; the switch position is then written once); reported through `onControl`.
- **`drivers/renovent-excellent/driver.mts`**: pairing. Validates the form (`parseAdapter`), probes
  the adapter (`probe()` in `connection.mts`) and offers one device with a random UUID as id and
  host/port as settings.
- **`drivers/renovent-excellent/device.mts`**: a thin wrapper around `startMonitor()`. Connection
  status → availability; state → the capabilities in `CAPABILITIES` (only on change), firing
  `fan_mode_changed`, `filter_dirty`, `unit_error` and `frost_protection_started`; keeps the
  hidden `fan_mode_level` (a number, for Insights) in step with `fan_mode`; poll health and Wi-Fi → warnings;
  diagnostics → label settings; host/port/poll_interval change → restart; adds missing capabilities on
  init. The `fan_mode` picker, the `follow_switch` button and the actions call `setFanMode` /
  `boost` / `followSwitch`;
  `fan_mode_control` shows who's in control. `driver.mts` registers the condition and action cards. `probe` and `startMonitor` are injectable fields for tests.
- **`widgets/renovent/`**: the dashboard widget. `api.mts` calls `widgetState()` and
  `setFanMode()` on the device; the device pushes changes as the realtime event `renovent.updated`.
- **`app.mts`**: the Homey app; registers the widget's unit picker.

## Translations

Supported languages: English (`en`) and Dutch (`nl`), from `locales/`. User-facing strings live in
`locales/*.json` (errors, pairing messages, labels) and in every compose file
(`.homeycompose/**`, `drivers/**/driver*.compose.json`). Update all languages in the same change;
`test/manifest.test.mts` fails on a missing translation or a locale key that exists in one language
only. The `homey-translate` skill covers adding a language.

## Releasing

**Every publication needs a new version number.** The version lives in **three** places, and all
three must be bumped together:

1. `.homeycompose/app.json` is the source of truth. Everything else follows it.
2. `app.json` is generated. Refresh it with `homey app build` after step 1 and commit the
   regenerated file.
3. `package.json` is **purely cosmetic, so keep it in sync.** Nothing reads it: the Homey CLI only
   uses the dependency list, and no app code reads a version. Update it with
   `npm version <x.y.z> --no-git-tag-version`, which also updates the root of `package-lock.json`.
   Never run plain `npm version`, which also creates a commit and a git tag.
   `test/manifest.test.mts` checks that the three match.

Then add the release's entry to `.homeychangelog.json` (en and nl). Use user-facing wording that
describes what changed for the user, not the commit subjects, and skip anything that only touches
docs. Run `homey app validate --level publish` before committing.

Workflows in `.github/workflows/` (the same as the other apps):

- `homey-app-validate.yml` runs on every push and PR: `npm install`, `npm run lint`, `npm test`,
  then `homey app validate --level verified`. It also auto-merges Dependabot PRs that pass.
- `homey-app-version.yml` (manual, inputs `version` = major/minor/patch and `changelog`) bumps the
  version with `athombv/github-action-homey-app-version` (after lint and test), syncs `package.json`
  with `npm version … --no-git-tag-version`, commits, tags and creates a GitHub release.
- `homey-app-publish.yml` (manual) runs `npm install`, lint and test, and publishes with
  `athombv/github-action-homey-app-publish`. It needs the `HOMEY_PAT` secret, which the maintainer
  has to add to the repository first.

Each published version stands on its own. `homey app publish` uploads it as a **test** version
that is reachable only by its own link, and **certifying it promotes that version to live**,
auto-updating every existing install. Treat a publish as "this is going to all users shortly"
rather than as a private build. Publishing never overwrites anything: an older version is
superseded only when a newer one is certified.
