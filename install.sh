#!/usr/bin/env bash
# Install everything needed to run the Weaving the Web Power Analyzer on a
# fresh Raspberry Pi OS (with desktop) install. Safe to run more than once.
#
# Usage: ./install.sh        (asks before each optional step)
#        ./install.sh -y     (accept all defaults, no questions)
#
# Or without cloning first (clones to ~/weaving-the-web-analyzer):
#   curl -fsSL https://raw.githubusercontent.com/javl/weaving-the-web-analyzer/main/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/javl/weaving-the-web-analyzer/main/install.sh | bash -s -- -y

set -euo pipefail

REPO_URL="https://github.com/javl/weaving-the-web-analyzer.git"
CLONE_DIR="$HOME/weaving-the-web-analyzer"

# ---------- 0. bootstrap (when run through curl | bash) ----------

SCRIPT_PATH="${BASH_SOURCE[0]:-}"
if [[ -z "$SCRIPT_PATH" || ! -f "$(dirname "$SCRIPT_PATH")/package.json" ]]; then
  if [[ $EUID -eq 0 ]]; then
    echo "Run this script as your normal user (it uses sudo where needed), not as root." >&2
    exit 1
  fi
  printf '\n\033[1;34m==> %s\033[0m\n' "Getting the code"
  if ! command -v git >/dev/null; then
    sudo apt-get update
    sudo apt-get install -y git
  fi
  if [[ -d "$CLONE_DIR/.git" ]]; then
    git -C "$CLONE_DIR" pull --ff-only
  else
    git clone "$REPO_URL" "$CLONE_DIR"
  fi
  # Restart from the clone. stdin is the curl pipe, so read answers from the terminal.
  if [[ -r /dev/tty ]]; then
    exec bash "$CLONE_DIR/install.sh" "$@" </dev/tty
  else
    exec bash "$CLONE_DIR/install.sh" "$@"
  fi
fi

REPO_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
RUN_USER="$(id -un)"
RUN_HOME="$HOME"
ASSUME_YES=false
[[ "${1:-}" == "-y" ]] && ASSUME_YES=true

DB_NAME="weaving_the_web"
DB_USER="web_user"
ENV_FILE="$REPO_DIR/.env"

if [[ -f /boot/firmware/config.txt ]]; then
  BOOT_CONFIG=/boot/firmware/config.txt
else
  BOOT_CONFIG=/boot/config.txt
fi

# ---------- helpers ----------

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '\033[1;33m    ! %s\033[0m\n' "$*"; }

# ask "Question" y|n  -> returns 0 for yes
ask() {
  local question="$1" default="$2" reply prompt
  [[ "$default" == "y" ]] && prompt="[Y/n]" || prompt="[y/N]"
  if $ASSUME_YES; then
    [[ "$default" == "y" ]]
    return
  fi
  read -r -p "    $question $prompt " reply
  reply="${reply:-$default}"
  [[ "$reply" =~ ^[Yy] ]]
}

# set_env KEY VALUE: replace or add a line in .env
set_env() {
  local key="$1" value="$2"
  if grep -qE "^#?\s*${key}=" "$ENV_FILE"; then
    sed -i -E "s|^#?\s*${key}=.*|${key}=${value}|" "$ENV_FILE"
  else
    echo "${key}=${value}" >> "$ENV_FILE"
  fi
}

# Add a line to the boot config if it is not there yet
BOOT_HEADER_ADDED=false
boot_add_line() {
  local line="$1"
  grep -qxF "$line" "$BOOT_CONFIG" && return
  if ! $BOOT_HEADER_ADDED; then
    printf '\n[all]\n# Added by weaving-the-web-analyzer install.sh\n' | sudo tee -a "$BOOT_CONFIG" >/dev/null
    BOOT_HEADER_ADDED=true
  fi
  echo "$line" | sudo tee -a "$BOOT_CONFIG" >/dev/null
  info "Added to $BOOT_CONFIG: $line"
}

