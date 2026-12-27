/* Dashboard: live status, print controls, fan, power, charts, history. */
(() => {
    "use strict";

    const { $, $$, escapeHtml, toast, timeAgo, formatDuration, withBusy } = window.UI;
    const confirmDialog = window.UI.confirm;

    const ACTIVE = ["PREPARE", "RUNNING", "SLICING", "INIT"];
    const BUSY = [...ACTIVE, "PAUSE"];
    const SPEEDS = { 1: "Silent", 2: "Standard", 3: "Sport", 4: "Ludicrous" };
    const MODE_LABELS = { manual: "Manual", bambu: "Bambu Auto", cooldown: "Cooldown" };
    const MODE_HINTS = {
        manual: "Manual keeps the fan under your control. Bambu Auto follows the printer state.",
        bambu: "The fan follows the printer: it runs during prints and keeps going through the cooldown."
    };
    const SCALE = { nozzle: 300, bed: 120, chamber: 80 };
    const APP_TITLE = "A1 Console · Workshop";

    let temperatureChart = null, tapoChart = null;
    let temperatureRange = "15m", tapoRange = "1h";
    let previousState = null, previousError = null, previousFanMode = null;
    let latestPrinter = null, lastPrint = null;
    let socketLive = false, controllerDown = false;

    /* ───────── formatting ───────── */
    function clock(seconds) {
        if (seconds == null) return "--";
        const total = Math.max(0, Math.floor(Number(seconds)));
        const pad = value => String(value).padStart(2, "0");
        return pad(Math.floor(total / 3600)) + ":" + pad(Math.floor((total % 3600) / 60)) + ":" + pad(total % 60);
    }

    function remaining(minutes) {
        if (minutes == null) return "--";
        const total = Math.max(0, Number(minutes));
        const hours = Math.floor(total / 60), mins = total % 60;
        return hours > 0 ? hours + "h " + mins + "m" : mins + "m";
    }

    const degrees = value => (value == null || Number.isNaN(Number(value))) ? null : Number(value).toFixed(1);
    const clamp = (value, low = 0, high = 100) => Math.max(low, Math.min(high, value));

    function uptime(seconds) {
        if (seconds == null) return "--";
        const days = Math.floor(seconds / 86400), hours = Math.floor((seconds % 86400) / 3600), minutes = Math.floor((seconds % 3600) / 60);
        if (days) return days + "d " + hours + "h";
        if (hours) return hours + "h " + minutes + "m";
        return minutes + "m";
    }

    /* ───────── api ───────── */
    async function api(url, options = {}) {
        const response = await fetch(url, options);
        let data = {};
        try { data = await response.json(); } catch (_) { /* empty body */ }
        if (!response.ok) throw new Error(data.error || "Request failed (" + response.status + ")");
        return data;
    }

    const send = (url, method = "POST", body) => api(url, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body)
    });

    const fail = error => toast(error.message, { kind: "danger", title: "Action failed" });

    /* ───────── status rendering ───────── */
    function renderConnection(printer) {
        const node = $("#connection"), text = $("#connection-text");
        node.classList.remove("online", "busy", "offline");
        if (controllerDown) { node.classList.add("offline"); text.textContent = "No controller"; return; }
        if (!printer.connected) { node.classList.add("offline"); text.textContent = "Offline"; return; }
        if (BUSY.includes(printer.state)) {
            const paused = printer.state === "PAUSE";
            node.classList.add(paused ? "busy" : "online");
            text.textContent = paused ? "Paused" : "Printing";
        } else {
            node.classList.add("online");
            text.textContent = "Online";
        }
    }

    function renderFreshness(printer) {
        const node = $("#data-freshness"), age = printer.telemetry_age_seconds;
        let stale = false, text;
        if (controllerDown) { text = "Controller unreachable · retrying"; stale = true; }
        else if (!printer.connected) { text = "Printer offline"; stale = true; }
        else if (age == null) { text = "Waiting for printer data"; stale = true; }
        else {
            const seconds = Math.max(0, Math.floor(Number(age)));
            text = seconds < 5 ? "Updated just now"
                : seconds < 60 ? "Updated " + seconds + "s ago"
                : seconds < 3600 ? "Updated " + Math.floor(seconds / 60) + "m ago"
                : "Updated " + Math.floor(seconds / 3600) + "h ago";
            // An idle A1 reports rarely, so only active prints need fresh telemetry.
            stale = BUSY.includes(printer.state) && seconds > 30;
        }
        node.textContent = text;
        node.classList.toggle("stale", stale);
    }

    function ringText(printer, state, progress) {
        if (state === "OFFLINE") return ["Offline", "no connection"];
        if (state === "FINISH") return ["Done", "print complete"];
        if (state === "FAILED") return ["Failed", "print failed"];
        if (state === "IDLE") return ["Ready", "printer idle"];
        if (state === "UNKNOWN") return ["--", "waiting"];
        return [progress + "%", state === "PAUSE" ? "paused" : "complete"];
    }

    function renderJob(printer) {
        const state = printer.connected ? (printer.state || "UNKNOWN") : "OFFLINE";
        const idle = ["IDLE", "UNKNOWN", "OFFLINE"].includes(state);
        const progress = clamp(Math.round(Number(printer.progress || 0)));
        const shown = idle ? 0 : state === "FINISH" ? 100 : progress;

        $("#job").dataset.state = state;
        const pill = $("#printer-state");
        pill.textContent = printer.connected ? (printer.state_label || printer.state || "Unknown") : "Offline";
        pill.dataset.state = state;

        const [big, caption] = ringText(printer, state, progress);
        $("#progress-text").textContent = big;
        $("#ring-caption").textContent = caption;
        const ring = $("#progress");
        ring.style.strokeDasharray = shown + " 100";
        ring.style.opacity = shown > 0 ? "1" : "0";
        const bar = $(".ring");
        bar.setAttribute("aria-valuenow", String(shown));
        bar.setAttribute("aria-valuetext", big + ", " + caption);

        $("#printer-activity").textContent = state === "OFFLINE" ? "Printer offline"
            : (state === "IDLE" && printer.activity === "Idle") ? "No active print" : printer.activity || "Unknown";
        $("#filename").textContent = idle ? "" : printer.filename || "No file reported";

        const note = $("#last-print");
        note.removeAttribute("data-tone");
        if (printer.error_code) {
            note.textContent = "Printer error " + printer.error_code;
            note.dataset.tone = "bad";
        } else if (idle && lastPrint) {
            const when = lastPrint.finished_at || lastPrint.started_at;
            note.textContent = "Last print · " + (lastPrint.filename || "Unknown") + " · " +
                String(lastPrint.final_state || "").toLowerCase() + (when ? " " + timeAgo(when) : "");
        } else {
            note.textContent = "";
        }

        $("#layer").textContent = printer.current_layer != null && printer.total_layers > 0
            ? printer.current_layer + " / " + printer.total_layers : "--";
        $("#remaining").textContent = BUSY.includes(state) ? remaining(printer.remaining_minutes) : "--";
        $("#finish-time").textContent = BUSY.includes(state) && printer.estimated_end_time
            ? new Date(printer.estimated_end_time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "--";
        const speed = BUSY.includes(state) ? printer.print_speed : null;
        $("#print-speed").textContent = speed == null ? "--" : (SPEEDS[speed] || "Level " + speed);
        $("#print-speed").title = speed == null ? "" : "Speed level " + speed;
        $("#wifi").textContent = printer.wifi_signal || "--";

        $("#resume-button").disabled = printer.state !== "PAUSE";
        $("#pause-button").disabled = printer.state !== "RUNNING";
        $("#stop-button").disabled = !["RUNNING", "PAUSE", "PREPARE"].includes(printer.state);

        if (ACTIVE.includes(state)) document.title = progress + "% · " + (printer.filename || "Printing") + " · A1 Console";
        else if (state === "PAUSE") document.title = "Paused · " + (printer.filename || "print") + " · A1 Console";
        else if (state === "FINISH") document.title = "Done · " + (printer.filename || "print") + " · A1 Console";
        else if (state === "FAILED") document.title = "Failed · A1 Console";
        else document.title = APP_TITLE;
    }

    function heatState(value, target) {
        if (value == null) return { text: "Waiting for data", heating: false, hot: false };
        if (target > 0) {
            const gap = target - value;
            if (gap > 3) return { text: "Heating · " + Math.round(gap) + "° to go", heating: true, hot: false };
            if (gap < -3) return { text: "Above target", heating: false, hot: true };
            return { text: "At target", heating: true, hot: false };
        }
        if (value >= 50) return { text: "Cooling down · still hot", heating: false, hot: true };
        return { text: "Idle", heating: false, hot: false };
    }

    function renderTemps(printer) {
        for (const sensor of ["nozzle", "bed", "chamber"]) {
            const value = printer[sensor + "_temperature"];
            const target = printer[sensor + "_target_temperature"];
            const text = degrees(value);
            const out = $("#" + sensor);
            out.textContent = text ?? "--";
            out.parentElement.toggleAttribute("data-empty", text === null);
            const meter = out.closest(".temp-card").querySelector(".meter");
            $("#" + sensor + "-fill").style.width = clamp((Number(value) || 0) / SCALE[sensor] * 100) + "%";
            if (sensor === "chamber") continue;

            const tick = $("#" + sensor + "-tick");
            tick.hidden = !(target > 0);
            if (target > 0) tick.style.left = clamp(target / SCALE[sensor] * 100) + "%";
            $("#" + sensor + "-target").textContent = target > 0 ? "Target " + Math.round(target) + "°" : "Heater off";
            const heat = heatState(value, target);
            $("#" + sensor + "-state").textContent = heat.text;
            out.closest(".temp-card").dataset.heating = String(heat.heating);
            meter.dataset.tone = heat.hot && !(target > 0) ? "warn" : "";
        }
    }

    function setGlance(name, text, tone) {
        const value = $("#glance-" + name), row = $("#glance-" + name + "-row");
        if (value) value.textContent = text;
        if (row) row.dataset.tone = tone;
    }

    function renderFan(fan) {
        const mode = fan.mode || "manual";
        const picked = mode === "cooldown" ? "bambu" : mode;
        $("#fan-card").dataset.fan = fan.on ? "on" : "off";
        $("#fan-indicator").className = "fan-indicator " + (fan.on ? "on" : "off");
        $("#fan-status").textContent = fan.on ? "On" : "Off";
        $("#fan-headline").textContent = fan.on ? "Fan is running" : "Fan is off";
        $("#fan-mode").textContent = (MODE_LABELS[mode] || mode) + (fan.timer_remaining > 0 ? " · timer " + clock(fan.timer_remaining) : "");
        $("#timer-display").textContent = clock(fan.timer_remaining);
        updateModeButtons(picked);
        const timer = fan.timer_remaining > 0 ? " · " + clock(fan.timer_remaining) : "";
        setGlance("fan", (fan.on ? "On" : "Off") + " · " + (MODE_LABELS[mode] || mode) + timer, fan.on ? "ok" : "idle");
    }

    function updateModeButtons(mode) {
        $("#manual-mode").setAttribute("aria-pressed", String(mode === "manual"));
        $("#bambu-mode").setAttribute("aria-pressed", String(mode === "bambu"));
        $("#mode-hint").textContent = MODE_HINTS[mode] || MODE_HINTS.manual;
    }

    function renderLedGlance(led) {
        if (led.hardware_error) setGlance("led", "Hardware error", "bad");
        else if (!led.connected) setGlance("led", "SPI unavailable", "warn");
        else if (led.effective_power) setGlance("led", "On · " + led.effective_brightness + "%", "ok");
        else setGlance("led", "Off" + (led.night_enabled ? " · night schedule" : ""), "idle");
    }

    function renderLink(printer) {
        const age = printer.telemetry_age_seconds;
        if (!printer.connected) setGlance("link", "Printer offline", "bad");
        else if (BUSY.includes(printer.state) && age != null && age > 30) setGlance("link", "Stale data · " + Math.round(age) + "s", "warn");
        else setGlance("link", "Connected" + (printer.wifi_signal ? " · " + printer.wifi_signal : ""), "ok");
        $("#mqtt-health").textContent = printer.connected ? "Connected" : "Offline";
    }

    function transitionAlerts(printer, fan) {
        const state = printer.state, error = printer.error_code;
        if (previousState !== null && state !== previousState) {
            const label = printer.filename || "";
            if (state === "FINISH") toast(label || "The A1 finished the print.", { kind: "success", title: "Print complete" });
            if (state === "FAILED") toast(error ? "Printer error " + error : "The A1 reported a failed print.", { kind: "danger", title: "Print failed" });
            if (state === "PAUSE") toast(printer.activity || "The A1 is paused.", { kind: "warn", title: "Print paused" });
            if (ACTIVE.includes(state) && !ACTIVE.includes(previousState)) toast(label || "The A1 started a new job.", { title: "Print started" });
        }
        if (error != null && error !== "" && error !== previousError) toast("Error code " + error, { kind: "danger", title: "Printer error" });
        if (previousFanMode === "cooldown" && fan.mode !== "cooldown") toast("The post-print ventilation cycle has ended.", { kind: "success", title: "Cooldown complete" });
        previousState = state;
        previousError = error;
        previousFanMode = fan.mode;
    }

    function updateDashboard(data) {
        controllerDown = false;
        const printer = latestPrinter = data.printer, fan = data.fan;
        renderConnection(printer);
        renderFreshness(printer);
        transitionAlerts(printer, fan);
        renderJob(printer);
        renderTemps(printer);
        renderFan(fan);
        renderLink(printer);
        if (data.tapo) renderTapo(data.tapo);
        if (data.led) {
            renderLedGlance(data.led);
            if (typeof updateLEDPanel === "function") updateLEDPanel(data.led);
        }
        $("#live-state").textContent = socketLive ? "Live status updates automatically" : "Live push paused · refreshing every few seconds";
    }

    /* ───────── power (Tapo) ───────── */
    function renderTapo(device) {
        const status = $("#tapo-status");
        status.classList.remove("online", "offline");
        if (!device.configured) { status.textContent = "Credentials needed"; status.classList.add("offline"); }
        else if (device.connected) { status.textContent = "Connected"; status.classList.add("online"); }
        else { status.textContent = "Offline"; status.classList.add("offline"); }

        const state = $("#tapo-on-state");
        state.textContent = device.on === true ? "ON" : device.on === false ? "OFF" : "--";
        state.classList.toggle("is-off", device.on === false);
        $("#tapo-device-name").textContent = (device.nickname || "Tapo P110") + (device.ip_address ? " · " + device.ip_address : "");
        const watts = device.current_power_w;
        $("#tapo-current-power").textContent = watts == null ? "--" : Number(watts).toFixed(1) + " W";
        $("#tapo-today-energy").textContent = device.today_energy_kwh == null ? "--" : Number(device.today_energy_kwh).toFixed(3) + " kWh";
        $("#tapo-month-energy").textContent = device.month_energy_kwh == null ? "--" : Number(device.month_energy_kwh).toFixed(3) + " kWh";
        $("#tapo-error").textContent = device.error || "";
        $("#tapo-last-update").textContent = device.last_update == null
            ? "Energy readings update every 15 seconds."
            : "Last reading " + timeAgo(device.last_update) + " · refreshes every 15 seconds";

        const ip = $("#tapo-ip");
        if (document.activeElement !== ip && device.ip_address) ip.value = device.ip_address;

        if (!device.configured) setGlance("outlet", "Setup needed", "warn");
        else if (!device.connected) setGlance("outlet", "Offline", "bad");
        else if (device.on) setGlance("outlet", "On" + (watts != null ? " · " + Number(watts).toFixed(0) + " W" : ""), "ok");
        else setGlance("outlet", "Off", "idle");
    }

    async function setTapoPower(on) {
        const payload = { on };
        if (!on) {
            const status = await api("/api/status");
            const printer = status.printer;
            const uncertain = !printer.connected || printer.telemetry_age_seconds == null || printer.telemetry_age_seconds > 30;
            const active = BUSY.includes(printer.state);
            if (uncertain || active) {
                const ok = await confirmDialog({
                    title: "Cut printer power?",
                    message: "The printer is " + (uncertain ? "unreachable or reporting stale data" : printer.state) +
                        ". Cutting outlet power can interrupt the printer and ruin the job.",
                    confirmLabel: "Cut power", tone: "danger", requireText: "POWER OFF"
                });
                if (!ok) return;
                payload.confirmation = "POWER OFF";
            } else {
                const ok = await confirmDialog({
                    title: "Turn off the printer outlet?",
                    message: "The printer is idle. Mains power to the A1 will be switched off.",
                    confirmLabel: "Turn off", tone: "danger"
                });
                if (!ok) return;
                payload.confirmed = true;
            }
        }
        await send("/api/tapo/power", "POST", payload);
        toast(on ? "The outlet is switching on." : "The outlet has been switched off.", { kind: "success", title: on ? "Power on requested" : "Printer power off" });
    }

    async function saveTapoIp() {
        try {
            await send("/api/tapo/settings", "POST", { ip_address: $("#tapo-ip").value.trim() });
            $("#tapo-error").textContent = "";
            toast("Outlet address saved.", { kind: "success" });
            await loadTapoHistory();
        } catch (error) { $("#tapo-error").textContent = error.message; }
    }

    /* ───────── actions ───────── */
    async function startTimer() {
        const hours = Number($("#hours").value), minutes = Number($("#minutes").value), seconds = Number($("#seconds").value);
        await send("/api/timer", "POST", { hours, minutes, seconds });
        toast("Fan will switch off in " + clock(hours * 3600 + minutes * 60 + seconds) + ".", { kind: "success", title: "Timer started" });
    }

    const actions = {
        "mode": async button => { await send("/api/mode", "POST", { mode: button.dataset.mode }); updateModeButtons(button.dataset.mode); },
        "fan-on": () => send("/api/fan/on"),
        "fan-off": () => send("/api/fan/off"),
        "timer-start": () => startTimer(),
        "timer-cancel": async () => { await send("/api/timer", "DELETE"); toast("Fan timer cancelled."); },
        "timer-preset": button => {
            const minutes = Number(button.dataset.minutes);
            $("#hours").value = Math.floor(minutes / 60);
            $("#minutes").value = minutes % 60;
            $("#seconds").value = 0;
            return startTimer();
        },
        "pause": async () => { await send("/api/printer/pause"); toast("The printer will pause shortly.", { title: "Pause sent" }); },
        "resume": async () => {
            const ok = await confirmDialog({ title: "Resume print?", message: "The printer will continue the paused job.", confirmLabel: "Resume" });
            if (!ok) return;
            await send("/api/printer/resume");
            toast("The printer will resume shortly.", { title: "Resume sent" });
        },
        "stop": async () => {
            const ok = await confirmDialog({
                title: "Stop this print?", message: "The current job will be cancelled. This cannot be undone.",
                confirmLabel: "Stop print", tone: "danger"
            });
            if (!ok) return;
            await send("/api/printer/stop");
            toast("The job is being cancelled.", { kind: "warn", title: "Stop sent" });
        },
        "save-settings": async () => {
            await send("/api/settings", "POST", {
                automation_enabled: $("#automation-enabled").checked ? 1 : 0,
                fan_while_printing: $("#fan-printing").checked ? 1 : 0,
                fan_on_error: $("#fan-error").checked ? 1 : 0,
                cooldown_minutes: Number($("#cooldown").value)
            });
            toast("Fan automation settings saved.", { kind: "success", title: "Saved" });
        },
        "tapo-power": button => setTapoPower(button.dataset.on === "true"),
        "tapo-save-ip": () => saveTapoIp(),
        "temp-range": button => { temperatureRange = button.dataset.range; syncRange(button, "temp-range"); return loadTemperatureChart(); },
        "tapo-range": button => { tapoRange = button.dataset.range; syncRange(button, "tapo-range"); return loadTapoHistory(); }
    };

    function syncRange(selected, action) {
        $$('[data-action="' + action + '"]').forEach(button => {
            const on = button === selected;
            button.classList.toggle("active", on);
            button.setAttribute("aria-pressed", String(on));
        });
    }

    document.addEventListener("click", event => {
        const button = event.target.closest("[data-action]");
        if (!button || button.disabled) return;
        const handler = actions[button.dataset.action];
        if (!handler) return;
        withBusy(button, async () => { try { await handler(button, event); } catch (error) { fail(error); } });
    });

    /* ───────── data loaders ───────── */
    async function loadStatus() {
        try {
            updateDashboard(await api("/api/status"));
        } catch (error) {
            controllerDown = true;
            if (latestPrinter) { renderConnection(latestPrinter); renderFreshness(latestPrinter); }
        }
    }

    async function loadSettings() {
        try {
            const data = await api("/api/settings");
            $("#automation-enabled").checked = !!data.automation_enabled;
            $("#fan-printing").checked = !!data.fan_while_printing;
            $("#fan-error").checked = !!data.fan_on_error;
            $("#cooldown").value = data.cooldown_minutes;
        } catch (error) { console.error(error); }
    }

    function emptyState(title, text) {
        return '<div class="empty"><strong>' + escapeHtml(title) + "</strong><span>" + escapeHtml(text) + "</span></div>";
    }

    async function loadEvents() {
        try {
            const events = await api("/api/events?limit=10");
            const box = $("#events");
            if (!events.length) { box.innerHTML = emptyState("No events yet", "Printer and automation activity will appear here."); return; }
            box.innerHTML = events.map(item => {
                const date = new Date(item.timestamp * 1000);
                return '<div class="event"><span class="event-time" title="' + escapeHtml(date.toLocaleString()) + '">' +
                    escapeHtml(date.toLocaleTimeString([], { hour12: false })) + '</span><span class="event-type">' +
                    escapeHtml(item.event_type) + "</span><span>" + escapeHtml(item.message) + "</span></div>";
            }).join("");
        } catch (error) { console.error(error); }
    }

    async function loadPrintSummary() {
        try {
            const summary = await api("/api/print-summary");
            $("#print-total").textContent = summary.total_jobs;
            $("#print-success-rate").textContent = summary.success_rate === null ? "--" : summary.success_rate + "%";
            $("#print-average-duration").textContent = summary.average_duration_seconds === null ? "--" : formatDuration(summary.average_duration_seconds);
        } catch (error) { console.error(error); }
    }

    async function loadPrintHistory() {
        try {
            const prints = await api("/api/prints?limit=10");
            lastPrint = prints.find(item => item.final_state && item.final_state !== "RUNNING") || null;
            if (latestPrinter) renderJob(latestPrinter);
            const box = $("#print-history");
            if (!prints.length) { box.innerHTML = emptyState("No prints yet", "Completed jobs will be listed here."); return; }
            box.innerHTML = prints.map(print => {
                const started = print.started_at ? new Date(print.started_at * 1000) : null;
                const reason = print.failure_reason ? '<span class="print-reason">' + escapeHtml(print.failure_reason) + "</span>" : "";
                return '<div class="history-row"><strong>' + escapeHtml(print.filename || "Unknown") + '</strong><span class="result-badge" data-result="' +
                    escapeHtml(print.final_state || "") + '">' + escapeHtml(print.final_state || "--") + '</span><div class="meta"><span>' +
                    (print.duration_seconds ? formatDuration(print.duration_seconds) : "--") + "</span><span" +
                    (started ? ' title="' + escapeHtml(started.toLocaleString()) + '"' : "") + ">" +
                    (started ? timeAgo(print.started_at) : "--") + "</span>" + reason + "</div></div>";
            }).join("");
        } catch (error) { console.error(error); }
    }

    /* ───────── charts ───────── */
    const chartsAvailable = () => typeof Chart === "function";

    function baseOptions(yTick) {
        return {
            responsive: true, maintainAspectRatio: false, animation: false,
            interaction: { mode: "index", intersect: false },
            scales: {
                x: { grid: { display: false }, border: { display: false }, ticks: { color: "#8b96a1", maxTicksLimit: 6, maxRotation: 0 } },
                y: { grid: { color: "rgba(255,255,255,.06)" }, border: { display: false }, ticks: { color: "#8b96a1", callback: yTick, maxTicksLimit: 6 } }
            },
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: "#1a2027", borderColor: "rgba(255,255,255,.14)", borderWidth: 1, padding: 10, cornerRadius: 10,
                    titleColor: "#eef2f5", bodyColor: "#b4bdc6", boxPadding: 4, usePointStyle: true
                }
            }
        };
    }

    function clockLabel(timestamp, withDate) {
        return new Date(timestamp * 1000).toLocaleTimeString([], {
            month: withDate ? "short" : undefined, day: withDate ? "numeric" : undefined, hour: "2-digit", minute: "2-digit"
        });
    }

    async function loadTemperatureChart() {
        if (!chartsAvailable()) { return; }
        try {
            const data = await api("/api/temperature?range=" + encodeURIComponent(temperatureRange));
            const labels = data.map(item => clockLabel(item.timestamp, false));
            const series = key => data.map(item => item[key]);
            if (!temperatureChart) {
                const line = (label, color, key) => ({
                    label, data: series(key), borderColor: color, backgroundColor: color, tension: .35, spanGaps: true,
                    pointRadius: 0, pointHoverRadius: 4, borderWidth: 2
                });
                temperatureChart = new Chart($("#temperature-chart").getContext("2d"), {
                    type: "line",
                    data: { labels, datasets: [line("Nozzle", "#ff7a59", "nozzle"), line("Bed", "#ffb454", "bed"), line("Chamber", "#6cb6ff", "chamber")] },
                    options: baseOptions(value => value + "°")
                });
            } else {
                temperatureChart.data.labels = labels;
                ["nozzle", "bed", "chamber"].forEach((key, index) => { temperatureChart.data.datasets[index].data = series(key); });
                temperatureChart.update("none");
            }
            $("#temperature-chart").parentElement.toggleAttribute("data-empty", !data.length);
        } catch (error) { console.error(error); }
    }

    async function loadTapoHistory() {
        if (!chartsAvailable()) { return; }
        try {
            const data = await api("/api/tapo/history?range=" + encodeURIComponent(tapoRange));
            const labels = data.map(item => clockLabel(item.timestamp, tapoRange === "7d"));
            const values = data.map(item => item.current_power_w);
            if (!tapoChart) {
                const options = baseOptions(value => value + " W");
                options.scales.y.beginAtZero = true;
                tapoChart = new Chart($("#tapo-power-chart").getContext("2d"), {
                    type: "line",
                    data: {
                        labels,
                        datasets: [{
                            label: "Power draw (W)", data: values, borderColor: "#3ddc97", fill: true, tension: .3, spanGaps: true,
                            pointRadius: 0, pointHoverRadius: 4, borderWidth: 2,
                            backgroundColor: context => {
                                const { ctx, chartArea } = context.chart;
                                if (!chartArea) return "rgba(61,220,151,.15)";
                                const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
                                gradient.addColorStop(0, "rgba(61,220,151,.30)");
                                gradient.addColorStop(1, "rgba(61,220,151,0)");
                                return gradient;
                            }
                        }]
                    },
                    options
                });
            } else {
                tapoChart.data.labels = labels;
                tapoChart.data.datasets[0].data = values;
                tapoChart.update("none");
            }
            $("#tapo-power-chart").parentElement.toggleAttribute("data-empty", !data.length);
        } catch (error) { console.error("Unable to load Tapo energy history:", error); }
    }

    window.addEventListener("viewchange", event => {
        if (event.detail.view !== "insights") return;
        requestAnimationFrame(() => { temperatureChart?.resize(); tapoChart?.resize(); });
    });

    /* ───────── system health ───────── */
    function setMeter(id, value) {
        const fill = $("#" + id + "-fill");
        if (!fill) return;
        fill.style.width = clamp(Number(value) || 0) + "%";
        fill.parentElement.dataset.tone = value >= 95 ? "bad" : value >= 85 ? "warn" : "";
    }

    async function loadSystem() {
        try {
            const data = await api("/api/system");
            const pct = value => value == null ? "--" : Number(value).toFixed(0) + "%";
            $("#cpu").textContent = pct(data.cpu_percent);
            $("#memory").textContent = pct(data.memory_percent);
            $("#disk").textContent = pct(data.disk_percent);
            $("#pi-temp").textContent = data.temperature == null ? "--" : Number(data.temperature).toFixed(1) + "°C";
            $("#uptime").textContent = uptime(data.uptime_seconds);
            setMeter("cpu", data.cpu_percent);
            setMeter("memory", data.memory_percent);
            setMeter("disk", data.disk_percent);

            const metrics = [data.cpu_percent, data.memory_percent, data.disk_percent].filter(value => value != null);
            const health = $("#system-health");
            health.classList.remove("online", "busy", "offline");
            if (!metrics.length) health.textContent = "Limited data";
            else if (metrics.some(value => value >= 90) || (data.temperature != null && data.temperature >= 80)) {
                health.textContent = "Under load";
                health.classList.add("busy");
            } else {
                health.textContent = "Healthy";
                health.classList.add("online");
            }
        } catch (error) {
            $("#system-health").textContent = "Unavailable";
            console.error(error);
        }
    }

    /* ───────── bootstrap ───────── */
    const socket = typeof io === "function" ? io() : null;
    if (socket) {
        socket.on("connect", () => { socketLive = true; });
        socket.on("disconnect", () => { socketLive = false; });
        socket.on("connect_error", () => { socketLive = false; });
        socket.on("status", updateDashboard);
    }

    function every(milliseconds, task, whenHidden = false) {
        setInterval(() => { if (whenHidden || !document.hidden) task(); }, milliseconds);
    }

    loadStatus();
    loadSettings();
    loadEvents();
    loadPrintHistory();
    loadPrintSummary();
    loadTemperatureChart();
    loadTapoHistory();
    loadSystem();

    every(4000, () => { if (!socketLive) loadStatus(); }, true);
    every(10000, loadEvents);
    every(30000, loadPrintHistory);
    every(60000, loadPrintSummary);
    every(30000, loadTemperatureChart);
    every(60000, loadTapoHistory);
    every(10000, loadSystem);

    document.addEventListener("visibilitychange", () => {
        if (document.hidden) return;
        loadStatus(); loadEvents(); loadTemperatureChart(); loadTapoHistory(); loadSystem();
    });
})();
