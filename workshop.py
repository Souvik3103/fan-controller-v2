"""Independent print lifecycle and opt-in workshop automation."""
import threading
import time

import feature_store as store
from camera_worker import CameraWorker
from database import add_event
from notifications import Notifications

PRINTING = {"PREPARE", "RUNNING", "SLICING", "INIT"}
ACTIVE = PRINTING | {"PAUSE"}
IDLE = {"IDLE", "FINISH", "FAILED"}
FRESH_SECONDS = 120


def fresh(printer, now=None):
    now = time.time() if now is None else now
    stamp = printer.get("last_update")
    return bool(printer.get("connected") and stamp and 0 <= now - stamp <= FRESH_SECONDS)


class Workshop:
    def __init__(self, bambu, tapo):
        self.bambu, self.tapo = bambu, tapo
        self.notifications = Notifications()
        self.camera = CameraWorker(self.anomaly)
        self.lock = threading.RLock()
        self.job_id = None
        self.job_name = ""
        self.job_started = None
        self.last_energy = None
        self.last_seen = None
        self.runout = False
        self.shutdown_at = None
        self.power_wait_until = None
        self.power_state = "Idle"
        self.last_status_request = 0
        self.power_anomaly = None
        self.power_anomaly_since = None
        self.power_alerted = False
        self.last_prune = 0
        self.stop_event = threading.Event()
        self.thread = None

    def notify(self, message, photo=None):
        if store.settings()["notifications"]:
            self.notifications.send(message, photo)
        else:
            add_event("WORKSHOP", message)

    def anomaly(self, job_id, photo):
        with self.lock:
            if job_id != self.job_id:
                return
            printer = self.bambu.get_state()
            if not fresh(printer) or printer.get("state") != "RUNNING":
                return
            self.notify("Possible print anomaly on " + self.job_name + ". Check the camera.", photo)
            config = store.settings()
            if config["monitor_enabled"] and config["auto_pause"]:
                try:
                    self.bambu.pause_print()
                    add_event("WORKSHOP", "Automatic pause requested after repeated scene changes")
                except Exception:
                    add_event("WORKSHOP", "Automatic pause could not be sent")

    def cancel_shutdown(self):
        with self.lock:
            self.shutdown_at = None
            self.power_wait_until = None
            self.power_state = "Idle"

    def power_on(self):
        with self.lock:
            self.shutdown_at = None
            self.tapo.set_power(True)
            self.power_wait_until = time.time() + 180
            self.power_state = "Waiting for printer"
        add_event("WORKSHOP", "Printer power on requested; waiting for connectivity")

    def status(self):
        with self.lock:
            return {
                "job_id": self.job_id, "power_state": self.power_state,
                "shutdown_at": self.shutdown_at, "camera": self.camera.status,
                "telegram_configured": self.notifications.configured,
                "notification_result": self.notifications.last_result
            }

    def _energy(self, tapo):
        stamp, watts = tapo.get("last_update"), tapo.get("current_power_w")
        if not self.job_id or not tapo.get("connected") or stamp is None or watts is None:
            self.last_energy = None
            return
        if self.last_energy and stamp == self.last_energy[0]:
            return
        if self.last_energy:
            old_time, old_watts = self.last_energy
            dt = stamp - old_time
            if 0 < dt <= 45:
                store.add_energy(self.job_id, (old_watts + watts) / 2 * dt / 3600000, dt)
        self.last_energy = (stamp, watts)

    def tick(self, now=None):
        now = time.time() if now is None else now
        config = store.settings()
        if now - self.last_prune >= 3600:
            try:
                store.prune_media(config["media_retention_days"], config["media_max_gb"])
            except Exception:
                add_event("WORKSHOP", "Media retention pruning failed")
            self.last_prune = now
        printer, tapo = self.bambu.get_state(), self.tapo.get_state()
        valid = fresh(printer, now)
        state = printer.get("state") if valid else None
        with self.lock:
            if self.power_wait_until:
                if valid:
                    self.power_wait_until = None
                    self.power_state = "Printer connected"
                elif now >= self.power_wait_until:
                    self.power_wait_until = None
                    self.power_state = "Printer connection timed out"
                    self.notify("Printer did not connect within 180 seconds of power on.")

            if state in ACTIVE:
                self.last_seen = now
                if self.shutdown_at:
                    self.shutdown_at = None
                    self.power_state = "Shutdown cancelled · print active"
                if state == "RUNNING" and self.job_id is None:
                    self.job_name = printer.get("filename") or "Unknown print"
                    self.job_id = store.start_job(self.job_name, config)
                    self.job_started = now
                    self.last_energy = None
                    self.notify("Print started: " + self.job_name)
                is_runout = state == "PAUSE" and (
                    printer.get("stage_id") == 6 or "runout" in str(printer.get("activity", "")).lower())
                if is_runout and not self.runout:
                    self.notify("Filament runout reported: " + (self.job_name or "printer"))
                self.runout = is_runout
            elif self.job_id and state in IDLE:
                result = "FINISH" if state == "FINISH" else "FAILED" if state == "FAILED" else "CANCELLED"
                self._energy(tapo)
                store.finish_job(self.job_id, result)
                self.notify("Print " + result.lower() + ": " + self.job_name)
                self.job_id = None
                self.last_energy = None
                self.runout = False
                if result == "FINISH" and config["auto_shutdown"]:
                    self.shutdown_at = now + config["shutdown_minutes"] * 60
                    self.power_state = "Cooling down"
            elif self.job_id and not valid and self.last_seen and now - self.last_seen > 300:
                store.finish_job(self.job_id, "INTERRUPTED")
                self.notify("Print tracking interrupted: " + self.job_name)
                self.job_id = None
                self.last_energy = None

            if self.job_id and valid:
                self._energy(tapo)
            elif not valid:
                self.last_energy = None

            self.camera.set_target(
                self.job_id if valid and state in ACTIVE else None, self.job_name,
                config["auto_timelapse"], config["monitor_enabled"])

            watts = tapo.get("current_power_w")
            power_valid = (state == "RUNNING" and self.job_id and self.job_started and
                           now - self.job_started >= 120 and tapo.get("connected") and
                           tapo.get("last_update") and 0 <= now - tapo["last_update"] <= 45 and
                           watts is not None)
            anomaly = None
            if power_valid:
                if watts > config["power_alert_watts"]:
                    anomaly = "high"
                elif config["power_low_watts"] and watts < config["power_low_watts"]:
                    anomaly = "low"
            if anomaly != self.power_anomaly:
                self.power_anomaly = anomaly
                self.power_anomaly_since = now if anomaly else None
                self.power_alerted = False
            if anomaly and not self.power_alerted and now - self.power_anomaly_since >= 60:
                self.notify("Unexpected " + anomaly + " power draw: " + str(round(watts)) + " W during " + self.job_name)
                self.power_alerted = True

            if self.shutdown_at:
                if printer.get("connected") and now - self.last_status_request >= 30:
                    self.last_status_request = now
                    try:
                        self.bambu.request_status()
                    except Exception:
                        pass
                if not config["auto_shutdown"] or not valid or state not in {"IDLE", "FINISH"}:
                    self.shutdown_at = None
                    self.power_state = "Shutdown cancelled · state unavailable"
                elif now >= self.shutdown_at:
                    nozzle = printer.get("nozzle_temperature")
                    nozzle_stamp = printer.get("nozzle_updated")
                    if (nozzle is not None and nozzle <= config["cool_nozzle"] and nozzle_stamp and
                            0 <= now - nozzle_stamp <= FRESH_SECONDS):
                        # Recheck immediately before switching mains power.
                        latest = self.bambu.get_state()
                        if (fresh(latest) and latest.get("state") in {"IDLE", "FINISH"} and
                                latest.get("nozzle_temperature") is not None and
                                latest["nozzle_temperature"] <= config["cool_nozzle"] and latest.get("nozzle_updated") and
                                0 <= time.time() - latest["nozzle_updated"] <= FRESH_SECONDS):
                            try:
                                self.tapo.set_power(False)
                                self.power_state = "Printer power off"
                                self.notify("Printer powered off after cooldown.")
                            except Exception:
                                self.power_state = "Power off failed"
                                self.notify("Automatic power off failed. Check the P110.")
                        self.shutdown_at = None
                    else:
                        self.power_state = "Waiting for nozzle cooldown"

    def _run(self):
        while not self.stop_event.is_set():
            try:
                self.tick()
            except Exception as error:
                print("Workshop automation error:", type(error).__name__)
            self.stop_event.wait(2)

    def start(self):
        store.recover_jobs()
        self.notifications.start()
        self.camera.start()
        self.thread = threading.Thread(target=self._run, daemon=True, name="workshop")
        self.thread.start()

    def stop(self):
        self.stop_event.set()
        if self.thread and self.thread is not threading.current_thread():
            self.thread.join(timeout=20)
        self.camera.stop()
