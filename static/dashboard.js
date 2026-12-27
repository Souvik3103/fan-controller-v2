const socket = io();

let temperatureChart = null;
let tapoPowerChart = null;
let tapoRange = "1h";
let temperatureRange = "15m";
let previousPrinterState = null;
let previousPrinterError = null;
let previousFanMode = null;
let liveAlertTimeout = null;

const sectionLinks = [...document.querySelectorAll(".nav-link")];
const topbar = document.querySelector(".topbar");

function highlightSection() {
    const threshold = topbar.offsetHeight + 32;
    const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 1;
    const current = atBottom ? sectionLinks.at(-1) : sectionLinks.findLast(link =>
        document.querySelector(link.hash).getBoundingClientRect().top <= threshold
    ) || sectionLinks[0];
    if (current.hasAttribute("aria-current")) return;
    sectionLinks.forEach(link => link.removeAttribute("aria-current"));
    current.setAttribute("aria-current", "location");
    const nav = current.parentElement;
    nav.scrollLeft = current.offsetLeft - nav.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2;
}

window.addEventListener("scroll", highlightSection, {passive: true});
window.addEventListener("resize", highlightSection);
highlightSection();

function formatTime(seconds) {
    if (seconds === null || seconds === undefined) return "--";

    seconds = Math.max(0, Number(seconds));

    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;

    return (
        String(hours).padStart(2, "0") + ":" +
        String(minutes).padStart(2, "0") + ":" +
        String(secs).padStart(2, "0")
    );
}

function formatRemaining(minutes) {
    if (minutes === null || minutes === undefined) return "--";

    minutes = Math.max(0, Number(minutes));
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;

    return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
}

function temperature(value) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) {
        return "--";
    }
    return `${Number(value).toFixed(2)}°C`;
}

function setConnectionStatus(printer) {
    const element = document.getElementById("connection");
    const text = document.getElementById("connection-text");

    element.classList.remove("online", "busy", "offline");

    if (!printer.connected) {
        element.classList.add("offline");
        text.innerText = "OFFLINE";
        return;
    }

    const busyStates = [
        "PREPARE", "RUNNING", "SLICING", "INIT", "PAUSE"
    ];

    if (busyStates.includes(printer.state)) {
        element.classList.add("busy");
        text.innerText = printer.state === "PAUSE" ? "PAUSED" : "BUSY";
    } else {
        element.classList.add("online");
        text.innerText = "ONLINE";
    }
}

function updateDataFreshness(printer) {
    const indicator = document.getElementById("data-freshness");
    const age = printer.telemetry_age_seconds;

    indicator.classList.remove("fresh", "stale");
    if (age === null || age === undefined) {
        indicator.innerText = "Waiting for printer data";
        indicator.classList.add("stale");
        return;
    }

    const seconds = Math.max(0, Math.floor(Number(age)));
    indicator.innerText = seconds < 5 ? "Updated just now" : `Updated ${seconds}s ago`;
    indicator.classList.add(seconds <= 30 ? "fresh" : "stale");
}

function showLiveAlert(title, message, kind = "notice") {
    const banner = document.getElementById("live-alert");
    banner.className = `live-alert ${kind}`;
    banner.innerHTML = `<strong>${escapeHtml(title)}</strong><span>${escapeHtml(message)}</span>`;
    banner.hidden = false;
    clearTimeout(liveAlertTimeout);
    liveAlertTimeout = setTimeout(() => { banner.hidden = true; }, 12000);
}

function updateTransitionAlerts(printer, fan) {
    const state = printer.state;
    const error = printer.error_code;

    if (previousPrinterState !== null && state !== previousPrinterState) {
        if (state === "FINISH") showLiveAlert("Print complete", printer.filename || "The A1 finished the print.", "success");
        if (state === "FAILED") showLiveAlert("Print failed", error ? `Printer error ${error}` : "The A1 reported a failed print.", "danger");
        if (state === "PAUSE") showLiveAlert("Print paused", printer.activity || "The A1 is paused.", "notice");
        if (["PREPARE", "RUNNING", "SLICING", "INIT"].includes(state) && !["PREPARE", "RUNNING", "SLICING", "INIT"].includes(previousPrinterState)) {
            showLiveAlert("Print started", printer.filename || "The A1 started a new job.", "notice");
        }
    }
    if (error !== null && error !== undefined && error !== "" && error !== previousPrinterError) {
        showLiveAlert("Printer error", `Error code ${error}`, "danger");
    }
    if (previousFanMode === "cooldown" && fan.mode !== "cooldown") {
        showLiveAlert("Cooldown complete", "The post-print ventilation cycle has ended.", "success");
    }

    previousPrinterState = state;
    previousPrinterError = error;
    previousFanMode = fan.mode;
}

