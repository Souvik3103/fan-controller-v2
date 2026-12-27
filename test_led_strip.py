import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import database
from led_strip import (
    DEFAULTS, ENCODE, LED_COUNT, RESET_BYTES, SPI_HZ, LEDService, LEDStore,
    LightingPolicy, SPIStrip, encode_frame, validate_settings
)


def printer(state, connected=True):
    return {"state": state, "connected": connected}


class StripTests(unittest.TestCase):
    def setUp(self):
        self.spi = Mock()
        self.strip = SPIStrip(factory=lambda: self.spi)

    def test_initialization_and_count(self):
        self.strip.initialize()
        self.spi.open.assert_called_once_with(0, 0)
        self.assertEqual(self.spi.mode, 0)
        self.assertEqual(self.spi.max_speed_hz, SPI_HZ)
        self.assertEqual(self.spi.bits_per_word, 8)
        self.assertEqual(LED_COUNT, 24)
        self.strip.shutdown()
        self.spi.close.assert_called_once()

    def test_grb_encoding_and_reset(self):
        frame = encode_frame((255, 0, 128), 100)
        pixel = ENCODE[0] + ENCODE[255] + ENCODE[128]
        self.assertEqual(len(frame), 2 * RESET_BYTES + 24 * 9)
        self.assertEqual(frame[:RESET_BYTES], bytes(RESET_BYTES))
        self.assertEqual(frame[RESET_BYTES:-RESET_BYTES], pixel * 24)
        self.assertEqual(ENCODE[0], bytes.fromhex("924924"))
        self.assertEqual(ENCODE[255], bytes.fromhex("db6db6"))

    def test_brightness_power_and_no_redundant_writes(self):
        self.strip.initialize()
        self.strip.set_color(200, 100, 50)
        self.strip.set_brightness(50)
        self.assertEqual(self.spi.xfer2.call_args.args[0], list(encode_frame((200, 100, 50), 50)))
        self.strip.set_brightness(50)
        self.assertEqual(self.spi.xfer2.call_count, 2)
        self.strip.all_off()
        self.assertEqual(self.spi.xfer2.call_args.args[0], list(encode_frame((0, 0, 0), 0)))

    def test_shutdown_writes_off_and_closes(self):
        self.strip.initialize()
        self.strip.render((255, 255, 255), 100)
        self.strip.shutdown()
        self.assertEqual(self.spi.xfer2.call_args.args[0], list(encode_frame((0, 0, 0), 0)))
        self.spi.close.assert_called_once()
        self.assertFalse(self.strip.connected)

    def test_initialization_failure_closes_device(self):
        self.spi.open.side_effect = PermissionError("denied")
        with self.assertRaises(PermissionError):
            self.strip.initialize()
        self.spi.close.assert_called_once()
        self.assertFalse(self.strip.connected)


class PolicyTests(unittest.TestCase):
    def setUp(self):
        self.policy = LightingPolicy()
        self.settings = dict(DEFAULTS)

    def resolve(self, state, now=100, connected=True):
        return self.policy.resolve(printer(state, connected), self.settings, now)

    def test_printing_is_always_white_at_selected_brightness(self):
        for state in ("PREPARE", "RUNNING", "SLICING", "INIT"):
            self.assertEqual(self.resolve(state)[:2], ((255, 255, 255), 100))
        self.settings["brightness"] = 65
        self.assertEqual(self.resolve("RUNNING")[:2], ((255, 255, 255), 65))

    def test_pause_and_completion(self):
        self.resolve("RUNNING")
        self.assertEqual(self.resolve("PAUSE")[0], (255, 190, 0))
        self.assertEqual(self.resolve("FINISH", 101)[0], (0, 255, 0))
        self.assertEqual(self.resolve("IDLE", 110)[0], (0, 255, 0))
        self.assertEqual(self.resolve("IDLE", 111)[:2], ((255, 180, 95), 18))

    def test_failure_latches_until_new_print_or_reset(self):
        self.resolve("RUNNING")
        self.assertEqual(self.resolve("FAILED")[0], (255, 0, 0))
        for state in ("IDLE", "PAUSE", "OFFLINE"):
            self.assertEqual(self.resolve(state)[0], (255, 0, 0))
        self.assertEqual(self.resolve("RUNNING")[0], (255, 255, 255))
        self.resolve("FAILED")
        self.policy.reset()
        self.assertEqual(self.resolve("FAILED")[0], (255, 180, 95))

    def test_offline_unknown_and_manual(self):
        self.assertEqual(self.resolve("RUNNING", connected=False)[:2], ((255, 0, 0), 12))
        self.assertEqual(self.resolve("UNKNOWN")[:2], ((210, 220, 255), 15))
        self.settings.update(automatic=False, rgb=[12, 34, 56], brightness=40)
        self.assertEqual(self.resolve("RUNNING")[:2], ((12, 34, 56), 40))
        self.settings["power"] = False
        self.assertEqual(self.resolve("RUNNING")[:2], ((0, 0, 0), 0))

    def test_settings_validation(self):
        for value in ({"brightness": -1}, {"brightness": 101}, {"power": 1},
                      {"rgb": [1, 2, 300]}, {"automatic": "false"}, {"other": True}):
            with self.assertRaises(ValueError):
                validate_settings(value)


class ServiceTests(unittest.TestCase):
    def test_settings_and_failure_persist(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(database, "DATABASE", str(Path(directory) / "led.db")):
                store = LEDStore()
                store.save({**DEFAULTS, "power": False, "brightness": 37})
                store.latch(True)
                loaded, latched = LEDStore().load()
                self.assertFalse(loaded["power"])
                self.assertEqual(loaded["brightness"], 37)
                self.assertTrue(latched)

    def test_worker_handles_missing_spi_and_stops(self):
        store = Mock()
        store.load.return_value = (dict(DEFAULTS), False)
        strip = Mock()
        strip.connected = False
        attempted = threading.Event()

        def fail():
            attempted.set()
            raise FileNotFoundError("SPI missing")

        strip.initialize.side_effect = fail
        monitor = Mock()
        monitor.get_state.return_value = printer("RUNNING")
        service = LEDService(monitor, store=store, strip=strip)
        service.start()
        try:
            self.assertTrue(attempted.wait(2))
            deadline = time.monotonic() + 2
            while not service.status()["hardware_error"] and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertFalse(service.status()["connected"])
            self.assertEqual(service.status()["printer_state"], "RUNNING")
        finally:
            service.stop()
        strip.shutdown.assert_called_once()


if __name__ == "__main__":
    unittest.main()
