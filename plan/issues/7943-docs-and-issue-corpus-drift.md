---
id: 7943
title: "Docs and issue-corpus drift: ROADMAP contradicts the standalone direction, stale repo name, malformed issue ids, ~230 stale in-progress issues"
status: ready
sprint: Backlog
created: 2026-12-09
updated: 2026-12-09
priority: medium
horizon: m
feasibility: easy
reasoning_effort: medium
task_type: docs
area: docs
language_feature: n/a
goal: maintainability
parent: 7936
---

# #7943 — documentation and planning data no longer match the project

## Findings (main `a9df2da8`, 2026-12-09)

1. **ROADMAP.md tells a different story than CLAUDE.md.**
   - Vision: "no bundled runtime, allocator, or standard library" and output
     of "a few kilobytes". The CLI loads an 18 MB runtime bundle
     (`src/cli-compile-cache.ts`), and a 20-line WASI program compiles to
     ~235 KB (`.tmp` probe, `--target wasi`).
   - "Across 69 development sprints and 2,700+ merged pull requests": PR
     numbers are past #7990.
   - "Compilation Modes" lists the JS host first as "maximum compatibility";
     the project-lead decision of 2026-10-10 sunsets it.
   - "Medium-term: Wasm-native RegExp" although `src/codegen/regexp-standalone.ts`
     exists; "Source maps" long-term although #6866 is done.
   - "Get Involved" links `github.com/loopdive/js2wasm`.
2. **Stale repository name.** 33 files under `scripts/` and `.github/` still
   name `loopdive/js2wasm` (e.g. `REPO` default in
   `scripts/approve-fork-runs.mjs`), `package.json` `bugs.url` too. CI passes
   `GH_REPO` so the workflows work, but running a script by hand relies on
   GitHub's rename redirect, which breaks if the old name is ever reused.
3. **Malformed issue frontmatter.** `plan/issues/2929-…md` has `id: $NEW`
   (an unexpanded allocator variable); `1578-test262-analysis.md`,
   `4682-…md` and `4712-…md` have no numeric `id:`. `check:issues` lets these
   through.
4. **Stale claims.** 329 issues are `status: in-progress`; about 234 of them
   were last `updated:` before November 2026 (55 in October, 114 in August).
   95 are `in-review`. The work-picker skips them, so they are invisible work
   rather than work in progress.

## Implementation Plan

1. Rewrite ROADMAP.md sections "Vision", "What We've Achieved",
   "Compilation Modes" and "Planned Work" around the two no-host targets;
   generate the counts the way the conformance block already is.
2. Replace `loopdive/js2wasm` with `loopdive/js2` in scripts, workflows and
   `package.json` (keep the website domain `js2wasm.loopdive.com`).
3. Fix the four issue files; make `check:issues` reject a non-numeric id
   (except the documented `797a`-style suffixes) and a missing id.
4. Run a one-time sweep: for each `in-progress`/`in-review` issue older than 30
   days with no open PR and no claim on `issue-assignments`, set it back to
   `ready` and clear `assignee`. Add the same rule to an existing scheduled
   staleness workflow instead of a new one.

## Acceptance criteria

- ROADMAP.md makes no claim contradicted by CLAUDE.md or the code.
- `grep -rn "loopdive/js2wasm" scripts .github package.json` is empty.
- `check:issues` fails on `id: $NEW`.
- Fewer than 50 `in-progress` issues older than 30 days.
