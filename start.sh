#!/usr/bin/env bash
# Start this worktree's loop as a detached, frontier-gated supervisor.
set -euo pipefail
RALPH_HOME="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd -P)"
# shellcheck source=project.sh
. "${RALPH_HOME}/loop/project.sh"

# The poll interval, from the loop's ROLE when the operator names none. A
# triager's gate answers "what has nobody looked at", which cannot change as
# fast as a coder's frontier, so polling both at 300s spends GitHub reads on an
# answer that has not moved (`roles/roles.ts`'s `pollSeconds`).
#
# Asked here rather than in `ralph.sh` because an empty RALPH_WAIT_FOR_WORK
# there means UNGATED — a default applied inside it would silently turn a
# one-shot run into a waiting one.
#
# Best-effort, and 300 stays the fallback: the name is resolved as `ralph.sh`
# resolves it — the environment, then `.ralph/loop-name`, then the roster's
# first loop, which `--poll-seconds-of` applies when given no name. A roster
# that does not carry the name, or a harness too old to answer, leaves the
# number this script has always used. Starting a supervisor must not depend on
# a nicety.
#
# The name is resolved whatever the interval, because it also names the
# supervisor's systemd unit below.
START_LOOP_NAME="${RALPH_LOOP_NAME:-}"
if [ -z "$START_LOOP_NAME" ] && [ -r .ralph/loop-name ]; then
  START_LOOP_NAME="$(tr -d '[:space:]' < .ralph/loop-name || true)"
fi
WAIT_SECONDS="${RALPH_WAIT_FOR_WORK:-}"
if [ -z "$WAIT_SECONDS" ]; then
  WAIT_SECONDS="$(bun "${RALPH_HOME}/loop/project-config.ts" --poll-seconds-of ${START_LOOP_NAME:+"$START_LOOP_NAME"} 2>/dev/null || true)"
  [[ "$WAIT_SECONDS" =~ ^[1-9][0-9]*$ ]] || WAIT_SECONDS=300
fi
# The iteration cap, likewise from the ROLE (`roles/roles.ts`'s
# `maxIterations`): a coder stops after 50, the event-driven roles run uncapped
# (0). RALPH_MAX_ITERATIONS overrides it for one launch; 50 stays the fallback
# when the roster cannot answer.
MAX_ITERATIONS="${RALPH_MAX_ITERATIONS:-}"
if [ -z "$MAX_ITERATIONS" ]; then
  MAX_ITERATIONS="$(bun "${RALPH_HOME}/loop/project-config.ts" --max-iterations-of ${START_LOOP_NAME:+"$START_LOOP_NAME"} 2>/dev/null || true)"
  [[ "$MAX_ITERATIONS" =~ ^[0-9]+$ ]] || MAX_ITERATIONS=50
fi
LOG=".ralph/logs/loop.stdout"
LOCK=".ralph/logs/supervisor.lock"
PID_FILE=".ralph/logs/supervisor.pid"

if [[ ! "$WAIT_SECONDS" =~ ^[1-9][0-9]*$ ]]; then
  echo "RALPH_WAIT_FOR_WORK must be a positive integer; got '${WAIT_SECONDS}'." >&2
  exit 1
fi
if [[ ! "$MAX_ITERATIONS" =~ ^(0|[1-9][0-9]*)$ ]]; then
  echo "RALPH_MAX_ITERATIONS must be a whole number (0 for no cap); got '${MAX_ITERATIONS}'." >&2
  exit 1
fi

mkdir -p .ralph/logs
exec 9>"$LOCK"
# A short wait, not none: the dashboard's recovery poll holds this lock for
# the second it applies retry, abandon or release, so that no supervisor can
# start under it — and a Start pressed in that second should start, not
# report a supervisor that is not there.
if ! flock -w 2 9; then
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  echo "Ralph supervisor already running${pid:+ (pid ${pid})}."
  exit 0
fi

