# Bambu A1 Fan Controller Dashboard v2

Features:
- Bambu MQTT monitoring
- Live printer activity/stage
- Manual/Bambu fan modes
- Custom hour/minute/second timer
- Resume/Pause/Stop controls
- Estimated finish time
- Temperature history with 15m/1h/6h/24h ranges
- Print history
- System monitoring
- Latest 10 scrollable events
- SQLite persistence
- systemd-friendly background operation

## A1 dashboard

The dashboard has four views, reachable from the top bar (a bottom tab bar on
phones). Links such as `/#control` open a view directly, and the older anchors
(`#camera-tools`, `#printer-power`, `#thermal`, `#settings`) still work.

- **Live**: camera, print progress ring, pause/resume/stop, nozzle, bed and
  chamber temperatures, and an at-a-glance row for fan, LED strip, printer
  outlet and printer link. The A1 has no chamber sensor, so its chamber value
  is a constant 5 °C.
- **Control**: ventilation and fan automation, LED lighting with the night
  schedule, Tapo printer power, and the browser camera tools (case light,
  timelapse, scene monitoring).
- **Insights**: temperature and power charts, print history, events and host
  health.
- **Workshop**: recordings gallery, spools and print costs, maintenance,
  analytics and automation settings.

Stop, printer power-off (typed `POWER OFF`), media deletion and enabling
auto-pause or auto-shutdown ask for confirmation in the page. Telemetry is
flagged as stale only while a print is active, because an idle A1 reports
slowly.

Socket.IO and Chart.js are vendored in `static/vendor/`, so the dashboard works
without internet access.

For a UI-only update, keep a copy of `templates/dashboard.html`,
`templates/led.html`, `templates/workshop.html`, `static/console.css`,
`static/ui.js`, `static/dashboard.js`, `static/led.js` and
`static/workshop.js`. On the Pi, wait for an idle printer and completed fan
cooldown, then restart `fan-controller-v2.service` to reload cached templates.
Refresh `http://192.168.1.50:5001/` and check the camera, live status and
controls. To roll back, restore those files together and repeat the idle
restart and refresh. No database migration or hardware change is needed.

## Install

```bash
cd /home/souvikroy/fan-controller-v2
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
nano .env
```

Put your real Bambu values in `.env`.

For the Tapo P110, add the Tapo account credentials to the same file. The initial outlet address defaults to `192.168.1.2`; after setup, you can change and save it from the dashboard.

```dotenv
TAPO_USERNAME=your-tapo-account-email
TAPO_PASSWORD=your-tapo-account-password
TAPO_P110_IP=192.168.1.2
```

Install the added Tapo client in the project environment before restarting the service:

```bash
cd /home/souvikroy/fan-controller-v2
source .venv/bin/activate
pip install -r requirements.txt
```

## Run manually

```bash
source .venv/bin/activate
python3 app.py
```

Open:

http://<PI-IP>:5001

## systemd

Create:

`/etc/systemd/system/fan-controller.service`

Use the service file supplied with this project.

Then:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now fan-controller
sudo systemctl status fan-controller
```

Restart after updating the app or service file:

```bash
sudo cp /home/souvikroy/fan-controller-v2/fan-controller.service /etc/systemd/system/fan-controller.service
sudo systemctl daemon-reload
sudo systemctl restart fan-controller
sudo systemctl status fan-controller --no-pager
```

Check the dashboard and API from a client on the LAN:

```bash
curl -fsS http://192.168.1.50:5001/ >/dev/null && echo "Dashboard is responding"
curl -fsS http://192.168.1.50:5001/api/status
curl -fsS http://192.168.1.50:5001/api/print-summary
```

Logs:

```bash
journalctl -u fan-controller -f
```

## Important

Do not commit `.env` or the SQLite database.

Add to `.gitignore`:

```text
.env
data/fan.db
.venv/
__pycache__/
*.pyc
```

## Printer camera

The dashboard connects to the existing Raspberry Pi WebRTC/WHEP stream. The
default camera page is `http://192.168.1.50:8091` and the stream endpoint is
`/whep/cam/whep`. Set `CAMERA_BASE_URL` in the controller's `.env` if the
camera server address changes. The browser must be able to reach the camera's
WebRTC media connection on the LAN as well as the dashboard.

