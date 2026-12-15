#!/usr/bin/python3
"""Unit tests for cockpit-webhooks-runner: where the listener accepts calls, the services it starts, the links it shows,
and moving webhooks over from Settings or Scheduled Tasks. Everything happens in temporary folders."""
import importlib.machinery
import json
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
m = importlib.machinery.SourceFileLoader("cockpit_webhooks_test", str(Path(__file__).resolve().parents[1] / "cockpit-webhooks-runner")).load_module()
_scratch = tempfile.TemporaryDirectory(prefix="cockpit-webhooks-test-")
root = Path(_scratch.name)
m.STATE, m.LOGS, m.RUN = root / "state", root / "logs", root / "run"
m.HOOK_CALLS = m.STATE / "webhook-calls.json"

# Webhooks: where the listener may accept calls, the services it starts, and the links it shows.
m.network_choices = lambda: [{"interface": "lo", "addresses": ["127.0.0.1"], "up": True},
                             {"interface": "tailscale0", "addresses": ["100.64.0.5", "fd7a::5"], "up": True}]
assert m.valid_binds(["iface:tailscale0", "addr:127.0.0.1", "iface:tailscale0"]) == ["addr:127.0.0.1", "iface:tailscale0"]
assert m.valid_binds(["all", "iface:lo"]) == ["all"]
for bad in ([], ["iface:eth9"], ["addr:198.51.100.1"], ["tailscale0"], "all"):
    try:
        m.valid_binds(bad)
    except RuntimeError:
        pass
    else:
        raise AssertionError(f"{bad} should be refused")
assert m.bind_addresses(["iface:tailscale0"]) == ["100.64.0.5", "fd7a::5"] and m.bind_addresses(["all"]) is None
urls = m.hook_urls({"tls": True, "port": 9091, "binds": ["iface:tailscale0"]}, "T" * 43)
assert urls == ["https://100.64.0.5:9091/hook/" + "T" * 43, "https://[fd7a::5]:9091/hook/" + "T" * 43], urls
text = m.hook_unit_text("x", {"kind": "command", "description": "Deploy", "user": "tester", "timeLimit": 15}, Path("/etc/cockpit-webhooks/webhooks/x.sh"))
assert "User=tester" in text and "RuntimeMaxSec=15min" in text and "ExecStart=/bin/sh /etc/cockpit-webhooks/webhooks/x.sh" in text
text = m.hook_unit_text("y", {"kind": "task", "description": "Trim", "task": "usertimer:tester:podman-auto-update.timer"}, None)
assert "ExecStart=/usr/bin/systemctl --user -M tester@ start podman-auto-update.service" in text and "User=" not in text
text = m.hook_unit_text("z", {"kind": "task", "description": "Trim", "task": "timer:fstrim.timer"}, None)
assert "ExecStart=/usr/bin/systemctl start fstrim.service" in text
print("Webhook binding, link and unit tests passed.")

# Moving over: from Settings (0.6) when that is where webhooks are, and from Scheduled Tasks 1.0 otherwise.
def place(name, mark):
    p = {"etc": root / name / "etc", "state": root / name / "state", "logs": root / name / "logs", "mark": mark,
         "listener": f"{name}-webhooks.service"}
    (p["etc"] / "webhooks").mkdir(parents=True)
    p["state"].mkdir(parents=True)
    return p
settings = place("settings", "# Managed by Cockpit Settings: Scheduled tasks.")
tasks = place("tasks", "# Managed by Cockpit Scheduled Tasks.")
units = root / "units"
units.mkdir()
m.OLD_PLACES = [settings, tasks]
m.ETC = root / "new"
m.HOOKS_FILE, m.HOOK_SCRIPTS, m.TASK_UNITS = m.ETC / "webhooks.json", m.ETC / "webhooks", units
m.has_systemd = lambda: False
m.log_change = lambda *a, **k: None
(tasks["etc"] / "webhooks" / "deploy.sh").write_text(f"#!/bin/sh\n{tasks['mark']} Webhook deploy.\ngit pull\n")
(tasks["etc"] / "webhooks" / "deploy.sh").chmod(0o750)
(tasks["etc"] / "webhooks.json").write_text('{"hooks": {"deploy": {"token": "x"}}, "listener": {"enabled": true}}')
(tasks["state"] / "webhook-calls.json").write_text('{"deploy": {"at": 1}}')
(units / "cockpit-hook-deploy.service").write_text(f"{tasks['mark']}\n[Service]\nExecStart=/bin/sh {tasks['etc']}/webhooks/deploy.sh\n")
(units / "cockpit-task-x.service").write_text(f"{tasks['mark']}\nExecStart=/bin/sh {tasks['etc']}/tasks/x.sh\n")  # a task: not ours
result = m.migrate()
assert (m.HOOK_SCRIPTS / "deploy.sh").read_text() == f"#!/bin/sh\n{m.TASK_MARK} Webhook deploy.\ngit pull\n"
assert (m.HOOK_SCRIPTS / "deploy.sh").stat().st_mode & 0o777 == 0o750 and not (tasks["etc"] / "webhooks").exists()
assert json.loads(m.HOOKS_FILE.read_text())["hooks"]["deploy"]["token"] == "x", "secret links stay the same"
assert m.HOOKS_FILE.stat().st_mode & 0o777 == 0o600 and m.HOOK_CALLS.exists()
assert f"ExecStart=/bin/sh {m.HOOK_SCRIPTS}/deploy.sh" in (units / "cockpit-hook-deploy.service").read_text()
assert str(tasks["etc"]) in (units / "cockpit-task-x.service").read_text(), "scheduled tasks' units are left alone"
assert any("updated 1 webhook units" in d for d in result["done"]), result
assert m.migrate() == {"done": []}, "a second run changes nothing"
print("Moving over from Settings and Scheduled Tasks tests passed.")
