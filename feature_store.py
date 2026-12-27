"""Persistent workshop features, job costs and media metadata."""
import json
from contextlib import closing
import time
from datetime import datetime

from database import get_db

DEFAULTS = {
    "auto_timelapse": True, "timelapse_interval": 15,
    "monitor_enabled": False, "auto_pause": False,
    "watch_threshold": 0.22, "watch_samples": 3,
    "auto_shutdown": False, "shutdown_minutes": 15, "cool_nozzle": 45,
    "electricity_rate": 0.0, "currency": "INR",
    "notifications": True, "power_alert_watts": 500.0, "power_low_watts": 5.0
}
BOOLS = {"auto_timelapse", "monitor_enabled", "auto_pause", "auto_shutdown", "notifications"}
RANGES = {
    "timelapse_interval": (5, 300, int), "watch_threshold": (0.05, 0.95, float),
    "watch_samples": (2, 20, int), "shutdown_minutes": (1, 240, int),
    "cool_nozzle": (25, 60, float), "electricity_rate": (0, 10000, float),
    "power_alert_watts": (1, 10000, float), "power_low_watts": (0, 10000, float)
}


def init_features():
    with closing(get_db()) as db, db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS feature_settings (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS workshop_jobs (
          id INTEGER PRIMARY KEY, name TEXT NOT NULL, started REAL NOT NULL,
          ended REAL, state TEXT NOT NULL, energy_kwh REAL NOT NULL DEFAULT 0,
          energy_seconds REAL NOT NULL DEFAULT 0, rate REAL NOT NULL, currency TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS spools (
          id INTEGER PRIMARY KEY, name TEXT NOT NULL, material TEXT NOT NULL,
          color TEXT NOT NULL, initial_g REAL NOT NULL, price REAL NOT NULL, currency TEXT NOT NULL DEFAULT 'INR'
        );
        CREATE TABLE IF NOT EXISTS job_material (
          job_id INTEGER NOT NULL, spool_id INTEGER NOT NULL, grams REAL NOT NULL,
          cost REAL NOT NULL, PRIMARY KEY(job_id, spool_id)
        );
        CREATE TABLE IF NOT EXISTS camera_media (
          id INTEGER PRIMARY KEY, job_id INTEGER, kind TEXT NOT NULL, filename TEXT NOT NULL,
          created REAL NOT NULL, note TEXT
        );
        """)
        if "currency" not in {r["name"] for r in db.execute("PRAGMA table_info(spools)")}:
            db.execute("ALTER TABLE spools ADD COLUMN currency TEXT NOT NULL DEFAULT 'INR'")
        db.execute("INSERT OR IGNORE INTO feature_settings VALUES (1, ?)", (json.dumps(DEFAULTS),))


def settings():
    with closing(get_db()) as db, db:
        row = db.execute("SELECT data FROM feature_settings WHERE id=1").fetchone()
    return {**DEFAULTS, **(json.loads(row["data"]) if row else {})}


def save_settings(values):
    current = settings()
    for key, value in values.items():
        if key in BOOLS:
            if not isinstance(value, bool):
                raise ValueError(key + " must be true or false")
        elif key in RANGES:
            low, high, convert = RANGES[key]
            value = convert(value)
            if not low <= value <= high:
                raise ValueError(key + " is outside its allowed range")
        elif key == "currency":
            value = str(value).upper()
            if value not in ("INR", "USD", "EUR", "GBP"):
                raise ValueError("Unsupported currency")
        else:
            raise ValueError("Unknown setting: " + key)
        current[key] = value
    if current["power_low_watts"] >= current["power_alert_watts"]:
        raise ValueError("Low power threshold must be below the high threshold")
    if current["auto_pause"] and not current["monitor_enabled"]:
        raise ValueError("Enable monitoring before automatic pause")
    with closing(get_db()) as db, db:
        db.execute("UPDATE feature_settings SET data=? WHERE id=1", (json.dumps(current),))
    return current


def start_job(name, config):
    with closing(get_db()) as db, db:
        cursor = db.execute(
            "INSERT INTO workshop_jobs(name,started,state,rate,currency) VALUES (?,?,?,?,?)",
            (name or "Unknown print", time.time(), "RUNNING", config["electricity_rate"], config["currency"]))
        return cursor.lastrowid


def finish_job(job_id, state):
    with closing(get_db()) as db, db:
        db.execute("UPDATE workshop_jobs SET ended=?,state=? WHERE id=? AND ended IS NULL",
                   (time.time(), state, job_id))


def recover_jobs():
    # A restart cannot establish what happened while the controller was down.
    with closing(get_db()) as db, db:
        db.execute("UPDATE workshop_jobs SET ended=?,state='INTERRUPTED' WHERE ended IS NULL", (time.time(),))


def add_energy(job_id, kwh, seconds):
    with closing(get_db()) as db, db:
        db.execute("UPDATE workshop_jobs SET energy_kwh=energy_kwh+?,energy_seconds=energy_seconds+? WHERE id=?",
                   (kwh, seconds, job_id))


def jobs(limit=50):
    with closing(get_db()) as db, db:
        rows = db.execute("""
          SELECT j.*, COALESCE(SUM(m.cost),0) AS material_cost,
            COALESCE(SUM(m.grams),0) AS material_grams
          FROM workshop_jobs j LEFT JOIN job_material m ON j.id=m.job_id
          GROUP BY j.id ORDER BY j.id DESC LIMIT ?
        """, (min(max(int(limit), 1), 500),)).fetchall()
        result = [dict(r) for r in rows]
        for row in result:
            row["electricity_cost"] = row["energy_kwh"] * row["rate"]
            row["total_cost"] = row["material_cost"] + row["electricity_cost"]
            duration = max(1, (row["ended"] or time.time()) - row["started"])
            row["energy_coverage"] = min(1, row["energy_seconds"] / duration)
            row["materials"] = [dict(m) for m in db.execute(
                "SELECT spool_id,grams,cost FROM job_material WHERE job_id=?", (row["id"],))]
    return result


def monthly_costs():
    with closing(get_db()) as db, db:
        rows = db.execute("""
          SELECT strftime('%Y-%m',j.started,'unixepoch','localtime') AS month,j.currency,
            SUM(j.energy_kwh*j.rate) AS electricity_cost,
            SUM(COALESCE(m.cost,0)) AS material_cost, SUM(j.energy_kwh) AS energy_kwh
          FROM workshop_jobs j LEFT JOIN
            (SELECT job_id,SUM(cost) cost FROM job_material GROUP BY job_id) m ON m.job_id=j.id
          GROUP BY month,j.currency ORDER BY month DESC LIMIT 24
        """).fetchall()
    return [dict(r) for r in rows]


def spools():
    with closing(get_db()) as db, db:
        rows = db.execute("""
          SELECT s.*, COALESCE(SUM(CASE WHEN j.ended IS NOT NULL THEN m.grams ELSE 0 END),0) AS used_g
          FROM spools s LEFT JOIN job_material m ON m.spool_id=s.id
          LEFT JOIN workshop_jobs j ON j.id=m.job_id GROUP BY s.id ORDER BY s.id DESC
        """).fetchall()
    return [{**dict(r), "remaining_g": max(0, r["initial_g"] - r["used_g"])} for r in rows]


def add_spool(name, material, color, grams, price):
    grams, price = float(grams), float(price)
    if not name.strip() or not material.strip() or not 0 < grams <= 100000 or not 0 <= price <= 1000000:
        raise ValueError("Enter a name, material, positive weight and valid price")
    with closing(get_db()) as db, db:
        return db.execute("INSERT INTO spools(name,material,color,initial_g,price,currency) VALUES (?,?,?,?,?,?)",
                          (name.strip()[:100], material.strip()[:40], str(color)[:20], grams, price, settings()["currency"])).lastrowid


def set_materials(job_id, allocations):
    if not isinstance(allocations, list) or len(allocations) > 16:
        raise ValueError("Provide a list of spool allocations")
    with closing(get_db()) as db, db:
        job = db.execute("SELECT currency FROM workshop_jobs WHERE id=?", (job_id,)).fetchone()
        if not job:
            raise ValueError("Job not found")
        values, seen = [], set()
        for item in allocations:
            sid, grams = int(item["spool_id"]), float(item["grams"])
            spool = db.execute("SELECT * FROM spools WHERE id=?", (sid,)).fetchone()
            if not spool or spool["currency"] != job["currency"] or sid in seen or not 0 < grams <= spool["initial_g"]:
                raise ValueError("Invalid spool or weight")
            other = db.execute("""
              SELECT COALESCE(SUM(m.grams),0) FROM job_material m JOIN workshop_jobs j ON j.id=m.job_id
              WHERE m.spool_id=? AND m.job_id<>? AND j.ended IS NOT NULL
            """, (sid, job_id)).fetchone()[0]
            if grams + other > spool["initial_g"]:
                raise ValueError("Allocation exceeds remaining spool weight")
            values.append((job_id, sid, grams, grams * spool["price"] / spool["initial_g"]))
            seen.add(sid)
        db.execute("DELETE FROM job_material WHERE job_id=?", (job_id,))
        db.executemany("INSERT INTO job_material VALUES (?,?,?,?)", values)


def add_media(job_id, kind, filename, note=""):
    with closing(get_db()) as db, db:
        return db.execute("INSERT INTO camera_media(job_id,kind,filename,created,note) VALUES (?,?,?,?,?)",
                          (job_id, kind, filename, time.time(), note)).lastrowid


def media(kind=None):
    with closing(get_db()) as db, db:
        rows = db.execute("SELECT * FROM camera_media WHERE (? IS NULL OR kind=?) ORDER BY id DESC LIMIT 200",
                          (kind, kind)).fetchall()
    return [dict(r) for r in rows]


def media_item(media_id):
    with closing(get_db()) as db, db:
        row = db.execute("SELECT * FROM camera_media WHERE id=?", (media_id,)).fetchone()
    return dict(row) if row else None


def remove_media(media_id):
    with closing(get_db()) as db, db:
        db.execute("DELETE FROM camera_media WHERE id=?", (media_id,))
