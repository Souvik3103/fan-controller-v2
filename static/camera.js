(() => {
    const el = id => document.getElementById(id);
    const video = el("printer-camera");
    const placeholder = el("camera-placeholder");
    const status = el("camera-status");
    let peer = null, session = null, retry = null, generation = 0;
    let frames = [], captureTimer = null, exporting = false, capturing = false;
    let watchTimer = null, baseline = null, strikes = 0;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", {willReadFrequently: true});

    function available() {
        return video.readyState >= 2 && video.videoWidth > 0;
    }

    function updateButtons() {
        const ready = available();
        el("camera-snapshot").disabled = !ready;
        el("timelapse-start").disabled = !ready || !!captureTimer || exporting || frames.length > 0;
        el("timelapse-stop").disabled = !captureTimer;
        el("timelapse-export").disabled = !!captureTimer || !frames.length || exporting || capturing;
        el("timelapse-clear").disabled = !!captureTimer || !frames.length || exporting || capturing;
        el("timelapse-interval").disabled = !!captureTimer || exporting;
        el("watch-start").disabled = !ready || !!watchTimer;
        el("watch-stop").disabled = !watchTimer;
    }

    function setStatus(text, online) {
        status.textContent = text;
        status.classList.toggle("online", online);
        status.classList.toggle("offline", !online);
        placeholder.hidden = online;
        if (!online) placeholder.textContent = text;
    }

    function closePeer() {
        if (peer) {
            peer.onconnectionstatechange = null;
            peer.ontrack = null;
            peer.close();
            peer = null;
        }
        video.srcObject = null;
        if (session) {
            fetch(session, {method: "DELETE", keepalive: true}).catch(() => {});
            session = null;
        }
    }

    function scheduleRetry() {
        clearTimeout(retry);
        retry = setTimeout(connect, 10000);
    }

    function iceComplete(pc) {
        if (pc.iceGatheringState === "complete") return Promise.resolve();
        return new Promise(resolve => {
            const finish = () => {
                clearTimeout(timeout);
                pc.removeEventListener("icegatheringstatechange", change);
                resolve();
            };
            const change = () => { if (pc.iceGatheringState === "complete") finish(); };
            const timeout = setTimeout(finish, 5000);
            pc.addEventListener("icegatheringstatechange", change);
        });
    }

    async function connect() {
        const current = ++generation;
        clearTimeout(retry);
        closePeer();
        updateButtons();
        setStatus("Connecting to camera…", false);
        try {
            if (!window.RTCPeerConnection) throw new Error("WebRTC is unavailable");
            const pc = new RTCPeerConnection({bundlePolicy: "max-bundle"});
            peer = pc;
            pc.addTransceiver("video", {direction: "recvonly"});
            pc.ontrack = event => {
                if (current !== generation) return;
                video.srcObject = event.streams[0] || new MediaStream([event.track]);
                video.play().catch(() => {});
            };
            pc.onconnectionstatechange = () => {
                if (current !== generation) return;
                if (["failed", "disconnected", "closed"].includes(pc.connectionState)) {
                    setStatus("Camera disconnected · retrying", false);
                    updateButtons();
                    scheduleRetry();
                }
            };
            await pc.setLocalDescription(await pc.createOffer());
            await iceComplete(pc);
            if (current !== generation) return;
            const response = await fetch("/api/camera/whep", {
                method: "POST",
                headers: {"Content-Type": "application/sdp"},
                body: pc.localDescription.sdp
            });
            if (!response.ok) throw new Error("Camera stream unavailable");
            const location = response.headers.get("Location");
            if (current !== generation) {
                if (location) fetch(location, {method: "DELETE", keepalive: true}).catch(() => {});
                return;
            }
            session = location;
            await pc.setRemoteDescription({type: "answer", sdp: await response.text()});
        } catch (error) {
            if (current !== generation) return;
            closePeer();
            setStatus("Camera unavailable · retrying", false);
            updateButtons();
            scheduleRetry();
        }
    }

    video.addEventListener("playing", () => {
        setStatus("Live", true);
        updateButtons();
    });
    video.addEventListener("emptied", updateButtons);
    el("camera-reconnect").onclick = connect;
    el("camera-fullscreen").onclick = async () => {
        try {
            if (document.fullscreenElement) await document.exitFullscreen();
            else if (el("camera-view").requestFullscreen) await el("camera-view").requestFullscreen();
        } catch (_) {}
    };

    function download(blob, name) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

    function stamp() {
        return new Date().toISOString().replace(/[:.]/g, "-");
    }

    function drawFrame(maxWidth) {
        const width = Math.min(maxWidth, video.videoWidth);
        canvas.width = width;
        canvas.height = Math.round(width * video.videoHeight / video.videoWidth);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    }

    el("camera-snapshot").onclick = () => {
        if (!available()) return;
        drawFrame(video.videoWidth);
        canvas.toBlob(blob => { if (blob) download(blob, "printer-" + stamp() + ".jpg"); }, "image/jpeg", 0.92);
    };

    async function capture() {
        if (capturing) return;
        if (!available()) {
            el("timelapse-message").textContent = "Camera disconnected. Capture will resume when video returns.";
            return;
        }
        if (frames.length >= 600) {
            stopCapture();
            return;
        }
        capturing = true;
        try {
            drawFrame(640);
            const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.8));
            if (!blob) throw new Error("Image capture failed");
            frames.push(blob);
            el("timelapse-count").textContent = frames.length + " frames";
            if (captureTimer) el("timelapse-message").textContent = "Capturing in this tab. Stop to download the video.";
            if (frames.length >= 600) stopCapture();
        } catch (_) {
            stopCapture();
            el("timelapse-message").textContent = "Capture failed. Check the camera feed.";
        } finally {
            capturing = false;
            updateButtons();
        }
    }

    function stopCapture() {
        clearInterval(captureTimer);
        captureTimer = null;
        el("timelapse-message").textContent = "Capture stopped. Download the video to save it.";
        updateButtons();
    }

    el("timelapse-start").onclick = () => {
        if (!available() || frames.length) return;
        captureTimer = setInterval(capture, Number(el("timelapse-interval").value) * 1000);
        capture();
        updateButtons();
    };
    el("timelapse-stop").onclick = stopCapture;
    el("timelapse-clear").onclick = () => {
        if (captureTimer || exporting || capturing) return;
        frames = [];
        el("timelapse-count").textContent = "0 frames";
        el("timelapse-message").textContent = "Frames cleared.";
        updateButtons();
    };

    el("timelapse-export").onclick = async () => {
        if (!frames.length || exporting || captureTimer) return;
        if (!window.MediaRecorder || !window.createImageBitmap || !HTMLCanvasElement.prototype.captureStream) {
            el("timelapse-message").textContent = "Video export is unsupported in this browser. Try Chrome or Firefox.";
            return;
        }
        exporting = true;
        updateButtons();
        const output = document.createElement("canvas");
        const out = output.getContext("2d");
        let stream, recorder;
        try {
            const first = await createImageBitmap(frames[0]);
            output.width = first.width;
            output.height = first.height;
            first.close();
            stream = output.captureStream(12);
            const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"]
                .find(type => MediaRecorder.isTypeSupported(type));
            if (!mime) throw new Error("No supported video format");
            recorder = new MediaRecorder(stream, {mimeType: mime});
            const chunks = [];
            recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
            recorder.onstop = () => {
                stream.getTracks().forEach(track => track.stop());
                const extension = mime.includes("mp4") ? "mp4" : "webm";
                if (chunks.length) {
                    download(new Blob(chunks, {type: mime}), "printer-timelapse-" + stamp() + "." + extension);
                    frames = [];
                    el("timelapse-count").textContent = "0 frames";
                    el("timelapse-message").textContent = "Video downloaded. Ready for a new capture.";
                } else {
                    el("timelapse-message").textContent = "Export failed. Your frames are still available.";
                }
                exporting = false;
                updateButtons();
            };
            const cover = await createImageBitmap(frames[0]);
            out.drawImage(cover, 0, 0, output.width, output.height);
            cover.close();
            recorder.start();
            for (let i = 0; i < frames.length; i++) {
                const frame = await createImageBitmap(frames[i]);
                out.drawImage(frame, 0, 0, output.width, output.height);
                frame.close();
                el("timelapse-message").textContent = "Encoding frame " + (i + 1) + " of " + frames.length;
                await new Promise(resolve => setTimeout(resolve, 85));
            }
            recorder.stop();
        } catch (_) {
            if (recorder && recorder.state !== "inactive") recorder.stop();
            else if (stream) stream.getTracks().forEach(track => track.stop());
            exporting = false;
            el("timelapse-message").textContent = "Export failed. Your frames are still available.";
            updateButtons();
        }
    };

    function sample() {
        canvas.width = 96;
        canvas.height = 54;
        ctx.drawImage(video, 0, 0, 96, 54);
        return ctx.getImageData(0, 0, 96, 54).data;
    }

    function checkWatch() {
        if (!available()) {
            strikes = 0;
            el("watch-status").textContent = "Waiting";
            return;
        }
        const image = sample();
        let changed = 0;
        for (let i = 0; i < image.length; i += 4) {
            const difference = (Math.abs(image[i] - baseline[i]) +
                Math.abs(image[i + 1] - baseline[i + 1]) +
                Math.abs(image[i + 2] - baseline[i + 2])) / 3;
            if (difference > 35) changed++;
        }
        const fraction = changed / (image.length / 4);
        const threshold = Number(el("watch-sensitivity").value);
        strikes = fraction >= threshold ? strikes + 1 : 0;
        const alert = strikes >= 3;
        el("watch-status").textContent = alert ? "Check print" : "Watching";
        el("watch-status").classList.toggle("watch-alert", alert);
        el("watch-message").textContent = alert
            ? "Persistent scene change detected. Inspect the live image for spaghetti or normal movement."
            : "Watching for persistent changes from the baseline. Alerts can be false positives.";
    }

    el("watch-start").onclick = () => {
        if (!available()) return;
        baseline = sample();
        strikes = 0;
        el("watch-status").textContent = "Watching";
        el("watch-message").textContent = "Baseline set. Checking every 3 seconds.";
        watchTimer = setInterval(checkWatch, 3000);
        updateButtons();
    };
    el("watch-stop").onclick = () => {
        clearInterval(watchTimer);
        watchTimer = null;
        baseline = null;
        strikes = 0;
        el("watch-status").textContent = "Off";
        el("watch-status").classList.remove("watch-alert");
        el("watch-message").textContent = "Experimental scene-change alerts. Set a baseline with the bed visible.";
        updateButtons();
    };

    let lightOn = false;
    function showLight(data) {
        lightOn = !!data.on;
        el("camera-light-status").textContent = data.configured ? (lightOn ? "On" : "Off") : "Not configured";
        el("camera-light-toggle").disabled = !data.configured;
        el("camera-light-toggle").textContent = lightOn ? "Turn light off" : "Turn light on";
        el("camera-light-help").textContent = data.configured
            ? "Controls the configured case light output."
            : "Set CAMERA_LED_GPIO in the controller environment to enable.";
    }
    fetch("/api/camera/light").then(r => r.json()).then(showLight).catch(() => {
        el("camera-light-status").textContent = "Unavailable";
    });
    el("camera-light-toggle").onclick = async () => {
        const button = el("camera-light-toggle");
        button.disabled = true;
        try {
            const response = await fetch("/api/camera/light", {
                method: "POST", headers: {"Content-Type": "application/json"},
                body: JSON.stringify({on: !lightOn})
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || "Light control failed");
            showLight(data);
        } catch (error) {
            el("camera-light-help").textContent = error.message;
            button.disabled = false;
        }
    };

    window.addEventListener("pagehide", () => {
        ++generation;
        clearTimeout(retry);
        closePeer();
        clearInterval(captureTimer);
        clearInterval(watchTimer);
    });
    updateButtons();
    connect();
})();
