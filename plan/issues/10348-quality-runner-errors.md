---
id: 10348
title: "Fail closed when the local quality runner cannot start its checks"
status: in-review
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ci
goal: ci-hardening
parent: 10339
related: [8985, 9619]
assignee: "ttraenkler/codex"
---

# Fail closed when the local quality runner cannot start its checks

## Problem

The December 28 review branches reproduced `xargs: command line cannot be assembled, too long` on macOS during pre-push. BSD xargs limits the size of the substituted argument. The long `sh -c` program uses `-I GATE` to substitute into that argument. The pipeline ignored the nonzero exit, and a directory with no result files passed as a clean run. This affects the same script used with `--all` on pull requests.

## Implementation Plan

- Pass each gate as a separate positional parameter in `scripts/hooks/quality-ratchets.sh`. Retain four workers, the same base ref, selection and combined failure output.
- Fail when the runner cannot dispatch the checks. Exercise an unavailable runner and the normal, failing and extended gate sets in `tests/issue-8985-quality-ratchets-hook.test.ts`.
- Exercise the real runner locally and recheck earlier branches from this review.

## Result

Pass each gate as a positional argument to a fixed shell program. A dispatch error now exits with a diagnostic. Report individual findings after the workers finish, as before.

All six hook tests passed on macOS, including a simulated dispatch failure, two failing gates and the extended set. The repaired runner also passed its real 16 checks here and on the differential, review and public test selection branches.
