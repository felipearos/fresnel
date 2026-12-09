#!/usr/bin/env bash
# judge-opencode.sh <model> <answer-file> — one blind OpenCode judge call (#801, #8).
#
# The prompt arrives on stdin and the model's final text answer is written to
# <answer-file>. A judge must not learn which diff is the human's or which
# lineup wrote the others, and OpenCode's permission rails are a matcher on
# strings, not a wall. So, as judge-codex.sh does for Codex, the whole process
# runs in bubblewrap with an EMPTY working directory, an empty HOME, in-memory
# XDG directories holding only OpenCode's auth.json, and the system files it
# needs. The scoring clone, the run directory and the user's HOME are not
# mounted, so no tool it runs can read them. opencode-judge.jsonc denies every
# tool as well: the sandbox is the wall, those rails are the second one.
#
# Exit status: 0 with the answer written; 2 when the sandbox cannot be built or
# the judge cannot authenticate before running (no opencode, no bwrap, no
# auth.json, no key for the model's provider); 3 when the run reported an error
# (a refused or expired credential among them) or gave no answer; anything else
# is OpenCode's own. Every refusal is one `judge-opencode: <why>` line on
# stderr, which the caller turns into the judge's abstain reason.
set -euo pipefail

MODEL="${1:?usage: judge-opencode.sh <model> <answer-file>}"
ANSWER="${2:?usage: judge-opencode.sh <model> <answer-file>}"
HERE="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
JUDGE_CONFIG="${HERE}/opencode-judge.jsonc"

# OpenCode keys its credentials by provider, the part of the model id before
# the first slash; a bare model names no provider to authenticate against.
# The slash is quoted in these patterns on purpose: end-to-end.test.ts strips
# C-style block comments from every *.sh it reads, and an unquoted slash-star
# would open one there and hide the scripts after this file.
if [[ "$MODEL" != *"/"* ]]; then
  echo "judge-opencode: model must be provider/model, got '${MODEL}'" >&2
  exit 2
fi
PROVIDER="${MODEL%%"/"*}"

if ! OPENCODE_BIN="$(command -v "${RALPH_OPENCODE_BIN:-opencode}")"; then
  echo "judge-opencode: opencode not on PATH" >&2
  exit 2
fi
if ! command -v bwrap >/dev/null; then
  echo "judge-opencode: bubblewrap not on PATH; refusing a judge that could read the scoring clone" >&2
  exit 2
fi
if ! command -v python3 >/dev/null; then
  echo "judge-opencode: python3 not on PATH; cannot read auth.json or the event stream" >&2
  exit 2
fi
if [ ! -f "$JUDGE_CONFIG" ]; then
  echo "judge-opencode: ${JUDGE_CONFIG} is missing; refusing a judge without its rails" >&2
  exit 2
fi
OPENCODE_BIN_REAL="$(readlink -f "$OPENCODE_BIN")"
HOST_AUTH="$(readlink -f "${XDG_DATA_HOME:-${HOME}/.local/share}/opencode/auth.json" 2>/dev/null || true)"
if [ -z "$HOST_AUTH" ] || [ ! -f "$HOST_AUTH" ]; then
  echo "judge-opencode: ${XDG_DATA_HOME:-${HOME}/.local/share}/opencode has no auth.json to mount" >&2
  exit 2
fi
# Checked before the run, so a judge with no key for its provider abstains with
# that reason instead of a provider error deep in the event stream. Only the
# key names are read; -I keeps the host's site-packages and cwd out of it.
# Only an API-key credential: auth.json is mounted read-only into a throwaway
# home, so an OAuth entry that refreshes inside the sandbox would rotate the
# host's refresh token and lose the new one, logging every OpenCode stage on
# this host out.
AUTH_STATUS=0
python3 -I -c '
import json, sys
try:
    with open(sys.argv[1]) as f:
        auth = json.load(f)
except Exception:
    sys.exit(5)
entry = auth.get(sys.argv[2]) if isinstance(auth, dict) else None
if not isinstance(entry, dict):
    sys.exit(1)
sys.exit(0 if entry.get("type") == "api" else 4)
' "$HOST_AUTH" "$PROVIDER" || AUTH_STATUS=$?
if [ "$AUTH_STATUS" -eq 5 ]; then
  # Not "no credential": a half-written or corrupt file would send the
  # operator to add a key that is already there.
  echo "judge-opencode: ${HOST_AUTH} is not readable JSON" >&2
  exit 2
fi
if [ "$AUTH_STATUS" -eq 4 ]; then
  echo "judge-opencode: the ${PROVIDER} credential in ${HOST_AUTH} is not an API key; a judge takes only one (an OAuth refresh in the sandbox would spend the host's token)" >&2
  exit 2
fi
if [ "$AUTH_STATUS" -ne 0 ]; then
  echo "judge-opencode: ${HOST_AUTH} has no credential for provider ${PROVIDER}" >&2
  exit 2
fi

# OpenCode ships as one native binary: its directory is all it needs.
BIN_MOUNT="/ralph-opencode/bin"
SANDBOX_BIN="${BIN_MOUNT}/$(basename "$OPENCODE_BIN_REAL")"

OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

