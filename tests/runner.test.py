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

# Signed calls, allowed source addresses, and passing the call's data to the command.
import hashlib, hmac, socket, subprocess, threading, time, urllib.request, urllib.error
assert m.clean_sources("192.0.2.0/24, 198.51.100.7 2001:db8::/32") == ["192.0.2.0/24", "198.51.100.7/32", "2001:db8::/32"]
for bad in ("192.0.2.300", "example.org", ["10.0.0.0/8"] * 51):
    try:
        m.clean_sources(bad)
    except RuntimeError:
        pass
    else:
        raise AssertionError(f"{bad} should be refused")
assert m.source_allowed([], "203.0.113.9") and m.source_allowed(["192.0.2.0/24"], "::ffff:192.0.2.44")
assert not m.source_allowed(["192.0.2.0/24"], "198.51.100.1") and m.source_allowed(["2001:db8::/32"], "2001:db8::1")
assert m.clean_fields("ref, repository.full_name body") == ["ref", "repository.full_name", "body"]
for bad in ("bad name!", "$(id)", ",".join(f"f{i}" for i in range(21))):
    try:
        m.clean_fields(bad)
    except RuntimeError:
        pass
    else:
        raise AssertionError(f"{bad} should be refused")
assert m.field_env("repository.full_name") == "WEBHOOK_REPOSITORY_FULL_NAME"
body = b'{"ref": "refs/heads/main", "repository": {"full_name": "example/site"}, "commits": [{"id": "abc"}], "n": 3}'
sig = "sha256=" + hmac.new(b"s3cret-signing-key", body, hashlib.sha256).hexdigest()
assert m.signature_ok("s3cret-signing-key", body, {"X-Hub-Signature-256": sig})
assert m.signature_ok("s3cret-signing-key", body, {"X-Gitea-Signature": sig[7:]})
assert not m.signature_ok("s3cret-signing-key", body + b" ", {"X-Hub-Signature-256": sig}) and not m.signature_ok("s3cret-signing-key", body, {})
assert not m.signature_ok("s3cret-signing-key", body, {"X-Hub-Signature-256": "sha256=\u00e9" * 3}), "other characters are a wrong signature, not an error"
values = m.call_values(["ref", "repository.full_name", "commits.0.id", "n", "branch", "missing", "commits"], body, "application/json", "branch=dev")
assert values == {"WEBHOOK_REF": "refs/heads/main", "WEBHOOK_REPOSITORY_FULL_NAME": "example/site", "WEBHOOK_COMMITS_0_ID": "abc",
                  "WEBHOOK_N": "3", "WEBHOOK_BRANCH": "dev", "WEBHOOK_COMMITS": '[{"id": "abc"}]'}, values
form = b"payload=" + urllib.request.quote(body).encode()
assert m.call_values(["ref"], form, "application/x-www-form-urlencoded", "") == {"WEBHOOK_REF": "refs/heads/main"}
# The values reach the command as data, never as code.
m.CALL_DATA = root / "run/call-data"
nasty = "it's $(touch /tmp/pwned) `id` \"quoted\"\nsecond line; rm -rf /"
m.write_call_data("deploy", "nobody-here", {"WEBHOOK_REF": nasty})
out = subprocess.run(["sh", "-c", f". {m.CALL_DATA}/deploy.env; printf %s \"$WEBHOOK_REF\""], capture_output=True, text=True).stdout
assert out == nasty and not Path("/tmp/pwned").exists(), out
print("Signature, source address and call data tests passed.")

# Saving a webhook with them.
m.ETC = root / "etc-save"
m.HOOKS_FILE, m.HOOK_SCRIPTS, m.TASK_UNITS = m.ETC / "webhooks.json", m.ETC / "webhooks", root / "units"
m.TASK_UNITS.mkdir(parents=True, exist_ok=True)
m.tool = lambda argv, text=None, timeout=30: subprocess.CompletedProcess(argv, 0, "", "")
m.task_accounts = lambda: ["root", "tester"]
m.log_change = lambda *a, **k: None
saved = m.hook_save({"name": "deploy", "kind": "command", "command": "echo \"$WEBHOOK_REF\"", "user": "tester",
                     "sources": "192.0.2.0/24", "signed": True, "passData": True, "fields": "ref repository.full_name"})
