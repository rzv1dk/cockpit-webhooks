# Webhooks for Cockpit

A [Cockpit](https://cockpit-project.org/) plugin that gives another system (Home Assistant, a CI pipeline, a NAS, a phone shortcut) a secret link that runs something on this server: a command as a chosen account, or one of the server's scheduled tasks (a systemd timer). It appears under **System** in Cockpit's menu as **Webhooks**, with **Overview**, **Webhooks**, **Logs** and **Settings** in its sidebar, in the same layout as Settings, Scheduled Tasks, Network, Storage Console, Cloud Sync and Media Manager. It opens only with Cockpit's administrative access: in limited access it shows a lock screen and reads nothing.

## Shared with the other plugins

- **Version and one-click update in the title bar.** Next to the version number, the title bar shows whether it is the newest on GitHub (the latest release, or the main branch when that is newer). When it isn't, **Update to vX.Y.Z** installs it, with the progress in a dialog, then **Reload to finish update**. The check is kept for an hour. One-click updates need [Updates](https://github.com/rzv1dk/cockpit-updates), which installs the collection's installer.
- **Keep logs.** Every change is recorded, with who made it, in `/var/log/cockpit-webhooks`. On the Logs page, choose how long records are kept (7 days to a year, or forever; 90 days unless changed): older ones are deleted automatically. **Clear logs** deletes them all now and keeps one record saying who cleared them.
- **Export and import settings** (Settings): the webhooks, to keep or to load on another server. Secrets aren't included; imported webhooks get new secret links and signing secrets.

## Pages

### Overview

The first page: tiles for the number of webhooks, the listener (listening, not running or off, with its protocol and port), webhooks that failed on their last run, those running now and disabled ones, each opening the matching page; a warning naming any failed webhooks or a listener that should be running but isn't; and the latest calls (when, from where and the answer) and runs. **Version** (at the bottom) shows the installed version and the newest on GitHub (the latest release, or the main branch if it is newer; checked once an hour, or on **Check again**). When a newer one is there, **Update now** installs it with the Updates plugin's installer and shows its output; then **Reload Cockpit** loads it. Updating needs [Updates](https://github.com/rzv1dk/cockpit-updates) installed.

### Webhooks

**Webhooks** gives another system (Home Assistant, a CI pipeline, a NAS, a phone shortcut) a secret link that runs something on this server. Each webhook either runs its own commands as a chosen account, or starts one of the scheduled tasks (a systemd timer), and can have a time limit. It can be created, edited, enabled, disabled, run by hand, stopped and deleted, and **History** shows its recent calls (when, from which address, and the answer) and its runs with their output. **Copy link** copies the link with its secret; the list shows only the address and port. **Edit → Make a new secret link** replaces the secret, and the old link stops working.

- Call it with `curl -X POST LINK` (or GET, if the webhook allows it). It answers at once: `202 {"status": "started"}`, `409` if it is still running, `429` if called again within 2 seconds, `403` while disabled, and `404` for an unknown link (after a one-second pause, to slow guessing), `403 address not allowed` from an address outside its allowed sources, and `401` when a required signature is missing or wrong.
- **Signed calls** (optional, per webhook): the call must carry `X-Hub-Signature-256: sha256=` followed by the HMAC-SHA256 of the body with the webhook's signing secret, which is what GitHub sends when its webhook has a secret. Gitea's and Gogs' `X-Gitea-Signature` / `X-Gogs-Signature` work too. The secret is made for you or pasted in, and is kept with the other secrets.
- **Allowed sources** (optional, per webhook): addresses or networks, IPv4 or IPv6, such as `192.0.2.0/24`. Calls from anywhere else are refused.
- **Call data** (optional, for webhooks that run commands): name the fields to pass, and the command gets them as environment variables: `ref` becomes `$WEBHOOK_REF` and `repository.full_name` becomes `$WEBHOOK_REPOSITORY_FULL_NAME`. `$WEBHOOK_SOURCE` holds the caller's address. Fields are read from the query string, then the JSON body (dotted paths, with numbers for list items) or a form body (GitHub's form deliveries included). The field `body` gives the whole body, up to 64 KB, and other values are cut at 4 KB. Values are handed over as quoted data in a file only the webhook's account can read (`/run/cockpit-webhooks/call-data/NAME.env`), so they are never run, but quote them in the command (`"$WEBHOOK_REF"`), as with any input from outside.
- The **Listener** (on **Settings**) is off until turned on. Choose the port (default 9091), HTTPS with Cockpit's own certificate or plain HTTP (for a private network such as Tailscale, or behind a reverse proxy), and where it accepts calls: all addresses, whole interfaces (such as `tailscale0`, which follows its addresses if they change) or single addresses. It warns when the firewall blocks the port.
- The listener is a small service (`cockpit-webhooks.service`) that only checks the secret and starts the webhook's own service (`cockpit-hook-NAME.service`). The work runs in that service, with its account, time limit and journal. Webhook settings and secrets are in `/etc/cockpit-webhooks/webhooks.json`, readable only by root, and each webhook's commands (`/etc/cockpit-webhooks/webhooks/NAME.sh`) only by root and the webhook's account. The listener runs with systemd's sandboxing, handles up to 64 calls at once, and reads a call's body only for a known link. Every change is recorded in **Logs**, and removing Webhooks turns the listener off.
- Anyone who has a link can start that webhook, so keep links private, prefer a private network, and use HTTPS when calls cross a network you don't control.

### Logs

Webhook runs from the system journal, the calls the listener answered (when, from which address, and the answer), and every change made to webhooks and the listener with who made it, including changes made before Webhooks had its own plugin. Filter by type and time (the last hour to 30 days) and search; **Details** shows a change's full record.

### Settings

The **Listener**: whether calls are accepted, the port, HTTPS or HTTP, and which interfaces or addresses it listens on. **About** shows the version and where things are kept.

## Moving over

Webhooks were part of Settings (up to 0.6) and then, briefly, of Scheduled Tasks 1.0. Installing Webhooks moves them over by itself (`cockpit-webhooks-runner migrate`, safe to repeat): their commands to `/etc/cockpit-webhooks/webhooks`, their settings and secrets to `/etc/cockpit-webhooks/webhooks.json`, and their call history. Each webhook's service (`cockpit-hook-NAME.service`) points at the new folder, and the listener becomes `cockpit-webhooks.service`, staying on if it was on. Links and secrets stay the same, so callers don't need changing. Updating Settings or Scheduled Tasks with the installer brings Webhooks along when webhooks are set up.

## How it works

The pages run a root helper, `/usr/local/sbin/cockpit-webhooks-runner`, through Cockpit's administrative access. It takes requests as JSON, checks every value (names, accounts, ports, addresses) before using it, and records each change in `/var/log/cockpit-webhooks`, which Settings also shows in its Logs. The listener is the same helper running as a small service that only checks the secret and starts the webhook's own service.

## Install

The easiest way is **Updates → Plugins → Install** if you use [Settings](https://github.com/rzv1dk/cockpit-updates), which also updates and removes it. From the command line, for the account you sign in to Cockpit with:

```sh
curl -fsSL https://github.com/rzv1dk/cockpit-webhooks/releases/latest/download/install.sh | sh
```

It uses the installer shared by all the plugins, asks for `sudo`, installs the page into your account's Cockpit folder (`~/.local/share/cockpit/cockpit-webhooks`) and the helper into `/usr/local/sbin`, and moves existing webhooks over. Add `-s -- --remove` after `sh` to remove it: the listener is turned off, and webhooks' settings and logs are kept.

## Tests

`python3 tests/runner.test.py` checks where the listener accepts calls, the services it starts, the links it shows, who can read the files that hold secrets, what the listener refuses (bad lengths, too many calls at once, a silent HTTPS client), and moving webhooks over, in temporary folders. `python3 tests/ui/ui.test.py` opens the pages in headless Chrome against sample data (needs `pip install playwright` and Google Chrome; `UI_SHOTS=folder` saves screenshots). The release workflow runs both.

## Releases

Merging a change to `main` that raises `VERSION` publishes that version: once the tests pass, the workflow creates the `vX.Y.Z` tag and the release by itself. A push to `main` whose version already has a tag publishes nothing. Pushing a `vX.Y.Z` tag by hand still works.

Pushing a tag such as `v1.0.0` runs `.github/workflows/release.yml`: it checks syntax and that `VERSION`, `app.js`, the helper and the tag agree, runs the tests, and publishes `cockpit-webhooks-vX.Y.Z.tar.gz`, `install.sh` and `SHA256SUMS`, signed with a GitHub artifact attestation (`gh attestation verify FILE --repo rzv1dk/cockpit-webhooks`).

## License

Apache License 2.0.
