#!/bin/sh
# Run the same changed-root-test gate locally and in CI.
#
# The full tests/*.test.ts population is too large for every commit, so this
# mirrors CI #3008: run only root test files added or modified by the branch.
#
# The base is the merge-base with main, so the selection is everything between
# main and this checkout — in a merge group that includes every PR queued ahead
# of this one (#7558). Every failure to compute the selection exits 1: a gate
# that passes having selected nothing because git failed is the defect.
#
#   --list             print the selection (one path per line), run nothing;
#                      for a change to the IR or a named seam it includes the
#                      Prepared-agreement pins (#7707)
#   --run-list <file>  run the selection a `--list` call wrote, without
#                      recomputing it (CI selects once, then runs that list)
#                      and without a time bound: the caller's job owns that
#
# Without --run-list the run is bounded by a time that grows with the number of
# files, and running out of it is a failure. CHANGED_ROOT_TESTS_JOBS files run
# at a time (default: 2 on a box with >= 4 cores and >= 12 GB, else 1).

set -u

repo_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "$repo_root" ]; then
  echo "changed-root-tests: not inside a Git worktree." >&2
  exit 1
fi
cd "$repo_root" || exit 1

# #4002: "main" is upstream/main when `origin` is a FORK, else origin/main.
# In CI `origin` IS upstream, so this resolves to origin/main and behaviour is
# unchanged. In a fork checkout, diffing against the fork's stale main makes
# every commit upstream landed since the last sync look like this branch's own:
# measured 14 root test files selected instead of 1, each a cold vitest process,
# turning a ~20s gate into ~40min.
resolve_main_ref() {
  _origin="$(git remote get-url origin 2>/dev/null || true)"
  _upstream="$(git remote get-url upstream 2>/dev/null || true)"
  _norm() { printf '%s' "$1" | tr 'A-Z' 'a-z' | sed -e 's#^git@\([^:]*\):#https://\1/#' -e 's#^ssh://#https://#' -e 's#\.git$##' -e 's#/*$##'; }
  if [ -n "$_upstream" ] && [ "$(_norm "$_upstream")" != "$(_norm "$_origin")" ] &&
    git rev-parse --verify --quiet upstream/main >/dev/null 2>&1; then
    printf 'upstream/main'
  else
    printf 'origin/main'
  fi
}
# One pool worker: `--run-one <state dir> <line number in its list>`. Starts
# nothing once another worker has failed.
if [ "${1:-}" = "--run-one" ]; then
  state="$2"
  index="$3"
  if [ -e "$state/failed" ]; then exit 0; fi
  test_file="$(sed -n "${index}p" "$state/list")"
  started="$(date +%s)"
  if [ "$test_file" = "tests/issue-6915-linear-owned-ascii-append-copy-kernel.test.ts" ]; then
    node scripts/hooks/run-linear-append-provenance.mjs
  else
    # --dangerouslyIgnoreUnhandledErrors: a test file whose tests hold the
    # worker's event loop in long synchronous compiles (30-40s standalone
    # compileMulti calls back-to-back) starves birpc's fixed 60s timer, so
    # vitest reports a spurious "[vitest-worker]: Timeout calling onTaskUpdate"
    # unhandled error and exits 1 with every test green. Test FAILURES still
    # gate — only the unhandled-error channel is ignored, and only in this
    # change-scoped runner.
    pnpm exec vitest run "$test_file" \
      --pool=forks \
      --poolOptions.forks.singleFork=true \
      --dangerouslyIgnoreUnhandledErrors \
      --no-file-parallelism
  fi > "$state/$index.log" 2>&1 < /dev/null
  test_status=$?
  verdict=ok
  if [ "$test_status" -ne 0 ]; then
    : > "$state/failed"
    verdict=FAILED
  fi
  echo "$test_status" > "$state/$index.rc"
  echo "changed-root-tests: $verdict ($(($(date +%s) - started)) s): $test_file"
  exit 0
fi

if [ "${1:-}" = "--run-list" ]; then
  if [ ! -r "${2:-}" ]; then
    echo "changed-root-tests: --run-list needs a readable selection file." >&2
    exit 1
  fi
  changed="$(cat "$2")"