function updateDashboard(data) {
    const printer = data.printer;
    const fan = data.fan;

    setConnectionStatus(printer);
    updateDataFreshness(printer);
    updateTransitionAlerts(printer, fan);
    if (data.tapo) updateTapoPanel(data.tapo);
    if (data.led && typeof updateLEDPanel === "function") updateLEDPanel(data.led);

    const idle = printer.state === "IDLE";
    document.getElementById("printer-activity").innerText =
        idle && printer.activity === "Idle" ? "No active print" : printer.activity || "Unknown";

    const state = document.getElementById("printer-state");
    state.innerText = printer.state_label || printer.state || "UNKNOWN";
    state.dataset.state = printer.state;

    document.getElementById("filename").innerText =
        printer.filename || (idle ? "" : "No file reported");

    const progress = Math.max(0, Math.min(100, Number(printer.progress || 0)));

    document.getElementById("progress").style.width = `${progress}%`;
    document.querySelector(".progress-container").setAttribute("aria-valuenow", progress);
    document.getElementById("progress-text").innerText = `${progress}%`;

    document.getElementById("nozzle").innerText =
        temperature(printer.nozzle_temperature);

    document.getElementById("bed").innerText =
        temperature(printer.bed_temperature);

    document.getElementById("chamber").innerText =
        temperature(printer.chamber_temperature);

    for (const sensor of ["nozzle", "bed"]) {
        const target = printer[`${sensor}_target_temperature`];
        const label = document.getElementById(`${sensor}-target`);
        if (label) label.textContent = target == null ? "" : `Target ${target}°C`;
    }

    if (printer.current_layer != null && printer.total_layers > 0) {
        document.getElementById("layer").innerText =
            `${printer.current_layer} / ${printer.total_layers}`;
    } else {
        document.getElementById("layer").innerText = "--";
    }

    document.getElementById("remaining").innerText =
        idle ? "--" : formatRemaining(printer.remaining_minutes);

    document.getElementById("wifi").innerText =
        printer.wifi_signal || "--";

    document.getElementById("print-speed").innerText =
        printer.print_speed !== null && printer.print_speed !== undefined
            ? `${printer.print_speed}`
            : "--";

    const finishElement = document.getElementById("finish-time");

    if (printer.estimated_end_time) {
        const finish = new Date(printer.estimated_end_time);
        finishElement.innerText = finish.toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit"
        });
    } else {
        finishElement.innerText = "--";
    }

    document.getElementById("resume-button").disabled =
        printer.state !== "PAUSE";

    document.getElementById("pause-button").disabled =
        printer.state !== "RUNNING";

    document.getElementById("stop-button").disabled =
        !["RUNNING", "PAUSE", "PREPARE"].includes(printer.state);

    const fanIndicator = document.getElementById("fan-indicator");

    fanIndicator.className =
        fan.on ? "fan-indicator on" : "fan-indicator off";

    document.getElementById("fan-status").innerText =
        fan.on ? "ON" : "OFF";

    document.getElementById("fan-mode").innerText =
        fan.mode.toUpperCase();

    updateModeButtons(
        fan.mode === "bambu" || fan.mode === "cooldown"
            ? "bambu"
            : "manual"
    );

    document.getElementById("timer-display").innerText =
        formatTime(fan.timer_remaining);
}

socket.on("status", updateDashboard);

async function api(url, options = {}) {
    const response = await fetch(url, options);

    let data = {};
    try {
        data = await response.json();
    } catch (_) {}

    if (!response.ok) {
        throw new Error(data.error || `Request failed: ${response.status}`);
    }

    return data;
}

async function setMode(mode) {
    try {
        await api("/api/mode", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({mode})
        });

        updateModeButtons(mode);
    } catch (error) {
        alert(error.message);
    }
}

function updateModeButtons(mode) {
    document.getElementById("manual-mode")
        .classList.toggle("active", mode === "manual");

    document.getElementById("bambu-mode")
        .classList.toggle("active", mode === "bambu");
}

async function loadStatus() {
    try {
        updateDashboard(await api("/api/status"));
    } catch (error) {
        console.error(error);
    }
}

async function fanOn() {
    try { await api("/api/fan/on", {method: "POST"}); }
    catch (error) { alert(error.message); }
}

