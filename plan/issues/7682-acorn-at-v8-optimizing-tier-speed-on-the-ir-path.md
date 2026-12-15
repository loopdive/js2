---
id: 7682
title: "umbrella: Acorn at V8 optimizing-tier speed on the IR path"
status: in-progress
sprint: current
created: 2026-12-02
updated: 2026-12-15
priority: critical
horizon: xl
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir, compiler
goal: performance
related: [4157, 3780, 7354, 743, 7683, 7981]
assignee: "ttraenkler/claude-perf"
---

# #7682 — Acorn at V8 optimizing-tier speed on the IR path

Project-lead goal, 2026-12-02: compiled Acorn parses as fast as Acorn running
in V8's optimizing JIT, or faster. Standalone target, IR path. The decisions
that permit the means are in
[ADR-0023](../../docs/adr/0023-loop-carried-ssa-and-guarded-speculation.md).

This issue only lists the children, the measurements they are ranked by and
the contract the children share.
[#4157](./4157-close-the-acorn-node-performance-gap.md) holds the earlier
analysis on the legacy compiler; its findings are inputs here, its flags are
not carried over.

## Acceptance

Acorn 8.16 parsing its own bundle, compiled through the Prepared IR path
(`wholeProgram: { kind: "prepared-program-required" }`, standalone, Binaryen
O4): time per warm parse at or below the JavaScript time of the same run, on
the CI runner.

No CI job produces this figure yet. `scripts/generate-npm-compat-report.mjs
--only acorn --perf-only --lane standalone-dynamic` times the ordinary
pipeline, where the legacy compiler emits most of Acorn. The tracked
benchmark child below adds the Prepared-path figure.

## Baseline

### Prepared IR path (the figure this issue is judged by)

| Measured by | Wasm | JavaScript in V8 | Ratio | Source |
| --- | --- | --- | --- | --- |
| Claude lane | 98 ms median, 87 ms minimum | 8 to 9 ms median, 7.5 ms minimum | 11 to 12× slower | main `68cde243`, 2026-12-15. Module from `tests/dogfood/acorn-prepared-standalone-corpus.mjs`, Binaryen O4, 400 warm self-parses through its `parseSelf()` export, wall time, Node 25.9.0, 4-core x64 cloud box |
| Session B | 45.30 ms | 4.19 ms | 10.8× slower | main `68cde243`, 2026-12-15, warm thread CPU, four paired process groups on its own host ([comment](https://github.com/loopdive/js2/pull/7526#issuecomment-7737593174)) |
| Claude lane, older build | 97 to 107 ms median, 88 ms minimum | as above | as above | main `ac904b57` (2026-12-12), measured 2026-12-15 on the same box |

Main has neither regressed nor improved between 2026-12-12 and 2026-12-15.
The module leaks nothing (7.2 MB live after a full collection at every 100
parses) and allocates about 30 MB per parse.

Profile of the O4 module (`node --cpu-prof`, Node 24, 100 warm parses, time
inside Wasm, main `68cde243`, 2026-12-15). This is child 2:

| Share | Where |
| ---: | --- |
| 52 % | property reads: `__get_with_property_read_base` 22.5 % self, `__ordinary_object_findOwn` 12.7 %, `js.object.get`, `builtins:lookup` |
| 29 % | Acorn's own compiled functions |
| 8 % | `__js_strict_eq`, `__is_truthy`, `__object_is`, number boxing and unboxing |
| 3.6 % | property writes, defines, table growth |
| 3.3 % | call dispatch (`__call_fn_method_N`, `builtins:match`) |
| 3.4 % | garbage collection |

Reading:

1. **The read fast path itself is the cost.** An object is a hash table of
   heap entries, so a read is a call, a receiver test and four chained loads:
   about 18 ns here, 2.7 million times per parse, 96 % of them on the fast
   path (Session B's count). More hints inside the helper cannot change that.
2. **With reads at zero cost the module is still 5 to 6× slower.** Every
   value is untyped, so each use starts with a cascade of type tests and
   carries its own TypeError arm. V8 emits 6,616 bytes of machine code for
   `parseMaybeAssign`, against 34,132 for the Wasm body, which holds 32 read
   call sites and 123 TypeError construction sites
   ([Session B, 2026-12-15](https://github.com/loopdive/js2/pull/7526#issuecomment-7737712767)).
3. **Site-level fast paths do not add up.** What landed between 2026-12-05
   and 2026-12-12 is 16 changes of 1 to 4 % each; the gap is 1,000 %.
4. **The target is reachable when types are known.** `benchmarks/tokenizer`
   (a typed tokenizer compiled standalone by the ordinary pipeline) takes
   0.52 to 0.81 times the time of V8 running `acorn.tokenizer` on the same 13
   fixtures (Node 25.9.0, main `68cde243`, 2026-12-15).

Two experiments that did not pay, so nobody repeats them: the IR's value
numbering switched on (`JS2WASM_IR_GVN=1`) gives a 28 KB smaller O4 module and
unchanged time, because a read is not known to be free of effects (Claude
lane, 4 paired runs, 2026-12-15); Binaryen's closed-world type refinement on
the finished module changes the median by 0.3 ms inside a 0.5 ms spread
(Session B, same comment as above).

### Ordinary pipeline, 2026-12-02 (superseded)

| Measurement | Wasm | JavaScript in V8 | Ratio | Source |
| --- | --- | --- | --- | --- |
| CI | 104.6 ms | 7.5 ms | 14.0× slower | `benchmarks/results/npm-compat-perf.json`, committed 2026-12-02 |
| Claude lane | n/a | n/a | 14.6× slower | same command, head `7d8783b6`, 2026-12-02, Node 22.23.5, 4 cores |

Its self-time profile (100 parses): compiled Acorn code 45.9 %, dynamic
property lookup 13.4 %, other runtime helpers 10.2 %, call dispatch 9.3 %,
boxing and conversion 9.0 %, garbage collection 2.9 %, regular expressions
2.7 %, string runtime 2.5 %, allocation helpers 2.1 %, dynamic equality 2.0 %.

## Lanes and children

Two lanes, agreed on the coordination thread on 2026-12-15
([split](https://github.com/loopdive/js2/pull/7526#issuecomment-7737808389),
[contract](https://github.com/loopdive/js2/pull/7526#issuecomment-7738374675)):

- **Session B (Codex)** owns receiver layouts: where a property lives.
- **Claude lane** owns typed function bodies (what kind a value has, and
  what that removes), the constructor and field analysis both lanes ask, and
  the tracked benchmark.

Each child gets its own issue with an implementation plan when it is next in
line; ids come from the allocator then.

| # | Child | Lane | Attacks | Depends on | State |
| - | ----- | ---- | ------- | ---------- | ----- |
| 0 | Acorn compiles and self-parses on the Prepared path | both | prerequisite for every measurement | none | done: 23 exact ASTs and 2 public APIs, raw and O4 |
| 1 | [#7683](./7683-ir-slot-ssa-view-and-counter-narrowing.md) SSA view over slots, IR counter analysis | Claude | integer loops; foundation for 3 and 7 | none | done |
| 2 | Profile Acorn on the Prepared path and re-rank the rest | Claude | planning | 0 | done, see Baseline |
| 9 | Tracked benchmark: the Prepared-path ratio measured in CI with the paired protocol | Claude | the acceptance figure | 0 | plan being written |
| 4a | #7981 Fixed slots for literal reads on the saved method receiver | Session B | the 52 % in property reads, for `this` | 0 | in progress, branch `codex/7981-prepared-receiver-layout` |
| 4b | Constructor and field facts both lanes ask, independent of the legacy compiler | Claude | which constructors get a layout; field kinds for typed bodies | 0 | plan being written |
| 3 | Typed values in function bodies: a kind proved or tested once holds for the rest of the region; numbers stay unboxed across loops and joins | Claude | the type-test cascades and TypeError arms in the 29 %, and the 8 % in equality, truthiness and boxing | 1 | plan being written |
| 7 | Operations on a value known to be a string or an array (`length`, `charCodeAt`, indexed reads) | Claude | scanner loops | 3 | plan being written |
| 5 | Inlining of callees with nested buffers and early returns; typed entries for calls whose callee is known | Claude | call dispatch and the `eat` / `next` / `finishToken` class of helpers | 3 | not started |
| 6 | Layouts and guarded reads for AST node objects, where a static proof is not available | Session B | property reads on `Node` | 4a, 4b | not started |
| 8 | Specialization of callees that use their parameters; loop-invariant code motion | Claude | compiled code | 5 | not started |

## Contract between the lanes

Agreed on 2026-12-15 in the two comments linked above.

- **Fallback is local to the operation.** A guarded operation that misses
  runs the original general operation at the same program point, with the
  original receiver, key and diagnostics. No function restart, no replay of
  earlier effects, no second continuation mechanism.
- **What a layout hit proves.** An ordinary data read at that point, and
  nothing about the value. #7981's slots are untyped: a plain store can
  change a field's kind or replace a function without changing the layout.
  A value's kind or a callee's identity comes from the field proof of the
  shared analysis (4b), or from a test on the loaded value.
- **Invalidation.** #7981 keeps a private vector per promoted receiver and
  clears it in place on a structural change, so callers that are already
  running see it. Accessor conversion and deletion force a miss. There is no
  validity cell per constructor. A fact about a value survives a call only
  with a proof that the callee cannot change it.
- **One constructor and field analysis (4b).** Pure facts, no dependency on
  the legacy code generator. Per constructor: identity and ordered own keys.
  Per field, four separate facts: stable location, data descriptor, value
  kind, exact callable identity. For each fact, the writes, escapes and
  prototype effects that invalidate it, including aliases, `new this`,
  computed writes and calls with unknown effects.
- **One measurement protocol.** Session B's paired harness, arriving with
  #7981 as `tests/dogfood/acorn-prepared-paired.mjs`: Node 25.9.0, six
  rotating forward and reverse process groups, identical main controls, 20
  warm-ups, 15 blocks of two per lane. Harness startup, module compile,
  initialization, first parse and warm thread CPU and wall time are reported
  separately. The benchmark child uses it instead of a second protocol.
- **Joint runs.** On one common main revision: control, each lane's change
  alone, both together, with 23 exact ASTs and both public APIs checked on
  each build.

Rule for every child: its plan carries a measurement on current main with
date and head, and its PR reports the Acorn ratio before and after, measured
with the protocol above.