# A free lock does not prove no supervisor lives: a wrapper killed on its own
# (the lock is the wrapper's) leaves its supervisor running, on either launch
# path. Starting a second one beside it would run two loops on one worktree,
# and on the systemd path the stale-unit stop below would kill the live one.
# Modelled on `supervisorPidMatches` in `loop/loop-state.ts`, with one difference:
# where that answers `unknown` for an unreadable /proc, this has to decide, and
# it refuses the start when the pid still answers kill -0 (only our own
# processes do), since a second supervisor is worse than a start not taken.
supervisor_alive() {
  local pid="$1" args="" arg cwd="" named=""
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  # Unreadable /proc cannot tell; a pid that answers kill -0 may then be the
  # live supervisor, and refusing a start is the safe side of that doubt.
  # The braces silence the redirection's own failure, which `2>/dev/null` on
  # the command does not: bash would print it, and the dashboard reads a
  # failed start's first stderr line as its reason.
  if ! args="$({ tr '\0' '\n' < "/proc/${pid}/cmdline"; } 2>/dev/null)"; then
    kill -0 "$pid" 2>/dev/null && return 0
    return 1
  fi
  while IFS= read -r arg; do
    # A shell running `-c` whose command merely mentions ralph.sh is not one.
    [ "$arg" = "-c" ] && return 1
    if [ "$arg" = "ralph.sh" ] || [[ "$arg" == */ralph.sh ]]; then named=1; fi
  done <<< "$args"
  [ -n "$named" ] || return 1
  if ! cwd="$(realpath "/proc/${pid}/cwd" 2>/dev/null)"; then
    kill -0 "$pid" 2>/dev/null && return 0
    return 1
  fi
  [ "$cwd" = "$(pwd -P)" ]
}
recorded_pid="$(cat "$PID_FILE" 2>/dev/null || true)"
recorded_pid="${recorded_pid//[[:space:]]/}"
if supervisor_alive "$recorded_pid"; then
  echo "Ralph supervisor already running (pid ${recorded_pid})."
  exit 0
fi
: > "$PID_FILE"

log_line() {
  printf 'start.sh: %s\n' "$*" >> "$LOG" 2>/dev/null || true
}

# The supervisor gets a transient systemd user scope of its own where a user
# manager answers. Launched from the dashboard it would otherwise sit in the
# dashboard unit's cgroup, so memory pressure there (oomd) or a stop of the
# dashboard would take every loop down with it. The name is the project and
# the loop, so a second start finds the first one's unit.
UNIT_PROJECT="${RALPH_PROJECT_ID:-}"
[ -n "$UNIT_PROJECT" ] || UNIT_PROJECT="${PWD##*/}"
UNIT_LOOP="${START_LOOP_NAME:-ralph}"
# A project's other repositories run the same loops under the same id (#920), so
# a supervisor in one names its unit with the repository's key too. The home
# repository's keeps its name, and a checkout with no marker is asked nothing.
UNIT_REPO=""
if [ -f "$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)/ralph-project.json" ]; then
  UNIT_REPO="$(bun "${RALPH_HOME}/projects/projects.ts" sibling-key 2>/dev/null || true)"
  UNIT_REPO="${UNIT_REPO:+-${UNIT_REPO}}"
fi
UNIT="ralph-loop-${UNIT_PROJECT//[^A-Za-z0-9_.-]/-}-${UNIT_LOOP//[^A-Za-z0-9_.-]/-}${UNIT_REPO//[^A-Za-z0-9_.-]/-}"
SCOPE="${UNIT}.scope"
# All loops of the host run inside this one slice, which carries the memory
# limit they share (#957): a limit on each scope would not bound the total. No
# dash in the name, because systemd reads one as nesting: `ralph-loops.slice`
# would sit inside a second slice, `ralph.slice`.
LOOP_SLICE="ralphloops.slice"