# Set a dtparam to a value, replacing an existing setting if present
boot_set_param() {
  local key="$1" value="$2"
  if grep -qE "^dtparam=${key}=" "$BOOT_CONFIG"; then
    sudo sed -i -E "s|^dtparam=${key}=.*|dtparam=${key}=${value}|" "$BOOT_CONFIG"
  else
    boot_add_line "dtparam=${key}=${value}"
  fi
}

# ---------- checks ----------

if [[ $EUID -eq 0 ]]; then
  echo "Run this script as your normal user (it uses sudo where needed), not as root." >&2
  exit 1
fi

if ! grep -q "Raspberry Pi" /proc/device-tree/model 2>/dev/null; then
  warn "This does not look like a Raspberry Pi."
  ask "Continue anyway?" n || exit 1
fi

echo "Installing for user '$RUN_USER' in $REPO_DIR"
sudo -v

# ---------- 1. base packages ----------

step "Installing base packages"
sudo apt-get update
sudo apt-get install -y git curl wget ca-certificates gnupg build-essential python3 python3-venv \
  python3-pip i2c-tools fonts-dejavu-core openssl

# Fix "unable to resolve host" warning from sudo
HOSTNAME_NOW="$(hostname)"
if ! grep -qE "^127\.0\.1\.1\s+.*\b${HOSTNAME_NOW}\b" /etc/hosts; then
  echo "127.0.1.1   $HOSTNAME_NOW" | sudo tee -a /etc/hosts >/dev/null
  info "Added $HOSTNAME_NOW to /etc/hosts"
fi

# ---------- 2. Node.js ----------

step "Installing Node.js 22 (NodeSource)"
NODE_MAJOR=0
if command -v node >/dev/null; then
  NODE_MAJOR="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
fi
if (( NODE_MAJOR >= 18 )) && [[ "$(command -v node)" == "/usr/bin/node" ]]; then
  info "Node.js $(node -v) already installed"
else
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
  info "Installed Node.js $(node -v)"
fi

# ---------- 3. Chromium ----------

step "Installing Chromium"
if apt-cache show chromium-browser >/dev/null 2>&1; then
  CHROMIUM_PKG=chromium-browser
else
  CHROMIUM_PKG=chromium
fi
sudo apt-get install -y "$CHROMIUM_PKG"

CHROMIUM_BIN=""
for bin in /usr/bin/chromium-browser /usr/bin/chromium; do
  [[ -x "$bin" ]] && { CHROMIUM_BIN="$bin"; break; }
done
info "Chromium binary: ${CHROMIUM_BIN:-not found}"

# Disable the translate popup with a policy instead of doing it by hand
sudo mkdir -p /etc/chromium/policies/managed /etc/chromium-browser/policies/managed
for dir in /etc/chromium/policies/managed /etc/chromium-browser/policies/managed; do
  echo '{ "TranslateEnabled": false }' | sudo tee "$dir/weaving-the-web.json" >/dev/null
done
info "Disabled Chromium translate popup"

# ---------- 4. project dependencies ----------

step "Installing npm dependencies"
cd "$REPO_DIR"
# Puppeteer's own Chrome does not work on the Pi, the system Chromium is used instead
PUPPETEER_SKIP_DOWNLOAD=true npm ci || PUPPETEER_SKIP_DOWNLOAD=true npm install

# ---------- 5. I2C / HyperPixel 4 ----------

step "I2C and HyperPixel 4 display"
if ask "Configure HyperPixel 4 display and INA219 I2C sensor?" y; then
  sudo cp "$BOOT_CONFIG" "$BOOT_CONFIG.bak.$(date +%Y%m%d%H%M%S)"
  info "Backed up $BOOT_CONFIG"
  boot_set_param i2c_arm off
  boot_set_param spi off
  boot_add_line "dtoverlay=vc4-kms-v3d"
  boot_add_line "dtoverlay=vc4-kms-dpi-hyperpixel4"
  if ! grep -qE "^dtparam=rotate=" "$BOOT_CONFIG"; then
    boot_add_line "dtparam=rotate=90,touchscreen-swapped-x-y,touchscreen-inverted-x"
  fi
  if command -v raspi-config >/dev/null; then
    sudo raspi-config nonint do_serial_hw 1 || true   # serial hardware off
    sudo raspi-config nonint do_onewire 1 || true     # 1-wire off
  fi
  echo i2c-dev | sudo tee /etc/modules-load.d/i2c-dev.conf >/dev/null
  sudo modprobe i2c-dev || true
  info "i2c-dev module enabled"
