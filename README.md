## Quick install

On a fresh Raspberry Pi OS **with desktop** install (not Lite), run as your normal user (not root):
```bash
curl -fsSL https://raw.githubusercontent.com/javl/weaving-the-web-analyzer/main/install.sh | bash
```
or with wget:
```bash
wget -qO- https://raw.githubusercontent.com/javl/weaving-the-web-analyzer/main/install.sh | bash
```
This installs git, clones the repo to `~/weaving-the-web-analyzer` (or updates it if already there) and runs the installer from there. Add `-s -- -y` after `bash` to accept all defaults.

If you already cloned the repo, run it directly:
```bash
./install.sh      # asks before optional steps
./install.sh -y   # accept all defaults (skips Caddy, leaves passwordless sudo as it is)
```
It runs all the steps below, and switches the desktop to X11 with autologin and the HyperPixel rotated to landscape, so the browser and overlay have a display. Reboot afterwards.

## Passwordless sudo (optional)

The installer asks whether the user may run `sudo` without a password. This is off by default. It is useful when scripts or tools (for example Claude Code) control the Pi over ssh, since they cannot type a password. The installer writes `/etc/sudoers.d/010_<user>-nopasswd`; when it already exists it asks whether to keep it, so rerun `./install.sh` and answer "no" to turn it off again. With `-y` the current setting is left alone.

To do it by hand:
```bash
echo "$USER ALL=(ALL) NOPASSWD: ALL" | sudo tee /etc/sudoers.d/010_$USER-nopasswd
sudo chmod 440 /etc/sudoers.d/010_$USER-nopasswd
```
Remove the file to turn it off. Anyone who gets this user's login (password or ssh key) is root without further checks, so only enable it with key-based ssh on a trusted network.

## Local development (Docker)

On a development machine you can run PostgreSQL in Docker instead of installing it system-wide. The app itself still runs natively. The Raspberry Pi does not use Docker.

1. Start the database:
   ```bash
   docker compose up -d
   ```
2. Create `.env` from `.env.example` and set:
   ```
   DATABASE_URL=postgresql://web_user:web_password@localhost:5433/weaving_the_web
   FAKE_SENSOR=true
   CHROMIUM_PATH=/usr/bin/chromium   # wherever Chromium/Chrome lives on your machine
   ```
   The container listens on host port `5433` to avoid clashing with a local PostgreSQL. Set `DB_PORT` in `.env` to use another port (and update `DATABASE_URL` to match).
3. Install dependencies and start the server (tables are created automatically):
   ```bash
   npm install
   npm run server
   ```

Stop the database with `docker compose down`. Data is kept in the `pgdata` volume; `docker compose down -v` deletes it.

## Install Node.js

Node.js (v18 or newer, v22 LTS recommended) is required to run the server and overlay. Install it from NodeSource so `node` ends up at `/usr/bin/node` (used by the systemd service below):