async function fanOff() {
    try { await api("/api/fan/off", {method: "POST"}); }
    catch (error) { alert(error.message); }
}

async function startFanPreset(minutes) {
    document.getElementById("hours").value = Math.floor(minutes / 60);
    document.getElementById("minutes").value = minutes % 60;
    document.getElementById("seconds").value = 0;
    await startTimer();
}

async function startTimer() {
    const hours = Number(document.getElementById("hours").value);
    const minutes = Number(document.getElementById("minutes").value);
    const seconds = Number(document.getElementById("seconds").value);

    try {
        await api("/api/timer", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({hours, minutes, seconds})
        });
    } catch (error) {
        alert(error.message);
    }
}

async function cancelTimer() {
    try { await api("/api/timer", {method: "DELETE"}); }
    catch (error) { alert(error.message); }
}

async function resumePrint() {
    if (!confirm("Resume the printer?")) return;

    try { await api("/api/printer/resume", {method: "POST"}); }
    catch (error) { alert(error.message); }
}

async function pausePrint() {
    try { await api("/api/printer/pause", {method: "POST"}); }
    catch (error) { alert(error.message); }
}

async function stopPrint() {
    if (!confirm("STOP the current print? This cannot be undone.")) return;

    try { await api("/api/printer/stop", {method: "POST"}); }
    catch (error) { alert(error.message); }
}

async function saveSettings() {
    const data = {
        automation_enabled:
            document.getElementById("automation-enabled").checked ? 1 : 0,
        fan_while_printing:
            document.getElementById("fan-printing").checked ? 1 : 0,
        fan_on_error:
            document.getElementById("fan-error").checked ? 1 : 0,
        cooldown_minutes:
            Number(document.getElementById("cooldown").value)
    };

    try {
        await api("/api/settings", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify(data)
        });

        alert("Settings saved.");
    } catch (error) {
        alert(error.message);
    }
}

async function loadSettings() {
    try {
        const data = await api("/api/settings");

        document.getElementById("automation-enabled").checked =
            data.automation_enabled;

        document.getElementById("fan-printing").checked =
            data.fan_while_printing;

        document.getElementById("fan-error").checked =
            data.fan_on_error;

        document.getElementById("cooldown").value =
            data.cooldown_minutes;
    } catch (error) {
        console.error(error);
    }
}

async function loadEvents() {
    try {
        const events = await api("/api/events?limit=10");
        const container = document.getElementById("events");

        container.innerHTML = "";

        if (!events.length) {
            container.innerHTML = "<div class='event'>No events yet.</div>";
            return;
        }

        events.forEach(event => {
            const element = document.createElement("div");
            element.className = "event";

            const date = new Date(event.timestamp * 1000);

            element.innerHTML = `
                <span class="event-time">${date.toLocaleTimeString()}</span>
                <span class="event-type">${escapeHtml(event.event_type)}</span>
                <span>${escapeHtml(event.message)}</span>
            `;

            container.appendChild(element);
        });
    } catch (error) {
        console.error(error);
    }
}

