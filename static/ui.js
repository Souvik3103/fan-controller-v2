/* Shared UI kernel: router, toasts, confirm dialog, tabs, small helpers. */
(() => {
    "use strict";

    const $ = (selector, root = document) => root.querySelector(selector);
    const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

    function escapeHtml(value) {
        return String(value ?? "")
            .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;").replaceAll("'", "&#039;");
    }

    function timeAgo(seconds) {
        const age = Math.max(0, Math.floor(Date.now() / 1000 - Number(seconds)));
        if (age < 10) return "just now";
        if (age < 60) return age + "s ago";
        if (age < 3600) return Math.floor(age / 60) + "m ago";
        if (age < 86400) return Math.floor(age / 3600) + "h ago";
        return Math.floor(age / 86400) + "d ago";
    }

    function formatDuration(seconds) {
        if (seconds == null || Number.isNaN(Number(seconds))) return "--";
        const total = Math.max(0, Math.round(Number(seconds)));
        const hours = Math.floor(total / 3600), minutes = Math.floor((total % 3600) / 60);
        if (hours) return hours + "h " + String(minutes).padStart(2, "0") + "m";
        if (minutes) return minutes + "m";
        return total + "s";
    }

    async function withBusy(button, task) {
        if (button && button.getAttribute("aria-busy") === "true") return undefined;
        if (button) button.setAttribute("aria-busy", "true");
        try { return await task(); }
        finally { if (button) button.removeAttribute("aria-busy"); }
    }

    /* ───────── toasts ───────── */
    const TOAST_ICONS = {
        success: "M5 12.5l4.5 4.5L19 7.5",
        danger: "M12 4l9 16H3zM12 10v4M12 17h.01",
        warn: "M12 4l9 16H3zM12 10v4M12 17h.01",
        info: "M12 11v5M12 8h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0"
    };
    const svg = path => '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" ' +
        'stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="' + path + '"/></svg>';

    function dismissToast(node) {
        if (!node.isConnected || node.classList.contains("leaving")) return;
        node.classList.add("leaving");
        setTimeout(() => node.remove(), 200);
    }

    function toast(message, options = {}) {
        const root = $("#toasts");
        if (!root) return;
        const kind = options.kind || "info";
        const duration = options.duration ?? (kind === "danger" ? 0 : 5200);
        const key = (options.title || "") + "|" + message;
        const existing = $$(".toast", root).find(node => node.dataset.key === key && !node.classList.contains("leaving"));
        if (existing) dismissToast(existing);

        const node = document.createElement("div");
        node.className = "toast";
        node.dataset.kind = kind;
        node.dataset.key = key;
        node.setAttribute("role", kind === "danger" ? "alert" : "status");
        node.innerHTML = svg(TOAST_ICONS[kind] || TOAST_ICONS.info);
        if (options.title) {
            const title = document.createElement("div");
            title.className = "toast-title";
            title.textContent = options.title;
            node.append(title);
        }
        if (message) {
            const body = document.createElement("div");
            body.className = "toast-body";
            body.textContent = message;
            node.append(body);
        }
        const close = document.createElement("button");
        close.type = "button";
        close.className = "icon-btn";
        close.setAttribute("aria-label", "Dismiss notification");
        close.innerHTML = svg("M6 6l12 12M18 6 6 18");
        close.onclick = () => dismissToast(node);
        node.append(close);

        root.append(node);
        $$(".toast:not(.leaving)", root).slice(0, -4).forEach(dismissToast);
        if (duration > 0) setTimeout(() => dismissToast(node), duration);
    }

    /* ───────── confirm dialog ───────── */
    function confirmDialog({ title = "Are you sure?", message = "", confirmLabel = "Confirm",
        cancelLabel = "Cancel", tone = "default", requireText = "", prompt = "" } = {}) {
        const dialog = $("#confirm-dialog");
        if (!dialog || typeof dialog.showModal !== "function") {
            if (requireText) return Promise.resolve(window.prompt(message + "\nType " + requireText + " to continue.") === requireText);
            return Promise.resolve(window.confirm(message || title));
        }
        if (dialog.open) return Promise.resolve(false);

        const ok = $("#confirm-ok"), cancel = $("#confirm-cancel"), field = $("#confirm-field"), input = $("#confirm-input");
        $("#confirm-title").textContent = title;
        $("#confirm-message").textContent = message;
        ok.textContent = confirmLabel;
        cancel.textContent = cancelLabel;
        ok.className = "button " + (tone === "danger" ? "button-danger" : "button-primary");
        field.hidden = !requireText;
        input.value = "";
        ok.disabled = !!requireText;
        if (requireText) $("#confirm-prompt").textContent = prompt || "Type " + requireText + " to continue";

        return new Promise(resolve => {
            const matches = () => input.value.trim() === requireText;
            const onInput = () => { ok.disabled = !matches(); };
            const onKey = event => {
                if (event.key === "Enter" && event.target === input) {
                    event.preventDefault();
                    if (matches()) dialog.close("ok");
                }
            };
            const onBackdrop = event => { if (event.target === dialog) dialog.close("cancel"); };
            const onClose = () => {
                dialog.removeEventListener("close", onClose);
                dialog.removeEventListener("click", onBackdrop);
                input.removeEventListener("input", onInput);
                input.removeEventListener("keydown", onKey);
                resolve(dialog.returnValue === "ok");
            };
            dialog.addEventListener("close", onClose);
            dialog.addEventListener("click", onBackdrop);
            input.addEventListener("input", onInput);
            input.addEventListener("keydown", onKey);
            dialog.returnValue = "";
            dialog.showModal();
            (requireText ? input : tone === "danger" ? cancel : ok).focus();
        });
    }

    /* ───────── tabs ───────── */
    function initTabs() {
        $$("[data-tabs]").forEach(list => {
            const tabs = $$('[role="tab"]', list);
            const select = (tab, focus = false) => {
                tabs.forEach(item => {
                    const active = item === tab;
                    item.setAttribute("aria-selected", String(active));
                    item.tabIndex = active ? 0 : -1;
                    const panel = document.getElementById(item.getAttribute("aria-controls"));
                    if (panel) panel.hidden = !active;
                });
                if (focus) tab.focus();
                list.dispatchEvent(new CustomEvent("tabchange", { detail: tab.dataset.tab, bubbles: true }));
            };
            tabs.forEach(tab => tab.addEventListener("click", () => select(tab)));
            list.addEventListener("keydown", event => {
                const index = tabs.indexOf(document.activeElement);
                if (index < 0) return;
                const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                select(tabs[(next + tabs.length) % tabs.length], true);
            });
        });
    }

    /* ───────── router ───────── */
    const VIEWS = ["live", "control", "insights", "workshop"];
    const LEGACY = { overview: "live", controls: "control" };
    let currentView = null;

    function showView(view, { focus = false, target = null } = {}) {
        VIEWS.forEach(name => { const node = $("#view-" + name); if (node) node.hidden = name !== view; });
        $$(".nav-link").forEach(link => {
            if (link.dataset.view === view) link.setAttribute("aria-current", "page");
            else link.removeAttribute("aria-current");
        });
        document.body.dataset.view = view;
        const changed = view !== currentView;
        currentView = view;
        if (changed) window.scrollTo(0, 0);
        window.dispatchEvent(new CustomEvent("viewchange", { detail: { view } }));
        if (target) requestAnimationFrame(() => target.scrollIntoView({ block: "start", behavior: "smooth" }));
        if (focus && changed) { const heading = $("#view-" + view + " h1"); if (heading) heading.focus({ preventScroll: true }); }
    }

    function route(initial) {
        const raw = decodeURIComponent(location.hash.slice(1));
        if (raw === "main") return;
        let view = currentView || "live", target = null;
        if (!raw) view = "live";
        else if (VIEWS.includes(raw)) view = raw;
        else {
            const node = document.getElementById(raw);
            const owner = node && node.closest(".view");
            if (owner) { view = owner.dataset.view; target = node; }
            else if (LEGACY[raw]) view = LEGACY[raw];
        }
        showView(view, { focus: !initial, target });
    }

    $$(".nav-link, .brand").forEach(link => link.addEventListener("click", () => {
        const view = link.dataset.view || "live";
        if (view === currentView && location.hash === link.getAttribute("href")) window.scrollTo({ top: 0, behavior: "smooth" });
    }));
    window.addEventListener("hashchange", () => route(false));

    /* range inputs paint their filled portion */
    function paintRange(input) {
        const min = Number(input.min || 0), max = Number(input.max || 100);
        input.style.setProperty("--fill", ((Number(input.value) - min) / (max - min) * 100) + "%");
    }
    document.addEventListener("input", event => {
        if (event.target.matches('input[type="range"]')) paintRange(event.target);
    });

    window.UI = { $, $$, escapeHtml, timeAgo, formatDuration, withBusy, toast, confirm: confirmDialog, paintRange, showView };

    initTabs();
    $$('input[type="range"]').forEach(paintRange);
    route(true);
})();
