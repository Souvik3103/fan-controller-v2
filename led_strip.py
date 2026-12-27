"""WS2812B illumination over SPI0, with printer-state lighting."""
import json
import logging
import math
import os
import threading
import time
from contextlib import closing
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from config import GPIO_PIN
from database import get_db
from night_lighting import night_window, printer_power

LOG = logging.getLogger(__name__)
LED_COUNT = 24
SPI_HZ = 2_400_000
RESET_BYTES = 100
OFF_REFRESH_SECONDS = 1.0
DEFAULTS = {
    "power": True, "automatic": True, "brightness": 100, "rgb": [255, 255, 255],
    "night_enabled": True, "latitude": 22.5726, "longitude": 88.3639, "timezone": "Asia/Kolkata"
}
PRINTING = {"RUNNING", "PREPARE", "SLICING", "INIT"}
# Each WS2812B bit occupies three SPI bits: 100 for zero, 110 for one.
ENCODE = tuple(
    int("".join("110" if value & (1 << bit) else "100" for bit in range(7, -1, -1)), 2).to_bytes(3, "big")
    for value in range(256)
)


def validate_settings(values):
    if not isinstance(values, dict) or not values or set(values) - set(DEFAULTS):
        raise ValueError("Provide valid LED settings.")
    for key in ("power", "automatic", "night_enabled"):
        if key in values and not isinstance(values[key], bool):
            raise ValueError(key + " must be true or false.")
    if "brightness" in values:
        v = values["brightness"]
        if type(v) is not int or not 0 <= v <= 100:
            raise ValueError("Brightness must be an integer from 0 to 100.")
    if "rgb" in values:
        rgb = values["rgb"]
        if not isinstance(rgb, (list, tuple)) or len(rgb) != 3 or any(
            type(v) is not int or not 0 <= v <= 255 for v in rgb
        ):
            raise ValueError("RGB must contain three integers from 0 to 255.")
    for key, limit in (("latitude", 90), ("longitude", 180)):
        if key in values:
            v = values[key]
            if type(v) not in (int, float) or not math.isfinite(v) or not -limit <= v <= limit:
                raise ValueError(key + " must be a valid coordinate.")
    if "timezone" in values:
        try:
            if not isinstance(values["timezone"], str):
                raise ValueError()
            ZoneInfo(values["timezone"])
        except (ValueError, ZoneInfoNotFoundError):
            raise ValueError("Enter a valid time zone such as Asia/Kolkata.") from None
    return values


class LEDStore:
    def __init__(self):
        with closing(get_db()) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS led_settings (id INTEGER PRIMARY KEY CHECK(id=1), settings TEXT NOT NULL, failure_latched INTEGER NOT NULL DEFAULT 0)")
            db.execute("INSERT OR IGNORE INTO led_settings(id,settings) VALUES (1,?)", (json.dumps(DEFAULTS),))

    def load(self):
        with closing(get_db()) as db:
            row = db.execute("SELECT settings,failure_latched FROM led_settings WHERE id=1").fetchone()
        return {**DEFAULTS, **json.loads(row["settings"])}, bool(row["failure_latched"])

    def save(self, settings):
        with closing(get_db()) as db, db:
            db.execute("UPDATE led_settings SET settings=? WHERE id=1", (json.dumps(settings),))

    def latch(self, value):
        with closing(get_db()) as db, db:
            db.execute("UPDATE led_settings SET failure_latched=? WHERE id=1", (int(value),))


def encode_frame(rgb, brightness):
    """Build one continuous SPI transfer with a low reset period at both ends."""
    r, g, b = (round(channel * brightness / 100) for channel in rgb)
    pixel = ENCODE[g] + ENCODE[r] + ENCODE[b]
    return bytes(RESET_BYTES) + pixel * LED_COUNT + bytes(RESET_BYTES)


