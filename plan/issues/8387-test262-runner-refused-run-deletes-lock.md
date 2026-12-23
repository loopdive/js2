---
id: 8387
title: "test262 runner: a refused run deletes the active run's lock where flock is missing"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: test-infrastructure
goal: ci-hardening
---

# test262 runner: a refused run deletes the active run's lock

## Problem

`scripts/run-test262-vitest.sh` allows one run per machine. Without `flock` (macOS) the lock is the directory
`/tmp/js2wasm-test262.lockdir`. The script installs `trap cleanup EXIT` before it asks for the lock, and `cleanup_lock`
removes the directory whoever owns it. A second run is refused correctly, and on its way out deletes the first run's
lock. The third run then finds no lock and starts beside the first.

Seen on 2026-12-21, when several agents shared one Mac: at least two refused starts happened during an active run.

## Implementation Plan

- `scripts/run-test262-vitest.sh`: set `LOCK_OWNED=1` once the lock is taken; `cleanup_lock` acts only then.
- No change to the `flock` branch, to stale-lock takeover or to the paths.

Acceptance criteria:

1. A refused run leaves the lock directory and the PID file of the active run in place.
2. The run that took the lock still removes the directory when it ends.
3. Code quality: one flag, no second cleanup path.

## Result

`tests/issue-8387.test.ts` runs the script's own text with the lock moved to a temporary directory. The refusal case fails
on the script before this change.
