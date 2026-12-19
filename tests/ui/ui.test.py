#!/usr/bin/python3
"""Browser test: the Webhooks pages (Webhooks, Logs, Settings) in headless Chrome with the real app.js and
webhooks-system.js. The helper is answered with sample data (SERVER below); nothing on this machine is changed.
Needs: pip install playwright, and Google Chrome. With UI_SHOTS set to a folder, it also saves screenshots."""
import json
import functools
import http.server
import os
import tempfile
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

PREFIX = "webhooks"
repo = Path(__file__).resolve().parents[2]
VERSION = (repo / "VERSION").read_text().strip()
SERVER = r"""
window.ranCommands = [];
const NOW = Math.floor(Date.now() / 1000);
const can = (run, pause, edit, del, output) => ({run, pause, edit, delete: del, output});
const HOOKS = {systemd: true, timezone: "Etc/UTC", accounts: ["root", "tester"],
    tasks: [{id: "timer:cockpit-task-nightly-report.timer", name: "Write a nightly report"}],
    listener: {enabled: true, port: 9091, tls: true, binds: ["iface:tailscale0"], active: "active", problem: "", certificate: true, firewall: "",
        interfaces: [{interface: "lo", addresses: ["127.0.0.1"], up: true}, {interface: "eth0", addresses: ["192.0.2.10"], up: true},
                     {interface: "tailscale0", addresses: ["100.64.0.5", "fd7a:115c:a1e0::5"], up: true},
                     {interface: "docker0", addresses: ["172.17.0.1"], up: false}, {interface: "veth1a2b3c", addresses: [], up: true}]},
    hooks: [{id: "deploy-site", name: "Deploy the site", description: "Deploy the site", kind: "command", command: "cd /srv/site && git pull",
             user: "tester", allowGet: false, enabled: true, timeLimit: 15, urls: ["https://100.64.0.5:9091/hook/" + "s".repeat(43)],
             sources: ["192.0.2.0/24"], signed: true, signSecret: "c0ffee".repeat(8), passData: true, fields: ["ref"], fieldEnv: {ref: "WEBHOOK_REF"},
             last: NOW - 600, result: "success", lastCall: {at: NOW - 600, from: "100.64.0.9", code: 202}},
            {id: "report-now", name: "Report now", description: "Report now", kind: "task", task: "timer:cockpit-task-nightly-report.timer",
             taskName: "Write a nightly report", user: "root", allowGet: true, enabled: false, timeLimit: 0,
             urls: ["https://100.64.0.5:9091/hook/" + "t".repeat(43)], last: null, result: null, lastCall: null}]};
const RUNS = [{id: "a".repeat(32), start: NOW - 80000, end: NOW - 79990, result: "success", exit: "0", lines: 3},
              {id: "b".repeat(32), start: NOW - 166400, end: NOW - 162800, result: "timeout", exit: null, lines: 9}];
window.kitTestConfirm = q => { (window.confirmed = window.confirmed || []).push(q.title); return true; };
window.stubSpawn = (argv, input) => {
    window.ranCommands.push(argv);
    if (argv[0] === "curl") return argv[argv.length - 1].includes("api.github.com") ? JSON.stringify({tag_name: "v1.0.0"}) : "9.9.9\n";
    if (argv[0] === "/usr/local/sbin/cockpit-plugins-update") return "== webhooks\n  installing 9.9.9\n";
    const runner = argv.indexOf("/usr/local/sbin/cockpit-webhooks-runner");
    if (runner >= 0) {
        const [command, arg] = argv.slice(runner + 1);
        if (command === "logs") {
            window.logArgs = argv.slice(runner + 2);
            return JSON.stringify({timezone: "Etc/UTC", hours: 24, truncated: false, entries: [
                {at: NOW - 600, type: "call", level: "info", title: "deploy-site called", message: "From 100.64.0.9, answered 202"},
                {at: NOW - 590, type: "run", level: "info", title: "deploy-site finished", message: "Finished cockpit-hook-deploy-site.service."},
                {at: NOW - 900, type: "change", level: "info", title: "created Deploy the site", message: "by tester", ref: "20261215T010000Z-abcdef12"}]});
        }
        if (command === "log") return JSON.stringify({text: "created Deploy the site\\nBy: tester\\n"});
        if (command === "about") return JSON.stringify({version: "%s", runner: "/usr/local/sbin/cockpit-webhooks-runner",
            settings: "/etc/cockpit-webhooks/webhooks.json", scripts: "/etc/cockpit-webhooks/webhooks", logs: "/var/log/cockpit-webhooks",
            listener: "cockpit-webhooks.service", timezone: "Etc/UTC", systemd: true});
        if (command === "hooks") return JSON.stringify(HOOKS);
        if (command === "logs-info") return JSON.stringify({keepDays: window.keepDays || 90, choices: [7, 30, 90, 180, 365, 0], records: window.logRecords ?? 12});
        if (command === "logs-keep") { window.keepDays = Number(argv[2]); window.logRecords = 5; return JSON.stringify({keepDays: window.keepDays, choices: [7, 30, 90, 180, 365, 0], records: 5, removed: 7}); }
        if (command === "logs-clear") { window.logsCleared = true; window.logRecords = 1; return JSON.stringify({keepDays: 90, choices: [7, 30, 90, 180, 365, 0], records: 1, removed: 12}); }
        if (command === "settings-export") return JSON.stringify({plugin: "webhooks", version: "1.5.0", exported: "2026-12-19T00:00:00+00:00", hooks: [], listener: {}});
        if (command === "hook-save") { window.savedHook = JSON.parse(input || "{}"); return JSON.stringify({saved: window.savedHook.name || "deploy-site"}); }
        if (command === "listener-save") { window.savedListener = JSON.parse(input || "{}"); return JSON.stringify(HOOKS.listener); }
        if (command === "hook-output") return JSON.stringify({unit: "cockpit-hook-deploy-site.service", runs: RUNS.slice(0, 1), run: RUNS[0].id,
            text: "2026-12-15 10:00:00  Already up to date.\n", calls: [{at: NOW - 600, from: "100.64.0.9", code: 202}, {at: NOW - 700, from: "100.64.0.9", code: 409}]});
        if (command && command.startsWith("hook-")) return JSON.stringify({ok: true});
        return "{}";
    }
    return "";
};
""" % VERSION


