---
id: 8585
title: "Prepared path: one shared function for `new` of a value instead of a copy at every site"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
parent: 8509
related: [7777, 7978, 8142, 8455, 8509, 8538]
---

# One shared function for `new` of a value

Step 2 of 8509, on top of 8455.

## Problem

`new C(x)` where `C` is only known at run time writes at its site every construction `C` may ask for: a proxy's
(§10.5.13), a held wrapper constructor's, a TypedArray's (from a length, an array, an iterable, a TypedArray, a buffer)
and a source function's.

Counted on `c462b26dc2`, 2026-12-22, in `TypedArray/prototype/reverse/name.js` with its harness (32.9 s of CPU, 1.09 MB):

| Operation | Sites | Instructions | Share |
|---|--:|--:|--:|
| `new` of a value | 56 | 106,883 | 53 % |
| `Array.from`, `TypedArray.from` | 2 | 29,250 | 15 % |
| member reads | 462 | 11,114 | 6 % |
| everything else | | 52,863 | 26 % |

2,080 test262 files name `testTypedArray.js`. The retry limit is 10 s, the first limit 30 s.

Four of the 56 sites name a TypedArray (`new Uint8Array(x)`), with 5,215 instructions each, because `x` may be an object.

## Implementation Plan

**Structure.** One more family of shared functions, lifted by the mechanism of 7777 and 8455. No new mechanism.

| Module | Change |
|---|---|
| `src/ir/program/dynamic-construct.ts` | new: what a `new` is at its site (`dynamicConstruct`), the general form in its one place, and the shared function's symbol and body |
| `src/ir/program/dynamic-value-legalization.ts` | its `dyn.construct` arm and the `new` half of `expandInvocation` move there |
| `src/ir/program/dynamic-function-operations.ts` | its `dynamicConstruct` goes; it was `constructValue` plus one line. The name moves to `dynamic-construct.ts` |
| `src/ir/objects/shared-functions.ts` | the families become a list, with `sharedConstruct` in it |
| `src/ir/program/shared-function.ts` | new: the type `SharedFunction` and the call of one (`sharedFunctionCall`, before `sharedConversionCall`), out of `to-primitive-variants.ts`, which three families now use |
| `LegalizationProgram.sharedToPrimitive` | becomes `sharesFunctions`: it gates every family |

What a site writes, the first row that applies:

| Callee | At the site |
|---|---|
| a realm constructor by name | its construction. It is asked for before the proxy test now: the realm's own constructor is never a proxy |
| a TypedArray by name, of a value that may be an object | the call of the shared function |
| a value that can be a TypedArray or a source function, but neither a proxy nor a held constructor of the realm, where the first argument is known to be no object | the general form, as before: from a length it is short |
| a source binding whose function has a direct entry | its construction with the direct call, as before. Where the binding may hold a constructor of the realm or a proxy by then, one layout test first, and else the shared function |
| any other value or class | the call of the shared function |

A class, a function in a program that observes new.target and a function declared in another have no direct entry
(`sourceEntryCandidate`), so they go through the shared function.

- In a program that names a `Symbol` of its own, converting an object refuses. There the site keeps the general
  form, so that the refusal stays the one of the function that constructs.
- The function is `__construct:<operand count>`. The operand count is the only selector, so the name depends on nothing
  a program happens to hold or to meet first.
- The body is the algorithm that was at the site. Nothing is copied.
- The site knows that the answer is an object, also for a TypedArray, which it did not before.
- An abort inside the function has one site id for all callers. The text stays.
- `Reflect.construct` keeps its own form: it takes a list and a newTarget.

Tried and dropped: testing for a source function first inside the shared function too. It makes `new` of a source
function about 20 % faster and `new` of a TypedArray 13 to 57 % slower (the layout test walks all built-ins for a
callee that is one), and it is not needed to keep today's speed.

### Acceptance criteria

- The new test runs source functions, realm constructors, TypedArrays, bound functions, proxies, primitive callees,
  accessors on the prototype chain and on `Object.prototype`, and reassigned names against node.