# Every question to systemd has a time limit. A user manager that is stalled, as
# after a boot on a loaded host, answers none of them, and `systemctl` alone
# waits longer than the dashboard's 30 s start timeout, which would then kill
# this script before it had launched anything.
# The calls of one step take their time from one budget, `added_ms`, however
# many of them hang. The last 100 ms of a call are for killing it. The steps:
# whether a manager answers (3 s), the first unit name (2 s), then the slice and
# the second name together (6 s).
# RALPH_START_WAIT_FACTOR exists for start.test.ts: it stretches these limits
# where a test's fake command is only slow to spawn on a loaded host.
wait_factor="${RALPH_START_WAIT_FACTOR:-1}"
[[ "$wait_factor" =~ ^[1-9][0-9]?$ ]] || wait_factor=1
added_ms=0

# Runs a command and leaves what it printed in `answer`. Not `x="$(…)"` at the
# call: that would run in a subshell and lose what it took from the budget.
#   bounded <ms> <command…>   at most that long, and never past the budget;
#                             124 when it was cut short or there was none left,
#                             137 when it had to be killed
answer=""
bounded() {
  local cap=$(($1 * wait_factor)) began took status=0
  shift
  answer=""
  if [ "$cap" -gt $((added_ms - 100)) ]; then cap=$((added_ms - 100)); fi
  [ "$cap" -gt 0 ] || return 124
  began="${EPOCHREALTIME//[!0-9]/}"
  # The braces silence bash's own "Killed" line, as in supervisor_alive.
  { answer="$(timeout -k 0.1 "$(printf '%d.%03d' $((cap / 1000)) $((cap % 1000)))" "$@" 2>/dev/null)" || status=$?; } 2>/dev/null
  took=$(((${EPOCHREALTIME//[!0-9]/} - began) / 1000))
  # A clock set back must not add to the budget.
  if [ "$took" -gt 0 ]; then added_ms=$((added_ms - took)); fi
  return "$status"
}

# RALPH_LOOP_SCOPE=off is how the test suite keeps the real start.sh from
# creating, or stopping, ralph-loop-* units on the host of the live loops.
#
# A manager that gives no answer in time is not a missing one. The loop is then
# launched without it, and moved into the slice once it answers.
scope_unavailable=""
manager_stalled=""
if [ "${RALPH_LOOP_SCOPE:-}" = "off" ]; then
  scope_unavailable="RALPH_LOOP_SCOPE=off"
elif ! command -v systemd-run >/dev/null 2>&1; then
  scope_unavailable="systemd-run not on PATH"
else
  added_ms=$((3100 * wait_factor))
  status=0
  bounded 3000 systemctl --user show-environment || status=$?
  case "$status" in
    0) ;;
    124 | 137)
      scope_unavailable="the systemd user manager is stalled"
      manager_stalled=1 ;;
    *) scope_unavailable="no systemd user manager answers" ;;
  esac
fi

# One launch of the wrapper, with "$@" (systemd-run and its options, or
# nothing) between setsid and bash. nohup, setsid and systemd-run --scope all
# exec, so $wrapper is the wrapper bash itself and stays its group's leader:
# the group kill below and Stop now reach the supervisor through it.
launch() {
  nohup setsid "$@" bash -c '
    pid_file="$1"
    shift
    "$@" 9>&- &
    supervisor=$!
    printf "%s\n" "$supervisor" > "$pid_file"
    wait "$supervisor"
  ' bash "$PID_FILE" env RALPH_WAIT_FOR_WORK="$WAIT_SECONDS" \
    "${RALPH_HOME}/ralph.sh" "$MAX_ITERATIONS" >> "$LOG" 2>&1 < /dev/null &
  wrapper=$!
}

# Polls for the published pid, up to $1 tries 0.05 s apart (40, 2 s, by
# default), and stops early once the wrapper is gone.
await_pid() {
  local tries="${1:-40}" try
  pid=""
  for ((try = 0; try < tries; try++)); do
    IFS= read -r pid < "$PID_FILE" || pid=""
    [ -n "$pid" ] && break
    if ! kill -0 "$wrapper" 2>/dev/null; then
      break
    fi
    sleep 0.05
  done
  # The wrapper may publish and exit between the read and the kill -0 above.
  if [ -z "$pid" ]; then
    IFS= read -r pid < "$PID_FILE" || pid=""
  fi
}

# What the scope $1 holds, in `scope_state`.
#   free     no such unit
#   own      this worktree's live supervisor, its pid in `held_pid`
#   other    a live supervisor of another worktree
#   stale    a unit with no supervisor left in it
#   unknown  systemctl did not answer
# A unit name is not proof of ownership: a second worktree of one project with
# no loop name of its own also defaults to `ralph`, two projects can both have
# a `rafa-loop`, and `-` joins parts that may contain `-`. Stopping a scope
# with a supervisor in it would kill another loop. Orphans of a dead supervisor
# (claude, vitest, a build) are not supervisors, so they do not hold the name.
# A cgroup that cannot be read counts as another's: not stopping is the safe
# side. `unknown` launches, because a loop always starts, but only once
# `exit_if_running` found no supervisor of this worktree.
probe_scope() {
  local scope="$1" procs proc args arg named
  held_pid=""
  scope_state="unknown"
  bounded 1000 systemctl --user show -p LoadState --value "$scope" || return 0
  scope_state="free"
  [ "$answer" = "loaded" ] || return 0
  scope_state="unknown"
  bounded 1000 systemctl --user show -p ControlGroup --value "$scope" || return 0
  scope_state="stale"
  # A loaded unit with no cgroup has nothing running in it.
  [ -n "$answer" ] || return 0
  # RALPH_CGROUP_ROOT exists for start.test.ts, which cannot fake /sys/fs/cgroup.
  procs="${RALPH_CGROUP_ROOT:-/sys/fs/cgroup}${answer}/cgroup.procs"
  if [ ! -r "$procs" ]; then
    scope_state="other"
    return 0
  fi
  while IFS= read -r proc; do
    [[ "$proc" =~ ^[1-9][0-9]*$ ]] || continue
    args="$({ tr '\0' '\n' < "/proc/${proc}/cmdline"; } 2>/dev/null)" || continue
    named=""
    while IFS= read -r arg; do
      [ "$arg" = "-c" ] && { named=""; break; }
      if [ "$arg" = "ralph.sh" ] || [[ "$arg" == */ralph.sh ]]; then named=1; fi
    done <<< "$args"
    if [ -n "$named" ]; then
      if [ "$({ realpath "/proc/${proc}/cwd"; } 2>/dev/null || true)" = "$(pwd -P)" ]; then
        scope_state="own"
        held_pid="$proc"
      else
        scope_state="other"
      fi
      return 0
    fi
  # Through cat: a scope can be gone by now, and a redirection that fails would
  # end the whole start under `set -e`.
  done < <(cat "$procs" 2>/dev/null)
}

# This worktree's own supervisor, which its pid file lost: it runs.
exit_if_own() {
  [ "$scope_state" = "own" ] || return 0
  printf '%s\n' "$held_pid" > "$PID_FILE"
  echo "Ralph supervisor already running (pid ${held_pid})."
  exit 0
}

# The same question for when systemd did not answer it: a supervisor of this
# worktree among the host's processes, by the rule `probe_scope` uses.
exit_if_running() {
  local proc
  while IFS= read -r proc; do
    if supervisor_alive "$proc"; then
      scope_state="own"
      held_pid="$proc"
      exit_if_own
    fi
  done < <(pgrep -f 'ralph\.sh' 2>/dev/null)
}

# Sets the limit all loops share on their slice (#957). Every start sets it
# again, so a changed setting holds for all of them from the next start of any.
# Nothing here is fatal: a loop with no limit beats a loop that did not start.
limit_set=""
limit_loop_memory() {
  local high="50%" swap="25%" key value status=0
  # The kill of last resort goes first, so that the limit is never on without
  # it: loops held at the limit with nothing left to reclaim would wait all
  # night. systemd-oomd then ends one loop's scope and the dashboard starts it
  # again. Five minutes, because Fedora's default for every user slice kills
  # after 20 seconds of exactly the pressure the limit makes. The duration
  # needs systemd 257; without it, no kill beats a 20-second one.
  # Only a refusal says that. A call cut short (124, or 137 when it had to be
  # killed) was slow: the manager may still apply it, and turning the kill off
  # then would take it from every loop already running.
  bounded 1000 systemctl --user set-property --runtime "$LOOP_SLICE" \
      ManagedOOMMemoryPressure=kill ManagedOOMMemoryPressureLimit=80% ManagedOOMMemoryPressureDurationSec=5min || status=$?
  case "$status" in
    0) ;;
    124 | 137) log_line "kill of last resort on ${LOOP_SLICE} not confirmed: systemctl was too slow" ;;
    *)
      log_line "systemd refused the kill of last resort on ${LOOP_SLICE}; turning it off there"
      bounded 1000 systemctl --user set-property --runtime "$LOOP_SLICE" ManagedOOMMemoryPressure=auto \
        || log_line "could not turn it off either" ;;
  esac

  if bounded 2000 bun "${RALPH_HOME}/loop/loop-memory.ts" \
    && [[ "$answer" =~ ^(infinity|[0-9]+[%G])\ (infinity|[0-9]+[%G])$ ]]; then
    high="${BASH_REMATCH[1]}"
    swap="${BASH_REMATCH[2]}"
  else
    # The limits of a running slice hold for every loop in it, so a CLI that
    # did not answer must not replace them. (A bad settings file is an answer:
    # it reads as the default.) The word decides, not the exit
    # code: that is also non-zero when no manager answered.
    bounded 1000 systemctl --user is-active "$LOOP_SLICE" || true
    case "$answer" in
      inactive | failed)
        log_line "could not read the loopMemory setting; using the default memory limit" ;;
      "")
        log_line "could not read the loopMemory setting, nor whether ${LOOP_SLICE} is active; memory limit not confirmed"
        return 0 ;;
      *)
        log_line "could not read the loopMemory setting; leaving the memory limit of the active ${LOOP_SLICE} as it is"
        return 0 ;;
    esac
  fi

  # Bytes, so the result does not depend on what a systemd version takes a
  # swap percentage of. With no SwapTotal to read, systemd's reading is left.
  if [[ "$swap" == *% ]]; then
    while read -r key value _; do
      if [ "$key" = "SwapTotal:" ] && [[ "$value" =~ ^[0-9]+$ ]]; then
        swap=$((value * 1024 * ${swap%\%} / 100))
        break
      fi
    done < <(cat /proc/meminfo 2>/dev/null)
  fi
  # No MemoryMax: a kill in the middle of an iteration costs more than a slow
  # one. The swap limit is what keeps MemoryHigh from pushing the loops into
  # swap, which slows the whole host.
  if bounded 1000 systemctl --user set-property --runtime "$LOOP_SLICE" "MemoryHigh=${high}" "MemorySwapMax=${swap}"; then
    limit_set=1
    log_line "memory limit of ${LOOP_SLICE}: MemoryHigh=${high} MemorySwapMax=${swap}"
  else
    log_line "could not set the limit of ${LOOP_SLICE}; memory limit not confirmed"
  fi
}

