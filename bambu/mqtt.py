#!/usr/bin/env python3

import json
import ssl
import threading
import time

import paho.mqtt.client as mqtt

from config import (
    BAMBU_MQTT_HOST,
    BAMBU_MQTT_PORT,
    BAMBU_USER_ID,
    BAMBU_ACCESS_TOKEN,
    BAMBU_DEVICE_ID,
)

STAGE_NAMES = {
    0: None,
    1: "Auto Bed Leveling",
    2: "Preheating Heatbed",
    3: "Vibration Compensation",
    4: "Changing Filament",
    5: "M400 Pause",
    6: "Filament Runout",
    7: "Heating Hotend",
    8: "Calibrating Extrusion",
    9: "Scanning Bed Surface",
    10: "Inspecting First Layer",
    11: "Identifying Build Plate",
    12: "Calibrating Micro Lidar",
    13: "Homing Toolhead",
    14: "Cleaning Nozzle",
    15: "Checking Extruder Temperature",
    16: "Paused by User",
    17: "Front Cover Error",
    18: "Calibrating Micro Lidar",
    19: "Calibrating Extrusion Flow",
    20: "Nozzle Temperature Error",
    21: "Heatbed Temperature Error",
    22: "Unloading Filament",
    23: "Skipped Step",
    24: "Loading Filament",
    25: "Motor Noise Calibration",
    26: "AMS Connection Lost",
    27: "Low Fan Speed",
    28: "Chamber Temperature Error",
    29: "Cooling Chamber",
    30: "Paused by G-code",
    31: "Motor Noise Calibration",
    32: "Nozzle Filament Covered",
    33: "Cutter Error",
    34: "First Layer Error",
    35: "Nozzle Clog",
    36: "Checking Absolute Accuracy",
    37: "Absolute Accuracy Calibration",
    38: "Checking Absolute Accuracy",
    39: "Calibrating Nozzle Offset",
    40: "High Temperature Bed Leveling",
    41: "Checking Quick Release",
    42: "Checking Door / Cover",
    43: "Laser Calibration",
    44: "Checking Platform",
    45: "Checking Camera Position",
    46: "Calibrating Camera",
    47: "Bed Leveling Phase 1",
    48: "Bed Leveling Phase 2",
    49: "Heating Chamber",
    50: "Cooling Heatbed",
    51: "Printing Calibration Lines",
    52: "Checking Material",
    53: "Camera Calibration",
    54: "Waiting for Heatbed Temperature",
    55: "Checking Material Position",
    56: "Calibrating Cutter",
    57: "Measuring Surface",
    58: "Thermal Preconditioning",
    59: "Homing Blade Holder",
    60: "Calibrating Camera Offset",
    61: "Calibrating Blade Holder",
    62: "Testing Hotend",
    63: "Waiting for Chamber Temperature",
    64: "Preparing Hotend",
    65: "Calibrating Nozzle Detection",
    66: "Purifying Chamber Air",
    77: "Preparing AMS",
    255: None,
}

GCODE_STATES = {
    "IDLE": "Idle",
    "PREPARE": "Preparing",
    "RUNNING": "Printing",
    "PAUSE": "Paused",
    "FINISH": "Print Finished",
    "FAILED": "Print Failed",
    "SLICING": "Slicing",
    "INIT": "Initializing",
    "OFFLINE": "Offline",
}

ORB_HOST = "127.0.0.1"
ORB_PORT = 1883


