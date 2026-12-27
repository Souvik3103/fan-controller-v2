"""Camera signaling and optional case-light control."""
import os
import threading
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, urlopen

from config import GPIO_PIN

CAMERA_BASE_URL = os.getenv("CAMERA_BASE_URL", "http://192.168.1.50:8091").rstrip("/")
CAMERA_WHEP_PATH = "/whep/cam/whep"
LED_GPIO_PIN = os.getenv("CAMERA_LED_GPIO", "").strip()
LED_ACTIVE_HIGH = os.getenv("CAMERA_LED_ACTIVE_HIGH", "true").lower() == "true"


class CameraLight:
    def __init__(self):
        self.lock = threading.Lock()
        self.device = None

    def state(self):
        return {
            "configured": bool(LED_GPIO_PIN),
            "on": self.device.is_active if self.device is not None else False
        }

    def set(self, on):
        if not LED_GPIO_PIN:
            raise ValueError("Set CAMERA_LED_GPIO to enable the case light.")
        pin = int(LED_GPIO_PIN)
        if not 0 <= pin <= 27 or pin == GPIO_PIN:
            raise ValueError("Choose an unused BCM GPIO pin, different from the fan pin.")
        with self.lock:
            if self.device is None:
                from gpiozero import OutputDevice
                self.device = OutputDevice(pin, active_high=LED_ACTIVE_HIGH, initial_value=False)
            if on:
                self.device.on()
            else:
                self.device.off()
            return self.state()

    def close(self):
        with self.lock:
            if self.device is not None:
                self.device.off()
                self.device.close()
                self.device = None


def whep_request(method, path, body=None):
    """Relay signaling only to the configured camera server."""
    headers = {"Content-Type": "application/sdp"} if body is not None else {}
    req = Request(CAMERA_BASE_URL + path, data=body, headers=headers, method=method)
    try:
        with urlopen(req, timeout=12) as response:
            return response.status, response.read(), response.headers.get("Location")
    except HTTPError as error:
        return error.code, b"", None
    except (URLError, TimeoutError, OSError):
        return 502, b"", None


def session_path(location):
    if not location:
        return None
    target = urlsplit(urljoin(CAMERA_BASE_URL + CAMERA_WHEP_PATH, location))
    # MediaMTX may return its upstream path after nginx rewrites the request.
    prefixes = (CAMERA_WHEP_PATH + "/", "/cam/whep/")
    if target.query or target.fragment:
        return None
    for prefix in prefixes:
        if target.path.startswith(prefix):
            session_id = target.path[len(prefix):]
            if session_id and all(c.isalnum() or c in "-_" for c in session_id):
                return CAMERA_WHEP_PATH + "/" + session_id
    return None