BWRAP_ARGS=(
  --die-with-parent
  --new-session
  --unshare-user --uid 0 --gid 0
  --unshare-pid
  --ro-bind /usr /usr
  --symlink usr/bin /bin
  --symlink usr/lib /lib
  --symlink usr/lib64 /lib64
  --ro-bind /etc /etc
  --proc /proc
  --dev /dev
  --tmpfs /tmp
  --dir /tmp/ralph-home
  --dir /tmp/judge
  # Every XDG directory in memory: OpenCode merges OPENCODE_CONFIG INTO the
  # user's global config, so an empty config home is what keeps a globally
  # registered plugin or MCP server out of the judge.
  --dir /tmp/xdg/config
  --dir /tmp/xdg/cache
  --dir /tmp/xdg/state
  --dir /tmp/xdg/data/opencode
  --ro-bind "$HOST_AUTH" /tmp/xdg/data/opencode/auth.json
  --ro-bind "$JUDGE_CONFIG" /ralph-opencode/opencode-judge.jsonc
  --ro-bind "$(dirname "$OPENCODE_BIN_REAL")" "$BIN_MOUNT"
  --chdir /tmp/judge
  --setenv HOME /tmp/ralph-home
  --setenv XDG_CONFIG_HOME /tmp/xdg/config
  --setenv XDG_CACHE_HOME /tmp/xdg/cache
  --setenv XDG_STATE_HOME /tmp/xdg/state
  --setenv XDG_DATA_HOME /tmp/xdg/data
  --setenv OPENCODE_CONFIG /ralph-opencode/opencode-judge.jsonc
  --setenv OPENCODE_DISABLE_AUTOUPDATE 1
  --setenv OPENCODE_DISABLE_PRUNE 1
  # The startup safeguards opencode-run.sh gives every stage: a catalogue
  # fetch or the native file watcher can stall before the first request, and
  # a judge that stalls there times out into an abstention.
  --setenv OPENCODE_DISABLE_MODELS_FETCH 1
  --setenv OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER 1
  # Either would layer a host config over the judge's rails.
  --unsetenv OPENCODE_CONFIG_DIR
  --unsetenv OPENCODE_CONFIG_CONTENT
  # A permission override would hand a tool back; a stage's database path is
  # a host path the sandbox does not have.
  --unsetenv OPENCODE_PERMISSION
  --unsetenv OPENCODE_DB
  --setenv TMPDIR /tmp
  --setenv PATH /usr/local/bin:/usr/bin
)
# Fedora's /etc/resolv.conf points here; mount the one file, not /run.
if [ -e /run/systemd/resolve/stub-resolv.conf ]; then
  BWRAP_ARGS+=(--ro-bind /run/systemd/resolve/stub-resolv.conf /run/systemd/resolve/stub-resolv.conf)
fi

# No message argument: `opencode run` reads it from piped stdin, and three
# large diffs do not fit an argument. No --auto: nothing is to be approved.
# The event stream is kept for the answer and copied to stderr for the log.
#
# OpenCode 2.x dropped `--pure` and `--dir`: the sandbox's empty config home
# already keeps every plugin out, and `--chdir /tmp/judge` above is the
# directory. `--standalone` keeps the run off a shared background service,
# which would never read this sandbox's OPENCODE_CONFIG (see
# runners/opencode-run.sh).
set +e
bwrap "${BWRAP_ARGS[@]}" "$SANDBOX_BIN" run \
  --standalone \
  --format json \
  -m "$MODEL" \
  > "$OUT/events.jsonl"
STATUS=$?
set -e
cat "$OUT/events.jsonl" >&2

# Read outside the sandbox, after it is gone. The answer is the text of the
# LAST assistant message: earlier messages are steps, not the verdict. An
# error event anywhere fails the call, since the verdict after it is suspect.
set +e
python3 -I -c '
import json, sys
events_path, answer_path = sys.argv[1], sys.argv[2]
texts, order, error = {}, [], None
with open(events_path, encoding="utf-8", errors="replace") as f:
    for line in f:
        line = line.strip()
        if not line:
            continue
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        if event.get("type") == "error" and error is None:
            err = event.get("error") if isinstance(event.get("error"), dict) else {}
            data = err.get("data") if isinstance(err.get("data"), dict) else {}
            error = data.get("message") or err.get("message") or err.get("name") or "error event in the stream"
        elif event.get("type") == "text":
            part = event.get("part") if isinstance(event.get("part"), dict) else {}
            text = part.get("text")
            if not isinstance(text, str):
                continue
            message = part.get("messageID") or ""
            if message not in texts:
                texts[message] = []
                order.append(message)
            texts[message].append(text)
if error is not None:
    print(str(error).replace("\n", " "))
    sys.exit(3)
answer = "".join(texts[order[-1]]) if order else ""
if not answer.strip():
    print("no answer in the event stream")
    sys.exit(3)
with open(answer_path, "w", encoding="utf-8") as f:
    f.write(answer)
' "$OUT/events.jsonl" "$OUT/answer.txt" > "$OUT/why.txt"
PARSED=$?
set -e
# An empty stream from a run that failed is a sandbox or binary that never
# started, not a model that never answered: say how it exited.
if [ "$PARSED" -ne 0 ] && [ "$STATUS" -ne 0 ] && [ ! -s "$OUT/events.jsonl" ]; then
  echo "judge-opencode: opencode exited ${STATUS} with no events (see the judge log)" >&2
  exit 3
fi
if [ "$PARSED" -ne 0 ]; then
  WHY="$(head -1 "$OUT/why.txt" 2>/dev/null || true)"
  echo "judge-opencode: ${WHY:-no answer in the event stream}" >&2
  exit 3
fi
if [ "$STATUS" -ne 0 ]; then
  # Exit 2 is this script's "no sandbox"; OpenCode's own failure must not read as one.
  echo "judge-opencode: opencode exited ${STATUS}" >&2
  exit 3
fi
cp "$OUT/answer.txt" "$ANSWER"
