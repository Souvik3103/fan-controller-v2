"""Server-side WHEP recording and replaceable, untrained scene monitoring."""
import asyncio
import os
import re
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urljoin

import feature_store as store
from camera import CAMERA_BASE_URL, CAMERA_WHEP_PATH, session_path

MEDIA_DIR = Path(os.getenv("WORKSHOP_MEDIA_DIR", Path(__file__).resolve().parent / "data" / "camera")).resolve()
def media_room():
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    max_gb = store.settings()["media_max_gb"]
    max_bytes = max(1, int(max_gb)) * 1024 ** 3
    return sum(p.stat().st_size for p in MEDIA_DIR.iterdir() if p.is_file()) < max_bytes


def media_path(filename):
    if not filename or Path(filename).name != filename:
        raise ValueError("Invalid media filename")
    return MEDIA_DIR / filename


def new_name(name, suffix):
    safe = re.sub(r"[^a-zA-Z0-9_-]+", "-", name).strip("-")[:60] or "print"
    return safe + "-" + time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:8] + suffix


class SceneChangeDetector:
    """Replace this class with a trained detector implementing evaluate(image, settings)."""
    def __init__(self):
        self.baseline = None
        self.samples = 0
        self.streak = 0
        self.latched = False

    def evaluate(self, image, settings):
        from PIL import ImageChops
        small = image.convert("L").resize((96, 54))
        if self.baseline is None:
            self.baseline = small
            return False
        self.samples += 1
        diff = ImageChops.difference(small, self.baseline)
        fraction = sum(diff.histogram()[36:]) / (96 * 54)
        if self.samples < 4:
            return False
        if fraction >= settings["watch_threshold"]:
            self.streak += 1
        else:
            self.streak = 0
            self.latched = False
            from PIL import Image
            self.baseline = Image.blend(self.baseline, small, 0.05)
        if self.streak >= settings["watch_samples"] and not self.latched:
            self.latched = True
            return True
        return False


class Recorder:
    def __init__(self, job_id, name):
        self.job_id = job_id
        self.filename = new_name(name, ".mp4")
        self.container = None
        self.stream = None
        self.count = 0
        self.path = media_path(self.filename)

    def add(self, image):
        import av
        if self.container is None:
            MEDIA_DIR.mkdir(parents=True, exist_ok=True)
            self.container = av.open(str(self.path), "w", format="mp4")
            self.stream = self.container.add_stream("libx264", rate=12)
            self.stream.width = 640
            self.stream.height = max(2, round(640 * image.height / image.width / 2) * 2)
            self.stream.pix_fmt = "yuv420p"
            self.stream.options = {"preset": "ultrafast", "crf": "26"}
        frame = av.VideoFrame.from_image(image.resize((self.stream.width, self.stream.height)))
        frame.pts = self.count
        from fractions import Fraction
        frame.time_base = Fraction(1, 12)
        for packet in self.stream.encode(frame):
            self.container.mux(packet)
        self.count += 1

    def close(self):
        if self.container is None:
            return
        try:
            for packet in self.stream.encode(None):
                self.container.mux(packet)
            self.container.close()
            if self.count:
                store.add_media(self.job_id, "timelapse", self.filename, str(self.count) + " frames")
            else:
                self.path.unlink(missing_ok=True)
        except Exception:
            self.path.unlink(missing_ok=True)
        finally:
            self.container = None


class CameraWorker:
    def __init__(self, anomaly_callback):
        self.callback = anomaly_callback
        self.lock = threading.Lock()
        self.target = None
        self.status = "Waiting for print"
        self.thread = None
        self.stop_event = threading.Event()

    def set_target(self, job_id=None, name="", record=False, monitor=False):
        value = (job_id, name, bool(record), bool(monitor)) if job_id and (record or monitor) else None
        with self.lock:
            self.target = value

    def _target(self):
        with self.lock:
            return self.target

    def start(self):
        self.thread = threading.Thread(target=self._run, daemon=True, name="workshop-camera")
        self.thread.start()

    def stop(self):
        self.stop_event.set()
        if self.thread and self.thread is not threading.current_thread():
            self.thread.join(timeout=25)

    def _run(self):
        while not self.stop_event.is_set():
            target = self._target()
            if not target:
                self.status = "Waiting for print"
                self.stop_event.wait(2)
                continue
            try:
                asyncio.run(self._session(target))
            except ImportError:
                self.status = "Install requirements.txt for server recording"
                self.stop_event.wait(20)
            except Exception:
                self.status = "Camera unavailable · retrying"
                self.stop_event.wait(5)

    async def _session(self, target):
        import aiohttp
        from aiortc import RTCConfiguration, RTCPeerConnection, RTCSessionDescription

        job_id, name, record, monitor = target
        pc = RTCPeerConnection(RTCConfiguration(iceServers=[]))
        pc.addTransceiver("video", direction="recvonly")
        tracks = asyncio.Queue()
        pc.on("track", lambda track: tracks.put_nowait(track) if track.kind == "video" else None)
        location = None
        recorder = Recorder(job_id, name) if record else None
        detector = SceneChangeDetector()
        last_record = last_watch = last_settings = 0
        config = store.settings()
        try:
            await pc.setLocalDescription(await pc.createOffer())
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=20)) as http:
                async with http.post(CAMERA_BASE_URL + CAMERA_WHEP_PATH,
                                     data=pc.localDescription.sdp,
                                     headers={"Content-Type": "application/sdp"}) as response:
                    if response.status not in (200, 201):
                        raise RuntimeError("Camera signaling failed")
                    location = session_path(response.headers.get("Location"))
                    if not location:
                        raise RuntimeError("Camera session unavailable")
                    answer = await response.text()
                await pc.setRemoteDescription(RTCSessionDescription(sdp=answer, type="answer"))
                track = await asyncio.wait_for(tracks.get(), 20)
                self.status = "Recording" if record else "Monitoring"
                while not self.stop_event.is_set() and self._target() == target:
                    frame = await asyncio.wait_for(track.recv(), 15)
                    now = time.monotonic()
                    if now - last_settings >= 5:
                        config = store.settings()
                        last_settings = now
                    check = monitor and now - last_watch >= 5
                    capture = record and now - last_record >= config["timelapse_interval"]
                    if not capture and not check:
                        continue
                    image = frame.to_image()
                    if capture:
                        if media_room():
                            recorder.add(image)
                            last_record = now
                        else:
                            self.status = "Storage limit reached"
                    if check:
                        last_watch = now
                        if detector.evaluate(image, config):
                            if media_room():
                                filename = new_name(name, ".jpg")
                                path = media_path(filename)
                                image.save(path, "JPEG", quality=88)
                                store.add_media(job_id, "anomaly", filename, "Persistent scene change")
                                self.callback(job_id, str(path))
        finally:
            if recorder:
                recorder.close()
            await pc.close()
            if location:
                try:
                    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=5)) as http:
                        async with http.delete(CAMERA_BASE_URL + location):
                            pass
                except Exception:
                    pass
