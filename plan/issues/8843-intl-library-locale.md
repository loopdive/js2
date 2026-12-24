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
related: [8136, 8373, 8579, 8663, 8712, 8755, 6809, 8872, 8873]
assignee: "ttraenkler/intl-stdlib"
---

# Intl library, first part: Intl, getCanonicalLocales, Intl.Locale, supportedValuesOf

`Intl` (ECMA-402) on the standalone path is a set of rows without behaviour (#8136). This issue starts the real one, as a library in
TypeScript in `src/stdlib/intl/`, written like the Temporal library in `src/stdlib/temporal/`. No compiler module changes. **No
program has this library yet**: main can supply one (#8373), but #8873 has to connect this one first.

An older canonicalizer of tags, `src/shared/intl-locale-canonicalization.ts` (#6809), stays. Only its own test uses it, and #8872
proposes to remove it in favour of this library.

## Implementation Plan

1. **Shared parts.** The readers of options and the definition of a member know nothing about Temporal. They move to
   `get-option.ts` and `define-member.ts`. With `intrinsics.ts`, `lists.ts`, `ascii.ts` and `mathematical.ts` they stand in
   `src/stdlib/shared/`, which both libraries import.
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

**Agreement with node 25.** The first version claimed that what remains different is deliberate or a difference in the data. That
was wrong: tags with more than one alias had a wrong form (Review, 1). Measured again after the fix, on 2026-12-23 with node 25.9:
44,238 and 55,860 random tags (canonical form, all getters, `maximize`, `minimize`), 122 calls, and every language of an alias
with every variant and region of an alias, which are over 20,000 tags and part of the test. The differences that are left:

| Tag | Library | Node | Reason |
| --- | --- | --- | --- |
| `en-posix` | `en-posix` | `en-u-va-posix` | Node converts the variant `posix`, and its `baseName` holds `-u-va-posix`. UTS 35, "Legacy Variants": "a conversion process, not a canonicalization process" |
| `sgn-NO` | `nsi` | `nsl` | CLDR 48.2 against the data of node |
| `bh`, `tw` | `bho`, `ak` | unchanged | only in `getCanonicalLocales`; `new Intl.Locale("bh")` is `bho` in node too |
| `sgn-280-aaland` | `gsg-AX` | `gsg` | node applies the variant before it knows that `280` is `DE`. For `sgn-DE-aaland` both say `gsg-AX` |
| `zh-xiang-hakka-lojban` | `hak` | `hsn` | UTS 35 orders the aliases, `hakka` before `xiang` |
| `art-lojban-lojban`, `az-u-sd-cn51-a1-foo` | RangeError | a tag | the same variant twice, and a key that does not end with a letter |
| `ro-t-d0-fwidth-foo-d0-name` | `…-d0-charname-d0-fwidth-foo` | the other order | the same key twice in `t`: node sorts by the value before its alias |
| `{ collation: "yes" }`, `en-u-co-yes` | `co-yes` | `co` | CLDR has `yes` as an alias of `true` only for keys that have the value `true` |
| `en-Zzzz-US` and `en-Latn-ZZ`, `maximize` | `Zzzz` and `ZZ` replaced | kept | UTS 35, "Add Likely Subtags" |
| `und-CW`, `minimize` | `pap` | `und-CW` | test262 wants `pap` |
| `variants`, Intl.Locale-info | the first, not the second | the second, not the first | node 25.9 has no `variants` |
| `aae`, `maximize` | `aae` | with subtags | the languages without likely subtags above |

A `new.target` whose `prototype` is null: the library gives the new locale `Object.prototype`, the specification and node
`Intl.Locale.prototype`. `Intl.Locale` is a class of the language, and `new.target` does not reach the place where the language
chooses the prototype. The types of Temporal are written in the same way. Not changed here.

**Costs**, compiled with names, on a machine that other work used too:

| Program | Bytes | Compile, CPU |
| --- | --- | --- |
| `console.log("x")` | 45,947 | 1.0 to 1.2 s |
| one `new Intl.Locale(…).maximize()` | 505,392 (137,361 with gzip) | 10.4 to 11.0 s |

About 155,000 of these bytes are constant texts, mostly the 27,000 characters of data: the compiler writes a text as an array made by
code, which takes 2.7 bytes for a character. A data segment would take one. The names take 59,000 bytes. A program that does
not name `Intl` pays nothing. The module starts in 16 to 18 ms.

## The library in a program

Not connected. #8373 is on main since 2026-12-23. A program that names `Intl`, with this library as the supply, compiles and then
stops at the start of the library in `native-realm:builtins:unmodelled:%GlobalObject%`, called from `defineMember`: the realm has
its own rows for `Intl` (#8136). Replacing these rows today would lose 26 files of `Collator`, `NumberFormat` and `DateTimeFormat`
that pass, so the connection waits for these types or combines the two. #8873 has the details.

The measurements above took the row out by a local patch (`realmObject("Intl", "intl")` in `builtin-prototype-keys.ts`) and added `Intl`
to `STANDALONE_ABSENT_GLOBAL_NAMES`.

## Review

Findings of a reviewer with fresh context, 2026-12-23, and the answers.

1. **Wrong canonical form, and canonicalizing again changed it.** `cmn-xiang` gave `zh` and not `hsn`: the aliases with a variant were
   looked up before the alias of the language, and never again. Fixed in `language-id.ts`. The aliases of the language, with a
   variant first, now repeat until none matches; then script and region, the sign languages, and the variants with any language
   (`und-aaland`). That is the order of UTS 35, "Processing LanguageIds", and the test holds each case that was named. Two new
   checks run over every language of an alias with every variant and region of an alias, also inside `-t-`: a canonical form is
   its own canonical form, and it is the one of node but for `sgn-NO`. The claim about the differences to node is corrected
   above, with `posix`.
2. **A second canonicalizer** (`src/shared/intl-locale-canonicalization.ts`). Another lane's file, so it stays. #8872 proposes the removal.
   Named above and in the header of `src/stdlib/intl/index.ts`.
3. **`new Intl.Locale("x", null)` threw a RangeError.** ECMA-402 converts the tag, then the options, and checks the tag's syntax
   after that. Fixed, with a row in the table. The constructor and `getCanonicalLocales` now read a tag with the same function,
   `toTag`.
4. **The aliases of the extension `t` were typed by hand** from a file that was not pinned, and one was missing: `m0-tekie-alibekit` is
   `m0-tekieali`. `transform.json` and `transform-destination.json` of the same commit of CLDR are now pinned with size, hash and
   source like the others, and the generator reads them. The five other files for `t` have no alias.
   `npm run generate:intl-data` runs both generators.
5. **Helpers of both libraries in `temporal/`.** Moved to `src/stdlib/shared/`. No open PR of this morning's list and no commit on main
   after #8755 touches `src/stdlib/temporal`. The joined text of Temporal has the same statements as before. The getter `variants`
   uses `withoutHyphen` and `toSubtag`.
6. **A `new.target` with a null prototype.** Documented above and at the class, not changed.

Tests on 2026-12-23 with main `97aa160093`: both files of this issue, #6717, #6809 and all of Temporal pass, except the compiled
program of `tests/issue-8712-temporal-compiled-table.test.ts`. It stops in `__realm_builtin_caller` with `unreachable`, and it does so
at the same place with the library's text from before the move. The compiler sources of the branch are those of main, so main
has this failure.