def shots(page, name, ready="h1", reload=True):
    """With UI_SHOTS set to a folder: screenshots at two widths, light and dark, for reviewing layout.
    reload=False keeps what is open (a dialog or panel) instead of reloading the page."""
    folder = os.environ.get("UI_SHOTS")
    if not folder:
        return
    for scheme in ("light", "dark"):
        page.emulate_media(color_scheme=scheme)
        if reload:
            page.reload()
        page.wait_for_selector(ready, timeout=10000)
        page.wait_for_timeout(800)
        for width in (1280, 1700):
            page.set_viewport_size({"width": width, "height": 900})
            tall = page.evaluate("Math.max(900, ...[...document.querySelectorAll('*')].map(e => e.scrollHeight))")
            page.set_viewport_size({"width": width, "height": min(int(tall) + 40, 6000)})
            page.wait_for_timeout(200)
            page.screenshot(path=f"{folder}/{PREFIX}-{name}-{scheme}-{width}.png", full_page=True)
    page.emulate_media(color_scheme="light")
    page.set_viewport_size({"width": 1280, "height": 900})


with tempfile.TemporaryDirectory() as folder:
    web = Path(folder)
    (web / "base1").mkdir()
    (web / "base1/cockpit.js").write_text((repo / "tests/ui/cockpit-stub.js").read_text())
    (web / "cockpit-webhooks").symlink_to(repo)
    (web / "favicon.ico").write_bytes(b"")

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def end_headers(self):
            # Cockpit's policy: styles and scripts only from files, never added inline (eval is allowed only for the test's own checks).
            self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-eval'; connect-src 'self' ws: wss:; form-action 'self'; base-uri 'self'; object-src 'none'; font-src 'self' data:; img-src 'self' data:")
            super().end_headers()

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(web)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}/cockpit-webhooks/index.html"
    errors = []
    with sync_playwright() as p:
        browser = (p.webkit.launch() if os.environ.get("UI_BROWSER") == "webkit" else p.chromium.launch(channel="chrome", args=["--no-sandbox"]))
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.add_init_script(SERVER)
        for n, (sub, heading) in enumerate((("", "Overview"), ("webhooks", "Webhooks"), ("logs", "Logs"), ("settings", "Settings"))):
            page.goto(f"{base}?n=p{n}" + (f"#/{sub}" if sub else ""))
            page.wait_for_selector(f"h1:text-is('{heading}')", timeout=10000)
            page.wait_for_selector(".topbar .chip:has-text('Administrator')", timeout=10000)
            assert page.locator(".sidebar a").all_inner_texts() == ["Overview", "Webhooks", "Logs", "Settings"]
            assert page.locator(f".topbar .brand:has-text('Webhooks')").count() == 1 and page.locator(f".topbar .brand:has-text('v{VERSION}')").count() == 1
            shots(page, sub or "overview")
        # Overview: counts, the listener, the latest calls and runs, and the version check with its one-click update.
        page.goto(f"{base}?n=50")
        page.wait_for_selector(".ck-tiles .ck-tile:has-text('Listener') >> text=Listening", timeout=10000)
        tiles = {t.split("\n")[0]: t.split("\n")[1] for t in page.locator(".ck-tiles .ck-tile").all_inner_texts()}
        assert tiles == {"Webhooks": "2", "Listener": "Listening", "Failed": "0", "Running now": "0", "Disabled": "1"}, tiles
        assert page.locator(".panel:has(.panel-title:text-is('Latest calls')) >> text=202 Started").count() == 1
        page.wait_for_selector(".pu >> text=Update available: v9.9.9 (main branch)", timeout=10000)
        # The title bar has the same check, with a one-click update that shows its progress in a dialog.
        page.wait_for_selector(".topbar .pu-chip:text-is('Update to v9.9.9')", timeout=10000)
        page.evaluate("delete window.kitTestConfirm")  # the real dialog, once
        page.click(".topbar .pu-chip:text-is('Update to v9.9.9')")
        page.click(".ck-dialog button.ck-ok")
        page.wait_for_selector(".topbar .pu-chip:text-is('Reload to finish update')", timeout=10000)
        page.wait_for_selector(".pu >> text=Finished: reload Cockpit to load the new version", timeout=10000)
        assert ["/usr/local/sbin/cockpit-plugins-update", "--user", "tester", "--only", "webhooks"] in page.evaluate("window.ranCommands")
        page.evaluate("sessionStorage.clear()")
        shots(page, "overview-updated", ready=".pu", reload=False)
        page.click(".ck-tiles .ck-tile:has-text('Webhooks')")
        page.wait_for_selector("h1:text-is('Webhooks')", timeout=10000)
        # Webhooks: the list, history with calls, a new webhook that starts a task, and the listener's addresses.
        page.goto(f"{base}?n=60#/webhooks")
        page.wait_for_selector(".hook-table tr:has-text('Deploy the site') >> text=100.64.0.9", timeout=10000)
        assert page.locator(".hook-table tr:has-text('Report now') >> text=Disabled").count() == 1
        assert page.locator(".hook-table tr:has-text('Report now') button:text-is('Enable')").count() == 1
        assert page.locator(".hook-table .hook-url .mono:text-is('100.64.0.5:9091')").count() == 2, "the list shows where, not the secret"
        assert "s" * 43 not in page.locator(".hook-table").inner_html(), "secrets aren't in the list"
        for column in range(1, 6):
            rights = page.locator(f".hook-table tbody tr .task-actions > :nth-child({column})").evaluate_all(
                "els => els.map(e => Math.round(e.getBoundingClientRect().right))")
            assert len(rights) == 2 and len(set(rights)) == 1, f"webhook action column {column} ends at {rights}"
        page.click(".hook-table tr:has-text('Deploy the site') button:text-is('History')")
        page.wait_for_selector(".task-history >> text=409 Already running", timeout=10000)
        shots(page, "webhooks", ready=".task-history", reload=False)
        page.click("button:text-is('New webhook')")
        page.fill(".modal input[aria-label='Name']", "report-now-2")
        page.select_option(".modal select[aria-label='What it does']", "task")
        assert not page.locator(".modal textarea[aria-label='Command']").is_visible()
        shots(page, "webhooks-new", ready=".modal", reload=False)
        page.locator(".modal button:text-is('Create')").click()
        page.wait_for_function("window.savedHook", timeout=10000)
        hook = page.evaluate("window.savedHook")
        assert hook["kind"] == "task" and hook["task"] == "timer:cockpit-task-nightly-report.timer" and hook["name"] == "report-now-2", hook
        page.wait_for_selector(".overlay", state="detached", timeout=10000)
        # Signed calls, allowed sources and call data in the editor.
        assert page.locator(".hook-table tr:has-text('Deploy the site') >> text=/signed/").count() == 1
        page.evaluate("window.savedHook = null")
        page.click(".hook-table tr:has-text('Deploy the site') button:text-is('Edit')")
        assert page.input_value(".modal input[aria-label='Signing secret']") == "c0ffee" * 8
        assert page.input_value(".modal input[aria-label='Allowed sources']") == "192.0.2.0/24"
        page.fill(".modal input[aria-label='Fields']", "ref repository.full_name")
        assert "$WEBHOOK_REPOSITORY_FULL_NAME" in page.locator(".modal .frow:has(input[aria-label='Fields']) .help").inner_text()
        shots(page, "webhooks-edit-security", ready=".modal", reload=False)
        page.uncheck(".modal input[aria-label='Require a signature']")
        assert not page.locator(".modal input[aria-label='Signing secret']").is_visible()
        page.fill(".modal input[aria-label='Allowed sources']", "192.0.2.0/24, 2001:db8::/32")
        page.locator(".modal button:text-is('Save')").click()
        page.wait_for_function("window.savedHook", timeout=10000)
        hook = page.evaluate("window.savedHook")
        assert hook["signed"] is False and hook["sources"] == "192.0.2.0/24, 2001:db8::/32" and hook["passData"] is True and hook["fields"] == "ref repository.full_name", hook
        page.wait_for_selector(".overlay", state="detached", timeout=10000)
        # Webhook logs: calls the listener answered.
        page.click(".sidebar a:has-text('Logs')")
        page.wait_for_selector(".log-table >> text=From 100.64.0.9, answered 202", timeout=10000)
        assert page.evaluate("window.logArgs") == ["24"] and page.locator(".seg button:text-is('Calls')").count() == 1
        # Keep logs: how long records are kept, and Clear logs (confirmed).
        page.wait_for_selector(".ck-logs >> text=12 records kept", timeout=10000)
        page.select_option(".ck-logs select", "30")
        page.wait_for_selector(".ck-logs >> text=5 records kept", timeout=10000)
        assert page.evaluate("window.keepDays") == 30 and page.input_value(".ck-logs select") == "30", (page.evaluate("window.keepDays"), page.input_value(".ck-logs select"))
        page.click(".ck-logs button:text-is('Clear logs')")
        page.wait_for_function("window.logsCleared === true", timeout=10000)
        # Export and import settings, on Settings.
        page.click(".sidebar a:has-text('Settings')")
        page.wait_for_selector("button:text-is('Export settings')", timeout=10000)
        with page.expect_download() as got:
            page.click("button:text-is('Export settings')")
        exported = json.loads(open(got.value.path()).read())
        assert exported["plugin"] == "webhooks", exported
        page.click(".sidebar a:has-text('Logs')")
        page.wait_for_selector(".log-table", timeout=10000)
        # The listener is under Settings.
        page.click(".sidebar a:has-text('Settings')")
        page.wait_for_selector(".bind-list", timeout=10000)
        assert page.locator(".bind-list input[value='iface:tailscale0']").is_checked()
        assert page.locator(".bind-list input[value='addr:100.64.0.5']").is_disabled(), "a chosen interface includes its addresses"
        assert page.locator(".bind-list input[value^='iface:veth']").count() == 0, "container links are left out"
        names = page.locator(".bind-if .bind-name .mono").all_inner_texts()
        assert names == ["tailscale0", "eth0", "docker0", "lo"], names
        page.check(".bind-list input[value='addr:192.0.2.10']")
        page.locator(".panel:has(.panel-title:text-is('Listener'))").scroll_into_view_if_needed()
        shots(page, "webhooks-listener", ready=".bind-list", reload=False)
        page.click(".panel:has(.panel-title:text-is('Listener')) button:text-is('Save')")
        page.wait_for_function("window.savedListener", timeout=10000)
        listener = page.evaluate("window.savedListener")
        assert sorted(listener.pop("binds")) == ["addr:192.0.2.10", "iface:tailscale0"] and listener == {"enabled": True, "port": 9091, "tls": True}, listener
        # Logs: calls, runs and changes, with a change's details.
        page.click(".sidebar a:has-text('Logs')")
        page.wait_for_selector(".log-table >> text=From 100.64.0.9, answered 202", timeout=10000)
        assert page.evaluate("window.logArgs") == ["24"] and page.locator(".log-table tbody tr").count() == 3
        page.click(".seg button:text-is('Calls')")
        assert page.locator(".log-table tbody tr").count() == 1
        page.click(".seg button:text-is('All')")
        page.click(".log-table tr:has-text('created') button:text-is('Details')")
        page.wait_for_selector(".modal pre:has-text('By: tester')", timeout=10000)
        page.click(".modal button:text-is('Close')")
        # Limited access: only the lock screen, and nothing is read.
        locked = browser.new_page(viewport={"width": 1280, "height": 900})
        locked.on("pageerror", lambda e: errors.append(str(e)))
        locked.add_init_script("window.limitedAccess = true;" + SERVER)
        locked.goto(f"{base}?n=90")
        locked.wait_for_selector("h1:text-is('Administrative access needed')", timeout=10000)
        locked.wait_for_timeout(1000)
        assert locked.locator(".sidebar").count() == 0 and locked.evaluate("window.ranCommands") == []
        shots(locked, "locked")
        locked.close()
        browser.close()
    server.shutdown()
    assert not errors, errors
print("Webhooks pages drew in Chrome without errors; the overview, version check and update, the list, history, the webhook dialog, the listener, Logs and the lock screen work.")
