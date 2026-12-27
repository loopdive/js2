---
id: 10080
title: "Programs can catch a recursion that goes too deep"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
related: [9786, 9812, 9414, 9059]
---

# Programs can catch a recursion that goes too deep

`function f() { f(); } try { f(); } catch (e) { … }` ended the whole program: V8 throws its own RangeError out of the
WebAssembly code, and no handler of the program gets it, not even `catch_all`. `staging/sm/extensions/recursion.js` needs
it, and so does every program that guards a recursion over data it does not trust.

## Implementation Plan

The program counts how deep it is and throws the realm's RangeError before the engine does.

**Where.** On the finished neutral Wasm code, as the last step in front of both backends, once the locals share their
slots: the size of a frame depends on them. Measured first: counting in the IR made Acorn 2.6 times slower, because
later passes (`receiver-arguments.ts` among them) know functions by the exact shape of their code.

**What it may cost.** Nothing for a program that cannot need it: its bytes stay. Elsewhere only

- while a `try` runs: the level is 0 outside of every `try`, and there an overflow ends the program either way;
- where a recursion has to pass: a call that does not name its function, and one function per cycle of named calls.

**Structure.**

| Module | Its one question |
| --- | --- |
| `src/shared/contracts/guarded-cycles.ts` | which nodes of a call graph can run again below a guard (asked by both levels) |
| `src/ir/analysis/guarded-recursion.ts` | does the IR program have such a function under a `try`, else nothing is added |
| `src/ir/program/stack-overflow.ts` | the function that throws the RangeError, a derived unit |
| `src/wasm/physical/call-targets.ts` | what the calls of a Wasm program run |
| `src/wasm/physical/frame-size.ts` | how many bytes of stack a call of a function takes, about |
| `src/wasm/physical/counting-places.ts` | which calls and functions count, and how many bytes |
| `src/wasm/physical/count-stack-depth.ts` | rewrites the code |

**Reused and removed.** `strongComponents`; `closureRunsOf` moves out of `program-effects.ts` to `closure-runs.ts`, as two
analyses ask it now; `stackEffect` moves out of `operand-start.ts` to `src/wasm/physical/stack-effect.ts`, and its callers no longer hand it the types;
`runtimeSupportUnit` replaces the unit that `program-source.ts` put together by hand in two places.

`new RegExp`'s own parser took every exception for "this pattern does not compile"; it now passes on one without a reason
of its own.

**Quality.** No budget grant, no exception in the module inventory, no pass over the program that a program without such a
recursion pays for beyond the one question.

**Correctness.** Node's answers on both backends, for recursion through functions, constructors, accessors, conversions,
proxies, callbacks, iterators and generators; the level is right again behind every way out of a `try`.

## Result

- `staging/sm/extensions/recursion.js` passes. Of 813 test262 files around recursion, `try`, proxies, sorting, promises,
  generators, RegExp and staging, 808 pass; the other 5 fail on main too.
- All 805 programs of `prepared-byte-identity.mts` keep their bytes (base 95f5e2ddcf).
- `benchmarks/speed-guard/run.mjs --base origin/main` (95f5e2ddcf), 2026-12-27, container with 4 cores:

| Program | Time | Bytes |
| --- | --- | --- |
| acorn-wasmgc | 1.03 | +1.8 % |
| acorn-linear | 1.05 | +1.2 % |
| crypto | 0.99 | +1.8 % |
| richards | 1.00 | +1.1 % |
| deltablue | 1.00 | +0.9 % |
| raytrace | 1.01 | +1.3 % |
| navier-stokes | 1.00 | +1.2 % |
| splay | 0.99 | +1.1 % |

- 60 endless recursions, each on both backends, with V8's first compiler, its second one and both: all that run under a
  `try` are caught but one (a function with 300 variables, on linear memory).
- A test makes 3,000 random call graphs and checks the rule of `counting-places.ts`: no cycle of calls that takes stack
  is without a place that counts.

### Tried

- Counting in every function of a cycle, or in enough of them that no way between two is long: more exact, and 4 to 14 %
  slower on Acorn. Counting every longer way of 384 bytes and more, also to the runtime's own functions: 6 and 7 %.
- One flat number of bytes per call that does not name its function: cuts recursions that end, by way of `reduce` or a
  proxy, at 180 rounds, and misses long chains of named calls.

### Limits

- The size of a frame is an estimate, fitted to V8 with its usual 984 KB. A function that keeps hundreds of variables can
  still reach the engine's end first; then all is as before.
- In a program with a `try`, a recursion below one ends at about half of the depth that the engine has room for when it
  starts, with a RangeError instead of an answer. After V8's second compiler took over, the engine has room for more, so
  the distance grows. The deepest that ended, with n growing by 8 % a step, against main (WasmGC / linear memory):

  | Recursion | Now | Main |
  | --- | --- | --- |
  | a plain function | 11,202 and more | 11,202 and more |
  | a method of a class | 1,294 | 11,202 and more |
  | callback of `map` or `forEach` | 1,109 | 3,527 / 4,445 |
  | getter | 1,109 | 3,265 / 5,186 |
  | iterator of a tree with `yield*` | 752 | 3,023 / 4,115 |
  | nested groups in a run-time RegExp | 551 | 2,799 / 1,903 |
  | proxy with `apply` | 374 | 1,903 / 2,056 |
  | `yield*` | 374 | 1,026 / 3,527 |
  | proxy, `reduce` and `bind` together | 216 | 437 / 813 |

- A program without a `try` of its own does not count, an async one neither: it keeps its depth, and an endless recursion
  of async functions ends the program instead of rejecting the promise.
- Where nothing but a run-time RegExp can recurse, nothing counts either.
- Outside of every `try` an overflow still ends the program with the engine's error.
- An endless recursion by tail calls in strict code runs forever, as before: it needs no stack.
- A program on a separately compiled library (#8635) does not count: its code calls functions that are not in it.
