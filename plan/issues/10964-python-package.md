---
id: 10964
title: "Packages: the Python front end as packages/frontend-python"
status: done
created: 2027-01-01
updated: 2027-01-02
completed: 2027-01-02
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: architecture
language_feature: python
goal: ir-full-coverage
sprint: current
related: [10820, 10826]
# 2027-01-01: moved with no line added; the gate knows a file by its path, and the old paths had their size in the baseline.
loc-budget-allow:
  - packages/frontend-python/src/staged/numpy/generated/sources.ts
  - packages/frontend-python/src/generated/python-logging.ts
  - packages/frontend-python/src/generated/python-library.ts
  - packages/frontend-python/src/generated/python-processes.ts
  - packages/frontend-python/src/generated/python-imports.ts
  - packages/frontend-python/src/generated/python-ipaddress.ts
  - packages/frontend-python/src/generated/python-dataclasses.ts
  - packages/frontend-python/src/generated/python-threading.ts
---

# Packages: the Python front end as packages/frontend-python

## Problem

Python becomes a package of its own in this repository (project-lead decision of 2027-01-01). The frame for it is there (#10820), and its imports were prepared (#10826).

## Implementation Plan

- `src/frontend/python` becomes `packages/frontend-python`, moved by `scripts/move-to-package.mjs`. The Python sources that stand as texts in `src/stdlib/generated/python-*` go to its `src/generated/`: only the front end and its own build scripts use them.
- `packages/moves.json` lists every move there has been, and `scripts/move-to-package.mjs` carries out what is still to do. So there is one command without arguments for every branch and every move. A row can choose files by the start of their names, because `src/stdlib/generated/` also holds the library of JavaScript.
- Git puts what a branch edited or added into the package by itself, where a new import with the old path leads nowhere. The tool reads such an import from where the file was before, and edits nothing when a move cannot be carried out.
- `src/compiler/python-*.ts` stay: they are the driver.
- The manifest of `src/` opens the 14 modules more that the front end uses. That is the list of what the core still has to offer as an interface.

Acceptance: no change in the published package but the places of declarations, and no import that goes around the manifests. No code of the front end changes.

## Result

- 436 files moved. `tests/issue-10820-packages.test.ts` has a case for each new ability of the tool.
- Published package, built before and after the move: every program file is identical. The 560 declarations are the same ones with the same text; two name the same type of the IR by another module.
- All fixture programs compile to the same bytes (`tests/issue-9491-python-frontend.test.ts`).
- Gates that read `src/` only and no longer see these files: `check:import-cycles` and `check:prepared-closure`. The boundary inventory had one row for the whole folder ("mixed, needs a split") and has one for the package now. The sizes, lint, format, dead exports and oracle gates read the packages. Teaching the others is the next step of the frame's lane.

For a branch that was open during the move, after merging main:

```bash
node scripts/move-to-package.mjs
```
