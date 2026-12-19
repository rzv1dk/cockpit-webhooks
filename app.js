"use strict";

const VERSION = "1.5.0";
const VERSION_LABEL = VERSION;
function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") el.className = v;
        else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
        else if (k === "value") el.value = v;
        else if (k === "checked" || k === "disabled") el[k] = !!v;
        else if (k === "style") el.style.cssText = v;  // CSSOM, which Cockpit's security policy allows; a style attribute is blocked
        else el.setAttribute(k, v === true ? "" : v);
    }
    for (const child of children.flat(Infinity)) {
        if (child === null || child === undefined || child === false) continue;
        el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
}
const ICONS = {
    overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    warn: '<path d="M12 3l9 16H3z"/><path d="M12 10v4M12 17h.01"/>',
    play: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5l5 3.5-5 3.5z"/>',
    pause: '<circle cx="12" cy="12" r="9"/><path d="M10 9v6M14 9v6"/>',
    listen: '<path d="M12 12h.01"/><path d="M8.5 15.5a5 5 0 0 1 0-7M15.5 8.5a5 5 0 0 1 0 7"/><path d="M5.6 18.4a9 9 0 0 1 0-12.8M18.4 5.6a9 9 0 0 1 0 12.8"/>',
    webhooks: '<path d="M9 7a3 3 0 1 1 4.5 2.6L16 14"/><path d="M6.5 11.5A3 3 0 1 0 9 16h6"/><path d="M16 14a3 3 0 1 1-1 4"/>',
    logs: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9 7 7M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
};
function icon(name) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("class", "ic");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = ICONS[name]; // constant strings only
    return s;
}
const iconBtn = (name, label, action) =>
    h("button", { class: "btn iconbtn", type: "button", title: label, "aria-label": label, onclick: action }, icon(name));
/* An invisible stand-in the size of a button, keeping a column of buttons lined up. */
const slot = label => h("span", { class: "btn slot", "aria-hidden": "true" }, label);
const button = (label, action, opts = {}) => h("button", {
    class: `btn ${opts.kind || ""}`, type: "button", onclick: action, disabled: opts.disabled,
}, label);
const badge = (label, kind = "") => h("span", { class: `badge ${kind}` }, label);
const panel = (title, ...content) => h("div", { class: "panel" }, h("div", { class: "panel-title" }, title), h("div", { class: "panel-body" }, ...content));
const banner = (kind, ...content) => h("div", { class: `banner ${kind}` }, h("div", { class: "txt" }, ...content));
const state = {
    page: "overview", admin: null,
    hooks: null, hooksError: "", hooksBusy: false, hookOutput: null, hookWorking: "",
    logs: null, logsError: "", logsBusy: false, logType: "all", logHours: 24, logSearch: "", about: null,
};
const toast = (message, bad = false) => Kit.toast(message, bad);
function modal(title, content, label, action) {
    const err = h("div", { class: "err", role: "alert" });
    const submit = action ? button(label, save, { kind: "primary" }) : null;
    const overlay = h("div", { class: "overlay" },
        h("div", { class: "modal", role: "dialog", "aria-label": title },
            h("div", { class: "modal-head" }, title),
            h("div", { class: "modal-body" }, content),
            h("div", { class: "modal-foot" }, err, button(action ? "Cancel" : "Close", () => overlay.remove()), submit)));
    async function save() {
        err.textContent = ""; submit.disabled = true;
        try { await action(); overlay.remove() }
        catch (e) { err.textContent = e.message }
        finally { submit.disabled = false }
    }
    document.body.append(overlay);
}
function title(name, description) {
    return h("div", { class: "page-head" }, h("div", {}, h("h1", {}, name), h("p", {}, description)));
}

