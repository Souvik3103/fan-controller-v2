"""Dashboard endpoints for workshop tools."""
import re
from flask import Blueprint, jsonify, request, send_file

import feature_store as store
from camera_worker import media_path


def workshop_blueprint(workshop):
    api = Blueprint("workshop", __name__, url_prefix="/api/workshop")

    @api.get("")
    def overview():
        return jsonify({
            "settings": store.settings(), "status": workshop.status(),
            "jobs": store.jobs(), "spools": store.spools(),
            "months": store.monthly_costs(),
            "maintenance": store.maintenance_items(),
            "analytics": store.analytics(),
            "ams_slots": getattr(workshop.bambu, "get_state", lambda: {})().get("ams_slots", []),
            "media": [{k: v for k, v in item.items() if k != "filename"} for item in store.media()]
        })

    @api.post("/settings")
    def settings():
        try:
            values = request.get_json(silent=True)
            if not isinstance(values, dict):
                raise ValueError("Provide settings")
            return jsonify(store.save_settings(values))
        except (ValueError, TypeError, OverflowError) as error:
            return jsonify(error=str(error)), 400

    @api.post("/spools")
    def spool():
        data = request.get_json(silent=True) or {}
        try:
            sid = store.add_spool(str(data.get("name", "")), str(data.get("material", "")),
                                  str(data.get("color", "")), data.get("grams"), data.get("price"))
            return jsonify(id=sid), 201
        except (ValueError, TypeError, OverflowError) as error:
            return jsonify(error=str(error)), 400

    @api.post("/ams-sync")
    def ams_sync():
        slots = workshop.bambu.get_state().get("ams_slots", [])
        return jsonify(slots=slots, matched=store.sync_ams(slots))

    @api.post("/maintenance/<int:item_id>/complete")
    def maintenance_complete(item_id):
        try:
            store.complete_maintenance(item_id)
            return jsonify(success=True)
        except ValueError as error:
            return jsonify(error=str(error)), 400

    @api.post("/maintenance/<int:item_id>")
    def maintenance_update(item_id):
        data = request.get_json(silent=True) or {}
        try:
            store.update_maintenance(
                item_id,
                due_hours=data.get("due_hours"),
                enabled=data.get("enabled"),
            )
            return jsonify(success=True)
        except (ValueError, TypeError) as error:
            return jsonify(error=str(error)), 400

    @api.post("/media/prune")
    def prune_media():
        config = store.settings()
        return jsonify(store.prune_media(config["media_retention_days"], config["media_max_gb"]))

    @api.post("/jobs/<int:job_id>/materials")
    def materials(job_id):
        data = request.get_json(silent=True) or {}
        try:
            store.set_materials(job_id, data.get("allocations"))
            return jsonify(success=True)
        except (ValueError, TypeError, KeyError, OverflowError) as error:
            return jsonify(error=str(error)), 400

    @api.post("/gcode-estimate")
    def gcode_estimate():
        upload = request.files.get("file")
        if not upload or not upload.filename.lower().endswith(".gcode"):
            return jsonify(error="Choose a sliced .gcode file"), 400
        content = upload.stream.read(30_000_001)
        if len(content) > 30_000_000:
            return jsonify(error="G-code exceeds the 30 MB limit"), 400
        match = re.search(rb"(?im)^;\s*filament used\s*\[g\]\s*[:=]\s*([^\r\n]+)", content)
        if not match:
            return jsonify(error="No filament used [g] metadata found. Enter grams manually."), 400
        try:
            grams = [float(v.strip()) for v in match.group(1).split(b",")]
            if not grams or len(grams) > 16 or any(not 0 <= g <= 100000 for g in grams):
                raise ValueError()
        except ValueError:
            return jsonify(error="Invalid filament weight metadata"), 400
        return jsonify(grams=grams)

    @api.get("/media/<int:media_id>")
    def serve_media(media_id):
        item = store.media_item(media_id)
        if not item:
            return jsonify(error="Media not found"), 404
        path = media_path(item["filename"])
        if not path.is_file():
            return jsonify(error="Media file missing"), 404
        return send_file(path, conditional=True, as_attachment=request.args.get("download") == "1",
                         download_name=item["filename"])

    @api.delete("/media/<int:media_id>")
    def delete_media(media_id):
        item = store.media_item(media_id)
        if not item:
            return jsonify(error="Media not found"), 404
        try:
            media_path(item["filename"]).unlink(missing_ok=True)
            store.remove_media(media_id)
        except OSError:
            return jsonify(error="Could not remove media"), 500
        return jsonify(success=True)

    @api.post("/power-on")
    def power_on():
        try:
            workshop.power_on()
            return jsonify(success=True)
        except Exception:
            return jsonify(error="Could not turn on the P110"), 502

    @api.post("/notification-test")
    def notification_test():
        if not workshop.notifications.configured:
            return jsonify(error="Configure Telegram in .env first"), 400
        workshop.notifications.send("Workshop notification test")
        return jsonify(success=True, message="Test queued")

    return api
