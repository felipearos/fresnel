# shellcheck shell=bash
# Sourced by ralph.sh once it is on its newest code: how a running supervisor
# replaces itself with the newest harness, the `reload` command of
# `loop/controls.ts`.
#
# It execs `ralph.sh` from the environment it was launched with, so the new one
# starts as any start does: it updates the checkout, reads every setting afresh
# and opens a new run. The process stays the same, and with it the pid that
# start.sh recorded, the scope, the turn between a loop's supervisors
# (`claims/loop-turn.ts`) and the claim, whose lease the new run takes over
# (`reconnectLease`). It is never stopped and started, so nothing has to bring
# it back: whatever fails before the exec, and the exec itself, leaves the old
# supervisor running (house rule 1).
#
# The launch environment is captured here because an exec hands on everything
# exported since: resolved settings, which would win over the edited files they
# came from, and the run id. It stays in an array no child sees.
#
# Reads MAX, i, RALPH_RUN_ID and the helpers of ralph.sh.

RELOAD_LAUNCH_ENV=()
mapfile -d '' -t RELOAD_LAUNCH_ENV < <(env -0 2>/dev/null)
# The run this process had before it reloaded; empty for one just started. By
# pid, so a supervisor started from inside another's session does not read it.
RELOADED_FROM=""
case "${RALPH_RELOAD:-}" in "$$:"*) RELOADED_FROM="${RALPH_RELOAD#*:}" ;; esac
# A start that only proves it would get as far as opening a run, and exits there.
RELOAD_REHEARSAL="${RALPH_RELOAD_REHEARSAL:-}"
unset RALPH_RELOAD RALPH_RELOAD_REHEARSAL

can_reload() { [ "${#RELOAD_LAUNCH_ENV[@]}" -gt 0 ]; }

# Make the exported variables exactly these. Never `env -i NAME=value …`: `ps`
# shows a command line to every user on the host, and a launch can carry a token.
reload_env() { # <NAME=value...>
  local reload_entry reload_name
  local -A reload_kept=()
  for reload_entry in "$@"; do reload_kept["${reload_entry%%=*}"]=1; done
  while IFS= read -r reload_name; do
    case "$reload_name" in PWD | OLDPWD | SHLVL | _) continue ;; esac
    [ -n "${reload_kept["$reload_name"]:-}" ] || unset -v "$reload_name" 2>/dev/null
  done < <(compgen -e)
  for reload_entry in "$@"; do
    reload_name="${reload_entry%%=*}"
    [[ "$reload_name" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    case "$reload_name" in PWD | OLDPWD | SHLVL | _) continue ;; esac
    export "$reload_entry" 2>/dev/null
  done
  return 0
}

# RELOAD_ENV: the launch environment, less what names the run that is ending.
reload_launch_env() {
  local entry
  RELOAD_ENV=()
  for entry in "${RELOAD_LAUNCH_ENV[@]}"; do
    case "$entry" in
      # The version it was on. reload_supervisor adds the one it goes to.
      RALPH_HARNESS_PID=* | RALPH_HARNESS_VERSION=* | RALPH_HARNESS_COMMIT=* | \
        RALPH_HARNESS_UPDATE=* | RALPH_HARNESS_UPDATE_DETAIL=*) continue ;;
      RALPH_RELOAD=* | RALPH_RELOAD_REHEARSAL=* | RALPH_RUN_ID=*) continue ;;
      # Resume work is for the first iteration after a Stop now, and that one is done.
      RALPH_RESUME_WORK=* | RALPH_RESUME_ISSUE=*)
        { [ "$RELOAD_STARTED" -gt 0 ] || [ "${RALPH_RESUME_WORK:-0}" = 0 ]; } && continue
        ;;
    esac
    RELOAD_ENV+=("$entry")
  done
}

