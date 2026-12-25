---
id: 9285
title: "Folder rules instead of one entry per file in the compiler boundary register"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: refactor
area: ci
language_feature: none
goal: maintainability
related: [3518, 8675, 9283, 9284, 9286]
origin: "Project lead, 2026-12-25: cleanup steps chosen on a decision card"
---

# #9285: The boundary register names folders, not files

`scripts/compiler-boundaries.json` had one hand-written entry for each of the 3,269 modules (main 214fdac77a), and 77 of
135 open pull requests changed the file. Most entries repeat what the folder already says.

## Implementation Plan

1. `folders`: a list of rules with the fields of a `files` entry. A module without an entry in `files` takes the rule of
   the nearest folder above it. `src/` itself gets no rule, so a new top-level file or folder is still classified by hand.
2. `check-compiler-boundaries.mjs` resolves the rule once, right after the inventory; every later check sees the same
   classification as before. Rules pass the same validation as entries, and a rule for a folder without modules is stale.
3. The rules are those that leave the fewest entries, computed from the entries of main.
4. Delete the entries a rule makes redundant, except those next to a line that an open pull request changes, so that no
   pull request gets a conflict from this. They can go once those have landed.

## Acceptance

- The checker's report on main is the same before and after, apart from the hashes of the register.
- Every open pull request that changes the register merges as before, with the same classification of every module.

## Result

- 37 rules replace 2,551 entries; 718 stay, 138 of them only because of open pull requests. The file goes from 25,089 to
  8,027 lines.
- The report is identical except `policyHash` and `dirtyContentFingerprint`. Of 77 open pull requests, the 73 that merge
  with main's register still do and classify every module alike; the other four conflicted before.
- `issue-3518-startup-boundary.test.ts` was red on main in 11 rows: its fixture lacked three modules that
  `src/ir/program/startup.ts` imports today. It has them now.
