from datetime import datetime, timedelta
import ipaddress
import threading
import time
import platform
import signal
import logging

from flask import Flask, Response, render_template, jsonify, request
from flask_socketio import SocketIO

from config import BAMBU_COOLDOWN_MINUTES
from database import (
    init_database,
    get_state,
    update_state,
    get_events,
    get_temperature_history,
    get_temperature_history_since,
    add_temperature,
    add_event,
    get_prints,
    get_print_summary,
    get_tapo_p110_ip,
    set_tapo_p110_ip,
    get_tapo_energy_history
)
from fan.controller import FanController
from fan.timer import TimerManager
from bambu.mqtt import BambuMonitor
from automation.engine import AutomationEngine
from tapo_p110 import TapoP110Monitor
from camera import CameraLight, CAMERA_BASE_URL, CAMERA_WHEP_PATH, whep_request, session_path
from workshop import Workshop
from workshop_api import workshop_blueprint
from feature_store import init_features
from led_strip import LEDService


app = Flask(__name__)
socketio = SocketIO(app, cors_allowed_origins="*")

init_database()
init_features()

fan = FanController()
timer = TimerManager(fan)
bambu = BambuMonitor()
automation = AutomationEngine(fan, timer, bambu)
tapo_p110 = TapoP110Monitor(get_tapo_p110_ip())
camera_light = CameraLight()
led_lighting = LEDService(bambu, power_source=tapo_p110)
workshop = Workshop(bambu, tapo_p110)
app.register_blueprint(workshop_blueprint(workshop))


def build_status():
    state = get_state()
    printer = bambu.get_state()

    remaining = printer.get("remaining_minutes")
    end_time = None

    if remaining is not None and printer.get("state") in (
        "PREPARE", "RUNNING", "SLICING", "INIT"
    ):
        end_time = (
            datetime.now() + timedelta(minutes=int(remaining))
        ).isoformat(timespec="minutes")

    last_update = printer.get("last_update")
    telemetry_age = (
        max(0, round(time.time() - last_update, 1))
        if last_update is not None else None
    )

    return {
        "fan": {
            "on": fan.is_on,
            "mode": state["control_mode"],
            "timer_remaining": timer.remaining()
        },
        "printer": {
            **printer,
            "connected": bambu.connected,
            "estimated_end_time": end_time,
            "telemetry_age_seconds": telemetry_age
        },
        "tapo": tapo_p110.get_state(),
        "led": led_lighting.status()
    }


@app.get("/")
def dashboard():
    return render_template("dashboard.html", camera_url=CAMERA_BASE_URL)


@app.post("/api/camera/whep")
def camera_whep():
    if request.mimetype != "application/sdp" or not request.data or len(request.data) > 65536:
        return jsonify({"error": "Expected a WebRTC SDP offer."}), 400
    code, body, location = whep_request("POST", CAMERA_WHEP_PATH, request.data)
    path = session_path(location)
    if code not in (200, 201) or not path:
        return jsonify({"error": "Camera stream is unavailable."}), 502
    response = Response(body, status=code, mimetype="application/sdp")
    response.headers["Location"] = "/api/camera/session/" + path.rsplit("/", 1)[-1]
    return response


@app.delete("/api/camera/session/<session_id>")
def camera_session_close(session_id):
    if not session_id or not all(c.isalnum() or c in "-_" for c in session_id):
        return jsonify({"error": "Invalid session."}), 400
    code, _, _ = whep_request("DELETE", CAMERA_WHEP_PATH + "/" + session_id)
    return ("", 204 if code in (200, 204, 404) else 502)


@app.get("/api/camera/light")
def camera_light_status():
    return jsonify(camera_light.state())


@app.post("/api/camera/light")
def camera_light_set():
    data = request.get_json(silent=True) or {}
    if not isinstance(data.get("on"), bool):
        return jsonify({"error": "Specify on as true or false."}), 400
    try:
        return jsonify(camera_light.set(data["on"]))
    except (ValueError, RuntimeError, OSError) as error:
        return jsonify({"error": str(error)}), 400


@app.get("/api/led")
def led_status():
    return jsonify(led_lighting.status())


@app.post("/api/led")
def led_settings():
    try:
        return jsonify(led_lighting.update(request.get_json(silent=True)))
    except (ValueError, TypeError) as error:
        return jsonify({"error": str(error)}), 400


@app.post("/api/led/reset")
def led_reset():
    return jsonify(led_lighting.reset())


@app.get("/api/status")
def status():
    return jsonify(build_status())


@app.post("/api/fan/on")
def fan_on():
    update_state(
        control_mode="manual",
        timer_end=None,
        cooldown_end=None
    )
    fan.turn_on("Manual")
    return jsonify({"success": True})