fi

# ---------- 6. PostgreSQL ----------

step "Installing PostgreSQL"
sudo apt-get install -y postgresql postgresql-contrib
sudo systemctl enable --now postgresql

[[ -f "$ENV_FILE" ]] || cp "$REPO_DIR/.env.example" "$ENV_FILE"

if grep -qE "^DATABASE_URL=.*your_password" "$ENV_FILE" || ! grep -qE "^DATABASE_URL=" "$ENV_FILE"; then
  DB_PASS="$(openssl rand -hex 16)"
  if sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='${DB_USER}'" | grep -q 1; then
    sudo -u postgres psql -q -c "ALTER USER ${DB_USER} WITH PASSWORD '${DB_PASS}';"
    info "Updated password for existing database user ${DB_USER}"
  else
    sudo -u postgres psql -q -c "CREATE USER ${DB_USER} WITH PASSWORD '${DB_PASS}';"
    info "Created database user ${DB_USER}"
  fi
  set_env DATABASE_URL "postgresql://${DB_USER}:${DB_PASS}@localhost/${DB_NAME}"
  info "Wrote DATABASE_URL to .env"
else
  info "DATABASE_URL already set in .env, leaving database user alone"
fi

if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1; then
  sudo -u postgres psql -q -c "CREATE DATABASE ${DB_NAME} OWNER ${DB_USER};"
  info "Created database ${DB_NAME}"
fi
sudo -u postgres psql -q -c "GRANT ALL ON DATABASE ${DB_NAME} TO ${DB_USER};"

if ask "Is the INA219 sensor connected (no = use fake readings)?" y; then
  set_env FAKE_SENSOR false
else
  set_env FAKE_SENSOR true
fi
if [[ -n "$CHROMIUM_BIN" && "$CHROMIUM_BIN" != "/usr/bin/chromium-browser" ]]; then
  set_env CHROMIUM_PATH "$CHROMIUM_BIN"
fi
chmod 600 "$ENV_FILE"

# ---------- 7. desktop session (X11) ----------

step "Configuring the desktop session (X11, autologin)"
if [[ ! -f /usr/share/xsessions/rpd-x.desktop && ! -f /usr/share/xsessions/LXDE-pi-x.desktop ]]; then
  warn "No Raspberry Pi desktop X11 session found. This script expects Raspberry Pi OS with desktop."
  ask "Continue anyway?" n || exit 1
fi
sudo apt-get install -y --no-install-recommends x11-xserver-utils wmctrl

if command -v raspi-config >/dev/null; then
  sudo raspi-config nonint do_wayland W1          # X11 instead of Wayland (wmctrl needs X)
  sudo raspi-config nonint do_boot_behaviour B4   # desktop autologin
  sudo raspi-config nonint do_blanking 1 || true  # disable screen blanking
  info "Switched to X11, enabled desktop autologin, disabled screen blanking"
else
  warn "raspi-config not found, switch to X11 and enable desktop autologin yourself"
fi

# Rotate the HyperPixel to landscape. dtparam=rotate only sets a panel
# orientation hint that Wayland follows but X ignores.
sudo mkdir -p /etc/X11/xorg.conf.d
sudo tee /etc/X11/xorg.conf.d/90-hyperpixel-rotate.conf >/dev/null <<'EOF'
# Generated by weaving-the-web-analyzer install.sh
Section "Monitor"
    Identifier "DPI-1"
    Option "Rotate" "right"
EndSection
EOF
info "Wrote /etc/X11/xorg.conf.d/90-hyperpixel-rotate.conf (rotate right)"