```bash
sudo apt update
sudo apt install -y curl ca-certificates build-essential python3
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

`build-essential` and `python3` are needed to compile the native `i2c-bus` module.

Check the install:
```bash
node -v
npm -v
```

Then install the project dependencies from the project folder:
```bash
npm install
```

Note: the `nodejs` package from the default Raspberry Pi OS repositories lags behind (Bookworm ships v18, which is end-of-life); use NodeSource as shown above.

## Enable I2C (with HyperPixel 4)

The INA219 power sensor is read over I2C. The HyperPixel 4 display uses almost all GPIO pins (including the regular I2C pins GPIO2/3 and the SPI pins), so the standard I2C interface must stay **off**. Instead, the HyperPixel overlay creates its own software I2C bus (named `i2c@0`), available on the I2C header on the back of the display. Connect the INA219 there.

1. **Keep the conflicting interfaces disabled** in `sudo raspi-config` > Interface Options:

   | Option              | Setting |
   |---------------------|---------|
   | I2C                 | No      |
   | SPI                 | No      |
   | Serial Port (hardware) | No   |
   | 1-Wire              | No      |

   `/boot/firmware/config.txt` should contain:
   ```
   dtparam=i2c_arm=off
   dtparam=spi=off
   dtoverlay=vc4-kms-v3d
   dtoverlay=vc4-kms-dpi-hyperpixel4
   dtparam=rotate=90,touchscreen-swapped-x-y,touchscreen-inverted-x
   ```

2. **Load the `i2c-dev` module** so `/dev/i2c-*` device files are created (enabling I2C in raspi-config would also do this, but it turns on the conflicting `i2c_arm` pins):
   ```bash
   echo i2c-dev | sudo tee /etc/modules-load.d/i2c-dev.conf
   sudo modprobe i2c-dev
   ```

3. **Check the sensor** (optional):
   ```bash
   sudo apt install -y i2c-tools
   sudo i2cdetect -l          # find the bus named i2c@0, e.g. i2c-15
   sudo i2cdetect -y 15       # use that bus number
   ```
   The INA219 should show up at address `40`.

   Note: the bus number of `i2c@0` can change between reboots (it has been both 13 and 15). The app detects it automatically at startup, so leave `I2C_BUS` unset in `.env` unless you need to force a specific bus.

4. **Fix the hostname warning** (optional): if `sudo` prints `unable to resolve host analyzer`, add the hostname to `/etc/hosts`:
   ```
   127.0.1.1   analyzer
   ```

## Setting Up the PostgreSQL Database

Follow these steps to set up the PostgreSQL database for this project:

1. **Install PostgreSQL**:
   - On Debian-based systems (like Raspbian):
     ```bash
     sudo apt update
     sudo apt install postgresql postgresql-contrib
     ```

2. **Start the PostgreSQL Service**:
   - Ensure the PostgreSQL service is running:
     ```bash
     sudo systemctl start postgresql
     sudo systemctl enable postgresql
     ```

3. **Access the PostgreSQL Command Line**:
   - Switch to the `postgres` user:
     ```bash
     sudo -i -u postgres
     ```
   - Open the PostgreSQL shell:
     ```bash
     psql
     ```

4. **Create a New Database**:
   - Run the following command to create a database:
     ```sql
     CREATE DATABASE weaving_the_web;
     ```

5. **Create a New User**:
   - Create a user with a password:
     ```sql
     CREATE USER web_user WITH PASSWORD 'your_password';
     ```

6. **Grant Privileges**:
   - Grant all privileges on the database to the user:
     ```sql
     GRANT ALL ON DATABASE weaving_the_web TO web_user;
     ALTER DATABASE weaving_the_web OWNER TO web_user;
     ```

7. **Exit the PostgreSQL Shell**:
   - Type `\q` to exit.
   - Type `exit` to return to your regular user.

8. **Update the Project Configuration**:
   - Rename or duplicate the `.env.example` file to `.env` and update the variables:

     | Variable       | Description |
     |----------------|-------------|
     | `DATABASE_URL` | `postgresql://web_user:your_password@localhost/weaving_the_web`, using the password from step 5 |
     | `FAKE_SENSOR`  | `true` to generate fake readings (no sensor needed), `false` on the Pi with the INA219 connected |
     | `I2C_BUS`      | Optional. I2C bus the INA219 is on. Leave unset to auto-detect the HyperPixel bus (`i2c@0`) |
     | `I2C_ADDRESS`  | Optional. INA219 address, decimal or hex, default `0x40` |
     | `INTERVAL_MS`  | Optional. Sample interval, default `50`. Keep it above 34 ms (one INA219 conversion with 32-sample averaging) |
     | `WARMUP_SECONDS` | Optional. Unmeasured wait after the browser starts, default `5` |
     | `CHROMIUM_PATH` | Optional. Chromium binary, default `/usr/bin/chromium-browser` |
     | `PORT`         | Optional. Web server port, default `3000` |

9.  **Test the Connection**:
   - Run the project and ensure it connects to the database successfully.


## Setup Chrome
First, install Chrome for Puppeteer to use:

```bash
sudo apt install chromium   # called chromium-browser on Bookworm and older
```
Note: the version installed by `npx puppeteer browsers install chrome` is not compatible with Puppeteer on Raspberry Pi. If the binary is not `/usr/bin/chromium-browser`, set `CHROMIUM_PATH` in `.env`.

By default Chromium offers to translate pages that are not in the system language, which shows a popup on the page. Disable it with a policy:
```bash
sudo mkdir -p /etc/chromium/policies/managed
echo '{ "TranslateEnabled": false }' | sudo tee /etc/chromium/policies/managed/weaving-the-web.json
```
(use `/etc/chromium-browser/policies/managed` for the `chromium-browser` package).

## CPU governor

The default `ondemand` governor switches the CPU between 1.5 and 2.4 GHz depending on load, which makes identical runs differ by up to ~300 mW. Keep it at full speed on every boot with a oneshot service (see `cpu-performance.service` in `install.sh`), or for the current boot only:
```bash
echo performance | sudo tee /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor
```

## Reduce background activity

Everything else running on the Pi shows up in the measurements. `install.sh` disables and masks services and timers that are not needed or can wake up mid-run:

- Services: bluetooth, cups, udisks2, rpcbind/NFS, NetworkManager-wait-online, rpi-eeprom-update, wayvnc-control, packagekit, sysstat
- Timers: apt-daily, apt-daily-upgrade, man-db, e2scrub_all, fstrim, dpkg-db-backup, plocate-updatedb
- User services (for all users): pipewire, wireplumber, filter-chain, mpris-proxy, gvfs volume monitors
- `config.txt`: `dtoverlay=disable-bt`, `dtparam=audio=off`
- Activity LED off (`/etc/tmpfiles.d/analyzer-leds.conf`); it is on the measured rail and blinks on SD access
- journald keeps logs in RAM (`/etc/systemd/journald.conf.d/90-analyzer.conf`), so no SD writes mid-run

