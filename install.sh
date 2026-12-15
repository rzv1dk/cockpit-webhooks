#!/bin/sh
# Install or update Webhooks for Cockpit (secret links that run a command or start a scheduled
# task) with the installer shared by every plugin in
# this collection (cockpit-settings's install-all.sh), for one Cockpit account:
#
#   curl -fsSL https://github.com/rzv1dk/cockpit-webhooks/releases/latest/download/install.sh | sh
#
# It asks for sudo. Options after "sh -s --": --user NAME (default: you), --remove.
set -eu
PLUGIN="webhooks"
user="${SUDO_USER:-$(id -un)}" mode="--only"
while [ $# -gt 0 ]; do
    case "$1" in
        --user) [ $# -ge 2 ] || { echo "install.sh: --user needs a name" >&2; exit 1; }; user=$2; shift ;;
        --remove) mode="--remove" ;;
        -h|--help) sed -n '2,9p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) echo "install.sh: unknown option $1" >&2; exit 1 ;;
    esac
    shift
done
[ "$user" != root ] || { echo "install.sh: name the Cockpit account you sign in with: --user NAME" >&2; exit 1; }
command -v curl >/dev/null 2>&1 || { echo "install.sh: curl is required" >&2; exit 1; }
SUDO=""
[ "$(id -u)" = 0 ] || SUDO="sudo"
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT INT TERM
curl -fsSL --proto '=https' --tlsv1.2 -o "$tmp" "https://raw.githubusercontent.com/rzv1dk/cockpit-settings/main/install-all.sh"
sh -n "$tmp"
$SUDO sh "$tmp" --user "$user" "$mode" "$PLUGIN"
