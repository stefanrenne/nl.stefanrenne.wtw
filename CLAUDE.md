# CLAUDE.md

Homey Pro app (SDK v3, TypeScript, `platforms: ["local"]`) `nl.stefanrenne.wtw` for a **Brink Renovent Excellent 400** heat-recovery ventilation unit (identical to the Wolf CWL Excellent 400). It talks **eBUS directly** to an eBUS Adapter Shield C6 over TCP (ebusd enhanced protocol, port 9999). No ebusd, MQTT or Docker in between.

## Commands

```bash
npm test            # type-check test/ + vitest run
npm run lint        # eslint on **/*.mts
npm run build       # tsc → .homeybuild/
npm run listen -- --changes          # read-only live bus listener (see docs/ebus.md)
node bin/ebus-listen.mts --replay test/fixtures/capture-idle.bin
homey app validate --level debug
```

Node ≥ 22.18 runs the `.mts` sources directly (type stripping), so the CLI needs no build. Therefore: **erasable TypeScript only** (no `enum`, no parameter properties, no namespaces; `erasableSyntaxOnly` enforces it) and relative imports use the **`.mts` extension**; `rewriteRelativeImportExtensions` turns them into `.mjs` in the build.

## Layout

- `lib/ebus/`: the eBUS layer. **Must not import `homey`.** Pure reducers where possible (`enhanced` decoder, SYN framer, `parseSegment`), with the I/O (`connection.mts`) kept separate.
- `bin/ebus-listen.mts`: CLI listener. Never writes to the bus.
- `app.mts`, `.homeycompose/`, `drivers/` (to come): Homey side. `app.json` is generated from `.homeycompose/`; don't edit it by hand.
- `test/`: vitest, one file per layer. `test/fixtures/*.bin` are raw adapter captures made with `--record`.
- `docs/ebus.md`: protocol notes, addresses, message table, observations from the live bus.

## Rules

- **Read-only first.** Nothing writes to the bus until reading is stable and the user agreed.
- **Never send writes for installer parameters** (PB/SB `40 80`: flows, bypass settings, addresses, Modbus, …; `40 FF` factory reset) without the user's explicit approval. Setting the fan mode (`40 A1`) is the only write planned for the app, and only after approval.
- Every change comes with tests; real telegrams from the unit are preferred fixtures.
- Functional style where it fits.
- `TODO.md` tracks what's left.
