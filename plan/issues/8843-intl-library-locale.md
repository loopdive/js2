---
id: 8843
title: "Intl library, first part: Intl, getCanonicalLocales, Intl.Locale, supportedValuesOf"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: Intl
goal: ir-full-coverage
parent: 6717
related: [8136, 8373, 8579, 8663, 8712, 8755, 6809]
assignee: "ttraenkler/intl-stdlib"
---

# Intl library, first part: Intl, getCanonicalLocales, Intl.Locale, supportedValuesOf

`Intl` (ECMA-402) on the standalone path is a set of rows without behaviour (#8136). This issue starts the real one, as a library in
TypeScript in `src/stdlib/intl/`, written like the Temporal library in `src/stdlib/temporal/`. No compiler module changes: a program
gets a library through #8373, which is not on main, so **no program has this library yet**.

## Implementation Plan

1. **Shared parts.** The readers of options and the definition of a member know nothing about Temporal. They move to
   `temporal/get-option.ts` and `temporal/define-member.ts`, and Intl imports them.
2. **The rule of #8579** holds: `intrinsics.ts` takes each built-in once at the start, no other function names one, and the slots of
   a `Locale` stand in a WeakMap.
3. **Tags.** `language-id.ts` and `locale-id.ts` read a Unicode locale identifier with a cursor and write it in its canonical form
   (UTS 35, "Canonicalize"): the aliases of languages, scripts, regions, variants and the values of the extensions `-u-` and `-t-`.
4. **Likely subtags** (`likely-subtags.ts`) for `maximize` and `minimize`.
5. **`Intl.Locale`** with all options and getters, `Intl.getCanonicalLocales`, `Intl.supportedValuesOf`.
6. **Data.** `scripts/generate-intl-stdlib-data.mjs` writes `locale-data.ts` from the pinned CLDR 48.2.0 in `assets/intl/`. A table
   is one text and not an object, because a compiled program pays for every property. `--check` compares, and a test runs it.
7. **Checks.** One table of cases for the library in node, the `Intl` of node 25 and the compiled library, also with every built-in
   replaced. The files of test262 in node.

### Which locales

- `getCanonicalLocales`, the constructor and all getters: every tag. The data are all aliases of CLDR 48.2 that a tag can have.
- `maximize` and `minimize`: 593 languages, namely those with two letters, with a locale in CLDR, with several entries, likely
  for a script or region, or put in place of an alias. CLDR has likely subtags for some 6,600 languages more, for example `aae`, which
  would cost a program 70,000 bytes. A tag with one of them comes back as it is, which is what the specification says for a tag
  without data. Node adds the subtags there.

### Not in this part

- The methods of Intl.Locale-info (`getCalendars`, `getCollations`, `getHourCycles`, `getNumberingSystems`, `getTextInfo`,
  `getTimeZones`, `getWeekInfo`). They do not exist, so a call throws a TypeError.
- `Collator`, `DateTimeFormat`, `DisplayNames`, `DurationFormat`, `ListFormat`, `NumberFormat`, `PluralRules`,
  `RelativeTimeFormat`, `Segmenter`. `Intl.X` is undefined. So `supportedValuesOf` lists only the values that the specification
  demands: no currency and no collation, the calendars `gregory` and `iso8601`, the time zone `UTC`.

## Results

Measured 2026-12-23. The library in a program: the compiler of the branch of #8373 (67900ec837) with the branch of #8663 and a
local patch that supplies `Intl` (last section). Neither branch nor patch is part of this change.

| Files of test262, `intl402/Intl` and `intl402/Locale` | Files | Pass |
| --- | --- | --- |
| library in node, `Intl` | 66 | 55 |
| library in node, `Locale` | 168 | 114 |
| compiled, main 6e143a4f4e without the library | 182 | 2 |
| compiled, with the library | 182 | 143 |

The compiled runs leave out the 52 files of Intl.Locale-info, which fail in node. No file is lost. In node 9 files of `Intl` need a
type of a later part and 2 a `DateTimeFormat`; the other 2 files of `Locale` need `$262.createRealm` and the likely subtags of `aae`.

The 39 compiled files that do not pass:

- 27 stop in `testIntl.js`, and one more that includes it takes too long.
- 5 call `Object.entries`, or another built-in, in a way that the realm of that compiler has no body for.
- 4 throw, as in node: they need `DateTimeFormat` or `DisplayNames`.
- `getCanonicalLocales(Symbol())` stops by name: "Object(v) of a symbol: Symbol objects are not implemented".
- One needs `$262.createRealm`.

**Agreement with node 25.** 113,564 tags and calls, made at random from subtags and aliases, compared with ICU. What remains different
is deliberate or a difference in the data: CLDR 48.2 has `sgn-NO` as `nsi` and node as `nsl`; node does not drop `Zzzz` and `ZZ` where a
tag has all three subtags, which UTS 35 demands; node minimizes `und-CW` to itself and test262 wants `pap`; node 25 has no
`variants`; and the languages without likely subtags above.

**Costs**, compiled with names, on a machine that other work used too:

| Program | Bytes | Compile, CPU |
| --- | --- | --- |
| `console.log("x")` | 45,947 | 1.0 to 1.2 s |
| one `new Intl.Locale(…).maximize()` | 505,392 (137,361 with gzip) | 10.4 to 11.0 s |

About 155,000 of these bytes are constant texts, mostly the 27,000 characters of data: the compiler writes a text as an array made by
code, which takes 2.7 bytes for a character. A data segment would take one. The names take 59,000 bytes. A program that does
not name `Intl` pays nothing. The module starts in 16 to 18 ms.

## For the issue that supplies the library to programs

- The realm has its own rows for `%Intl%` (#8136). With the library, the compiler reports `invalid Script global enumeration`, because
  both define the global. The measurement above took the row out (`realmObject("Intl", "intl")` in `builtin-prototype-keys.ts`) and
  added `Intl` to `STANDALONE_ABSENT_GLOBAL_NAMES` (`provided-global-name.ts`), as it is done for `Temporal`.
- The rows make 26 files of `Collator`, `NumberFormat` and `DateTimeFormat` pass that look only at names and descriptors. A program
  whose `Intl` is this library would lose them. It must wait for these three types, or take them from the rows.
- `testIntl.js`, the harness file that most files of test262 for Intl include, stops in the compiler: "a computed string key the
  receiver's chain lacks". It hides the result of the library in those files.