@app.post("/api/fan/off")
def fan_off():
    update_state(
        control_mode="manual",
        timer_end=None,
        cooldown_end=None
    )
    fan.turn_off("Manual")
    return jsonify({"success": True})


@app.post("/api/timer")
def start_timer():
    data = request.get_json(silent=True) or {}

    try:
        hours = int(data.get("hours", 0))
        minutes = int(data.get("minutes", 0))
        seconds = int(data.get("seconds", 0))
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid timer values."}), 400

    if hours < 0 or minutes < 0 or minutes > 59 or seconds < 0 or seconds > 59:
        return jsonify({"error": "Invalid timer values."}), 400

    duration = hours * 3600 + minutes * 60 + seconds

    try:
        timer.start(duration)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    return jsonify({"success": True})


@app.delete("/api/timer")
def cancel_timer():
    timer.cancel()
    return jsonify({"success": True})


@app.get("/api/settings")
def settings():
    state = get_state()

    return jsonify({
        "automation_enabled": bool(state["automation_enabled"]),
        "fan_while_printing": bool(state["fan_while_printing"]),
        "fan_on_error": bool(state["fan_on_error"]),
        "cooldown_minutes": state["cooldown_minutes"]
    })


@app.post("/api/settings")
def save_settings():
    data = request.get_json(silent=True) or {}

    try:
        automation_enabled = int(bool(data.get("automation_enabled", 1)))
        fan_while_printing = int(bool(data.get("fan_while_printing", 1)))
        fan_on_error = int(bool(data.get("fan_on_error", 1)))
        cooldown_minutes = int(
            data.get("cooldown_minutes", BAMBU_COOLDOWN_MINUTES)
        )
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid settings."}), 400

    if not 0 <= cooldown_minutes <= 240:
        return jsonify({"error": "Cooldown must be between 0 and 240 minutes."}), 400

    update_state(
        automation_enabled=automation_enabled,
        fan_while_printing=fan_while_printing,
        fan_on_error=fan_on_error,
        cooldown_minutes=cooldown_minutes
    )

    add_event("SETTINGS", "Automation settings updated")

    return jsonify({"success": True})


@app.get("/api/events")
def events():
    try:
        limit = int(request.args.get("limit", 10))
    except ValueError:
        limit = 10

    return jsonify(get_events(limit))


@app.get("/api/temperature")
def temperature():
    range_name = request.args.get("range", "1h")

    ranges = {
        "15m": 15 * 60,
        "1h": 60 * 60,
        "6h": 6 * 60 * 60,
        "24h": 24 * 60 * 60
    }

    if range_name not in ranges:
        return jsonify({"error": "Invalid range."}), 400

    return jsonify(
        get_temperature_history_since(ranges[range_name])
    )


@app.get("/api/prints")
def prints():
    try:
        limit = int(request.args.get("limit", 50))
    except ValueError:
        limit = 50

    return jsonify(get_prints(limit))


@app.get("/api/print-summary")
def print_summary():
    return jsonify(get_print_summary())


@app.get("/api/tapo/status")
def tapo_status():
    return jsonify(tapo_p110.get_state())


@app.post("/api/tapo/settings")
def save_tapo_settings():
    data = request.get_json(silent=True) or {}
    ip_text = str(data.get("ip_address", "")).strip()

    try:
        address = ipaddress.ip_address(ip_text)
    except ValueError:
        return jsonify({"error": "Enter a valid IPv4 address."}), 400

    if address.version != 4 or not address.is_private or address.is_loopback or address.is_multicast:
        return jsonify({"error": "Enter the P110's private IPv4 address on your local network."}), 400

    set_tapo_p110_ip(str(address))
    state = tapo_p110.set_ip(str(address))
    add_event("TAPO", f"P110 address changed to {address}")
    return jsonify({"success": True, "device": state})


@app.post("/api/tapo/power")
def set_tapo_power():
    data = request.get_json(silent=True) or {}
    on = data.get("on")
    if not isinstance(on, bool):
        return jsonify({"error": "Specify on as true or false."}), 400

    if not on:
        printer = bambu.get_state()
        active_states = {"PREPARE", "RUNNING", "SLICING", "INIT", "PAUSE"}
        must_type_confirmation = (
            not bambu.connected
            or printer.get("state") in active_states | {"UNKNOWN", "OFFLINE"}
        )
        if must_type_confirmation and data.get("confirmation") != "POWER OFF":
            return jsonify({
                "error": "Printer state is active or unavailable. Type POWER OFF to confirm cutting mains power.",
                "confirmation_required": "POWER OFF"
            }), 409
        if not must_type_confirmation and data.get("confirmed") is not True:
            return jsonify({
                "error": "Confirm that the printer is idle before turning off its power.",
                "confirmation_required": True
            }), 409

    try:
        workshop.cancel_shutdown()
        if on:
            workshop.power_on()
            state = tapo_p110.get_state()
        else:
            state = tapo_p110.set_power(False)
    except Exception as error:
        return jsonify({"error": str(error)}), 502

    add_event("TAPO", f"Printer power turned {'on' if on else 'off'} from dashboard")
    return jsonify({"success": True, "device": state})


