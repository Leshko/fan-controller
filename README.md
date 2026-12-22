# Fan Controller

Controls RF ceiling fans from a Raspberry Pi. The Pi replays each remote button
with [rpitx](https://github.com/F5OEO/rpitx)'s `sendook`; this app puts a web UI
and Home Assistant in front of that.

- **Any number of fans**, added and edited in the web UI.
- **Home Assistant** finds each fan by itself (a fan entity and a light entity)
  through MQTT discovery. No YAML.
- **A link per fan**: `http://<pi>/fan/<id>` opens just that fan's controls, for
  anyone on the network.
- **Toggle lights done right.** A remote with one light button cannot say "on"
  or "off", so the app remembers which it is and only presses the button when
  the light has to change. "Off" twice no longer turns it back on.
- **Advanced → Sync state** corrects what the app remembers *without
  transmitting*, for when someone used the real remote.
- **Record codes from the remote** with a USB radio receiver plugged into the
  Pi: press *Record*, hold the button, and the code is filled in.
- **Any button the remote has**: besides the light and the speeds, add the rest
  (dimming, colour temperature, timers, reverse) as buttons of their own.
- **Over-the-air updates** from GitHub Releases, with automatic rollback if a
  new version will not start.

## Install on the Pi

You need a Pi with rpitx already working (`sendook` built), or a
[CC1101 module](#transmitting-with-a-cc1101-module). Then, on the Pi:

```sh
curl -fsSL https://raw.githubusercontent.com/Leshko/fan-controller/main/deploy/install.sh | sudo bash
```

That is the whole install. The script:

1. installs Node.js 22 if it is missing (including on a Pi Zero / Pi 1),
2. downloads the newest release and checks it against its SHA-256,
3. creates a `fancontroller` service account that may run two things as root:
   `sendook` (rpitx needs root to drive the radio) and a script that only turns
   SPI on, for a [CC1101 module](#transmitting-with-a-cc1101-module),
4. registers a systemd service, so the app **starts on every boot** and is
   restarted if it ever stops,
5. installs the tools for a USB radio receiver (`rtl-sdr`, `hackrf`) and lets
   the service account use one,
6. prints the address to open.

It picks port 80 when nothing else is using it (so links are just
`http://<pi>/…`) and 3000 otherwise; set `PORT=…` to choose. If `sendook` is not
in a usual place (`~/rpitx/sendook`), pass `SENDOOK_PATH=/path/to/sendook`.
Running the script again upgrades in place and keeps fans and settings.

```sh
sudo journalctl -u fancontroller -f      # logs
sudo systemctl restart fancontroller     # restart
sudo bash /opt/fancontroller/current/deploy/install.sh --uninstall   # remove (keeps data)
```

### Coming from the original script

The first start creates the original fan ("Ceiling Fan") with the same codes and
radio settings, so it works straight away. Stop the old `App` script on the Pi so
the two do not both act on the fan. Home Assistant gets new entities through
discovery; the old `fan/speed`, `fan/stop` and `light` topics are not used any
more, so point automations at the new entities and remove the old MQTT YAML.

## Set up

Open the address the installer printed.

- **Settings → Home Assistant (MQTT)**: tick *Connect*, enter the broker
  (`mqtt://<broker>:1883`) and save. Each fan shows up in Home Assistant as a
  device with a fan and a light.
- **Add fan**: name it, enter how its remote transmits (frequency, symbol
  lengths, repeats) and the code for each button. Codes are the same strings of
  `0`s and `1`s you would give `sendook`. *Test* next to a code sends it
  immediately. *Start from an existing fan* copies everything from a fan of the
  same make.
- **Share** on a fan copies its link.

### Recording codes from a remote

Plug an **RTL-SDR** or a **HackRF** into one of the Pi's USB ports. Within a few
seconds, and without reloading, the *Fans* page, *Settings* and the fan form show
that it is connected (or what is wrong with it), and the fan form shows a
*Record* button beside every code.

1. Enter the frequency the remote uses. If you do not know it, hold any button
   on the remote and press **Find frequency**: the app listens on the usual
   bands (304, 315, 390, 418, 434, 868 and 915 MHz) and fills it in.
2. Press **Record** beside a code, then hold that button on the remote, within
   a metre of the receiver, until the bar fills (about five seconds).
3. The code appears with how many times it was heard. The first recording also
   sets the symbol length and the pause between repeats.
4. Press **Test** to send it back out and watch the fan.

Things the form tells you, and what they mean:

- *Only heard once or twice*: record it again. Getting the same code twice is
  the check that it is right.
- *Differs from the code that was here*: if the same button gives a different
  code on every press, the remote uses rolling codes and cannot be replayed.
- *Nothing heard*: the button was not held long enough, the remote is too far
  away, or the frequency is wrong.

Many remotes also send a frame that is the same for every button. The app spots
it once two or more buttons have been recorded and leaves it out, correcting an
earlier code if it had picked that frame.

The last six recordings are kept in `/opt/fancontroller/data/recordings/` as raw
8-bit IQ samples (`.cu8` from an RTL-SDR, `.cs8` from a HackRF), and a warning
in the form links to its recording, so an unclear one can be opened in a tool
such as Universal Radio Hacker.

Only on-off keyed remotes are understood, which is what `sendook` can send. A
receiver not on the list of known USB ids can be forced with
`CAPTURE_DEVICE=rtl-sdr` (or `hackrf`) in `/etc/default/fancontroller`.

### Buttons that are not the light or a speed

Under **Other buttons** in the fan form, add one row per remaining button on the
remote, name it and record or type its code. Each becomes a button on the fan's
controls and a button entity on the fan's device in Home Assistant. Pressing one
sends its code; the app does not track what it did.

Each button can be given an icon from a built-in set (light, dimmer, brighter,
colour temperature, timer, breeze, reverse, power and more). It is shown on the
fan's controls, and Home Assistant gets the matching Material Design icon.

If the remote has a single power button rather than a real "off", tick *This is
a power button* under the fan off code. The app then presses it only while the
fan is running, for the same reason a toggle light is tracked.

### When the light is out of step

With a toggle light the app only knows what it has sent. If someone uses the
original remote, the app's idea of on/off is now upside down. Open **Advanced**
on the fan and set *Light is really* to what you see. Nothing is transmitted;
Home Assistant is updated too.

### Following the real remote

To stop that happening in the first place, leave the USB receiver plugged into
the Pi and tick **Listen for this fan's remote** at the bottom of the fan's
**Edit** page. The receiver then listens around the clock. When someone presses
a button on the remote, the app recognises the code and moves its own state
along (light, speed, off) without transmitting anything, and Home Assistant
follows. It is off for every fan until you turn it on.

- What the app itself sends is ignored: the receiver hears those codes too, but
  anything heard while the app is on the air (and for a second after) is not
  counted as a press.
- A button held down counts once.
- The fan's **Edit** page and **Settings → USB receiver** show whether the
  receiver is listening, on which frequency, and what it last heard.
- One receiver listens on one frequency at a time, about 250 kHz wide. Fans
  whose remotes share a frequency are all followed; a fan on another band
  (say 433.92 MHz beside one on 303.9 MHz) is not, and the app says which. It
  picks the frequency that covers the most fans, the first fan winning a tie.
  *Take turns between frequencies*, below, covers the others too, at a price.
- Recording a code or *Find frequency* borrows the receiver for a few seconds
  and listening carries on afterwards.
- It only knows the buttons it has codes for, and only the ones it tracks:
  the light, off and the speeds. *Other buttons* are recognised but change
  nothing.

A press the receiver does not hear (remote out of range of the Pi, two remotes
at once) still leaves a toggle light out of step, so *Advanced* above remains
the way to put it right.

#### Hearing the remote from further away

The app listens two ways at once: across the whole band, and through a narrow
filter on each fan's own frequency, where far less background noise competes
with the remote. The narrow one picks up presses roughly three times fainter,
as long as the fan's frequency is set to within about 50 kHz of what the remote
really sends (**Record** measures it and offers to correct it).

*Last heard* shows how clearly each press came through, in dB above the
background: around 6 is the least that can be decoded, 12 and up is
comfortable. Press the remote from each room to see where it reaches. Then, in
order of what helps most:

- An antenna of the right length: a quarter wave is about 24 cm at 303.9 MHz
  and 17 cm at 433.92 MHz. The one sold with most RTL-SDR sticks is cut for TV.
- Put it high, upright and central, away from the Pi, power supplies and
  screens. A USB extension cable moves the whole stick without losing signal.
- **Settings → USB receiver → Listening gain**: *High* or *Highest* instead of
  the tuner's own choice. It amplifies noise as well, so judge it by the
  figure, not by the name.

#### Fans on different bands

**Settings → USB receiver → Take turns between frequencies** makes the
receiver listen to each band for about three seconds in turn. Every fan is then
covered, but only part of the time: a quick press is missed whenever the
receiver is on another band, which with two bands is more often than not.
Holding the button for about five seconds always gets through. After hearing a
press it stays on that band for ten more seconds (at most thirty in a row),
since one press is usually followed by another. Leave it off, which is the
default, to follow one band without gaps.

**Give priority to** (same place) names the fan whose remote matters most.
When taking turns, its frequency gets about twelve seconds between every
three-second turn of another, so most of its presses are heard, and most of
the others' are not unless the button is held (up to fifteen seconds). With
taking turns off, the priority fan's frequency is simply the one listened to,
rather than the one that covers the most fans.

## Transmitting with a CC1101 module

Out of the box the Pi makes the radio signal on a bare pin (GPIO4) with rpitx.
That needs no hardware, but the signal carries strong harmonics and its strength
is fixed. A CC1101 board has a real transmitter with adjustable power. Get a
3.3 V one for 433 MHz with an antenna. The chip covers 300-348, 387-464 and
779-928 MHz; away from the frequency the board is built for, reach is shorter.

Wire it with the Pi unplugged, going by the labels on the board (the order of
the pins differs between boards). Pin 1 of the Pi's header is at the end farthest
from the USB ports (its pad is square); pins 17 to 24 are the 9th to 12th pairs,
about the middle of the header. Odd pins are the inner row, even pins the row
along the board's edge.

| CC1101 | Pi pin | |
| --- | --- | --- |
| VCC | 17 | 3.3 V. **Never 5 V**: that destroys it |
| GND | 20 | ground |
| MOSI / SI | 19 | GPIO10 |
| MISO / SO (GDO1) | 21 | GPIO9 |
| SCK | 23 | GPIO11 |
| CSN | 24 | GPIO8 |

GDO0 and GDO2 are not used. Take the old antenna off GPIO4 (pin 7), and attach
the module's own before transmitting.

The rest is done from the app: **Settings → Radio → Set up a CC1101 module**
shows this wiring, turns SPI on, looks for the module, and tries each fan at the
power you choose. Start low and raise it only if a fan does not respond. Codes
and fans stay as they are, and the same page goes back to the Pi's own pin.

Each fan can also pick its own transmitter, under **Send through** in its radio
settings; otherwise it uses the one chosen here. A 433 MHz board sends weakly
on other bands, so a fan at 304 MHz may do better through the Pi's own pin while
the rest use the module. Wire a second antenna for that: the case's lid has a
hole for a panel-mount SMA jack beside the module's, its center pin to pin 7
(GPIO4) and its body to ground at pin 9.

### A case to print

[`web/public/case`](web/public/case) has a case for a Raspberry Pi 3B or 3B+ that
holds the module in its lid, with the antenna out of the back above the ports.
The same files can be downloaded from the module setup page.

![The case from all sides](web/public/case/preview.png)

| File | |
| --- | --- |
| [`1-fit-test.stl`](web/public/case/1-fit-test.stl) | Print this first: it shows whether your module fits |
| [`2-base.stl`](web/public/case/2-base.stl) | Holds the Pi |
| [`3-lid.stl`](web/public/case/3-lid.stl) | Holds the module |
| [`4-module-clamp.stl`](web/public/case/4-module-clamp.stl) | Spare; the fit test includes one |
| [`fan-pi-case.scad`](web/public/case/fan-pi-case.scad) | The design, for [OpenSCAD](https://openscad.org): every size can be changed |

It is made for the blue boards of about 30 × 15 mm with an SMA connector. They
differ, and this design has not been printed yet, so start with the fit test.
Print in PETG, as the files are turned, without supports. It takes M3 screws with
Allen-key heads, which cut their own thread: four of 20 mm close the case, and
two of 6 mm go through the module's holes, or two of 8 mm through the clamp if
M3 does not fit them.

The same case also comes for 1U of a 10 inch rack, with the ports and the antenna
in front. Print these instead of the base and lid above:

![The rack version, from the front and from behind](web/public/case/rack.png)

| File | |
| --- | --- |
| [`rack-1-base.stl`](web/public/case/rack-1-base.stl) | Holds the Pi |
| [`rack-2-lid.stl`](web/public/case/rack-2-lid.stl) | Holds the module |
| [`rack-3-faceplate.stl`](web/public/case/rack-3-faceplate.stl) | 254 mm wide; turned to fit a 220 mm bed corner to corner |

Four more M3 screws, 12 mm long, hold the faceplate to the case. It is made for
racks with 236.5 mm between the left and right screws. Some racks sold as
10 inch are wider: measure yours, and change `rack_holes` and `panel_width` in the
design if it differs.

### Controllers installed before 2.4.0

A controller installed before this existed needs the installer run once more, so
that the app is allowed to turn SPI on:

```sh
sudo bash /opt/fancontroller/current/deploy/install.sh
```

## Updates

Updates come from this repository's GitHub Releases.

To publish one, push a version tag:

```sh
git tag v2.1.0
git push origin v2.1.0
```

GitHub Actions tests, builds and attaches `fancontroller-2.1.0.tar.gz` and its
checksum to a release. Each Pi checks every few hours and installs it by itself.
To decide for yourself, untick *Install updates automatically* under **Settings →
Software update** and use **Check for updates → Install** there.

Installing downloads the release, verifies the checksum, unpacks it beside the
running version, switches over and restarts (a few seconds). Fans and settings
live outside the release and are untouched. If the new version does not stay up,
the launcher goes back to the previous one after three attempts and Settings
says so.

## Opening it away from home through Home Assistant

The controller has no login of its own, so don't forward a port to it. Put it
behind Home Assistant instead: it then shows in HA's sidebar as **Fans**, needs
your HA login, and works wherever HA does (Nabu Casa, your own HTTPS address,
the app).

This needs Home Assistant OS (or Supervised), for its add-ons ("apps"). The
add-on in `deploy/ha-addon/fan_proxy` is a small nginx proxy that forwards HA's
ingress to the Pi and accepts connections only from HA itself.

1. Copy the `fan_proxy` folder into the add-ons folder on the HA box. With the
   *Terminal & SSH* app, that folder is `/local_apps` (`/addons` on older
   versions). A Samba share or the *Studio Code Server* app also work.
2. In **Settings → Apps → App store**, open the menu, choose **Check for
   updates**, then install **Fan Controller Proxy** from *Local apps*. The first
   install builds it on the HA box and can take ten minutes.
3. On its **Configuration** tab, set `server` to the Pi's address if it is not
   `http://192.168.86.196`. Start it, and turn on **Show in sidebar**.

Drag **Fans** where you want it in the sidebar (Edit sidebar, from the menu
under your name).

The controller reads the `X-Ingress-Path` header HA sends and serves the page
under that path, so nothing needs setting on the Pi. *Copy link* opened this
way gives a Home Assistant link, which asks for an HA login. Any HA user can
open the panel; set `panel_admin: true` in the add-on's `config.yaml` to limit
it to admins.

## MQTT topics

Home Assistant uses these through discovery; they are listed for automations and
debugging. `<base>` is `fancontroller` unless changed in Settings.

| Topic | Direction | Payload |
| --- | --- | --- |
| `<base>/status` | out | `online` / `offline` |
| `<base>/<id>/fan/set` | in | `ON` / `OFF` |
| `<base>/<id>/fan/state` | out | `ON` / `OFF` |
| `<base>/<id>/fan/percentage/set` | in | speed number, `1` = slowest, `0` = off |
| `<base>/<id>/fan/percentage/state` | out | speed number |
| `<base>/<id>/light/set` | in | `ON` / `OFF` |
| `<base>/<id>/light/state` | out | `ON` / `OFF` |
| `<base>/<id>/button/<button>/press` | in | `PRESS` |

State topics are retained.

## Development

Node.js 22 is needed (the Angular CLI wants 22.12 or newer).

```sh
cd server && npm install && npm run start:dev     # API on http://localhost:3000
cd web && npm install && npm start                # UI on http://localhost:4200, proxies /api
```

Off a Pi the radio is in *dry run*: transmissions are logged, not sent. Fans and
settings are written to `server/data/`.

There is no receiver off the Pi either. To work on recording, start the server
with `CAPTURE_FILE` set to a recording (for instance one of the `.complex16s`
files here, which are 1 MS/s; set `CAPTURE_FILE_RATE` for another rate). Every
*Record* then decodes that file.

```sh
cd server
npm test            # unit tests
python3 test/cc1101_test.py   # the CC1101 sender, against a pretend chip
npm run test:e2e    # the API, MQTT against a real broker, and the updater
```

To build a release by hand: build both projects, then
`bash deploy/package.sh 2.1.0` writes `out/fancontroller-2.1.0.tar.gz`, which
`sudo bash deploy/install.sh <file>` installs.

## Layout

```
server/    NestJS API: fans, radio, recording, MQTT bridge, settings, updater
web/       Angular UI
deploy/    install.sh (Pi installer), launcher.sh (start + rollback), package.sh
.github/   release workflow
App/       the original single-fan script, kept for reference
*.complex16s, cmds.yml   recordings of the original remote and the decoded codes
```

There is no sign-in: anyone on the local network can open the UI. Do not expose
it to the internet.
