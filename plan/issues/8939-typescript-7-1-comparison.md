---
id: 8939
title: "Update to TypeScript 7.1 and compare it with TypeScript 5 as the compiler's frontend"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: investigation
area: checker
goal: platform
parent: 1029
related: [1029, 4218, 4617]
---

# #8939 — TypeScript 7.1 next to TypeScript 5

The project lead asked (2026-12-24) for the first part of the switch only: update to 7.1 and compare both versions on
the same programs. The browser stays on TypeScript 5 (his decision the same day), so the WebAssembly build is not
measured. The switch itself (#1029) follows the removal of the direct codegen.

## Implementation Plan

- `package.json`: `typescript7` from 7.0.2 to 7.1.2. The API left `typescript/unstable/*` for `typescript/*`, so
  `src/ts-api.ts` and `scripts/audit-ts7-api-surface.mts` follow. `--ts7` now needs 7.1 or newer.
- `scripts/compare-ts-frontends.mts` (`pnpm run compare:ts7`): the compiler's own `analyzeSource` for TypeScript 5, the
  same files and options, library included, for TypeScript 7. It compares trees, errors, the type of every expression
  and identifier, and the time.
- No change to emitted Wasm: TypeScript 5 stays the frontend.

Acceptance: `typecheck` passes with 7.1.2; the comparison runs over TypeScript, JavaScript, npm and test262 programs
and every group of differences has a cause below or is listed as open.

## Result

Measured 2026-12-24 at `7fadac3a4` plus this change, 4-core cloud container, Node 22, one program after the other.

### Our own type check

`pnpm run typecheck`, 3,069 files, no errors with either version, one timed run each plus one with statistics:

| | 7.0.2 | 7.1.2 |
| --- | --- | --- |
| time | 36.3 s | 21.9 s |
| memory | 2.3 GB | 1.6 GB |

### Same answers?

| programs | number | same tree | same errors | expressions compared | same type |
| --- | --- | --- | --- | --- | --- |
| TypeScript | 25 | 25 | 25 | 6,586 | 100 % |
| small JavaScript | 7 | 7 | 6 | 201 | 95.5 % |
| test262, every 50th | 952 | 939 | 898 | 71,085 | 98.7 % |
| acorn, lodash, marked, react, three | 5 | 2 | 0 | 171,774 | 95.5 % |

"Same type" includes unions whose members are listed in another order. The TypeScript programs are small single files.

All larger differences are in JavaScript:

1. **Constructor functions.** `function P(x) { this.n = 1 }`, then `new P(3).n`: `number` in TypeScript 5, `any` in 7,
   also with `@class` ([announced](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0-rc/)). Classes
   are not affected. Acorn loses the types of 2,097 of 26,660 expressions, more than any other program here. Code that
   chooses unboxed numbers from these types would get slower.
2. **Variables without a first value.** `var a = []; a.push(1)`: `number[]` in 5, `any[]` in 7, because 7 infers this
   only with `noImplicitAny`. Turning that option on for 7 brings the types back (every 100th test262 file: 250 lost
   types become 29) and adds errors, which would have to be filtered.
3. **JSDoc.** 7 puts JSDoc types into the tree of a JavaScript file as if they were written there, and has no option
   against it. Standalone compiles already read JSDoc as plain comments (`jsDocIsComment`). Blanking the `/**` gives
   all five npm packages the same tree in both versions (`--without-jsdoc`).
4. **Holes in array patterns.** `[, x]` holds an `OmittedExpression` in 5 and an empty `BindingElement` in 7. It is the
   only tree difference in the test262 sample (13 files).

Error numbers differ for unresolved imports (2792 and 2307) and `require` (2580 and 2591); the script treats them as
the same.

### Time

Parse, bind, check for errors and read the tree. Both keep the parsed library between programs.

| program | TypeScript 5 | TypeScript 7.1 |
| --- | --- | --- |
| test262 file (median of 952) | 5.2 ms | 3.9 ms |
| small TypeScript file (median of 25) | 5.3 ms | 4.4 ms |
| react | 99 ms | 28 ms |
| marked | 158 ms | 38 ms |
| acorn | 315 ms | 74 ms |
| lodash | 448 ms | 117 ms |
| three | 2,190 ms | 562 ms |

Starting the process and loading the library costs 7 about 0.1 s once.

This is not the whole price. The compiler asks the checker while it compiles, and with 7 each question is a round trip
of 0.05 to 0.1 ms. On the IR path react asks 24,515 questions, mostly `getSymbolAtLocation`: 1.2 to 2.5 s as they are
today, against the 71 ms saved above. In one batch a question costs 0.003 to 0.009 ms. So the switch pays off only when
the compiler asks for all names and types of a file at once and keeps the answers.

### What the switch needs, in this order

1. Batched and remembered questions for symbols and types behind one interface (#4218, #4617).
2. An own answer for constructor functions, or a measurement that the IR does not use these types.
3. `noImplicitAny` for 7 with its extra errors filtered, JSDoc blanked, holes in patterns read in both forms.
4. TypeScript 5 stays installed for the browser and runtime `eval`, and for its `lib.*.d.ts` files.

Not measured: Wasm output from a TypeScript 7 tree, and multi-file programs apart from our own type check.
