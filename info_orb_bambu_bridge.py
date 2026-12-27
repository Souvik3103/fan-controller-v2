#!/usr/bin/env python3
import json
import time
import paho.mqtt.client as mqtt

ORB_HOST = "127.0.0.1"
ORB_PORT = 1883

last_values = {}
last_publish_ts = {}

def publish_if_changed(client, topic: str, payload: dict, min_interval: float = 1.0):
    global last_values, last_publish_ts

    now = time.time()
    serialized = json.dumps(payload, separators=(",", ":"))
    prev = last_values.get(topic)
    last_sent = last_publish_ts.get(topic, 0)

    if prev != serialized and (now - last_sent) >= min_interval:
        client.publish(topic, serialized, qos=0, retain=False)
        last_values[topic] = serialized
        last_publish_ts[topic] = now

def bg_for_state(state: str):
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

def build_setup_json(state: str):
    bg_state, text_state = bg_for_state(state)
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
                "jsonfield": "progress"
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
                "jsonfield": "temp"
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
                "jsonfield": "state"
            },
            {
                "orbid": 3,
                "topicsrc": "bambu/printer/printstatus",
                "orbdesc": "STATUS",
                "orbvalunit": "",
                "xpostxt": 120,
                "ypostyt": 30,
                "xposval": 120,
                "yposval": 120,
                "orbsize": 18,
                "orb-bg": bg_other,
                "orb-textcol": text_other,
                "jsonfield": "status"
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
                "jsonfield": "temp"
            }
        ]
    }

class InfoOrbsBridge:
    def __init__(self):
        self.client = mqtt.Client(client_id="info-orbs-bambu-bridge")
        self.client.connect(ORB_HOST, ORB_PORT, 60)
        self.client.loop_start()
        self.setup_sent = False

    def send_setup_once(self, state: str):
        if self.setup_sent:
            return

        setup = build_setup_json(state)
        self.client.publish(
            "info-orbs/setup/orbs",
            json.dumps(setup, separators=(",", ":")),
            qos=0,
            retain=False
        )
        self.setup_sent = True

    def publish(self, state, progress, status, nozzle_temp, bed_temp):
        self.send_setup_once(state)

        publish_if_changed(self.client, "bambu/printer/state", {"state": str(state).upper()})
        publish_if_changed(self.client, "bambu/printer/progress", {"progress": int(progress or 0)})
        publish_if_changed(self.client, "bambu/printer/printstatus", {"status": str(status).upper()})
        publish_if_changed(self.client, "bambu/printer/nozzle", {"temp": int(nozzle_temp or 0)})
        publish_if_changed(self.client, "bambu/printer/bed", {"temp": int(bed_temp or 0)})

    def close(self):
        self.client.loop_stop()
        self.client.disconnect()

if __name__ == "__main__":
    bridge = InfoOrbsBridge()

    bridge.publish(
        state="OFFLINE",
        progress=0,
        status="OFFLINE",
        nozzle_temp=0,
        bed_temp=0
    )

    print("Info-Orbs bridge started. Waiting for Bambu updates...")
    try:
        while True:
            # Replace with real values from your Bambu monitor
            # Example:
            # bridge.publish("PRINTING", 42, "PRINTING", 220, 65)
            time.sleep(1)
    except KeyboardInterrupt:
        print("Stopping bridge...")
        bridge.close()