# Hide the taskbar: a user copy of the session autostart replaces the system one.
# Drops lxpanel (taskbar) and xscreensaver, keeps the rest (pcmanfm desktop).
for dir in /etc/xdg/lxsession/*/; do
  session="$(basename "$dir")"
  [[ -f "$dir/autostart" ]] || continue
  mkdir -p "$RUN_HOME/.config/lxsession/$session"
  grep -vE "lxpanel|xscreensaver" "$dir/autostart" > "$RUN_HOME/.config/lxsession/$session/autostart" || true
  info "Hid taskbar for session $session"
done

mkdir -p "$RUN_HOME/.config/autostart"

# The default X11 session starts `xcompmgr -aR` (via cmstart). Automatic
# server-side compositing ignores window alpha, so the transparent Electron
# overlay renders black. Override with client-side compositing.
cat > "$RUN_HOME/.config/autostart/xcompmgr.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=xcompmgr
Comment=Client-side compositing so the Electron overlay can be transparent
NoDisplay=true
Exec=xcompmgr -n
EOF
info "Wrote ~/.config/autostart/xcompmgr.desktop (transparent overlay)"

# Set the QR code wallpaper on login (created in step 8)
cat > "$RUN_HOME/.config/autostart/weaving-the-web-wallpaper.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Weaving the Web wallpaper
Exec=sh -c 'sleep 3; xset s off; xset s noblank; xset -dpms; [ -f "$REPO_DIR/wallpaper.png" ] && pcmanfm --set-wallpaper "$REPO_DIR/wallpaper.png" --wallpaper-mode=fit'
X-GNOME-Autostart-enabled=true
EOF
info "Wrote ~/.config/autostart/weaving-the-web-wallpaper.desktop"

# Hide the trash and drive (mounts) icons on the desktop. pcmanfm reads the user copy of
# desktop-items-0.conf over the system one; start from the system file if
# the user has none yet, so other defaults are kept.
for dir in /etc/xdg/pcmanfm/*/; do
  profile="$(basename "$dir")"
  sys_conf="$dir/desktop-items-0.conf"
  user_conf="$RUN_HOME/.config/pcmanfm/$profile/desktop-items-0.conf"
  [[ -f "$sys_conf" ]] || continue
  mkdir -p "$(dirname "$user_conf")"
  [[ -f "$user_conf" ]] || cp "$sys_conf" "$user_conf"
  for key in show_trash show_mounts; do
    if grep -q "^$key=" "$user_conf"; then
      sed -i "s/^$key=.*/$key=0/" "$user_conf"
    else
      echo "$key=0" >> "$user_conf"
    fi
  done
  info "Hid desktop trash and drive icons (pcmanfm profile $profile)"
done

# ---------- 8. wallpaper (Python) ----------

step "Creating QR code wallpaper"
[[ -d "$REPO_DIR/venv" ]] || python3 -m venv "$REPO_DIR/venv"
"$REPO_DIR/venv/bin/pip" install -q -r "$REPO_DIR/requirements.txt"
(cd "$REPO_DIR" && "$REPO_DIR/venv/bin/python" create_wallpaper.py)

# ---------- 9. CPU governor ----------

# The default "ondemand" governor switches the CPU between its lowest and
# highest clock speed depending on load, which shows up as two power levels
# and makes repeated measurements differ by up to ~300 mW. "performance"
# keeps the CPU at full speed, so results are repeatable.
step "Setting CPU governor to performance (on every boot)"
sudo tee /etc/systemd/system/cpu-performance.service >/dev/null <<'EOF'
[Unit]
Description=Set CPU frequency governor to performance (repeatable power measurements)

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'for g in /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor; do echo performance > "$g"; done'
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now cpu-performance.service
info "Governor: $(cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor)"

# ---------- 9b. quiet background ----------

# Everything else running on the Pi shows up in the measurements. Disable
# services and timers that are not needed, or that can wake up mid-run.
# Kept: wifi (NetworkManager, wpa_supplicant), avahi (analyzer.local), ssh,
# lightdm, postgresql, polkit, dbus, journald, caddy.
step "Disabling unneeded background services"
for unit in \
  bluetooth.service hciuart.service ModemManager.service \
  cups.service cups.socket cups.path cups-browsed.service colord.service \
  udisks2.service rpcbind.service rpcbind.socket nfs-blkmap.service nfs-client.target \
  NetworkManager-wait-online.service rpi-eeprom-update.service wayvnc-control.service \
  packagekit.service sysstat.service \
  apt-daily.timer apt-daily-upgrade.timer man-db.timer e2scrub_all.timer \
  fstrim.timer dpkg-db-backup.timer plocate-updatedb.timer; do
  if systemctl list-unit-files "$unit" --no-legend 2>/dev/null | grep -q .; then
    sudo systemctl disable --now "$unit" >/dev/null 2>&1 || true
    sudo systemctl mask "$unit" >/dev/null 2>&1 || true
    info "Disabled $unit"
  fi