function serverZone() {
    const zone = state.hooks?.timezone || state.logs?.timezone;
    try { if (zone) { new Intl.DateTimeFormat([], { timeZone: zone }); return zone } } catch (_) { /* unknown to this browser */ }
    return undefined;
}
function zoneDay(date, timeZone) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
        .formatToParts(date).map(x => [x.type, x.value]));
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
}
const whenText = seconds => {
    if (!seconds) return "—";
    const timeZone = serverZone(), date = new Date(seconds * 1000), today = new Date();
    const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone });
    const days = Math.round((zoneDay(date, timeZone) - zoneDay(today, timeZone)) / 864e5);
    const sameYear = zoneDay(date, timeZone) && new Date(zoneDay(date, timeZone)).getUTCFullYear() === new Date(zoneDay(today, timeZone)).getUTCFullYear();
    const day = days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday"
        : date.toLocaleDateString([], { day: "numeric", month: "short", timeZone, ...(sameYear ? {} : { year: "numeric" }) });
    return h("span", { title: date.toLocaleString([], { timeZone, dateStyle: "full", timeStyle: "long" }) }, `${day} ${time}`);
};
const duration = s => s < 1 ? "under 1 s" : s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`;
const RESULTS = { success: ["Succeeded", "ok"], failed: ["Failed", "bad"], timeout: ["Timed out", "bad"], running: ["Running", "info"],
                  stopped: ["Stopped", "warn"], unknown: ["Unknown", ""] };
const resultBadge = r => RESULTS[r] ? badge(...RESULTS[r]) : null;
/* ---------- Webhooks: a secret link that starts a command or a scheduled task ---------- */
async function loadHooks() {
    if (state.hooksBusy) return;
    state.hooksBusy = true; render();
    try { state.hooks = await SYS.hooks(); state.hooksError = "" }
    catch (e) { state.hooksError = e.message }
    finally { state.hooksBusy = false; render() }
}
async function hookDo(x, action, run = null) {
    if (action === "delete" && !await Kit.confirm({ title: `Delete ${x.name}`, message: "Its link stops working.", confirmLabel: "Delete", danger: true })) return;
    if (action === "stop" && !await Kit.confirm({ title: `Stop ${x.name}`, message: "The run is ended now.", confirmLabel: "Stop", danger: true })) return;
    state.hookWorking = `${x.id}:${action}`; render();
    try {
        const result = await SYS.hookAction(action, x.id, run);
        if (action === "output") {
            state.hookOutput = { hook: x, ...result };
            requestAnimationFrame(() => document.querySelector(".task-history")?.scrollIntoView({ behavior: "smooth", block: "start" }));
            return;
        }
        toast({ run: `Started ${x.name}. See History for its output.`, stop: `Stopped ${x.name}.`, delete: `Deleted ${x.name}.`,
                enable: `Enabled ${x.name}.`, disable: `Disabled ${x.name}. Calls to it are refused.` }[action]);
        await loadHooks();
    } catch (e) { toast(e.message, true) }
    finally { state.hookWorking = ""; render() }
}
async function copyText(text, what) {
    try { await navigator.clipboard.writeText(text); toast(`Copied ${what}.`) }
    catch (_) { window.prompt(`Copy ${what}:`, text) }
}
const CALL_CODES = { 202: "Started", 409: "Already running", 429: "Too soon", 403: "Refused: disabled", 405: "Refused: GET", 500: "Couldn't start" };
function hookRow(x) {
    const busy = Boolean(state.hookWorking);
    const working = action => state.hookWorking === `${x.id}:${action}`;
    const act = (action, label, opts = {}) => button(working(action) ? "Working…" : label, () => void hookDo(x, action), { disabled: busy, ...opts });
    const running = x.result === "running";
    const url = x.urls[0] || "";
    return h("tr", { class: x.enabled ? "" : "paused" },
        h("td", {}, h("div", { class: "name" }, x.name),
            h("div", { class: "sub mono", title: x.command || x.taskName }, x.kind === "task" ? `Starts the task: ${x.taskName}` : (x.command || "").split("\n")[0].slice(0, 120)),
            h("div", { class: "sub" }, x.kind === "task" ? "as the task's own account" : `as ${x.user}`, x.allowGet ? " · POST or GET" : " · POST",
                x.signed ? " · signed" : "", x.sources?.length ? ` · from ${x.sources.length === 1 ? x.sources[0] : `${x.sources.length} networks`}` : "",
                x.passData ? " · passes call data" : "")),
        h("td", {}, h("div", { class: "hook-url" }, h("span", { class: "mono", title: url.replace(/\/hook\/.*/, "/hook/•••") }, url.replace(/^\w+:\/\/|\/hook\/.*/g, "")),
            button("Copy link", () => void copyText(url, "the webhook link"), { title: "Copies the full link with its secret" })),
            x.urls.length > 1 ? h("div", { class: "sub" }, `or ${x.urls.length - 1} other address${x.urls.length > 2 ? "es" : ""} (in Edit)`) : null),
        h("td", {}, h("div", {}, h("span", { class: "sub" }, "Called "), x.lastCall ? whenText(x.lastCall.at) : "—"),
            h("div", {}, h("span", { class: "sub" }, "From "), x.lastCall ? h("span", { class: "mono" }, x.lastCall.from) : "—")),
        h("td", {}, x.enabled ? resultBadge(x.result) || h("span", { class: "sub" }, "—") : badge("Disabled")),
        h("td", { class: "act" }, h("div", { class: "row-actions task-actions" },
            running ? act("stop", "Stop", { kind: "danger" }) : act("run", "Run now"),
            act(x.enabled ? "disable" : "enable", x.enabled ? "Disable" : "Enable"),
            act("output", "History"),
            button("Edit", () => hookEditor(x), { disabled: busy }),
            act("delete", "Delete", { kind: "danger" }))));
}
function hookHistory(out) {
    const x = out.hook;
    return h("div", { class: "task-history" }, panel(`History: ${x.name}`,
        out.calls?.length ? [h("h3", { class: "minor" }, "Recent calls"),
            h("table", { class: "grid run-table" }, h("thead", {}, h("tr", {}, h("th", {}, "When"), h("th", {}, "From"), h("th", {}, "Answer"))),
                h("tbody", {}, out.calls.map(c => h("tr", {}, h("td", {}, whenText(c.at)), h("td", { class: "mono" }, c.from),
                    h("td", {}, `${c.code} ${CALL_CODES[c.code] || ""}`)))))] : h("p", { class: "help" }, "No calls yet."),
        out.runs?.length ? [h("h3", { class: "minor" }, "Runs"), h("table", { class: "grid run-table" },
            h("thead", {}, h("tr", {}, h("th", {}, "Started"), h("th", {}, "Took"), h("th", {}, "Result"), h("th", {}, "Exit code"), h("th", {}, ""))),
            h("tbody", {}, out.runs.map(r => h("tr", { class: r.id === out.run ? "chosen" : "" },
                h("td", {}, whenText(r.start)), h("td", {}, r.result === "running" ? "—" : duration(r.end - r.start)),
                h("td", {}, resultBadge(r.result)), h("td", { class: "mono" }, r.exit ?? "—"),
                h("td", { class: "act" }, r.id === out.run ? h("span", { class: "sub" }, "Shown below") : button("Show output", () => void hookDo(x, "output", r.id)))))))] : null,
        h("pre", { class: "install-log task-output" }, out.text),
        h("div", { class: "toolbar" }, button("Refresh", () => void hookDo(x, "output")), button("Close", () => { state.hookOutput = null; render() }))));
}
function listenerPanel(l) {
    const enabled = h("input", { type: "checkbox", checked: l.enabled });
    const port = h("input", { type: "number", class: "short", min: 1024, max: 65535, value: l.port, "aria-label": "Port" });
    const tls = h("select", { "aria-label": "Protocol" }, [["https", "HTTPS, with Cockpit's certificate"], ["http", "HTTP (only on a private network such as Tailscale, or behind a proxy)"]]
        .map(([v, t]) => h("option", { value: v, selected: (v === "https") === l.tls }, t)));
    const all = l.binds.includes("all");
    const mode = h("div", { class: "seg bind-mode", role: "radiogroup", "aria-label": "Listen on" });
    const picks = h("div", { class: "bind-list", hidden: all });
    const setMode = everything => {
        mode.querySelectorAll("button").forEach(b => { b.classList.toggle("on", (b.dataset.mode === "all") === everything); b.setAttribute("aria-checked", String((b.dataset.mode === "all") === everything)) });
        picks.hidden = everything;
    };
    mode.append(...[["all", "All addresses"], ["some", "Chosen interfaces or addresses"]].map(([v, t]) =>
        h("button", { type: "button", class: "btn", role: "radio", "data-mode": v, onclick: () => setMode(v === "all") }, t)));
    const ifaceLabel = name => name === "lo" ? "This server only" : /^tailscale/.test(name) ? "Tailscale"
        : /^(wg|tun|tap)/.test(name) ? "VPN" : /^(docker|br-|virbr|cni|podman)/.test(name) ? "Containers"
        : /^(wl|wlan)/.test(name) ? "Wi-Fi" : /^(en|eth)/.test(name) ? "Network" : "";
    const order = i => i.interface === "lo" ? 3 : /^tailscale/.test(i.interface) ? 0 : ifaceLabel(i.interface) === "Network" || ifaceLabel(i.interface) === "Wi-Fi" ? 1 : 2;
    const interfaces = l.interfaces.filter(i => !/^veth/.test(i.interface)).sort((a, b) => order(a) - order(b) || a.interface.localeCompare(b.interface));
    for (const i of interfaces) {
        const whole = h("input", { type: "checkbox", value: `iface:${i.interface}`, checked: l.binds.includes(`iface:${i.interface}`) });
        const addresses = i.addresses.map(a => h("label", { class: "check bind-addr" },
            h("input", { type: "checkbox", value: `addr:${a}`, checked: l.binds.includes(`addr:${a}`) }), h("span", { class: "mono" }, a)));
        addresses.forEach(label => { const box = label.querySelector("input"); box.dataset.own = box.checked ? "1" : "" });
        const sync = () => addresses.forEach(label => {
            const box = label.querySelector("input");
            if (whole.checked && !box.disabled) box.dataset.own = box.checked ? "1" : "";
            box.checked = whole.checked || box.dataset.own === "1";  // shown ticked while the interface covers it
            box.disabled = whole.checked;
            label.classList.toggle("included", whole.checked);
            label.title = whole.checked ? "Included: the whole interface is chosen" : "";
        });
        whole.addEventListener("change", sync);
        sync();
        picks.append(h("div", { class: "bind-if" },
            h("label", { class: "check bind-name" }, whole, h("span", { class: "mono strong" }, i.interface),
                ifaceLabel(i.interface) ? h("span", { class: "sub" }, ifaceLabel(i.interface)) : null),
            h("span", {}, i.up ? null : badge("Down")),
            h("div", { class: "bind-addrs" }, addresses.length ? addresses : h("span", { class: "sub" }, "No addresses right now"))));
    }
    setMode(all);
    const row = (label, ...control) => h("div", { class: "frow" }, h("label", { class: "lbl" }, label), h("div", { class: "ctl" }, ...control));
    const save = async () => {
        const binds = picks.hidden ? ["all"] : [...picks.querySelectorAll("input:checked:not(:disabled)")].map(i => i.value);
        state.hooksBusy = true; render();
        try {
            await SYS.listenerSave({ enabled: enabled.checked, port: Number(port.value), tls: tls.value === "https", binds });
            toast(enabled.checked ? "The webhook listener is on." : "The webhook listener is off.");
            state.hooksBusy = false; await loadHooks();
        } catch (e) { toast(e.message, true) }
        finally { state.hooksBusy = false; render() }
    };
    const status = !l.enabled ? badge("Off") : l.active === "active" ? badge("Listening", "ok") : badge(l.active === "activating" ? "Starting" : "Not running", "bad");
    return panel("Listener",
        h("p", {}, status, l.enabled ? ` · ${l.tls ? "HTTPS" : "HTTP"} on port ${l.port} · ${all ? "all addresses" : l.binds.map(b => b.split(":")[1]).join(", ")}` : " · no calls are accepted"),
        l.problem ? h("pre", { class: "install-log" }, l.problem) : null,
        l.firewall ? banner("warn", l.firewall, button("Open Firewall", () => openNetwork("firewall"))) : null,
        h("div", { class: "form" },
            row("", h("label", { class: "check" }, enabled, " Accept webhook calls")),
            row("Port", port, h("span", { class: "help" }, "Cockpit uses 9090; 9091 is a good choice.")),
            row("Protocol", tls, l.certificate ? null : h("span", { class: "help bad" }, "Cockpit's certificate wasn't found, so only HTTP is possible.")),
            row("Listen on", mode, picks,
                h("span", { class: "help" }, "Tick an interface to take calls on all its addresses, even if they change, or tick single addresses."))),
        h("div", { class: "toolbar" }, button(state.hooksBusy ? "Saving…" : "Save", () => void save(), { kind: "primary", disabled: state.hooksBusy })));
}
function webhooksPage() {
    const data = state.hooks;
    const out = state.hookOutput;
    return [
        title("Webhooks", "A secret link that another system calls to run a command or start a scheduled task on this server."),
        data?.timezone ? h("p", { class: "help zone-note" }, `Times are in the server's time zone, ${data.timezone}.`) : null,
        state.hooksError ? banner("bad", state.hooksError) : null,
        data && !data.systemd ? banner("warn", "Webhooks need systemd, which isn't running here.") : null,
        data && !data.listener.enabled && data.hooks.length ? banner("warn", "The listener is off, so calls to these webhooks aren't accepted. Turn it on in ",
            h("a", { href: "#/settings", onclick: e => { e.preventDefault(); cockpit.location.go(["settings"]) } }, "Settings"), ".") : null,
        panel("Webhooks",
            h("div", { class: "toolbar" }, h("span", { class: "spacer" }),
                button(state.hooksBusy ? "Loading…" : "Refresh", () => void loadHooks(), { disabled: state.hooksBusy }),
                button("New webhook", () => hookEditor(null), { kind: "primary", disabled: !data?.systemd })),
            !data ? h("p", {}, state.hooksBusy ? "Loading webhooks…" : "")
                : data.hooks.length ? h("table", { class: "grid task-table hook-table" },
                    h("colgroup", {}, h("col"), h("col", { class: "c-url" }), h("col", { class: "c-runs" }), h("col", { class: "c-status" }), h("col", { class: "c-act" })),
                    h("thead", {}, h("tr", {}, h("th", {}, "Webhook"), h("th", {}, "Link"), h("th", {}, "Last call"), h("th", {}, "Last status"), h("th", {}, ""))),
                    h("tbody", {}, data.hooks.map(hookRow)))
                : h("p", { class: "empty" }, "No webhooks yet. New webhook makes one.")),
        out ? hookHistory(out) : null,
        h("p", { class: "help" }, "Call a webhook with POST (or GET, if allowed) to its link, for example: curl -X POST LINK. It answers at once with 202 and {\"status\": \"started\"}, or 409 if it is still running; its output is under History. Anyone with the link can start it, so keep it secret: Edit can make a new link, which stops the old one. A webhook can also require a signature, accept calls only from chosen addresses, and pass fields from the call to its command (Edit). Calls are refused while a webhook is disabled or the listener is off."),
    ];
}
function hookEditor(x) {
    const data = state.hooks;
    const row = (label, ...control) => h("div", { class: "frow" }, h("label", { class: "lbl" }, label), h("div", { class: "ctl" }, ...control));
    const name = h("input", { type: "text", value: x?.id || "", placeholder: "deploy-site", maxlength: 40, disabled: Boolean(x), "aria-label": "Name" });
    const description = h("input", { type: "text", value: x?.description || "", maxlength: 200, placeholder: "What it does", "aria-label": "Description" });
    const kind = h("select", { "aria-label": "What it does" }, [["command", "Run commands"], ["task", "Start a scheduled task"]]
        .map(([v, l]) => h("option", { value: v, selected: (x?.kind || "command") === v }, l)));
    const user = h("select", { "aria-label": "Run as" }, data.accounts.map(a => h("option", { value: a, selected: (x?.user || "root") === a }, a)));
    const command = h("textarea", { rows: 6, class: "mono", placeholder: "#!/bin/sh lines, for example:\ncd /srv/site && git pull", "aria-label": "Command" }, x?.command || "");
    const task = h("select", { "aria-label": "Task" }, data.tasks.map(t => h("option", { value: t.id, selected: x?.task === t.id }, t.name)));
    const timeLimit = h("select", { "aria-label": "Stop after" }, [[0, "No limit"], [15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"], [360, "6 hours"], [720, "12 hours"], [1440, "24 hours"]]
        .map(([v, l]) => h("option", { value: v, selected: v === (x?.timeLimit || 0) }, l)));
    const allowGet = h("input", { type: "checkbox", checked: Boolean(x?.allowGet) });
    const enabled = h("input", { type: "checkbox", checked: x ? x.enabled : true });
    const newSecret = h("input", { type: "checkbox" });
    const sources = h("input", { type: "text", value: (x?.sources || []).join(", "), placeholder: "Any address", "aria-label": "Allowed sources" });
    const signed = h("input", { type: "checkbox", checked: Boolean(x?.signed), "aria-label": "Require a signature" });
    const signSecret = h("input", { type: "text", class: "mono", value: x?.signSecret || "", placeholder: "Made for you when left empty", "aria-label": "Signing secret", autocomplete: "off", spellcheck: "false" });
    const signRow = row("Signing secret", h("div", { class: "hook-secret" }, signSecret,
            button("Copy", () => void copyText(signSecret.value, "the signing secret"), { disabled: !signSecret.value }),
            button("New", () => { const b = new Uint8Array(24); crypto.getRandomValues(b); signSecret.value = [...b].map(v => v.toString(16).padStart(2, "0")).join("") })),
        h("span", { class: "help" }, "Calls must carry X-Hub-Signature-256: sha256=HMAC-SHA256 of the body with this secret, as GitHub sends when a webhook has a secret (Gitea's X-Gitea-Signature works too). Paste the same secret into the sender."));
    const passData = h("input", { type: "checkbox", checked: Boolean(x?.passData), "aria-label": "Pass call data" });
    const fields = h("input", { type: "text", class: "mono", value: (x?.fields || []).join(" "), placeholder: "ref repository.full_name", "aria-label": "Fields" });
    const envNames = h("span", { class: "help" });
    const showEnv = () => {
        const names = fields.value.split(/[\s,]+/).filter(Boolean).map(f => "$WEBHOOK_" + f.replace(/[^A-Za-z0-9]/g, "_").toUpperCase());
        envNames.textContent = (names.length ? `Available to the command as ${names.join(", ")}, and $WEBHOOK_SOURCE (the caller's address). ` : "")
            + "Fields come from the query string or the JSON body (dotted paths such as repository.full_name; body is the whole body). Values are passed as data, never run.";
    };
    fields.addEventListener("input", showEnv);
    showEnv();
    const fieldsRow = row("Fields", fields, envNames);
    const commandRows = [row("Run as", user), row("Command", command, h("span", { class: "help" }, "Runs with /bin/sh in the account's home folder; several lines are fine."))];
    const taskRows = [row("Task", task, h("span", { class: "help" }, "Starts the task's service now, as it would run on its schedule."))];
    const passRow = row("", h("label", { class: "check" }, passData, " Pass data from the call to the command"));
    const show = () => {
        commandRows.forEach(r => { r.hidden = kind.value !== "command" }); taskRows.forEach(r => { r.hidden = kind.value !== "task" });
        signRow.hidden = !signed.checked; passRow.hidden = kind.value !== "command"; fieldsRow.hidden = kind.value !== "command" || !passData.checked;
    };
    kind.addEventListener("change", show);
    signed.addEventListener("change", show);
    passData.addEventListener("change", show);
    const form = h("div", { class: "form" },
        row("Name", name, h("span", { class: "help" }, x ? "A webhook's name can't be changed." : "Lowercase letters, numbers and dashes.")),
        row("Description", description),
        row("What it does", kind), ...commandRows, ...taskRows,
        row("Stop after", timeLimit), passRow, fieldsRow,
        h("div", { class: "form-sec full" }, "Security"),
        row("Allowed sources", sources, h("span", { class: "help" }, "Addresses or networks that may call, like 192.0.2.0/24 or 2001:db8::/32. Empty allows any address that can reach the listener.")),
        row("", h("label", { class: "check" }, signed, " Require a signature")), signRow,
        row("", h("label", { class: "check" }, allowGet, " Also accept GET (for services that can't send POST)")),
        row("", h("label", { class: "check" }, enabled, " Enabled")),
        x ? row("Links", h("div", { class: "hook-links" }, x.urls.map(u => h("div", { class: "hook-url" }, h("span", { class: "mono" }, u.replace(/\/hook\/.*/, "/hook/•••")),
            button("Copy", () => void copyText(u, "the webhook link"))))),
            h("label", { class: "check" }, newSecret, " Make a new secret link (the old link stops working)")) : null);
    show();
    if (!data.tasks.length) kind.querySelector("option[value=task]").disabled = true;
    modal(x ? `Edit ${x.name}` : "New webhook", form, x ? "Save" : "Create", async () => {
        const saved = await SYS.hookSave({ id: x?.id, name: name.value.trim(), description: description.value.trim(), kind: kind.value,
            user: user.value, command: command.value, task: task.value, timeLimit: Number(timeLimit.value),
            allowGet: allowGet.checked, enabled: enabled.checked, newSecret: newSecret.checked,
            sources: sources.value, signed: signed.checked, signSecret: signSecret.value.trim(), passData: passData.checked, fields: fields.value });
        toast(x ? `Saved ${x.name}.` : `Created ${saved.saved}. Copy its link from the list.`);
        await loadHooks();
    });
}


/* ---------- Logs: this page's changes, runs and calls ---------- */
const LOG_TYPES = { all: "All", change: "Changes", run: "Runs", call: "Calls" };
const TYPE_BADGES = { change: ["Change", "info"], run: ["Run", ""], call: ["Call", ""] };
const LOG_HOURS = [[1, "Last hour"], [6, "6 hours"], [24, "24 hours"], [168, "7 days"], [720, "30 days"]];
async function loadLogs() {
    if (state.logsBusy) return;
    state.logsBusy = true; render();
    try { state.logs = await SYS.logs(state.logHours); state.logsError = "" }
    catch (e) { state.logsError = e.message }
    finally { state.logsBusy = false; render() }
}
async function showChangeLog(entry) {
    const out = h("pre", { class: "task-output" }, "Loading…");
    modal(entry.title, out, null, null);
    try { out.textContent = (await SYS.log(entry.ref)).text } catch (e) { out.textContent = e.message }
}
function logsPage() {
    const data = state.logs;
    const types = LOG_TYPES;
    const q = state.logSearch.trim().toLowerCase();
    const list = (data?.entries || []).filter(e => (state.logType === "all" || e.type === state.logType)
        && (!q || `${e.title} ${e.message}`.toLowerCase().includes(q)));
    const zone = data?.timezone;
    const when = at => new Date(at * 1000).toLocaleString([], { timeZone: zone || undefined, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    return [
        title("Logs", "Webhook runs, the calls the listener answered, and every change made to webhooks and the listener, with who made it."),
        zone ? h("p", { class: "help zone-note" }, `Times are in the server's time zone, ${zone}.`) : null,
        state.logsError ? banner("bad", state.logsError) : null,
        panel("Activity",
            h("div", { class: "toolbar log-toolbar" },
                h("div", { class: "seg", role: "group", "aria-label": "Show" }, Object.entries(types).map(([key, label]) =>
                    h("button", { type: "button", class: `btn ${state.logType === key ? "on" : ""}`, "aria-pressed": String(state.logType === key),
                        onclick: () => { state.logType = key; render() } }, label))),
                h("select", { "aria-label": "Time", onchange: e => { state.logHours = Number(e.target.value); void loadLogs() } },
                    LOG_HOURS.map(([v, l]) => h("option", { value: v, selected: v === state.logHours ? "" : null }, l))),
                h("input", { type: "search", placeholder: "Search", value: state.logSearch, "aria-label": "Search logs", "data-fk": "logsearch",
                    oninput: e => { state.logSearch = e.target.value; const at = e.target.selectionStart; render();
                        const box = document.querySelector("[data-fk=logsearch]"); box?.focus(); box?.setSelectionRange(at, at) } }),
                h("span", { class: "spacer" }),
                button(state.logsBusy ? "Loading…" : "Refresh", () => void loadLogs(), { disabled: state.logsBusy })),
            !data ? h("p", {}, state.logsBusy ? "Loading…" : "")
                : list.length ? h("table", { class: "grid log-table" },
                    h("colgroup", {}, h("col", { class: "c-logwhen" }), h("col", { class: "c-logtype" }), h("col")),
                    h("thead", {}, h("tr", {}, h("th", {}, "When"), h("th", {}, "Type"), h("th", {}, "What"))),
                    h("tbody", {}, list.slice(0, 500).map(e => h("tr", { class: e.level === "error" ? "log-error" : "" },
                        h("td", { class: "nowrap" }, when(e.at)),
                        h("td", {}, badge(...TYPE_BADGES[e.type]), e.level === "error" ? [" ", badge("Failed", "bad")] : e.level === "warning" ? [" ", badge("Refused", "warn")] : null),
                        h("td", {}, h("div", { class: "name" }, e.title),
                            e.message ? h("div", { class: "sub" }, e.message) : null,
                            e.ref ? h("button", { type: "button", class: "linkbtn", onclick: () => void showChangeLog(e) }, "Details") : null)))))
                : h("p", { class: "empty" }, "Nothing in this time range."),
            data?.truncated || list.length > 500 ? h("p", { class: "help" }, "Showing the newest 500 entries. Choose a shorter time or search to narrow it.") : null),
        h("p", { class: "help" }, "Each webhook run's own output is under History on the Webhooks page. Changes made before Webhooks had its own plugin (in Settings or Scheduled Tasks) are included."),
        panel("Keep logs", Kit.logControls({ name: "Webhooks", helper: ["/usr/local/sbin/cockpit-webhooks-runner"], onChange: () => void loadLogs() })),
    ];
}

/* ---------- Overview: the webhooks at a glance ---------- */
function overviewPage() {
    const data = state.hooks;
    const head = title("Overview", "The server's webhooks at a glance: whether calls are accepted, failures and the latest calls.");
    const version = typeof PluginUpdate === "undefined" ? null : panel("Webhooks version", PluginUpdate.panel({ name: "Webhooks",
        repo: "rzv1dk/cockpit-webhooks", installer: "webhooks", version: VERSION, versionFile: "VERSION" }));
    if (!data) return [head, state.hooksError ? banner("bad", state.hooksError) : h("p", {}, state.hooksBusy ? "Loading webhooks…" : ""), version];
    const list = data.hooks, l = data.listener;
    const failed = list.filter(x => x.enabled && ["failed", "timeout"].includes(x.result));
    const running = list.filter(x => x.result === "running");
    const disabled = list.filter(x => !x.enabled);
    const calls = list.filter(x => x.lastCall).sort((a, b) => b.lastCall.at - a.lastCall.at).slice(0, 6);
    const runs = list.filter(x => x.last).sort((a, b) => b.last - a.last).slice(0, 6);
    const go = page => cockpit.location.go([page]);
    const listening = l.enabled && l.active === "active";
    const rows = (hooks, cells, empty) => hooks.length ? h("table", { class: "grid ov-table" },
        h("tbody", {}, hooks.map(x => h("tr", { class: "ov-row", onclick: () => go("webhooks") },
            h("td", {}, h("div", { class: "name" }, x.name), h("div", { class: "sub" }, x.kind === "task" ? `Starts the task: ${x.taskName}` : `as ${x.user}`)),
            ...cells(x)))))
        : h("p", { class: "empty" }, empty);
    return [head,
        data.timezone ? h("p", { class: "help zone-note" }, `Times are in the server's time zone, ${data.timezone}.`) : null,
        !data.systemd ? banner("warn", "Webhooks need systemd, which isn't running here.") : null,
        failed.length ? banner("bad", h("b", {}, `${failed.length} webhook${failed.length === 1 ? "" : "s"} failed on the last run: `),
            failed.slice(0, 4).map(x => x.name).join(", "), failed.length > 4 ? ` and ${failed.length - 4} more` : "", ". ",
            button("See webhooks", () => go("webhooks"))) : null,
        l.enabled && !listening ? banner("bad", "The listener is on but not running, so calls aren't answered. ", button("See Settings", () => go("settings"))) : null,
        Kit.tiles([
            { icon: icon("webhooks"), color: "blue", label: "Webhooks", value: String(list.length), sub: `${list.length - disabled.length} enabled`, onclick: () => go("webhooks") },
            { icon: icon("listen"), color: listening ? "green" : l.enabled ? "amber" : "slate", label: "Listener", value: listening ? "Listening" : l.enabled ? "Not running" : "Off", sub: l.enabled ? `${l.tls ? "HTTPS" : "HTTP"} on port ${l.port}` : "Turn on in Settings", onclick: () => go("settings") },
            { icon: icon("warn"), color: failed.length ? "amber" : "green", label: "Failed", value: String(failed.length), sub: failed.length ? "on their last run" : "No failures", onclick: () => go("webhooks") },
            { icon: icon("play"), color: "teal", label: "Running now", value: String(running.length), sub: running.length ? running.map(x => x.name).slice(0, 2).join(", ") : "Nothing running", onclick: () => go("webhooks") },
            { icon: icon("pause"), color: "slate", label: "Disabled", value: String(disabled.length), sub: disabled.length ? "calls are refused" : "All enabled", onclick: () => go("webhooks") }], "Status"),
        h("div", { class: "ov-cols" },
            panel("Latest calls", rows(calls, x => [h("td", { class: "nowrap" }, whenText(x.lastCall.at), h("div", { class: "sub mono" }, x.lastCall.from)),
                h("td", { class: "ov-status" }, badge(`${x.lastCall.code} ${CALL_CODES[x.lastCall.code] || ""}`.trim(), x.lastCall.code === 202 ? "ok" : x.lastCall.code >= 500 ? "bad" : "warn"))],
                "No calls yet.")),
            panel("Latest runs", rows(runs, x => [h("td", { class: "nowrap" }, whenText(x.last)), h("td", { class: "ov-status" }, resultBadge(x.result))],
                "Nothing has run yet."))),
        version];
}

/* ---------- Settings: failure alerts or the webhook listener, and where things are kept ---------- */
async function loadAbout() {
    try { state.about = await SYS.about() } catch (e) { state.about = { error: e.message } }
    render();
}
function aboutPanel() {
    const a = state.about;
    const fact = (label, value) => h("div", { class: "about-row" }, h("div", { class: "sub" }, label), h("div", { class: "mono" }, value || "—"));
    return panel("About",
        a?.error ? banner("bad", a.error) : null,
        h("div", { class: "about-grid" },
            fact("This page", `Webhooks ${VERSION}`),
            fact("Helper", a ? `${a.runner || ""} ${a.version ? `(${a.version})` : ""}` : "Loading…"),
            fact("Webhook settings and secrets", a?.settings ? `${a.settings} (root only)` : ""),
            fact("Webhook commands", a?.scripts),
            fact("Listener", a?.listener),
            fact("Change records", a?.logs)),
        a?.version && a.version !== VERSION ? banner("warn", "This page and its helper are different versions. Update Webhooks in Updates > Plugins.") : null,
        h("p", { class: "help" }, "Webhooks is installed, updated and removed in ",
            h("a", { href: "#", onclick: e => { e.preventDefault(); cockpit.jump("/cockpit-updates/plugins") } }, "Updates > Plugins"),
            ". Removing it turns the listener off, so webhook links stop answering; webhooks' settings and logs are kept."));
}
function settingsPage() {
    const data = state.hooks;
    return [title("Settings", "Alerts, where webhook calls are accepted, and where things are kept."),
        state.hooksError ? banner("bad", state.hooksError) : null,
        panel("Alerts", h("p", {}, "When a webhook's command fails, Updates' notifications can tell you, with the other plugins' alerts (Updates > Settings > Notifications)."),
            h("div", { class: "toolbar" }, button("Open Notifications", () => cockpit.jump("/cockpit-updates/settings")))),
        data ? listenerPanel(data.listener) : h("p", {}, state.hooksBusy ? "Loading…" : ""),
        panel("Export and import", h("p", {}, "Save the webhooks to a file, to keep or to load on another server. Secrets aren't included: imported webhooks get new secret links (and signing secrets), so update the senders. The listener's settings are in the file for reference; turn the listener on here."),
            Kit.settingsTransfer({ name: "Webhooks", plugin: "webhooks", filename: "webhooks-settings.json",
                exportData: SYS.settingsExport, importData: SYS.settingsImport, onDone: () => void loadHooks(),
                describe: d => `${d.hooks?.length ?? 0} ${d.hooks?.length === 1 ? "webhook" : "webhooks"}` })),
        aboutPanel()];
}

/* ---------- The page shell ---------- */
const NETWORK = "/cockpit-network";
const openNetwork = page => cockpit.jump(`${NETWORK}/${page}`);
/* The sidebar: Overview, the webhooks, Logs and Settings. */
const BRAND = ["Webhooks", "webhooks"];  // the name in the top bar, and its icon
const NAV = [
    ["", [["overview", "Overview", "overview"]]],
    ["Calls", [["webhooks", "Webhooks", "webhooks"]]],
    ["System", [["logs", "Logs", "logs"], ["settings", "Settings", "settings"]]],
];
const NAV_IDS = NAV.flatMap(([, items]) => items.map(([id]) => id));
const pages = { overview: overviewPage, webhooks: webhooksPage, logs: logsPage, settings: settingsPage };
function loadPage() {
    if (state.admin !== true) return;
    if (["overview", "webhooks", "settings"].includes(state.page)) void loadHooks();
    if (state.page === "logs") void loadLogs();
    if (state.page === "settings") void loadAbout();
}
async function refresh() { loadPage() }
const lockedView = () => Kit.lockScreen(BRAND[0], "runs and changes commands as any account on this server");
function render() {
    const root = document.getElementById("app");
    if (!root) return;
    root.replaceChildren(
        h("header", { class: "topbar" }, h("div", { class: "brand", title: `${BRAND[0]} ${VERSION_LABEL}` },
            h("span", { class: "logo" }, icon(BRAND[1])), BRAND[0], h("span", { class: "sub" }, `v${VERSION_LABEL}`), typeof PluginUpdate === "undefined" || state.admin !== true ? null : PluginUpdate.badge({ name: "Webhooks", repo: "rzv1dk/cockpit-webhooks", installer: "webhooks", version: VERSION, versionFile: "VERSION" })),
            h("span", { class: "spacer" }),
            state.admin === false
                ? h("span", { class: "chip warn", title: "Turn on administrative access in Cockpit's top bar" }, icon("lock"), "Limited access")
                : state.admin ? h("span", { class: "chip" }, icon("shield"), "Administrator") : null,
            state.admin === true ? iconBtn("refresh", "Reload", refresh) : null),
        state.admin !== true ? h("div", { class: "main locked-main" }, state.admin === null ? h("p", { class: "locked" }, "Loading…") : lockedView())
            : h("div", { class: "main" },
                h("nav", { class: "sidebar" }, NAV.map(([section, items]) => [section ? h("div", { class: "sec" }, section) : null,
                    items.map(([id, label, ic]) => h("a", { class: state.page === id ? "active" : "", href: `#/${id}`,
                        onclick: e => { e.preventDefault(); cockpit.location.go([id]) } }, icon(ic), h("span", {}, label)))])),
                h("main", { class: "content" }, pages[state.page]())));
}
function route() {
    const p = cockpit.location.path[0];
    state.page = NAV_IDS.includes(p) ? p : NAV_IDS[0];
    render();
    loadPage();
}
function watchSuperuser() {
    try {
        const proxy = cockpit.dbus(null, { bus: "internal" }).proxy("cockpit.Superuser", "/superuser");
        const update = () => {
            const before = state.admin;
            state.admin = proxy.Current === "init" ? null : proxy.Current !== "none";
            if (before !== state.admin) {
                if (state.admin !== true) Object.assign(state, { hooks: null, hookOutput: null, logs: null, about: null })
                route();
            }
        };
        proxy.wait(update); proxy.addEventListener("changed", update);
    } catch (_) { state.admin = false; render() }
}
document.addEventListener("DOMContentLoaded", () => {
    let style = "auto";
    try { style = localStorage.getItem("shell:style") || "auto" } catch (_) {}
    document.documentElement.classList.toggle("dark", style === "dark" || (style === "auto" && matchMedia("(prefers-color-scheme: dark)").matches));
    cockpit.addEventListener("locationchanged", route);
    route(); watchSuperuser();
});