@app.get("/api/tapo/history")
def tapo_history():
    ranges = {"1h": 3600, "6h": 6 * 3600, "24h": 24 * 3600, "7d": 7 * 24 * 3600}
    range_name = request.args.get("range", "24h")
    if range_name not in ranges:
        return jsonify({"error": "Invalid range."}), 400
    return jsonify(get_tapo_energy_history(ranges[range_name]))


@app.get("/api/system")
def system_status():
    result = {
        "hostname": platform.node(),
        "platform": platform.platform(),
        "python": platform.python_version(),
        "uptime_seconds": None,
        "cpu_percent": None,
        "memory_percent": None,
        "disk_percent": None,
        "temperature": None
    }

    try:
        import psutil

        result["uptime_seconds"] = int(time.time() - psutil.boot_time())
        result["cpu_percent"] = psutil.cpu_percent(interval=0.1)
        result["memory_percent"] = psutil.virtual_memory().percent
        result["disk_percent"] = psutil.disk_usage("/").percent

        temps = psutil.sensors_temperatures()
        for entries in temps.values():
            if entries:
                result["temperature"] = entries[0].current
                break
    except Exception:
        pass

    return jsonify(result)


@app.post("/api/mode")
def set_mode():
    data = request.get_json(silent=True) or {}
    mode = data.get("mode", "manual")

    if mode not in {"manual", "bambu"}:
        return jsonify({"error": "Invalid mode"}), 400

    update_state(
        control_mode=mode,
        timer_end=None,
        cooldown_end=None
    )

    if mode == "bambu":
        add_event("MODE", "Bambu Auto mode enabled")
    else:
        add_event("MODE", "Manual mode enabled")

    return jsonify({"success": True, "mode": mode})


@app.post("/api/printer/resume")
def resume_printer():
    printer = bambu.get_state()

    if printer["state"] != "PAUSE":
        return jsonify({
            "error": f"Printer is not paused. Current state: {printer['state']}"
        }), 400

    try:
        bambu.resume_print()
        add_event("PRINTER", "Resume command sent")
        return jsonify({"success": True})
    except Exception as error:
        return jsonify({"error": str(error)}), 500


@app.post("/api/printer/pause")
def pause_printer():
    printer = bambu.get_state()

    if printer["state"] != "RUNNING":
        return jsonify({
            "error": "Printer is not currently printing."
        }), 400

    try:
        bambu.pause_print()
        add_event("PRINTER", "Pause command sent")
        return jsonify({"success": True})
    except Exception as error:
        return jsonify({"error": str(error)}), 500


@app.post("/api/printer/stop")
def stop_printer():
    printer = bambu.get_state()

    if printer["state"] not in {"RUNNING", "PAUSE", "PREPARE"}:
        return jsonify({"error": "No active print to stop."}), 400

    try:
        bambu.stop_print()
        add_event("PRINTER", "STOP command sent")
        return jsonify({"success": True})
    except Exception as error:
        return jsonify({"error": str(error)}), 500


def dashboard_loop():
    last_temperature = 0

    while True:
        try:
            socketio.emit("status", build_status())

            if time.time() - last_temperature >= 10:
                printer = bambu.get_state()

                add_temperature(
                    printer["nozzle_temperature"],
                    printer["bed_temperature"],
                    printer["chamber_temperature"],
                    printer["state"]
                )

                last_temperature = time.time()

            time.sleep(1)

        except Exception as error:
            print("Dashboard loop error:", error)
            time.sleep(2)


def handle_termination(signum, frame):
    raise SystemExit(0)


if __name__ == "__main__":
    logging.basicConfig(level=logging.WARNING, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("led_strip").setLevel(logging.INFO)
    signal.signal(signal.SIGTERM, handle_termination)
    try:
        led_lighting.start()
        bambu.start()
        automation.start()
        tapo_p110.start()
        workshop.start()

        dashboard_thread = threading.Thread(
            target=dashboard_loop,
            daemon=True
        )
        dashboard_thread.start()

        socketio.run(
            app,
            host="0.0.0.0",
            port=5001,
            allow_unsafe_werkzeug=True
        )
    finally:
        led_lighting.stop()
        workshop.stop()
        camera_light.close()
        fan.cleanup()