done
[[ ! -f /etc/default/sysstat ]] || sudo sed -i 's/^ENABLED=.*/ENABLED="false"/' /etc/default/sysstat
sudo rm -f /etc/cron.d/e2scrub_all

# Housekeeping that has to stay runs at night instead of at a random moment
# that may fall inside a measurement.
reschedule_timer() { # unit, time
  sudo mkdir -p "/etc/systemd/system/$1.d"
  printf '[Timer]\n# An empty On* setting clears all triggers, so it has to come first\nOnCalendar=\nOnCalendar=*-*-* %s\nRandomizedDelaySec=0\n' "$2" \
    | sudo tee "/etc/systemd/system/$1.d/90-analyzer.conf" >/dev/null
  info "$1 runs at $2"
}
for spec in logrotate.timer=04:00 systemd-tmpfiles-clean.timer=04:10 rpi-zram-writeback.timer=04:20; do
  unit="${spec%%=*}"
  if systemctl list-unit-files "$unit" --no-legend 2>/dev/null | grep -q .; then
    reschedule_timer "$unit" "${spec#*=}"
  fi
done
sudo systemctl daemon-reload
for spec in logrotate.timer systemd-tmpfiles-clean.timer rpi-zram-writeback.timer; do
  sudo systemctl try-restart "$spec" >/dev/null 2>&1 || true
done
# cron.daily/weekly/monthly (when anacron is not installed) at night too
sudo sed -i -E 's/^25 6\t/25 4\t/; s/^47 6\t/47 4\t/; s/^52 6\t/52 4\t/' /etc/crontab

# Per-user services for every user: audio stack, bluetooth media keys,
# volume monitors for phones/cameras/online accounts.
for unit in pipewire.service pipewire.socket pipewire-pulse.service pipewire-pulse.socket \
  wireplumber.service filter-chain.service mpris-proxy.service \
  gvfs-afc-volume-monitor.service gvfs-goa-volume-monitor.service \
  gvfs-gphoto2-volume-monitor.service gvfs-mtp-volume-monitor.service \
  gvfs-udisks2-volume-monitor.service; do
  if sudo systemctl --global mask "$unit" >/dev/null 2>&1; then info "Masked user unit $unit"; fi
done

# Bluetooth and audio off at the firmware level
boot_add_line "dtoverlay=disable-bt"
boot_set_param audio off

# Activity LED off (it sits on the measured rail and blinks on SD access)
sudo tee /etc/tmpfiles.d/analyzer-leds.conf >/dev/null <<'EOF'
# Generated by weaving-the-web-analyzer install.sh
w /sys/class/leds/ACT/trigger - - - - none
w /sys/class/leds/ACT/brightness - - - - 0
EOF
sudo systemd-tmpfiles --create /etc/tmpfiles.d/analyzer-leds.conf || true
info "Activity LED off"

# Keep the journal in RAM, no SD writes mid-run
sudo mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nStorage=volatile\nRuntimeMaxUse=32M\n' \
  | sudo tee /etc/systemd/journald.conf.d/90-analyzer.conf >/dev/null
sudo systemctl restart systemd-journald
info "Journal kept in RAM"

# Wifi power save off. With it on, the radio dozes and wakes at random and
# the baseline jumps between two levels ~450 mW apart (2 s averages varied
# 170 mW; with power save off 12 mW). Off costs ~270 mW, but constantly,
# so the baseline subtracts it.
sudo mkdir -p /etc/NetworkManager/conf.d
printf '[connection]\nwifi.powersave = 2\n' \
  | sudo tee /etc/NetworkManager/conf.d/90-analyzer-wifi-powersave.conf >/dev/null
