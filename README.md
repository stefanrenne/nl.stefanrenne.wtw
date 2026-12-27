<a href="https://github.com/sponsors/stefanrenne"><img src="https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?logo=githubsponsors&logoColor=white" alt="Sponsor on GitHub"></a>
<a href="https://paypal.me/srenne1"><img src="https://img.shields.io/badge/Donate-PayPal-00457C?logo=paypal&logoColor=white" alt="Donate with PayPal"></a>

# Brink Renovent eBUS for Homey

Homey Pro app that reads and controls a Brink Renovent Excellent 400 (= Wolf CWL Excellent 400) heat-recovery ventilation unit directly over eBUS, through an eBUS adapter that speaks the ebusd enhanced protocol over TCP (tested with the eBUS Adapter Shield C6). No ebusd, MQTT or Docker needed.

Status: early development. The app shows the unit's state and sets the fan mode.

## Hardware

- eBUS on connector X1 behind the display cover (2-pin, polarity-sensitive). Menu step 8 = eBUS, step 9 = 0 (master).
- Adapter on the LAN, enhanced protocol on TCP port 9999. It accepts one client at a time.

## Adding the device

Add a device "Renovent Excellent" and enter the IP address and port (9999) of the eBUS adapter.
The app checks that the adapter answers before adding the device. You can change the address later
in the device settings.

| Value | Unit | Updated |
|---|---|---|
| Fan mode | Mode 1–3 | every minute, and within seconds of a change |
| Supply air flow | m³/h | when it changes (the unit sends it every ~5 s) |
| Exhaust air flow | m³/h | when it changes |
| Inside temperature | °C | every minute |
| Outside temperature | °C | every minute |
| Bypass | open, closed, opening, closing, … | every minute |
| Filter dirty | yes/no | every minute |
| Filter used | % of the unit's filter limit (432 000 m³ here) | every 10 minutes |
| Filter days left | estimate from the average air flow since the last filter change | every 10 minutes |
| Error | yes/no, from the unit's error list | every 10 minutes |
| Supply and exhaust fan speed | rpm | every minute |
| Preheater | on/off | every minute |
| Frost protection | active/idle | every minute |

*Filter days left* stays empty for the first day after a filter change, and is rough in the first
weeks: the unit counts the air volume in steps of 1000 m³.

The fan mode also has a hidden number version (0–4) so Insights can draw a graph of it.

Flow cards (triggers):

- **The fan mode changed**, with the tokens *Mode* (1–3) and *Mode name*.
  Also fires when the mode was changed with the wall switch.
- **The filter became dirty**.
- **The filter needs replacing within … days**, with the token *Days left*. Fires once when the
  estimate drops to that number or below.
- **The unit reports an error**, with the token *Error codes*.
- **Frost protection started** (the air flow may drop meanwhile).

Flow cards (conditions): **Fan mode is …**, **Bypass is open**, **Filter is dirty**.

## Setting the fan mode

Choose a fan mode on the device, or use the flow actions:

- **Set the fan mode to …** (1, 2, 3).
- **Boost to … for … minutes**, after which the wall switch decides again (trigger **The boost
  ended**).
- **Back to the wall switch**, also as a button on the device.

The unit only keeps a fan mode set over eBUS for about a minute, so the app sends it again every
30 seconds for as long as it should stay. **The last change wins**: moving the wall
switch ends a mode or boost set from Homey, and the unit follows the switch within a few seconds. **Homey can't go below the wall
switch**: the unit itself runs at the higher of the two. Leave the wall switch on 1 to have every mode
available in Homey. "Controlled by" on the device shows whether the wall switch, Homey or a
boost is in charge. After a restart of the app the wall switch decides again, and if the app stops
the unit returns to the wall switch by itself within a minute.

The app sends nothing else to the unit: no installer settings.

## Dashboard widget

The **Ventilation** widget has buttons for modes 1, 2 and 3, and shows the air flow, temperatures,
bypass and filter, and the end time of a boost. A mode set in the widget works
like one set on the device: the last change wins, and *Back to the wall switch* is on the device.
With more than one unit, choose which one to show in the widget settings.

## Diagnostics

The device settings show diagnostics: the firmware of the unit and the adapter, the filter usage,
the flow per fan mode, the operating hours and total air volume, the adapter's Wi-Fi signal, the
eBUS voltage, and how many reads succeeded (in total and in the last hour). You can set how often
the app reads the unit (every 60 s by default). The device shows a warning when the
Wi-Fi signal is weak, or when the unit stops answering while the air flow still comes in.

The app reads these values by sending read requests on the bus as an extra eBUS master (address
0x31).

The adapter accepts one connection at a time. While the device exists, other programs (ebusd, the
listener below) cannot connect.

## Listening to the bus (development)

Disable the app first: the adapter accepts only one client
(`homey api apps disable-app --id nl.stefanrenne.wtw`).

```bash
node bin/ebus-read.mts 01 07 08   # read fan mode and temperatures (read requests only)
```

```bash
npm ci
npm run listen -- --host 192.168.40.248 --changes
```

See [docs/ebus.md](docs/ebus.md) for the protocol details and the message table.

## Disclaimer

This app is not made by, affiliated with or endorsed by Brink Climate Systems or Wolf. Use it at
your own risk. The app only sets the fan mode and never changes the installer settings of the unit.

## Credits

- [ebusd](https://github.com/john30/ebusd) by john30, for the enhanced adapter protocol.
- [ebusd-config-brink-renovent-excellent-300](https://github.com/dstrigl/ebusd-config-brink-renovent-excellent-300)
  by dstrigl, for the Renovent message definitions.
