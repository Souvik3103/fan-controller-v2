import io
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import database
import feature_store as store
from camera_worker import SceneChangeDetector
from workshop import Workshop
from workshop_api import workshop_blueprint
from flask import Flask
from PIL import Image


class WorkshopTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_patch = patch.object(database, "DATABASE", str(Path(self.tmp.name) / "test.db"))
        self.db_patch.start()
        database.init_database()
        store.init_features()
        store.save_settings({"notifications": False})
        self.printer = Mock()
        self.tapo = Mock()
        self.now = time.time()
        self.state = {"connected": True, "state": "IDLE", "last_update": self.now,
                      "nozzle_temperature": 35, "nozzle_updated": self.now, "filename": "part"}
        self.power = {"connected": True, "current_power_w": 120, "last_update": self.now}
        self.printer.get_state.side_effect = lambda: dict(self.state)
        self.tapo.get_state.side_effect = lambda: dict(self.power)
        self.workshop = Workshop(self.printer, self.tapo)

    def tearDown(self):
        self.db_patch.stop()
        self.tmp.cleanup()

    def tick(self, seconds=0, state=None, **extra):
        now = self.now + seconds
        self.state.update(last_update=now, nozzle_updated=now, **extra)
        if state:
            self.state["state"] = state
        self.power["last_update"] = now
        with patch("workshop.time.time", return_value=now):
            self.workshop.tick(now)

    def test_energy_and_material_cost(self):
        store.save_settings({"electricity_rate": 10})
        sid = store.add_spool("White", "PLA", "#ffffff", 1000, 800)
        self.tick(0, "RUNNING")
        jid = self.workshop.job_id
        self.tick(15, "RUNNING")
        self.tick(30, "FINISH")
        store.set_materials(jid, [{"spool_id": sid, "grams": 50}])
        job = store.jobs()[0]
        self.assertEqual(job["state"], "FINISH")
        self.assertAlmostEqual(job["energy_kwh"], 0.001)
        self.assertAlmostEqual(job["material_cost"], 40)
        self.assertEqual(store.spools()[0]["remaining_g"], 950)
        self.assertAlmostEqual(store.monthly_costs()[0]["electricity_cost"], 0.01)

    def test_shutdown_requires_cool_fresh_idle(self):
        store.save_settings({"auto_shutdown": True, "shutdown_minutes": 1})
        self.tick(0, "RUNNING")
        self.tick(10, "FINISH")
        self.tick(71, "FINISH", nozzle_temperature=70)
        self.tapo.set_power.assert_not_called()
        self.tick(75, "FINISH", nozzle_temperature=35)
        self.tapo.set_power.assert_called_once_with(False)

    def test_new_print_cancels_shutdown(self):
        store.save_settings({"auto_shutdown": True, "shutdown_minutes": 1})
        self.tick(0, "RUNNING")
        self.tick(10, "FINISH")
        self.tick(20, "RUNNING")
        self.tick(80, "RUNNING")
        self.assertIsNone(self.workshop.shutdown_at)
        self.tapo.set_power.assert_not_called()

    def test_stale_state_cancels_shutdown(self):
        store.save_settings({"auto_shutdown": True, "shutdown_minutes": 1})
        self.tick(0, "RUNNING")
        self.tick(10, "FINISH")
        self.state["connected"] = False
        self.workshop.tick(self.now + 20)
        self.assertIsNone(self.workshop.shutdown_at)
        self.tapo.set_power.assert_not_called()

    def test_detector_requires_repeated_changes(self):
        detector = SceneChangeDetector()
        dark = Image.new("RGB", (100, 100), "black")
        light = Image.new("RGB", (100, 100), "white")
        config = store.settings()
        self.assertFalse(detector.evaluate(dark, config))
        for _ in range(5):
            self.assertFalse(detector.evaluate(light, config))
        self.assertTrue(detector.evaluate(light, config))
        self.assertFalse(detector.evaluate(light, config))

    def test_pause_requires_opt_in_and_fresh_running_state(self):
        self.tick(0, "RUNNING")
        jid = self.workshop.job_id
        self.workshop.anomaly(jid, "unused.jpg")
        self.printer.pause_print.assert_not_called()
        store.save_settings({"monitor_enabled": True, "auto_pause": True})
        self.state["connected"] = False
        self.workshop.anomaly(jid, "unused.jpg")
        self.printer.pause_print.assert_not_called()
        self.state["connected"] = True
        self.workshop.anomaly(jid, "unused.jpg")
        self.printer.pause_print.assert_called_once()

    def test_power_alert_requires_sustained_readings(self):
        self.power["current_power_w"] = 600
        self.workshop.notify = Mock()
        self.tick(0, "RUNNING")
        self.tick(121, "RUNNING")
        self.tick(182, "RUNNING")
        messages = [call.args[0] for call in self.workshop.notify.call_args_list]
        self.assertEqual(sum("Unexpected high power" in m for m in messages), 1)
        self.tick(190, "RUNNING")
        messages = [call.args[0] for call in self.workshop.notify.call_args_list]
        self.assertEqual(sum("Unexpected high power" in m for m in messages), 1)

    def test_gcode_estimate_and_settings_api(self):
        app = Flask(__name__)
        app.register_blueprint(workshop_blueprint(self.workshop))
        client = app.test_client()
        response = client.post("/api/workshop/gcode-estimate", data={
            "file": (io.BytesIO(b"; filament used [g] = 12.5, 3.2\nG1 X0\n"), "part.gcode")
        })
        self.assertEqual(response.json["grams"], [12.5, 3.2])
        response = client.post("/api/workshop/settings", json={"auto_pause": True})
        self.assertEqual(response.status_code, 400)

    def test_ams_sync_matches_unique_material(self):
        sid = store.add_spool("AMS White", "PLA", "#ffffff", 1000, 800)
        matched = store.sync_ams([{"slot": "1", "material": "PLA", "color": "FFFFFF"}])
        self.assertEqual(matched, [{"spool_id": sid, "slot": "1", "material": "PLA"}])
        spool = store.spools()[0]
        self.assertEqual(spool["ams_slot"], "1")

    def test_maintenance_and_analytics(self):
        self.tick(0, "RUNNING")
        self.tick(3600, "FINISH")
        items = store.maintenance_items()
        self.assertTrue(items)
        item = items[0]
        store.complete_maintenance(item["id"])
        data = store.analytics()
        self.assertEqual(data["totals"]["jobs"], 1)
        self.assertEqual(data["totals"]["completed"], 1)


if __name__ == "__main__":
    unittest.main()
