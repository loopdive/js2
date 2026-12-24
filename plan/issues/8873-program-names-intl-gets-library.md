---
id: 8873
title: "Prepared IR path: a program that names Intl gets the library"
status: blocked
sprint: Backlog
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
language_feature: Intl
goal: ir-full-coverage
parent: 6717
related: [6717, 8136, 8373, 8843]
---

# A program that names `Intl` gets the library

## Problem

`src/stdlib/intl/` (#8843) implements `Intl.getCanonicalLocales`, `Intl.Locale` and `Intl.supportedValuesOf`. Main can supply a
program with a library (#8373, `RealmLibrarySupply`), but no supply for `Intl` exists, and one alone is not enough.

**What happens today** (2026-12-23, the branch of #8843 with main `97aa160093`, a `RealmLibrarySupply` with the
global `Intl` and the text of `linkedIntlLibrary()`): `new Intl.Locale("en").maximize()` compiles without an error and stops when
the library starts:

```
RuntimeError: unreachable
    at native-realm:builtins:unmodelled:%GlobalObject%
    at native-realm:builtins:findOwn
    at native-realm:builtins:defineData
    …
    at defineMember
```

The library defines `Intl` on the global object, and the realm has rows of its own for that name (#8136,
`realmObject("Intl", "intl")` in `src/ir/program/builtin-prototype-keys.ts`). `Temporal` does not have this conflict: it is in
`STANDALONE_ABSENT_GLOBAL_NAMES` (`src/shared/contracts/provided-global-name.ts`).

A program that does not name `Intl` is not affected.

## Why it has to wait

The rows of #8136 make 26 files of test262 for `Collator`, `NumberFormat` and `DateTimeFormat` pass that look only at names and
descriptors (measured for #8843, 2026-12-23). The library has none of these types. **Replacing the rows today would lose these 26
files.** So the change waits for one of two things:

1. the library has the three types itself, or
2. the realm and the library are combined: the realm keeps the namespace object and its three services, and the library adds
   its members to that object.

The second way needs an answer to: which of the two defines `Intl`, its `@@toStringTag` and the order of its keys, and how the
library gets hold of the realm's object.

## Implementation Plan

To be written when one of the two conditions holds. Known parts:

- A supply for `Intl` beside the one for Temporal. The test helper `tests/helpers/intl-library.ts` joins the modules today; the runner needs the same text.
- With way 1: take `Intl` out of the realm's rows where the library is supplied, and nowhere else. A prototype for #8843 did
  that and passed 143 of 182 files of `intl402/Intl` and `intl402/Locale`, against 2 without the library.
- `testIntl.js`, the harness file that most files of test262 for Intl include, stopped in that compiler: "a computed string key the
  receiver's chain lacks". Measure again first: it hides what the library does in 27 files.
- Size: one `new Intl.Locale(…).maximize()` was 505,392 bytes.

## Acceptance criteria

- The program above gives `en-Latn-US`.
- No file of `intl402` that passes on main is lost, above all not the 26.
- A program that does not name `Intl` has the same bytes as before.