class InfoOrbsBridge:
    def __init__(self):
        self.client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="bambu-to-info-orbs")
        self.setup_sent = False
        self.last_values = {}
        self.last_publish_ts = {}
        self.client.on_connect = self._connected
        self.client.connect_async(ORB_HOST, ORB_PORT, 60)
        self.client.loop_start()

    def _connected(self, client, userdata, flags, reason_code, properties=None):
        self.setup_sent = False
        self.last_values.clear()
        self.last_publish_ts.clear()

    def publish_if_changed(self, topic: str, payload: dict, min_interval: float = 1.0):
        now = time.time()
        serialized = json.dumps(payload, separators=(",", ":"))
        prev = self.last_values.get(topic)
        last_sent = self.last_publish_ts.get(topic, 0)

        if prev != serialized and (now - last_sent) >= min_interval:
            self.client.publish(topic, serialized, qos=0, retain=False)
            self.last_values[topic] = serialized
            self.last_publish_ts[topic] = now

    @staticmethod
    def get_state_bg(state: str):
        s = (state or "").upper()
        if s in ("OFFLINE", "FAILED"):
            return "TFT_RED", "TFT_WHITE"
        if s in ("RUNNING", "PRINTING"):
            return "TFT_GREEN", "TFT_BLACK"
        if s in ("PAUSE", "PAUSED"):
            return "TFT_ORANGE", "TFT_BLACK"
        if s in ("HEATING", "PREPARE", "INIT"):
            return "TFT_DARKGREY", "TFT_CYAN"
        return "TFT_DARKGREY", "TFT_WHITE"

    def build_setup_json(self, state: str):
        bg_state, text_state = self.get_state_bg(state)
        bg_other, text_other = "TFT_BLACK", "TFT_CYAN"

        return {
            "orbs": [
                {
                    "orbid": 0,
                    "topicsrc": "bambu/printer/progress",
                    "orbdesc": "PROGRESS",
                    "orbvalunit": "%",
                    "xpostxt": 120,
                    "ypostxt": 30,
                    "xposval": 120,
                    "yposval": 120,
                    "orbsize": 18,
                    "orb-bg": bg_other,
                    "orb-textcol": text_other,
                    "jsonfield": "progress",
                },
                {
                    "orbid": 1,
                    "topicsrc": "bambu/printer/nozzle",
                    "orbdesc": "NOZZLE",
                    "orbvalunit": "C",
                    "xpostxt": 120,
                    "ypostxt": 30,
                    "xposval": 120,
                    "yposval": 120,
                    "orbsize": 18,
                    "orb-bg": bg_other,
                    "orb-textcol": text_other,
                    "jsonfield": "temp",
                },
                {
                    "orbid": 2,
                    "topicsrc": "bambu/printer/state",
                    "orbdesc": "STATE",
                    "orbvalunit": "",
                    "xpostxt": 120,
                    "ypostxt": 30,
                    "xposval": 120,
                    "yposval": 120,
                    "orbsize": 18,
                    "orb-bg": bg_state,
                    "orb-textcol": text_state,
                    "jsonfield": "state",
                },
                {
                    "orbid": 3,
                    "topicsrc": "bambu/printer/printstatus",
                    "orbdesc": "STATUS",
                    "orbvalunit": "",
                    "xpostxt": 120,
                    "ypostxt": 30,
                    "xposval": 120,
                    "yposval": 120,
                    "orbsize": 18,
                    "orb-bg": bg_other,
                    "orb-textcol": text_other,
                    "jsonfield": "status",
                },
                {
                    "orbid": 4,
                    "topicsrc": "bambu/printer/bed",
                    "orbdesc": "BED",
                    "orbvalunit": "C",
                    "xpostxt": 120,
                    "ypostxt": 30,
                    "xposval": 120,
                    "yposval": 120,
                    "orbsize": 18,
                    "orb-bg": bg_other,
                    "orb-textcol": text_other,
                    "jsonfield": "temp",
                },
            ]
        }

    def send_setup_once(self, state: str):
        if self.setup_sent:
            return

        setup = self.build_setup_json(state)
        self.client.publish(
            "info-orbs/setup/orbs",
            json.dumps(setup, separators=(",", ":")),
            qos=0,
            retain=False,
        )
        self.setup_sent = True

    def publish(self, state, progress, status, nozzle_temp, bed_temp):
        self.send_setup_once(str(state).upper())

        self.publish_if_changed("bambu/printer/state", {"state": str(state).upper()})
        self.publish_if_changed("bambu/printer/progress", {"progress": int(progress or 0)})
        self.publish_if_changed("bambu/printer/printstatus", {"status": str(status).upper()})
        self.publish_if_changed("bambu/printer/nozzle", {"temp": int(nozzle_temp or 0)})
        self.publish_if_changed("bambu/printer/bed", {"temp": int(bed_temp or 0)})

    def close(self):
        self.client.loop_stop()
        self.client.disconnect()


