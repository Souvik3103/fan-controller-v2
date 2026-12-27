import asyncio
import threading
import time
from collections.abc import Mapping

from config import TAPO_PASSWORD, TAPO_USERNAME
from database import add_tapo_energy_sample


POLL_INTERVAL_SECONDS = 15
HISTORY_INTERVAL_SECONDS = 60


def _as_dict(value):
    if isinstance(value, Mapping):
        return dict(value)

    for method_name in ("to_dict", "model_dump", "dict"):
        method = getattr(value, method_name, None)
        if callable(method):
            try:
                result = method()
                if isinstance(result, Mapping):
                    return dict(result)
            except Exception:
                pass

    try:
        return {
            key: item for key, item in vars(value).items()
            if not key.startswith("_")
        }
    except (TypeError, AttributeError):
        return {}


def _number(data, *keys):
    for key in keys:
        value = data.get(key)
        if value is not None:
            try:
                return float(value)
            except (TypeError, ValueError):
                continue
    return None


class TapoP110Monitor:
    def __init__(self, ip_address):
        self.lock = threading.RLock()
        self.ip_address = ip_address
        self.state = {
            "configured": bool(TAPO_USERNAME and TAPO_PASSWORD),
            "connected": False,
            "ip_address": ip_address,
            "on": None,
            "nickname": "Tapo P110",
            "model": "P110",
            "current_power_w": None,
            "today_energy_kwh": None,
            "month_energy_kwh": None,
            "today_runtime_minutes": None,
            "month_runtime_minutes": None,
            "signal_level": None,
            "last_update": None,
            "error": None if TAPO_USERNAME and TAPO_PASSWORD else "Add TAPO_USERNAME and TAPO_PASSWORD to .env",
        }
        self.thread = None
        self.last_history_sample = 0

    @staticmethod
    async def _device(ip_address):
        if not TAPO_USERNAME or not TAPO_PASSWORD:
            raise RuntimeError("Tapo credentials are not configured")

        from tapo import ApiClient

        client = ApiClient(TAPO_USERNAME, TAPO_PASSWORD)
        return await client.p110(ip_address)

    async def _read(self, ip_address):
        device = await self._device(ip_address)
        info = _as_dict(await device.get_device_info())

        try:
            power_data = _as_dict(await device.get_current_power())
        except Exception:
            power_data = {}

        try:
            energy_data = _as_dict(await device.get_energy_usage())
        except Exception:
            energy_data = {}

        # P110 reports current_power in milliwatts and cumulative energy in Wh.
        current_power_mw = _number(energy_data, "current_power")
        if current_power_mw is None:
            current_power_mw = _number(power_data, "current_power")

        return device, {
            "connected": True,
            "ip_address": ip_address,
            "on": info.get("device_on"),
            "nickname": info.get("nickname") or "Tapo P110",
            "model": info.get("model") or info.get("device_model") or "P110",
            "current_power_w": current_power_mw / 1000 if current_power_mw is not None else None,
            "today_energy_kwh": (
                _number(energy_data, "today_energy") / 1000
                if _number(energy_data, "today_energy") is not None else None
            ),
            "month_energy_kwh": (
                _number(energy_data, "month_energy") / 1000
                if _number(energy_data, "month_energy") is not None else None
            ),
            "today_runtime_minutes": _number(energy_data, "today_runtime"),
            "month_runtime_minutes": _number(energy_data, "month_runtime"),
            "signal_level": info.get("signal_level"),
            "last_update": time.time(),
            "error": None,
        }

    def _poll_once(self):
        with self.lock:
            ip_address = self.ip_address

        try:
            _, values = asyncio.run(self._read(ip_address))
            with self.lock:
                if ip_address != self.ip_address:
                    return
                self.state.update(values)

            now = time.time()
            if now - self.last_history_sample >= HISTORY_INTERVAL_SECONDS:
                add_tapo_energy_sample(
                    values["current_power_w"],
                    values["today_energy_kwh"],
                    values["month_energy_kwh"],
                )
                self.last_history_sample = now
        except Exception as error:
            with self.lock:
                if ip_address == self.ip_address:
                    self.state.update({
                        "configured": bool(TAPO_USERNAME and TAPO_PASSWORD),
                        "connected": False,
                        "ip_address": ip_address,
                        "error": str(error),
                    })

    def _run(self):
        while True:
            self._poll_once()
            time.sleep(POLL_INTERVAL_SECONDS)

    def start(self):
        if self.thread and self.thread.is_alive():
            return
        self.thread = threading.Thread(target=self._run, daemon=True, name="tapo-p110-monitor")
        self.thread.start()

    def get_state(self):
        with self.lock:
            return dict(self.state)

    def set_ip(self, ip_address):
        with self.lock:
            self.ip_address = ip_address
            self.state.update({
                "ip_address": ip_address,
                "connected": False,
                "on": None,
                "error": None,
            })
        self._poll_once()
        return self.get_state()

    def set_power(self, on):
        with self.lock:
            ip_address = self.ip_address

        async def switch():
            device = await self._device(ip_address)
            await (device.on() if on else device.off())
            return _as_dict(await device.get_device_info())

        info = asyncio.run(switch())
        with self.lock:
            self.state.update({
                "configured": True,
                "connected": True,
                "ip_address": ip_address,
                "on": info.get("device_on", on),
                "nickname": info.get("nickname") or "Tapo P110",
                "model": info.get("model") or info.get("device_model") or "P110",
                "last_update": time.time(),
                "error": None,
            })
            return dict(self.state)
