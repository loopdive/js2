---
id: 8474
title: "Prepared IR path: a dynamic `+` adds Numbers in place and shares the rest of its algorithm"
status: done
completed: 2026-12-23
pr: 8499
assignee: ttraenkler/claude-lead
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7526, 7682, 7777, 8030, 8378, 8487, 8514, 8515]
---

# #8474 — the dynamic `+`

## Problem (measured)

Every `+` over operands the compiler cannot type holds the whole algorithm of §13.15.3: both operands' ToPrimitive, the
string test, the concatenation with both ToStrings, and last the sum of two Numbers. A Number passes every other
kind's test first.

```js
function add(a, b) { return a + b; } // 392 bytes; `a - b` is 114
```

2026-12-22, main f1df84e337, target standalone, no BigInt in the program. CPU time of one loop iteration, best of 6:
`r - b` 1.2 ns, `a + b` 6.2 ns. 200 functions `a + b`: 140,055 bytes and 2.4 s of compile time; 200 functions `a - b`:
83,638 bytes and 1.3 s.

## Implementation Plan

1. `src/ir/program/shared-operator-site.ts` (new, one function): a dynamic operator's site. `numbersOrShared` tests each
   operand that is not known to be a Number, does the operation of two Numbers in place and calls the operator's shared
   function otherwise. #8378 writes the same shape for `-`, `*`, `&`, ... in a program that holds a BigInt and takes this
   function when it merges main, in place of its own.
2. `src/ir/program/to-primitive-variants.ts`: one row for `+` in the table of shared functions, which #8363 gave parameter
   lists.
3. `src/ir/program/dynamic-addition.ts`: `additionBuilder` moves out of `dynamic-value-chains.ts`, which was 775 lines. It
   answers `site`, taken where both operands may be Numbers and one may be more, and `whole`, today's algorithm
   unchanged: the shared function's body and every other site's code. A `+` answers a Number or a string, which the next
   `+` of a chain now knows.

What stays at the site: the refusal of a program that names a `Symbol` it does not hold (in the converting function),
and the program-wide abort site of a BigInt sum (at the first addition). A program without shared conversions
(`sharedToPrimitive`) writes the algorithm in place as before.

### Acceptance criteria

- Numbers faster; no row more than 5 % slower than main without a reason stated.
- `"a" + v` and other sites with a decided kind keep their code.
- Refused and aborting programs keep their verdicts and names.
- Census lists: no pass lost. Bytes: before and after over the byte fixture.
- Code quality: one site shape for all dynamic operators, no second copy of the algorithm.

## Review of PR 8499 at 69a0b5efd7: NOT MET, and its answer

1. **A member read of a sum without an answer** (`var s = a + b; if (c) return s.toString()`) cost the function every other
   answer: a `+` answers a Number or a string, no kind of which has `toString`, and an access that no kind answers was a
   compile-time refusal, the abort of the whole function. It is a run-time abort at the access now, with the same name.
   The narrowing stays. The rule is the access's own (`dynamic-member-access.ts`), so it also holds for a member of a
   function (`f.constructor`, `f.__proto__ = null`): four tests that pinned the refusal assert the abort and its name.
2. **Concatenation, and calls after Number and string arguments, were slower** (1.2 to 1.6 times). Three causes:
   - V8 no longer inlined the unboxer. #8515 splits it, and this change builds on that.
   - The shared function took the string pairs last. It now tests two strings, a string and a Number, a Number and a string,
     and then runs the algorithm. One arm for both mixed orders is less code but makes `"ab" + 4` 1.16 times as slow.
   - The site called the shared function in two places, once per operand's test, which made `function add(a, b) { return a + b; }`
     1.1 times as slow as main. It now tests both operands before one branch.
3. **An operand that is an object of the realm the program lacks** (a Date, a Proxy) traps, on main too: #8514.

## Results (2026-12-22, target standalone)