function escapeHtml(value) {
    return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

async function loadPrintSummary() {
    try {
        const summary = await api("/api/print-summary");
        document.getElementById("print-total").innerText = summary.total_jobs;
        document.getElementById("print-success-rate").innerText =
            summary.success_rate === null ? "--" : `${summary.success_rate}%`;
        document.getElementById("print-average-duration").innerText =
            summary.average_duration_seconds === null
                ? "--"
                : formatTime(summary.average_duration_seconds);
    } catch (error) {
        console.error(error);
    }
}

async function loadPrintHistory() {
    try {
        const prints = await api("/api/prints?limit=10");
        const container = document.getElementById("print-history");

        if (!prints.length) {
            container.innerHTML = "No print history yet.";
            return;
        }

        container.innerHTML = prints.map(print => {
            const duration = print.duration_seconds
                ? formatTime(print.duration_seconds)
                : "--";

            const started = print.started_at
                ? new Date(print.started_at * 1000).toLocaleString()
                : "--";

            const failure = print.failure_reason
                ? `<small class="print-reason">${escapeHtml(print.failure_reason)}</small>`
                : "";

            return `
                <div class="print-row">
                    <div class="print-job"><strong>${escapeHtml(print.filename || "Unknown")}</strong>${failure}</div>
                    <span>${escapeHtml(print.final_state || "--")}</span>
                    <span>${duration}</span>
                    <span>${started}</span>
                </div>
            `;
        }).join("");
    } catch (error) {
        console.error(error);
    }
}

function setTemperatureRange(range) {
    temperatureRange = range;

    document.querySelectorAll(".range-buttons button")
        .forEach(button => button.classList.remove("active"));

    [...document.querySelectorAll(".range-buttons button")]
        .find(button => button.innerText === range)
        ?.classList.add("active");

    loadTemperatureChart();
}

async function loadTemperatureChart() {
    try {
        const data = await api(
            `/api/temperature?range=${encodeURIComponent(temperatureRange)}`
        );

        const labels = data.map(item =>
            new Date(item.timestamp * 1000).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit"
            })
        );

        const nozzle = data.map(item => item.nozzle);
        const bed = data.map(item => item.bed);
        const chamber = data.map(item => item.chamber);

        const context =
            document.getElementById("temperature-chart").getContext("2d");

        if (temperatureChart) temperatureChart.destroy();

        temperatureChart = new Chart(context, {
            type: "line",
            data: {
                labels,
                datasets: [
                    {label: "Nozzle", data: nozzle, borderColor: "#39db83", backgroundColor: "#39db83", tension: 0.3, spanGaps: true, pointRadius: 0, borderWidth: 2},
                    {label: "Bed", data: bed, borderColor: "#ffb764", backgroundColor: "#ffb764", tension: 0.3, spanGaps: true, pointRadius: 0, borderWidth: 2},
                    {label: "Chamber", data: chamber, borderColor: "#74bcff", backgroundColor: "#74bcff", tension: 0.3, spanGaps: true, pointRadius: 0, borderWidth: 2}
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                interaction: {
                    mode: "index",
                    intersect: false
                },
                scales: {
                    x: {grid: {color: "#303438"}, ticks: {color: "#a6afb7", maxTicksLimit: 8}},
                    y: {beginAtZero: false, grid: {color: "#303438"}, ticks: {color: "#a6afb7", callback: value => `${value}°`}}
                },
                plugins: {legend: {display: false}, tooltip: {mode: "index", intersect: false}}
            }
        });
    } catch (error) {
        console.error(error);
    }
}


function updateTapoPanel(device) {
    const status = document.getElementById("tapo-status");
    status.classList.remove("online", "offline");
    if (!device.configured) {
        status.innerText = "Credentials needed";
        status.classList.add("offline");
    } else if (device.connected) {
        status.innerText = "Connected";
        status.classList.add("online");
    } else {
        status.innerText = "Offline";
        status.classList.add("offline");
    }

    document.getElementById("tapo-on-state").innerText =
        device.on === true ? "ON" : device.on === false ? "OFF" : "--";
    document.getElementById("tapo-device-name").innerText =
        `${device.nickname || "Tapo P110"} · ${device.ip_address || ""}`;
    document.getElementById("tapo-current-power").innerText =
        device.current_power_w === null || device.current_power_w === undefined
            ? "--"
            : `${Number(device.current_power_w).toFixed(1)} W`;
    document.getElementById("tapo-today-energy").innerText =
        device.today_energy_kwh === null || device.today_energy_kwh === undefined
            ? "--"
            : `${Number(device.today_energy_kwh).toFixed(3)} kWh`;
    document.getElementById("tapo-month-energy").innerText =
        device.month_energy_kwh === null || device.month_energy_kwh === undefined
            ? "--"
            : `${Number(device.month_energy_kwh).toFixed(3)} kWh`;
    document.getElementById("tapo-error").innerText = device.error || "";

    const age = device.last_update === null || device.last_update === undefined
        ? null
        : Math.max(0, Math.floor(Date.now() / 1000 - Number(device.last_update)));
    document.getElementById("tapo-last-update").innerText = age === null
        ? "Energy readings update every 15 seconds."
        : `Last reading ${age < 5 ? "just now" : `${age}s ago`} · refreshes every 15 seconds`;

    const ipInput = document.getElementById("tapo-ip");
    if (document.activeElement !== ipInput && device.ip_address) {
        ipInput.value = device.ip_address;
    }
}

async function saveTapoIp() {
    const ip_address = document.getElementById("tapo-ip").value.trim();
    try {
        await api("/api/tapo/settings", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({ip_address})
        });
        await loadTapoHistory();
    } catch (error) {
        document.getElementById("tapo-error").innerText = error.message;
    }
}

