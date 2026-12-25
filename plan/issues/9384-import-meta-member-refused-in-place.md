---
id: 9384
title: "IR path: a member of import.meta that a compiled module does not have is refused where it stands"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
language_feature: modules
goal: npm-library-support
related: [8990, 9021]
---

# #9384 — `import.meta.url` in one function costs the whole package

## Problem

`import.meta.url` anywhere refused the whole program before any body was lowered (#8990), also with
`unsupportedCode: "throw"` (#9021), which `ir: true` sets. `yargs-parser` and `prettier` read it in one place each and
did not compile at all (2026-12-25, IR path).

## Implementation Plan

- `src/ir/modules/import-meta.ts`: `lowerImportMeta` refuses the member itself, so the policies of #9021 and #7354 U
  apply: with `"throw"` the statement throws, by default the function ends the program and top-level code stays refused.
- `prepared-import-refusals.ts` loses the check, the last one about `import.meta` there.
- No second wording, no new policy; `hostImportMetaMember` is private to its module now.

### Acceptance

1. A program that holds `import.meta.url` in a function it does not call compiles and answers as Node does.
2. At the top level the default refuses it with the same text as before.
3. Quality: one check in one place.

## Left out

With `"throw"` the whole statement throws, as for every refusal of #9021, also where Node would not evaluate the member:
`typeof require !== "undefined" && import.meta.url`. A top-level `const u = import.meta.url` ends the module.

## Result

`tests/issue-9384-import-meta-in-place.test.ts`; the rows of `tests/issue-8990-prepared-import-meta.test.ts` are
unchanged.