for dev in $(iw dev 2>/dev/null | awk '$1 == "Interface" {print $2}'); do
  sudo iw dev "$dev" set power_save off 2>/dev/null || true
done
info "Wifi power save off"

# ---------- 10. systemd service ----------

step "Installing power-analyzer service"
sudo tee /etc/systemd/system/power-analyzer.service >/dev/null <<EOF
[Unit]
Description=Weaving the Web Power Analyzer
After=network.target postgresql.service graphical.target

[Service]
Type=simple
User=${RUN_USER}
WorkingDirectory=${REPO_DIR}
ExecStart=/usr/bin/npm run all
Restart=always
RestartSec=5
Environment=PORT=3000
Environment=DISPLAY=:0
Environment=XAUTHORITY=${RUN_HOME}/.Xauthority

[Install]
WantedBy=graphical.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable power-analyzer.service
info "Service enabled (starts on boot, retries until X is up)"

# ---------- 11. Caddy (optional) ----------

step "HTTPS with Caddy (optional)"
if ! $ASSUME_YES && ask "Set up Caddy with a Cloudflare DNS certificate?" n; then
  read -r -p "    Domain [analyzer.jaspervanloenen.com]: " DOMAIN
  DOMAIN="${DOMAIN:-analyzer.jaspervanloenen.com}"
  read -r -s -p "    Cloudflare API token (input hidden): " CF_TOKEN
  echo

  if ! command -v caddy >/dev/null; then
    sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
      | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
      | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
    sudo apt-get update
    sudo apt-get install -y caddy
  fi
  if ! caddy list-modules 2>/dev/null | grep -q "dns.providers.cloudflare"; then
    sudo caddy add-package github.com/caddy-dns/cloudflare
  fi
  sudo apt-mark hold caddy

  sudo mkdir -p /etc/systemd/system/caddy.service.d
  printf '[Service]\nEnvironment=CLOUDFLARE_API_TOKEN=%s\n' "$CF_TOKEN" \
    | sudo tee /etc/systemd/system/caddy.service.d/override.conf >/dev/null
  sudo chmod 600 /etc/systemd/system/caddy.service.d/override.conf

  sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
${DOMAIN} {
    tls {
        dns cloudflare {env.CLOUDFLARE_API_TOKEN}
    }
    reverse_proxy localhost:3000
}
EOF
  sudo systemctl daemon-reload
  sudo systemctl restart caddy
  info "Caddy configured for https://${DOMAIN}"
  info "Remember the Cloudflare A record (DNS only) pointing to this Pi's IP"
else
  info "Skipped"
fi

# ---------- 12. passwordless sudo (optional) ----------

# Lets remote tools (e.g. scripts or an agent over ssh) run sudo without a
# terminal. Anyone who gets this user's login gets root without a password.
# The default answer keeps the current state, so -y never changes it.
step "Passwordless sudo for $RUN_USER (optional)"
SUDOERS_FILE="/etc/sudoers.d/010_${RUN_USER}-nopasswd"
if sudo test -f "$SUDOERS_FILE"; then
  if ask "Passwordless sudo is enabled. Keep it?" y; then
    sudo chmod 440 "$SUDOERS_FILE"   # sudo warns about other modes
    info "Kept $SUDOERS_FILE"
  else
    sudo rm -f "$SUDOERS_FILE"
    info "Removed $SUDOERS_FILE, sudo asks for a password again"
  fi
elif ask "Enable passwordless sudo for $RUN_USER?" n; then
  tmp="$(mktemp)"
  echo "${RUN_USER} ALL=(ALL) NOPASSWD: ALL" > "$tmp"
  if sudo visudo -cf "$tmp" >/dev/null; then
    sudo install -m 440 -o root -g root "$tmp" "$SUDOERS_FILE"
    info "Wrote $SUDOERS_FILE"
  else
    warn "Generated sudoers line failed validation, skipped"
  fi
  rm -f "$tmp"
else
  info "Skipped"
fi

# ---------- done ----------

step "Done"
info "Reboot to start X and the analyzer: sudo reboot"
info "Logs: sudo journalctl -u power-analyzer.service -f"
if ask "Reboot now?" n; then
  sudo reboot
fi
