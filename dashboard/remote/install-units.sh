#!/usr/bin/env bash
# Install the dashboard and bridge as systemd user units (felipearos/ralph#170).
#
# Renders the unit files beside this script into the user's unit directory
# (`${XDG_CONFIG_HOME:-~/.config}/systemd/user`), reloads the user manager, and
# prints the commands that enable them. It never enables, starts or lingers
# anything itself: that is the operator's step, once, at go-live.
#
# The units name the harness checkout as `@RALPH_HOME@`; this fills in the
# root of the checkout it lives in (`pwd -P`), written `%h/...` when it is under
# $HOME, so the units follow the checkout wherever it was cloned or moved. Run
# from a linked worktree, it names that repository's main checkout instead: a
# unit pointing into a worktree would break when the worktree is removed, which
# is also why it copies rather than symlinks. Rerun it after a pull that changes
# a unit file, or after moving the checkout; a rerun with nothing changed
# changes nothing.
#
# Usage: dashboard/remote/install-units.sh [--dashboard-only]
#   --dashboard-only   install ralph-dashboard.service alone (before the bridge exists)
set -euo pipefail

usage() { sed -n '18,19s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"; }

units=(ralph-dashboard.service ralph-bridge.service)
for arg in "$@"; do
  case "$arg" in
    --dashboard-only) units=(ralph-dashboard.service) ;;
    -h|--help) usage; exit 0 ;;
    *) echo "install-units: unknown argument: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

HERE="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd -P)"
SRC="$HERE/systemd"
ROOT="$(cd "$HERE/../.." && pwd -P)"
# A linked worktree's common git dir is the main checkout's `.git`.
if common="$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" &&
  [[ "$common" == */.git && -d "${common%/.git}" ]]; then
  ROOT="$(cd "${common%/.git}" && pwd -P)"
fi
# systemd splits ExecStart on whitespace and reads quotes and backslashes; a
# root that needs escaping is refused rather than half-escaped.
if [[ "$ROOT" =~ [[:space:]\\\"\'] ]]; then
  echo "install-units: refusing a harness path that needs escaping in a unit: $ROOT" >&2
  exit 2
fi
home="$(cd "$HOME" 2>/dev/null && pwd -P || true)"
if [[ -n "$home" && "$ROOT" == "$home" ]]; then
  unit_root="%h"
elif [[ -n "$home" && "$ROOT" == "$home"/* ]]; then
  rel="${ROOT#"$home"/}"
  unit_root="%h/${rel//%/%%}"
else
  unit_root="${ROOT//%/%%}"
fi
DEST="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

echo "install-units: harness root $ROOT"
mkdir -p "$DEST"
for unit in "${units[@]}"; do
  # Through a temp file in the same directory, so the manager never reads a
  # half-written unit.
  tmp="$DEST/.$unit.tmp"
  template="$(<"$SRC/$unit")"
  # The quoted replacement keeps a `&` in the path literal (bash 5.2's patsub_replacement).
  printf '%s\n' "${template//@RALPH_HOME@/"$unit_root"}" >"$tmp"
  chmod 0644 "$tmp"
  if cmp -s "$tmp" "$DEST/$unit"; then
    rm -f "$tmp"
    echo "install-units: $unit unchanged"
  else
    mv -f "$tmp" "$DEST/$unit"
    echo "install-units: installed $DEST/$unit"
  fi
done

systemctl --user daemon-reload

cat <<EOF

Installed; nothing was enabled or started. To run them as services:

  # A hand-launched or \`systemd-run\` dashboard holds the name or the port; stop it first.
  systemctl --user stop ralph-dashboard.service
  systemctl --user enable --now ${units[*]}
  loginctl enable-linger ${USER:-$(id -un)}

Logs: journalctl --user -u ralph-dashboard -f$( [[ ${#units[@]} -gt 1 ]] && printf '   journalctl --user -u ralph-bridge -f' )
EOF
