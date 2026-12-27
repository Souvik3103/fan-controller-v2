const ledElement = id => document.getElementById(id);
let ledSaving = false;
let nightDirty = false;
let ledPending = Promise.resolve();

function ledHex(rgb) {
    return "#" + rgb.map(v => Number(v).toString(16).padStart(2, "0")).join("");
}

function updateLEDPanel(data) {
    const el = ledElement;
    el("led-connection").textContent = data.connected ? "SPI ready" : "SPI unavailable";
    el("led-connection").classList.toggle("online", data.connected);
    el("led-connection").classList.toggle("offline", !data.connected);
    el("led-printer-state").textContent = "Printer · " + data.printer_state;
    el("led-color").textContent = data.color ? ledHex(data.color) : "Output unavailable";
    const brightness = data.effective_brightness;
    if (data.color) el("led-swatch").style.setProperty("--led", "rgb(" + data.color.map(v => Math.round(v * brightness / 100)).join(",") + ")");
    else el("led-swatch").style.removeProperty("--led");
    el("led-effective").textContent = data.connected ? "Effective brightness · " + brightness + "%" : "Effective brightness unavailable";
    el("led-reset").disabled = !data.failure_latched;
    el("led-help").textContent = data.hardware_error
        ? "SPI error: " + data.hardware_error
        : "SPI readiness indicates bus access. The strip has no connection feedback.";
    const night = data.night || {};
    if (night.error) {
        el("night-status").textContent = night.error;
    } else if (!data.night_enabled) {
        el("night-status").textContent = "Night schedule disabled · manual power control";
    } else {
        const next = night.next_time
            ? " · " + night.next_event + " " + new Date(night.next_time).toLocaleString([], {
                timeZone: data.timezone, weekday: "short", hour: "2-digit", minute: "2-digit"
            }) : "";
        el("night-status").textContent = (night.window ? "Night window" : "Daylight") +
            " · " + (night.printer_on ? "Printer on" : "Waiting for printer power") + next;
    }
    if (!nightDirty && !ledSaving) {
        el("night-enabled").checked = data.night_enabled;
        el("night-latitude").value = data.latitude;
        el("night-longitude").value = data.longitude;
        el("night-timezone").value = data.timezone;
    }
    if (!ledSaving && !el("led-brightness").matches(":active")) {
        el("led-power").checked = data.effective_power ?? data.power;
        el("led-auto").checked = data.automatic;
        el("led-brightness").value = data.brightness;
        if (window.UI) UI.paintRange(el("led-brightness"));
        el("led-brightness-value").textContent = data.brightness + "%";
        el("led-rgb").value = ledHex(data.rgb);
        el("led-rgb").disabled = data.automatic;
    }
}

function saveLED(values, reset = false) {
    ledSaving = true;
    let saved = false;
    ledPending = ledPending.catch(() => {}).then(async () => {
        const response = await fetch(reset ? "/api/led/reset" : "/api/led", {
            method: "POST", headers: {"Content-Type": "application/json"},
            body: JSON.stringify(values)
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not save LED settings.");
        saved = true;
        if (window.UI) UI.toast(reset ? "Failure state reset requested." : "LED settings saved.", { kind: "success", title: "Lighting" });
        else ledElement("led-message").textContent = reset ? "Failure reset requested." : "LED settings saved.";
    }).catch(error => {
        if (window.UI) UI.toast(error.message, { kind: "danger", title: "Lighting" });
        else ledElement("led-message").textContent = error.message;
    }).finally(async () => {
        try {
            const response = await fetch("/api/led");
            const data = await response.json();
            ledSaving = false;
            if (response.ok) updateLEDPanel(data);
        } catch (_) { ledSaving = false; }
    });
    return ledPending.then(() => saved);
}

ledElement("led-power").onchange = event => saveLED({power: event.target.checked});
ledElement("led-auto").onchange = event => {
    ledElement("led-rgb").disabled = event.target.checked;
    saveLED({automatic: event.target.checked});
};
ledElement("led-brightness").oninput = event => {
    ledElement("led-brightness-value").textContent = event.target.value + "%";
};
ledElement("led-brightness").onchange = event => saveLED({brightness: Number(event.target.value)});
ledElement("led-rgb").onchange = event => {
    const hex = event.target.value;
    saveLED({rgb: [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))});
};
ledElement("led-reset").onclick = () => saveLED({}, true);
ledElement("night-settings").addEventListener("input", () => { nightDirty = true; });
ledElement("night-settings").addEventListener("change", () => { nightDirty = true; });
ledElement("night-settings").onsubmit = async event => {
    event.preventDefault();
    const saved = await saveLED({
        night_enabled: ledElement("night-enabled").checked,
        latitude: Number(ledElement("night-latitude").value),
        longitude: Number(ledElement("night-longitude").value),
        timezone: ledElement("night-timezone").value.trim()
    });
    if (saved) {
        nightDirty = false;
        loadLED();
    }
};


async function loadLED() {
    try {
        const response = await fetch("/api/led");
        if (response.ok && !ledSaving) updateLEDPanel(await response.json());
    } catch (_) {}
}
loadLED();
setInterval(loadLED, 10000);
