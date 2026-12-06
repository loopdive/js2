---
id: 7878
title: "shared: isNonReferenceName reuses isBindingSiteName for its declared-name arm"
status: in-progress
assignee: "ttraenkler/T-main-red"
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: current
goal: ir-full-coverage
task_type: refactor
area: ir
related: [7856]
---

# shared: isNonReferenceName reuses isBindingSiteName for its declared-name arm

## Problem

`src/shared/binding-writes.ts` has two predicates that list the same declared-name kinds twice:

- `isBindingSiteName` (`:144`, 5 call sites in 4 files on main, 2026-12-06): it matches the `.name` of a variable,
  parameter, binding element, function or class declaration or expression, and of four import forms
  (`ImportSpecifier`, `NamespaceImport`, `ImportClause`, `ImportEqualsDeclaration`).
- `isNonReferenceName` (`:168`, 15 call sites in 8 files): its declared-name arm repeats the first seven of those
  kinds, then adds member names, accessors, signatures, enum members, qualified-name right sides and labels.

The two differ only in the four import kinds: `isNonReferenceName` counts an import's local name as a reference. This
was found by the #7856 review.

## Implementation Plan

- **Where:** `src/shared/binding-writes.ts` only. `isNonReferenceName` replaces its seven declared-name arms with
  `isBindingSiteName(id)`, and keeps its member, accessor, signature, enum, qualified-name and label arms.
- **The one behaviour change:** an import's local name (`b` in `import { a as b }`) becomes a non-reference. It names
  no value read, just like `var b`.
  - Every caller asks "does this identifier read or write the binding"; an import declaration does neither.
  - Before writing the code, read each of the 15 callers (8 files: `select.ts`, `closure-captures.ts`,
    `closure-signature-flow.ts`, `function-local-var.ts`, `builtin-global-binding.ts`, `prepared-class-refusals.ts`,
    `source-plain-objects.ts`, plus `dom-capability.ts` once #7910 lands). Record any caller that wants an import
    name counted.
  - If a caller does want it counted, the fold keeps the current set exactly instead: `isBindingSiteName(id) &&
    !isImportBindingName(id)`. That exclusion stays private to the file.
- **Removes:** seven duplicated arms (about 8 lines).

**Measure first:** import names appear only in modules. Run the Prepared census on the 731 module files
(`language/module-code`, `language/import`, `language/export`) and on all 9,029 ES5 files, main against head, before
claiming any change.

**Acceptance — correctness:**
- 0 pass → not-pass in both censuses.
- `scripts/prepared-byte-identity.mts` and gc byte-diff `--corpus sample` identical outside module programs.
- acorn M1 and M2: 865 checks, 0 abort bodies.
- Node 25.9.0.

**Acceptance — code quality:** each declared-name kind is listed once in `src/shared/`.

## Decisions while implementing (2026-12-06)

Reading the callers settled the plan's open branch. `builtin-global-binding.ts` (`:205`) binds no import
(`declaredBinding` knows none) and relies on the escape: `import { Math } from …` must keep `Math` from reading as
the pristine global. So an import's local name stays a reference, and both predicates keep today's exact sets.
`isBindingSiteName`'s seven local-declaration kinds move to a private `isDeclaredLocalName`, which
`isBindingSiteName` (adding the four import forms) and `isNonReferenceName` (adding members and labels) both use.
Each kind is now listed once.

## Result (2026-12-06, on main `f3facb47`)

- `scripts/prepared-byte-identity.mts`: 805 identical (main `f3facb47` vs this branch).
- **Equivalence, measured directly instead of through a census.** A scratch script (not committed) ran the old (main)
  and new predicates over every identifier in `src/`, `test262/test/language`, `test262/test/built-ins/Array` and
  `test262/harness`: 29,412 files and 2,436,306 identifiers, of which 32,932 are import names. It found **0
  differences** in either predicate. No caller can change its output, so the plan's census stands in as this proof.
