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
   - Rename or duplicate the `.env.example` file to `.env` and update the `DATABASE_URL` variable

9.  **Test the Connection**:
   - Run the project and ensure it connects to the database successfully.


## Setup Chrome
First, install Chrome for Puppeteer to use:

```bash
sudo apt install chromium-browser
```
Note: the version installed by `npx puppeteer browsers install chrome` is not compatible with Puppeteer on Raspberry Pi


By default Chromium will try to translate pages that are not in the system language, which will show a popup on the page.

To prevent this popup, log into the Raspberry Pi and open chromium manually (simply enter `chromium` on the terminal). Then, go to `Settings > Languages` and disable translations.

## Add to autostart:
create a new service file:
```bash
sudo systemctl edit --force --full power-analyzer.service
```
and past the content for the existing power-analyzer.service:
```
[Unit]
Description=Weaving the Web Power Analyzer
After=network.target postgresql.service

[Service]
Type=simple
User=pi
WorkingDirectory=/home/pi/weaving-the-web-analyzer
ExecStart=/usr/bin/node server.js
Restart=on-failure
Environment=PORT=3000

[Install]
WantedBy=multi-user.target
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
