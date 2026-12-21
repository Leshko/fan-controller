#!/usr/bin/env bash
#
# Fan Controller installer for a Raspberry Pi (Raspberry Pi OS, or any
# Debian-like system with systemd).
#
#   sudo bash install.sh                    install or upgrade to the newest release
#   sudo bash install.sh release.tar.gz     install from a downloaded release file
#   sudo bash install.sh --uninstall        remove the service, keep fans and settings
#   sudo bash install.sh --uninstall --purge   remove everything
#
# What it does:
#   1. installs Node.js 22 if it is not already there
#   2. puts the release in /opt/fancontroller/releases/<version>
#   3. creates the `fancontroller` service account and lets it run sendook,
#      as root (rpitx needs root to drive the radio), and a script that turns
#      SPI on for a CC1101 radio module, and nothing else
#   4. registers a systemd service that starts on boot and restarts on failure
#   5. installs the tools for a USB radio receiver (RTL-SDR or HackRF), so
#      codes can be recorded from a remote in the web UI
#   6. lets the app shut down or reboot the Pi from the web UI (System tab),
#      through a script that does only that
#
# Running it again is safe: it upgrades in place and keeps data and settings.
#
# Optional environment variables:
#   SENDOOK_PATH  where rpitx's sendook is, if it is not found automatically
#   PORT           port for the web UI (default: 80 if free, otherwise 3000)

set -euo pipefail

