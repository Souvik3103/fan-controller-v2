/* Workshop: gallery, filament & costs, maintenance, analytics, automation settings. */
(() => {
    "use strict";

    const { $, $$, toast, formatDuration, withBusy } = window.UI;
    const confirmDialog = window.UI.confirm;

    const form = $("#workshop-settings");
    const BOOLS = new Set(["auto_timelapse", "monitor_enabled", "auto_pause", "auto_shutdown", "notifications", "camera_mirror", "camera_flip"]);
    const ICON = {
        play: "M6 4v16l13-8z",
        trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
        image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9h.01"
    };
    const AUTO_WARNINGS = {
        auto_pause: "Automatic pause can interrupt a good print whenever the scene watcher raises a false positive.",
        auto_shutdown: "The printer outlet will be switched off after successful prints once the nozzle has cooled."
    };

    let data = null, initialized = false;
    let galleryFilter = "all", galleryKey = "", amsNote = "";
    let materialDirty = false, openItem = null;

    /* ───────── helpers ───────── */
    function h(tag, attrs = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(attrs)) {
            if (value == null || value === false) continue;
            if (key === "class") node.className = value;
            else if (key === "dataset") Object.assign(node.dataset, value);
            else if (key.startsWith("on")) node[key] = value;
            else node.setAttribute(key, value === true ? "" : value);
        }
        node.append(...children.flat().filter(child => child != null && child !== false));
        return node;
    }

    function icon(path) {
        const template = document.createElement("template");
        template.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" ' +
            'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + path + '"/></svg>';
        return template.content.firstChild;
    }

    function money(value, currency) {
        try {
            return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 2 }).format(Number(value || 0));
        } catch (_) { return Number(value || 0).toFixed(2) + " " + currency; }
    }

    const when = seconds => new Date(seconds * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const empty = (title, text) => h("div", { class: "empty" }, h("strong", {}, title), h("span", {}, text));
    const jobName = id => (data.jobs.find(job => job.id === id) || {}).name || "Unknown print";

    async function api(path, options = {}) {
        const response = await fetch("/api/workshop" + path, options);
        let result = {};
        try { result = await response.json(); } catch (_) { /* empty body */ }
        if (!response.ok) throw new Error(result.error || "Request failed");
        return result;
    }
    const post = (path, body) => api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const fail = error => toast(error.message, { kind: "danger", title: "Workshop" });

    /* ───────── settings ───────── */
    function fillSettings(settings) {
        for (const [key, value] of Object.entries(settings)) {
            const field = form.elements.namedItem(key);
            if (!field) continue;
            if (BOOLS.has(key)) field.checked = !!value;
            else field.value = value;
        }
        applyCameraPreset(settings);
    }

    function applyCameraPreset(settings) {
        const video = $("#printer-camera");
        if (!video) return;
        video.style.filter = "brightness(" + (settings.camera_brightness || 100) + "%) contrast(" + (settings.camera_contrast || 100) + "%)";
        video.style.transform = "scale(" + (settings.camera_mirror ? -1 : 1) + ", " + (settings.camera_flip ? -1 : 1) + ")";
    }

    /* ───────── status cards ───────── */
    function renderStatus() {
        const status = data.status;
        const pill = $("#workshop-status");
        pill.textContent = status.camera;
        pill.classList.remove("online", "busy", "offline");
        if (/recording|monitoring/i.test(status.camera)) pill.classList.add("online");
        else if (/unavailable|install|limit/i.test(status.camera)) pill.classList.add("busy");

        $("#workshop-power-status").textContent = status.power_state +
            (status.shutdown_at ? " · scheduled " + new Date(status.shutdown_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
        $("#workshop-telegram-status").textContent = status.telegram_configured
            ? "Telegram · " + status.notification_result : "Telegram not configured · add credentials to .env";
        $("#workshop-test").disabled = !status.telegram_configured;
    }

    /* ───────── gallery ───────── */
    function renderGallery() {
        const items = data.media.filter(item => galleryFilter === "all" || item.kind === galleryFilter);
        const key = JSON.stringify([items, galleryFilter, data.jobs.map(job => job.name)]);
        const badge = $("#count-gallery");
        badge.hidden = !data.media.length;
        badge.textContent = data.media.length;
        if (key === galleryKey) return;
        galleryKey = key;

        const root = $("#workshop-gallery");
        root.replaceChildren();
        if (!items.length) {
            root.append(empty(galleryFilter === "all" ? "No saved media yet" : "Nothing in this filter",
                "Timelapses and anomaly snapshots are saved here automatically during prints."));
            return;
        }
        for (const item of items) {
            const isVideo = item.kind === "timelapse";
            const thumb = h("span", { class: "media-thumb" + (isVideo ? " video" : "") },
                isVideo ? h("span", { class: "play-badge" }, icon(ICON.play))
                    : h("img", { src: "/api/workshop/media/" + item.id, alt: "", loading: "lazy" }),
                h("span", { class: "media-kind" + (isVideo ? "" : " anomaly") }, isVideo ? "Timelapse" : "Anomaly"));
            const tile = h("button", { class: "media-tile", type: "button", "aria-label": (isVideo ? "Play timelapse of " : "View anomaly from ") + jobName(item.job_id) },
                thumb,
                h("span", { class: "media-info" }, h("strong", {}, jobName(item.job_id)),
                    h("span", {}, when(item.created) + (item.note ? " · " + item.note : ""))));
            tile.onclick = () => openMedia(item);
            root.append(tile);
        }
    }

    function openMedia(item) {
        openItem = item;
        const dialog = $("#media-dialog");
        const isVideo = item.kind === "timelapse";
        const url = "/api/workshop/media/" + item.id;
        $("#media-title").textContent = (isVideo ? "Timelapse · " : "Anomaly · ") + jobName(item.job_id);
        $("#media-meta").textContent = when(item.created) + (item.note ? " · " + item.note : "");
        $("#media-download").href = url + "?download=1";
        $("#media-stage").replaceChildren(isVideo
            ? h("video", { src: url, controls: true, playsinline: true, preload: "metadata", autoplay: true })
            : h("img", { src: url, alt: "Saved anomaly snapshot" }));
        if (!dialog.open) dialog.showModal();
    }

    function closeMedia() {
        const dialog = $("#media-dialog");
        if (dialog.open) dialog.close();
    }

    $("#media-dialog").addEventListener("close", () => { $("#media-stage").replaceChildren(); openItem = null; });
    $("#media-dialog").addEventListener("click", event => { if (event.target === $("#media-dialog")) closeMedia(); });
    $("#media-close").onclick = closeMedia;
    $("#media-delete").onclick = async () => {
        if (!openItem) return;
        const item = openItem;
        const ok = await confirmDialog({
            title: "Delete this media?", message: "The file will be permanently removed from the controller.",
            confirmLabel: "Delete", tone: "danger"
        });
        if (!ok) return;
        try {
            await api("/media/" + item.id, { method: "DELETE" });
            closeMedia();
            await refresh();
            toast("Media deleted.", { kind: "success" });
        } catch (error) { fail(error); }
    };

    /* ───────── spools & allocation ───────── */
    function renderSpools() {
        const root = $("#spool-list");
        root.replaceChildren();
        if (!data.spools.length) root.append(empty("No spools yet", "Add a spool to track remaining filament and cost."));
        for (const spool of data.spools) {
            const share = spool.initial_g ? spool.remaining_g / spool.initial_g * 100 : 0;
            const meter = h("div", { class: "meter", dataset: { tone: share < 15 ? "bad" : share < 30 ? "warn" : "" } },
                h("i", { style: "width:" + Math.max(0, Math.min(100, share)) + "%" }));
            root.append(h("div", { class: "spool-card", style: "--spool:" + (/^#[0-9a-f]{3,8}$/i.test(spool.color) ? spool.color : "#8b96a1") },
                h("span", { class: "spool-swatch", "aria-hidden": "true" }),
                h("div", { class: "spool-top" }, h("strong", {}, spool.name), h("span", { class: "tag" }, spool.material),
                    spool.ams_slot ? h("span", { class: "tag accent" }, "AMS slot " + spool.ams_slot) : null),
                meter,
                h("p", {}, Math.round(spool.remaining_g) + " g left of " + Math.round(spool.initial_g) + " g · " + money(spool.price, spool.currency))));
        }
        const slots = data.ams_slots || [];
        $("#ams-sync-result").textContent = amsNote || (slots.length
            ? "Printer reports: " + slots.map(slot => "slot " + slot.slot + (slot.material ? " " + slot.material : "")).join(", ") + "."
            : "No AMS slots reported by the printer right now.");
    }

    function materialRow(spoolId = "", grams = "") {
        const select = h("select", { "aria-label": "Spool" }, new Option("Choose spool", ""));
        for (const spool of data.spools) select.append(new Option(spool.name + " · " + spool.material, spool.id));
        select.value = String(spoolId);
        const weight = h("input", { type: "number", min: "0.1", step: "0.1", inputmode: "decimal", placeholder: "Grams", "aria-label": "Filament grams", value: grams });
        const remove = h("button", { class: "button button-ghost", type: "button", "aria-label": "Remove row" }, "Remove");
        const row = h("div", { class: "material-row" }, select, weight, remove);
        remove.onclick = () => { row.remove(); materialDirty = true; };
        $("#material-rows").append(row);
    }

    function fillMaterials() {
        $("#material-rows").replaceChildren();
        const job = data.jobs.find(item => String(item.id) === $("#material-job").value);
        if (job && job.materials.length) job.materials.forEach(item => materialRow(item.spool_id, item.grams));
        else materialRow();
    }

    function renderJobs() {
        const select = $("#material-job"), previous = select.value;
        select.replaceChildren(...data.jobs.map(job => new Option(job.name + " · " + job.state + " #" + job.id, job.id)));
        if ([...select.options].some(option => option.value === previous)) select.value = previous;
        fillMaterials();

        const costs = $("#workshop-costs");
        costs.replaceChildren();
        if (!data.jobs.length) {
            costs.append(empty("No tracked jobs yet", "Costs appear here once the controller sees a print start."));
        } else {
            const head = h("tr", {}, ...["Print", "Result", "Energy", "Electricity", "Filament", "Total"].map((label, index) =>
                h("th", { class: index > 1 ? "num" : "", scope: "col" }, label)));
            const rows = data.jobs.map(job => {
                const notes = [];
                if (job.energy_coverage < 0.8) notes.push("partial energy data");
                if (!job.rate) notes.push("rate unset");
                return h("tr", {},
                    h("td", { class: "job-name" }, job.name, notes.length ? h("small", {}, notes.join(" · ")) : null),
                    h("td", { "data-label": "Result" }, h("span", { class: "result-badge", dataset: { result: job.state } }, job.state)),
                    h("td", { class: "num", "data-label": "Energy" }, job.energy_kwh.toFixed(3) + " kWh"),
                    h("td", { class: "num", "data-label": "Electricity" }, money(job.electricity_cost, job.currency)),
                    h("td", { class: "num", "data-label": "Filament" }, job.material_grams ? money(job.material_cost, job.currency) : "unallocated"),
                    h("td", { class: "num total", "data-label": "Total" }, money(job.total_cost, job.currency)));
            });
            costs.append(h("table", { class: "data-table" }, h("thead", {}, head), h("tbody", {}, ...rows)));
        }

        const months = $("#workshop-months");
        months.replaceChildren();
        if (!data.months.length) { months.append(empty("No monthly totals yet", "Spending is summed per month once jobs finish.")); return; }
        const peak = Math.max(...data.months.map(month => month.electricity_cost + month.material_cost), 0.01);
        for (const month of data.months) {
            const total = month.electricity_cost + month.material_cost;
            months.append(h("div", { class: "bar-line" }, h("span", { class: "label" }, month.month),
                h("div", { class: "meter" }, h("i", { style: "width:" + (total / peak * 100) + "%" })),
                h("span", { class: "value" }, money(total, month.currency))));
        }
    }

    /* ───────── maintenance ───────── */
    function renderMaintenance() {
        const root = $("#maintenance-list");
        const due = data.maintenance.filter(item => item.due).length;
        const badge = $("#count-maintenance");
        badge.hidden = !due;
        badge.textContent = due;
        $('.nav-link[data-view="workshop"]').toggleAttribute("data-alert", due > 0);
        if (root.contains(document.activeElement)) return;
        root.replaceChildren();
        if (!data.maintenance.length) { root.append(empty("No maintenance items", "Reminders will appear here.")); return; }

        for (const item of data.maintenance) {
            const used = Math.max(0, item.due_hours - item.remaining_hours);
            const share = Math.min(100, used / item.due_hours * 100);
            const status = item.due ? "due" : item.remaining_hours / item.due_hours <= 0.1 ? "soon" : "ok";
            const interval = h("input", { type: "number", min: "1", max: "100000", step: "1", inputmode: "numeric", value: item.due_hours });
            interval.onchange = async () => {
                try { await post("/maintenance/" + item.id, { due_hours: interval.value }); await refresh(); toast("Interval updated.", { kind: "success" }); }
                catch (error) { fail(error); await refresh(); }
            };
            const done = h("button", { class: "button button-soft", type: "button" }, "Mark done");
            done.onclick = () => withBusy(done, async () => {
                try { await api("/maintenance/" + item.id + "/complete", { method: "POST" }); await refresh(); toast(item.name, { kind: "success", title: "Maintenance logged" }); }
                catch (error) { fail(error); }
            });
            root.append(h("article", { class: "maintenance-card", dataset: { status } },
                h("div", { class: "maintenance-top" }, h("strong", {}, item.name),
                    h("span", { class: "status-chip", dataset: { status } }, status === "due" ? "Due now" : status === "soon" ? "Due soon" : "On track")),
                h("div", { class: "meter", dataset: { tone: status === "due" ? "bad" : status === "soon" ? "warn" : "" } }, h("i", { style: "width:" + share + "%" })),
                h("p", {}, used.toFixed(1) + " of " + item.due_hours.toFixed(0) + " print hours · " + item.remaining_hours.toFixed(1) + " h left"),
                h("div", { class: "maintenance-foot" },
                    h("label", { class: "field" }, h("span", {}, "Interval (hours)"), interval), done)));
        }
    }

    /* ───────── analytics ───────── */
    function renderAnalytics() {
        const { totals, daily, failures, longest } = data.analytics;
        const tiles = $("#analytics-totals");
        tiles.replaceChildren();
        const rate = totals.jobs ? Math.round((totals.completed || 0) / totals.jobs * 100) + "% success" : "No jobs yet";
        [["Tracked jobs", totals.jobs || 0, rate], ["Completed", totals.completed || 0, ""], ["Failed", totals.failed || 0, ""],
            ["Energy used", Number(totals.energy_kwh || 0).toFixed(3) + " kWh", ""]].forEach(([label, value, note]) =>
            tiles.append(h("div", { class: "tile" }, h("span", {}, label), h("strong", {}, String(value)), note ? h("small", {}, note) : null)));

        const dayRoot = $("#analytics-daily");
        dayRoot.replaceChildren();
        if (!daily.length) dayRoot.append(empty("No daily usage yet", "Bars appear after your first tracked print."));
        else {
            const days = [...daily].reverse();
            const peak = Math.max(...days.map(day => day.jobs), 1);
            const bars = h("div", { class: "day-bars", role: "img", "aria-label": "Jobs per day over the last 30 days" });
            for (const day of days) {
                const other = Math.max(0, day.jobs - (day.completed || 0) - (day.failed || 0));
                const seg = (cls, count) => count ? h("i", { class: cls, style: "height:" + (count / peak * 100) + "%" }) : null;
                bars.append(h("div", { class: "day", title: day.day + " · " + day.jobs + " job(s) · " + Number(day.energy_kwh || 0).toFixed(3) + " kWh" },
                    h("div", { class: "col" }, seg("ok", day.completed || 0), seg("bad", day.failed || 0), seg("other", other)),
                    h("span", { class: "day-label" }, day.day.slice(8))));
            }
            dayRoot.append(bars, h("div", { class: "legend-row" },
                h("span", {}, h("i", { style: "background:var(--accent)" }), "Completed"),
                h("span", {}, h("i", { style: "background:var(--danger)" }), "Failed"),
                h("span", {}, h("i", { style: "background:rgba(255,255,255,.25)" }), "Other")));
        }

        const failRoot = $("#analytics-failures");
        failRoot.replaceChildren();
        if (!failures.length) failRoot.append(empty("All clear", "No failed, cancelled or interrupted jobs."));
        const failPeak = Math.max(...failures.map(item => item.count), 1);
        failures.forEach(item => failRoot.append(h("div", { class: "bar-line" }, h("span", { class: "label" }, item.state.charAt(0) + item.state.slice(1).toLowerCase()),
            h("div", { class: "meter", dataset: { kind: item.state } }, h("i", { style: "width:" + (item.count / failPeak * 100) + "%" })),
            h("span", { class: "value" }, String(item.count)))));

        const longRoot = $("#analytics-longest");
        longRoot.replaceChildren();
        if (!longest.length) longRoot.append(empty("No durations yet", "Longest prints will be ranked here."));
        const longPeak = Math.max(...longest.map(item => item.seconds || 0), 1);
        longest.forEach(item => longRoot.append(h("div", { class: "bar-line" }, h("span", { class: "label" }, item.name),
            h("div", { class: "meter" }, h("i", { style: "width:" + ((item.seconds || 0) / longPeak * 100) + "%" })),
            h("span", { class: "value" }, formatDuration(item.seconds)))));
    }

    /* ───────── refresh ───────── */
    async function refresh() {
        data = await api("");
        renderStatus();
        renderGallery();
        renderSpools();
        if (!materialDirty) renderJobs();
        else { /* keep the in-progress allocation form untouched */ }
        renderMaintenance();
        renderAnalytics();
        if (!initialized) fillSettings(data.settings);
        else applyCameraPreset(data.settings);
        initialized = true;
    }

    /* ───────── events ───────── */
    document.addEventListener("click", event => {
        const chip = event.target.closest('[data-action="gallery-filter"]');
        if (!chip) return;
        galleryFilter = chip.dataset.kind;
        $$('[data-action="gallery-filter"]').forEach(button => {
            const on = button === chip;
            button.classList.toggle("active", on);
            button.setAttribute("aria-pressed", String(on));
        });
        if (data) renderGallery();
    });

    form.onsubmit = async event => {
        event.preventDefault();
        const values = {};
        for (const field of form.elements) {
            if (!field.name) continue;
            values[field.name] = BOOLS.has(field.name) ? field.checked : field.tagName === "SELECT" ? field.value : Number(field.value);
        }
        const enabling = Object.keys(AUTO_WARNINGS).filter(key => values[key] && !(data && data.settings[key]));
        if (enabling.length) {
            const ok = await confirmDialog({
                title: "Enable automatic actions?", confirmLabel: "Enable",
                message: enabling.map(key => AUTO_WARNINGS[key]).join(" ")
            });
            if (!ok) return;
        }
        const button = form.querySelector('[type="submit"]');
        await withBusy(button, async () => {
            try {
                const saved = await post("/settings", values);
                fillSettings(saved);
                await refresh();
                toast("Workshop settings saved.", { kind: "success", title: "Saved" });
            } catch (error) { fail(error); }
        });
    };

    $("#spool-form").onsubmit = async event => {
        event.preventDefault();
        try {
            await post("/spools", Object.fromEntries(new FormData(event.target)));
            event.target.reset();
            await refresh();
            toast("Spool added to your inventory.", { kind: "success" });
        } catch (error) { fail(error); }
    };

    $("#ams-sync").onclick = event => withBusy(event.currentTarget, async () => {
        try {
            const result = await api("/ams-sync", { method: "POST" });
            amsNote = result.matched.length
                ? result.matched.length + " AMS slot(s) matched to inventoried spools."
                : "No unique AMS matches. Add spools whose material and colour match the loaded filament, then retry.";
            await refresh();
        } catch (error) { fail(error); }
    });

    $("#material-job").onchange = () => { materialDirty = false; fillMaterials(); };
    $("#material-form").addEventListener("input", () => { materialDirty = true; });
    $("#material-form").addEventListener("change", () => { materialDirty = true; });
    $("#material-add").onclick = () => { if (data) { materialRow(); materialDirty = true; } };
    $("#material-form").onsubmit = async event => {
        event.preventDefault();
        const job = $("#material-job").value;
        if (!job) { toast("Choose a print job first.", { kind: "warn" }); return; }
        const allocations = $$("#material-rows .material-row").map(row => ({
            spool_id: row.querySelector("select").value, grams: row.querySelector("input").value
        })).filter(item => item.spool_id || item.grams);
        try {
            await post("/jobs/" + job + "/materials", { allocations });
            materialDirty = false;
            await refresh();
            toast("Filament allocation saved.", { kind: "success" });
        } catch (error) { fail(error); }
    };

    $("#gcode-estimate").onclick = event => withBusy(event.currentTarget, async () => {
        const file = $("#gcode-file").files[0];
        if (!file) { toast("Choose a sliced .gcode file.", { kind: "warn" }); return; }
        const body = new FormData();
        body.append("file", file);
        try {
            const result = await api("/gcode-estimate", { method: "POST", body });
            $("#material-rows").replaceChildren();
            result.grams.filter(grams => grams > 0).forEach(grams => materialRow("", grams));
            materialDirty = true;
            toast("Select the matching spool for each row, then save.", { title: "Estimates loaded" });
        } catch (error) { fail(error); }
    });

    $("#gallery-refresh").onclick = event => withBusy(event.currentTarget, () => refresh().catch(fail));
    $("#media-prune").onclick = async event => {
        const button = event.currentTarget;
        const config = data ? data.settings : {};
        const ok = await confirmDialog({
            title: "Prune old media?", confirmLabel: "Delete old media", tone: "danger",
            message: "Recordings older than " + (config.media_retention_days ?? 30) + " days, and the oldest files beyond the " +
                (config.media_max_gb ?? 2) + " GB limit, will be permanently deleted."
        });
        if (!ok) return;
        await withBusy(button, async () => {
            try {
                const result = await api("/media/prune", { method: "POST" });
                await refresh();
                toast(result.deleted + " item(s) removed.", { kind: "success", title: "Media pruned" });
            } catch (error) { fail(error); }
        });
    };

    $("#workshop-power-on").onclick = event => withBusy(event.currentTarget, async () => {
        try { await post("/power-on", {}); toast("Waiting for the printer to connect.", { title: "Power on requested" }); await refresh(); }
        catch (error) { fail(error); }
    });
    $("#workshop-test").onclick = event => withBusy(event.currentTarget, async () => {
        try { await post("/notification-test", {}); toast("A test message was queued for Telegram.", { kind: "success", title: "Test sent" }); await refresh(); }
        catch (error) { fail(error); }
    });

    refresh().catch(error => console.error(error));
    setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 30000);
    window.addEventListener("viewchange", event => { if (event.detail.view === "workshop" && initialized) refresh().catch(() => {}); });
})();