class SPIStrip:
    def __init__(self, factory=None):
        self.factory = factory
        self.spi = None
        self.lock = threading.RLock()
        self.rgb = (255, 255, 255)
        self.brightness = 100
        self.last_frame = None

    @property
    def connected(self):
        return self.spi is not None

    def initialize(self):
        with self.lock:
            if self.spi is not None:
                return
            if GPIO_PIN == 10 or os.getenv("CAMERA_LED_GPIO", "").strip() == "10":
                raise RuntimeError("GPIO10 is reserved for SPI0 MOSI and conflicts with a GPIO output.")
            factory = self.factory
            if factory is None:
                import spidev
                factory = spidev.SpiDev
            spi = factory()
            try:
                spi.open(0, 0)
                spi.mode = 0
                spi.max_speed_hz = SPI_HZ
                spi.bits_per_word = 8
            except Exception:
                try:
                    spi.close()
                except Exception:
                    pass
                raise
            self.spi = spi
            self.last_frame = None

    def render(self, rgb, brightness, force=False):
        with self.lock:
            self.rgb, self.brightness = tuple(rgb), brightness
            if self.spi is None:
                raise RuntimeError("SPI is not open")
            frame = encode_frame(self.rgb, self.brightness)
            if force or frame != self.last_frame:
                self.spi.xfer2(list(frame))
                self.last_frame = frame

    def set_color(self, r, g, b):
        with self.lock:
            self.render((r, g, b), self.brightness)

    def set_brightness(self, value):
        with self.lock:
            self.render(self.rgb, value)

    def all_off(self):
        self.render((0, 0, 0), 0)

    def close(self):
        with self.lock:
            spi, self.spi = self.spi, None
            self.last_frame = None
            if spi is not None:
                spi.close()

    def shutdown(self):
        with self.lock:
            try:
                if self.spi is not None:
                    self.all_off()
            finally:
                self.close()


class LightingPolicy:
    """Tracks completion time and a persistent failure latch."""
    def __init__(self, failure_latched=False, save_latch=lambda value: None):
        self.failure_latched = failure_latched
        self.save_latch = save_latch
        self.previous = None
        self.green_until = 0
        self.ignore_failure = False

    def _latch(self, value):
        if value != self.failure_latched:
            self.save_latch(value)
            self.failure_latched = value

    def reset(self):
        self._latch(False)
        self.green_until = 0
        self.ignore_failure = self.previous == "FAILED"

    def resolve(self, printer, settings, now):
        connected = bool(printer.get("connected"))
        raw = str(printer.get("state") or "UNKNOWN").upper()
        state = raw if connected else "OFFLINE"
        if state != self.previous:
            if state != "FAILED":
                self.ignore_failure = False
            if state in PRINTING:
                self._latch(False)
                self.green_until = 0
            elif state == "FAILED" and not self.ignore_failure:
                self._latch(True)
                self.green_until = 0
            elif state == "FINISH" and self.previous in PRINTING | {"PAUSE"}:
                self.green_until = now + 10
            elif state not in {"FINISH", "IDLE"}:
                self.green_until = 0
            self.previous = state

        if not settings["power"]:
            return (0, 0, 0), 0, state
        if not settings["automatic"]:
            return tuple(settings["rgb"]), settings["brightness"], state
        if state in PRINTING:
            rgb, level = (255, 255, 255), 1
        elif self.failure_latched:
            rgb, level = (255, 0, 0), 1
        elif state == "PAUSE":
            rgb, level = (255, 190, 0), 1
        elif state == "OFFLINE":
            rgb, level = (255, 0, 0), 0.12
        elif state in {"FINISH", "IDLE"} and now < self.green_until:
            rgb, level = (0, 255, 0), 1
        elif state in {"IDLE", "FINISH"} or (state == "FAILED" and self.ignore_failure):
            rgb, level = (255, 180, 95), 0.18
        else:
            rgb, level = (210, 220, 255), 0.15
        return rgb, round(settings["brightness"] * level), state