class BambuMonitor:
    def __init__(self):
        self.lock = threading.Lock()
        self.client = None
        self.connected = False
        self.bridge = InfoOrbsBridge()

        self.state = {
            "state": "UNKNOWN",
            "state_label": "Unknown",
            "stage": None,
            "stage_id": None,
            "activity": "Unknown",
            "progress": 0,
            "remaining_minutes": None,
            "current_layer": None,
            "total_layers": None,
            "nozzle_temperature": None,
            "nozzle_target_temperature": None,
            "bed_temperature": None,
            "bed_target_temperature": None,
            "chamber_temperature": None,
            "wifi_signal": None,
            "filename": None,
            "error": None,
            "error_code": None,
            "print_speed": None,
            "print_type": None,
            "ams_slots": [],
            "last_update": None,
        }

    def send_command(self, command, param=None):
        if not self.connected or self.client is None:
            raise RuntimeError("Bambu MQTT is not connected.")

        payload = {
            "print": {
                "sequence_id": str(int(time.time())),
                "command": command,
            }
        }

        if param is not None:
            payload["print"]["param"] = param

        topic = f"device/{BAMBU_DEVICE_ID}/request"

        result = self.client.publish(topic, json.dumps(payload), qos=1)
        if result.rc != mqtt.MQTT_ERR_SUCCESS:
            raise RuntimeError(f"MQTT publish failed: {result.rc}")

        print("Bambu command sent:", command)

    def request_status(self):
        if not self.connected or self.client is None:
            return
        topic = f"device/{BAMBU_DEVICE_ID}/request"
        self.client.publish(topic, json.dumps({
            "pushing": {"sequence_id": "1", "command": "pushall"}
        }), qos=1)

    def resume_print(self):
        self.send_command("resume")

    def pause_print(self):
        self.send_command("pause")

    def stop_print(self):
        self.send_command("stop")

    def get_state(self):
        with self.lock:
            result = dict(self.state)
            result["connected"] = self.connected
            return result

    @staticmethod
    def number(value):
        try:
            return float(value)
        except (TypeError, ValueError):
            return None

    def calculate_activity(self):
        state = self.state.get("state")
        stage_id = self.state.get("stage_id")
        stage = STAGE_NAMES.get(stage_id)

        if stage:
            return stage

        return GCODE_STATES.get(state, str(state).title() if state else "Unknown")

    def publish_to_orb(self):
        try:
            state = str(self.state.get("state") or "OFFLINE").upper()
            progress = int(self.state.get("progress") or 0)
            status = str(
                self.state.get("activity")
                or self.state.get("state_label")
                or state
            ).upper()
            nozzle = self.state.get("nozzle_temperature") or 0
            bed = self.state.get("bed_temperature") or 0

            self.bridge.publish(
                state=state,
                progress=progress,
                status=status,
                nozzle_temp=nozzle,
                bed_temp=bed,
            )
        except Exception as e:
            print("Orb publish failed:", e)

    def parse_message(self, payload):
        try:
            data = json.loads(payload)
        except Exception:
            return

        report = data.get("print")
        if not report:
            return

        with self.lock:
            if "gcode_state" in report:
                value = report["gcode_state"]
                self.state["state"] = value
                self.state["state_label"] = GCODE_STATES.get(value, value)

            if "stg_cur" in report:
                try:
                    self.state["stage_id"] = int(report["stg_cur"])
                except (TypeError, ValueError):
                    pass

            if "mc_percent" in report:
                try:
                    self.state["progress"] = int(report["mc_percent"])
                except (TypeError, ValueError):
                    pass

            if "mc_remaining_time" in report:
                try:
                    self.state["remaining_minutes"] = int(report["mc_remaining_time"])
                except (TypeError, ValueError):
                    pass

            if "layer_num" in report:
                try:
                    self.state["current_layer"] = int(report["layer_num"])
                except (TypeError, ValueError):
                    pass

            if "total_layer_num" in report:
                try:
                    self.state["total_layers"] = int(report["total_layer_num"])
                except (TypeError, ValueError):
                    pass

            mappings = {
                "nozzle_temper": "nozzle_temperature",
                "nozzle_target_temper": "nozzle_target_temperature",
                "bed_temper": "bed_temperature",
                "bed_target_temper": "bed_target_temperature",
                "chamber_temper": "chamber_temperature",
            }

            for source, target in mappings.items():
                if source in report:
                    self.state[target] = self.number(report[source])
            if "nozzle_temper" in report:
                self.state["nozzle_updated"] = time.time()

            if "gcode_file" in report and report["gcode_file"]:
                self.state["filename"] = report["gcode_file"]

            if "wifi_signal" in report:
                self.state["wifi_signal"] = report["wifi_signal"]

            if "print_type" in report:
                self.state["print_type"] = report["print_type"]

            if "ams" in report and isinstance(report["ams"], dict):
                slots = []
                ams = report["ams"]
                trays = ams.get("tray") or ams.get("tray_info") or []
                if isinstance(trays, dict):
                    trays = list(trays.values())
                if not trays:
                    for unit in ams.get("ams", []) if isinstance(ams.get("ams"), list) else []:
                        unit_trays = unit.get("tray") or unit.get("tray_info") or []
                        if isinstance(unit_trays, list):
                            trays.extend(unit_trays)
                for tray in trays:
                    if not isinstance(tray, dict):
                        continue
                    slot_id = tray.get("tray_id") or tray.get("id")
                    if slot_id is not None:
                        slots.append({
                            "slot": str(slot_id),
                            "tag": tray.get("tag_uid"),
                            "material": tray.get("tray_type") or tray.get("type"),
                            "color": tray.get("tray_color") or tray.get("color"),
                        })
                self.state["ams_slots"] = slots

            if "spd_lvl" in report:
                self.state["print_speed"] = report["spd_lvl"]

            if "print_error" in report:
                error = report["print_error"]
                self.state["error_code"] = (
                    None if error in (None, 0, "0", "") else error
                )

            self.state["activity"] = self.calculate_activity()
            self.state["stage"] = STAGE_NAMES.get(self.state.get("stage_id"))
            self.state["last_update"] = time.time()

            self.publish_to_orb()

    def on_connect(self, client, userdata, flags, reason_code, properties):
        if reason_code == 0:
            print("Bambu MQTT connected.")
            self.connected = True

            report_topic = f"device/{BAMBU_DEVICE_ID}/report"
            client.subscribe(report_topic)

            request_topic = f"device/{BAMBU_DEVICE_ID}/request"
            client.publish(
                request_topic,
                json.dumps({
                    "pushing": {
                        "sequence_id": "1",
                        "command": "pushall",
                    }
                }),
            )
            print("Requested full Bambu status.")
        else:
            print("Bambu MQTT failed:", reason_code)
            self.connected = False

    def on_disconnect(self, client, userdata, disconnect_flags, reason_code, properties):
        print("Bambu MQTT disconnected:", reason_code)
        self.connected = False

    def on_message(self, client, userdata, message):
        payload = message.payload.decode("utf-8", errors="ignore")
        self.parse_message(payload)

    def connect_loop(self):
        while True:
            try:
                self.client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
                self.client.username_pw_set(
                    username=f"u_{BAMBU_USER_ID}",
                    password=BAMBU_ACCESS_TOKEN,
                )
                self.client.tls_set(cert_reqs=ssl.CERT_REQUIRED)
                self.client.on_connect = self.on_connect
                self.client.on_disconnect = self.on_disconnect
                self.client.on_message = self.on_message

                print(f"Connecting to {BAMBU_MQTT_HOST}:{BAMBU_MQTT_PORT}...")

                self.client.connect(
                    BAMBU_MQTT_HOST,
                    BAMBU_MQTT_PORT,
                    keepalive=60,
                )

                self.client.loop_forever()

            except Exception as error:
                print("Bambu MQTT error:", error)
                self.connected = False
                time.sleep(10)

    def start(self):
        thread = threading.Thread(target=self.connect_loop, daemon=True)
        thread.start()
        return thread


if __name__ == "__main__":
    monitor = BambuMonitor()
    monitor.start()
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("Stopping Bambu monitor...")
        if monitor.bridge:
            monitor.bridge.close()