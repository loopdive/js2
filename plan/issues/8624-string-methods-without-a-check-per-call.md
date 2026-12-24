---
id: 8624
title: "String methods without a check per call when nobody changes String.prototype"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: strings
es_edition: multi
goal: performance
parent: 8529
related: [7661, 7693, 8379]
origin: "Project lead, 2026-12-22: focus on arrays and number loops, step 6 (split and substring)"
---

# #8624 — String methods without a check per call when nobody changes String.prototype

## Problem

A program may replace a built-in method, so every call of `s.substring(…)` reads the method from `String.prototype` and compares
it with the original. Its result then counts as a value of any type, and the next operation asks for the type again. In most
programs nobody touches `String.prototype`.

## Measured (2026-12-22, before the dense arrays landed)

`string/substring` calls three string methods per round. Self time in V8's sampling profiler, in percent, modules as compiled, on
the branch of the dense arrays (#8536), machine under load:

| Part | linear | WasmGC |
|---|---|---|
| the loop itself, type tests included | 34 | 47 |
| compare the method with the original (`__js_strict_eq`) | 16 | 28 |
| read the method (`js.object.get`) | 12 | 5 |
| `__extern_is_undefined` | 21 | 2 |
| unbox the number | 9 | 3 |
| `substring` and `charCodeAt` themselves | 7 | 5 |

So the methods do about one fifteenth of the work. The function `run`, ten lines of JavaScript, is 8,600 lines of Wasm text.
V8 inlines differently on the two backends, so only the order of magnitude can be compared between the columns.

## Measured before the change (2026-12-23, commit 79d1ad15db)

### How many programs the proof covers

Counted with a hook in `source-dynamic-provenance.ts` that asks for `String` and `Object` (removed again).

| Programs | Covered | Of them with a string method call |
|---|---|---|
| `benchmarks/suites` | 24 of 24 | 13 |
| parity corpus with a dynamic lane (805 programs, 790 with one) | 789 of 790 | 1 |
| playground and competitive programs with a dynamic lane | 16 of 16 | 2 |
| 90 files of about 40 small npm packages that call string methods | 34 of 90 | 34 |
| Acorn | no | |

The npm files that fail do so for a computed read with an unknown key: alone in 27 files, together with a use of the global
object in 12, and for the global object alone in 4. In all of them the program could in fact replace a method.

So the proof covers more than the benchmarks. But in most calls the receiver is not known to be a string at compile time
(`variants[i % n]`, `lines[i]`): of 194 calls whose receiver the type checker calls a string, 29 are in covered files. The direct
call therefore must also be taken where a test at run time shows a string.

### Where the time goes

Self time in V8's sampling profiler, in percent, modules as compiled, machine under load:

| `string/substring` | linear | WasmGC |
|---|---|---|
| the loop itself, type tests included | 34.5 | 41.9 |
| read the method (`js.object.get`) | 24.0 | 12.9 |
| compare it with the original (`__js_strict_eq`) | 8.7 | 12.3 |
| `substring` and `charCodeAt` themselves | 21.2 | 15.5 |
| unbox the number | 6.7 | 4.2 |
| `__extern_is_undefined` | 1.4 | 4.0 |

| `mixed/text-search` | linear | WasmGC |
|---|---|---|
| `indexOf` itself | 26.9 | 37.8 |
| the loop itself | 20.0 | 15.8 |
| `startsWith`, `endsWith` themselves | 14.0 | 15.8 |
| read the method | 10.6 | 8.9 |
| box and unbox numbers | 10.3 | 16.0 |
| compare it with the original | 4.4 | 3.4 |
| ToBoolean of the answer | 4.3 | in the loop |

| `mixed/csv-parse` | linear | WasmGC |
|---|---|---|
| `split` itself | 31.3 | 42.5 |
| the loop itself | 14.7 | 35.0 |
| allocation and garbage collection | 24.5 | 15.1 |
| box, unbox and `typeof` tests | 14.3 | 1.0 |
| read the method | 5.8 | 2.9 |

### `split`, step by step

`.tmp/split.mts`, 2026-12-23, with the direct call built: microseconds of thread CPU time per text of about 1,000 characters, in
turns, the set-up subtracted. The first three steps take the text apart by hand, each with one step more. The texts are made at
run time, so that V8's cache of split results does not answer.

| Parts × characters | Step | V8 | WasmGC | linear |
|---|---|---|---|---|
| 1 × 1000 | `indexOf` only | 0.08 | 0.93 | 0.35 |
| | `split` | 0.14 | 1.03 | 0.42 |
| 11 × 90 | `indexOf` only | 0.15 | 1.12 | 0.58 |
| | `split` | 0.29 | 1.07 | 0.59 |
| | `split`, then `parts[k].length` of each | 0.29 | 1.24 | 0.87 |
| 100 × 9 | `indexOf` only | 0.89 | 2.27 | 2.79 |
| | and `substring` | 1.57 | 2.54 | 3.57 |
| | and `push` | 1.74 | 4.12 | 5.64 |
| | `split` | 2.23 | 1.54 | 2.17 |
| | `split`, then `parts[k].length` of each | 2.29 | 3.59 | 4.93 |
| 500 × 1 | `split` | 6.40 | 3.86 | 5.80 |
| | `split`, then `parts[k].length` of each | 6.43 | 13.84 | 18.17 |

Two bytes per character cost the same as one.

- **Search:** about 0.9 ns per character on WasmGC, 0.35 on linear, 0.08 in V8. It decides for few, long parts.
- **Making and storing a part:** about 6 ns on WasmGC and 11 on linear, V8 13. The parts are views of the text (offset and
  length), so no character is copied, and since f92d1f94db they are appended directly. Nothing is left to gain here.
- **Reading a part back:** about 20 ns on WasmGC and 25 on linear, V8 less than 1. For short parts that is more than the whole
  `split`. The loop asks for every element whether the array is still dense, whether the index is inside, and which type the
  value has.

In `string/split` and `mixed/csv-parse` V8 does not split at all most of the time: the texts are literals, and V8 keeps the parts
of a literal's split. With literals it needs 28 ns per split of eight parts, with the same texts made at run time 229 ns
(`.tmp/cache.mjs`). Our 109 ns on WasmGC and 161 ns on linear are really faster than V8's split and slower than its cache.

**Proposal** (its own issue): not `split` but its caller. `split` answers an array of strings only. As long as the array does
not leave the function, a loop over it can read the parts as strings: one check of the array before the loop, no type test per
element. It is what #8369 does for numbers. The faster search on WasmGC comes second, together with `indexOf`.

## Implementation Plan

Revised 2026-12-23 after the measurements above.

1. **One proof for all prototypes** (`src/ir/realm/pristine-prototypes.ts`). `arrayPrototypesArePristine` becomes
   `prototypesArePristine(intrinsic, …)`, asked for `Array` by the number vectors and for `String` by the direct call. It always
   covers `Object.prototype` too. Nothing there hides a method of `String.prototype`, but a getter there that is read off
   `String.prototype` sees that prototype as `this`.
2. **The direct call** (`src/ir/program/direct-string-calls.ts`, in the legalization, where the kinds of the values are known).
   One test of the receiver, at the place where JavaScript reads the method, decides for the read and the call. A string takes
   the method's row of `string-method-algorithms.ts`, any other value the read and the call of today. Nothing is claimed that
   was not claimed before, so nothing can be refused half way.
3. **The result keeps its type.** The rows already say what they answer.
   - A Boolean that is only tested (`if (s.includes(x))`) is the test itself, without a box.
   - `src/ir/program/string-answer-flow.ts` follows numbers into sums and local variables. A variable that holds nothing but
     numbers becomes an `f64`.
   - For a receiver that may be something else, the answer is a number only if no object of the program can have a method of that
     name. `memberIsRealms` (next to the proof) says so from the names in the source.
4. **Duplicate that goes:** `ownPropertyTestIsPristine` in `object-statics.ts` asked the same three questions about a name. Both
   now ask `sourceOnlyReadsMember` in `src/shared/intrinsic-prototype-writes.ts`. Two hand-written memories of answers in
   `src/ir/dynamic` become `remembered` (`remembered-answers.ts`).
5. Where the proof fails, the modules stay byte for byte. Acorn is the check for that.

Quality criterion: one proof for all prototypes, one table of the string methods, no second copy of a method's algorithm, and the
direct call is one module that the legalization calls in one place.

`split` gets a profile only (below).

### Risks

- `eval`, `new Function`, a changed global object, `Object.setPrototypeOf(String.prototype, …)`: the proof must say no.
- A receiver that is a `String` object can have a method of its own. Only a primitive string qualifies.
- The conversion of an argument can run code of the program, but that code belongs to the program the proof has read.

### Acceptance

- `string/*` clearly faster on both backends, no other benchmark slower, measured in turns against V8.
- Random programs agree with JavaScript, also with a method replaced before, between and after the calls.
- Acorn 23/23 files and 2/2 API cases on both backends, not slower.
- Quality: one proof for all prototypes and one table of the string methods.

## Result

2026-12-23, after the review, merged with 1552222e89 and measured against it, thread CPU time in turns (`.tmp/pair.mjs`, 21
blocks, load 140 to 170), milliseconds.

| Benchmark, as compiled | V8 | WasmGC before | WasmGC | linear before | linear |
|---|---:|---:|---:|---:|---:|
| `string/substring` | 0.068 | 0.706 | 0.088 (0.12) | 0.753 | 0.140 (0.19) |
| `string/startsWith-endsWith` | 0.256 | 0.462 | 0.312 (0.68) | 0.336 | 0.137 (0.41) |
| `string/indexOf` | 0.014 | 0.032 | 0.018 (0.57) | 0.036 | 0.013 (0.35) |
| `string/includes` | 0.015 | 0.029 | 0.019 (0.65) | 0.027 | 0.013 (0.50) |
| `string/case-convert` | 0.038 | 0.174 | 0.090 (0.52) | 0.189 | 0.093 (0.49) |
| `string/concat-long` | 0.003 | 0.012 | 0.005 (0.43) | 0.011 | 0.005 (0.48) |
| `string/trim` | 0.116 | 0.262 | 0.165 (0.63) | 0.339 | 0.196 (0.58) |
| `string/replace` | 0.057 | 0.108 | 0.086 (0.79) | 0.121 | 0.094 (0.78) |
| `string/split` | 0.265 | 1.188 | 1.104 (0.93) | 1.763 | 1.665 (0.94) |
| `mixed/text-search` | 0.221 | 1.454 | 0.650 (0.45) | 1.079 | 0.514 (0.48) |
| `mixed/csv-parse` | 0.307 | 1.257 | 1.195 (0.95) | 1.615 | 1.559 (0.97) |

With `-O3`, WasmGC and linear: `substring` 0.15 and 0.18, `text-search` 0.57 and 0.41, `startsWith-endsWith` 0.65 and 0.41,
`split` 0.92 and 0.95, `csv-parse` 0.95 and 0.95.

- 44 of the 96 modules differ from the base, those of the eleven programs above, and each of them is smaller.
- All `array/*` benchmarks, `fibonacci`, `matrix-multiply`, `sieve` and `concat-short` are byte for byte the same.
- **Memory** (b7ec291c57 against 79d1ad15db, not measured again after the review): the WasmGC modules allocate the same per run (`substring` 313 KB, `split` 821 KB, `csv-parse` 2,016 KB). Linear
  memory after 40 runs is the same 16 MB; `indexOf`, `includes` and `concat-long` no longer need it.
- **Module size**, WasmGC and linear as compiled: `substring` 61.8 to 44.9 KB and 88.9 to 57.3 KB, `text-search` 75.1 to 63.1 KB
  and 109.9 to 86.8 KB. With `-O3` `includes` is 471 bytes on WasmGC (31.8 KB before).
- What each part adds (b7ec291c57, time with everything over time without this part, WasmGC and linear, as compiled). Following numbers:
  `substring` 0.15 and 0.21, `text-search` 0.65 and 0.62. The fact about the name: `text-search` 0.78 and 0.59, `case-convert`
  0.64 and 0.56. The Boolean as a test: `text-search` 0.93 and 0.96, with `-O3` 0.95 and 0.89. For `startsWith-endsWith` it is
  1.07 on WasmGC as compiled, for a reason not looked for, and 1.00 with `-O3`, on linear 0.96 and 0.85.

### On main, 2026-12-24

Merged with be88d49346 (#8665 and all below it, main at ea62ed57ab) and measured against it. Thread CPU time in turns, 21 blocks, load
5 to 7, milliseconds, the ratio in brackets:

| Benchmark | V8 | WasmGC before → after | Linear before → after | WasmGC `-O3` | Linear `-O3` |
| --- | ---: | --- | --- | --- | --- |
| string/substring | 0.043 | 0.444 → 0.046 (0.10) | 0.445 → 0.087 (0.20) | 0.333 → 0.043 (0.13) | 0.400 → 0.072 (0.18) |
| string/startsWith-endsWith | 0.185 | 0.249 → 0.186 (0.74) | 0.201 → 0.064 (0.32) | 0.251 → 0.162 (0.65) | 0.169 → 0.064 (0.38) |
| string/indexOf | 0.010 | 0.019 → 0.010 (0.52) | 0.020 → 0.007 (0.36) | 0.017 → 0.008 (0.45) | 0.020 → 0.007 (0.34) |
| string/includes | 0.010 | 0.017 → 0.010 (0.58) | 0.015 → 0.007 (0.49) | 0.012 → 0.008 (0.65) | 0.014 → 0.008 (0.55) |
| string/case-convert | 0.027 | 0.102 → 0.058 (0.57) | 0.122 → 0.054 (0.45) | 0.087 → 0.047 (0.54) | 0.083 → 0.052 (0.63) |
| string/concat-long | 0.002 | 0.008 → 0.004 (0.48) | 0.006 → 0.004 (0.61) | 0.004 → 0.002 (0.54) | 0.006 → 0.004 (0.67) |
| string/trim | 0.077 | 0.154 → 0.093 (0.60) | 0.150 → 0.095 (0.63) | 0.146 → 0.081 (0.55) | 0.164 → 0.096 (0.58) |
| string/replace | 0.043 | 0.064 → 0.052 (0.82) | 0.085 → 0.057 (0.67) | 0.069 → 0.054 (0.79) | 0.066 → 0.054 (0.81) |
| string/split | 0.174 | 0.700 → 0.645 (0.92) | 1.146 → 1.008 (0.88) | 0.801 → 0.768 (0.96) | 1.060 → 1.031 (0.97) |
| mixed/text-search | 0.157 | 0.648 → 0.408 (0.63) | 0.649 → 0.334 (0.51) | 0.687 → 0.403 (0.59) | 0.502 → 0.233 (0.46) |
| mixed/csv-parse | 0.198 | 0.744 → 0.661 (0.89) | 1.142 → 1.152 (1.01) | 0.738 → 0.649 (0.88) | 0.965 → 0.915 (0.95) |

All other modules are byte for byte the same (`array/*`, `fibonacci`, `matrix-multiply`, `sieve`, `concat-short`). Their ratios of 0.98 to
1.03 show the noise.

### Checks on that state

- Type check, all 34 source gates, 2,760 tests in 100 files. 11 fail, the same 11 on be88d49346, 6 of them for missing Test262 files.
- Acorn 23/23 files and 2/2 API cases on both backends. Parity corpus: 766 programs the same, 39 refused, none different.
- 1,008 random functions on both backends: 1,872 answers, none wrong. 12 of the 168 programs change the prototype through `"".__proto__` or a
  computed key and abort at run time. Two of them were run on be88d49346 as well and abort there, too.
- 18 deliberate mistakes in the new code, one at a time. Two passed at first and have a test now: a number in the variable of a
  `catch`, and an array or an object that is never a string beside one that is. One more passes because it can only cost speed: a
  number in a variable that is also used as a value of any type.

### Checks before the merge

On the state merged with 1552222e89:

- `tests/issue-8624-*` (the proof on 59 source texts), `issue-8537-*` and `issue-8369-number-vectors` pass. After the last repair
  (`Object` in the proof) the proof's tests and the ten affected programs ran again, not the rest.
- Each repair of the review taken out again: a test fails.

On b7ec291c57, before the review:

- 1,002 random functions on both backends (2,004 answers), and 96 more in programs that replace a method before or in the middle
  of the calls: no difference from JavaScript.
- `tests/issue-8624-*`: the proof on 51 source texts, programs for every risk above on both backends, 16 random functions on
  each. Thirteen deliberate mistakes in the new code, one at a time: the tests notice each.
- Parity corpus: 765 programs the same on both backends, 40 refused by both, none different, as before.
- Acorn: 23/23 files and 2/2 API cases on both backends. Both modules are byte for byte those of before, since Acorn reads
  computed keys and the proof says no.

### Review (2026-12-23)

A fresh review of b7ec291c57 ran about 16,000 random answers, 110 proof texts and all pairs of 26 odd arguments. It found two
mistakes, both repaired with tests that failed before:

- **A wrong answer.** The proof asked for the direct parent of a member, so `delete (String.prototype.indexOf)` in parentheses
  passed as a plain read: a loop answered as if the method were still there. The proof for number vectors had the same gap with
  `delete (Array.prototype.push)`. `isPlainMemberRead` in `src/shared/intrinsic-prototype-writes.ts` now looks past parentheses
  and type wrappers, for both. The same repair covers `(String.prototype.__defineGetter__)(…)` and `(String.prototype.valueOf)()`.
- **A path that was missed.** In `for (…; i = i + 1)` the read of `a[i].m` belongs to the own-data groups
  (`dynamic-own-data-groups.ts`), which expanded it themselves, so the call was not recognised and still compared the method,
  with `__same_read_builtin`. The tests only looked for `__js_strict_eq`. The groups now leave the callee of a string method
  alone, and the tests look for both names. 10 of the 11 `split` calls of `csv-parse` have this form. This was the reason for its
  loss on WasmGC, not V8's inlining, as this file said before.

The same check of every route to a prototype showed a third one, also wrong in b7ec291c57: a getter on `Object.prototype`, read off
`String.prototype`, sees the prototype as `this` and can change it. The proof now asks for `Object` as well, as the count above
did from the start and as the number vectors always did.

The review also measured `t.replace(/-/g, "+").length + t.search(/c/)` in a loop on linear: 1.06 to 1.08 of the time before, and
0.96 with V8's inlining switched off. The cause was not searched for.

### Second review (3c9b0033d4, 2026-12-24)

About 190 proof texts, 110 programs by hand and 240 random functions. Two mistakes that main does not have in its string calls, and
one gap without a wrong answer. Each has a test that failed before:

- **A wrong answer.** `String.patch = function () { this.prototype.charAt = f; }; String.patch()` changes the prototype without
  naming it: a member called on the constructor sees it as `this`, and so does a getter of `Function.prototype`. This file and the
  comment of the proof said that the program aborts at such a call. It does not. The proof now takes only the realm's own statics
  off the constructor, and only if no code writes a member of that name (`sourceConstructorMembers`).
  **The number vectors on main (ac5a06768a) have the same mistake**: with `this.prototype[3] = 1000` in such a method, a gap in an
  array of numbers reads NaN instead of 1000. They ask the same proof, so it is closed there, too.
  A second look (88167c5e05) found two more ways of the same kind: `String[0]()` and `String instanceof K`, whose `Symbol.hasInstance`
  gets the constructor as its argument. The rule named what is dangerous. It is turned around now (`constructorUse`): it names the
  uses that hand the constructor to no code of the program, and any other use is a no. `Function.prototype` has to be the realm's, too,
  and a computed read whose key is known to be `"String"`, `"Array"`, `"Object"` or `"Function"` is a no.
  The last look (b23689ed00) found one entry too many: `Array.prototype.map.call(o, String)` passed, though another module may have
  replaced `map`, and a spread before `String` makes it the callback's `this`. It is a no now. Two routes pass the proof and abort
  today, since the realm does not model them: `Object.getOwnPropertyDescriptor(globalThis.valueOf(), "String")`, and `"".constructor == ""`
  with a changed conversion. Whoever models the first has to extend the proof.
- **An abort.** `Object.assign("qqb", {})` makes a String object, but the scan that says whether a program may hold one did not
  know it. Before, the call by the method's value hid that. The scan now counts a target that its syntax does not rule out.
- **The gap.** `Object.defineProperty(...x)` and `Reflect.set(x, ...y)` may define a member under any name. Both abort today.

A chain of 5,000 variables, each a copy of the next and the last of any type, takes 17.3 s to compile instead of 12.7 s. Programs with
many calls compile faster: 1,600 calls in one function 9.8 s instead of 45.3 s.

### Found on the way, not part of this

All of them behave the same without this change.

- The answer of a string method stored in a number variable (`let at = 0; at = s.indexOf(",");`) is refused in a program that
  creates no function value: `js.closure.call:1 needs runtime function materialization`. What #8056 left over.
- `n = n + "abc".length` with an untyped `n` is refused: "a dynamic value flows into number without a conversion".
- `replace` with a string search and a `$` in the replacement aborts.
- `(String.prototype.indexOf) = f`, a store to a target in parentheses, aborts when it is reached.
- `Object.assign(String.prototype, …)`, `Object.setPrototypeOf(String.prototype, …)`, `"".__proto__` and a store through
  `this.String.prototype` trap at run time.
- The last case of `tests/issue-7700-string-regexp-replace.test.ts` fails on 79d1ad15db: a store to `RegExp.prototype.exec` runs,
  and only the `replace` after it aborts.

### What could come next

1. Read the parts of `split` as strings (above).
2. `indexOf` on WasmGC: 0.9 ns per character against 0.35 on linear, more than half of what is left of `text-search`.
3. Programs the proof cannot cover, Acorn among them: a flag that the runtime sets when `String.prototype` changes, so that a
   call tests the flag instead of reading and comparing the method. 27 of the 90 npm files fail only for an unknown computed key.
4. A Boolean that is boxed and tested at once in any program: fold it where ToBoolean is lowered (`projectTruth`).