class LEDService:
    def __init__(self, printer, store=None, strip=None, power_source=None):
        self.printer = printer
        self.power_source = power_source
        self.store = store or LEDStore()
        self.settings, latched = self.store.load()
        self.policy = LightingPolicy(latched, self.store.latch)
        self.strip = strip or SPIStrip()
        self.lock = threading.RLock()
        self.wake = threading.Event()
        self.stopping = threading.Event()
        self.thread = None
        self.reset_requested = False
        self.snapshot = {
            "connected": False, "hardware_error": None, "printer_state": "UNKNOWN",
            "color": None, "effective_brightness": 0, "failure_latched": latched,
            "effective_power": False, "night": {}
        }

    def status(self):
        with self.lock:
            return {**self.settings, **self.snapshot, "led_count": LED_COUNT}

    def update(self, values):
        validate_settings(values)
        with self.lock:
            updated = {**self.settings, **values}
            # A manual power action takes control away from the schedule.
            if "power" in values and "night_enabled" not in values:
                updated["night_enabled"] = False
            self.store.save(updated)
            self.settings = updated
        self.wake.set()
        return self.status()

    def reset(self):
        with self.lock:
            self.reset_requested = True
        self.wake.set()
        return self.status()

    def _run(self):
        retry_at = 0
        last_error = None
        previous_output = None
        last_off_refresh = 0
        try:
            while not self.stopping.is_set():
                self.wake.clear()
                try:
                    printer = self.printer.get_state()
                    tapo = self.power_source.get_state() if self.power_source else {}
                    with self.lock:
                        settings = dict(self.settings)
                        if self.reset_requested:
                            self.policy.reset()
                            self.reset_requested = False
                        night = {"enabled": settings["night_enabled"]}
                        if settings["night_enabled"]:
                            wall_time = time.time()
                            night.update(night_window(settings, wall_time))
                            on, source = printer_power(tapo, printer, wall_time)
                            night.update(printer_on=on, source=source)
                            # Keep the existing bright illumination during active prints.
                            printing = printer.get("connected") and printer.get("state") in PRINTING
                            settings["power"] = bool(on and (night["window"] or (settings["power"] and printing)))
                        night["effective_power"] = settings["power"]
                        rgb, brightness, state = self.policy.resolve(printer, settings, time.monotonic())
                        latched = self.policy.failure_latched
                        self.snapshot.update(printer_state=state, failure_latched=latched,
                                             effective_power=settings["power"], night=night)
                    now = time.monotonic()
                    if not self.strip.connected and now >= retry_at:
                        self.strip.initialize()
                        LOG.info("WS2812B SPI initialized")
                    if self.strip.connected:
                        # A strip can latch stray data while DIN is idle. Reassert
                        # black while off, leaving normal illumination unchanged.
                        off = not settings["power"] or brightness == 0 or not any(rgb)
                        refresh_off = off and now - last_off_refresh >= OFF_REFRESH_SECONDS
                        self.strip.render(rgb, brightness, force=refresh_off)
                        if refresh_off:
                            last_off_refresh = now
                        with self.lock:
                            self.snapshot.update(connected=True, hardware_error=None, printer_state=state,
                                                 color=list(rgb), effective_brightness=brightness,
                                                 failure_latched=latched)
                        last_error = None
                        if previous_output != (rgb, brightness, state):
                            LOG.info("LED lighting state %s, RGB %s, brightness %s%%", state, rgb, brightness)
                            previous_output = (rgb, brightness, state)
                    else:
                        with self.lock:
                            self.snapshot.update(printer_state=state, failure_latched=latched)
                except Exception as error:
                    try:
                        self.strip.close()
                    except Exception:
                        pass
                    message = str(error) or type(error).__name__
                    if message != last_error:
                        LOG.warning("WS2812B SPI unavailable: %s", message)
                        last_error = message
                    retry_at = time.monotonic() + 10
                    previous_output = None
                    with self.lock:
                        self.snapshot.update(connected=False, hardware_error=message, color=None,
                                             effective_brightness=0)
                self.wake.wait(0.25)
        finally:
            try:
                self.strip.shutdown()
            except Exception as error:
                LOG.warning("WS2812B shutdown failed: %s", error)
            with self.lock:
                self.snapshot.update(connected=False, color=None, effective_brightness=0)

    def start(self):
        if self.thread and self.thread.is_alive():
            return
        self.thread = threading.Thread(target=self._run, daemon=True, name="ws2812b-lighting")
        self.thread.start()

    def stop(self):
        self.stopping.set()
        self.wake.set()
        if self.thread:
            self.thread.join()