- The proving programs (`tests/fixtures/prepared-proving-programs.json`) keep their outcome; programs that
  construct no value are byte-identical, but for a constructor named in a program with proxies, which loses its proxy test.
- A scoped test262 sample gives the same verdicts as the base.
- No loop is more than 5 % slower beyond the noise; Acorn's self-parse is not slower.
- Code quality: one lifting mechanism, one place for the general form, no selector but the operand count.

## Result

2026-12-22, `53207c2de5` (the head of 8455) against this change on it. CPU of one compile, fresh processes in turn, 3 runs
each, 4 cores, self-checks off.

| Program | Best | Median | Bytes |
|---|--:|--:|--:|
| `TypedArray/prototype/reverse/name.js` | 27.4 → 21.4 s | 28.0 → 21.8 s | 1,092,694 → 799,982 |
| `Object/defineProperty/15.2.3.6-4-100.js` | 8.8 → 8.3 s | 9.0 → 8.4 s | 335,296 → 332,128 |
| `Array/prototype/slice/create-species.js` | 4.0 → 4.1 s | 4.3 → 4.4 s | 173,842 → 169,902 |
| a short test262 file with `assert.js`, `sta.js` | 3.3 → 3.0 s | 3.4 → 3.9 s | 117,000 → 115,080 |
| the Temporal library with PlainTime | 11.8 → 10.8 s | 12.4 → 12.9 s | 522,681 → 522,807 |
| the first 950 lines of Acorn (no harness) | 11.5 → 11.8 s | 11.7 → 12.6 s | 540,434 → 533,649 |

The first row was timed again with the final code, on a busier machine: best 34.4 → 22.9 s, median 35.2 → 25.5 s. Only
this row is more than the noise. It holds one shared function, `__construct:1`.

Loops of 300,000 to 1,000,000 constructions, `d5a3e3dd3b` against this change, median of 11 processes in turn. The last
column is the base against a copy of itself, which is the noise.

| Loop | ms | Change | Noise |
|---|--:|--:|--:|
| `new o.C(i)` | 173.4 → 178.7 | +3.1 % | −1.1 % |
| `new C(i)`, a class passed as a value | 198.8 → 196.3 | −1.2 % | −0.1 % |
| a TypedArray of a length | 136.3 → 135.3 | −0.8 % | −17.1 % |
| a TypedArray of a TypedArray | 163.7 → 162.7 | −0.6 % | +1.8 % |

- The 805 proving programs give the same bytes as the base, with `JS2WASM_VALIDATE_PREPARED` on and off. None of them
  constructs a value, so this shows that other programs do not change.
- `new Proxy({ a: 1 }, {})` alone: 61,875 → 31,884 bytes, as the site loses its proxy test.
- 200 test262 files (70 `TypedArray*`, 130 with a `new` of `Array`, `Function`, `Proxy`, `Reflect`, `new`, `new.target`,
  `class/subclass`), compiled and run with the final code and with `d5a3e3dd3b`: 199 have the same outcome, of which 113
  complete, 57 abort and 29 are refused. The other one, `TypedArray/prototype/sort/return-abrupt-from-this-out-of-bounds.js`,
  aborts at `d5a3e3dd3b` and throws at `53207c2de5` with and without this change, so main brought it.
- Not measured: Acorn's self-parse.

`%Reflect.construct%` does not shrink. It has its own form, which it writes twice, with and without a newTarget. That is
an issue of its own.

**2026-12-23, merge with main (277c559c33, where PR 8536 landed, then 89bbfe8c0e).** One conflict, in the imports and the split of
`dynamic-array-join.ts`: main's functions with this branch's names. A module behind an entry without top-level code now
shares functions too, so in `tests/issue-8013-prepared-construct-bindings.test.ts` a shadowed constructor reaches the
dispatcher through `__construct:2`; the row asks for that chain. Its results are unchanged.
