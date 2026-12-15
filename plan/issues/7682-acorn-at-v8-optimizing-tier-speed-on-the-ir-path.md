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
related: [4157, 3780, 7354, 743, 7683, 7981, 7983, 7984, 7985, 7986, 7987, 7988, 7989, 7990, 7991, 7992, 7993, 7994, 7995, 7996, 7997, 7998, 7999, 8000, 8001, 8002, 8003, 8006, 8007]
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
pipeline, where the legacy compiler emits most of Acorn.
[#7986](./7986-acorn-tracked-benchmark.md) adds the Prepared-path figure.

## Baseline

All figures: Acorn 8.16.0, module from
`tests/dogfood/acorn-prepared-standalone-corpus.mjs` (23 exact ASTs and 2
public APIs checked on every build), warm self-parses through its
`parseSelf()` export.

### Time per warm parse

| Measured by | Main | Wasm | JavaScript in V8 | Ratio | How |
| --- | --- | ---: | ---: | ---: | --- |
| Claude lane | `28614f83` | 108.7 ms | 10.6 ms | 10.2× slower | 2026-12-15, quiet 4-core x64 cloud box, Node 25.9.0, Binaryen O4, wall time, `tests/dogfood/acorn-prepared-paired.mjs` |
| Claude lane | `c15b745da0` | 6.1 % less than `28614f83` | n/a | about 10× | 2026-12-15, same harness, six paired groups, box under load 2.6 (groups scatter from −15 % to +3 %; duplicate control 0.1 %) |
| Claude lane | `c44cbb9c41` | 107.4 ms, 4.9 % less than `9eaea0239f` | 10.8 ms | about 10× slower | 2026-12-15, same harness, thread CPU, six paired groups, box under load 2.2 to 2.6 (groups scatter from −9 % to +4 %) |
| Claude lane | `8e6d1c1065` | 1.8 % less than `c44cbb9c41` | 10.2 ms | about 10× slower | 2026-12-15, same harness, thread CPU, six paired groups (90 blocks), box under load 4.4 to 5.4 (groups scatter from −5 % to +14 %) |
| Session B | before #7983 | 41.09 ms | 4.25 ms | 9.7× slower | 2026-12-15, its host, warm thread CPU, six paired groups, figures in [#7984](./7984-prepared-receiver-paths.md) |
| Session B | compact records and shared read identity (the state of `9eaea0239f`) | 39.13 ms | 4.25 ms | 9.2× slower | same file |
| Session B | `9eaea0239f` against the same plus #7995 and #7996 (the state of `c44cbb9c41`) | 40.38 → 38.90 ms | 3.92 ms | 9.9× slower | 2026-12-15, its host, wall, six paired groups, run A of two, figures in [#7996](./7996-prepared-helper-layouts.md) |
| Session B | the state of `c44cbb9c41` plus #7997 and the shared identity test (#7999, not merged) | 37.52 / 37.43 ms | 4.40 / 4.17 ms | 8.5 to 9.0× slower | 2026-12-15, its host, combined warm medians, two runs, from [its message](https://github.com/loopdive/js2/pull/7526#issuecomment-7744517639) |
| Session B | `d8b6649902` against the same plus #8001, #8000 and #8003 (the state of `47a26a20ff`) | 37.76 → 34.66 ms | 3.88 ms | 8.9× slower | 2026-12-15, its host, warm medians, six rotated groups, 180 self-parses per arm, from [its message](https://github.com/loopdive/js2/pull/7526#issuecomment-7746257278) |
| Session B | `47a26a20ff` against the same plus #8006 (not merged) | 35.137 → 34.428 ms | 3.953 ms | 8.7× slower | 2026-12-15, its host, six paired groups, from [its message](https://github.com/loopdive/js2/pull/7526#issuecomment-7747141371) |
| Claude lane | `68cde243` | 98 ms | 8 to 9 ms | 11 to 12× slower | 2026-12-15, 400 warm parses, wall time, before the paired harness |

The Claude lane's box was loaded for its rows after the first, so their ratios are
rough; Session B's rows are the clean ones. Session B measured
14.06 MB allocated per parse (same file) against V8's 5.67 MB
([#7983](./7983-prepared-compact-ordinary-records.md)).

The gap moved from about 11× to about 9 to 10× in the two weeks of
receiver-layout and compact-record work. The children below are ranked by the
call census and the dynamic census, not by the time shares of the older
profile.

### Where the time goes (optimised module, CPU samples)

Main `c44cbb9c41`, O4 module, 300 warm parses, Node 25.9.0 with `--cpu-prof`
at 100 µs, 37.8 s of samples (Claude lane, 2026-12-15, box under load 4.5:
shares are usable, the 103.7 ms median per parse is not a clean time).

| Share of time inside Wasm | What |
| ---: | --- |
| 41.1 % | Acorn's own functions, with everything Binaryen inlined into them (kind tests, boxing, guards) |
| 35.5 % | property reads: `__get_with_property_read_base` 16.7 % self, `__ordinary_object_findOwn` 12.2 %, `js.object.get`, `builtins:lookup` |
| 9.6 % | equality, truthiness, boxing and unboxing that stayed calls |
| 4.6 % | call dispatch |
| 2.6 % | property writes |
| 1.7 % / 1.5 % | strings / regular expressions |
| 1.7 % | garbage collector |

Two readings, applying these shares to the 9.9× of the time table. If every
property read were free, the parse would still take about 6 times V8's time,
so storage work alone cannot close the gap. And the largest block, the code of
the functions themselves, is alone about 4 times V8's whole parse. Only typed
code shrinks that (the 100-line tokenizer below: 32 times V8 untyped, 6.9
times typed).

The call census that follows counts entries in the unoptimised module. It
ranks what the compiler emits; it overstates small helpers that Binaryen
inlines (most kind tests), whose time shows up in the first row above.

### Calls per warm parse (exact, independent of load)

Raw module, one warm self-parse, every function entry counted by an
instrumented copy of the module. Claude lane, 2026-12-15; the tool becomes a
tracked script in #7986.

| Per warm parse | `28614f83` | `c15b745da0` | `9eaea0239f` | `c44cbb9c41` | `8e6d1c1065` | `7ee47bbbb1` | `9f759c8dd0` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Function entries, total | 25,178,519 | 22,685,107 | 22,111,720 | 21,797,346 | 21,492,118 | 18,809,401 | 18,713,225 |
| Kind tests called from Acorn's functions | 4,580,597 | 4,190,981 | 4,190,981 | 4,190,981 | 4,149,849 | 4,149,849 | 4,149,849 |
| `__ordinary_object_findOwn` | 2,178,167 | 2,094,737 | 2,094,737 | 1,134,785 | 1,138,665 | 1,012,421 | 907,766 |
| `__lookup_layout_own` / `__lookup_layout_parent` (new with #7996) | n/a | n/a | n/a | 472,470 / 173,108 | same | same | same |
| `__get_with_property_read_base` | 1,647,737 | 1,647,737 | 1,647,737 | 1,647,737 | 1,212,606 | 1,212,606 | 1,212,606 |
| `__typeof_number` / `_boolean` / `_bigint` | n/a | 1,714,051 / 1,508,888 / 1,357,375 | 1,522,922 / 1,317,759 / 1,166,246 | 1,522,922 / 1,317,759 / 1,166,246 | 41,132 more each (#8002) | 1,152,799 / 947,636 / 796,123 | same |
| `__is_truthy` | 1,174,433 | 1,174,433 | 1,174,433 | 1,174,433 | 1,174,433 | 1,174,433 | 1,174,433 |
| `__js_strict_eq` | 768,326 | 768,326 | 577,197 | 577,197 | 618,329 (#8002) | 333,318 | 333,318 |
| `__unbox_number` / `__box_number` | 503,272 / 345,355 | same | same | same | same | same | same |

On `8e6d1c1065` Session B's #7997 took 435,131 reads off the shared read
helper. The same main carries a regression from the `Reflect` work (#7979):
every `new` makes four more helper calls, 41,132 times per parse;
[#8002](./8002-prepared-new-source-closure-test-first.md) removes them.

On `7ee47bbbb1` (census 2026-12-15 19:33 UTC, same script and box) Session B's
#7999, #8000, #8001 and #8003 took the total from 21.49 to 18.81 million
(12.5 % fewer): `builtins:match` 777,869 → 319,622, `builtins:bag` 661,345 →
203,098, each of the three kind tests 411,255 fewer, and `__js_strict_eq`
618,329 → 333,318 with the cheaper `__same_read_object` (308,905) in its place.
The `new` regression is still in this column.

On `9f759c8dd0` (census 2026-12-15 20:08 UTC, same script and box; raw module
3,025,441 bytes, O4 2,994,301) Session B's #8006 took `__ordinary_object_findOwn`
1,012,421 → 907,766 (−104,655, the figure its plan gave) and added 8,479
`__record_transition` calls: 18,713,225 in total (−96,176). No other function's
count changed.

Further counts on `9eaea0239f` (unchanged on `c44cbb9c41`): `__closure_receiver` 896,494, `builtins:match`
819,419, `builtins:bag` 661,763, `__str_flatten` 485,813, `__box_boolean`
485,194, `__object_is` 408,505, `js.object.get` 227,489, `js.object.set`
175,954, `__new_flat_string_if_needed` 147,219.

The same census by kind of helper, on `c44cbb9c41` (2026-12-15). This is the
ranking the open children follow:

| Entries per parse | Share | What | Removed by |
| ---: | ---: | --- | --- |
| 7,199,682 | 33.0 % | kind tests ("is this a number, a string, undefined, a function") | #7991 inside a function; #7985 with #7987 across functions |
| 2,586,128 | 11.9 % | property read helpers | Session B's storage; direct own fields (#7987) |
| 2,510,419 | 11.5 % | hash-table steps and layout lookups under reads and writes (1,864,841 and 645,578) | the same |
| 1,387,409 | 6.4 % | boxing, unboxing, number conversion | #7987 |
| 1,174,433 | 5.4 % | truthiness | #7991, #7987 |
| 1,019,547 | 4.7 % | call dispatch | #7988 |
| 967,725 | 4.4 % | string helpers | #7989, #7993 |
| 936,064 | 4.3 % | Acorn's and the driver's own functions | this is the work itself |
| 783,289 | 3.6 % | guarded method wrappers (fallback taken 0 times) | #7988 |
| 577,197 | 2.6 % | equality | #7991, #7987 |
| 572,444 | 2.6 % | fetches of the `undefined` value (`__js_undefined`) | #7987, where a value stops being a carrier |
| 440,400 | 2.0 % | property write helpers | #7987, Session B |
| 408,505 | 1.9 % | `__object_is` | Session B (#7984 removed a third) |
| 317,561 | 1.5 % | built-in identity checks | #7985's built-in stability fact, #7989 |
| 198,459 | 0.9 % | array helpers | #7992 |

Acorn's own functions are 4 % of the entries: the module makes about 23
helper calls for each call of a source function. That ratio is what the
children remove.

### What a real run sees (the ceiling for any static proof)

Acorn's source instrumented at all 10,004 member, call, write and test sites;
one warm self-parse is 19,197,892 site executions. Trees equal the
uninstrumented Acorn on all 23 corpus inputs; function entries equal V8 block
coverage for 354 of 354 functions. Node 22.23.5, 2026-12-15. These are
observations, not proofs; 3,676 of the 10,004 sites never ran.

| Per warm self-parse | Result |
| --- | --- |
| Read sites whose receiver has one class | 1,051 of 1,051 |
| Receiver class of reads | `Parser` 62.2 %, plain objects 17.2 %, string 5.8 %, `TokenType` 3.6 %, arrays 3.3 %, `Node` 2.8 %, `TokContext` 1.8 %, `DestructuringErrors` 1.6 %, `Scope` 1.6 % |
| Named reads that find an own data property | 99.5 % of 5,042,567 (prototype getter 18,583; absent 6,352) |
| Named reads whose value has one kind | 96.9 % of executions (int32 37.9 %, object 29.9 %, string 15.6 %, boolean 7.3 %); 99.9 % apart from `null` and `undefined` |
| Numbers | no site mixes int32 with other numbers |
| Method call sites with one callee | 660 of 660 (1,644,705 calls: 70.9 % Acorn functions, 29.1 % built-ins, `charCodeAt` alone 332,553) |
| Writes that overwrite an own property / add a key | 77.8 % / 22.2 % of 919,042 |
| (class, property) pairs that always receive one kind | 85.1 % of write executions; 94.8 % apart from `null` and `undefined` |
| Reads of an object property never written after start-up | 729,884 (14.5 %) |

Reading: the program is monomorphic at run time. What is missing is the
compile-time proof. [#7985](./7985-prepared-program-facts-constructors-fields-callees.md)
supplies it; its plan states how much of this table the static analysis
reaches.

### What typed code is worth on this path (a 100-line tokenizer)

One tokenizer loop, three forms, same input, Binaryen O4, main `28614f83`,
2026-12-15, Claude lane's box, 200 rounds, median wall time.

| Form | Time | Against V8 running the untyped source |
| --- | ---: | ---: |
| V8, untyped source | 0.88 ms | 1 |
| Untyped source on the Prepared path | 28.5 ms | 32× slower |
| Typed scalar source on the Prepared path | 6.1 ms | 6.9× slower |
| Typed scalar source on the ordinary pipeline | 2.0 ms | 2.2× slower |

Reading: types remove most of the gap (32× to 6.9×), and the Prepared path
still emits a 3× slower loop than the ordinary pipeline for the same typed
source. The first is #7985 with #7987 and #7988; the second is
[#7994](./7994-prepared-tight-scalar-loops.md).

### The benchmark input

`parseSelf` evaluates the 230,975-character source as a string literal inside
the measured function. A literal over 10,000 characters is built from 24
concatenated pieces on every call, flattened by the first character read and
never stored flat: 147,219 calls of `__new_flat_string_if_needed` per parse.
V8's lane gets one flat string made outside the interval. Every figure above
includes this. [#7993](./7993-prepared-flat-oversized-string-literals.md)
builds such a literal flat, once.

### Older profile (main `68cde243`, 2026-12-15, before compact records)

`node --cpu-prof`, Node 24, 100 warm parses, time inside the O4 module:
property reads 52 %, Acorn's own compiled functions 29 %, equality,
truthiness and number boxing 8 %, property writes 3.6 %, call dispatch 3.3 %,
garbage collection 3.4 %. V8 emits 6,616 bytes of machine code for
`parseMaybeAssign` against 34,132 for the Wasm body, which holds 32 read call
sites and 123 TypeError construction sites
([Session B](https://github.com/loopdive/js2/pull/7526#issuecomment-7737712767)).

What that profile and the experiments since established:

1. **Site-level fast paths do not add up.** 16 changes of 1 to 4 % each
   landed between 2026-12-05 and 2026-12-12 against a gap of 1,000 %.
2. **With reads at zero cost the module is still 5 to 6× slower.** Every
   value is untyped, so each use starts with a cascade of kind tests and
   carries its own TypeError arm.
3. **Two things that did not pay.** The IR's value numbering switched on
   (`JS2WASM_IR_GVN=1`): 28 KB smaller, same time, because a read is not
   known to be free of effects. Binaryen's closed-world type refinement on
   the finished module: 0.3 ms inside a 0.5 ms spread.

### Ordinary pipeline, 2026-12-02 (superseded)

CI: 104.6 ms against 7.5 ms, 14.0× slower
(`benchmarks/results/npm-compat-perf.json`, committed 2026-12-02).

## Lanes and children

Two lanes, agreed on the coordination thread on 2026-12-15
([split](https://github.com/loopdive/js2/pull/7526#issuecomment-7737808389),
[contract](https://github.com/loopdive/js2/pull/7526#issuecomment-7738374675),
[fixed-field interface](https://github.com/loopdive/js2/pull/7526#issuecomment-7742806749)):

- **Session B (Codex)** owns object storage: where a property lives, how a
  receiver's layout is checked, the physical type and slot of a fixed field.
- **Claude lane** owns what is known about values: the whole-program facts,
  the typed IR operations that carry them, strings, dense arrays, loops and
  the tracked benchmark.

Done:

| Child | Lane | Result |
| --- | --- | --- |
| Acorn compiles and self-parses on the Prepared path | both | 23 exact ASTs and 2 public APIs, raw and O4 |
| [#7683](./7683-ir-slot-ssa-view-and-counter-narrowing.md) SSA view over slots, IR counter analysis | Claude | merged |
| [#7981](./7981-prepared-receiver-layout.md) own and inherited data descriptors reused across method calls | Session B | merged 2026-12-15 |
| [#7983](./7983-prepared-compact-ordinary-records.md) small ordinary records stay in WasmGC fields | Session B | merged 2026-12-15; function entries 25.2 → 22.7 million |
| [#7984](./7984-prepared-receiver-paths.md) one provenance for property reads in numeric and identity checks | Session B | merged 2026-12-15; four helpers −191,129 calls each |
| [#7995](./7995-prepared-prototype-absence.md) prototype absence proved once per bucket | Session B | merged 2026-12-15 |
| #7997 validated own fields shared across the reads of one module binding | Session B | merged 2026-12-15 ([PR 8067](https://github.com/loopdive/js2/pull/8067)); the shared read helper 1,647,737 → 1,212,606 calls per parse |
| [#7999](./7999-prepared-field-identity.md) one identity comparison for a read against a known object | Session B | merged 2026-12-15 ([PR 8071](https://github.com/loopdive/js2/pull/8071)); `__js_strict_eq` 618,329 → 333,318 calls per parse |
| [#8001](./8001-prepared-positive-prototype-data.md) reuse of live prototype data on built-ins, [#8000](./8000-prepared-shared-record-keys.md) shared key sequences for compact records, [#8003](./8003-prepared-resolved-storage.md) resolved storage reused for ordinary property access | Session B | merged 2026-12-15 ([PR 8073](https://github.com/loopdive/js2/pull/8073), [PR 8074](https://github.com/loopdive/js2/pull/8074), [PR 8076](https://github.com/loopdive/js2/pull/8076)); together 8.52 % less paired warm wall and 23.55 % less retained heap per tree on its host |
| [#7996](./7996-prepared-helper-layouts.md) receiver layouts reused inside internal helpers | Session B | merged 2026-12-15; own-property searches 2,094,737 → 1,134,785, with 645,578 cheaper layout lookups in their place; both changes together 2.85 % and 4.45 % less paired warm wall on its host |
| [#8006](./8006-prepared-native-key-types.md) typed Prepared property keys; a proven own-key absence kept across a shared shape transition | Session B | merged 2026-12-15 ([PR 8079](https://github.com/loopdive/js2/pull/8079)); `__ordinary_object_findOwn` 1,012,421 → 907,766 calls per parse; on its host 35.137 → 34.428 ms warm thread CPU |

Open, in the order they can start:

| Child | Lane | Removes | Needs | State |
| --- | --- | --- | --- | --- |
| [#7993](./7993-prepared-flat-oversized-string-literals.md) an oversized string literal is built flat, once | Claude | the rope in the benchmark input | nothing | in review, draft [PR 8065](https://github.com/loopdive/js2/pull/8065): `__new_flat_string_if_needed` 147,219 → 33 calls per parse |
| [#8002](./8002-prepared-new-source-closure-test-first.md) `new` tests for a source function first | Claude | 123,396 function entries per parse that #7979 added to `new` (measured against `d8b6649902`: 20,660,979 → 20,537,583; the first estimate of 164,528 was wrong, the layout test calls `builtins:match` itself) | nothing | in review, draft [PR 8078](https://github.com/loopdive/js2/pull/8078) |
| [#7986](./7986-acorn-tracked-benchmark.md) tracked benchmark: paired timing, the call census, the micro-tokenizer, CI | Claude | guessing; gives every lane the same instruments | nothing | reviewed 2026-12-15: revise (6 major, 10 minor findings); revision running |
| [#7998](./7998-prepared-module-boundary-evaluate-once.md) module boundary: start-up runs once, a failed start-up closes the module, the host cannot write exported bindings | Claude | three ways the host can make a start-up fact false (measured on a compiled module) | nothing | plan drafted, review running |
| [#7985](./7985-prepared-program-facts-constructors-fields-callees.md) whole-program facts: constructors, fields, kinds, callees (revision 2: closed world, sound or off) | Claude | nothing alone; every proof below asks it | #7998 | revision 3 being written (design document plus one issue per slice); critical path. Prototype, 2026-12-15: 318 hazard programs, none contradicted; on Acorn no run-time observation outside the facts, 82.7 % of executed field reads proved own-present and 98.6 % of method calls with exactly one callee (interim) |
| [#7991](./7991-prepared-kind-facts-in-legalization.md) kind facts in legalization: learned from completed operations, never worse than no fact | Claude | repeated kind tests and TypeError arms inside a function | nothing for local learning | plan drafted, review running |
| [#7989](./7989-prepared-native-string-operations.md) native operations on a value known to be a string | Claude | `charCodeAt`, `length`, `slice` through generic calls (332,553 `charCodeAt` calls) | nothing for the guarded form; #7985 for the unguarded one | drafting against `9f759c8dd0` (2026-12-15) |
| [#7992](./7992-prepared-dense-array-elements.md) array elements in a dense vector | Claude, hooks agreed with B | index-key conversion and bucket searches for elements | nothing | plan drafted, review running; six requests to Session B's files |
| #7987 typed values in function bodies: proved fields, locals and operators stay typed | Claude | boxing, kind tests and generic reads of proved fields | #7985; B's slot lowering for the physical form | plan drafted, review running; its slices 1 and 2 need nothing from #7985 |
| #7988 direct calls and typed function entries | Claude | the property read, receiver check and argument boxing of a call with one callee | #7985 | plan next |
| #7990 values that never change after start-up | Claude | 729,884 reads per parse (`types$1`, keyword tables) | #7985 | drafting against `9f759c8dd0` (2026-12-15) |
| #7994 tight scalar loops: integer positions, hoisted string access, checks proved away | Claude | the remaining 3× on typed scanner loops | #7987, #7989 | drafting against `9f759c8dd0` (2026-12-15) |
| #8007 reuse live property descriptors for Prepared reads | Session B | 18,583 reads per parse that find an inherited getter twice before calling it | nothing | in progress (branch `codex/prepared-live-descriptors`) |
| Direct own fields in the backend, then accessor inlining | Session B | the physical read of a proved field | #7987's operation | next |

## Contract between the lanes

Agreed on 2026-12-15 in the comments linked above.

- **Fallback is local to the operation.** A guarded operation that misses
  runs the original general operation at the same program point, with the
  original receiver, key and diagnostics. No function restart, no replay of
  earlier effects, no second continuation mechanism.
- **What a layout hit proves.** An ordinary data read at that point, and
  nothing about the value. A plain store can change a field's kind or
  replace a function without changing the layout. A value's kind or a
  callee's identity comes from the facts (#7985) or from a test on the
  loaded value. An ordinary call keeps its receiver check, borrowed methods
  included.
- **Invalidation.** Receiver layouts are cleared in place on a structural
  change, so callers that are already running see it. Accessor conversion
  and deletion force a miss. A fact about a value survives a call only with
  a proof that the callee cannot change it.
- **One fact source (#7985).** Pure, backend-independent, independent of the
  legacy code generator. Per constructor: identity (the constructor's
  function unit id) and ordered own keys. Per field, separate facts:
  definite, conditional or late presence; data descriptor; value kind; exact
  callable identity; escape. Absence is distinct from `undefined`. For each
  fact, the writes, escapes and prototype effects that invalidate it.
- **One operation for a proved field (#7987).** A typed IR operation that
  carries the owner, the canonical key, the evaluated receiver, the result
  representation and the proof of own presence. The owner and the key are
  the identity; the ordinal is a layout hint. Presence and value kind are
  separate. The backend (Session B) owns the physical type and slot. A
  guarded form keeps the original site and the generic continuation on the
  same operands. Where presence is not proved the read stays generic, so a
  missing field still reaches a prototype getter. Until the slot lowering
  exists the operation lowers to the ordinary access plus a narrowing, which
  is also the baseline each consumer is measured against.
- **Sound or off.** A fact is used only when it is proved for every
  execution the compiled program can have. General mechanisms only: nothing
  keys on Acorn's names or source shapes.
- **One measurement protocol.** `tests/dogfood/acorn-prepared-paired.mjs`:
  Node 25.9.0, six rotating forward and reverse process groups, identical
  main controls, 20 warm-ups, 15 blocks of two per lane. Harness startup,
  module compile, initialization, first parse and warm thread CPU and wall
  time are reported separately. The call census is the second instrument:
  exact and independent of load.
- **Joint runs.** On one common main revision: control, each lane's change
  alone, both together, with 23 exact ASTs and both public APIs checked on
  each build.
- **Old pipeline untouched.** None of this work changes the legacy compiler
  or the ordinary pipeline's output.

Rule for every child: its plan carries a measurement on current main with
date and head, and its PR reports the call census and the Acorn ratio before
and after, measured with the protocol above.
