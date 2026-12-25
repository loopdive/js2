---
id: 9027
title: "One setting for fast or compact builds: prefer"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: compiler
language_feature: optimization
goal: performance
loc-budget-allow:
  # 2026-12-24: one documented public option (two interfaces, one pass-through) and one documented input field; the cache of
  # compiled packages keys on both settings.
  - src/index.ts
  - src/ir/prepared-program/program-source.ts
  - src/package-linker.ts
---

# #9027: `prefer: "fast" | "compact"`

Several choices in the compiler make a program faster by writing a second version of some code. How much of that is
worth its size depends on where the module goes: a server wants speed, an upload with a size limit wants bytes. Until
now each choice had its own constant, and the only setting was the level of Binaryen.

## Result

| Setting                    | IR passes (Prepared)           | Binaryen                                                     |
| -------------------------- | ------------------------------ | ------------------------------------------------------------ |
| `prefer: "fast"`           | as by default                  | the level, and copies of functions of up to 50 instructions  |
| no preference (default)    | as before, byte for byte       | as before                                                    |
| `prefer: "compact"`        | one version of a nest of loops | `-Oz` instead of the level                                   |

`compile({ prefer })`, `--prefer <fast|compact>`. A preference turns Binaryen on unless `optimize` is `false`. All
limits are fields of `BuildLimits` (`src/shared/contracts/build-preference.ts`), the only place that knows what a
preference means. A pass that adds a second version of code gets a field there and asks `buildLimits(prefer)`; on the
Prepared path `prefer` is in `IrPreparationControls`.

## Measurements

2026-12-24, main `781884879`, Prepared path, Node 22, cloud VM with 4 cores. 20 small programs (loops, matrix products,
number kernels, strings, maps, closures, classes, RegExp), each one built with every variant. Time is the best of 3 to 4
interleaved rounds in fresh processes. Size and time are geometric means against the default (`-O3`); the brackets name
the program with the greatest change of time. The result of every program was the same in every variant.

| Variant                                 | WasmGC size | WasmGC time               | linear size | linear time                |
| --------------------------------------- | ----------- | ------------------------- | ----------- | -------------------------- |
| **fast**: copies up to 50 instructions  | -1.1 % (¹)  | **-3.5 %** (matmul -23 %) | +7.0 %      | **-6.9 %** (matmul -26 %)  |
| copies up to 100 instructions           | +0.9 % (¹)  | -4.8 %                    | +8.8 %      | -6.8 %                     |
| **compact**: `-Oz`                      | **-6.0 %**  | +12.1 % (matmul +123 %)   | **-9.2 %**  | +20.3 % (loops +63 %)      |
| `-Os`                                   | -5.8 %      | +11.9 %                   | -8.6 %      | +20.6 %                    |
| `-O2`                                   | -3.3 %      | +13.3 %                   | -5.8 %      | +19.8 %                    |
| `-O4`                                   | +45.3 %     | **+8.6 %**                | +39.2 %     | **+24.3 %**                |
| no unroll-and-jam                       | -0.0 % (²)  | +2.2 % (matlocal +55 %)   | -0.0 % (²)  | +3.6 % (matlocal +102 %)   |
| no second copy of counter loops         | 0           | -0.6 %                    | 0           | -0.1 %                     |
| no number regions                       | -3.2 % (¹)  | +6.1 % (arrays +44 %)     | +0.5 %      | +6.6 % (matmul +35 %)      |
| IR inlining off                         | 0           | 0                         | 0           | 0                          |
| IR inlining up to 40 operations         | +0.2 %      | -0.5 % (sha256 -10 %)     | +0.1 %      | -0.5 % (sha256 -9 %)       |

(¹) One program, `text`, is 30.6 kB by default and 15 kB with a small change of any kind; without it "fast" costs
+2.5 % and number regions cost nothing. The cause is a helper that stays alive by default; it is not part of this issue.
(²) -0.8 % and -0.6 % for the one program with such a nest.

A large program, Acorn with a text to parse (sizes only; the module throws at run time on main, whatever the variant):

| Variant                         | WasmGC                | linear                |
| ------------------------------- | --------------------- | --------------------- |
| default                         | 1,563,161 B           | 1,991,831 B           |
| fast                            | 1,681,516 B (+7.6 %)  | 2,364,599 B (+18.7 %) |
| compact                         | 1,354,321 B (-13.4 %) | 1,685,663 B (-15.4 %) |
| IR inlining up to 40 operations | 2,333,033 B (+49 %)   | not measured          |

### What follows

- **`-O4` is bigger and slower than `-O3`** on both backends. `docs/cli.md` says so now.
- **Not behind the setting**, because the size does not pay or nothing is to be gained: greater IR inlining (Acorn grows
  by half for one program in twenty), the second copy of counter loops and number regions (no size worth saving),
  copies of up to 100 instructions (same speed as 50), IR cloning by argument types (no size on these programs).
- **For later**: the caches at property reads (`fused-property-read`) cost Acorn 1 % to 5 % of its size. Those files are
  not touched until PR 8393 is on main; then they are the next field of `BuildLimits`.
- Binaryen does not know which callers run once, so a greater `copiedCallee` also copies into those. That is part of
  the size in the table, and why "fast" stops at 50.

## Implementation Plan

1. `src/shared/contracts/build-preference.ts`: `BuildPreference`, `BuildLimits`, `buildLimits`. The optimizer driver,
   the options and the IR all need it, so it lives with the shared contracts.
2. `src/optimize.ts`: `requestedOptimization` (options to optimizer options) and `optimizerArgs` (optimizer options to
   the command line). Both existed three times, in `compiler.ts` (twice) and `package-bundler.ts`; those copies go.
3. The Prepared path carries `prefer` from the options to `IrPreparationControls`; `optimizePreparedIrProgramIr` skips
   unroll-and-jam in a compact build.
4. The cache of compiled packages keys on `optimize` and `prefer`. It ignored `optimize`, so a second build with
   another level got the packages of the first.
5. CLI option, public option, `docs/cli.md`.

## Follow-up: the `ir` option

`compile(source, { ir: true })` came to main while this was in the queue. It passes on a list of options
(`FORWARDED`, `src/ir-option/compile.ts`), so `prefer` reached Binaryen but not the IR passes. It is in the list now;
`tests/issue-8980-ir-option.test.ts` compiles a matrix product without Binaryen and sees the smaller module.

## Acceptance criteria

- [x] One setting; no preference gives the same bytes as before.
- [x] A size and a time for each choice.
- [x] An unknown value is an error that names the two known ones.
- [x] Quality: no pass compares a preference; the meaning of a preference is one table; the duplicated translation of
      `optimize` into arguments is gone.

## Tests

`tests/issue-9027-build-preference.test.ts`: both backends, both preferences and none, the results against the JS
engine, the command line, `optimize: false`, the refused value.
