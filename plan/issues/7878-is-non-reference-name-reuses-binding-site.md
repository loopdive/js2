---
id: 7878
title: "shared: isNonReferenceName and isBindingSiteName share one list of local-declaration kinds"
status: done
completed: 2026-12-06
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

# shared: isNonReferenceName and isBindingSiteName share one list of local-declaration kinds

## Problem

`src/shared/binding-writes.ts` has two predicates that list the same declared-name kinds twice:

- `isBindingSiteName` (`:144`, 5 call sites in 4 files on main, 2026-12-06): it matches the `.name` of a variable,
  parameter, binding element, function or class declaration or expression, and of four import forms
  (`ImportSpecifier`, `NamespaceImport`, `ImportClause`, `ImportEqualsDeclaration`).
- `isNonReferenceName` (`:168`, 15 call sites in 8 files): its declared-name arm repeats the first seven of those
  kinds, then adds member names, accessors, signatures, enum members, qualified-name right sides and labels.

The two differ only in the four import kinds: `isNonReferenceName` counts an import's local name as a reference. This
was found by the #7856 review.

## Implementation Plan (as approved, then narrowed — see Decisions)

The approved plan made `isNonReferenceName` reuse `isBindingSiteName` whole, which would turn an import's local name
into a non-reference. It required reading all callers and running a module census first. The change that landed is
the behaviour-free half of it:

- **Where:** `src/shared/binding-writes.ts` only. A private `isDeclaredLocalName` holds the seven local-declaration
  kinds. `isBindingSiteName` is that helper plus the four import forms; `isNonReferenceName` is that helper plus
  members, accessors, signatures, enum members, qualified-name right sides and labels.
- **Removes:** the duplicated seven-kind list.
- **Acceptance:** both exported predicates answer exactly as on main for every identifier, both byte checks are
  identical, acorn M1/M2 give 865 checks and 0 abort bodies, and Node 25.9.0 passes. Code quality: each kind is listed
  once.

## Decisions while implementing (2026-12-06)

Both predicates keep today's exact sets: an import's local name stays a reference. That makes the change provably
behaviour-free, with no caller audit or census to rest on. The first reason recorded here was wrong:
`builtin-global-binding.ts` does bind imports (`declaredBinding` gives them `ANY`), and the review caught it. Turning
import names into non-references is not taken. It would still need every caller audited and a module census, for a
gain no caller has shown it needs.

## Result (2026-12-06, on main `f3facb47`)

- `scripts/prepared-byte-identity.mts`: 805 identical (main `f3facb47` vs this branch).
- gc byte-diff `--corpus sample` (`2ba7f6cf`): IDENTICAL, 2,226 binaries.
- acorn M1 and M2 (`2ba7f6cf`): 865 checks, 0 abort bodies, run completed.
- Node 25.9.0 (`2ba7f6cf`): `tests/issue-7839-prepared-dynamic-for-of.test.ts` 24/24, as a smoke test (no test file changed).
- **Equivalence, measured directly instead of through a census.** A scratch script (not committed) ran the old (main)
  and new predicates over every identifier in `src/`, `test262/test/language`, `test262/test/built-ins/Array` and
  `test262/harness`: 29,412 files and 2,436,306 identifiers, of which 32,932 are import names. It found **0
  differences** in either predicate. No caller can change its output, so the plan's census stands in as this proof.

## Review (fresh adversarial review, 2026-12-06)

PASS WITH NITS. Equivalence holds, both on targeted probes (each import form, `export import`, `catch`, binding-element
key versus name, labels, no parent pointers) and on the corpus.
- Fixed: the wrong rationale (the doc no longer names a caller, and the Decisions section is corrected); the title and
  plan now describe what landed; a long doc line is wrapped.
- Noted, not taken: `dom-capability.ts` (`isNonReferenceName && !isBindingSiteName`) still inverts the declared-name
  set. That is fine as a composition of the two shared predicates.