CPU time of one program, best of 9, on a busy machine: rows repeat within about 5 %. "Main" is the base of the review
(before #8515), "split" is #8515 alone, "now" is this change on top. **What ran before** names the arguments the function
under test has seen, since V8 compiles by them.

| program | ran before | main | split | now | now / main | now / split |
|---|---|---|---|---|---|---|
| `r - (a + b)`, integers | nothing | 205 ms | 177 | 183 | 0.89 | 1.03 |
| the same, 100,000 short calls | nothing | 196 | 167 | 175 | 0.89 | 1.05 |
| the same | a string and an object | 323 | 318 | 194 | 0.60 | 0.61 |
| the same, fractions | a string, an object, Numbers | 464 | 440 | 284 | 0.61 | 0.65 |
| the same, through `add(a, b)` | nothing | 244 | 217 | 224 | 0.92 | 1.03 |
| `c - (a + b)`, integers | nothing | 371 | 335 | 339 | 0.91 | 1.01 |
| the same, fractions | nothing | 367 | 338 | 311 | 0.85 | 0.92 |
| `c = c + b` | nothing | 365 | 355 | 342 | 0.94 | 0.96 |
| sum of an array | nothing | 1101 | 1100 | 1040 | 0.94 | 0.95 |
| `fib(33)` | nothing | 84 | 68 | 70 | 0.83 | 1.03 |
| `s = s + x`, strings | nothing | 184 | 183 | 177 | 0.96 | 0.97 |
| the same | Numbers, strings, an object | 210 | 213 | 173 | 0.82 | 0.81 |
| the same, one string of 1 MB | nothing | 279 | 282 | 266 | 0.95 | 0.94 |
| the same, through `add(s, x)` | nothing | 196 | 201 | 189 | 0.97 | 0.94 |
| the same, then `charCodeAt` | nothing | 217 | 212 | 201 | 0.93 | 0.95 |
| `s += "ab"` | nothing | 127 | 126 | 126 | 0.99 | 1.00 |
| `(a + b).length`, two strings | nothing | 176 | 166 | 161 | 0.91 | 0.97 |
| the same | a string, an object, Numbers | 199 | 195 | 173 | 0.87 | 0.89 |
| `(a + b).length`, `"ab"` and `4` | nothing | 295 | 285 | 286 | 0.97 | 1.00 |
| the same | a string, an object, Numbers | 314 | 314 | 303 | 0.97 | 0.96 |
| `a + b + d + a`, strings | nothing | 208 | 198 | 208 | 1.00 | 1.05 |
| Numbers and strings in turn | nothing | 552 | 561 | 551 | 1.00 | 0.98 |
| `s + "<" + i + ">"` | nothing | 68 | 68 | 68 | 0.99 | 1.00 |
| an object with `valueOf` | nothing | 58 | 57 | 62 | 1.05 | 1.09 |
| `true + 2`, in two loops | nothing | 91 and 111 | 85 and 98 | 157 and 172 | **1.73 and 1.55** | 1.85 and 1.76 |
| the same | Numbers, a string, an object | 175 | 172 | 319 | **1.82** | 1.85 |

- **`true + 2` is slower**, by 3 to 7 ns per addition: a Boolean passes the Number test at the site, the call
  and the string tests before the algorithm. It is rare, and an arm for it would cost the strings.
- An object operand takes 21 ns instead of 19: the call.

Size:

| program | before (split) | now |
|---|---|---|
| one `x + 1` | 23,149 B | 23,468 B (**+319**) |
| two functions with one `x + 1` each | 23,293 B | 23,592 B (+299) |
| ten functions `x + y` | 25,160 B | 24,431 B (-729) |
| 100 functions `x + y` | 44,838 B | 34,789 B (-10,049) |
| Acorn's standalone corpus module | 2,980,466 B | 2,938,312 B (-42,154) |

Acorn matches 23 of 23 syntax trees and both API checks on both sides.

A program with one mixed `+` pays about 300 bytes for the shared function; between three and ten sites it is even.

Byte fixture, 805 programs against the split: 802 identical, no verdict changed; three grew, by 264, 184 and 44 bytes, of
23,213, 23,573 and 55,479 bytes; 492 of 5,019,601 together. Census on the Prepared path, 336
BigInt files and the 640-file control list, against the split: the same verdict and message in 974 of 976 files, 0 gained; the
other two (`BYTES_PER_ELEMENT` of Float32Array and Uint32Array) ran into the time limit on the loaded machine and compile to
byte-identical modules on both sides.

Evaluation order, checked against the engine running the test: ToPrimitive of the left operand before the right one, with
`valueOf`, `toString` and `@@toPrimitive` that log or throw; a Symbol operand; `+=` on a property whose getter has an
effect. A program that names a `Symbol` it does not hold is refused, and a sum with a BigInt aborts, by the same names.

## Not done

- An accumulator `r = r + b` keeps its time: each round waits for the packing of the round before into a dynamic value.
  That is #8487.
