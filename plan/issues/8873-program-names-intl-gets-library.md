---
id: 8873
title: "Prepared IR path: a program that names Intl gets the library"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-23
updated: 2026-12-25
priority: medium
horizon: m
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
language_feature: Intl
goal: ir-full-coverage
parent: 6717
related: [6717, 8136, 8373, 8843, 9333]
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

Way 1, with the constructors of [FormatJS](https://github.com/formatjs/formatjs) (MIT License): it implements all of ECMA-402 in
JavaScript, and test262 is its own test.

| What | Where |
| --- | --- |
| Tags, `Locale`, choice of the locale, `supportedValuesOf` | `src/stdlib/intl` (#8843), used by FormatJS instead of its own packages |
| The constructors but `Segmenter` | `third_party/formatjs`, changed; the README there lists the differences |
| Joining both to parts by the members of `Intl` that need them | `scripts/build-intl-library.mjs`, output `src/stdlib/generated/intl-library.ts` |
| Which parts a program gets | `src/compiler/intl-library.ts`, a `RealmLibrarySupply` beside the one of the timers |

- The realm's own rows for `Intl` (#8136) go, with `intl-services.ts` and the realm family `intl`: `Intl` is now a name that a
  library provides, as `Temporal` is.
- A program names the constructors it uses: `new Intl.NumberFormat(…)`, `const { Collator } = Intl`. `Intl` as a value, a computed name
  and the text `"Intl"` bring all of them.
- Quality: one build script, one supply, no second canonicalizer of tags, and no list of modules in the tests beside the build.

## Results (2026-12-25)

English is the only language so far. Other languages, `Segmenter`, other calendars, Temporal in `DateTimeFormat`, and
`toLocaleString` and `localeCompare` are #9333.

- **Programs that do not name `Intl`:** the 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes as main `36e68408b1`.
- **test262, library in node:** the 939 files of the eight constructors pass, but for 152 that need another language, another calendar,
  Temporal or a second realm (all listed in `tests/fixtures/intl402-later.json`).
- **Against the `Intl` of node 24 (ICU 78.3):** of 398,772 offsets and names of time zones 2 differ (America/Havana, November 2026). Of 72,200
  comparisons of texts 80 differ, all with ideographs outside the main blocks (their ranks are 600 KB and left out).
- **Compiled (WasmGC, not optimized), with the realm:**

| Program | Module | gzip | Compile time | Memory |
| --- | --- | --- | --- | --- |
| `typeof Intl` | 458 KB | 117 KB | 14.5 s | 641 MB |
| `NumberFormat` | 1,018 KB | 238 KB | 40.1 s | 1,052 MB |
| `ListFormat`, `DisplayNames`, `Collator` | 1,427 KB | 324 KB | 40.0 s | 1,071 MB |
| `DateTimeFormat` | 2,108 KB | 358 KB | 52.8 s | 1,333 MB (runs with a heap of 700 MB) |
| all | 3,272 KB | 591 KB | 81.9 s | 1,603 MB |

Two compiles at a time on four cores. **Compile time and memory are the open point**: a test worker with a heap of 1 GB cannot compile all of them at once, and
most files of `intl402` include `testIntl.js`, which names nearly all. Before CI counts that folder, the library has to be compiled once and
stored (#9333).

**Limits:** as every library, `Intl` joins only a program compiled with `allowJs`, which the option `--ir` and the command line always set; the
internal entry without it now has no `Intl` object, where #8136 had one that could only answer its names. A name that is put together at
run time (`globalThis["In" + "tl"]`) brings nothing.

**Review** (fresh context, 15 findings): fixed are the names inherited from `Object.prototype` that hid constructors, short names of `DisplayNames`,
lists without a generator, double parsing, copied boilerplate of the build scripts, dead exports, and weak tests. Two differences to node in
rare formats of `DateTimeFormat` go to #9333.

## Acceptance criteria

- [x] The program above gives `en-Latn-US`.
- [x] The names and descriptors that #8136 modelled are those of node, for every constructor.
- [x] A program that does not name `Intl` has the same bytes as before.
- [x] No duplicate of an existing helper: FormatJS uses the tags and the locale choice of `src/stdlib/intl`.