# Would a start work now? The new code runs its own startup in a child, with the
# launch environment, up to where it would open a run, and then this loop's
# preflight. A config, a lineup or a prompt that a start would refuse is found
# here, where refusing costs nothing: after the exec it would end the loop. The
# child updates nothing: it reads the code the exec will run. In the
# background and waited on, so a signal's trap still runs (signal-stop.sh).
# Sets RELOAD_WHY and fails when it would not.
reload_rehearse() { # <max iterations>
  local said=".ralph/logs/.reload-rehearsal-$$" verdict="${PWD}/.ralph/logs/.reload-preflight-$$.json" status=0 checks
  # A ralph.sh that does not know a rehearsal would start a second loop here.
  if ! grep -q 'RELOAD_REHEARSAL' "${RALPH_HOME}/ralph.sh" 2>/dev/null ||
    ! grep -q 'RALPH_RELOAD_REHEARSAL' "${RALPH_HOME}/loop/reload.sh" 2>/dev/null; then
    RELOAD_WHY="the harness in ${RALPH_HOME} has no reload"
    return 1
  fi
  (
    reload_env "${RELOAD_ENV[@]}"
    export RALPH_RELOAD_REHEARSAL=1 RALPH_HARNESS_AUTO_UPDATE=off
    exec timeout -k 5 180 bash "${RALPH_HOME}/ralph.sh" "$1"
  ) >"$said" 2>&1 </dev/null &
  wait "$!" || status=$?
  if [ "$status" -ne 0 ]; then
    # A refusal is the last thing a start says; its further lines are indented.
    RELOAD_WHY="$(grep -E '^[^[:space:]]' "$said" 2>/dev/null | tail -n 1 | cut -c 1-300)"
    [ "$status" -ne 124 ] || RELOAD_WHY="it did not get through its startup checks in 180 seconds"
    RELOAD_WHY="the new version would not start: ${RELOAD_WHY:-exit ${status}}"
    rm -f "$said"
    return 1
  fi
  rm -f "$said" "$verdict"
  status=0
  (
    export_gate_secrets
    export RALPH_PREFLIGHT_JSON="$verdict"
    exec timeout -k 5 120 bun "${RALPH_HOME}/loop/preflight.ts"
  ) >/dev/null 2>&1 </dev/null &
  wait "$!" || status=$?
  # Only a refusal with its verdict: anything else is a wait, which the new
  # supervisor makes as well as this one.
  if [ "$status" -eq 1 ] && [ -f "$verdict" ]; then
    checks="$(PREFLIGHT_JSON="$verdict" preflight_failed_checks denied)"
    RELOAD_WHY="the new version would not start: its preflight refuses it${checks:+ on ${checks}}"
    rm -f "$verdict"
    return 1
  fi
  rm -f "$verdict"
  # A start ends when this fails, where a running loop waits before its turn.
  timeout -k 5 120 "${RALPH_SECRETS_CMD[@]}" "${RALPH_ENV_FILTER[@]}" true >/dev/null 2>&1 </dev/null &
  if ! wait "$!"; then
    RELOAD_WHY="the new version would not start: its development environment could not be verified"
    return 1
  fi
  return 0
}

reload_failed() { # <why>
  say "${LOOP_DISPLAY}: did not reload — ${1}. Going on as it was."
  bun "${RALPH_HOME}/loop/controls.ts" reload-failed --why "$1" >/dev/null 2>> "$SUPERVISOR_LOG" || true
  record --event reload-failed --detail "$1"
}

# Replace this supervisor. Comes back only when that did not happen.
reload_supervisor() { # <why>
  local reload_left=0 reload_status reload_home="$RALPH_HOME"
  local -a reload_before=() reload_harness=()
  local reload_version=".ralph/logs/.reload-version-$$"
  RELOAD_WHY=""
  # Iterations started: none before the main loop has set its counter.
  RELOAD_STARTED=0
  [[ "${i:-}" =~ ^[0-9]+$ ]] && RELOAD_STARTED="$i"
  # What is left of a fixed number, so that a reload never buys more.
  if [ "$MAX" -gt 0 ]; then
    reload_left=$((MAX - RELOAD_STARTED))
    [ "$reload_left" -gt 0 ] || reload_left=1
  fi
  say "${LOOP_DISPLAY}: reloading — ${1:-asked by an operator}"
  reload_launch_env
  # Updated before it is tried, and not again by the exec: the request can be
  # hours old, and a change merged since would start here without having been
  # tried. In a subshell, since until the exec this run is on its old version.
  (
    harness_self_update
    env -0 | grep -zE '^RALPH_HARNESS_(VERSION|COMMIT|UPDATE|UPDATE_DETAIL)='
  ) >"$reload_version" 2>/dev/null </dev/null &
  wait "$!" || true
  mapfile -d '' -t reload_harness <"$reload_version"
  rm -f "$reload_version"
  if ! reload_rehearse "$reload_left"; then
    reload_failed "$RELOAD_WHY"
    return 1
  fi
  # An exec runs no EXIT trap, and a helper left behind would go on beside the
  # new one. The lease outlives them: renewed once more, it covers the start.
  renew_leases
  stop_lease_heartbeat
  stop_plugin_pulse
  stop_budget_guard
  rm -f "$RALPH_MODEL_WARNINGS_FILE" "$GATE_OUTCOME_FILE" "$PREFLIGHT_JSON"
  say "${LOOP_DISPLAY}: starting again on the newest harness, in the same process."
  mapfile -d '' -t reload_before < <(env -0)
  reload_env "${RELOAD_ENV[@]}" ${reload_harness[@]+"${reload_harness[@]}"} RALPH_HARNESS_PID="$$"
  export RALPH_RELOAD="$$:${SUPERVISOR_RUN_ID}"
  shopt -s execfail
  exec bash "${reload_home}/ralph.sh" "$reload_left"
  reload_status=$?
  reload_env "${reload_before[@]}"
  start_lease_heartbeat
  start_plugin_pulse
  reload_failed "bash could not be started (exit ${reload_status})"
  return 1
}
