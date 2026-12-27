"""Local sunrise and sunset scheduling for the printer lights."""
from datetime import datetime, timedelta
from functools import lru_cache
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


@lru_cache(maxsize=64)
def solar_times(latitude, longitude, zone_name, day):
    from astral import Observer
    from astral.sun import sunrise, sunset

    observer = Observer(latitude=latitude, longitude=longitude)
    zone = ZoneInfo(zone_name)
    return sunrise(observer, date=day, tzinfo=zone), sunset(observer, date=day, tzinfo=zone)


def printer_power(tapo, printer, now):
    stamp = tapo.get("last_update")
    if tapo.get("connected") and isinstance(tapo.get("on"), bool) and stamp and 0 <= now - stamp <= 60:
        return tapo["on"], "Tapo P110"
    stamp = printer.get("last_update")
    if (printer.get("connected") and stamp and 0 <= now - stamp <= 120
            and printer.get("state") not in (None, "UNKNOWN", "OFFLINE")):
        return True, "Bambu connection"
    return False, "Printer power unavailable"


def night_window(settings, now):
    """Return the local window from one hour before sunset to sunrise."""
    result = {"window": False, "next_event": None, "next_time": None, "error": None}
    try:
        zone = ZoneInfo(settings["timezone"])
        local = datetime.fromtimestamp(now, zone)
        day = local.date()
        rise, set_time = solar_times(settings["latitude"], settings["longitude"], settings["timezone"], day)
        start = set_time - timedelta(hours=1)
        if local < rise:
            result.update(window=True, next_event="Sunrise", next_time=rise.isoformat())
        elif local >= start:
            next_rise, _ = solar_times(settings["latitude"], settings["longitude"], settings["timezone"], day + timedelta(days=1))
            result.update(window=True, next_event="Sunrise", next_time=next_rise.isoformat())
        else:
            result.update(next_event="Lighting starts", next_time=start.isoformat())
    except (ValueError, ZoneInfoNotFoundError, ImportError) as error:
        result["error"] = "Sun schedule unavailable: " + str(error)
    return result