else
  base_ref="${CHANGED_ROOT_TESTS_BASE:-$(resolve_main_ref)}"
  if [ -n "${CHANGED_ROOT_TESTS_BASE:-}" ]; then
    echo "changed-root-tests: CHANGED_ROOT_TESTS_BASE is set — the base is $base_ref; root test files changed before it are NOT run." >&2
  fi
  base="$(git merge-base "$base_ref" HEAD 2>/dev/null || true)"
  if [ -z "$base" ]; then
    echo "changed-root-tests: cannot resolve a merge base with $base_ref." >&2
    echo "Fetch $base_ref or set CHANGED_ROOT_TESTS_BASE to a local base ref." >&2
    exit 1
  fi

  # Comparing the base to the working tree includes both the existing branch
  # commits and the staged commit that pre-commit is about to create. R: a
  # renamed test file is selected under its new path (--name-only prints it).
  if ! diff_out="$(git diff --name-only --diff-filter=AMR "$base" -- tests/)"; then
    echo "changed-root-tests: git diff against $base failed; refusing to pass unchecked." >&2
    exit 1
  fi
  changed="$(
    printf '%s\n' "$diff_out" |
      grep -E '^tests/[^/]+\.test\.ts$' |
      grep -vE '^tests/(linear-|c-abi\.|simd|test262-(chunk|vitest))' || true
  )"

  # (#7707) The queue's selection also runs the Prepared-agreement pins
  # (scripts/prepared-agreement-pins.json, which this script owns) when the
  # change touches one of the manifest's triggers: the IR, a named seam, the
  # pins' helpers or the manifest itself. A src-only change can redden them
  # without touching a test. Only --list adds them, first and without repeating
  # a changed one; the pre-push run stays the changed files alone. The per-shard
  # cap below never counts a pin, so pins take no changed file's slot.
  # --no-renames: a file renamed out of a trigger path still counts as changed
  # there (with rename detection only its new path is printed).
  if [ "${1:-}" = "--list" ]; then
    if ! all_out="$(git -c core.quotepath=off diff --no-renames --name-only "$base")"; then
      echo "changed-root-tests: git diff against $base failed; refusing to pass unchecked." >&2
      exit 1
    fi
    if ! pins="$(printf '%s\n' "$all_out" | node scripts/lib/prepared-agreement-pins.mjs)"; then
      echo "changed-root-tests: cannot read the pins in scripts/prepared-agreement-pins.json; refusing to pass unchecked." >&2
      exit 1
    fi
    printf '%s\n%s\n' "$pins" "$changed" | awk 'NF && !seen[$0]++'
    exit 0
  fi
fi

if [ -z "$changed" ]; then
  echo "changed-root-tests: no root test files changed."
  exit 0
fi

count="$(printf '%s\n' "$changed" | wc -l | tr -d ' ')"
# (#6783) A mass edit used to skip this gate outright (`exit 0`), so a PR that
# touched 21 root test files ran none of them. Run the first $max instead, and
# name every file that is not run so the log shows exactly what was skipped.
# (#7707) The cap counts changed files only: every Prepared-agreement pin in
# the list runs on top of them, so 20 changed files + this shard's pins.
max=20
to_run="$changed"
if [ "$count" -gt "$max" ]; then
  if ! pin_set="$(node scripts/lib/prepared-agreement-pins.mjs --all < /dev/null)"; then
    echo "changed-root-tests: cannot read the pins in scripts/prepared-agreement-pins.json; refusing to pass unchecked." >&2
    exit 1
  fi
  # Prints the pins and the first $max other files (keep=1), or the other
  # files past the first $max (keep=0), in list order.
  split_cap() {
    printf '%s\n' "$changed" | PINS="$pin_set" awk -v max="$max" -v keep="$1" '
      BEGIN { n = split(ENVIRON["PINS"], p, "\n"); for (i = 1; i <= n; i++) pin[p[i]] = 1 }
      ($0 in pin) { if (keep) print; next }
      { if ((++other <= max) == keep) print }'
  }
  to_run="$(split_cap 1)"
  not_run="$(split_cap 0)"
  if [ -n "$not_run" ]; then
    skipped="$(printf '%s\n' "$not_run" | wc -l | tr -d ' ')"
    echo "changed-root-tests: WARNING — more than $max changed root test files beside the pins; running the first $max and the pins."
    echo "changed-root-tests: NOT RUN ($skipped file(s) beyond the first $max):"
    printf '%s\n' "$not_run" | sed 's/^/  /'
  fi
fi

# (#3505 follow-up) vitest.config.ts pins each fork worker's old-space via an
# explicit execArgv (default 512MB — which also overrides any NODE_OPTIONS),
# and that OOMs on test files that link the standalone runtime-eval provider
# in-process (issue-3496: "Ineffective mark-compacts near heap limit" killed
# the quality gate twice). Raise it through the config's own env knob unless
# the caller already chose a value. 4GB fits both the 7GB CI runners and dev
# boxes; each file's single fork is the only worker of its vitest process.
VITEST_FORK_MAX_OLD_SPACE_SIZE="${VITEST_FORK_MAX_OLD_SPACE_SIZE:-4096}"
export VITEST_FORK_MAX_OLD_SPACE_SIZE

default_jobs() {
  _cores="$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)"
  _ram_mb="$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null)"
  if [ -z "$_ram_mb" ]; then
    _ram_mb="$(($(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1048576))"
  fi
  if [ "$_cores" -ge 4 ] && [ "$_ram_mb" -ge 12000 ]; then echo 2; else echo 1; fi
}
jobs="${CHANGED_ROOT_TESTS_JOBS:-$(default_jobs)}"
case "$jobs" in
  '' | 0 | *[!0-9]*)
    echo "changed-root-tests: CHANGED_ROOT_TESTS_JOBS must be a positive integer, got '$jobs'." >&2
    exit 1
    ;;
