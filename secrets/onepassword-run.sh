#!/usr/bin/env bash
# bash secrets/onepassword-run.sh <vault> <item> -- <cmd> [args…]
#
# Runs <cmd> with the fields of the 1Password item <item> in <vault> exported
# — the 1password runner's `doppler run` (felipearos/software-factory#166),
# read through the host's `op` sign-in. As with `doppler run`, a field
# overrides a variable already set.
#
# The read is `bun secrets/onepassword.ts export`, so bash and the
# SecretSource read the item the same way. When it fails (unreadable 4) this
# exits with its status, its one stderr line already out, and runs nothing: a
# command started without its secrets fails later and less legibly.
#
# A value never reaches the argv of any process (no `env KEY=value`), is never
# echoed, and is never traced.
set +x
set -uo pipefail

usage() {
  echo "usage: bash secrets/onepassword-run.sh <vault> <item> -- <cmd> [args...]" >&2
  exit 2
}

[[ $# -ge 4 && -n "$1" && -n "$2" && "$3" == "--" ]] || usage
vault=$1
item=$2
shift 3

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# A process substitution's exit status is otherwise lost, so the exporter's
# own status rides in as two trailing records: an empty one, then the number.
# The empty one keeps a record the exporter left unterminated from merging
# into the status.
records=()
mapfile -d '' records < <(
  bun --no-env-file "$here/onepassword.ts" export "$vault" "$item"
  printf '\0%d\0' "$?"
)
count=${#records[@]}
if ((count < 2)) || [[ -n "${records[count - 2]}" || ! "${records[count - 1]}" =~ ^[0-9]+$ ]]; then
  echo "onepassword-run: could not read the exporter's output for $vault/$item" >&2
  exit 1
fi
status=${records[count - 1]}
if ((status != 0)); then
  exit "$status"
fi

for ((i = 0; i < count - 2; i++)); do
  record=${records[i]}
  key=${record%%=*}
  if [[ "$record" != *=* || ! "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
    echo "onepassword-run: record $((i + 1)) from $vault/$item is not KEY=value" >&2
    exit 1
  fi
  # `export` is a builtin: the value goes into this shell's environment
  # without passing through any process's argv.
  export "$key=${record#*=}"
done

exec "$@"