async function setTapoPower(on) {
    const payload = {on};
    if (!on) {
        try {
            const status = await api("/api/status");
            const printer = status.printer;
            const activeStates = ["PREPARE", "RUNNING", "SLICING", "INIT", "PAUSE"];
            const uncertain = !printer.connected || printer.telemetry_age_seconds === null || printer.telemetry_age_seconds > 30;
            const active = activeStates.includes(printer.state);

            if (uncertain || active) {
                const phrase = prompt(
                    `The printer is ${uncertain ? "unreachable or reporting stale data" : printer.state}. Cutting outlet power can interrupt the printer and ruin the job. Type POWER OFF to continue.`
                );
                if (phrase !== "POWER OFF") return;
                payload.confirmation = phrase;
            } else {
                if (!confirm("Turn off the printer outlet? The printer must be idle.")) return;
                payload.confirmed = true;
            }
        } catch (error) {
            document.getElementById("tapo-error").innerText = error.message;
            return;
        }
    }

    try {
        await api("/api/tapo/power", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify(payload)
        });
    } catch (error) {
        document.getElementById("tapo-error").innerText = error.message;
    }
}

function setTapoRange(range) {
    tapoRange = range;
    document.querySelectorAll(".tapo-range-buttons button")
        .forEach(button => button.classList.toggle("active", button.innerText === range));
    loadTapoHistory();
}

async function loadTapoHistory() {
    try {
        const data = await api(`/api/tapo/history?range=${encodeURIComponent(tapoRange)}`);
        const canvas = document.getElementById("tapo-power-chart");
        if (!canvas) return;
        if (tapoPowerChart) tapoPowerChart.destroy();

        tapoPowerChart = new Chart(canvas.getContext("2d"), {
            type: "line",
            data: {
                labels: data.map(item => new Date(item.timestamp * 1000).toLocaleTimeString([], {
                    month: tapoRange === "7d" ? "short" : undefined,
                    day: tapoRange === "7d" ? "numeric" : undefined,
                    hour: "2-digit",
                    minute: "2-digit"
                })),
                datasets: [{
                    label: "Power draw (W)",
                    data: data.map(item => item.current_power_w),
                    borderColor: "#39db83",
                    backgroundColor: "rgba(57,219,131,.08)",
                    fill: true,
                    tension: 0.25,
                    spanGaps: true,
                    pointRadius: 0,
                    borderWidth: 2
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                interaction: {mode: "index", intersect: false},
                scales: {
                    x: {grid: {color: "#303438"}, ticks: {color: "#a6afb7", maxTicksLimit: 8}},
                    y: {beginAtZero: true, grid: {color: "#303438"}, ticks: {color: "#a6afb7", callback: value => `${value} W`}}
                },
                plugins: {legend: {display: false}}
            }
        });
    } catch (error) {
        console.error("Unable to load Tapo energy history:", error);
    }
}

function formatUptime(seconds) {
    if (seconds === null || seconds === undefined) return "--";

    seconds = Number(seconds);
    const days = Math.floor(seconds / 86400);
    seconds %= 86400;
    const hours = Math.floor(seconds / 3600);
    seconds %= 3600;
    const minutes = Math.floor(seconds / 60);

    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
}

async function loadSystem() {
    try {
        const data = await api("/api/system");

        document.getElementById("cpu").innerText =
            data.cpu_percent !== null ? `${Number(data.cpu_percent).toFixed(1)}%` : "--";

        document.getElementById("memory").innerText =
            data.memory_percent !== null ? `${Number(data.memory_percent).toFixed(1)}%` : "--";

        document.getElementById("disk").innerText =
            data.disk_percent !== null ? `${Number(data.disk_percent).toFixed(1)}%` : "--";

        document.getElementById("pi-temp").innerText =
            data.temperature !== null ? `${Number(data.temperature).toFixed(1)}°C` : "--";

        document.getElementById("uptime").innerText =
            formatUptime(data.uptime_seconds);

        document.getElementById("mqtt-health").innerText =
            (await api("/api/status")).printer.connected ? "Connected" : "Offline";

        const availableMetrics = [data.cpu_percent, data.memory_percent, data.disk_percent]
            .filter(value => value !== null);
        document.getElementById("system-health").innerText =
            availableMetrics.length ? "Connected" : "Limited data";
    } catch (error) {
        document.getElementById("system-health").innerText = "Unavailable";
        console.error(error);
    }
}

loadStatus();
loadSettings();
loadEvents();
loadPrintHistory();
loadPrintSummary();
loadTemperatureChart();
loadTapoHistory();
loadSystem();

setInterval(loadEvents, 10000);
setInterval(loadPrintHistory, 30000);
setInterval(loadPrintSummary, 60000);
setInterval(loadTemperatureChart, 30000);
setInterval(loadTapoHistory, 60000);
setInterval(loadSystem, 10000);
