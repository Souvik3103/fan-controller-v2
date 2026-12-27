(() => {
    const el = id => document.getElementById(id);
    let data = null, initialized = false, galleryKey = "", materialDirty = false;
    const form = el("workshop-settings");
    const bools = new Set(["auto_timelapse", "monitor_enabled", "auto_pause", "auto_shutdown", "notifications"]);
    const message = (text, error = false) => {
        el("workshop-message").textContent = text;
        el("workshop-message").classList.toggle("error", error);
    };
    async function api(path, options = {}) {
        const response = await fetch("/api/workshop" + path, options);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Request failed");
        return result;
    }
    const post = (path, body) => api(path, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
    function node(tag, text, cls) {
        const n = document.createElement(tag);
        if (text !== undefined) n.textContent = text;
        if (cls) n.className = cls;
        return n;
    }
    function money(value, currency) { return Number(value || 0).toFixed(2) + " " + currency; }
    function row(parent, text) { parent.append(node("div", text, "workshop-row")); }
    function fillSettings(settings) {
        for (const [key, value] of Object.entries(settings)) {
            const field = form.elements.namedItem(key);
            if (!field) continue;
            if (bools.has(key)) field.checked = value;
            else field.value = value;
        }
    }
    function gallery(items) {
        const key = JSON.stringify(items);
        if (key === galleryKey) return;
        galleryKey = key;
        const root = el("workshop-gallery");
        root.replaceChildren();
        if (!items.length) { row(root, "No saved recordings or anomaly images yet."); return; }
        for (const item of items) {
            const card = node("article", undefined, "gallery-item");
            const media = node(item.kind === "timelapse" ? "video" : "img");
            media.src = "/api/workshop/media/" + item.id;
            if (item.kind === "timelapse") { media.controls = true; media.preload = "none"; }
            else { media.alt = "Saved anomaly image"; media.loading = "lazy"; }
            card.append(media, node("p", (item.kind === "timelapse" ? "Timelapse" : "Anomaly") + " · " +
                (item.job_name || "Unknown print") + " · " + new Date(item.created * 1000).toLocaleString()));
            const actions = node("div", undefined, "gallery-actions");
            const link = node("a", "Download");
            link.href = "/api/workshop/media/" + item.id + "?download=1";
            const del = node("button", "Delete", "button button-quiet");
            del.onclick = async () => {
                if (!confirm("Permanently delete this saved media?")) return;
                try { await api("/media/" + item.id, {method: "DELETE"}); await refresh(); message("Media deleted."); }
                catch (error) { message(error.message, true); }
            };
            actions.append(link, del);
            card.append(actions);
            root.append(card);
        }
    }
    function materialRow(spoolId = "", grams = "") {
        const r = node("div", undefined, "material-row");
        const select = node("select");
        select.setAttribute("aria-label", "Spool");
        select.append(new Option("Choose spool", ""));
        for (const spool of data.spools) select.append(new Option(spool.name + " · " + spool.material, spool.id));
        select.value = String(spoolId);
        const weight = node("input");
        weight.type = "number"; weight.min = "0.1"; weight.step = "0.1"; weight.placeholder = "Grams";
        weight.value = grams; weight.setAttribute("aria-label", "Filament grams");
        const remove = node("button", "Remove", "button button-quiet");
        remove.type = "button"; remove.onclick = () => { r.remove(); materialDirty = true; };
        r.append(select, weight, remove);
        el("material-rows").append(r);
    }
    function fillMaterials() {
        const root = el("material-rows"); root.replaceChildren();
        const job = data.jobs.find(j => String(j.id) === el("material-job").value);
        if (job && job.materials.length) job.materials.forEach(m => materialRow(m.spool_id, m.grams));
        else materialRow();
    }
    function inventory() {
        const select = el("material-job"), old = select.value;
        select.replaceChildren(...data.jobs.map(j => new Option(j.name + " · " + j.state + " #" + j.id, j.id)));
        if ([...select.options].some(o => o.value === old)) select.value = old;
        fillMaterials();
        const spools = el("spool-list"); spools.replaceChildren();
        if (!data.spools.length) row(spools, "No spools added.");
        data.spools.forEach(s => row(spools, s.name + " · " + s.material + " · " + s.remaining_g.toFixed(1) + " g remaining"));
        const costs = el("workshop-costs"); costs.replaceChildren();
        if (!data.jobs.length) row(costs, "No tracked jobs yet.");
        data.jobs.forEach(j => row(costs, j.name + " · " + j.state + " · " + money(j.total_cost, j.currency) +
            " · " + j.energy_kwh.toFixed(3) + " kWh" + (j.energy_coverage < 0.8 ? " · partial energy data" : "") +
            (j.rate ? "" : " · rate unset") + (j.material_grams ? "" : " · filament unallocated")));
        const months = el("workshop-months"); months.replaceChildren();
        if (!data.months.length) row(months, "No monthly totals yet.");
        data.months.forEach(m => row(months, m.month + " · " + money(m.electricity_cost + m.material_cost, m.currency)));
    }
    async function refresh(force = false) {
        const next = await api("");
        data = next;
        const status = data.status;
        el("workshop-status").textContent = status.camera;
        el("workshop-power-status").textContent = status.power_state +
            (status.shutdown_at ? " · scheduled " + new Date(status.shutdown_at * 1000).toLocaleTimeString() : "");
        el("workshop-telegram-status").textContent = status.telegram_configured
            ? "Configured · " + status.notification_result : "Telegram not configured";
        el("workshop-test").disabled = !status.telegram_configured;
        gallery(data.media);
        if (!initialized) fillSettings(data.settings);
        if (!materialDirty) inventory();
        initialized = true;
    }
    form.onsubmit = async event => {
        event.preventDefault();
        const values = {};
        for (const field of form.elements) {
            if (!field.name) continue;
            values[field.name] = bools.has(field.name) ? field.checked :
                field.tagName === "SELECT" ? field.value : Number(field.value);
        }
        if ((values.auto_pause || values.auto_shutdown) &&
            !confirm("Enable the selected automatic printer actions? Scene alerts can be false positives.")) return;
        try { await post("/settings", values); message("Automation settings saved."); await refresh(); }
        catch (error) { message(error.message, true); }
    };
    el("spool-form").onsubmit = async event => {
        event.preventDefault();
        try {
            await post("/spools", Object.fromEntries(new FormData(event.target)));
            event.target.reset(); await refresh(true); message("Spool added.");
        } catch (error) { message(error.message, true); }
    };
    el("material-job").onchange = () => { materialDirty = false; fillMaterials(); };
    el("material-form").addEventListener("input", () => { materialDirty = true; });
    el("material-form").addEventListener("change", () => { materialDirty = true; });
    el("material-add").onclick = () => { if (data) { materialRow(); materialDirty = true; } };
    el("material-form").onsubmit = async event => {
        event.preventDefault();
        const job = el("material-job").value;
        if (!job) { message("Choose a print job first.", true); return; }
        const allocations = [...el("material-rows").children].map(r => ({
            spool_id: r.querySelector("select").value, grams: r.querySelector("input").value
        })).filter(a => a.spool_id || a.grams);
        try { await post("/jobs/" + job + "/materials", {allocations}); materialDirty = false; await refresh(true); message("Allocation saved."); }
        catch (error) { message(error.message, true); }
    };
    el("gcode-estimate").onclick = async () => {
        const file = el("gcode-file").files[0];
        if (!file) { message("Choose a sliced .gcode file.", true); return; }
        const body = new FormData(); body.append("file", file);
        try {
            const result = await api("/gcode-estimate", {method: "POST", body});
            el("material-rows").replaceChildren();
            result.grams.filter(g => g > 0).forEach(g => materialRow("", g));
            materialDirty = true;
            message("Estimates loaded. Select the matching spool for each row and save.");
        } catch (error) { message(error.message, true); }
    };
    el("gallery-refresh").onclick = () => refresh().catch(error => message(error.message, true));
    el("workshop-power-on").onclick = async () => {
        try { await post("/power-on", {}); message("Power on requested. Waiting for printer."); await refresh(); }
        catch (error) { message(error.message, true); }
    };
    el("workshop-test").onclick = async () => {
        try { await post("/notification-test", {}); message("Test notification queued."); await refresh(); }
        catch (error) { message(error.message, true); }
    };
    refresh().catch(error => message(error.message, true));
    setInterval(() => refresh().catch(() => {}), 30000);
})();