hook = m.hooks_data()["hooks"]["deploy"]
assert hook["sources"] == ["192.0.2.0/24"] and hook["signed"] and len(hook["signSecret"]) == 48 and hook["fields"] == ["ref", "repository.full_name"]
script = (m.HOOK_SCRIPTS / "deploy.sh").read_text()
assert f". {m.CALL_DATA}/deploy.env" in script and "WEBHOOK_REPOSITORY_FULL_NAME" in script and script.rstrip().endswith('echo "$WEBHOOK_REF"')
m.unit_properties = lambda *a, **k: {}
m.has_systemd = lambda: False
listed = m.list_hooks()["hooks"][0]
assert listed["command"] == 'echo "$WEBHOOK_REF"' and listed["signSecret"] == hook["signSecret"] and listed["fieldEnv"]["ref"] == "WEBHOOK_REF", listed
again = m.hook_save({"id": "deploy", "kind": "command", "command": "true", "user": "tester", "signed": True, "passData": False})
assert m.hooks_data()["hooks"]["deploy"]["signSecret"] == hook["signSecret"], "the secret is kept when the field is left empty"
assert ". " not in (m.HOOK_SCRIPTS / "deploy.sh").read_text().split("\n", 2)[2]
for bad in ({"signed": True, "signSecret": "short"}, {"passData": True, "fields": ""}, {"sources": "nope"}):
    try:
        m.hook_save({"id": "deploy", "kind": "command", "command": "true", "user": "tester", **bad})
    except RuntimeError:
        pass
    else:
        raise AssertionError(f"{bad} should be refused")
# Files that hold secrets are private from the start; scripts are readable by root and the webhook's account only.
assert m.HOOKS_FILE.stat().st_mode & 0o777 == 0o600 and not list(m.ETC.glob(".tmp-*"))
assert (m.HOOK_SCRIPTS / "deploy.sh").stat().st_mode & 0o777 == 0o700, "an unknown account's script stays root only"
assert m.script_access("root") == (0o700, (0, 0))
import pwd
other = next((e for e in pwd.getpwall() if e.pw_uid != 0), None)
if other:
    assert m.script_access(other.pw_name) == (0o750, (0, other.pw_gid))
(m.HOOK_SCRIPTS / "deploy.sh").chmod(0o755)  # as saved before 1.5.3
assert m.tighten_scripts() == ["limited 1 webhook scripts to root and their accounts"] and m.tighten_scripts() == []
assert (m.HOOK_SCRIPTS / "deploy.sh").stat().st_mode & 0o777 == 0o700
m.write_call_data("deploy", "nobody-here", {"WEBHOOK_REF": "x\ud800y"})  # odd text from a call is written, not a crash
assert (m.CALL_DATA / "deploy.env").stat().st_mode & 0o777 == 0o600
m.hook_save({"id": "deploy", "kind": "command", "command": "true", "user": "root", "signed": True, "passData": True, "fields": "ref"})
assert not (m.CALL_DATA / "deploy.env").exists(), "a former account's call data is never read as another account"
m.hook_save({"id": "deploy", "kind": "command", "command": "true", "user": "tester", "signed": True, "passData": True, "fields": "ref"})
print("Saving webhooks with signatures, sources and call data passed.")

# Export and import: secrets stay out; imported webhooks get new ones; same names only change when replacing.
exported = m.settings_export()
hook = next(h for h in exported["hooks"] if h["name"] == "deploy")
assert exported["plugin"] == "webhooks" and "token" not in hook and "signSecret" not in hook and hook["command"] == "true", hook
assert m.hooks_data()["hooks"]["deploy"]["token"] not in json.dumps(exported)
before = dict(m.hooks_data()["hooks"]["deploy"])
data = {**exported, "hooks": [{**hook, "description": "Changed"}, {**hook, "name": "deploy-copy", "signed": True, "command": 'echo "$WEBHOOK_REF"'},
                              {**hook, "name": "no-command", "command": ""}]}
result = m.settings_import({"data": data})
assert result["created"] == ["deploy-copy"] and result["skipped"] == ["deploy"] and [f["name"] for f in result["failed"]] == ["no-command"], result
copy = m.hooks_data()["hooks"]["deploy-copy"]
assert copy["token"] != before["token"] and copy["signed"] and len(copy["signSecret"]) == 48, "new link and secret"
result = m.settings_import({"data": data, "replace": True})
after = m.hooks_data()["hooks"]["deploy"]
assert "deploy" in result["updated"] and after["description"] == "Changed" and after["token"] == before["token"], "replacing keeps the link"
try:
    m.settings_import({"data": {"plugin": "scheduled-tasks", "hooks": []}})
    raise AssertionError("accepted another plugin's file")
except RuntimeError:
    pass
print("Export and import of webhooks tests passed.")

# The listener, for real over HTTP: unsigned, wrong source, and a good signed call whose data is written for the command.
with socket.socket() as s:
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
m.hook_save({"id": "deploy", "kind": "command", "command": "true", "user": "tester", "signed": True, "signSecret": "s3cret-signing-key",
             "passData": True, "fields": "ref", "sources": "127.0.0.0/8"})