The camera panel provides live video, reconnect, fullscreen, JPEG snapshots,
and browser-based timelapse capture. Timelapses stay in the open tab's memory.
Stop capture and download the video before closing or refreshing the tab.
Capture is limited to 600 frames. Video export depends on browser support for
MediaRecorder and canvas capture.

**Spaghetti watch** is an experimental scene-change warning. Set a baseline
while the bed is visible. It checks for persistent changes every three seconds
and can warn about normal print movement or lighting changes. It can miss
failures and does not identify spaghetti reliably. It does not pause the
printer. Keep the tab open while watching and inspect the camera when alerted.

### Optional case light

Configure an unused BCM GPIO number in the controller's `.env` only after
choosing a suitable low-voltage light driver or relay. Leave it unset to keep
the light control disabled. The pin must differ from `GPIO_PIN`, used by the
fan. Do not connect a light strip directly to a GPIO pin.

```dotenv
CAMERA_BASE_URL=http://192.168.1.50:8091
# Set this to your chosen unused BCM GPIO number
# CAMERA_LED_GPIO=
# Set false for an active-low driver
CAMERA_LED_ACTIVE_HIGH=true
```

Restart the dashboard service after changing the environment or code. The
light output is initialized when first used and is turned off on a clean
controller shutdown.

## Background workshop tools

The **Print operations** section provides server-side timelapses, scene-change
alerts, spool inventory, cost tracking, Telegram notifications and opt-in
power automation. The background worker runs while the controller service is
running, even when the dashboard tab is closed.

Install the updated dependencies in the Pi's project environment:

```bash
cd /home/souvikroy/fan-controller-v2
source .venv/bin/activate
python -m pip install -r requirements.txt
```

This adds aiortc, PyAV and Pillow for camera decoding and video encoding.
Installation on some Pi/Python combinations may require system multimedia
build dependencies if wheels are unavailable. Camera processing uses CPU.
The existing WHEP camera endpoint must be reachable from the controller.

Set optional Telegram credentials in `.env` after creating a bot and starting
a chat with it. Obtain the chat ID for the intended conversation and keep the
bot token private.

```dotenv
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
# Optional absolute path, defaults to data/camera under the project
# WORKSHOP_MEDIA_DIR=/home/souvikroy/fan-controller-v2/data/camera
```

Restart the actual dashboard service after installation, when no print is
active. For the previously used service name:

```bash
sudo systemctl restart fan-controller-v2
sudo systemctl status fan-controller-v2 --no-pager
```

### How the features behave

- Automatic timelapse is enabled by default. A background recording starts
  when a fresh RUNNING state is observed and is finalized when the job ends.
  Recordings can be split by camera or controller interruptions. Files are
  saved under `data/camera` by default. The worker stops adding media when
  that directory reaches 2 GiB. Delete old items in the gallery to free space.
- Scene monitoring is disabled by default. It compares small grayscale images
  to an adaptive baseline every five seconds. It can miss failures or flag
  ordinary motion and lighting changes. It has no trained spaghetti model.
  Repeated alerts can request a pause only when explicitly enabled and the
  printer reports a fresh RUNNING state. Verify results before enabling pause.
- Automatic power off is disabled by default. After a witnessed successful
  completion it waits for the configured cooldown and a fresh idle/finished
  state and nozzle temperature at or below the configured limit. Stale or
  active states cancel shutdown. Restarting the controller clears pending
  shutdowns. The power-on button waits up to three minutes for connectivity.
- Electricity costs use trapezoidal integration of available P110 watt readings
  during each tracked job. Gaps over 45 seconds are excluded. Set the price
  per kWh before the job starts. Missing data makes the estimate incomplete.
- Add spools with their initial filament weight and purchase price. Allocate
  grams to jobs manually or import the `filament used [g]` line from a sliced
  `.gcode` file up to 30 MB. Map each estimate to its spool. Completed job
  allocations reduce estimated remaining stock. Costs use the currency set
  when the job and spool were created.
- Telegram delivery is best effort with a bounded queue and retries. Anomaly
  messages include the saved image. Local events remain available when
  Telegram is not configured. The test button sends a real message.

See [FUTURE_ENHANCEMENTS.md](FUTURE_ENHANCEMENTS.md) and [TODO.md](TODO.md).

## WS2812B printer lighting

See [LED_LIGHTING.md](LED_LIGHTING.md) for the SPI configuration, dashboard controls, deployment and rollback.
