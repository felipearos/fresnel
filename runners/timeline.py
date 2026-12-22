#!/usr/bin/env python3
"""Shared, line-atomic storage for one Ralph iteration's event timeline."""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

# What stands in for an event the redactor could not make safe: none of the
# event's own text. `redactJsonLine` in runner-failure.ts writes the same one.
DROPPED_EVENT = {"type": "invalid", "raw": "[redacted:event]"}

# One string literal, or one number outside any string.
_JSON_SCALAR = re.compile(r'"[^"\\]*(?:\\.[^"\\]*)*"|-?[0-9][0-9.eE+-]*')
_MARKER = re.compile(r"\[redacted:[A-Za-z0-9_.:-]+\]")


def received_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def iteration_number(value: str | None) -> int | str | None:
    if value is None or value == "":
        return None
    try:
        return int(value)
    except ValueError:
        return value


def _is_clean(text: str, redact: Callable[[str], str]) -> bool:
    # Markers are masked first, or a variable whose value is a word of the
    # marker itself ("redacted") would make every redacted text look unsafe.
    masked = _MARKER.sub("#", text)
    return redact(masked) == masked


def _redact_scalar(literal: str, redact: Callable[[str], str]) -> str:
    if not literal.startswith('"'):
        struck = redact(literal)
        return literal if struck == literal else json.dumps(struck)
    inner = json.dumps(redact(json.loads(literal)), ensure_ascii=False)[1:-1]
    # The escaped form can still match where the text itself did not: a
    # variable that holds a literal `\n`, a credential wrapped over two lines.
    if "\\" in inner and not _is_clean(inner, redact):
        inner = redact(inner)
        try:
            json.loads(f'"{inner}"')
        except ValueError:
            inner = "[redacted:text]"
    return f'"{inner}"'


def redact_event(event: Any, redact: Callable[[str], str]) -> Any:
    """`event` with every secret struck, always still an event.

    Redacted one string (keys too) or number at a time, because a pattern that
    runs to the next whitespace runs through the closing quote of serialized
    JSON. The whole line is then checked once more: a match left there spans
    several values, so no part of the event can be trusted and all of it goes.
    It never raises, since the renderer calling it must outlive any one event.
    """
    try:
        serialized = json.dumps(event, ensure_ascii=False, separators=(",", ":"))
        redacted = _JSON_SCALAR.sub(lambda match: _redact_scalar(match.group(), redact), serialized)
        if not _is_clean(redacted, redact):
            return dict(DROPPED_EVENT)
        # A lone surrogate is legal in JSON and cannot be written as UTF-8.
        return json.loads(redacted.encode("utf8", "replace").decode("utf8"))
    except Exception:  # noqa: BLE001 - whatever failed, the event's text must not be kept
        return dict(DROPPED_EVENT)


class TimelineWriter:
    """Append complete JSON lines while other renderers write the same file."""

    def __init__(
        self,
        path: Path,
        stage: str,
        iteration: int | str | None,
        run: str | None = None,
    ) -> None:
        self.path = path
        self.stage = stage
        self.iteration = iteration
        self.run = run
        path.parent.mkdir(parents=True, exist_ok=True)

    def append(self, event: dict[str, Any], received_at: str | None = None) -> dict[str, Any]:
        stamped = dict(event)
        stamped["ralph_stage"] = self.stage
        stamped["ralph_received_at"] = received_at or received_now()
        if self.iteration is not None:
            stamped["ralph_iteration"] = self.iteration
        if self.run:
            stamped["ralph_run"] = self.run
        line = (json.dumps(stamped, ensure_ascii=False, separators=(",", ":")) + "\n").encode()

        fd = os.open(self.path, os.O_APPEND | os.O_CREAT | os.O_WRONLY, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            written = 0
            while written < len(line):
                count = os.write(fd, line[written:])
                if count <= 0:
                    raise OSError("timeline append made no progress")
                written += count
        finally:
            os.close(fd)
        return stamped


def stage_event() -> None:
    """Append one stage boundary."""

    parser = argparse.ArgumentParser(description="Append a Ralph stage lifecycle event")
    parser.add_argument("state", choices=("started", "completed", "failed", "degraded"))
    parser.add_argument("--stage", required=True)
    parser.add_argument("--invocation", required=True)
    parser.add_argument("--runner", required=True)
    parser.add_argument("--model", required=True)
    args = parser.parse_args()

    path = os.environ.get("RALPH_TIMELINE", "").strip()
    if not path:
        return
    writer = TimelineWriter(
        Path(path),
        args.stage,
        iteration_number(os.environ.get("RALPH_ITERATION")),
        os.environ.get("RALPH_RUN_ID"),
    )
    writer.append(
        {
            "type": "ralph_stage",
            "state": args.state,
            "invocation": args.invocation,
            "runner": args.runner,
            "model": args.model,
        }
    )


if __name__ == "__main__":
    stage_event()