data = m.hooks_data()
data["listener"] = {"enabled": True, "port": port, "tls": False, "binds": ["addr:127.0.0.1"]}
data["hooks"]["other"] = {**data["hooks"]["deploy"], "token": "O" * 43, "sources": ["192.0.2.0/24"], "signed": False, "passData": False}
m.save_hooks_data(data)
token = data["hooks"]["deploy"]["token"]
calls, started = [], []
m.record_call = lambda name, address, code: calls.append((name, code))
m.systemctl = lambda *a: "inactive"
real_run = m.subprocess.run
m.subprocess.run = lambda argv, **k: started.append(argv) or subprocess.CompletedProcess(argv, 0, "", "")
m.write_call_data = (lambda real: lambda name, user, values: real(name, "root", values))(m.write_call_data)
threading.Thread(target=m.webhook_serve, daemon=True).start()
time.sleep(0.5)


def post(path, payload, headers=None):
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=payload, method="POST",
                                     headers={"Content-Type": "application/json", **(headers or {})})
    try:
        return urllib.request.urlopen(request, timeout=10).status
    except urllib.error.HTTPError as e:
        return e.code


assert post(f"/hook/{token}", body) == 401
assert post("/hook/" + "O" * 43, body) == 403
assert post(f"/hook/{token}", body, {"X-Hub-Signature-256": sig}) == 202
assert calls == [("deploy", 401), ("other", 403), ("deploy", 202)], calls
assert started == [["systemctl", "start", "--no-block", "cockpit-hook-deploy.service"]], started
env = (m.CALL_DATA / "deploy.env").read_text()
assert "export WEBHOOK_REF=refs/heads/main" in env and "export WEBHOOK_SOURCE=127.0.0.1" in env, env
m.subprocess.run = real_run
print("Listener: signature, source address and call data over HTTP passed.")

# A length the listener won't read: refused before anything is read.
for length in (b"-1", b"abc", b"2000000"):
    with socket.create_connection(("127.0.0.1", port), timeout=10) as c:
        c.sendall(b"POST /hook/" + token.encode() + b" HTTP/1.0\r\nContent-Length: " + length + b"\r\n\r\n")
        answer = c.makefile("rb").read()  # the whole answer; the listener closes after it
    assert answer.startswith(b"HTTP/1.0 400" if length != b"2000000" else b"HTTP/1.0 413"), (length, answer)
print("Listener: refuses a bad or too large length.")

# HTTPS: a client that connects and says nothing doesn't hold up the others.
import shutil, ssl
if shutil.which("openssl"):
    certs = root / "certs"
    certs.mkdir()
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", str(certs / "0-test.key"), "-out",
                    str(certs / "0-test.cert"), "-days", "1", "-subj", "/CN=localhost"], check=True, capture_output=True)
    m.COCKPIT_CERTS = certs
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        tls_port = s.getsockname()[1]
    data = m.hooks_data()
    data["listener"] = {"enabled": True, "port": tls_port, "tls": True, "binds": ["addr:127.0.0.1"]}
    m.save_hooks_data(data)
    threading.Thread(target=m.webhook_serve, daemon=True).start()
    time.sleep(0.5)
    silent = socket.create_connection(("127.0.0.1", tls_port))
    context = ssl.create_default_context()
    context.check_hostname, context.verify_mode = False, ssl.CERT_NONE
    try:
        urllib.request.urlopen(urllib.request.Request(f"https://127.0.0.1:{tls_port}/hook/" + "N" * 43, data=b"", method="POST"),
                               context=context, timeout=10)
        raise AssertionError("an unknown link was accepted")
    except urllib.error.HTTPError as e:
        assert e.code == 404, e.code
    silent.close()
    print("Listener: a silent HTTPS client doesn't hold up other calls.")
else:
    print("Listener: HTTPS test skipped (no openssl).")

# Calls handled at once are capped: past the cap a connection is closed at once, and the slots come back.
m.MAX_CONNECTIONS = 2
with socket.socket() as s:
    s.bind(("127.0.0.1", 0))
    cap_port = s.getsockname()[1]
data = m.hooks_data()
data["listener"] = {"enabled": True, "port": cap_port, "tls": False, "binds": ["addr:127.0.0.1"]}
m.save_hooks_data(data)
threading.Thread(target=m.webhook_serve, daemon=True).start()
time.sleep(0.5)
held = [socket.create_connection(("127.0.0.1", cap_port)) for _ in range(2)]
time.sleep(0.3)
with socket.create_connection(("127.0.0.1", cap_port), timeout=5) as extra:
    assert extra.recv(10) == b"", "a connection past the cap is closed"
for c in held:
    c.close()
time.sleep(0.3)
with socket.create_connection(("127.0.0.1", cap_port), timeout=10) as c:
    c.sendall(b"GET /nothing HTTP/1.0\r\n\r\n")
    assert c.makefile("rb").read().startswith(b"HTTP/1.0 404")
print("Listener: calls handled at once are capped.")
