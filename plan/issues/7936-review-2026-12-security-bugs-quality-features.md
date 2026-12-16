---
id: 7936
title: "Review 2026-12: security, bugs, code quality and missing features (parent)"
status: ready
sprint: Backlog
created: 2026-12-09
updated: 2026-12-09
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: planning
area: planning
language_feature: n/a
goal: maintainability
---

# #7936 — repository review, December 2026

Review of `main` at `a9df2da8` (2026-12-09), requested by the project lead:
security, bugs, code quality (refactoring, modularisation, readability) and
missing features. Bugs were found by compiling small probes with
`--target wasi` and running them with `node:wasi` against node's own output.
Where a finding was already tracked, it is listed below instead of filed again.

## New child issues

| Issue | Area | Priority |
|---|---|---|
| #7937 Pin third-party actions by SHA in workflows with publish or write credentials | security (CI) | high |
| #7945 Dev dependencies: 5 critical / 59 high advisories (tooling only, not the published package) | security (supply chain) | high |
| #7938 Playground dev server: path-containment checks, dead issue-patch fast path | security (dev only) | low |
| #7939 `JSON.parse(s).a.b` throws TypeError when the chain starts on the call | bug | high |
| #7940 JSON.stringify writes an undefined-valued property as `null` | bug | medium |
| #7941 Runtime TypeError escapes WASI `_start` without a message | bug | medium |
| #8043 Growing a sealed / non-extensible object's property table deletes all its properties (direct pipeline, gc and standalone; found in the #8001 review, 2026-12-16). Fixed for standalone in PR #8134, which carries the issue file; gc keeps the bug by owner decision 2026-12-16 | bug | high |
| #7942 Split `from-ast.ts` / `select.ts` / `integration.ts`; subfolders for `src/codegen/` | code quality | high |
| #7943 Docs and issue-corpus drift (ROADMAP, repo name, `id: $NEW`, stale claims) | docs / process | medium |
| #7944 Embeddable compile API for edge hosts (Mosaic file registry) | feature | medium |

## Confirmed, already tracked

- `console.log` of `any` / call results prints `[object]` on WASI: #7172
  (new reproducers appended), #7136.
- Undefined collapsing into `null` in object fields: #7225 (cause of #7940).
- Import-cycle SCC (now 698 files): #6797, #6808.
- Legacy codegen god functions: #3111, #3282, #3108.
- CLI `-o <file>` crashes with ENOENT instead of creating the directory:
  #3262.
- Dynamic-code policies other than `deny` behave the same since #6979 S7:
  #7866.
- Standalone RegExp backtracking / ReDoS: #2723.

## Checked, no finding

- Dynamic code defaults to `deny` (`src/runtime/dynamic-code-policy.ts`); the
  realm evaluator documents that it is not a security boundary.
- Workflows moved from `pull_request_target` to `pull_request` (#7917);
  untrusted PR fields reach scripts only through `env:`.
- `approve-fork-runs` approves only the configured trusted fork.
- npm publish uses OIDC provenance, not a stored token.

## Suggested order

1. #7937 and #7945 (small; supply chain of CI and every dev machine).
2. #7939, #7941, #7172, #7940: the WASI target is the advertised no-host
   target, and these break ordinary programs.
3. #7943 items 3 and 4 (cheap, make the backlog trustworthy again), then 1–2.
4. #7942 in slices after merge waves.
5. #7944 as an investigation once the WASI bugs are fixed.