REPO="${FANCONTROLLER_REPO:-Leshko/fan-controller}"
ROOT="${FANCONTROLLER_ROOT:-/opt/fancontroller}"
RUN_USER=fancontroller
SERVICE=fancontroller
UNIT="/etc/systemd/system/$SERVICE.service"
ENV_FILE="/etc/default/$SERVICE"
SUDOERS="/etc/sudoers.d/$SERVICE"
SPI_HELPER="/usr/local/sbin/$SERVICE-enable-spi"
POWER_HELPER="/usr/local/sbin/$SERVICE-power"
TUNER_BLACKLIST="/etc/modprobe.d/$SERVICE-rtlsdr.conf"
GITHUB_API="https://api.github.com"
NODE_MAJOR=22
NODE_MINIMUM=22

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33mWarning:\033[0m %s\n' "$*" >&2; }
die() {
  printf '\033[31mError:\033[0m %s\n' "$*" >&2
  exit 1
}

# A value from the existing configuration, so re-running keeps earlier choices.
saved() {
  [ -f "$ENV_FILE" ] || return 0
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1
}

# ---- Uninstall ---------------------------------------------------------------

uninstall() {
  local purge="${1:-}"
  say "Stopping and removing the $SERVICE service"
  systemctl disable --now "$SERVICE" 2>/dev/null || true
  rm -f "$UNIT" "$SUDOERS" "$ENV_FILE" "$TUNER_BLACKLIST" "$SPI_HELPER" "$POWER_HELPER"
  systemctl daemon-reload
  if [ "$purge" = "--purge" ]; then
    case "$ROOT" in
      /opt/* | /srv/* | /usr/local/*) rm -rf "$ROOT" ;;
      *) die "Refusing to delete $ROOT; remove it by hand" ;;
    esac
    userdel "$RUN_USER" 2>/dev/null || true
    say "Removed everything, including fans and settings"
  else
    rm -rf "$ROOT/releases" "$ROOT/current" "$ROOT/previous" "$ROOT/launcher.sh"
    say "Removed the app. Fans and settings are still in $ROOT/data"
  fi
}

# ---- Node.js -----------------------------------------------------------------

node_is_new_enough() {
  command -v node >/dev/null 2>&1 &&
    [ "$(node -p 'Number(process.versions.node.split(".")[0])')" -ge "$NODE_MINIMUM" ]
}

# 32-bit Raspberry Pi OS. NodeSource has no packages for it, but nodejs.org
# publishes builds. Goes in /usr/local, leaving a packaged Node.js alone.
install_node_armv7l() {
  local base="https://nodejs.org/dist/latest-v$NODE_MAJOR.x" line expected name dir
  command -v xz >/dev/null 2>&1 || apt-get install -y xz-utils
  line="$(curl -fsSL "$base/SHASUMS256.txt" | grep -E ' node-v[0-9.]+-linux-armv7l\.tar\.xz$')" ||
    die "Could not find a 32-bit ARM build of Node.js $NODE_MAJOR"
  read -r expected name <<<"$line"
  dir="$(mktemp -d)"
  curl -fsSL "$base/$name" -o "$dir/node.tar.xz"
  [ "$(sha256sum "$dir/node.tar.xz" | awk '{ print $1 }')" = "$expected" ] ||
    die "The Node.js download does not match its checksum; nothing was installed"
  tar -xJf "$dir/node.tar.xz" -C /usr/local --strip-components=1 --no-same-owner \
    --exclude='*/CHANGELOG.md' --exclude='*/README.md' --exclude='*/LICENSE'
  rm -rf "$dir"
}

install_node() {
  say "Installing Node.js $NODE_MAJOR"
  case "$(uname -m)" in
    armv6l)
      # Pi Zero / Pi 1. Node's official builds stopped covering ARMv6; the
      # Node.js project's unofficial-builds site still does.
      local base="https://unofficial-builds.nodejs.org/download/release" version
      command -v xz >/dev/null 2>&1 || apt-get install -y xz-utils
      version="$(curl -fsSL "$base/index.tab" |
        awk -F'\t' -v major="^v$NODE_MAJOR[.]" '$1 ~ major && $3 ~ /linux-armv6l/ { print $1; exit }')"
      [ -n "$version" ] || die "Could not find an ARMv6 build of Node.js $NODE_MAJOR"
      curl -fsSL "$base/$version/node-$version-linux-armv6l.tar.xz" |
        tar -xJ -C /usr/local --strip-components=1 --no-same-owner \
          --exclude='*/CHANGELOG.md' --exclude='*/README.md' --exclude='*/LICENSE'
      ;;
    armv7l | armv8l)
      install_node_armv7l
      ;;
    *)
      # A 64-bit kernel with a 32-bit system, as Raspberry Pi OS can be.
      if [ "$(dpkg --print-architecture 2>/dev/null)" = armhf ]; then
        install_node_armv7l
        hash -r
        node_is_new_enough || die "Node.js did not install correctly"
        return
      fi
      command -v apt-get >/dev/null 2>&1 ||
        die "Install Node.js $NODE_MINIMUM or newer, then run this again"
      curl -fsSL "https://deb.nodesource.com/setup_$NODE_MAJOR.x" | bash -
      apt-get install -y nodejs
      ;;
  esac
  hash -r
  node_is_new_enough || die "Node.js did not install correctly"
}

# ---- The release -------------------------------------------------------------

github() { # url, accept
  curl -fsSL -H "Accept: $2" -H "User-Agent: fan-controller-installer" "$1"
}

# Downloads the newest release to $1 after checking it against its SHA-256.
download_latest() {
  local target="$1" release assets tarball_url checksum_url expected actual
  say "Finding the newest release of $REPO"
  release="$(github "$GITHUB_API/repos/$REPO/releases/latest" application/vnd.github+json)" ||
    die "No release found for $REPO. Check that this Pi can reach github.com."
  assets="$(printf '%s' "$release" | node -e '
    let text = "";
    process.stdin.on("data", (chunk) => (text += chunk)).on("end", () => {
      const assets = JSON.parse(text).assets ?? [];
      const tarball = assets.find((a) => a.name.endsWith(".tar.gz"));
      const checksum = tarball && assets.find((a) => a.name === tarball.name + ".sha256");
      if (!tarball || !checksum) process.exit(1);
      console.log(tarball.url + " " + checksum.url);
    });')" || die "The newest release has no installable files attached"
  read -r tarball_url checksum_url <<<"$assets"

  say "Downloading"
  github "$tarball_url" application/octet-stream >"$target"
  expected="$(github "$checksum_url" application/octet-stream | awk '{ print $1 }')"
  actual="$(sha256sum "$target" | awk '{ print $1 }')"
  [ -n "$expected" ] && [ "$expected" = "$actual" ] ||
    die "The download does not match its checksum; nothing was installed"
}

