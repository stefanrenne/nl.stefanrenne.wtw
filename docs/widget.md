# The Ventilation widget

Dashboard widget `widgets/renovent/`: `widget.compose.json` (settings and api routes), `api.mts`,
`public/index.html` and `preview-{light,dark}.png` (generated, docs/images.md). It shows the state
the device already has and sets the fan mode through the device, so it adds no bus traffic of its
own beyond the approved `40 A1`.

## What it shows

- Buttons for modes 1–3. A tapped mode pulses until the unit confirms it (the mode is read back a
  second or two after the write), for at most 15 s; after that the real mode shows again. A request
  without an answer in 10 s counts as failed, so the buttons never stay locked.
- During a boost: its end time. Who controls the mode and a button back to the wall switch are left
  out on purpose (maintainer's choice); that button is on the device.
- Supply and exhaust flow, inside and outside temperature, bypass, and the filter: "dirty", else
  the days left, else the percentage used, else "OK".
- One message line: a failed action (6 s), a load error, no connection, or an error reported by the
  unit. Without a connection the buttons are locked and the last known values stay.

## Settings

`device` (autocomplete, registered in `app.mts`): the unit to show, `{ name, id: data.id }`. It can
stay empty when there is one unit.

## API

| Route | Handler | Input | Does |
|---|---|---|---|
| `GET /state` | `getState` | query `device` (optional) | returns `device.widgetState()` |
| `POST /mode` | `setMode` | body `{ device?, mode }` | `device.setFanMode()`: a hold, like the picker on the device |

Both return the `WidgetState` (`drivers/renovent-excellent/device.mts`). Errors: `widget.no_device`,
`widget.choose_device` (several units and none chosen), and those of the device
(`errors.not_connected`, `errors.mode_not_settable`, `errors.write_failed`).

## Updates

The device sends the realtime event `renovent.updated` with the whole `WidgetState` after every
monitor event that changed it (`notifyWidget()`), so the page doesn't poll. It ignores events with
another `deviceId`, and loads the state again when it becomes visible, because events are missed
while the phone sleeps.

## Page

Static HTML with inline JS, Homey's widget CSS variables and text classes. Values only go into the
page through `textContent`. Strings are `widget.*`, `fan_mode.*` and `errors.not_connected` in
`locales/`. The height follows the content: a `ResizeObserver` calls `Homey.setHeight()`, after
`Homey.ready()` (ignored before it), measured on the container because the body can be stretched to
the iframe's height.