# A second name for when another worktree's loop holds the first, such as
# another project's `rafa-loop`: without it the loop would run outside the
# slice (#957). Named by the worktree's real path, so only this one has it.
path_hash="$(printf '%s' "$(pwd -P)" | sha256sum || true)"
SECOND_UNIT="${UNIT}-${path_hash:0:8}"
SECOND_SCOPE="${SECOND_UNIT}.scope"

if [ -n "$manager_stalled" ]; then exit_if_running; fi
if [ -z "$scope_unavailable" ]; then
  first_scope="$SCOPE"

  # Both names are looked at before anything is stopped or launched: this
  # worktree's loop may run under the second while the first is free again.
  added_ms=$((2100 * wait_factor))
  probe_scope "$SCOPE"
  exit_if_own
  first_state="$scope_state"
  added_ms=$((6000 * wait_factor))
  probe_scope "$SECOND_SCOPE"
  exit_if_own
  second_state="$scope_state"
  if [ "$first_state" = "unknown" ] || [ "$second_state" = "unknown" ]; then exit_if_running; fi

  if [ "$first_state" = "other" ]; then
    if [ "$second_state" = "other" ]; then
      scope_unavailable="units ${SCOPE} and ${SECOND_SCOPE} each hold a live supervisor this worktree does not own"
    else
      log_line "unit ${SCOPE} holds a live supervisor this worktree does not own; using ${SECOND_SCOPE}"
      UNIT="$SECOND_UNIT"
      SCOPE="$SECOND_SCOPE"
    fi
  elif [ "$first_state" = "stale" ]; then
    # The supervisor is gone, yet its unit can be held: a kill -9 on it leaves
    # its children (claude, vitest) alive in the scope, and systemd-run would
    # refuse the name. Never fatal — the fallback launch below catches a name
    # still held.
    # Bounded: a scope stop waits out its children's SIGTERM (90 s by
    # default), longer than the dashboard waits for this script. A stop cut
    # short goes on in the manager, and the name stays held until it is done,
    # so the loop takes its second one rather than run outside the slice.
    if timeout 8 systemctl --user stop "$SCOPE" >> "$LOG" 2>&1; then
      log_line "stopped stale unit ${SCOPE} left by a dead supervisor"
    else
      log_line "could not stop stale unit ${SCOPE}; launching anyway"
      if [ "$second_state" = "free" ]; then
        UNIT="$SECOND_UNIT"
        SCOPE="$SECOND_SCOPE"
      fi
    fi
    bounded 500 systemctl --user reset-failed "$first_scope" || true
  fi
