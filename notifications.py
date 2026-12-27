"""Best-effort Telegram notifications, sent outside the control loop."""
import json
import os
import queue
import threading
import time
import uuid
from urllib.request import Request, urlopen

from database import add_event


class Notifications:
    def __init__(self):
        self.token = os.getenv("TELEGRAM_BOT_TOKEN", "")
        self.chat = os.getenv("TELEGRAM_CHAT_ID", "")
        self.queue = queue.Queue(maxsize=100)
        self.last_result = "Not sent"

    @property
    def configured(self):
        return bool(self.token and self.chat)

    def send(self, message, photo=None):
        add_event("WORKSHOP", message)
        if not self.configured:
            return
        try:
            self.queue.put_nowait((message, photo))
        except queue.Full:
            self.last_result = "Notification queue full"

    def _deliver(self, message, photo):
        base = "https://api.telegram.org/bot" + self.token + "/"
        if photo:
            boundary = "----Workshop" + uuid.uuid4().hex
            parts = []
            for key, value in (("chat_id", self.chat), ("caption", message[:1000])):
                parts.append(("--" + boundary + '\r\nContent-Disposition: form-data; name="' + key +
                              '"\r\n\r\n' + str(value) + "\r\n").encode())
            parts.append(("--" + boundary + '\r\nContent-Disposition: form-data; name="photo"; filename="alert.jpg"'
                          "\r\nContent-Type: image/jpeg\r\n\r\n").encode())
            with open(photo, "rb") as image:
                parts.append(image.read())
            parts.append(("\r\n--" + boundary + "--\r\n").encode())
            req = Request(base + "sendPhoto", data=b"".join(parts),
                          headers={"Content-Type": "multipart/form-data; boundary=" + boundary})
        else:
            req = Request(base + "sendMessage", data=json.dumps(
                {"chat_id": self.chat, "text": message}).encode(),
                headers={"Content-Type": "application/json"})
        with urlopen(req, timeout=12) as response:
            if not json.load(response).get("ok"):
                raise RuntimeError("Telegram did not accept the message")

    def _run(self):
        while True:
            message, photo = self.queue.get()
            for attempt in range(3):
                try:
                    self._deliver(message, photo)
                    self.last_result = "Delivered"
                    break
                except Exception:
                    self.last_result = "Delivery failed"
                    if attempt < 2:
                        time.sleep(2 ** attempt)
            self.queue.task_done()

    def start(self):
        threading.Thread(target=self._run, daemon=True, name="workshop-notifications").start()
