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
- **Over-the-air updates** from GitHub Releases, with automatic rollback if a
  new version will not start.

## Install on the Pi

You need a Pi with rpitx already working (`sendook` built). Then, on the Pi:

```sh
curl -fsSL https://raw.githubusercontent.com/Leshko/fan-controller/main/deploy/install.sh | sudo bash
```

While the repository is private, GitHub needs a token that can read it (a
fine-grained token with read-only **Contents** access to this repository):

```sh
export GITHUB_TOKEN=<your token>
curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github.raw" \
  https://api.github.com/repos/Leshko/fan-controller/contents/deploy/install.sh \
  | sudo GITHUB_TOKEN="$GITHUB_TOKEN" bash
```

The token is kept on the Pi so updates keep working.

That is the whole install. The script:

1. installs Node.js 22 if it is missing (including on a Pi Zero / Pi 1),
2. downloads the newest release and checks it against its SHA-256,
3. creates a `fancontroller` service account that may run `sendook`, and only
   `sendook`, as root (rpitx needs root to drive the radio),
4. registers a systemd service, so the app **starts on every boot** and is
   restarted if it ever stops,
5. prints the address to open.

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

### When the light is out of step

With a toggle light the app only knows what it has sent. If someone uses the
original remote, the app's idea of on/off is now upside down. Open **Advanced**
on the fan and set *Light is really* to what you see. Nothing is transmitted;
Home Assistant is updated too.

## Updates

Updates come from this repository's GitHub Releases.

To publish one, push a version tag:

```sh
git tag v2.1.0
git push origin v2.1.0
```

GitHub Actions tests, builds and attaches `fancontroller-2.1.0.tar.gz` and its
checksum to a release. On the Pi, **Settings → Software update → Check for
updates → Install**, or turn on *Install updates automatically*.

Installing downloads the release, verifies the checksum, unpacks it beside the
running version, switches over and restarts (a few seconds). Fans and settings
live outside the release and are untouched. If the new version does not stay up,
the launcher goes back to the previous one after three attempts and Settings
says so.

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

State topics are retained.

## Development

Node.js 22 is needed (the Angular CLI wants 22.12 or newer).

```sh
cd server && npm install && npm run start:dev     # API on http://localhost:3000
cd web && npm install && npm start                # UI on http://localhost:4200, proxies /api
```

Off a Pi the radio is in *dry run*: transmissions are logged, not sent. Fans and
settings are written to `server/data/`.

```sh
cd server
npm test            # unit tests
npm run test:e2e    # the API, MQTT against a real broker, and the updater
```

To build a release by hand: build both projects, then
`bash deploy/package.sh 2.1.0` writes `out/fancontroller-2.1.0.tar.gz`, which
`sudo bash deploy/install.sh <file>` installs.

## Layout

```
server/    NestJS API: fans, radio, MQTT bridge, settings, updater
web/       Angular UI
deploy/    install.sh (Pi installer), launcher.sh (start + rollback), package.sh
.github/   release workflow
App/       the original single-fan script, kept for reference
*.complex16s, cmds.yml   recordings of the original remote and the decoded codes
```

There is no sign-in: anyone on the local network can open the UI. Do not expose
it to the internet.