fi

if [ -z "$scope_unavailable" ]; then
  limit_loop_memory
  # After the limit, so that a slow stop cannot use up the limit's time. Under
  # the first name too: what a dead supervisor left would work on beside the
  # new one in this same worktree.
  if [ "$second_state" = "stale" ]; then
    if bounded 6000 systemctl --user stop "$SECOND_SCOPE"; then
      log_line "stopped stale unit ${SECOND_SCOPE} left by a dead supervisor"
    else
      log_line "could not stop stale unit ${SECOND_SCOPE} in time; launching anyway"
    fi
    bounded 500 systemctl --user reset-failed "$SECOND_SCOPE" || true
  fi
fi

# The cgroup a process runs in; nothing when it cannot be read.
# RALPH_PROC_ROOT exists for start.test.ts, whose fake manager moves nothing.
cgroup_of() {
  local line
  while IFS= read -r line; do
    if [[ "$line" == 0::* ]]; then printf '%s' "${line#0::}"; fi
  done < <(cat "${RALPH_PROC_ROOT:-/proc}/$1/cgroup" 2>/dev/null)
}

# The process $2 and everything below it that still sits in the cgroup $1. What
# sits in another one was put there on purpose, such as an eval run's scope.
loop_processes_in() {
  local proc
  while IFS= read -r proc; do
    if [ "$(cgroup_of "$proc")" = "$1" ]; then printf '%s\n' "$proc"; fi
  done < <(ps -eo pid=,ppid= | awk -v root="$2" '
    { parent[$1] = $2 }
    END {
      for (proc in parent) {
        for (up = proc; up in parent && up > 1; up = parent[up]) {
          if (up == root) { print proc; break }
        }
      }
    }')
}

# The parent of a process, and when it started, in clock ticks since the boot:
# with the pid, the start says which process it is. Both empty once it is gone.
read_process() {
  local stat
  stat="$(cat "/proc/$1/stat" 2>/dev/null)"
  # The fields after the name, which is in brackets and can hold spaces.
  # shellcheck disable=SC2086
  set -- ${stat##*) }
  parent="${2:-}"
  started="${20:-}"
}
# Whether the process with pid $1 is still the one that started at $2. Never for
# an empty $2: that process was gone before it was read.
same_process() {
  local parent started
  read_process "$1"
  [ -n "$2" ] && [ "$started" = "$2" ]
}

# Moves a loop that started outside the slice into a scope of its own there
# (#1301). Launched from the dashboard it would otherwise stay in that unit's
# cgroup and share its much smaller memory limit.
# Runs in the background and holds up nothing, so it can wait out a manager that
# was too slow for the start: it asks until the manager answers, then for the
# move. A refusal is final. A move with no answer may still be carried out, so
# it is looked for, and asked again. Ends with the loop, and after 15 minutes at
# the latest (RALPH_MOVE_WAIT_SECONDS exists for start.test.ts).
# Takes the worktree's second unit name: the first may be what systemd-run was
# refused, or still belong to its request, which the manager has yet to read.
move_into_slice() {
  local from now try why status proc parent started wrapper_born born root pids pause=1 until="${RALPH_MOVE_WAIT_SECONDS:-900}"
  [[ "$until" =~ ^[0-9]{1,5}$ ]] || until=900
  until=$((SECONDS + until))
  await_pid 600
  [ -n "$pid" ] || return 0
  # Which processes these are, before any wait: the loop can end at any time,
  # even before this, and its pids then go to other programs, which the manager
  # would move just the same. A supervisor is its wrapper's child.
  read_process "$wrapper"
  wrapper_born="$started"
  read_process "$pid"
  born="$started"
  if [ -z "$born" ] || [ "$parent" != "$wrapper" ]; then return 0; fi
  from="$(cgroup_of "$pid")"
  while :; do
    status=124
    if timeout -k 1 10 systemctl --user show-environment >/dev/null 2>&1; then
      # Before the move, so that a slice this creates is not without its limit.
      if [ -z "$limit_set" ]; then
        added_ms=$((6000 * wait_factor))
        limit_loop_memory
      fi
      same_process "$pid" "$born" || return 0
      # A wrapper killed on its own leaves its supervisor running.
      root="$wrapper"
      pids=("$wrapper" "$pid")
      if ! same_process "$wrapper" "$wrapper_born"; then
        root="$pid"
        pids=("$pid")
      fi
      status=0
      why="$(timeout -k 1 60 busctl --user --timeout=90 --quiet call \
        org.freedesktop.systemd1 /org/freedesktop/systemd1 org.freedesktop.systemd1.Manager \
        StartTransientUnit 'ssa(sv)a(sa(sv))' "$SECOND_SCOPE" fail 3 \
        PIDs au "${#pids[@]}" "${pids[@]}" Slice s "$LOOP_SLICE" CollectMode s inactive-or-failed 0 2>&1)" || status=$?
    fi
    # The call answers before the move is done.
    for ((try = 0; try < 100; try++)); do
      now="$(cgroup_of "$pid")"
      if [ "$status" -ne 0 ] || [ "$now" != "$from" ]; then break; fi
      sleep 0.1
    done
    same_process "$pid" "$born" || return 0
    case "$status" in
      124 | 137) why="the user manager did not answer" ;;
      *) break ;;
    esac
    if [ "$now" != "$from" ] || [ "$SECONDS" -ge "$until" ]; then break; fi
    sleep "$pause"
    if [ "$pause" -lt 16 ]; then pause=$((pause * 2)); fi
  done
  if [[ "$now" != *"/${LOOP_SLICE}/${SECOND_SCOPE}" ]]; then
    log_line "could not move the loop into ${SECOND_SCOPE}: ${why:-it stayed where it was}"
    log_line "the loop runs in cgroup ${now:-(unreadable)}: the limits of that cgroup apply to it"
    return 0
  fi
  # What the supervisor had started by then stayed behind; what it starts from
  # here on does not. Written to the cgroup itself, because the manager moves a
  # process into a running scope only when that scope is delegated. Twice, for
  # what a process still behind started in between; one that has ended is skipped.
  for ((try = 0; try < 2; try++)); do
    while IFS= read -r proc; do
      { printf '%s\n' "$proc" > "${RALPH_CGROUP_ROOT:-/sys/fs/cgroup}${now}/cgroup.procs"; } 2>/dev/null || true
    done < <(loop_processes_in "$from" "$root")
  done
  log_line "moved the loop into ${SECOND_SCOPE}; the memory limit of ${LOOP_SLICE} applies to it"
}

# Off this script's lock and output, which the caller waits on. Called before
# the wait for the pid, so that a start killed in that wait leaves no loop behind.
move_in_background() {
  (trap '' HUP; set +e; move_into_slice) 9>&- < /dev/null > /dev/null 2>&1 &
}

unit_note=""
if [ -z "$scope_unavailable" ]; then
  log_line "launching in transient unit ${SCOPE}"
  launch systemd-run --user --scope --quiet --collect --slice="$LOOP_SLICE" --unit "$UNIT"
  # Longer than the plain launch: systemd-run registers the scope over D-Bus
  # first, which on a loaded host can take more than the default 2 s. A
  # refusal still ends the wait at once, as the wrapper exits. 5 s, so the
  # lock (2), whether a manager answers (3), the first name (2), the stale stop
  # (8), the slice's budget (6), this wait and a fallback (2) stay inside the
  # dashboard's 30 s start timeout.
  await_pid 100
  if [ -z "$pid" ]; then
    # systemd-run refused (name still held, access denied) and ran nothing,
    # or is still waiting on a stalled user manager's job queue: the old
    # launch still works, and a loop that starts beats a clean cgroup. A
    # systemd-run still waiting is killed with its group first, so it cannot
    # exec a second supervisor later.
    status=0
    if kill -0 "$wrapper" 2>/dev/null; then
      kill -TERM -- "-$wrapper" 2>/dev/null || true
      kill "$wrapper" 2>/dev/null || true
    fi
    wait "$wrapper" || status=$?
    log_line "systemd-run refused or stalled on unit ${SCOPE} (status ${status}); falling back to nohup setsid"
    : > "$PID_FILE"
    launch
    move_in_background
    await_pid
  else
    unit_note=" in unit ${SCOPE}"
  fi
elif [ -n "$manager_stalled" ]; then
  log_line "launching with nohup setsid: ${scope_unavailable}"
  launch
  move_in_background
  await_pid
else
  log_line "launching with nohup setsid (systemd-run --user unavailable: ${scope_unavailable}); no memory limit"
  launch
  await_pid
fi
# Held until here, not just past the launch, so the lock stays taken across a
# refused systemd launch and its fallback.
exec 9>&-

if [ -z "$pid" ]; then
  status=0
  kill -TERM -- "-$wrapper" 2>/dev/null || true
  kill "$wrapper" 2>/dev/null || true
  wait "$wrapper" || status=$?
  echo "Ralph supervisor wrapper did not publish a PID (status ${status}); see ${LOG}." >&2
  exit 1
fi
if ! kill -0 "$pid" 2>/dev/null; then
  status=0
  wait "$wrapper" || status=$?
  echo "Ralph supervisor exited during startup (status ${status}); see ${LOG}." >&2
  exit 1
fi

echo "Started Ralph supervisor (pid ${pid})${unit_note}; waits ${WAIT_SECONDS}s, $( [ "$MAX_ITERATIONS" = 0 ] && echo "runs with no iteration cap" || echo "runs up to ${MAX_ITERATIONS} iterations")."
echo "Log: ${LOG}"