# Unpacks the tarball at $1 into releases/<version> and prints the version.
unpack() {
  local tarball="$1" staging="$ROOT/releases/.install" version
  rm -rf "$staging"
  mkdir -p "$staging"
  tar -xzf "$tarball" -C "$staging" --no-same-owner
  [ -f "$staging/dist/main.js" ] || die "That file is not a Fan Controller release"
  version="$(node -p 'require(process.argv[1]).version' "$staging/package.json")"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "The release has no usable version"
  rm -rf "${ROOT:?}/releases/$version"
  mv "$staging" "$ROOT/releases/$version"
  printf '%s' "$version"
}

# ---- sendook -----------------------------------------------------------------

find_sendook() {
  local candidate
  if [ -n "${SENDOOK_PATH:-}" ]; then
    printf '%s' "$SENDOOK_PATH"
    return
  fi
  candidate="$(saved SENDOOK_PATH)"
  if [ -n "$candidate" ]; then
    printf '%s' "$candidate"
    return
  fi
  for candidate in "$(command -v sendook 2>/dev/null || true)" \
    /home/*/rpitx/sendook /root/rpitx/sendook /opt/rpitx/sendook /usr/local/bin/sendook; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s' "$candidate"
      return
    fi
  done
}

# ---- USB radio receiver ------------------------------------------------------

# Optional hardware, so nothing here stops the install: without it the app
# works as before and codes are typed in instead of recorded.
setup_receiver() {
  local missing=()
  command -v rtl_sdr >/dev/null 2>&1 || missing+=(rtl-sdr)
  command -v hackrf_transfer >/dev/null 2>&1 || missing+=(hackrf)
  if [ "${#missing[@]}" -gt 0 ] && command -v apt-get >/dev/null 2>&1; then
    say "Installing the tools for a USB radio receiver (${missing[*]})"
    apt-get update -qq || true
    DEBIAN_FRONTEND=noninteractive apt-get install -y "${missing[@]}" ||
      warn "Could not install ${missing[*]}. Recording codes from a remote needs them."
  fi

  # Debian's udev rules give these receivers to the plugdev group.
  if getent group plugdev >/dev/null 2>&1; then
    usermod -aG plugdev "$RUN_USER"
  fi

  # To the kernel an RTL-SDR is a TV tuner, and its TV driver would claim it.
  if [ -d /etc/modprobe.d ]; then
    {
      echo "# Written by the Fan Controller installer."
      echo "# Leaves an RTL-SDR free for recording remote codes."
      echo "blacklist dvb_usb_rtl28xxu"
    } >"$TUNER_BLACKLIST"
    modprobe -r dvb_usb_rtl28xxu 2>/dev/null || true
  fi
}

# ---- CC1101 radio module -----------------------------------------------------

# Optional hardware, set up from the web UI. Turning SPI on needs root, so a
# script that does only that is put where the service account cannot change it
# (anything under $ROOT it could), and sudo lets the account run it.
setup_module() {
  if getent group spi >/dev/null 2>&1; then
    usermod -aG spi "$RUN_USER"
  fi
  command -v python3 >/dev/null 2>&1 || apt-get install -y python3 ||
    warn "Could not install python3, which a CC1101 module needs."
  if ! command -v raspi-config >/dev/null 2>&1; then
    rm -f "$SPI_HELPER"
    return
  fi
  cat >"$WORK/enable-spi" <<EOF
#!/bin/sh
# Written by the Fan Controller installer. Turns SPI on for a CC1101 radio
# module and lets the $RUN_USER account use it. Takes no arguments.
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
raspi-config nonint do_spi 0
modprobe spidev 2>/dev/null || true
usermod -aG spi $RUN_USER
EOF
  install -o root -g root -m 755 "$WORK/enable-spi" "$SPI_HELPER"
}

# ---- Shutting down and rebooting from the web UI -----------------------------

# Same idea as the SPI script: root-owned, out of the service account's reach,
# and it does nothing but power off or reboot.
setup_power() {
  cat >"$WORK/power" <<EOF
#!/bin/sh
# Written by the Fan Controller installer. Lets the web UI shut the Pi down
# or reboot it. Takes exactly one argument: poweroff or reboot.
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
case "\${1:-}" in
  poweroff) exec systemctl poweroff ;;
  reboot) exec systemctl reboot ;;
  *) echo "usage: \$0 poweroff|reboot" >&2; exit 2 ;;
esac
EOF
  install -o root -g root -m 755 "$WORK/power" "$POWER_HELPER"
  # vcgencmd, which reports under-voltage on older firmware, needs this group.
  if getent group video >/dev/null 2>&1; then
    usermod -aG video "$RUN_USER"
  fi
}

# ---- Main --------------------------------------------------------------------

[ "$(id -u)" -eq 0 ] || die "Run this with sudo"
command -v systemctl >/dev/null 2>&1 || die "This installer needs systemd"

if [ "${1:-}" = "--uninstall" ]; then
  uninstall "${2:-}"
  exit 0
fi

LOCAL_TARBALL="${1:-}"
if [ -n "$LOCAL_TARBALL" ] && [ ! -f "$LOCAL_TARBALL" ]; then
  die "There is no file $LOCAL_TARBALL"
fi

for tool in curl tar; do
  command -v "$tool" >/dev/null 2>&1 || apt-get install -y "$tool"
done
node_is_new_enough || install_node
say "Using Node.js $(node --version)"

mkdir -p "$ROOT/releases" "$ROOT/data"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if [ -z "$LOCAL_TARBALL" ]; then
  LOCAL_TARBALL="$WORK/release.tar.gz"
  download_latest "$LOCAL_TARBALL"
fi

# Stop a running copy before its files are replaced.
systemctl stop "$SERVICE" 2>/dev/null || true

VERSION="$(unpack "$LOCAL_TARBALL")"
say "Installing version $VERSION into $ROOT"

RUNNING="$(readlink -f "$ROOT/current" 2>/dev/null || true)"
if [ -n "$RUNNING" ] && [ -d "$RUNNING" ] && [ "$RUNNING" != "$ROOT/releases/$VERSION" ]; then
  ln -sfn "$RUNNING" "$ROOT/previous"
fi
ln -sfn "$ROOT/releases/$VERSION" "$ROOT/current"
rm -f "$ROOT/data/update-pending" "$ROOT/data/update-rolled-back"
install -m 755 "$ROOT/current/deploy/launcher.sh" "$ROOT/launcher.sh"

# The service account. It owns the install so the app can update itself.
if ! id "$RUN_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$ROOT" --shell /usr/sbin/nologin "$RUN_USER"
fi
chown -R "$RUN_USER":"$RUN_USER" "$ROOT"
chmod 750 "$ROOT/data"

setup_receiver
setup_module
setup_power

# sendook, and permission to run exactly that as root.
SENDOOK="$(find_sendook)"
if [ -z "$SENDOOK" ]; then
  SENDOOK=/home/pi/rpitx/sendook
  warn "Could not find rpitx's sendook. Assuming $SENDOOK; correct it under Settings, Radio,"
  warn "and run this again with SENDOOK_PATH=/path/to/sendook so it may be run as root."
elif [ ! -x "$SENDOOK" ]; then
  warn "$SENDOOK does not exist yet or is not executable."
fi
[[ "$SENDOOK" =~ ^/[A-Za-z0-9_./-]+$ ]] || die "Unsupported characters in the sendook path: $SENDOOK"
printf '%s ALL=(root) NOPASSWD: %s\n' "$RUN_USER" "$SENDOOK" >"$WORK/sudoers"
if [ -x "$SPI_HELPER" ]; then
  # The empty quotes allow it without arguments only.
  printf '%s ALL=(root) NOPASSWD: %s ""\n' "$RUN_USER" "$SPI_HELPER" >>"$WORK/sudoers"
fi
# Exactly these two arguments, nothing else.
printf '%s ALL=(root) NOPASSWD: %s poweroff\n' "$RUN_USER" "$POWER_HELPER" >>"$WORK/sudoers"
printf '%s ALL=(root) NOPASSWD: %s reboot\n' "$RUN_USER" "$POWER_HELPER" >>"$WORK/sudoers"
if command -v visudo >/dev/null 2>&1; then
  visudo -cf "$WORK/sudoers" >/dev/null || die "Could not write a valid sudo rule"
  install -m 440 "$WORK/sudoers" "$SUDOERS"
else
  warn "sudo is not installed, so sendook will be run directly; it needs to work without root."
fi

# The port: keep an earlier choice, else 80 when nothing else has it.
PORT="${PORT:-$(saved PORT)}"
if [ -z "$PORT" ]; then
  if command -v ss >/dev/null 2>&1 && ss -ltnH 'sport = :80' 2>/dev/null | grep -q .; then
    PORT=3000
  else
    PORT=80
  fi
fi

# First-run defaults for the app. After that, Settings in the web UI wins.
umask 077
{
  echo "# Fan Controller - written by install.sh"
  echo "PORT=$PORT"
  echo "SENDOOK_PATH=$SENDOOK"
  echo "SENDOOK_SUDO=$([ -f "$SUDOERS" ] && echo 1 || echo 0)"
} >"$ENV_FILE"
umask 022

cat >"$UNIT" <<EOF
[Unit]
Description=Fan Controller
Documentation=https://github.com/$REPO
After=network-online.target
Wants=network-online.target
# Keep trying forever; the launcher handles an update that will not start.
StartLimitIntervalSec=0

[Service]
User=$RUN_USER
Group=$RUN_USER
EnvironmentFile=$ENV_FILE
ExecStart=$ROOT/launcher.sh
Restart=always
RestartSec=3
TimeoutStopSec=15
# Lets an unprivileged account listen on port 80.
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
EOF

say "Starting the service (it also starts on every boot from now on)"
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null 2>&1
systemctl restart "$SERVICE"

# Wait for it to answer before declaring success (a Pi Zero takes a while).
for _ in $(seq 1 90); do
  if curl -fs "http://127.0.0.1:$PORT/api/update" >/dev/null 2>&1; then
    STARTED=1
    break
  fi
  sleep 1
done

SUFFIX=""
[ "$PORT" = "80" ] || SUFFIX=":$PORT"
ADDRESS="$(hostname -I 2>/dev/null | awk '{ print $1 }')"
echo
if [ "${STARTED:-0}" = "1" ]; then
  say "Fan Controller $VERSION is running."
else
  warn "The service was started but is not answering yet. Check it with:"
  warn "  sudo journalctl -u $SERVICE -n 50"
fi
echo "    Open   http://$(hostname).local$SUFFIX/"
[ -z "$ADDRESS" ] || echo "    or     http://$ADDRESS$SUFFIX/"
echo
echo "    Logs:      sudo journalctl -u $SERVICE -f"
echo "    Restart:   sudo systemctl restart $SERVICE"
echo "    Updates:   in the web UI under Settings, Software update"
echo "    Shut down: in the web UI under System"