Kept: wifi (NetworkManager, wpa_supplicant), avahi (needed for `analyzer.local`), ssh, lightdm, PostgreSQL, Caddy, logrotate. To undo one, `sudo systemctl unmask <unit>` (add `--global` for user services) and enable it again. Record new baselines after changing any of this.

## Add to autostart:
create a new service file:
```bash
sudo systemctl edit --force --full power-analyzer.service
```
and past the content for the existing power-analyzer.service:
```
[Unit]
Description=Weaving the Web Power Analyzer
After=network.target postgresql.service graphical.target

[Service]
Type=simple
User=pi
WorkingDirectory=/home/pi/weaving-the-web-analyzer
ExecStart=/usr/bin/npm run all
Restart=always
RestartSec=5
Environment=PORT=3000
Environment=DISPLAY=:0
Environment=XAUTHORITY=/home/pi/.Xauthority

[Install]
WantedBy=graphical.target
```

Then enable the service:
```bash
sudo systemctl enable --now power-analyzer.service
```

Check status:
```bash
sudo systemctl status power-analyzer.service
```
or running logs:
```bash
sudo journalctl -u power-analyzer.service -f
```

## HTTPS with a custom domain (Caddy)

To reach the tool at `https://analyzer.jaspervanloenen.com` instead of `http://<pi-ip>:3000`, Caddy runs as a reverse proxy in front of the app. It gets a real Let's Encrypt certificate using the Cloudflare DNS challenge, so the Pi does not need to be reachable from the internet. The domain only works for devices on the same network as the Pi.

1. **Cloudflare DNS record**:
   - In the Cloudflare dashboard for `jaspervanloenen.com`, go to DNS and add a record:
     - Type: `A`
     - Name: `analyzer`
     - IPv4 address: the Pi's local IP (e.g. `192.168.2.9`)
     - Proxy status: **DNS only** (grey cloud). Cloudflare's proxy cannot reach a private IP.
   - Give the Pi a fixed IP (DHCP reservation in the router) so the record stays correct.

2. **Cloudflare API token**:
   - Go to My Profile > API Tokens > Create Token and use the **Edit zone DNS** template.
   - Limit it to the zone `jaspervanloenen.com` and copy the token.

3. **Install Caddy** from the official repository (the Debian package cannot load plugins), then add the Cloudflare DNS plugin:
   ```bash
   sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
   curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
   curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
   sudo apt update && sudo apt install -y caddy
   sudo caddy add-package github.com/caddy-dns/cloudflare
   sudo apt-mark hold caddy
   ```
   `apt-mark hold` prevents `apt upgrade` from replacing Caddy with a build without the plugin. To update Caddy later, use `sudo caddy upgrade` (keeps plugins).

4. **Give Caddy the API token** (paste the token without quotes or braces):
   ```bash
   sudo mkdir -p /etc/systemd/system/caddy.service.d
   printf '[Service]\nEnvironment=CLOUDFLARE_API_TOKEN=%s\n' 'PASTE_TOKEN_HERE' | sudo tee /etc/systemd/system/caddy.service.d/override.conf >/dev/null
   sudo chmod 600 /etc/systemd/system/caddy.service.d/override.conf
   sudo systemctl daemon-reload
   ```

5. **Configure Caddy**: replace the contents of `/etc/caddy/Caddyfile` with:
   ```
   analyzer.jaspervanloenen.com {
       tls {
           dns cloudflare {env.CLOUDFLARE_API_TOKEN}
       }
       reverse_proxy localhost:3000
   }
   ```

6. **Start Caddy and check the logs**:
   ```bash
   sudo systemctl restart caddy
   sudo journalctl -u caddy -f
   ```
   Wait for `certificate obtained successfully`, then open `https://analyzer.jaspervanloenen.com`.

### Troubleshooting

- **`API token '' appears invalid`**: the token is not reaching Caddy. Check that `/etc/systemd/system/caddy.service.d/override.conf` exists, then run `sudo systemctl daemon-reload && sudo systemctl restart caddy`.
- **502 Bad Gateway / `dial tcp [::1]:3000: connect: connection refused`**: Caddy works, but the app is not running. Check `sudo systemctl status power-analyzer.service`.
- **Domain does not resolve**: run `dig analyzer.jaspervanloenen.com` on a device in the network. If there is no answer, the router probably blocks DNS answers pointing to private IPs ("DNS rebinding protection"); whitelist the domain in the router settings.