esac

running="$(printf '%s\n' "$to_run" | wc -l | tr -d ' ')"

# The bound is a ceiling against a hang, not an estimate, so it is sized by the
# slowest file known: tests/issue-7557-function-call.test.ts took 351 s alone
# on a 4-core box at load ~3 (2026-11-29, #7669), and 9 minutes leaves it half
# again as much. It does not shrink with the job count: two at a time, the
# long files ran up to 15 % slower.
per_file_seconds=540
floor_seconds=1200
bound_seconds=$((running * per_file_seconds))
if [ "$bound_seconds" -lt "$floor_seconds" ]; then bound_seconds="$floor_seconds"; fi

# The bound has to kill a whole tree (pnpm, vitest, its fork), which is what
# `timeout` does with its own process group. Without one the run is refused
# rather than left unbounded.
bound_tool=""
if [ "${1:-}" != "--run-list" ]; then
  for tool in timeout gtimeout; do
    if command -v "$tool" > /dev/null 2>&1; then
      bound_tool="$tool"
      break
    fi
  done
  if [ -z "$bound_tool" ]; then
    echo "changed-root-tests: no \`timeout\` or \`gtimeout\` on PATH to bound the changed root tests." >&2
    echo "Install GNU coreutils (macOS: brew install coreutils) and run again." >&2
    exit 1
  fi
fi

echo "changed-root-tests: running $running changed root test file(s), $jobs at a time${bound_tool:+, within $bound_seconds s}:"
printf '%s\n' "$to_run"

state="$(mktemp -d)" || exit 1
trap 'rm -rf "$state"' EXIT
printf '%s\n' "$to_run" > "$state/list"
awk -v n="$running" 'BEGIN { for (i = 1; i <= n; i++) print i }' > "$state/indices"

# Each file is one cold vitest process; its log is kept and printed whole below
# so parallel runs cannot interleave. $bound_tool puts the pool in its own
# process group, so an interrupt has to be passed on by hand; `-k 10` kills a
# runner that ignores TERM, so nothing outlives the bound.
${bound_tool:+"$bound_tool" -k 10 "$bound_seconds"} xargs -P "$jobs" -n 1 sh "$repo_root/scripts/hooks/changed-root-tests.sh" --run-one "$state" < "$state/indices" &
pool=$!
trap 'kill "$pool" 2>/dev/null; exit 130' INT TERM HUP
wait "$pool"
pool_status=$?

# A file's outcome: not started (no log), cut off (no exit status recorded —
# also when the worker died while writing it), failed, or passed.
outcome_of() {
  if [ ! -e "$state/$1.log" ]; then echo "not started"; return; fi
  rc="$(cat "$state/$1.rc" 2>/dev/null)"
  case "$rc" in
    '' | *[!0-9]*) echo "cut off" ;;
    0) echo passed ;;
    *) echo failed ;;
  esac
}

failed=""
cut_off=""
not_started=""
index=0
while IFS= read -r test_file; do
  index=$((index + 1))
  case "$(outcome_of "$index")" in
    "not started") not_started="$not_started  $test_file
" ;;
    "cut off") cut_off="$cut_off  $test_file
" ;;
    failed) failed="$failed  $test_file
" ;;
  esac
done < "$state/list"

# Failing and cut-off logs first, then the passing ones.
for wanted in failed "cut off" passed; do
  index=0
  while IFS= read -r test_file; do
    index=$((index + 1))
    if [ "$(outcome_of "$index")" = "$wanted" ]; then
      echo "changed-root-tests: ---- $wanted: $test_file ----"
      cat "$state/$index.log"
    fi
  done < "$state/list"
done

# Every file passed but the pool itself did not exit cleanly: never report success.
if [ -z "$failed$cut_off$not_started" ] && [ "$pool_status" -ne 0 ]; then
  echo "changed-root-tests: FAILED: the test pool exited $pool_status although every file reported passed."
  exit 1
fi

if [ -z "$failed$cut_off$not_started" ]; then
  echo "changed-root-tests: all $running changed root test file(s) passed."
  exit 0
fi

list_files() {
  if [ -n "$2" ]; then
    echo "changed-root-tests: $1 ($(printf '%s' "$2" | wc -l | tr -d ' ') file(s)):"
    printf '%s' "$2"
  fi
}
if [ "$pool_status" -eq 124 ]; then
  echo "changed-root-tests: TIMED OUT after $bound_seconds s ($running file(s) x $per_file_seconds s, at least $floor_seconds s), $jobs at a time."
  echo "A timeout is a failure, not a skip: the merge queue runs the same files."
  echo "Run again on a quieter machine, or raise CHANGED_ROOT_TESTS_JOBS (now $jobs) if it has idle cores and memory."
fi
list_files "FAILED" "$failed"
list_files "CUT OFF while running" "$cut_off"
list_files "NOT RUN (not reached)" "$not_started"
exit 1
