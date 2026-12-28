# Bambu Lab Dashboard / Fan Controller v2

A self-hosted dashboard I built for my Bambu Lab A1 and Raspberry Pi workshop
setup. It brings printer status, ventilation, lighting, power monitoring and
camera tools into one browser UI. This is a personal project, not an official
Bambu Lab product.

**Trying it with another Bambu printer?** I'd love feedback, especially your
printer model and firmware version, what works, and what doesn't. It was built
around an A1; other models, firmware versions and cloud API changes may behave
differently. In particular, the A1's reported chamber value is not a real
chamber measurement. Don't assume another model's readings or controls have
been verified.

## My setup

- Bambu Lab A1, connected through Bambu's cloud MQTT service.
- Raspberry Pi running this Python dashboard and a GPIO-controlled ventilation
  fan relay.
- Tapo P110 smart plug for printer power and energy monitoring.
- A separate camera server providing a WebRTC/WHEP stream, plus an optional
  GPIO-controlled case light.
- A 24-pixel WS2812B LED strip driven from the Pi's SPI port.

You don't need all of this hardware to try the dashboard. Start with the
[printer-only setup](#quick-start-printer-only), then add the pieces you have.
The dashboard offers:

- Live printer state, progress, temperatures and pause/resume/stop.
- Fan timer and print-state automation, temperature charts and events.
- Optional power monitoring, camera, lighting, and workshop tools such as
  timelapses, spool/cost tracking, maintenance and Telegram notifications.

The UI has **Live**, **Control**, **Insights**, and **Workshop** views.
Socket.IO and Chart.js are included locally, but the printer connection uses
the internet and Bambu's cloud.

## Before you start

- A Bambu printer linked to your Bambu account and connected to the cloud.
- A Raspberry Pi with Python 3, `venv`, `pip`, and network access. The project
  was built for a Pi; other Linux hosts may work for a mock-GPIO test but are
  not verified. Camera dependencies may need multimedia build packages if
  Python wheels aren't available.
- Your Bambu cloud **numeric user ID**, **access token**, and printer
  **device ID/serial**. This implementation uses cloud MQTT, not LAN-only
  mode. A printer's LAN access code is not the cloud access token.

The app does not currently have a Bambu login or token acquisition screen.
You need to obtain these values yourself. The unofficial
[OpenBambuAPI cloud reference](https://github.com/Doridian/OpenBambuAPI/blob/main/cloud-http.md)
describes cloud login, the account preference endpoint for `uid`, and the
bound-device endpoint for `dev_id`. API/login and verification requirements
can change. Treat the token like a password; never post it, your account
credentials, or unredacted API responses when asking for help.

**Security and safety:** The dashboard listens on all interfaces on port 5001
and has no built-in authentication. Anyone who can reach it can issue
printer and hardware commands. Use it only on a trusted network; do not expose
it directly to the internet. This is experimental software: monitor your
printer, verify actions on the device, and don't rely on it as a safety system.
Test power and automation only when safe.

## Quick start: printer only

This path needs no fan, Tapo, camera or LEDs. The app still initializes its
integrations and shows their panels; mock GPIO avoids driving a real fan pin.
The camera and LED hardware can report unavailable. The background timelapse
option defaults to on, so disable it under **Workshop → Automation** if you
don't have a camera.

1. Clone the repository and install dependencies:

   ```bash
   git clone https://github.com/Souvik3103/fan-controller-v2.git
   cd fan-controller-v2
   python3 -m venv .venv
   . .venv/bin/activate
   python -m pip install -r requirements.txt
   cp .env.example .env
   ```

2. Edit `.env` and set your values:

   ```dotenv
   BAMBU_MQTT_HOST=us.mqtt.bambulab.com
   BAMBU_MQTT_PORT=8883
   BAMBU_USER_ID=your_numeric_user_id
   BAMBU_ACCESS_TOKEN=your_cloud_access_token
   BAMBU_DEVICE_ID=your_printer_device_id
   GPIOZERO_PIN_FACTORY=mock
   BAMBU_AUTO_FAN=false
   ```

   The host shown is the project's default; your account's cloud region may
   require a different broker. The app adds `u_` to the user ID itself. Leave
   Tapo and Telegram credentials blank and `CAMERA_LED_GPIO` unset. The example
   camera address is specific to my network, not an automatic printer-camera
   connection. Never commit or share `.env`; `data/` contains private history
   and media and is also ignored by Git.

3. Start the dashboard:

   ```bash
   python app.py
   ```

   Open `http://<your-pi-ip>:5001/` from a device on your network. Look for
   the printer link and live status on **Live**, and `Bambu MQTT connected`
   in the terminal. Stop with `Ctrl+C`.

The mock fan controls only simulate output; they cannot operate hardware.
`BAMBU_AUTO_FAN=false` disables the fan automation engine, including its
print-history tracking. Workshop job tracking is separate. Change environment
settings before starting or restart the app after editing them.

## Choose your integrations

These are optional **hardware/configuration choices**, not separate packages or
feature flags: the current app starts the fan, Tapo, camera, lighting and
workshop components together, installs all dependencies from `requirements.txt`,
and keeps their UI panels visible. Mix the hardware you have; unavailable
components may show errors or disconnected status.

| What you have | What to configure |
| --- | --- |
| Printer only | Use mock GPIO and disable fan automation as above. |
| Fan and relay | Remove `GPIOZERO_PIN_FACTORY=mock`, set `GPIO_PIN` to the relay's BCM pin (default 17), and set `BAMBU_AUTO_FAN=true` if wanted. Use **Control** to select Bambu mode and configure automation. The relay output is active-high; use a suitable isolated driver and verify its wiring and polarity before connecting a fan. |
| Tapo P110 | Set account credentials and the plug's IP as described below. Other Tapo models are not confirmed. |
| Camera | Set `CAMERA_BASE_URL` to a compatible, separately hosted WHEP server. A printer's built-in camera is not automatically supported. |
| Lighting | Choose the optional GPIO case light, the SPI WS2812B strip, or both. They are separate outputs. |

### Tapo P110

Set these in `.env`, then restart the app:

```dotenv
TAPO_USERNAME=your_tapo_account_email
TAPO_PASSWORD=your_tapo_account_password
TAPO_P110_IP=your_plug_ip
```

The P110 must be reachable on the local network. Its address can also be
changed and saved in **Control → Printer power**; a saved address in the
database takes precedence over the initial `.env` value. The dashboard can
switch printer power and estimate energy costs. Never cut power during an
active print or while the printer needs to cool down. Auto-shutdown is opt-in.

### Camera and case light

The camera server must expose `/whep/cam/whep` under `CAMERA_BASE_URL`, and
the browser and controller must be able to reach it, including its WebRTC
media connection. This project does not set up that server.

```dotenv
CAMERA_BASE_URL=http://your-camera-server-ip:8091
# Optional, unused BCM pin for a suitable case-light driver or relay:
CAMERA_LED_GPIO=
CAMERA_LED_ACTIVE_HIGH=true
```

Choose a case-light pin different from `GPIO_PIN` and SPI's GPIO10. Don't
connect a light directly to a GPIO pin. Restart after changing `.env`.
Browser timelapses remain in the open tab until downloaded and are limited to
600 frames. Server-side timelapses use the same WHEP stream, consume CPU and
are saved in `data/camera` by default.

Scene-change monitoring is experimental: it can miss failures or flag normal
movement or lighting changes. It is not a trained spaghetti detector.
Automatic pause is disabled by default; verify the warnings before enabling it.

### WS2812B strip

My strip uses SPI0 MOSI (GPIO10), an external 5 V supply and a shared ground.
See [LED_LIGHTING.md](LED_LIGHTING.md) for wiring, SPI setup, permissions and
controls. Don't connect the strip directly to a GPIO power pin. The app assumes
24 pixels; night lighting defaults to Kolkata's coordinates and time zone, so
set your own location in the lighting panel.

### Telegram and workshop options

For notifications, create a Telegram bot, start a chat, and set
`TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in `.env`; keep the token private.
Configure timelapse, monitoring, costs and power automation under **Workshop →
Automation**. Automatic pause and power-off are disabled by default; background
timelapse is enabled by default. Some settings are persisted in SQLite and
survive restarts. Media retention defaults to 30 days and 2 GiB.

## Run on startup with systemd

The included [fan-controller.service](fan-controller.service) is **my setup's
template**, not a ready-to-use unit for every machine. Edit its `User`, `Group`,
`WorkingDirectory` and `ExecStart` for your account and clone path. Adjust
`SupplementaryGroups` for available GPIO/SPI groups and your hardware. For a
printer-only install, keep the mock GPIO setting in `.env`.

After editing the template, install it and start the service:

```bash
sudo cp fan-controller.service /etc/systemd/system/fan-controller.service
sudo systemctl daemon-reload
sudo systemctl enable --now fan-controller.service
sudo systemctl status fan-controller.service --no-pager
```

Use `sudo systemctl restart fan-controller.service` after configuration changes
and `journalctl -u fan-controller.service -f` for logs. Wait until printing
and fan cooldown are complete before restarting. Existing deployments may use
a different service name; check that before modifying them.

## Troubleshooting

- **Printer disconnected:** check the cloud broker/region, internet
  connectivity, numeric user ID, token and device ID. Tokens can expire. Check
  the app or service logs without sharing credentials.
- **GPIO error at startup:** use `GPIOZERO_PIN_FACTORY=mock` for printer-only
  testing, or check Pi GPIO support, permissions, pin conflicts and wiring.
- **Camera or LED unavailable:** those panels remain present without hardware.
  Check the WHEP endpoint or SPI wiring and permissions if you use them.
- **Tapo disconnected:** check credentials, network reachability and the saved
  plug IP in the dashboard.
- **No print history:** the fan automation engine's history requires Bambu mode
  and enabled automation; printer-only mode disables that engine.

When reporting a problem, include your model, firmware, host, the optional
hardware in use, and relevant **redacted** logs. See
[FUTURE_ENHANCEMENTS.md](FUTURE_ENHANCEMENTS.md) and [TODO.md](TODO.md) for
known ideas and unfinished work.
