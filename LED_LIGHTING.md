# WS2812B lighting

The dashboard drives 24 WS2812B LEDs through SPI0 using /dev/spidev0.0,
mode 0 at 2.4 MHz. The strip receives GRB bytes encoded as three SPI bits
per LED bit (0 = 100, 1 = 110). Each transfer includes a low reset period
before and after the 24 pixels. The standalone test script was not present in
the workspace, so this encoding is an implementation assumption to compare
with the working script on the Pi.

## Behaviour

Automatic mode defaults to on, with power on and brightness at 100%. Printing
and preparation use steady white on all pixels. The brightness slider scales
all colours. Paused prints use yellow. A successful completion shows green for
10 seconds, then dim warm white. Failed prints stay red until a new print or
the dashboard reset. A disconnected printer uses dim red, and an unknown
state uses dim neutral white. Manual mode uses the selected RGB colour.
The power toggle takes priority in both modes.

Settings and the failure latch are stored in the existing SQLite database.
The controller writes when the encoded output changes and refreshes the off frame once per second. Shutdown sends
an off frame when SPI is available. The strip provides no feedback, so
“SPI ready” means the bus opened and accepted the transfer. Inspect the strip
to confirm illumination.

## Connections

Use the connections already tested on the Pi.

| Strip | Connection |
| --- | --- |
| DIN | Physical pin 19, GPIO10 / SPI0 MOSI, through 330 Ω |
| GND | Physical pin 9 and external supply GND |
| 5V | External regulated 5V supply |

Use a supply rated for the strip's maximum current. Reserve SPI0 MOSI for
the strip while it is connected. Other SPI traffic on MOSI can change the
strip output. The controller checks for a GPIO10 conflict with the configured
fan or camera light output.

## Deployment

Finish any print before restarting the controller. On the Pi, inspect the
deployed service and device permissions first.

```bash
systemctl cat fan-controller-v2
ls -l /dev/spidev0.0
getent group spi
```

If SPI is disabled, enable it with `sudo raspi-config nonint do_spi 0` and
reboot if the device does not appear. The service template in this project is
`fan-controller.service`. The deployed unit is named `fan-controller-v2`.
The template includes the spi supplementary group. To extend the deployed
unit without replacing its existing settings, create this drop-in after
confirming the spi group exists.

```bash
sudo install -d /etc/systemd/system/fan-controller-v2.service.d
sudo tee /etc/systemd/system/fan-controller-v2.service.d/ws2812b-spi.conf > /dev/null <<'EOF'
[Service]
SupplementaryGroups=spi
EOF
```

The device should be writable by the spi group. If its group or mode differs,
set a persistent udev rule for this device.

```bash
sudo groupadd --system --force spi
sudo tee /etc/udev/rules.d/70-ws2812b-spi.rules > /dev/null <<'EOF'
SUBSYSTEM=="spidev", KERNEL=="spidev0.0", GROUP="spi", MODE="0660"
EOF
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=spidev
```

Install dependencies in the project environment and restart the service.

```bash
cd /home/souvikroy/fan-controller-v2
.venv/bin/python -m pip install -r requirements.txt
sudo systemctl daemon-reload
sudo systemctl restart fan-controller-v2
sudo systemctl status fan-controller-v2 --no-pager
journalctl -u fan-controller-v2 -n 80 --no-pager
```

Open the dashboard and select Control, then LED lighting. The service continues to run as its
configured user.

## Rollback

Stop the service after the print finishes. Restore the previous application
files and requirements from your project backup. The added SQLite table can
remain in place. Remove the SPI drop-in if you created it and the udev rule
if you created it for this feature.

```bash
sudo systemctl stop fan-controller-v2
sudo rm /etc/systemd/system/fan-controller-v2.service.d/ws2812b-spi.conf
sudo rm /etc/udev/rules.d/70-ws2812b-spi.rules
sudo systemctl daemon-reload
sudo udevadm control --reload-rules
sudo systemctl start fan-controller-v2
```

Skip removal commands for files you did not create. When restoring the
application, remove the added LED include and script along with the backend
changes. A clean stop sends an off frame while the new controller is running.

## Automated checks

```bash
.venv/bin/python -m unittest test_led_strip test_camera test_workshop -v
```

The LED tests use a mock SPI device. They cover encoding, brightness, power,
mode, state transitions, completion timing, failure and disconnect handling,
persistence, initialization errors and shutdown. Confirm the physical strip
on the Pi after deployment.

## LEDs glow while power is off

The controller resends a black frame once per second while the strip output
is off. This clears data that may have been picked up on DIN. The dashboard
power switch controls LED data and leaves the external 5V supply connected.

If colours still appear, check that the strip DIN is connected to GPIO10
through the 330 ohm resistor and that the Pi and 5V supply share ground.
Reserve SPI0 MOSI for the strip. A 10 kohm pull-down from DIN to GND near
the first LED can help keep DIN low between transfers. For a 5V strip,
a 74AHCT125 level shifter can improve signal reliability if the direct
3.3V signal remains marginal. Power down before changing wiring.

Restart the dashboard service after updating led_strip.py, once any print
has finished. The off refresh does not change the selected power setting.

## Night lighting

Night lighting is enabled by default. The schedule starts one hour before local
sunset and ends at sunrise when the printer is powered on. The Tapo P110 is the
preferred source of power status. A fresh Bambu connection is used when P110
status is unavailable. The existing daytime illumination during active prints
is retained when LED power is enabled.

The initial coordinates are Kolkata (22.5726, 88.3639) and the time zone is
Asia/Kolkata. Set the actual latitude, longitude and IANA time zone under
Location and time zone in the LED lighting panel and save the schedule. Sunrise and sunset are calculated locally.

The LED power toggle takes manual control and disables the night schedule.
Enable Night lighting and save to resume scheduling. Colour mode and brightness
remain available during scheduled operation.
