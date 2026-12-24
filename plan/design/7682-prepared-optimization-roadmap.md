# Prepared IR optimization roadmap for Astra

Parent issue [7682 · Acorn at V8 optimizing-tier speed on the IR path](../issues/7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md). Local engineering plan, 2026-12-20. The acceptance unit is **one warm complete parse** of the original Acorn 8.16.0 distribution in the regular standalone Prepared IR pipeline. First target below 2.0 times the paired optimized stock V8 duration, then parity, then below 1.0. Keep the generic JS path. Report cross-file throughput separately.

## Decision record

The profile-driven inliner reached real call sites. Copying an otherwise private callee can change a helper from one use to many. Binaryen then leaves calls in the hot path. The third selection policy accounts for that cost. It removed 57,266 calls relative to the local control while keeping the dynamic counts of ref.test, ref.cast, field/array reads and allocations unchanged. Warm ARM64 parseSubscript grew from 20,752 to 25,828 instruction bytes. The paired wall change was +0.45% with a group range from −2.84% to +2.43%. Keep larger inlining opt-in. Prefer transformations that eliminate memory dependencies across caller and callee. Revisit inlining together with those transformations.

## Inventory and integration order

| Area | Evidence in the development tree | Next acceptance test |
|---|---|---|
| Program analysis | prepared-value-flow.ts and dynamic-value-chains.ts specialize carriers. slot-ssa.ts, dominance.ts and induction.ts supply definitions, edges and loop facts. prepared-call-effects.ts, prepared-return-facts.ts, prepared-field-regions.ts and prepared-call-plan.ts connect calls and conditional regions. | One dominating fact must reach the consumer across an actual call, a diamond and a loop. A write through an alias must kill only affected facts. |
| Layout | Receiver views, record construction and nested-receiver-fields.ts share live descriptors. This still costs an extra load. | Derive one typed storage location from all writes. Check identity and dynamic reads before and after materialization. |
| Cloning and inlining | program-middleend-ir.ts, monomorphize.ts, inline-cfg.ts and inline-small.ts support typed clones and restricted control flow. Base limit 10, profiled Unit ceiling 144. inline-guarded-methods.ts and profiled-method-inlining.ts handle authenticated hits after lowering. | Trial-specialize on a copy, simplify and cost the surviving program, then compare with a direct typed call. Count private descendant expansion and native stack traffic. |
| PGO | call-target-profile.ts, truthiness-profile.ts and property-read-profile.ts consume separate evidence. Matched esbuild and Axios training produced 289 guarded sites across 256 pairs. | Track source digest, caller, operand, target and transformation provenance. Retain guard misses, shapes, mutations and branch counts. Compare JS-only, Wasm-only, combined, static, static plus combined, and baseline. |
| Partial evaluation | Constant folding, literal tests, ASCII and indexed alternative rules exist. | Evaluate pure bounded regions with known values. Prove builtin identity, mutation fences, iteration order, capture semantics and exception order. Never precompute the held-out parse. |
| Escape | Parameter escapes and returned aliases are modeled. Record allocation persists. | Prove local object fields can become SSA values, then carry them across a resolved call. Verify fewer allocations and one identity on first escape. |
| Algorithms and SIMD | Scalar word scans and indexed regexp alternatives are active. | Compare scalar fusion, unrolling, invariant movement and vector masks including Unicode, tails and boundary cases. Account for representation conversion. |
| Tuning | Local training experiments vary Binaryen passes and inlining budgets. | Choose on training data with compile time, spread, bytes and complexity caps. Freeze parameters before validation. |

### A. Shared facts and conditional proofs

Use the existing SSA index, call graph and slot phis. Model a check as a compiler-only value with owner SSA, guarded property key, access rights, layout generation, field generation, target identity, effect footprint and continuation. A successful check dominates its consumers. At joins intersect facts for the same owner across all predecessors. Insert checks only on uncovered incoming edges when safe. Hoist only across entry and every backedge with valid effects. A possible getter or callback preserves immutable SSA values. Flush deferred visible stores first, invalidate field and layout facts according to the effect summary, and resume at the outstanding operation. A guard miss after argument evaluation consumes saved receiver, method and arguments exactly once. Separate clean, potentially dirty, exception and resume continuations.

Use sparse def-use propagation, bounded context keys and recursive components. Distinguish bottom from unknown. Widen expanding loop ranges and narrow with proven branch predicates. Treat comparisons as interval constraints only after proving the required numeric type and integrality. Preserve JS coercion order. Keep signed i31 in [−1073741824,1073741823], i32/u32 conversions, exact safe numbers, boolean and reference facts distinct. Track known bits, signedness and NaN, infinity and negative zero exclusions. Use i8/i16 as storage widths and extend with the right sign. Check addition, subtraction, multiplication, division, remainder, masks, shifts, lengths, indices and induction steps individually. A proof about a result does not make evaluation of its operands removable.

Review of the side drafts found that integer-contexts.ts uses a depth cutoff and provisional unknown on cycles. Its signed conversion needs care for unsigned inputs. static-work.ts discards recursion during propagation and computes span using local data dependencies. Reuse the ideas through bounded worklists and component weights. Treat work divided by span only as an upper bound after adding memory, control and exception dependencies. Build sparse memory versions per alias class and property, with an unknown clobber fallback. No movement across observable effects based solely on separate variable names.

### B. First cross-function optimization

Trace parseSubscript → eat → next → nextToken → skipSpace / readToken / readWord / readInt → finishToken → updateContext. In parallel trace startNode / startNodeAt → construction → initialization → finishNode → finishNodeAt. Start with the shared receiver and numeric state. The original eat miss preserves a token only when its reads are proven effect-free. On a hit, next may change its value. Do not equate an old cursor with the current property after a call. Pass bounded cursor, input identity, length and predicate results in typed signatures. Keep arbitrary replacement results observable. Materialize before reentry.

Use bounded block and entry versions for measured contexts plus a general fallback. Prefer a shared typed callee when inlining duplicates a large child. Rank with static loop frequencies and measured calls, then trial on isolated IR. Fold constants, remove dead edges, simplify guards, remove redundant boxing, recompute escape and alias effects and count remaining operations. Charge misses, branch depth, extra locals, stack spills, instruction cache and displaced downstream inlining. The current trial score estimates savings. Only the emitted and timed program establishes a gain.

Select a physical field type from all writes and escape information. Route reflection and computed reads to the same storage. A failed representability guard materializes the same object before the general operation. Coordinate any general Get/Set changes with Session B. Test deletion, reinsertion, prototype lookup, accessors, proxies, freeze, property order, aliases and replacement methods.

### C. Remove allocations and runtime work

Use a shared intrinsic contract for argument and result kinds, range transfer, identity checks, writes, exceptions and expansion. Start with temporary records and argument vectors. Forward nonescaping fields through known calls. Materialize once on each first escaping path and join the same identity. Extend to iterators, closures and temporary descriptors only after validating identity, exceptions and GC. Fold immutable tables and pure startup expressions only with a bounded evaluator. Verify the generated module still parses the supplied input.

### D. Profile and retune

Compare end-to-end alternatives with the same compiler snapshot. Keep training and evaluation inputs disjoint. Log missing source matches and ambiguous repeated calls. Track static and measured estimates separately. Profile counts never authorize a transformation. Select small interacting groups on training programs. Retain a neutral enabling change for a named combined trial, then remove superseded paths and redundant implementations. Require evidence before changing defaults.

### E. Hardware and parallelism

Try scalar loop fusion and strength reduction before SIMD. Check whether a UTF-16 representation already supports contiguous vector loads. Avoid copying a whole GC array per operation. Measure the crossover for mask generation plus scalar fallback. Evaluate pure nonthrowing tasks and compiler work using existing pools. Account for scheduling, transfer and synchronization. Do not assume WasmGC references can be shared with another worker. Prove any shared-memory protocol separately. Preserve synchronous prefixes, await boundaries, promise resolution, microtask order and exceptions. Reject parallel parser work with shared mutable state.

## Architecture decisions and primary references

Keep the first implementation in Prepared IR. This retains JS coercions, exception locations, object identity, WasmGC signatures and existing verification without a native toolchain dependency. It requires local maintenance of the lattice, transfer functions and invalidation. An isolated LLVM or MLIR component could act as a range or dependence oracle on pure numeric regions. First measure serialization, native build and portability costs. A custom MLIR dialect could share solver and vector passes, but requires converters, source mapping, a GC-aware type system and correctness tests at both boundaries. Only pursue it after a representative prototype wins on compile time or generated code at acceptable maintenance cost.

* [V8 known node aspects](https://github.com/v8/v8/blob/main/src/maglev/maglev-known-node-aspects.h) and [graph builder](https://github.com/v8/v8/blob/main/src/maglev/maglev-graph-builder.cc) separate map validity from cached property values. Apply that distinction before lowering. [Wasm speculation](https://v8.dev/blog/wasm-speculative-optimizations) can exploit observed indirect targets, but a Wasm table probe alone does not encode the JavaScript descriptor proof.
* [NightMonkey MIR](https://github.com/bytecodealliance/nightmonkey/blob/main/docs/MIR.md), [verifier](https://github.com/bytecodealliance/nightmonkey/blob/main/compiler/src/mir/verify.rs), [fence test](https://github.com/bytecodealliance/nightmonkey/blob/main/compiler/src/mir/tests/fence_rejoin.mir) and [partial escape implementation](https://github.com/bytecodealliance/nightmonkey/blob/main/compiler/src/mir/pea.rs) motivate ghost facts with dominance checks, clean and dirty edges, and first-escape materialization. Prototype these in a verified side table before adding runtime operands. [StarlingMonkey's snapshot test](https://github.com/bytecodealliance/StarlingMonkey/blob/main/tests/e2e/finalization-registry-snapshot/finalization-registry-snapshot.js) illustrates why startup evaluation needs a precise boundary for cleanup.
* [Bun's scan and link design](https://bun.com/bun-aot-how), [linker](https://github.com/oven-sh/WebKit/blob/main/Source/JavaScriptCore/aot/facts/AOTLink.cpp), [call propagation](https://github.com/oven-sh/WebKit/blob/main/Source/JavaScriptCore/aot/facts/AOTLinkCalls.cpp) and [parameter guard test](https://github.com/oven-sh/WebKit/blob/main/Source/JavaScriptCore/aot/tests/walk/parameter-guards/guard-fast-version-and-slow-version.ir) support compact summaries, whole-program linking, typed entries and shared slow paths. Include captures, module state, layouts and container element facts in the eventual fixpoint.
* [ScriptC](https://github.com/vercel-labs/scriptc) targets a subset. Its [checked narrowing tests](https://github.com/vercel-labs/scriptc/blob/main/packages/compiler/src/backend/llvm/checked-narrows.test.ts) exercise both successful recognition and an incomplete guard. Require the complete semantic check in JS. [Truffle partial evaluation](https://www.graalvm.org/dev/graalvm-as-a-platform/language-implementation-framework/PartialEvaluation/) suggests exposing pure helper bodies to folding with known inputs.
* [LLVM block frequency](https://llvm.org/docs/BlockFrequencyTerminology.html), [MemorySSA](https://llvm.org/docs/MemorySSA.html), [dependence graphs](https://llvm.org/docs/DependenceGraphs/), [IPSCCP](https://github.com/llvm/llvm-project/blob/main/llvm/lib/Transforms/IPO/SCCP.cpp) and [function specialization](https://github.com/llvm/llvm-project/blob/main/llvm/lib/Transforms/IPO/FunctionSpecialization.cpp) motivate bounded call weights, sparse memory effects and dead-successor credits. Use [MLIR data flow](https://mlir.llvm.org/docs/Tutorials/DataFlowAnalysis/), [range widening](https://github.com/llvm/llvm-project/blob/main/mlir/lib/Analysis/DataFlow/IntegerRangeAnalysis.cpp) and [speculation](https://mlir.llvm.org/docs/Rationale/SideEffectsAndSpeculation/) as checks on transfer rules and safety.
* [Context-driven versioning](https://arxiv.org/abs/1401.3041), [lazy block versions](https://arxiv.org/abs/1411.0352) and [interprocedural specialization](https://arxiv.org/abs/1511.02956) motivate a bounded number of compiled contexts per block or entry. Merge to the general version when the cap is reached. Preserve a correct continuation even without JIT deoptimization.
* Compare [simdjson](https://arxiv.org/abs/1902.08318) with [Wasm SIMD](https://v8.dev/features/simd) and the [MLIR vector](https://mlir.llvm.org/docs/Dialects/Vector/) and [affine](https://mlir.llvm.org/docs/Dialects/Affine/) representations. Check scheduling against [MLIR async](https://mlir.llvm.org/docs/Dialects/AsyncDialect/), [Node workers](https://nodejs.org/api/worker_threads.html) and [ECMAScript jobs and promises](https://tc39.es/ecma262/multipage/control-abstraction-objects.html).
* No third-party implementation is imported. Check licensing and technical compatibility before considering source reuse.

## Validation and handoff

For each rule write the semantic contract, assumptions, guard location, reachable continuations and effects. Start with exact integer addition, signed conversion and i31 bounds. Build on local cursor and property-read checks and [Lean262 arithmetic](https://github.com/formal-js/lean262/blob/main/Ecma262/ArithmeticProof/Add.lean). Emit a certificate with SSA identities, interval inputs, operation, layout indices, dominance path and invalidations. Independently validate against emitted IR and Wasm. Reject changed sign, overflow, intervening alias store, missing writable bit, wrong function identity or repeated getter in negative fixtures. Keep model theorems separate from compiler, runtime and machine-code evidence.

Record source, compiler, profile, toolchain and driver identities privately. Use identical input and AST observation, rotated paired blocks, warmups, byte-identical duplicates, wall and thread CPU medians, group ranges and control spread. Time uninstrumented builds. Track raw and optimized bytes, compile time, static native instructions and stack references, dynamic calls, lookups, checks, conversions, allocations and GC samples separately. A stack reference need not be a spill. Run exact AST and token checks, public API checks, independent setter/getter, Unicode, exception, alias and callback fixtures and relevant Test262 shards. Track the four known Object.setPrototypeOf traps separately. Synchronize at task boundaries with the coordination PR. Keep the general Get/Set owner and release gates intact.

## Paired baseline audit, 2026-12-20

ARM64, Node 24.24.0, V8 13.6.233.17-node.66. Twelve groups, 64 warmups, 28 rotating and reversing blocks of two full parses per lane per group. Seven lanes including byte-identical copies of the two profiled builds, swapping assignments halfway. Group medians then median across groups. Ratios use paired blocks, hence differ from dividing the displayed times. Instrumentation separate. Binaryen O4 via the regular optimizer skipped unsupported Flatten. Main was fetched, archived and its own optimizer reproduced the bytes. Development snapshots are local. Joint training uses esbuild and Axios only.

| Build | Wall ms | Thread CPU ms | Paired wall / V8 (group range) | Raw bytes | O4 bytes | Executed O4 ops | Direct / indirect calls | Allocations |
|---|---:|---:|---|---:|---:|---:|---|---:|
| Stock V8 | 5.643 | 5.568 | 1 | — | — | — | — | — |
| Main without PGO | 30.870 | 30.809 | 5.474 (5.234–5.828) | 2978265 | 2802347 | 346439827 | 6697249 / 42422 | 162976 |
| Local without PGO | 18.138 | 17.949 | 3.168 (3.044–3.403) | 3066400 | 2849486 | 198378321 | 3069327 / 24141 | 121382 |
| Local joint PGO | 17.695 | 17.612 | 3.150 (2.966–3.377) | 3068525 | 2851375 | 196887138 | 2939416 / 5783 | 121382 |
| Local joint PGO and experimental larger inlining | 17.663 | 17.636 | 3.187 (3.016–3.290) | 3080377 | 2858918 | 196796055 | 2882150 / 5783 | 121382 |

Unprofiled development saves 41.61% wall against Main in paired comparisons across all twelve groups. Joint PGO saves a further 2.38% median in ten of twelve groups. Larger inlining adds 0.08% wall (−4.65% to +3.37%) and 0.60% CPU. Control copy biases were +0.37% and −1.13% wall. The larger inline policy stays experimental. Named get / findOwn / unbox / box calls drop from 395002 / 158303 / 86791 / 140463 on Main to 61820 / 27615 / 6287 / 65973 in all three development builds. These counts omit inlined equivalents. Exact checks cover 23 ASTs, 41890 tokens with EOF and two API cases in each build. The 377-case mutation suite covered the two profiled development variants before and after O4. The four separate prototype traps remain open.

The [published dataset](https://js2.loopdive.com/benchmarks/results/npm-compat.json) inspected on this date carried a stale Dec 17 dynamic measurement of 92.838 vs 11.138 ms, 4609040 bytes and 8.25× using the site's own ratio. Its refresh worker failed to produce a partial report. Its runtime-suffixed bundle, harness and unverified revision preclude treating it as this Main run.

The joint PGO profile has 58010 Wasm samples. Scanner and context account for 40.70%, expressions 26.23%, statements and checks 13.88%, scope and names 9.76%, nodes 5.25%, GC 0.67%, regex 1.36% and unassigned 2.16% (rounding). These are execution regions. Runtime, memory and generated-code costs overlap them. At 3.15× we need over 36.5% time removed for 2× and 68.3% for parity. Halving scanner cost gives 2.51×. Halving both scanner and expression cost gives 2.10×. At least another 3.04 percentage points of original time must disappear. Even eliminating both entirely leaves 1.04×. Test scope reuse and AST construction alongside both regions.

The first analysis integration scores 7287 resolved edges across 455 functions. Of 289 hot training sites, 11 carry integer arguments, eight expose extra predicates and none yet prove an integer return. Conditional receiver checks have 121 opportunities and zero immediate value reuses. Static weights never count as training hits. Trial cost estimates work and charges full code size. Actual clone simplification remains pending. Next gate is a real consumer of edge proofs with a negative alias test and a changed Wasm dependency chain.

## Shared-field proof trial

Eight paired groups used 64 warmups and 24 blocks of two full parses per lane. Byte-identical duplicate lanes swapped assignments halfway. Median wall and thread CPU times in milliseconds were 13.727 / 13.690 for the experimental large-inline control, 13.556 / 13.490 for prefix reuse, 13.698 / 13.514 for prefix reuse with nested options, and 4.490 / 4.485 for V8. The joint trial was 3.040× V8 by paired wall time. Its paired change against the control was +0.24% wall (−1.87% to +1.59%) and +0.51% CPU. Identical control lanes showed −1.03% and −0.93% wall biases. This trial established no speedup.

Prefix reuse reduced recovery calls from 9,307 to 4,708. The joint build saved 83,780 probes and reduced executed Wasm operations from 196,796,055 to 195,948,330. Its raw and O4 modules were 3,080,523 and 2,859,050 bytes. Warm ARM64 code grew from 25,828 to 25,988 bytes in `parseSubscript` and from 8,568 to 8,920 bytes in `nextToken`. Both candidates matched 23 ASTs, 41,890 tokens and two API cases, and passed all 377 mutation cases before and after O4.

A separate unsafe WAT diagnostic skipped options, context and string checks. It showed −3.21% wall and −2.80% CPU over six groups with checksum validation only. Keep it diagnostic. Next, track effects across a wider span of calls so surviving facts can be reused, and share cold exits across successful specializations.

## Read-pair forwarding trial

The profiled plan found conditional evidence on 32 of 289 paired edges and reusable field values on three. Edges in recursive components can pass the two values through authenticated guards. Inlining remains disabled on those edges. The corrected `pairProof` Acorn module is byte-identical to the timed `carryPair` module before and after O4. The raw mutation bundles are also byte-identical.

Against `edgeExit` without forwarding, the `start` and `startLoc` reads fell from 39,468 to 4,348 in both raw and O4. The chain executed 70,240 fewer loads and 8,781 fewer direct calls (2,879,701 → 2,870,920). Total Wasm operations rose from 194,659,245 to 194,810,629, with 19,734 additional conditional branches. Across the three methods, ARM64 instruction bytes fell from 31,936 to 29,532. The candidate module was 3,080,969 bytes raw and 2,859,385 bytes after O4. The corpus again matched 23 ASTs, 41,890 tokens and two API cases. All 377 mutation cases passed before and after O4, with the four known `Object.setPrototypeOf` cases excluded as before.

The same eight-group paired method used new simultaneous references. Median wall and thread CPU times in milliseconds were 18.601 / 18.548 for the original joint trial, 18.703 / 18.600 for `edgeExit` with scanner and evidence changes, 19.034 / 18.939 for `carryPair`, and 5.809 / 5.809 for V8. The paired wall ratio was 3.2264× (3.0073–3.3696). Forwarding alone changed paired wall by −0.20% (−1.35% to +1.51%) and CPU by −0.14%. The combined changes were +0.40% wall and +0.50% CPU. Byte-identical duplicate lanes differed by −0.30% and −1.57% wall. The measurements establish no speedup.

Of 57,934 Wasm profile samples, 39.09% were in scanner and context code and 28.36% in expressions. The next trial will carry an optimized representation through a whole hot region.

## Receiver-field mirror diagnostic

Post-O4 WAT instrumentation observed 1,987,462 descriptor-based receiver reads across 218 slots. Of these, 1,509,790 reads used 208 slots whose values compared equal by `ref.eq` across the instrumented cold and warm runs. That observation supplies no compiler proof. The synthetic direct-field mirror selected those 208 slots after observation. This snapshot is diagnostic only and is excluded from training and production.

All lanes used the same assembler. Six paired groups used 44 warmups and 18 blocks of two full parses, with duplicate controls swapping lanes halfway. Median wall and thread CPU times in milliseconds were 18.287 / 18.187 for the baseline, 18.215 / 18.183 for mirror writes alone, 18.121 / 18.090 for mirror writes with direct reads, and 5.649 / 5.655 for JavaScript. Paired direct versus baseline was −0.94% wall (−2.34% to +0.86%) and −1.47% CPU. Direct versus writes alone was −1.52% wall and −1.65% CPU. The measurements were noisy. The mirror added 7,488 writes. The baseline and direct variants each matched 23 ASTs, 41,890 tokens and two API cases. Mutation coverage was outside this diagnostic.

An independent census of the regular O4 candidate counted 121,382 allocations, including 32,468 AST records, 8,627 other compact records across four sites and 28,065 string structs. The next trial will address whole-region costs, including constructors and invocation protocol work.

## Combined constructor, builtin and regexp trial

The local Prepared Acorn 8.16.0 O4 trial used eight alternating paired groups, 64 warmups and 32 blocks of two full parses per lane. The order was reversed and byte-identical copies of the baseline and combined build exchanged assignments halfway. Median wall and thread CPU times in milliseconds were 17.397 / 17.283 for the `carryPair` baseline, 17.257 / 17.015 with builtin ordinal buckets, 16.955 / 16.842 with nested shared initialization, 17.084 / 16.942 with indexed regexp boolean matching, 16.680 / 16.571 combined, and 5.308 / 5.287 for V8.

The individual paired wall changes were −3.14%, −2.52% and −2.84%. The measured combined change was −4.357% wall (−10.386% to −1.241%, faster in all eight groups) and −4.379% thread CPU. Duplicate control wall biases were −0.352% and −0.813%. The paired ratio to V8 fell from 3.28661× to 3.10151× (2.88466–3.31552×).

Executed Wasm operations fell from 230,048,615 to 221,693,402 raw and from 194,810,629 to 187,413,756 after O4. Direct calls fell from 2,870,920 to 2,766,329, with 5,783 indirect calls in both builds. The combined build executed 7,252 direct constructors, and general regexp searches fell from 29,412 to 1,764. Raw module size grew from 3,080,969 to 3,082,195 bytes and O4 size from 2,859,385 to 2,860,456 bytes. TurboFan's ARM64 builtin matcher grew from 16,380 to 17,520 instruction bytes while its leaf samples dropped from 1,072 of 57,930 to 145 of 54,136. `nextToken` remained the largest Wasm leaf with 4,910 of 53,724 samples.

All timed builds matched 23 ASTs, 41,890 tokens and both API cases. The raw combined build matched them too and passed 377 mutation cases before and after O4, with the four known `Object.setPrototypeOf` cases excluded as before. The next trial will focus on fused scanner and context work and the expression region.

## Combined field, store and call proofs

The local Prepared-IR Acorn 8.16.0 self-parse repeated the eight-group protocol. Median wall and thread CPU times in milliseconds were 17.449 / 17.378 for `regionBundleA`, 17.364 / 17.308 for `contextJoint` and 5.602 / 5.596 for Stock V8. The paired wall ratio moved from 3.08132× to 3.08077× V8 (2.92164–3.22503×).

Individual paired wall changes were −1.970% for field tests, −1.548% for store proofs and −1.057% for calls. Together they changed wall time by −0.368% (−2.733% to +0.929%, faster in four of eight groups) and thread CPU by −0.635%. Median control biases of −1.275% and −1.752% exceeded the combined effect. The result is inconclusive and does not justify a default change.

Executed Wasm operations fell from 221,693,402 to 218,138,065 raw and from 187,413,756 to 184,506,422 after O4. Module size grew from 3,082,195 to 3,083,885 bytes raw and from 2,860,456 to 2,861,811 bytes after O4 with Flatten omitted. In `finishToken`, executed `br_if` counts fell from 1,131,046 to 754,044 while ARM64 instruction bytes grew from 3,124 to 3,312. Literal field helper calls fell from 92,462 to 25,074. The prototype helper still ran 53,317 times but executed 4,052,092 operations, down from 5,385,017.

All timed builds and the raw combined build matched 23 ASTs, 41,890 tokens and both API cases. The combined build passed 377 mutation cases before and after O4 with the four known `Object.setPrototypeOf` cases excluded. An additional prototype growth trap reproduced with the optimization disabled. `nextToken` accounted for 4,856 of 51,513 leaf samples. Next, measure regions spanning function boundaries with better balanced duplicate controls.

A secondary diagnostic used ten fresh V8 processes, each hosting all five lanes with two instances each of the control and candidate plus Stock V8. Each lane ran 64 warmups and one parse per block across 40 balanced blocks. Initialization rotated and reversed, and measurements followed a Williams design. Median wall and thread CPU times in milliseconds were 15.453 / 15.384 for the control, 15.259 / 15.202 combined and 5.255 / 5.260 for V8. The paired wall ratio fell from 2.924× to 2.888× V8. The combination was faster in nine of ten processes, with paired changes of −1.482% wall (−5.850% to +1.658%) and −1.719% thread CPU. Median duplicate wall deviations were +0.119% and −0.800%. The lanes shared a heap, so garbage collection and scheduling differed from the primary protocol.

## Diagnostic removal of apparently constant branches

In the O4 `contextJoint` build, 70 of 7,715 conditions that appeared constant across 22 non-self cases sharing a realm disagreed on the held-out self-parse. Forcing fallthrough at 793 `ref.is_null` or `ref.test` sites initially matched only 10 of 23 ASTs. Repeating training with both fresh and shared instances on the same 22 inputs selected 784 sites, frozen before the self-parse and executed 3,775,251 times per parse. This variant omits checks unsafely and must never ship. Its validation covers only 23 exact ASTs, 41,890 tokens and two API cases.

Both arms received an identical second O4 pass. Operations fell from 183,508,162 to 171,094,381, but `struct.get` fell only from 18,912,587 to 18,870,697. Allocations stayed at 121,382 and ARM64 `nextToken` grew from 8,504 to 8,576 bytes. Across ten balanced same-process groups, median wall and thread CPU times in milliseconds were 16.117 / 16.005 for the control, 16.349 / 16.281 for the diagnostic and 5.906 / 5.909 for Stock V8. Paired changes were +0.768% wall (−2.340% to +5.547%, faster in five groups) and +1.142% thread CPU. No measured benefit emerged.

Separately, direct inlining of context predicates left raw Acorn bytes unchanged. All 18 eligible direct edges targeted an over-budget helper with zero standalone invocations. The guarded view of closure 339 ran 3,957 times and accounted for 565,851 operations in its own body. Prioritize eliminating pointer chasing and unnecessary materialization over isolated branch removal.

## Nested owner storage and append shapes

The regular Prepared-IR `storagePair` build gives the nested receiver owner a typed field after proving transitively that dynamic indices cannot reach it. It also reuses a cached append shape while the parent witness remains valid.

Eight paired groups used the previous protocol with 28 blocks per group. Median wall and thread CPU times in milliseconds were 17.521 / 17.406 for `contextJoint`, 17.359 / 17.228 for `storagePair` and 5.766 / 5.742 for Stock V8. The paired wall ratio moved from 3.01643× to 3.00111× V8 (2.89753–3.14616×). Append alone changed wall time by −1.221% and owner storage alone by −1.319%. Together they changed wall time by −0.783% (−4.013% to +3.919%, faster in seven groups) and thread CPU by −1.010%. Duplicate wall biases were +2.054% and +0.261%.

Ten balanced same-process groups gave 17.033 / 16.945 ms for the control, 16.707 / 16.618 ms combined and 5.732 / 5.740 ms for V8. The paired ratio moved from 2.989× to 2.917×. Wall time changed by −1.909% (−8.063% to +2.194%, faster in eight groups) and thread CPU by −1.521%, with duplicate wall biases of +0.468% and −0.512%. A small benefit is plausible, though the primary control bias exceeded the measured gain.

Module size grew from 3,083,885 to 3,084,370 bytes raw and from 2,861,811 to 2,862,302 after O4 with Flatten omitted. Executed operations fell from 218,138,065 to 217,002,814 raw and from 184,506,422 to 183,276,376 after O4. Adjacent view-to-cell reads fell from 2,541,487 to 2,267,343, parent absence calls from 75,859 to 26,707 and allocations from 121,382 to 121,380. ARM64 `nextToken` shrank from 8,680 to 8,512 bytes with 28 stack slots in both builds.

All timed builds and the raw combined build matched 23 ASTs, 41,890 tokens and both API cases. The combined build passed 377 mutation cases before and after O4 with the four known `Object.setPrototypeOf` cases excluded. Attribution to the nearest mapped frame put 39.4% of samples in the tokenizer, 28.22% in expressions, 6.96% in AST construction and 0.8% in GC. Prioritize coordinated specialization across calls in the tokenizer and expression grammar.

## Direct tail-call diagnostic

A post-O4 rewrite of `storagePair` covered direct calls outside `try` regions and left one type mismatch unchanged. The wrapper-only variant covered 187 static sites and 244,725 dynamic transitions per parse. The broader variant covered 636 sites and 338,673 transitions. Module sizes stayed unchanged.

Ten fresh V8 processes each ran all lanes, including two control instances, with 64 warmups and 40 balanced blocks in rotating and reversed order. Compare times only within this run. Median wall and thread CPU times in milliseconds were 15.125 / 15.076 for the control (paired 2.823× V8, range 2.660–2.969×), 15.313 / 15.231 for wrappers (2.834×), 15.054 / 15.035 for the broader rewrite (2.803×) and 5.401 / 5.404 for Stock V8. Wrappers changed paired wall time by +0.875% and CPU by +0.886%. The broader rewrite changed wall time by −0.976% (−2.54% to +2.09%, faster in eight groups) and CPU by −1.095%. Duplicate wall bias was +0.696%.

TurboFan ARM64 code for guarded wrappers changed from 176 to 144 bytes for `405_0`, 200 to 160 for `417_2` and 192 to 224 for `405_1`. Both variants matched 23 ASTs, 41,890 tokens and two API cases. Mutation coverage and stack equivalence remain unverified. Keep both variants diagnostic only.

At the primary 3.00111× baseline, the scanner and expression grammar account for 67.62% of samples. If the remaining costs stay fixed and sample shares approximate time, reaching 2× requires cutting their combined time by roughly 49.3%. Prioritize typed state across scanner and expression boundaries.

## Typed owner identity across reads and stores

`bothOwnerC` uses typed private owner identity for nested reads and grouped stores. It checks live flags and invalidates markers on relevant changes. Eight paired groups used 64 warmups and 28 blocks. Median wall and thread CPU times in milliseconds were 16.813 / 16.685 for `storagePair`, 16.669 / 16.540 combined and 5.674 / 5.639 for Stock V8. The paired wall ratio was 2.914× V8. Reads alone changed wall time by −0.716% and stores alone by −0.881%. Together they changed wall time by −0.659% (−1.257% to +3.062%, faster in six groups) and CPU by −0.498%. Duplicate wall biases were −0.507% and +0.203%.

In ten balanced same-process groups, median wall and thread CPU times were 15.900 / 15.831 ms for the control, 16.064 / 15.928 ms combined and 5.525 / 5.502 ms for V8. Paired changes were −0.055% wall (−2.925% to +2.219%, faster in five groups) and −0.114% CPU, with duplicate wall biases of +0.743% and +0.054%. No reproducible gain emerged.

Raw and O4 builds measured 3,084,440 and 2,862,381 bytes and executed 217,002,586 and 182,857,771 operations respectively. O4 removed 209,205 reference type tests and 167,289 casts relative to the O4 control while adding 167,318 null tests. ARM64 `next` shrank from 10,344 to 10,240 bytes and from 503 to 480 stack references. `finishToken` grew from 3,232 to 3,280 bytes.

All timed variants and the raw combined build matched 23 ASTs, 41,890 tokens and both API cases. Control and combined builds passed 377 of 381 mutation cases before and after O4. The four unsupported `Object.setPrototypeOf` traps also reproduced without Acorn. Nearest-frame attribution of 53,928 samples placed 39.04% in the scanner, 28.09% in expressions, 7.55% in AST construction and 0.8% in GC. Retain the owner changes only for combined proof experiments and prioritize eliminating repeated work across whole paths.

## Strict equality with one ordinary object witness

`identityChain` specializes strict equality when one operand is a proven ordinary object. It retains the non-null and EQ guards, original binder and fallback. Eight paired groups gave median wall and thread CPU times in milliseconds of 11.316 / 11.288 for `bothOwnerC`, 11.312 / 11.249 for `identityChain` and 4.001 / 3.998 for Stock V8. The candidate measured 2.771× V8 by paired wall time. Wall time changed by −0.924% against `bothOwnerC` (−2.399% to +1.687%, duplicate control bias −1.052%) and +0.859% against `storagePair`.

Ten same-process groups gave 9.046 / 9.046 ms for the control, 9.005 / 9.010 ms for the candidate and 3.402 / 3.403 ms for V8. The candidate measured 2.661× V8. Paired changes versus control were +0.339% wall (−3.418% to +2.367%, faster in four groups) and +0.337% thread CPU. Absolute times shifted for V8 too. Neither comparison confirms a speedup.

Raw and O4 modules measured 3,084,010 and 2,861,990 bytes and executed 216,820,847 and 182,320,120 operations respectively. Against the O4 control, 181,739 fewer reference tests and 329,405 fewer casts accompanied 181,739 extra null tests. ARM64 code shrank from 33,856 to 32,720 bytes in `parseStatement`, 31,764 to 31,084 in `parseExprAtom` and 25,816 to 25,572 in `parseSubscript`. Validation covered 15 focused tests, 23 exact ASTs, 41,890 tokens and both API cases. Before and after O4, 377 of 381 mutation cases passed with the same four unsupported `Object.setPrototypeOf` cases.

Separately, `chainGapC` estimated excess thread CPU for `bothOwnerC` versus V8 by assigning each profile sample to one category in precedence order. The token stack accounted for +3.994 ms, tree construction +0.877 ms, grammar +5.052 ms, remaining work +0.917 ms and GC +0.060 ms. These are attribution estimates and cannot establish the savings from any specific change.

## Cumulative Acorn chain audit

`chainAudit` compared archived artifacts in eight paired groups with 64 warmups and 28 blocks. The `auditMain` reference is a historical snapshot. These measurements do not establish current Main performance.

| Build | Median wall (ms) | Median thread CPU (ms) | Paired wall vs Stock V8 |
| --- | ---: | ---: | ---: |
| `auditMain` | 29.167 | 29.099 | 5.576× |
| `returnFast` (earlier joint PGO) | 16.439 | 16.422 | 3.094× |
| `auditPlainDev` | 16.721 | 16.633 | 3.128× |
| `identityChain` | 15.257 | 15.132 | 2.914× |
| Stock V8 | 5.270 | 5.243 | 1.000× |

`identityChain` reduced paired wall time by 46.739% versus the archived Main build and by 6.819% versus `returnFast` (2.658–8.112% saved). Thread CPU fell by 6.961% versus `returnFast`. Both measures improved in all eight groups. Duplicate wall biases were +0.713% and −1.018%.

The secondary `chainReturnC` comparison used ten balanced same-process groups. Median wall and thread CPU times in milliseconds were 16.646 / 16.513 for `returnFast` (3.086× V8), 15.474 / 15.427 for `identityChain` (2.888×) and 5.412 / 5.419 for Stock V8. The candidate was faster in all ten groups, with paired changes of −6.435% wall (−9.269% to −2.963%) and −6.599% thread CPU. Duplicate wall biases were +0.322% and +0.422%. Both protocols support a cumulative benefit. The isolated strict equality rule remains inconclusive, and the sub-2× milestone remains open.

## Sequential call reuse and typed module descriptors

Eight paired groups used the unchanged Acorn 8.16.0 self-parse, regular Prepared-IR builds trained on esbuild and Axios, and O4 with Flatten omitted as before.

| Build | Median wall (ms) | Median thread CPU (ms) | Paired wall vs Stock V8 |
| --- | ---: | ---: | ---: |
| `identityChain` | 17.371 | 17.182 | 2.96009× |
| `callFlow1` (sequential method and value reuse) | 17.290 | 17.094 | 2.92312× |
| `cellOnly1` (typed non-null module descriptor) | 17.199 | 17.074 | 2.95056× |
| `callCell1` (combined) | 17.546 | 17.402 | 2.98362× |
| Stock V8 | 5.785 | 5.753 | 1.00000× |

Against `identityChain`, the combination changed paired wall time by +0.075% (−1.857% to +1.854%) and thread CPU by +0.194%. Duplicate wall biases were +0.010% and −0.732%. Ten same-process groups in `flowRepeat1` gave +0.105% wall and +0.131% CPU. Neither comparison establishes a speedup.

In the combined build, `parseSubscript` method reads fell from 21,908 to 17,091 but subject slot reads barely moved from 32,463 to 32,354. Native stack references grew from 1,670 to 1,780 and ARM64 code from 25,572 to 25,896 bytes. Archive the sequential strategy. Retain `cellOnly1` as a representation foundation (2.82678–3.09730× V8). It removed 69,099 null tests and 276,396 operations, leaving 182,043,724 O4 operations versus 182,260,641 combined. Its raw and O4 modules measured 3,084,019 and 2,861,963 bytes. Before and after O4 the combined build matched 23 ASTs, 41,890 tokens and two API cases and passed 431 of 435 mutations with the same four unsupported prototype cases.

Exclusive profile attribution estimated the combined build's excess thread CPU over V8 at 5.387 ms for grammar, 4.382 for tokenization, 0.877 for tree construction, 0.934 for other work and 0.069 for GC. Holding other costs fixed, reaching 2× on thread CPU would require saving 5.896 ms (17.402 − 2 × 5.753). That is 39.6% of the two regions' 14.887 ms total cost or 60.4% of their 9.769 ms excess. Next, specialize a whole grammar-to-scanner region with shared receiver proofs and typed cursor state. Measure stack traffic and materialization at call boundaries alongside full-parse time.

## Writable position descriptor across the word scan

`cursorCarryD` extends the existing flat-string and i32 word handoff with a typed reference to the live writable position descriptor. `cursorNoD` disables only `forwardAsciiWordValues`. Training stayed on esbuild and Axios, with the unchanged Acorn 8.16.0 self-parse held out and Flatten omitted from O4 as before.

Eight paired groups gave median wall and thread CPU times in milliseconds of 6.013 / 5.902 for Stock V8, 17.790 / 17.609 for `cursorNoD`, 17.822 / 17.592 for the `cellOnly1` control and 17.943 / 17.592 for `cursorCarryD` (paired wall ratio 2.93888× V8, range 2.74209–3.22241×). Paired wall and CPU changes were −0.721% and −0.747% versus control, with duplicate wall biases of −1.212% and −0.505%. Against `cursorNoD` the changes were +0.009% and −0.413%. Ten `cursorRepeatD` groups against `cursorNoD` yielded −0.216% wall (−4.173% to +1.896%, faster in five groups) and −0.232% CPU. No reliable gain emerged. Retain the handoff as a prerequisite for region specialization.

Raw and O4 modules measured 3,084,077 and 2,861,991 bytes and executed 216,684,977 and 181,897,809 operations respectively. Against the O4 control, the candidate eliminated 145,915 operations including 31,602 struct reads. Position descriptor lookups in closure 355 fell from 16,199 to 398. Across closures 318, 355 and 356, ARM64 instructions grew by 112 bytes and stack references increased by six. Before and after O4 the candidate matched 23 ASTs, 41,890 tokens including EOF and both API cases. It passed 443 of 447 mutations, with the same four unsupported prototype cases.

Exclusive excess thread CPU over V8 was estimated at 4.336 ms for tokenization, 5.458 for grammar, 0.893 for tree construction, 0.943 for other work and 0.060 for GC. Reaching 2× requires saving 5.788 ms at these medians. Even eliminating the entire tokenizer excess would leave 1.452 ms to recover. Next, specialize grammar and scanner paths together and carry state through token publication. Defer further isolated carrier trials.

## Conditional field reuse and shared builtin arms

Only 3 of 1,214 guarded calls in the original Prepared plan shared fields. The new analysis recognizes the conditional read from `eat` through the builtin selector into `next`. The first variant displaced 37,037 executions of an inlined literal helper. The repaired variant preserves that inlining. Eight paired groups used the same held-out Acorn 8.16.0 self-parse, esbuild and Axios training, and O4 without Flatten.

| Build | Median wall (ms) | Median thread CPU (ms) | Paired wall vs Stock V8 |
| --- | ---: | ---: | ---: |
| `cursorCarryD` (control) | 17.885 | 17.706 | 2.92907× |
| `grammarCarryE` (initial) | 17.679 | 17.587 | 2.93935× |
| `grammarLiveE` (inlining repaired) | 17.643 | 17.514 | 2.95230× |
| `grammarColdE` (shared builtin only) | 17.712 | 17.577 | 2.91092× |
| `grammarJointE` (combined) | 18.057 | 17.811 | 2.97819× |
| Stock V8 | 6.020 | 5.971 | 1.00000× |

The combined build ranged from 2.88508× to 3.10434× V8. Against control, paired wall time changed by +0.826% and thread CPU by +0.467%, with duplicate wall biases of +0.422% and +0.598%. Against `grammarColdE` it was slower in all eight groups (+1.733% wall, +1.550% CPU). Ten balanced same-process `eCompare1` groups against `grammarColdE` gave −0.133% wall (−3.650% to +2.970%) and −0.282% CPU. Combined wall and CPU medians were 16.940 / 16.846 ms versus 5.887 / 5.856 for V8 (paired 2.923×). Neither a speedup nor a regression held across protocols.

The combined module measured 3,067,757 bytes raw and 2,846,743 after O4 (control 2,861,991). A single builtin implementation served 27 sites. Across six warm ARM64 functions, code shrank from 57,412 to 54,088 bytes and static stack references from 3,088 to 2,922. In `next`, type slot reads fell from 37,037 to 18,722. The build saved 36,630 struct reads and 18,315 calls, but overall O4 operations rose from 181,897,809 to 182,067,682. Before and after O4 it matched 23 ASTs, 41,890 tokens and both API cases and passed 470 of 474 mutations with the same four unsupported prototype cases. Replacing `next` with the iterator builtin exercised the shared arm once and raised the same TypeError in both builds.

Estimated exclusive excess thread CPU over V8 was 5.504 ms for grammar, 4.342 for tokenization, 0.937 for tree construction, 0.991 for other work and 0.065 for GC. Keep this as a local foundation. The extra checks for one field outweighed the operations saved. Next, share validation of the full parser state across multiple grammar and scanner consumers and track their combined native code footprint.

## F. Grouped scanner guards and marker retention

Across 3,272,464 view reads in `grammarJointE`, consecutive reads of the same view saw 240 cell changes. Reads of the same cell saw 458,100 payload changes and no flag changes. This observation cannot prove flag stability. Analysis logging left raw Wasm byte-identical. Of 1,214 guarded edges, 137 carried state, only three had nonempty `sharedFields` and one had a conditional read. The `next` → `nextToken` prefix reached `curContext` with no overlapping fields.

The scanner now groups two to four own-data guards and retires invalidated proofs. `regionJointF` displaced the `finishToken` marker, adding 1,549,856 operations there. `regionKeepF` reserves new slots after existing ones (397 → 399). It compiled in 66.10 s to 3,067,729 bytes raw and 2,846,543 after O4 without Flatten. Against E, O4 executed 181,802,728 operations (−264,954), with 27,144 fewer flag reads, 2,631,498 direct calls (+23), 5,783 indirect calls and 121,380 allocations. Across four scanner functions including `finishToken`, ARM64 code grew from 81,068 to 81,248 bytes and static stack references fell from 3,821 to 3,806. Both F builds matched 23 ASTs, 41,890 tokens and two API cases before and after O4. Both passed 470 of 474 mutations with the same four unsupported prototype cases.

Eight groups gave median wall / thread CPU times in milliseconds of 17.678 / 17.452 for E, 17.713 / 17.556 for `regionJointF`, 17.698 / 17.394 for `regionKeepF` and 5.827 / 5.820 for Stock V8. The retained-marker build measured 3.04113× V8 (2.83978–3.13397×), paired +0.502% wall and +0.193% CPU versus E, with duplicate wall biases of −0.213% and +0.713%. Ten `fRepeat1` groups gave 15.829 / 15.725 ms versus 5.572 / 5.566 for V8 (2.832×), paired −0.864% wall and −0.421% CPU versus E. No reliable speedup emerged.

Estimated exclusive excess thread CPU over V8 was 5.442 ms for grammar, 4.221 for tokenization, 0.946 for tree construction, 0.905 for other work and 0.060 for GC. Prioritize method summaries that preserve valid facts across calls. Defer widening the guard group limit while so few edges share fields.

## G. Array tail reads and warm native code

The Prepared array tail read summary identifies the exact SSA value at 13 guarded sites. It disambiguates multiple physical candidates and leaves single candidates unchanged. The word scanner leaf relies on a ready ordinary receiver with a flat carrier and authenticated method bits. With 12 new tail mutations, `chainG` matched 23 ASTs, 41,890 tokens and both API cases before and after O4. It passed 482 of 486 mutations with the same four unsupported prototype cases as `regionKeepF`.

Compilation took 55.15 s. Raw and O4 modules measured 3,067,750 and 2,846,569 bytes with Flatten omitted. Despite 15,801 fewer reference tests and 47,403 fewer `br_if` instructions, net operations fell by only 13,412 to 181,789,316. Across three ARM64 functions, code shrank from 29,736 to 29,716 bytes and static stack references from 1,492 to 1,460.

Eight groups gave median wall / thread CPU times of 16.140 / 15.985 ms versus 5.408 / 5.386 for Stock V8, paired 2.97428× (2.86567–3.04321×). Changes versus F were +0.011% wall and +0.058% CPU, with duplicate wall biases of −1.117% and −0.333%. Ten `gRepeat1` groups gave 15.006 / 14.976 ms versus 5.366 / 5.372 for V8 (2.822×), paired −0.361% wall and −0.325% CPU versus F. No reliable gain emerged. Estimated excess thread CPU was 4.826 ms for grammar, 3.964 for tokenization, 0.892 for tree construction, 0.849 for other work and 0.067 for GC.

Separate same-process ARM64 diagnostics `warmPcG` and `warmPcRepeatG` mapped 26,529 of 28,287 and 13,548 of 14,260 TurboFan samples to instructions. Of mapped samples, 22.44% and 23.97% landed on stack accesses and 47.58% and 47.64% on non-stack loads. `warmJsG` mapped 16,597 of 25,235 samples. Coverage differs and PC attribution cannot establish causation. V8 inlined seven functions into `next`, including `nextToken` and `skipSpace`, and six into `readWord`, including `readWord1`, `finishToken` and `updateContext`. Next, fuse whole call frames, outline cold paths and reduce simultaneously live locals in hot scanner and grammar code. Defer isolated guard changes.

## H. Diagnostic fusion of three hot call pairs

This isolated post-O4 WAT experiment used the same reassembly and exact annotation normalization for Stock V8 in both variants. `frameH2` embedded direct callee bodies at three edges from `roundH2` — `next` → `nextToken`, `readWord` → `readWord1` and `finishToken` → `updateContext`. Module size grew from 3,033,044 to 3,039,839 bytes. The self-parse executed 99,965 fewer calls and 390,339 more local sets. Warm ARM64 code for the six control bodies versus the three combined hot bodies shrank from 48,508 to 44,868 bytes. Static stack references fell from 2,300 to 2,211 overall but rose from 966 to 991 for the `next` pair. Both variants matched 23 ASTs, 41,890 tokens and both API cases. H had no mutation suite.

| Run (ten groups each) | Control wall / thread CPU (ms) | Combined wall / thread CPU (ms) | Stock V8 wall / thread CPU (ms) | Paired combined change (wall / CPU) |
| --- | ---: | ---: | ---: | ---: |
| `hRepeat1` | 17.328 / 17.276 | 17.136 / 17.064 | 5.891 / 5.898 | −1.695% / −1.224% |
| `hReverse2` | 16.842 / 16.792 | 16.580 / 16.526 | 5.767 / 5.777 | ≈−1.37% / −1.26% |

The combined variant was faster on wall time in nine of ten groups in each run. Duplicate wall biases in `hRepeat1` were −0.820% and +1.166%. The reversed run reported control over candidate at +1.385% wall and +1.280% CPU. The table uses reciprocal ratios for consistency. Treat this as diagnostic evidence only. Pursue bounded specialization of hot regions in the general compiler with dead local elimination and cold path splitting. Keep the manual WAT edits confined to the experiment.

## I/J. Profile-guided composition of typed method calls

Against local `chainG`, `typedI` produced identical bytes with only eight units of the small guard budget remaining. Allowing the high-risk `next` → `nextToken` edge in `riskI` displaced other helpers and added 35,667 net calls after O4. That variant was dropped. In a separate training experiment, `regionTrainerI` recovered missing names from source assignments in esbuild and Axios. `pairMissingI` matched 40 additional sites with identical JS and Wasm hit counts on both inputs. Edge 356 → 355 recorded 6,682 and 10,864 hits. This profile remains local to the experiment.

The physical Wasm backend used Prepared facts, a typed method plan, a dedicated guard budget of 160 and a threshold of 4,096 training hits for one level of composition. No manual WAT edits were needed. Relative to `fullI`, `jointJ` removed the remaining 16,184 context calls from the copied hit path. Against G it saved 126,182 direct calls and 465,148 local stores before O4 and 68,460 direct calls after O4. Optimized execution used 181,398,490 operations, 2,563,038 direct calls, 5,783 indirect calls and 121,380 allocations. Compilation took 64.47 s under load. Module sizes were 3,068,329 bytes raw and 2,847,748 after O4 without Flatten. Across the selected hot ARM64 bodies, six in G and five in J, code grew from 48,772 to 52,340 bytes and static stack references from 2,296 to 2,489. Before and after O4, J matched 23 ASTs, 41,890 tokens and both API cases and passed 482 of 486 mutations with the same four unsupported prototype cases.

| Eight groups | Median wall (ms) | Median thread CPU (ms) |
| --- | ---: | ---: |
| `chainG` | 16.132 | 15.953 |
| `profileOnlyI` | 15.848 | 15.733 |
| `fullI` | 15.972 | 15.932 |
| `jointJ` | 15.985 | 15.902 |
| Stock V8 | 5.305 | 5.273 |

J measured a paired 2.92598× V8 (2.79769–3.08072×). Paired wall and thread CPU changes were +0.426% / +0.749% against G and −0.758% / −0.885% against `fullI`. Duplicate wall biases were −0.648% and −0.796%. Ten same-process `jRepeat1` groups gave 15.025 / 14.929 ms for J versus 5.378 / 5.376 for V8 (paired 2.796×), +0.195% / +0.402% against G. These comparisons show no reliable gain over G.

Estimated excess thread CPU over V8 was 4.879 ms for grammar, 4.051 for tokenization, 0.780 for tree construction, 0.849 for other work and 0.070 for GC. Reduce live state and split cold continuations before copying hot bodies. Keep the general inlining budget unchanged.

## K. Outlining a typed receiver store on guard failure

The backend outlines a selected receiver-store miss path only with at most eight live inputs, at most three results and no escaping branch. The first attempt, `coldK`, counted every output as an input and produced byte-identical Wasm to J. `splitK` excludes incoming values unconditionally overwritten before use.

Eight paired groups used Node 24.24 and the same held-out Acorn 8.16.0 driver. `mainK` used GitHub Main at PR #8292 with default settings and no profiles. J and K used esbuild and Axios PGO.

| Build | Median wall (ms) | Median thread CPU (ms) |
| --- | ---: | ---: |
| `mainK` | 28.231 | 28.176 |
| `chainG` | 15.210 | 15.135 |
| `jointJ` | 15.275 | 15.173 |
| `splitK` | 15.335 | 15.289 |
| Stock V8 | 5.305 | 5.262 |

Paired wall ratios were 5.36628× V8 for Main and 2.88078× for K (2.78876–2.98096×). K saved 46.20% wall and 46.329% thread CPU against Main across all compiler and profile differences. Against J, K changed wall time by +0.107% and CPU by +0.464%, with duplicate wall biases of −1.412% and −0.719%. Ten same-process `kRepeat1` groups gave median wall / CPU times of 15.016 / 15.002 ms for K, 15.068 / 15.067 for J and 5.369 / 5.372 for V8. K measured a paired 2.757× V8 and changed wall / CPU by −0.872% / −0.900% versus J, faster in seven groups. The isolated timing effect remains inconclusive.

Across five hot ARM64 bodies, J to K reduced code from 52,340 to 47,996 bytes and static stack references from 2,489 to 2,267. A separate 3,744-byte Liftoff helper ran once per parse. K compiled in 59.47 s. Raw / O4 sizes without Flatten were 3,067,589 / 2,847,331 bytes for K and 2,979,850 / 2,803,917 for Main. O4 execution fell from Main to K across operations (344,168,916 → 181,343,537), direct calls (6,294,901 → 2,563,038), indirect calls (42,422 → 5,783) and allocations (162,976 → 121,380). Both builds matched 23 ASTs, 41,890 tokens and both API cases before and after O4. K passed 482 of 486 mutations with the same four unsupported prototype cases.

Estimated excess thread CPU over V8 was 4.617 ms for grammar, 3.737 for tokenization, 0.778 for tree construction, 0.841 for other work and 0.054 for GC. At the primary paired ratio, reaching sub-2× requires cutting wall time by more than 30.6%. Next, carry linked values across grammar and scanner calls.

## L. Lazy reuse across predicate chains

For proven chains of two to four predicates, L checks the method and subject once, evaluates each argument at its original call site and invalidates the shared facts before a hit or recovery. TypeScript checks and 11 focused tests passed. Both K and L matched 23 ASTs, 41,890 tokens and both API cases before and after O4. Both passed 494 of 498 mutations, including 12 new cases covering lazy evaluation, getters, callbacks and throws. The same four unsupported prototype cases failed.

L compiled in 62.48 s to 3,067,687 bytes raw and 2,847,408 after O4 without Flatten. Against K, direct calls fell by 4,817 raw and 4,708 after O4. All 4,708 predicate recoveries in `parseSubscript` became direct hits. O4 also eliminated 38,318 `struct.get` executions, leaving 181,128,434 operations, 2,558,330 direct calls, 5,783 indirect calls and 121,380 allocations. ARM64 code for `parseSubscript` grew from 25,376 to 25,656 bytes and static stack references from 1,670 to 1,704.

Eight groups using the same held-out self-parse gave median wall / thread CPU times of 16.270 / 16.185 ms for K, 16.339 / 16.180 for L and 5.560 / 5.538 for Stock V8. L measured a paired 2.91260× V8 (2.84823–2.977×), with −0.415% wall and −0.516% CPU versus K. Duplicate wall biases were −0.990% and +0.589%. Ten `lRepeat1` groups gave 16.327 / 16.129 ms for L versus 5.527 / 5.508 for V8 (paired 2.856×), with +0.313% wall and +0.602% CPU versus K. The timing benefit did not reproduce.

Estimated excess thread CPU over V8 was 5.048 ms for grammar, 3.882 for tokenization, 0.769 for AST construction, 0.881 for other work and 0.062 for GC. Prioritize a common representation for values carried across both grammar and scanner regions.

## M. Diagnostic descriptor slot reordering

The O4 `lazyL` census counted 3,583,247 receiver reads, 439,435 module reads, 6,016,416 descriptor reads (including 3,784,594 value and 1,527,291 flag reads) and 507,606 value writes. Counts at different access stages can overlap. This post-O4 WAT diagnostic used identical reassembly for `ctrlM` and `packM`. Only descriptor slots with equal types and initializers were reordered, ranked by the 22 non-self cases. On the held-out self-parse, an additional 1,053,818 receiver reads and 151,116 module reads used field indices below 30.

The assembled module grew from 3,034,063 to 3,034,304 bytes. Across five ARM64 scanner bodies, code shrank from 47,996 to 47,832 bytes and static stack references rose from 2,267 to 2,273. Across seven grammar bodies, code grew from 93,776 to 94,352 bytes and stack references from 5,467 to 5,501. Both variants matched all 23 ASTs, 41,890 tokens and both API cases. This diagnostic had no mutation tests.

Eight groups gave median wall / thread CPU times of 14.852 / 14.843 ms for `ctrlM`, 14.772 / 14.736 for `packM` and 5.104 / 5.111 for Stock V8. The packed variant measured a paired 2.929× V8. Against control, paired wall time changed by −0.339% (−2.850% to +2.664%, faster in four groups) and CPU by −0.243%. Duplicate wall biases were −0.800% and −0.020%. Ten `mRepeat1` groups gave −0.571% wall and −0.949% CPU with duplicate wall biases of −0.560% and −0.113%. No robust improvement emerged. Leave slot reordering out of the compiler as a standalone change. Focus on eliminating dependent loads and the full dynamic property access protocol, including writes.

## N. Diagnostic direct registry values without invalidation

Across 439,435 warm registry reads in L, no cell, value or flag changes were observed and 4,299 payloads were null. The dominant registry is exposed as `tokTypes`, so these observations cannot establish immutability. Receiver reads saw 462,697 value changes on the same descriptor. Adding watch checks to all 514,045 value and flag stores would affect a broad write path.

This isolated post-O4 diagnostic captured all 102 module slots at bind time as direct `eqref` values in `directN` or private globals in `fastNG`. Neither variant invalidates stale values after mutation. Both are unsafe to ship. With identical reassembly, all three variants matched 23 ASTs, 41,890 tokens and both API cases and executed 2,558,330 direct calls. These checks do not establish mutation correctness.

| Eight groups, 64 warmups, 24 blocks | Bytes | Warm `struct.get` | Median wall / thread CPU (ms) | Paired wall / CPU change vs control |
| --- | ---: | ---: | ---: | ---: |
| `ctrlM` | 3,034,063 | 18,478,007 | 15.572 / 15.480 | — |
| `directN` | 3,032,448 | 18,038,572 | 15.684 / 15.568 | +0.069% / −0.127% |
| `fastNG` | 3,035,794 | 17,599,137 | 15.790 / 15.689 | +0.855% / +0.744% |
| Stock V8 | — | — | 5.400 / 5.392 | — |

Duplicate wall biases were +0.635% and −0.358%. Even without invalidation costs, neither variant demonstrated a reliable gain. Leave both out of the compiler. Separate method predicates from registry loads and optimize scanner and grammar paths together.

## O. Bounded inlining of typed helper trees

The regular compiler now counts reachable adapters, separates IR ranking from physical expansion and inlines bounded private helpers into copied bodies while sharing JavaScript targets and recursive boundaries. Double-counted costs initially left `treeO` and `prefixO` byte-identical to L. After correction, `costO` eliminated 16,184 calls from `readWord` to `readWord1` after O4. `regionO` also removed 41,890 calls from `next` to `nextToken`. With 11,169 guarded switch wrapper calls remaining, the net reduction was 46,905 direct calls.

`regionO` compiled in 58.08 s to 3,074,709 bytes raw and 2,851,890 after O4 without Flatten. Raw execution rose by 2,339,706 operations to 217,147,210 with 4,258,975 direct calls. O4 executed 180,758,811 operations, 2,511,425 direct calls, 5,783 indirect calls and 121,380 allocations. Reference tests, casts and struct reads were unchanged from L. Across hot ARM64 scanner bodies with over 100 direct calls, code shrank from 47,996 to 47,544 bytes while static stack references rose from 2,267 to 2,313. Two additional cold Liftoff copies occupied 27,916 bytes. TypeScript checks and four focused tests passed. Before and after O4, L, `costO` and `regionO` matched 23 ASTs, 41,890 tokens and both API cases and passed 506 of 510 mutations, including 12 new scanner reentry cases. The same four unsupported prototype cases failed.

Eight paired groups gave median wall / thread CPU times of 15.957 / 15.937 ms for L, 15.648 / 15.620 for `costO`, 15.823 / 15.789 for `regionO` and 5.448 / 5.453 for Stock V8. `regionO` measured a paired 2.87055× V8 (2.77033–3.14982×). Paired wall / CPU changes were −0.143% / +0.188% against L and +0.388% / +0.213% against `costO`. Duplicate wall biases were +0.005% and −0.785%. Ten `regionORepeat1` groups gave 16.317 / 16.274 ms for `regionO` versus 5.726 / 5.714 for V8 (paired 2.838×), with −0.069% / −0.265% against L. No reliable speedup emerged.

Estimated excess thread CPU over V8 was 4.823 ms for grammar, 3.835 for tokenization, 0.775 for tree construction, 0.852 for other work and 0.051 for GC. Next, exploit facts now visible across the former call boundaries to eliminate repeated checks and loads inside the fused bodies.

## P. Diagnostic reuse of reference tests

In `regionO`, tracking `local.get` and `local.tee` within each activation until the next local write counted 5,631,042 reference tests. Prior tests gave the same result in 450,343 true and 88,937 false cases. Of 3,915,437 casts on locals, 3,760,651 followed a successful test or cast. The isolated post-O4 `cacheP` diagnostic reused dominating tests across branches, excluded exception handling and cleared facts at loops. It changed 744 sites in 136 functions and produced a 2,853,090-byte module.

Warm execution saved 83,870 tests but added 185,666 operations overall, reaching 180,944,477. The `readWord` Wasm binary changed and executed 5,623 fewer tests, yet all 6,224 normalized TurboFan ARM64 instructions were identical. The `next` and `finishToken` binaries were unchanged. Post-O4 checks matched 23 ASTs, 41,890 tokens and both API cases and passed 506 of 510 mutations with the same four unsupported prototype cases.

Ten paired groups gave median wall / thread CPU times of 16.686 / 16.613 ms for `regionO` (paired 2.844× V8), 16.666 / 16.578 for `cacheP` (2.858×) and 5.885 / 5.880 for Stock V8. Against control, paired wall time changed by +0.114% (−3.21% to +3.55%, faster in five groups) and CPU by +0.377%. Duplicate wall biases were +0.061% and +0.357%. No gain emerged. Keep this diagnostic out of the compiler and prioritize typed representations that eliminate data loads across calls.

## Q. Streaming descriptor pairs

In `bound-four-copies`, Q validates all descriptor pairs up front, then processes proven pairs in write order to preserve alias behavior. Three focused tests and TS7 passed. Against O, paired wall time changed by +0.204% and thread CPU by +0.306%. No gain emerged.

## R. Private method subtypes

In `method-subtypes.ts`, R groups private method allocations by canonical carrier and code tag, keeps sibling groups distinct and checks equivalence in both directions. Cold dispatch remains unchanged. Eight carrier aliases initially left `typeR` byte-identical to Q. Resolving those aliases produced `classR`. Thirty tests, TS7 and the inventory check passed.

| Regular build, O4 without Flatten | Compile under load (s) | Raw / O4 bytes | Raw / O4 operations | Three hot ARM64 bodies, bytes / static stack references |
| --- | ---: | ---: | ---: | ---: |
| Q | 55.94 | 3,074,677 / 2,851,858 | 216,518,884 / 180,130,485 | 47,632 / 2,312 |
| R | 65.87 | 3,065,239 / 2,851,518 | 211,688,962 / 176,521,205 | 47,584 / 2,288 |

Tag reads fell from 977,673 to 172,686 both before and after O4. Optimized call counts stayed at O levels. In both phases, Q and R matched 23 ASTs, 41,890 tokens and both API cases and passed 506 of 510 mutations with the same four unsupported prototype cases.

Eight groups gave median wall / thread CPU times of 18.615 / 18.416 ms for O, 18.685 / 18.589 for Q, 18.509 / 18.264 for R and 6.326 / 6.226 for Stock V8. R measured a paired 2.94470× V8 (2.534–3.144×). Paired wall / CPU changes were −0.799% / −0.949% against O and −0.041% / −0.428% against Q. Duplicate wall biases were +0.809% and −0.157%.

Ten repeat groups gave 17.041 / 16.955 ms for R, 17.185 / 17.133 for O and 6.120 / 6.125 for V8. R measured a paired 2.876× V8 (2.651–2.950×) and −0.566% wall / −0.078% CPU against O. Duplicate wall biases were −0.483% and +0.762%. No reliable speedup emerged. Estimated excess thread CPU over V8 was 5.624 ms for grammar, 4.425 for tokenization, 0.924 for tree construction, 0.999 for other work and 0.065 for GC. Shift the next experiments from individual tests to eliminating whole execution paths.

## S. Source closure call proofs

S extends the existing property bag and parent proof in `source-closure-call-proof`, retaining the general fallback. Function probe operations fell from 4,052,092 to 3,572,239.

## T. Array method reads

For literal `push` and `pop` reads, `array-method-reads` proves the absence of an own property and reads the live data property directly from the parent, retaining the fallback. R made 61,820 generic reads, including 12,652 for `push` and 6,424 for `pop`. T hit the new helper on all 19,076 attempts, leaving 42,744 generic calls. The helper executed 2,247,986 operations against 2,496,318 removed from the generic path.

| Regular build, O4 without Flatten | Compile under load (s) | Raw / O4 bytes | Raw / O4 operations |
| --- | ---: | ---: | ---: |
| S | 57.87 | 3,065,387 / 2,851,648 | 211,422,377 / 176,041,352 |
| T | 60.98 | 3,065,729 / 2,851,949 | 210,901,805 / 175,793,020 |

Three ARM64 scanner functions in T retained R’s 47,584 bytes and 2,288 static stack references. Before and after O4, S and T matched 23 ASTs, 41,890 tokens and both API cases. T passed 506 of 510 mutations with the same four unsupported prototype cases.

Eight paired groups gave median wall / thread CPU times of 17.645 / 17.481 ms for R, 17.252 / 17.111 for S, 17.452 / 17.315 for T and 5.975 / 5.973 for Stock V8. T measured 2.912× V8 (2.873–2.976×). Paired wall / CPU changes were −1.12% / −1.11% against R and +0.815% / +0.436% against S. Control biases were +0.030% and +0.361%. Ten repeat groups gave 15.767 / 15.705 ms for T, 15.786 / 15.769 for R and 5.650 / 5.657 for V8. T measured a paired 2.798× V8 (2.651–2.947×), with +0.276% wall / −0.229% CPU against R and duplicate biases of −0.020% and +0.823%. The gain did not reproduce.

`warmPcT` mapped 23,476 of 24,625 native samples, including 5,273 on stack accesses and 11,144 on non-stack loads. Of 4,231 samples at `ldr [x26,#1744]`, 3,857 had an immediately following `cmp` consuming the load. These counts do not establish causation. Descriptor payload loads were followed by 1,705,062 `br_on_non_null` and 780,208 `ref.is_null` executions. Estimated excess thread CPU over V8 was 5.407 ms for grammar and 4.146 ms for tokenization. Next, remove entire checks and their data loads within compiled source function bodies.

## U/V. Type tests and object identity on bound reads

U added `bound-type-tests` to T. V also consumes bound reads directly for object identity. Both regular development builds used the same PGO inputs and O4 without Flatten.

| Build | Compile under load (s) | Raw / O4 bytes | Raw / O4 operations |
| --- | ---: | ---: | ---: |
| U | 59.246 | 3,067,529 / 2,853,546 | 210,469,969 / 175,857,953 |
| V | 59.066 | 3,069,153 / 2,855,414 | 210,049,721 / 175,776,893 |

Across T, U and V after O4, `br_on_non_null` executions fell from 1,705,062 to 1,484,982 to 1,371,904. Calls to `same_read_object` were 208,967, 208,967 and 95,889. Local stores rose from 17,154,423 to 17,198,944 to 17,430,421. V executed 2,398,347 direct calls, 5,783 indirect calls and 121,380 allocations. U and V matched 23 ASTs, 41,890 tokens and both API cases before and after O4. V passed 506 of 510 mutations with the same four unsupported prototype cases.

Eight groups gave median wall / thread CPU times of 15.354 / 15.236 ms for T, 15.624 / 15.423 for U, 15.556 / 15.421 for V and 5.289 / 5.268 for Stock V8. V measured a paired 2.943× V8 (2.808–3.017×), +0.260% wall and +0.104% CPU versus T. Duplicate offsets were −0.112% and −0.548%. Ten same-process groups gave 13.753 / 13.745 ms for T, 13.980 / 13.952 for V and 5.134 / 5.139 for V8. V measured a paired 2.640× V8 (2.557–2.971×), +0.162% wall and +0.137% CPU versus T. Neither protocol showed a speedup.

In the warm ARM64 PC runs, three scanner bodies grew from 47,424 to 47,632 bytes and 2,279 to 2,298 static stack references from T to V. Eight grammar bodies shrank from 118,220 to 111,732 bytes and 6,848 to 6,525 stack references. Estimated excess thread CPU over V8 was 4.757 ms for grammar and 3.823 ms for scanning. Next, use independent training inputs to identify cold branches for outlining and carry shared state across both regions.

## W. Diagnostic removal of cold grammar branches

Separate esbuild and Axios training runs on V covered a census of 28,301 `if` statements in 565 source closure bodies. Of these bodies, 454 matched byte for byte and 559 aligned when ignoring global indices, a heuristic only. Selection required at least 32 visits to the condition per project, no executions of the chosen arm in either project and disjoint arms of at least 24 bytes. Of 496 candidates programwide, 15 ran during the warm self-parse for 8,241 visits. Eight of the eleven target functions aligned, all grammar bodies. The three scanners did not align. None of the 97 selected grammar arms ran during warm parsing, though one 25-byte arm ran once at startup.

The isolated diagnostic replaced 30 grammar arms of at least 64 bytes with `unreachable` after O4. This is unsafe for general JavaScript and was never integrated. The module shrank from 2,855,414 to 2,848,046 bytes. Across eight warm ARM64 grammar bodies, code shrank from 111,732 to 88,700 bytes and static stack references from 6,525 to 5,225. The three scanner bodies were unchanged. Validation checked only that `parseSelf` returned 422. No AST comparison was run for the diagnostic.

Ten same-process groups used 64 warmups and 40 rotated blocks with duplicate controls and candidates. Median wall / thread CPU times were 9.326 / 9.311 ms for V, 9.297 / 9.280 for the diagnostic and 3.666 / 3.671 for Stock V8. V measured a paired 2.568× V8 (2.489–2.690×). Against V, the diagnostic changed paired wall time by −0.346% (−4.08% to +1.33%, faster in eight groups) and CPU by −0.572%. Duplicate wall offsets were −0.106% and +0.166%. The large code reduction yielded little change in total time. Deprioritize isolated cold outlining and focus on data dependencies along executed paths.

## X/Y/Z. Non-null descriptor fields and cached absence

X used private constant-slot analysis to give 329 of 399 fields non-null descriptor types, with 1,812,221 hits. The mutable JavaScript payload can still be null. Against V, O4 `ref.is_null` executions fell from 5,860,382 to 5,755,664. Direct calls (2,398,347), indirect calls (5,783) and allocations (121,380) were unchanged.

| Build, O4 without Flatten | Compile under load (s) | Raw / O4 bytes | Raw / O4 operations |
| --- | ---: | ---: | ---: |
| X | 61.326 | 3,069,485 / 2,855,685 | 210,050,155 / 175,387,108 |
| Y | 60.874 | 3,069,555 / 2,854,669 | 254,637,973 / 216,367,206 |
| Z | 58.031 | 3,069,840 / 2,855,866 | 210,049,851 / 175,197,251 |

From V to X, ARM64 code shrank from 47,632 to 47,232 bytes in three scanner bodies and from 111,732 to 108,004 in eight grammar bodies. Static stack references held at 2,298 in the scanner and rose from 6,525 to 6,529 in grammar. Static root loads followed within five instructions by a consuming `cmp` and a `b.eq` to a `bl` stub fell from 469 to 208.

Y broadly removed caching of absent own properties. The inherited method resumption path drove `FindOwn` calls from 27,615 to 210,902. Z separated consumers that rely on cached absence, restoring 27,615 calls while covering 360 fields and 2,042,950 non-null loads. All three builds matched 23 ASTs, 41,890 tokens and both API cases before and after O4 and passed 506 of 510 mutations with the same four unsupported prototype cases. The separate #8102 `warmPair` failure also reproduced on V.

Across eight paired groups, wall / thread CPU changes versus V were −1.77% / −2.48% for X, +18.72% / +19.41% for Y and −0.93% / −1.03% for Z. Ten further groups gave −1.46% / −1.39% for Z.

| Dedicated comparison, median wall / thread CPU (ms) | V | X | Stock V8 | Paired X vs V8 | Paired X vs V, wall / CPU |
| --- | ---: | ---: | ---: | ---: | ---: |
| Eight groups | 16.882 / 16.812 | 16.525 / 16.389 | 5.778 / 5.777 | 2.841× (2.760–2.934×) | −1.734% / −2.325% |
| Ten same-process groups | 14.843 / 14.827 | 14.475 / 14.431 | 5.446 / 5.454 | 2.651× (2.585–2.797×) | −2.519% / −2.925% |

X improved both measures in all eight dedicated groups and improved wall time in eight of ten same-process groups and CPU in nine. Duplicate wall offsets were −0.235% / −1.164% and −0.526% / +0.033% respectively. Retain X as the simpler implementation with a reproducible gain and preserve cached absence for inherited methods.

## AA. Preserve valid receiver proofs on unchanged flags

The #8102 regression reproduced on V with zero warm hits. A scanner trace showed 11 guarded-bit clears in `beforeEffectiveWrite`, all leaving flags unchanged. AA skips invalidation only when the clear provably changes no bits. The store still executes. The unchanged assertion now sees two warm hits. All 14 mutation entries passed in normal and forced-miss modes, and TS7 passed.

AA removed 947 retirement calls per warm Acorn parse. Compilation took 55.676 s under load. Raw / O4 sizes without Flatten were 3,069,593 / 2,855,733 bytes and operation counts were 210,022,692 / 175,357,751. O4 executed 2,397,400 direct calls, 5,783 indirect calls and 121,380 allocations. ARM64 scanner and grammar sizes matched X. Both phases matched 23 ASTs, 41,890 tokens and both API cases and passed 506 of 510 mutations with the same four unsupported prototype cases.

Eight paired groups gave median wall / thread CPU times of 17.591 / 17.311 ms for V, 17.385 / 17.295 for X, 17.104 / 16.968 for AA and 5.823 / 5.806 for Stock V8. AA measured 2.905× V8 (2.746–2.979×), paired −1.819% / −1.704% against V and +0.574% / +0.754% against X. Duplicate wall offsets were −0.844% and +0.647%. Ten same-process groups gave 15.456 / 15.424 ms for X, 15.605 / 15.568 for AA and 5.810 / 5.812 for V8. AA measured a paired 2.678× V8 (2.602–2.906×), +0.629% / +0.668% against X. Estimated excess thread CPU was 5.237 ms for grammar and 4.193 for scanning. Retain AA for the #8102 regression fix. Neither protocol showed an incremental Acorn gain over X.

## AB. Direct insertion into an empty home bucket

After array growth, AB bypassed the general insertion path for 8,385 of 16,433 inserts into empty home buckets. Tombstones and collisions retained the general path. Two compilations took 53.43 and 60.26 s and produced identical bytes. Raw / O4 sizes without Flatten were 3,069,714 / 2,855,847 bytes and operation counts were 209,760,048 / 175,194,947. O4 executed 2,372,245 direct calls, 5,783 indirect calls and 121,380 allocations. Combined ARM64 push, insert and hash code shrank from 13,484 to 12,792 bytes and static stack references from 766 to 725. Four focused tests and TS7 passed. As in AA, both phases matched 23 ASTs, 41,890 tokens and both API cases and passed 506 of 510 mutations with the same four unsupported prototype cases.

| Median wall / thread CPU (ms) | AA | AB | Stock V8 | Paired AB vs V8 | Paired AB vs AA, wall / CPU | Duplicate wall offsets |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Eight groups | 15.818 / 15.759 | 15.911 / 15.860 | 5.586 / 5.541 | 2.869× (2.735–2.995×) | +0.060% / +0.190% | +1.467% / +0.895% |
| Ten same-process groups | 15.937 / 15.825 | 15.959 / 15.896 | 5.960 / 5.924 | 2.760× (2.565–2.938×) | +0.203% / −0.060% | +0.010% / +0.203% |

Archive AB and retain AA. The smaller helpers gave no reproducible full-parse gain. Estimated excess thread CPU over V8 was 5.096 ms for grammar, 3.623 for scanning, 0.771 for tree construction, 0.781 for other work and 0.048 for GC. Saving about 4.8 ms would consume roughly 55% of the combined grammar and scanner gap. Prioritize shared value representations across calls and memory versioning throughout both regions. The website’s older December 17 dynamic result (92.838 ms versus 11.138 ms) includes a runtime suffix and is a separate workload.

## AC. Audit of guarded call facts

Adding compiler-side logging only at the `GuardedCallFacts` export in `ir-program-presentation` produced raw Wasm byte-identical to AA. Of 1,214 guarded edges, 329 matched the training profile by unit ID, value and target, accounting for 551,080 training hits. All 329 reported unknown `writesLayouts` and `writesValues` effects.

Of 37 candidates with a nonempty prefix (199,642 hits), eight had caller accesses before method resolution (125,976 hits). Three shared field values across the call boundary. Two read `start` / `startLoc` pairs (20,534 hits combined) and one read `type` (44,803 hits). These training counts establish neither execution frequency in the held-out self-parse nor the absence of other backend optimizations. First model conditional effects for successful data accesses and exits without writes, then propagate the resulting proofs through the CFG. Defer expanding the pair ABI in isolation.

## AD/AE. Conditional effects on guarded reads

AD recognizes a write-free false branch after a data read at a constrained call site, checking the exact receiver and branch. AE tested a stack-based alternative. Relative to AA, AD and AE eliminated 19,584 and 22,710 direct calls after O4 respectively. Both retained 5,783 indirect calls and 121,380 allocations.

| Build, O4 without Flatten | Compile (s) | Raw / O4 bytes | Raw / O4 operations | O4 direct calls |
| --- | ---: | ---: | ---: | ---: |
| AD | 60.570 | 3,069,805 / 2,855,865 | 210,339,890 / 175,419,041 | 2,377,816 |
| AE | 59.763 | 3,069,976 / 2,855,940 | 210,602,918 / 175,467,967 | 2,374,690 |

AD reproduced identical bytes after the TypeScript fix. Across four ARM64 bodies, AA / AD / AE occupied 66,356 / 66,336 / 66,896 bytes with 3,924 / 3,909 / 3,969 static stack references. Before and after O4 both candidates matched 23 ASTs, 41,890 tokens and both API cases. With 12 new tests, both passed 518 of 522 mutations with the same four unsupported prototype cases.

Eight groups gave median wall / thread CPU times of 17.195 / 16.967 ms for AA, 17.073 / 16.901 for AD, 17.208 / 17.069 for AE and 5.888 / 5.835 for Stock V8. AD measured a paired 2.946× V8 (2.709–3.066×), −0.804% wall / −0.899% CPU against AA. AE measured 2.926×, −0.036% / −0.124% against AA. Control offsets were −0.075% and −1.082%.

Ten same-process groups gave 15.817 / 15.683 ms for AA, 15.756 / 15.635 for AD and 5.797 / 5.795 for V8. AD measured a paired 2.723× V8 (2.592–2.903×), −0.640% wall / −0.455% CPU against AA, improving in six groups on wall time and eight on CPU. Control wall biases were +0.223% and +0.218%. A separate AE repeat measured 2.750× V8 and +1.069% / +0.811% against AA. Archive AE. AD’s small directional gain remains within measurement noise. Retain AD to carry verified data properties across calls. The sub-2× target remains open.

## AF. Conditional exit coverage

Compiler logging produced Wasm byte-identical to AD. Of 1,214 guarded edges, 85 had a conditional write-free exit. Of 329 training matches, 30 had such an exit, accounting for 90,026 training calls. These comprised 23 `eat` sites using `type` and seven `checkExpressionErrors` sites with a falsy argument condition. The profile counts calls, leaving actual write-free exit frequency unknown.

## AG. Training-only diagnostic removal of checks

At 1,118 reference type or null check sites, at least 256 observations per project gave constant outcomes across cold and warm esbuild and Axios runs. The warm held-out self-parse produced 495 counterexamples, 493 in `declareName` and two in `readWord`. An unsafe diagnostic removed both kinds of checks at 779 sites in compiled closures only. On the training inputs alone, ASTs matched exactly and wall time fell by 7.70% for esbuild and 9.85% for Axios, or 7.78% and 10.65% after a second O4 pass. Training agreement cannot prove semantic safety. Do not integrate this transformation.

## AH. Second Binaryen O4 pass

AH applied a second Binaryen 132 O4 pass without Flatten to the regular local AD build, excluding the AG diagnostic.

| Median wall / thread CPU (ms) | AD | AH | Stock V8 | Paired AD → AH vs V8 (AH range) | Paired AH change, wall / CPU |
| --- | ---: | ---: | ---: | ---: | ---: |
| Eight groups | 16.503 / 16.398 | 16.161 / 15.996 | 5.633 / 5.628 | 2.925× → 2.869× (2.750–2.973×) | −2.123% / −2.175% |
| Ten repeat groups | 16.647 / 16.506 | 16.217 / 16.125 | 5.972 / 5.949 | 2.791× → 2.729× (2.583–2.775×) | −3.097% / −3.321% |

AH improved both measures in all eight groups with duplicate wall offsets of −0.601% and +0.092%. The repeat improved wall time in all ten groups and CPU in nine. Module size grew from 2,855,865 to 2,858,029 bytes while executed operations fell from 175,419,041 to 174,577,027. Reductions included 282,624 casts, 203,798 local reads, 453,634 local sets or tees and 5,714 reference tests. Direct calls (2,377,816), indirect calls (5,783) and allocations (121,380) were unchanged. Across 11 ARM64 TurboFan scanner and grammar functions, native code shrank by 2,400 bytes and static stack references fell by 67. AH matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four known `Object.setPrototypeOf` failures. Main and the website remain unchanged.

### Reproducing AH in a Prepared build

Pass `optimize: false` to `compileMulti`. Keep the raw result intact for `requiredPreparedAbortBodies(result)` and other emission checks. After validating the raw build, run `const optimized = await optimizeBinaryAsync(result.binary, { level: 4, passes: 2, preserveNames: true })` separately. Inspect both `optimized.optimized` and `optimized.warning` before timing `optimized.binary`. The pass count defaults to one. Repeated optimization stops on identical bytes or a declined pass. A later decline retains the last validated binary and can leave the success flag true. For `compilePreparedBenchmark`, set `optimizeLevel: 4, optimizePasses: 2`.

The first AH native run used 64 warmups and 20 measured blocks per group, varying order with duplicate builds. On esbuild, Axios and the held-out Acorn self-parse, enabling or disabling renewed inlining in the second round gave byte-identical output per input. Pooling both double-O4 copies against both single-O4 controls within each block across ten groups gave wall changes of −1.30% for esbuild and −1.33% for Axios, with thread CPU changes of −1.29% and −1.60%. Each input improved on wall time in only six groups. Restricting the second round to local passes showed no convincing advantage.

Next, share layout, field and method proofs across scanning, grammar and AST construction. Use speculative profile findings only to prioritize candidates. Require static proofs or guards for correctness.

## AN–AR. Training diagnostics and sources of local values

After one O4 pass, an unsafe diagnostic replaced type and null tests with their constant training outcomes in compiled closures. Ten groups rotated execution order. Only esbuild and Axios were timed and checked against exact ASTs. No tests were replaced on the held-out self-parse.

| Diagnostic subset | esbuild wall / thread CPU reduction | Axios wall / thread CPU reduction |
| --- | ---: | ---: |
| Three hot bodies alone | 1.83% / 1.05% | 1.28% / 1.45% |
| Remaining closures | 6.22% / 4.59% | 6.98% / 6.74% |
| Both together | 6.71% / 6.86% | 7.39% / 6.76% |
| Separate run outside the three, tests after `local.get` | 3.74% / 3.67% | 4.64% / 4.75% |
| Separate run outside the three, tests after struct loads | 1.30% / 1.54% | 1.50% / 1.01% |

The remaining closures improved wall time in all ten groups on each input. Duplicate wall biases in the separate run were +0.55% and +0.40%. These timings establish no speedup on the self-parse.

Separate instrumentation preserved the original semantics and tracked the last executed write reaching each local read. The training driver also exposes the self-parse. Counts matched independent held-out measurements at all 407 local sites. Of 1,219,541 warm executions, 277,309 used entry or default slots, 324,879 followed block ends with a null branch targeting that block, 220,924 followed other block ends, 4,783 followed `if` ends, 149,596 followed calls, 188,431 followed struct loads and 53,619 had other sources. Sites with mixed producer classes accounted for 41,007 executions. Each producer label records the encoded instruction immediately before the last executed local write. It proves neither the value type nor which path ran inside a block.

Next, merge facts about fast and generic values at control-flow joins before lowering. Use a guarded typed continuation only where the merged facts are insufficient.

## AS. Edges reaching local writes

Last-write edge counters agreed at all 407 sites. Of 550,586 warm checks following structured control-flow ends, 318,404 arrived via `br_on_non_null`, 209,639 via `br`, 17,760 via fallthrough, 4,530 via a then arm and 253 via an else arm. The `br_on_non_null` group included 100,078 subsequent null tests.

## AT. Object identity with a nullable operand

The general `sameObject` implementation compares a nullable operand against a proven non-null object. Closed `eqref` values use `ref.eq` directly, retaining the fallback for foreign `anyref` values. The source change added 28 lines and removed 43. The #7984 counter failure reproduced on control. After correcting the scratch return type, 21 tests, TS7 and the inventory check passed.

The held-out Acorn 8.16.0 build took 59.05 s plus 48.79 s for two O4 rounds without Flatten. Against raw AD, bytes fell from 3,069,805 to 3,069,793 and warm operations from 210,339,890 to 209,412,842. Against optimized AH, bytes fell from 2,858,029 to 2,850,812 and operations from 174,577,027 to 173,560,087. Optimized execution removed 154,508 each of `ref.is_null` and `if`, 388,315 local reads and 165,101 local stores. Calls and allocations were unchanged. Eleven ARM64 TurboFan scanner and grammar bodies shed 324 bytes and 23 branches while adding five static stack references. Across 273 matched bodies, native code grew by 6,084 bytes. Both phases matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four `observePrototype` failures.

Eight rotated paired groups gave median wall / thread CPU times of 14.247 / 14.235 ms for AH, 14.408 / 14.328 for AT and 5.106 / 5.110 for Stock V8. AT measured a paired 2.79278× V8 (2.746–2.901×), +0.040% wall and +0.306% CPU against AH, with four wall wins in eight groups. Duplicate wall offsets were +1.279% and −0.310%. Retain AT for the smaller Wasm module and simpler common implementation. The timings show no reliable speedup.

## AU–BE. Repeated descriptor reads and simulated invalidation

Warm AT after two O4 rounds executed 17,652,817 `struct.get` instructions, including 2,035,647 receiver-slot loads immediately followed by descriptor payload loads with at most a `local.tee` between them. An untimed copy used mutable per-descriptor counters tagged by parse. Of 3,784,688 payload reads, 3,482,477 repeated a read of the same cell without an intervening payload write, 288,574 followed writes and 13,637 were first observations. Only 94,379 repeats crossed no counted call or normal return. Of 1,515,807 flag reads, 1,493,443 were repeats.

The same fused scanner function supplied both reads in 649,939 repeats. Of these, 608,050 crossed scanner entries and 41,889 stayed within one entry. Eight keys observed to be stable accounted for 271,466 cross-entry repeats — `nextToken`, `curContext`, `fullCharCodeAtPos`, `fullCharCodeAt`, `readToken`, `skipSpace`, `getTokenFromCode` and `readWord`. Observed stability supplies no semantic proof.

Before O4, 89 static payload or flag store sites executed 514,045 times per warm parse. The raw simulation counted scanner entries requiring revalidation, including the first entry. Each row adds a hypothetical exclusion to the preceding row.

| Stores excluded from invalidation | Entries requiring revalidation out of 41,890 |
| --- | ---: |
| None | 41,890 |
| Fixed slots traced through simple local definitions (419,823 writes) | 41,400 |
| Also array push and pop | 32,210 |
| Also mixed lookup exits with known own properties | 21,291 |
| Also mixed sites for slot 352 and the cursor slice | 19 (973 writes remain) |

These are cost estimates only. Next, carry exact keys from producer plans through helper cloning, verify alias and key disjointness and retain general invalidation for unknown stores. Guard the receiver and prototype, handle reentry and test the combined approach before shipping.

**BF.** On the earlier AG training module (89 static store sites per module), the same five simulation stages gave 17,553 → 17,231 → 12,501 → 7,455 → 860 entries requiring revalidation for esbuild (2,194 residual writes) and 27,248 → 26,565 → 19,930 → 11,328 → 36 for Axios (1,443 residual writes). Counts include the first entry. No timing was collected.

## BH. Bypassing adjacent scanner method checks

An unsafe diagnostic on the AG training module after O4 bypassed eight checks in three adjacent scanner method groups without charging any cache costs. It matched only the training ASTs and was never timed on the held-out self-parse. Module size fell from 3,530,964 to 3,530,692 bytes. Dynamic operations fell by 661,843 on esbuild and 1,062,815 on Axios. Both `ref.test` and `ref.cast` counts fell by 50,911 each on esbuild and 81,755 each on Axios.

Each of ten groups used 24 warmups and 28 rotated timed observations. For each input and observation, divide the sum of the two identical experimental lanes by the sum of the two identical controls. Take the median within each group, then the median across groups.

| Input | Paired wall / thread CPU change | Wall range | Duplicate experiment wall offset |
| --- | ---: | ---: | ---: |
| esbuild | −0.12% / −0.70% | −3.11% to +2.14% | −0.47% |
| Axios | −1.76% / −1.17% | −3.88% to +7.46% | +1.65% |

The measurements do not justify a dedicated invalidation mechanism. Keep the unsafe bypass out of release builds.

## BI–BK. Descriptor write provenance audit

The clean compiler with `descriptorStoreKey` and a separate logging build both reproduced AT’s 3,069,793-byte raw Wasm exactly. Inserting constant/drop markers changed code selection, so that approach was discarded. A side table recorded at binary emission matched all 89 store offsets. Instruction identity preserved key provenance at 44 sites covering 366,424 of 514,045 warm descriptor payload and flag writes. Each marked write passed an independent key length and UTF-16 code unit check accounting for the string offset. Every site count matched the original. Focused tests covered provenance (3), context (2) and setters, copies and aliases (5).

Runtime traces alone identified 12 unmarked scanner sites with 110,943 writes to `pos`, `start` and `containsEsc`, plus two array length sites with 22,857 writes. A proposed third length site failed verification. Array pop clears an element and its flags there. Never classify that site as a length write.

| Cumulative simulated exclusions | Remaining writes | Scanner entries requiring revalidation out of 41,890 |
| --- | ---: | ---: |
| Proven keys | 147,621 | 41,890 |
| Also observed scanner stores | 36,678 | 16,712 |
| Also array length stores | 13,821 | 5,741 |
| Also element clearing and flags | 973 | 19 |

Only the first row uses proven keys alone. The last three rows are hypothetical. Production retains all checks.

## BL–BO. Scanner write provenance and remaining scope

Scanner provenance requires a unique confirmed literal for the formal parameter at direct calls and the same own-property lookup on every definition of a nullable cell. A local hint is insufficient. Unknown aliases and modified keys prevent the proof. Keep the ambiguous receiver key tests. Raw and double-O4 Wasm without Flatten remained byte-identical to AT at 3,069,793 and 2,850,812 bytes respectively. No new timing was collected or speedup claimed.

The audit verified keys at 60 of 89 store sites covering 473,410 of 514,045 writes, up 106,986, with no UTF-16 mismatches. Simulation left 40,635 residual writes and 20,006 of 41,890 scanner entries requiring revalidation. Hypothetically excluding observed array push and pop sites reduced this to 3,976 entries, then excluding the cursor slice reduced it to 19. A separate raw mutation module exercised 45 of 61 marked sites and checked 14,154 writes across fixtures after module initialization. The suite passed 518 of 522 cases with the same four unsupported prototype failures.

In the warm profile of the unchanged AT binary, scanner and context bodies 314, 356 and 326 accounted for 4,362 of 19,716 leaf samples (22.1%). Even eliminating their entire estimated exclusive cost would leave about 2.175× V8 from 2.793×. Prioritize a shared typed representation spanning grammar, scanning and AST construction. Defer a dedicated method cache.

## BP/BQ. Training-only branch diagnostics

The earlier AG driver contained 43,480 `if` and `br_if` sites. The initial plan selected 3,110 sites with constant outcomes and at least 32 visits in each cold and warm run of both esbuild and Axios, including initialization before the first parse. Forcing those outcomes broke both training ASTs. Tracing AST traversal removed six assumptions, leaving 3,104 sites. The held-out self-parse ran only with non-forcing counters. Selected sites accounted for 17,553,664 of 24,750,737 warm branch visits and produced 12,751 counterexamples across 31 sites, including 8,713 in closure 342.

Unsafe training variants dropped each selected condition result and substituted its observed bit. Both training ASTs matched before and after the second O4 round without Flatten. Optimized sizes were 3,533,126 bytes for control, 3,314,512 for source closures only, 3,490,536 for remaining helpers only and 3,269,181 combined. From control to combined, warm operations fell from 97,534,304 to 60,987,371 on esbuild and from 122,830,155 to 73,822,862 on Axios.

Ten rotated groups used 24 warmups and 28 timed second invocations in fresh instances per lane. Paired medians used the mean of duplicate controls. All groups favored all three diagnostics.

| Training input | Closures wall / CPU reduction | Helpers wall / CPU reduction | Combined wall / CPU reduction | Combined wall reduction range | Duplicate wall offset |
| --- | ---: | ---: | ---: | ---: | ---: |
| esbuild | 19.27% / 18.95% | 9.55% / 9.32% | 28.53% / 28.55% | 25.54–31.69% | +1.09% |
| Axios | 24.65% / 24.55% | 8.92% / 9.06% | 31.95% / 31.67% | 29.16–38.55% | +0.52% |

No self-parse speedup was established. Use these profiles to identify common causes of repeated branches. Require a proof of the underlying condition before folding branches.

## BR–BV. Branch families and realm state across calls

BU classified the frozen BQ sites heuristically by nearby opcode, skipping trailing `eqz`, `local.tee` and `end`. The reference group included 1,784 sites such as `ref.test`, `ref.is_null` and `ref.eq`. The field group included 468 sites such as `struct.get`, `i32.and` and realm tests. The same unsafe forcing experiment matched both training ASTs after O4. All ten groups under the BQ protocol favored each variant. These reductions apply only to training.

| Training input | References wall / CPU | Fields wall / CPU | Combined wall / CPU | Combined wall reduction range | Duplicate wall offset |
| --- | ---: | ---: | ---: | ---: | ---: |
| esbuild | 12.02% / 12.07% | 4.60% / 4.61% | 20.96% / 20.68% | 17.07–22.20% | +0.05% |
| Axios | 14.14% / 14.46% | 6.56% / 6.62% | 24.26% / 24.11% | 18.89–27.47% | −0.29% |

BV implemented a cross-call proof in `realm-state.ts` that distinguishes Live (1 or 2) from Ready (2) and handles reentry and failure. Against AT, raw state loads fell from 1,273,837 to 1,265,587. After two O4 rounds without Flatten, state loads fell from 1,255,522 to 1,247,272, direct calls from 2,377,816 to 2,376,301 and operations from 173,560,087 to 173,525,572. Raw and optimized sizes were 3,069,221 and 2,849,854 bytes. Twenty tests passed. Both phases matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures.

Eight rotated groups gave median wall / thread CPU times of 8.550 / 8.551 ms for the concurrent AT control, 8.548 / 8.548 for BV and 3.225 / 3.229 for Stock V8. BV measured a paired 2.64202× V8 (2.588–2.721×), +0.165% wall / +0.152% CPU against control with three wins. Duplicate wall offsets were +0.492% and −0.797%. The comparison showed no reliable speedup.

## BX–BZ. Compact record factory proof

BX verifies all producers and canonical type identity to establish a compact record witness from the factory. Until the realm is ready, the factory falls back to the same ordinary constructor. Flags remain necessary because prototype writes need not materialize properties. Rejecting effectful factory arms reproduced byte-identical raw and mutation modules. All 38 tests, TS7 and inventory checks passed. Both phases matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures.

| AT → BX | Raw | Two O4 rounds without Flatten |
| --- | ---: | ---: |
| Module bytes | 3,069,793 → 3,067,748 | 2,850,812 → 2,847,202 |
| Executed operations | 209,412,842 → 208,745,060 | 173,560,087 → 172,232,968 |
| Realm state reads | 1,273,837 → 942,436 | 1,255,522 → 924,121 |

After optimization, `br_if` executions fell from 13,828,814 to 13,504,288 and direct calls from 2,377,816 to 2,376,301. Indirect calls (5,783) and allocations (121,380) held steady. Across 277 matched ARM64 TurboFan bodies, native code shrank by 8,236 bytes and static stack references fell by 267. Six grammar bodies accounted for 764 bytes and 61 references saved.

Eight rotated groups with 64 warmups and 24 blocks of two parses gave median wall / thread CPU times of 8.776 / 8.759 ms for AT, 8.825 / 8.791 for BV, 8.741 / 8.748 for BX and 3.357 / 3.364 for Stock V8. BX measured a paired 2.60464× V8 (2.538–2.640×), −1.642% / −1.435% against AT and −1.746% / −1.773% against BV. Wall control offsets were −0.455% and +0.668%.

Eight more groups of 40 blocks gave 9.518 / 9.519 ms for AT, 9.335 / 9.333 for BX and 3.580 / 3.584 for V8. BX measured a paired 2.61459× V8 (2.579–2.644×), −0.754% wall / −0.868% CPU against AT. Wall control offsets were +0.383% and −0.163%. BX beat AT on wall time in seven of eight groups in each run. The direction was consistent, though the size of the gain remains uncertain.

**BU interaction audit.** In the unsafe training diagnostic only, excess wall savings beyond the two individual effects were computed within each paired block as `(references + fields − combined − control) / control`. Median excess savings were 3.86 percentage points for esbuild (positive in ten of ten groups) and 2.62 for Axios (nine of ten).

## CA–CD. Local null checks and method receiver proofs

Optimized BX executed 5,601,486 `ref.is_null` checks, including 4,954,323 following `local.get` or `local.tee` at 1,205 reached sites. Per-activation shadow i32 locals tracked assignments, successful dereferences, casts and type tests, and previous null checks. Site counts were verified. The last marker identified 534,111 prior null checks of the same local without reassignment, 287,624 dereferences, 56,068 casts, 26,244 successful type tests and 70,739 aliases of known values. These dynamic observations identify opportunities but cannot prove static safety.

CD promotes `MethodReceiver` only when its type proof holds across calls. Unresolved views supply no assumptions. The 39 focused tests and TS7 passed. Before and after optimization, CD matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures. Raw / double-O4 builds without Flatten measured 3,067,587 / 2,846,934 bytes and executed 792,860 / 774,545 state loads and 208,296,476 / 171,634,664 operations. Optimized CD removed 149,576 state loads and 158,641 `br_if` executions relative to BX. Across 279 matched TurboFan bodies, native code shrank by 4,008 bytes and static stack references fell by 277.

Eight rotated groups of 24 blocks gave median wall / thread CPU times of 8.530 / 8.530 ms for AT, 8.367 / 8.367 for BX, 8.398 / 8.401 for CD and 3.235 / 3.239 for Stock V8. CD measured a paired 2.57966× V8 (2.552–2.643×). Against AT, wall time fell by 1.695% with wins in all eight groups and duplicate offsets of +0.801% and −0.138%. Against BX, wall time changed by +0.358% (−2.75% to +3.03%, three wins). No incremental speedup over BX was demonstrated. Test CD together with propagation of local value proofs.

## CE. Local reference proof propagation

After `carryRealmState`, CE propagates local reference proofs through copies and branches, weakens facts for locals written in loops and treats exception handling conservatively. Thirteen focused tests and TS7 passed. Compilation took 32.45 s under concurrent load. Raw / double-O4 builds without Flatten measured 3,067,467 / 2,846,580 bytes and executed 207,743,855 / 169,944,221 operations. Relative to optimized CD, CE removed 449,789 null checks and 36,769 type tests with unchanged calls and allocations. Across 278 matched native bodies, code grew by 4,844 bytes and static stack references rose by 290. Both phases matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures.

Eight groups of 24 blocks gave median wall / thread CPU times of 9.539 / 9.538 ms for AT, 9.261 / 9.262 for CD, 9.368 / 9.371 for CE and 3.597 / 3.603 for Stock V8. CE measured a paired 2.59919× V8, −2.121% wall against AT and +0.776% against CD.

Eight repeat groups of 40 blocks with duplicate CD and CE lanes gave 8.942 / 8.947 ms for CD, 8.947 / 8.952 for CE and 3.498 / 3.503 for V8. CE measured a paired 2.56520× V8 (2.524–2.642×), −0.259% wall / −0.133% CPU against CD, with five wins and control offsets of −0.462% and −0.085%. No incremental speedup over CD was established. Next, transfer proofs across calls from producers to consumers and measure the native code cost.

## CH–CL. Interprocedural proofs and call-site profiles

CH separately sampled ARM64 instructions for JavaScript and CE. Of 31,357 JavaScript samples, 20,663 mapped to instructions, including 2,570 stack loads and 1,522 stack stores. Of 34,810 Wasm samples, 33,580 mapped, including 3,013 stack loads and 5,575 stack stores. Coverage differs and these counts cannot establish causation.

CI propagates proofs through private direct calls, tail calls and returns, treating exposed targets and unvisited edges conservatively and limiting analysis to four runs per function. Nineteen focused tests, TS7 and the diff check passed. Raw compilation took 35.61 s under concurrent load. Raw / double-O4 builds without Flatten measured 3,067,407 / 2,846,580 bytes and executed 207,726,666 / 169,944,221 operations. Relative to CE, raw CI removed 11,459 null checks and 5,730 type tests. After optimization all counters matched CE. Only eight bytes differed, swapping operands of an `i32.and` executed 5,729 times. Both stages matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures.

Eight groups of 24 blocks gave median wall / thread CPU times of 8.846 / 8.840 ms for AT, 8.651 / 8.649 for CE, 8.693 / 8.682 for CI and 3.391 / 3.394 for Stock V8. CI measured a paired 2.60448× V8 (2.493–2.662×), +0.635% wall / +0.799% CPU against CE, with control offsets of +0.771% and −0.125%. No incremental speedup was demonstrated.

Separate instrumentation counted executions at sites with mixed outcomes overall but constant outcomes within a direct caller context. Categories overlap.

| Profile | Null tests | Type tests | Branches |
| --- | ---: | ---: | ---: |
| CJ, CI self-parse by direct caller site, other callers in bucket zero | 417,579 | 1,075,672 | 2,520,928 |
| CK, earlier double-O4 AG module, pooled warm esbuild and Axios with at least 32 visits per edge and site in each project | 545,744 | 1,471,300 | 3,365,230 |
| CL, restricted to direct `local.get` of parameters never reassigned | 43,253 | 1,103,863 | — |

Strict equality, literal equality and truthiness led the CL candidates. These observations guide prioritization only. Next, evaluate bounded call-site specialization using static facts or dominating type checks as proof.

## CM/CN. Direct call-site specialization coverage

An isolated analysis trial used CI’s argument proofs for each direct call site instead of intersecting facts across all callers. Function bodies stayed unchanged and two runs reproduced byte-identical raw Wasm. Of 312 functions with stronger input facts, 40 had at least one potential variant with fewer static tests.

The audit matched all 60,373 encoded direct and direct-tail call sites by caller, order and target. Of 1,418 sites with a predicted static reduction, 95 ran during the warm self-parse. They accounted for 111,079 of 4,125,366 calls (2.69%), led by targets 326 (25,707) and 314 (23,575). These counts measure affected calls only. They do not quantify eliminated checks or time saved. Reject indiscriminate cloning. Next, recover facts earlier at control-flow joins, descriptor reads and guarded direct-call boundaries.

## CO–CT. Label joins and scoped value proofs

CO captured 455 Prepared functions. CP intersects reference facts carried to Wasm label exits by `br`, `br_on_non_null` and fallthrough. For other paths such as `br_if`, it retains only the declared type guarantees. Raw CP measured 3,067,343 bytes and 207,722,112 operations, with 4,554 fewer null checks than CI. Two O4 rounds without Flatten produced 2,846,461 bytes with unchanged execution counts.

CQ matched 5,471,422 executions of reference tests sourced from locals at 2,167 CE sites. The breakdown was 5,186,848 first tests, 152,624 repeats of the same test, 11,732 aliases and 120,218 prior casts. CR traced the last source through local copies for the same total. Entry or default values accounted for 2,689,623 executions, descriptor payloads 1,247,130, other struct loads 242,573, array loads 444, calls 249,321, globals 62,437, block ends 886,716, casts 88,439 and other sources 4,739.

CS adds scoped Prepared proofs for immutable values, including aliases and guarded truth conditions. An offline native Boolean policy identified 513 additional constant outcomes and 1,218 additional direct Boolean unboxes. CT source cleanup reproduced byte-identical raw and mutation modules. CS measured 3,066,284 / 2,832,806 bytes and 207,708,360 / 169,939,117 operations before / after double O4. Optimized null checks fell from 5,151,697 in CI to 5,151,233 in CS and type tests from 5,523,556 to 5,522,628. Calls and allocations were unchanged. Across 272 matched native bodies, CS saved 25,012 bytes and 1,403 static stack references. The three scanner bodies retained their sizes and six grammar bodies saved only 40 bytes. CP and CS passed 22 and 25 focused tests respectively, plus TS7. Both phases of each build matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures.

Eight groups of 24 blocks gave median wall / thread CPU times of 8.501 / 8.486 ms for CI, 8.499 / 8.501 for CP, 8.463 / 8.463 for CS and 3.290 / 3.294 for Stock V8. CS measured a paired 2.58363× V8 (2.488–2.682×), −0.820% wall / −0.819% CPU against CI with six wins and −0.306% wall against CP. Duplicate offsets of −0.729% and −0.372% limit confidence in a timing gain. Of 17,670 CS profile samples, 3,630 fell exclusively in the scanner trio and 1,904 in the six grammar bodies. Next, trace value origins across call boundaries.

## CU–CZ. Value origins and descriptor read concentration

Separate instrumented copies of optimized `scopeCS` traced the last write through simple direct argument suffixes (CU), block transfers (CV), then direct returns and non-null branch operands (CW). All 2,165 sites matched the original counts for 5,470,494 executions of tests on locals. An estimated 2,403,400 traced back to descriptor payloads, up from 1,274,774 without branch and return tracking. Argument origins remained unknown in 986,925 cases. These markers were diagnostic only.

On the warm parse, independent counters on the original binary agreed exactly with CX/CY descriptor tracing. There were 3,784,688 payload reads, 507,606 value writes, 6,439 flag writes and 12,848 other metadata writes. Of the reads, 302,211 were the first in the measurement epoch or since a value or metadata change. The 2,686 descriptors with no observed post-construction writes during that parse accounted for 2,739,412 reads (72.38%).

The top 10, 32, 64 and 128 distinct descriptors accounted for 978,064, 1,745,885, 2,161,691 and 2,503,249 reads respectively. Leading individual cells were `options` (280,697), `locations` (149,892), `startLoc` (106,059) and `input` (85,217). Counts include helper accesses and establish neither immutability nor achievable savings. Next, evaluate shared specialization of configuration access chains across multiple calls with invalidation on relevant mutations.

## DA–DG. Nested receiver reads at the caller

DD and DF added a general caller fast path for nested receiver reads. It checks the current owner and flags and retains the original getter fallback. The final raw and mutation modules were byte-identical between revisions. Both phases matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four `observePrototype` failures.

| `scopeCS` → `nestedDD` | Raw | Two O4 rounds without Flatten |
| --- | ---: | ---: |
| Module bytes | 3,066,284 → 3,075,469 | 2,832,806 → 2,840,366 |
| Executed operations | 207,708,360 → 207,349,645 | 169,939,117 → 169,708,282 |
| Direct calls | 4,124,902 → 4,053,159 | 2,376,301 → 2,303,940 |

Optimized indirect calls held at 5,783. Nested helper calls fell from 83,537 to 11,175 and the cold chunk ran once. Across 270 matched warm TurboFan bodies, instruction bytes rose from 2,319,868 to 2,320,568 and static stack references fell from 111,246 to 111,185.

DD and DG swapped lane order across two runs of eight groups each, with duplicates, 64 warmups and 40 blocks of two samples per lane. Pooled median wall / thread CPU times were 8.564 / 8.562 ms for `scopeCS`, 8.468 / 8.452 for `nestedDD` and 3.296 / 3.300 for Stock V8. The candidate measured a paired 2.56276× V8 (2.52780–2.59330×). Wall time fell by 1.151% (−2.524% to +0.624%, faster in 13 of 16 groups) and thread CPU by 1.171%. Median duplicate offsets were −0.388% and −0.257%.

The separate DC/DE training diagnostic copied payloads once for 141 of 317 slots observed to be stable. Bypassing invalidation was unsafe. Both training ASTs matched. Across ten groups, wall / CPU changes were −1.08% / −1.04% for esbuild (wall range −4.31% to +3.57%) and −0.20% / −0.24% for Axios (−3.21% to +2.49%). No convincing benefit emerged. Next, prioritize branch chains across word scanning and grammar.

### DH. Distribution of the BU training effect

DH ranked source closures by total executions of training-constant sites across esbuild and Axios. It forced observed reference and field branch outcomes at 192 sites in the top three closures (314, 356 and 326), at the remaining 2,060 sites or at all sites. The combined variant reproduced BU byte for byte before and after O4. Both training ASTs matched. The diagnostic was unsafe, provided no semantic guarantee and never ran on the held-out self-parse. Keep it out of release builds.

| BU protocol, ten groups | Top three wall / thread CPU savings | Remainder | Combined | Duplicate wall offset |
| --- | ---: | ---: | ---: | ---: |
| esbuild | 3.88% / 3.79% | 17.77% / 17.76% | 20.66% / 20.72% | −0.23% |
| Axios | 4.29% / 4.14% | 19.44% / 19.48% | 23.27% / 23.26% | +0.01% |

Every group favored each diagnostic. Prioritize proofs shared across many callers and runtime helpers over scanner-only rewrites.

## DI–DS. Descriptor flags and compact record shapes

DI–DO counted 23,297,463 optimized DD `if` and `br_if` executions. Of these, 1,071,420 directly checked descriptor mask 136, with two taken branches in total and one outcome differing from its site's majority. Across all 1,088,608 uses of the mask, 17,190 results were nonzero. Separate shadow counters observed 6,424 changes, all in array pop. Across 449,899 checks of cells tagged by receiver view reads, no tagged cell changed that mask after tagging. This observation does not prove stability. The DK local field solver recorded 195 reuses, 137 sends and one entry. Raw and mutation modules remained byte-identical to DD.

DP uses the empty shape established at materialization as a live witness for inline keys of compact records. DS treats an immutable resolved field as non-null while keeping the miss parameter nullable. DQ lost all 545 view matches and raised raw direct calls to 5,923,697. DR produced an invalid call signature. DS corrected the signature and restored all matches. The 78 focused tests included folded #8102 instrumentation. Before and after two O4 rounds without Flatten, DP and DS matched 23 ASTs, 41,890 tokens including EOF and both API cases and passed 518 of 522 mutations with the same four `observePrototype` failures.

| Build | Raw / optimized bytes | Raw / optimized warm operations | Optimized `if` and `br_if` |
| --- | ---: | ---: | ---: |
| `nestedDD` | 3,075,469 / 2,840,366 | 207,349,645 / 169,708,282 | 23,297,463 |
| `shapeDP` | 3,071,159 / 2,836,706 | 206,289,519 / 168,648,092 | 23,085,425 |
| `jointDS` | 3,071,161 / 2,836,784 | 206,263,796 / 168,349,717 | 22,990,876 |

Across 270 matched warm TurboFan functions from DD to DS, instruction bytes fell from 2,317,612 to 2,301,236 and branches including calls from 154,525 to 152,330. Static stack references rose from 111,035 to 111,129. These counts do not measure spills. The top three functions accounted for 11.34%, 6.02% and 2.72% of 26,626 CPU samples.

Eight rotated groups used 64 warmups, 36 blocks of two samples per lane and duplicate DD and DS lanes. Median wall / thread CPU times were 9.295 / 9.253 ms for DD, 9.228 / 9.224 for DP, 9.265 / 9.242 for DS and 3.689 / 3.687 for Stock V8. Paired wall ratios were 2.55023×, 2.52534× and 2.54582× V8 respectively. Against DD, DP changed wall / CPU by −0.643% / −0.627% and DS by −0.306% / −0.400%. Duplicate wall offsets were −0.953% and +0.186%. The timing changes remained within noise.

## DT–EM. Wasm inlining budgets and cold-path profiles

DT used the same warm `jointDS` module in eight groups with 92 warmups and 28 blocks of two parses. Default V8 Wasm inlining gave a median 9.173 ms versus 3.605 ms for Stock V8 (paired 2.53263×). The wider budget was slower in every group. DU compared 273 common TurboFan bodies.

| V8 Wasm inlining | Wall / thread CPU change vs default | Native bytes | Static stack references |
| --- | ---: | ---: | ---: |
| Disabled | +8.869% / +8.881% | 1,801,596 | 85,030 |
| Default | — | 2,317,860 | 111,804 |
| Wide (maximum 2,000, factor 6, budget 20,000) | +3.740% / +3.586% | 3,516,188 | 166,525 |
| Small (maximum 120) | +0.671% / +0.548% | — | — |

DV–DY replaced 312,228 bytes of unobserved segments with `unreachable` in an unsafe training diagnostic. It must never ship or run on the held-out input. After two O4 rounds, both training ASTs matched. All ten groups favored the diagnostic. Wall / thread CPU savings were 19.70% / 20.28% on esbuild and 21.73% / 21.35% on Axios, with median duplicate wall offsets of +1.00% and +0.20% respectively. Across 276 shared bodies, native instruction bytes fell from 2,649,992 to 1,910,408 and static stack references from 133,910 to 83,265. DZ rejected a structural heuristic that would have moved a helper hit path exercised 19,703 and 34,829 times in the two measurements.

EB–EM profiled 30,019 `if` sites in 1,262 functions across cold and warm runs of both training inputs. At 1,656 sites one arm never ran while the other ran at least 32 times in every lane. Normalized code and callee checks followed by exact target fingerprinting matched 1,510 sites in 202 functions. After freezing the selection, counters on the held-out self-parse recorded 10,675 warm executions of the unexpected arm at 26 sites. Use profiles to prioritize cold paths and preserve their full semantics.

## EN/EP. Opt-in cold region outlining

The physical Prepared standalone backend accepts an optional `coldRegionProfile`. EO reproduced DS byte for byte without a new profile. EJ outlines closed arms. EN also handles terminal `return_call`. Both variants matched 23 ASTs, 41,890 tokens and both API cases before and after two O4 rounds without Flatten. Both passed 518 of 522 mutations with the same four `observePrototype` failures.

| Build | Raw / optimized helpers | Warm helper calls per parse | Raw / optimized bytes | Raw / optimized operations |
| --- | ---: | ---: | ---: | ---: |
| EJ | 44 / 22 | 0 | 3,067,565 / 2,825,892 | 206,263,796 / 168,355,845 |
| EN | 51 / 29 | 1 | 3,067,308 / 2,826,260 | 206,263,800 / 168,355,848 |

Across 269 common TurboFan bodies from DS to EN, instruction bytes fell from 2,299,276 to 2,219,012, static stack references from 110,956 to 107,235 and branches from 152,267 to 146,521. The three hottest bodies remained at 46,304 bytes. The 28 functions shrinking by over 10% accounted for 4,448 of 26,626 DS samples.

Eight rotated groups used 64 warmups and 36 blocks of two samples per lane. Eight more groups used 48 blocks and swapped the duplicate DS and EN lane positions. EJ ran in one lane. Times below are medians of the 16 group medians.

| Build | Wall / thread CPU (ms) | Paired wall vs V8 | Paired wall / CPU change vs DS | Wall wins vs DS |
| --- | ---: | ---: | ---: | ---: |
| DS | 9.261 / 9.176 | 2.55939× | — | — |
| EJ | 9.115 / 9.064 | 2.51403× | −1.415% / −1.423% | 14/16 |
| EN | 9.114 / 9.097 | 2.52901× | −1.499% / −1.480% | 15/16 |
| Stock V8 | 3.610 / 3.592 | 1.00000× | — | — |

EN’s paired wall change ranged from −2.851% to +1.094% against DS. Median duplicate offsets were −0.405% and +0.192%. EN differed from EJ by just +0.064% wall. Keep outlining opt-in. At 2.52901× V8, reaching sub-2× requires saving over 20.9% of wall time. Next, eliminate hot-path work through proven storage accesses and proofs shared across callers.

## EQ–FD. Native load samples and extra Binaryen passes

EQ weighted optimized EN blocks by execution count and recovered all 17,440,779 independently counted struct reads. Closures 314, 356 and 326 accounted for 5,859,875. ER/EU paired V8 `--prof` at 200 µs with same-process disassembly after a warmup marker. Wasm used 120 warmups and 1,300 measured parses, JavaScript 240 and 3,200. TurboFan instruction mapping covered 51,657 of 53,128 Wasm samples and 39,296 of 58,046 JavaScript samples. Stack load / store PCs accounted for 4,763 / 8,145 Wasm samples and 4,862 / 3,092 JavaScript samples.

EX isolated a load from `[x26, #1744]` in null tests, null values and nullable reads. A non-null read omitted the check. Of 8,243 Wasm samples at this root load, 7,356 had a following `cmp`. EZ identified 2,426 cases branching to two inferred trap stubs and 4,388 with other `b.eq` targets. PC counts cannot establish the time attributable to these checks.

After EN’s two O4 rounds, FB added Binaryen closed-world passes `gufa-optimizing`, `type-refining-gufa`, `global-refining`, `signature-refining`, `local-subtyping`, `optimize-casts` and `vacuum`. FC omitted both GUFA passes. Null checks stayed at 4,844,646. FB executed 33,844 fewer struct reads but 1,282,207 more global reads. Both diagnostics matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four `observePrototype` failures.

| FD, eight rotated groups | Bytes | Operations | Wall / thread CPU (ms) | Paired wall vs V8 | Wall / CPU change vs EN |
| --- | ---: | ---: | ---: | ---: | ---: |
| EN | 2,826,260 | 168,355,848 | 10.234 / 10.102 | 2.50969× | — |
| FB | 2,952,943 | 170,039,382 | 10.110 / 10.035 | 2.50249× | −0.390% / −0.426% |
| FC | 2,958,547 | 169,553,818 | 10.255 / 10.172 | 2.54584× | +0.897% / +1.210% |
| Stock V8 | — | — | 4.009 / 3.982 | 1.00000× | — |

Each group used 64 warmups and 36 blocks of two samples per lane. FB’s wall change ranged from −1.959% to +1.610%. Duplicate wall offsets were −0.179% and −0.792%. Keep both diagnostics out of defaults. Next, change the representation before lowering so the compiler can distinguish binding requirements from payload semantics.

**FF–FH.** On the warm held-out self-parse of optimized EN, FF counted all 4,844,646 `ref.is_null` checks. Separately, 1,352,320 `br_on_non_null` executions fell through 15,327 times. FG/FH matched adjacent receiver view field and descriptor payload reads, ignoring `local.tee`, and verified each fallthrough against the next counter offset after the branch in the same function. The 192 matched slots accounted for 1,197,820 branches and 11,028 fallthroughs. Of these, 178 slots with at most three misses each accounted for 1,153,436 branches and 181 misses. The remaining 14 accounted for 10,847 misses. Frequent hits do not prove stable values. Next, share validity checks for groups of live data slots across calls, invalidate on rebinding or an actual null payload and preserve the original point of binder invocation. Derive groups without benchmark-specific slot IDs.

## FI–FM. Binding validity across scanner entries

FK counted warm scanner entries on the training modules and held-out EN. Marking any null descriptor payload write or view slot store as invalidating gave the following revalidation counts, including the first entry. The final column is an unsafe diagnostic that excludes array pop by name and counts only non-null to null transitions plus view slot stores.

| Input | Scanner entries | Conservative revalidations | Unsafe estimate |
| --- | ---: | ---: | ---: |
| esbuild | 17,553 | 2,824 | 128 |
| Axios | 27,248 | 3,996 | 73 |
| Held-out self-parse | 41,890 | 5,795 | 78 |

FL added an epoch tag to descriptors in an instrumented WAT copy. A direct view field read followed by a non-null payload read tagged the cell. The self-parse produced 1,978,323 non-null results from 1,989,378 observed reads, tagging 189 distinct cells. None of 387,899 subsequent writes to tagged cells stored null, although 6,454 of 507,606 total payload writes stored null. The same probe found no null writes to tagged cells on esbuild (911,215 non-null reads, 196 cells, 189,162 tagged writes) or Axios (1,302,972 reads, 184 cells, 256,511 tagged writes).

FM passed 518 mutations with the same four `observePrototype` failures. The passing cases exercised 32,442 non-null reads and 3,799 tagged writes. As a positive control, 72 passing cases wrote null to a tagged cell. Test a shared guard for binding validity while continuing to load live values. Require exact identity, invalidate on slot replacement and relevant mutations, and preserve correctness across reentry and suspension. These counters establish no speedup.

## FN–FU. Training diagnostics for payload access and branch chains

The unsafe variants ran only on training inputs and never on the held-out self-parse. FO replaced 817 `br_on_non_null` instructions after `struct.get` with unconditional branches at sites that never fell through during training. In FP, paired wall / thread CPU savings after `dce` and `vacuum` were 0.22% / 0.42% on esbuild and 1.32% / 1.38% on Axios.

FQ mirrored payloads in the receiver view for 317 non-null descriptor slots and checked direct reads with `ref.eq`. Across 2,793,320 cold and warm accesses, 141 slots had at least 64 accesses per training input with no observed mismatch. FR read those fields directly, updating them only at binding, which is unsafe under mutation. All four variants went through the same WAT round trip, `dce` and `vacuum` and matched both training ASTs.

| FS wall / thread CPU savings | FO checks removed | Direct fields | Both | Duplicate control wall offset |
| --- | ---: | ---: | ---: | ---: |
| esbuild | 2.49% / 2.01% | 0.64% / 0.57% | 2.39% / 2.20% | −0.45% |
| Axios | 2.25% / 1.73% | 0.72% / 1.09% | 3.31% / 1.27% | −0.39% |

FS used ten rotated groups with 24 warmups and 28 timed second parses per lane split between inputs. The combination improved wall time in seven groups on each input. In FT, the combination saved 567,133 / 819,105 warm struct reads and 403,467 / 548,397 `br_on_non_null` executions on esbuild / Axios, while writes and calls rose by 5,342 / 5,078. These savings do not justify a dedicated payload mirror.

FU separately traced the original EN binary on the held-out self-parse. Of 12,699,933 `br_if` executions, 8,838,209 followed another `br_if` to the same label without an intervening control boundary. These included 4,514,318 with assignments and 2,858,304 involving dereferences or casts. Combining conditions requires proving that evaluating intervening operations early preserves effects and cannot introduce traps.

## FV/FW. Combining adjacent conditional branches

Local post-O4 copies of EN combined adjacent same-depth `br_if` conditions with `i32.or` only when the second operand was independent of the existing stack and used allowlisted pure, nontrapping operations. The simple variant merged 158 sites. Adding `ref.test` to the allowlist raised coverage to 229 sites. Both variants matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures.

| Build | Wasm bytes | Warm `br_if` | Top three TurboFan bytes / branch sites | Wall / thread CPU (ms) | Paired wall vs V8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| EN | 2,826,260 | 12,699,933 | 46,304 / 2,898 | 8.435 / 8.437 | 2.58480× |
| Simple | 2,826,102 | 11,748,523 | 46,688 / 2,924 | 8.553 / 8.555 | 2.59812× |
| Broad | 2,826,031 | 11,362,549 | 46,992 / 2,959 | 8.467 / 8.469 | 2.60727× |
| Stock V8 | — | — | — | 3.273 / 3.278 | 1.00000× |

Broad executed 85,086 more `ref.eq`, 2,432 more `ref.test` and 83,780 more `global.get` operations with unchanged struct reads. Eight rotated groups used 64 warmups and 36 blocks of two samples per lane. Paired wall / CPU regressions against EN were +1.799% / +1.982% for simple and +2.484% / +2.400% for broad. Both were slower on wall time in seven of eight groups. Duplicate wall offsets were −1.138% and −0.275%. Leave both variants disabled. Prioritize proving outcomes before lowering so the hot path can skip the work entirely.

## FX–FZ. Propagating immutable SSA facts

The audit reproduced EN’s raw bytes and inspected 455 functions before Prepared kind specialization. Of 4,568 ordinary-carrier tests, 2,299 used the closure receiver. After O4, repeated `ref.test` operations on the same immutable parameter exceeded one per invocation by 78,112 across 57 function, local and type combinations with a positive excess. Of these, 41,890 were in closure 314, `next` with `nextToken` fused into it. In the original Prepared IR, 314 calls 318 (`nextToken`). This count does not establish CPU savings.

FZ propagates immutable SSA type, truth and strict equality facts through CFG joins, exact return aliases and reaching writes to local slots. It discards backedge facts. Thirty focused tests, TS7 and the diff check passed. Only 13 static rewrites fired across two functions, including the test driver. Compilation took 39.79 s under concurrent load.

| EN → FZ | Raw | Two O4 rounds without Flatten |
| --- | ---: | ---: |
| Module bytes | 3,067,308 → 3,067,275 | 2,826,260 → 2,825,483 |
| Executed operations | 206,263,800 → 206,263,580 | 168,355,848 → 168,355,606 |
| Direct calls | 4,053,160 → 4,053,138 | 2,303,941 unchanged |

Both stages eliminated 44 reference type tests and 22 null checks. Optimized indirect calls (5,783), struct reads (17,440,779) and allocations (121,380) were unchanged. The warm TurboFan scanner trio remained at 46,304 bytes, 2,269 static stack references and 2,898 branches. Raw and optimized FZ matched all 23 ASTs, 41,890 tokens and both API cases. Both stages passed 518 of 522 mutations with the same four failures.

Eight rotated groups used 64 warmups and 40 blocks of two samples per lane. Median wall / thread CPU times were 9.474 / 9.377 ms for EN, 9.502 / 9.433 for FZ and 3.708 / 3.705 for Stock V8. FZ measured a paired 2.54043× V8 on wall time (2.49961–2.63882×) and 2.52734× on CPU. Against EN, wall time rose by 0.853% and CPU by 1.187%. FZ was faster in two of eight groups. Duplicate wall offsets were −0.712% and +0.874%. No speedup was demonstrated.

Of 22,054 warm FZ profile samples, 12.85% fell in `next` with fused `nextToken` (314) and 6.05% in the `checked_word` variant of `readWord` (356). Closure 326 is `finishToken`. An offline refinement for branches with a throw or early return on one arm found only eight additional tag probes in closure 33 and none in six hot methods (314, 326, 356, 158, 170 and 164). Defer that refinement and prioritize conditional field facts across property accesses and method calls.

Before kind specialization, 134 of 137 carry edges had no shared fields. Two carried paired reads of `start` and `startLoc`. One linked a write of `type` in `finishToken` to a read in `updateContext`. The `readPairKeys` path covers pairs only. Audit existing backend forwarding before adding a new mechanism.

## GA–GI. Cross-call forwarding and ordinary map access

Offline analysis of fresh regions for nested buffers found 772 guarded calls and 322 additional carry candidates. Only two candidates shared keys, with no new scanner overlap. The backend already runs `passReceiverWrittenValues` before guarded inlining. Absence of standalone `written_value` calls therefore cannot establish that forwarding was lost.

GF instrumented ordinary map `array.get` operations in EN’s held-out self-parse. The resident key was `keyword` for 79,553 reads across 56 maps at one index, `override` for 42,483 and `preserveSpace` for 42,485 across six maps each at one index, and `updateContext` for 41,887 across 57 maps at two indices. Collisions can expose a resident key other than the requested key. These observations cannot prove a stable slot.

GH selected 14 sites exclusively from training, requiring the same index and resident key with at least 100 hits each on esbuild and Axios. All post-O4 variants went through the same WAT round trip, `dce` and `vacuum` and matched both training ASTs. Ten rotated groups used 24 warmups and 28 timed second parses per lane split between projects.

| Training diagnostic | esbuild wall / CPU change | Axios wall / CPU change |
| --- | ---: | ---: |
| Constant slot with length mask, key identity and flag checks | −0.54% / −0.18% | −1.53% / −1.39% |
| Unsafe fixed slot without length mask | −3.18% / −2.98% | −1.09% / −1.00% |
| Unsafe fixed slot also omitting key and adjacent flag checks | −3.38% / −3.28% | −3.22% / −2.81% |

The last variant improved wall time in nine of ten groups on each input. Duplicate wall control offsets were +2.46% for esbuild and +0.24% for Axios. The masked variant removed 111,691 / 170,754 hint reads but no branches. The unchecked variant removed 216,976 / 332,560 `br_if` executions. Across the TurboFan scanner trio, code shrank from 47,800 to 47,592 bytes and branch sites from 2,975 to 2,967, with 2,349 static stack references unchanged. None of these diagnostics shipped or established a self-parse speedup. Next, share layout and access checks across operations while verifying the actual table, key and permissions and preserving the fallback.

### GJ. Table identity reuse by resident key

An offline LRU simulation over ordinary `array.get` events tracked table identity separately for each resident key. Each cell gives rounded coverage with one / four entries.

| Resident key | esbuild | Axios | Held-out EN |
| --- | ---: | ---: | ---: |
| `override` | 79% / 98% | 80% / 99% | 84% / 100% |
| `preserveSpace` | 78% / 98% | 80% / 99% | 84% / 100% |
| `updateContext` | 3% / 38% | 2% / 38% | 1% / 34% |
| `keyword` | 50% / 68% | 49% / 68% | 48% / 65% |

The simulation ignores invalidation, site boundaries and probe overhead. It establishes no speedup. Reject universal last-table caching. Investigate sharing one layout proof across multiple reads on the same receiver, tracking shape separately from identity and reloading live descriptor payloads.

**GK.** Consecutive probes of the same ordinary map, classified by resident key, included 17,551 / 27,247 / 41,889 `override` → `preserveSpace` pairs and 17,551 / 27,234 / 41,886 `keyword` → `updateContext` pairs on esbuild / Axios / held-out EN respectively. The first pair reflects the preflight order in `advance-ascii-prefix-body.ts` (`dispatchGuards`), which does not establish JavaScript getter order. `context-fields.ts` already reuses the table and mask for the second pair, and adjacency in a table trace alone cannot rule out intervening effects.

## GL–GU. Scanner fallback and AST memory

Warm FZ made 30,309 `findOwn` calls both raw and after O4, including 46 from fused `next` and none from `checked_word`. GM’s initial preflight trial reproduced the raw FZ bytes. The GS trace stopped at `__lookup_known_own`. A synthetic displaced hint forced an unnecessary scanner fallback, so the trial was replaced.

GN used Node 24.24.0 with 80 warmups followed by 240 unretained parses per run in V8 / FZ / FZ / V8 order. Summing GC start sizes minus end sizes and adding the net change in used heap gave estimated allocations of 4.91 MB for V8 and 8.62 MB for FZ per parse. GC duration per parse was 0.049–0.055 ms for V8 and 0.073–0.085 ms for FZ, with 25 and 32 scavenges per run respectively. GP retained case 22 ASTs in four increments of eight after five warmups, with two explicit collections per sample. Two runs gave 3.705 MB per retained JavaScript AST and 5.703 MB for FZ. The GQ in-memory heap snapshot subprocess exited with status 139 and yielded no evidence.

GR/GT used a WAT round-trip control of 5,703,263.75 bytes per retained AST. Separate diagnostic variants added 32 bytes of padding to each instance of one family at a time. Allocation counts came from a separate warm run of the original FZ module.

| Family | Additional bytes per retained AST | Estimated retained instances | Warm allocation operations |
| --- | ---: | ---: | ---: |
| Compact records (type 14) | 1,038,976 | 32,468 | 41,095 |
| Descriptors (type 6) | 403,296 | 12,603 | 26,084 |
| Flat strings | 617,248 | 19,289 | 28,065 |

GU found 10,582 JavaScript AST `name` fields with 963 distinct strings and 3,260 `operator` fields with 27 distinct strings. Allocation pressure merits investigation, but measured GC pauses alone cannot explain the timing gap.

## GV/GW. Reusing the checked cell

GV sends failed permission checks on exact live hints to the original miss path. Against FZ, raw Wasm grew by 56 bytes and executed 42,288 fewer operations. After optimization it grew by 52 bytes and executed 42,288 more operations. The matched ARM64 scanner trio grew from 46,304 to 46,320 bytes and from 2,898 to 2,900 branches. Static stack references held at 2,269.

GW keeps the existing resolver and uses `local.tee` to save the checked cell directly to its destination, removing one raw instruction per hit. Raw GW measured 3,067,225 bytes (−50) and executed 206,178,245 operations (−85,335). After two O4 rounds without Flatten, the held-out benchmark was byte-identical to FZ. The mutation binaries remained distinct. Both GV and GW matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures at both stages.

Eight rotated groups used 64 warmups and 40 blocks of two samples per lane. The combined FZ/GW control measured 9.170 / 9.140 ms median wall / thread CPU against 3.632 / 3.632 ms for Stock V8, paired 2.54229× wall (2.50119–2.56702×) and 2.52820× CPU. GV measured 9.265 / 9.242 ms, paired −0.361% wall (−1.267% to +1.242%) and −0.369% CPU against control. Duplicate offsets were −1.001% and +0.406%. No speedup was demonstrated. Discard GV and retain GW for simpler raw emission. These measurements apply only to local builds.

## GX–GZ. Training diagnostics for string reuse

All variants used the 3,781,757-byte GH round-trip control and the same ten-group training protocol. Every lane matched the exact esbuild and Axios ASTs. `asciiGY` used a table of 128 single-unit ASCII substrings. `wordsGY` used a 1,024-entry direct-mapped cache for scanner words of 1–32 code units, checking buffer identity, length and every UTF-16 code unit. `bothGY` added a separate dynamic substring cache to the word cache and omitted the ASCII table.

| Variant | Added bytes | esbuild wall / CPU change | Axios wall / CPU change | Warm type 4 `struct.new`, esbuild / Axios |
| --- | ---: | ---: | ---: | ---: |
| Control | — | — | — | 11,308 / 16,122 |
| `asciiGY` | 1,831 | −0.49% / −0.57% | −2.10% / −1.92% | 9,755 / 13,189 |
| `wordsGY` | 258 | −0.47% / −0.33% | +0.14% / +0.12% | 5,197 / 6,348 |
| `bothGY` | 507 | +2.75% / +2.83% | +0.91% / +1.01% | 2,592 / 2,127 |

For `bothGY`, wall changes ranged from −2.17% to +8.43% on esbuild and −10.30% to +5.68% on Axios. Duplicate wall offsets were +0.17% and −0.40% respectively. Against control, total Wasm operations rose from 105,832,802 to 107,474,645 on esbuild and from 131,651,471 to 134,023,924 on Axios. Corresponding `array.get_u` counts rose from 319,290 to 445,356 and from 506,857 to 685,313. Excluding helpers, the matched ARM64 scanner trio shrank from 47,800 to 46,920 bytes, 2,349 to 2,286 static stack references and 2,975 to 2,929 branches. No robust gain emerged. These training diagnostics establish no production or self-parse speedup.

## HA. Warm CPU sample attribution

Optimized FZ and `teeGW` were byte-identical. Each `warm-prof.mjs` run used 64 warmups and 300 profiled parses with a requested 150 µs sampling interval. `regionsHA.cjs` assigned each sample to the nearest matching stack frame by function name. Grammar counts include descendants and do not measure exclusive function cost.

| Nearest matching frame | Run 1 | Run 2 | Run 3 |
| --- | ---: | ---: | ---: |
| Scanner (314, 356, 326) | 8,653 | 5,625 | 5,804 |
| Grammar (158, 159, 170, 164, 166, 172, 165) | 9,716 | 6,212 | 6,370 |
| Regular expressions | 987 | 596 | 629 |
| `finishNodeAt` or `__try_construct_record_` | 894 | 510 | 525 |
| Other | 1,804 | 1,043 | 1,122 |
| Total | 22,054 | 13,986 | 14,450 |

Leaf names beginning with `js.object.` or `__` after the last colon accounted for 3,438 / 2,234 / 2,195 grammar samples and 1,252 / 772 / 785 scanner samples. A separate inclusive scanner count, which can overlap other regions, covered 41.24–42.22% of samples. At 2.54229× V8, halving that cost with all else fixed would yield 2.006–2.018× V8. This is a projection only. Prioritize shared caller–callee specialization across grammar and scanning. Keep the self-parse out of PGO training.

## HB–HE. Argument facts and direct constant specialization

HB logged 7,297 Prepared edges during a fresh compile and reproduced GW’s raw bytes. The `regionCompleteI` profile matched the pinned source digest. All 329 guarded site/target rows joined uniquely by caller, evaluated callee SSA identifier and target, totaling 551,080 training hits. Of these rows, 142 had a concrete argument (200,614 hits). Overlapping categories included undefined (89 rows, 101,951 hits), Boolean (47, 89,882), number (23, 18,941) and integer interval (12, 14,680). Three rows shared a field key (65,337 hits) and 26 had a continuation (50,421 hits). Of 128 forwarded argument slots, 14 had concrete facts on all observed incoming rows, nine on some and 105 on none. Profile coverage cannot prove those facts for other calls.

HD used training-only WAT variants of `trainDV-FJ` for closures with at least 1,000 direct calls per project. Clones retained the original arguments and initialized matching locals at entry for direct `i32.const` or `ref.null none` inputs. Wasm null is distinct from JavaScript undefined. Every lane ran the same Binaryen sequence (`local-cse`, `simplify-locals`, `precompute-propagate`, `optimize-instructions`, `dce`, `vacuum`, `remove-unused-module-elements`) and matched both training ASTs. Timings used the GY rotated groups.

| Variant | Bytes | esbuild wall / CPU change | Axios wall / CPU change |
| --- | ---: | ---: | ---: |
| Control | 3,750,162 | — | — |
| Patterns including i32 | 3,803,325 | +3.48% / +3.42% | +5.39% / +5.47% |
| Null only | 3,782,707 | +1.39% / +1.64% | +2.85% / +2.84% |
| Combined | 3,828,946 | +3.04% / +3.30% | +6.31% / +6.38% |

Combined wall changes ranged from −0.60% to +11.30% on esbuild and +3.25% to +13.08% on Axios. Duplicate wall offsets were +0.04% and −1.07%. HE counted 16 sites and 13 cloned bodies, ten executed per project with 20,698 / 33,030 warm invocations. Operations rose from 105,213,395 to 105,223,876 on esbuild and from 131,148,064 to 131,163,038 on Axios. Combined `if` and `br_if` counts fell by 9,635 / 16,322 but `ref.test` counts fell by only zero / two. Calls and struct reads were unchanged. Scanner 314 expanded from one 6,250-byte body to three of 6,245, 6,247 and 6,252 bytes. On esbuild its executed basic blocks covered 7,781 bytes (2,372 + 2,866 + 2,543), up from 3,145. Do not ship this cloning strategy. No self-parse result was obtained.

## HF–HI. Cost of duplicating hot bodies

HF repeated the HD groups with `--no-liftoff`. Combined specialization increased wall / thread CPU time by 2.21% / 2.24% on esbuild and 3.63% / 3.57% on Axios. Axios CPU time rose in all ten groups. Duplicate wall offsets were −1.72% and −0.81%.

| Scanner 314, ARM64 TurboFan, one body → sum of three | Instruction bytes | Static stack references | Branch sites including calls |
| --- | ---: | ---: | ---: |
| HG, `--no-liftoff` | 95,792 → 279,016 | 3,893 → 11,488 | 5,138 → 14,985 |
| HH, normal tiering over 90 alternating runs | 18,048 → 54,408 | 977 → 2,971 | 982 → 2,962 |

HI used the same ten rotated groups with default V8 settings and matched both training ASTs. Identical unspecialized copies at the same 16 sites produced 13 versions and a 3,829,183-byte module. Dynamic operations, calls, `if` plus `br_if`, struct reads and `ref.test` counts matched control, yet wall time rose in nine of ten groups on each input.

| Paired wall / thread CPU change vs control | esbuild | Axios |
| --- | ---: | ---: |
| Identical copies | +4.13% / +4.34% | +6.26% / +6.63% |
| Full specialization rerun | +1.18% / +1.28% | +5.07% / +4.45% |
| Exclude targets with multiple patterns | −0.56% / −0.53% | −2.76% / −2.52% |

Duplicate wall offsets were −0.44% and +0.42%. Restriction left eight sites, six clones and 3,781,979 bytes. Only 859 / 1,929 calls reached variants, saving 2,687 / 7,700 operations. Wall changes ranged from −7.09% to +14.00% on esbuild and −8.52% to +6.39% on Axios, leaving the gain inconclusive. Directly paired against restricted specialization, full specialization cost 4.97% / 6.07% more wall time, losing all ten Axios groups. Neither cache misses nor spills were measured. Require clear dynamic savings and favor short specialized regions around a shared large body. These training diagnostics establish no self-parse or release benefit.

## HJ–HQ. Short helper prefixes and V8 inlining

HJ counted 26,504 direct scanner calls and 4,843 grammar calls to `try-read-function-prototype-data` across warm esbuild and Axios runs. The hot key was `call`. HK–HN extracted short prefixes with early returns in post-O4 training WAT. On a miss, the prefix tail-called the original helper with its original arguments. Manual inspection of the selected guards found only reads before fallback and no replayed JavaScript effects. Selection required at least 500 entries in each of four cold and warm training runs and a prefix of at most 230 encoded bytes and 65% of the body.

All variants used GY’s WAT round trip and timing protocol and matched both training ASTs. Control size was 3,781,757 bytes. HO counted warm fallback tail calls.

| Prefix coverage | Helpers | Added bytes | esbuild wall / CPU change | Axios wall / CPU change | Fallbacks, esbuild / Axios |
| --- | ---: | ---: | ---: | ---: | ---: |
| 99% | 5 | 996 | −1.94% / −1.62% | +0.23% / +0.74% | 22 / 207 |
| 90% | 5 | 973 | −1.91% / −1.90% | −0.71% / −0.69% | 485 / 1,750 |
| 80% | 6 | 1,043 | −0.53% / −0.23% | −0.95% / −0.82% | 10,142 / 18,129 |

At 99% coverage, group wall changes ranged from −5.96% to +1.61% on esbuild and −5.84% to +4.38% on Axios. Duplicate wall offsets were −0.87% and −0.92%. HP compared control to the 99% variant under normal tiering. Across 279 matched TurboFan functions, instruction bytes fell from 2,651,716 to 2,644,152. The prototype probe shrank from 1,500 to 384 bytes. Scanner 314 remained at 18,032 bytes, 326 grew from 4,024 to 4,320 and 356 shrank from 25,744 to 24,192.

HQ counted unique caller and call ordinal pairs in `--trace-wasm-inlining`. Counts rose for `unbox_number` (0 → 15), `js_strict_eq` (2 → 8), `try-element-field-read` (0 → 5), `try-read-function-prototype-data` (0 → 4, including 356 and 326) and `initialized_record` in closure 222 (0 → 1). The trace confirms changed V8 decisions. Training timings showed no robust speedup. No variant shipped or ran on the held-out self-parse. Next, combine prefix exposure with elimination of redundant reads.

## HR–HT. Immutable reference identity across calls

The general `local-reference-facts` analysis propagates identity and constructor facts for immutable reference globals through locals, CFG joins, fields, direct arguments and returns. It folds `ref.eq` only for proven identity, preserves effects and traps and never assumes distinct globals hold distinct objects. All 11 direct source closure prototype read sites pass the same immutable `call` key. Thirty-three focused tests and TS7 passed.

The local Prepared build used existing profiles, held out Acorn 8.16.0 and ran on Node 24.24.0 with two O4 rounds omitting unsupported Flatten. Against GW, raw HR measured 3,067,030 bytes (−195) and 205,837,811 operations (−340,434), including 272,844 fewer `ref.test` and 53,317 fewer `ref.eq`. Optimized HR measured 2,825,459 bytes (−24) and 168,089,021 operations (−266,585). Each of `br_if`, `ref.eq`, `global.get`, `local.get` and the remaining opcode category fell by 53,317. Type checks, direct and indirect calls, allocations and struct reads were unchanged. The warm ARM64 prototype helper shrank from 1,500 to 1,420 instruction bytes. The scanner trio remained at 46,304 bytes. Both phases matched 23 ASTs, 41,890 tokens including EOF and both API cases and passed 518 of 522 mutations with the same four `observePrototype` failures.

HR and HT reversed initial lane order across two runs of eight groups each, with 64 warmups, 40 paired blocks of two samples per lane and duplicates on both sides. Median wall / thread CPU times across 16 groups were 9.361 / 9.343 ms for control, 9.300 / 9.272 for HR and 3.614 / 3.615 for Stock V8. HR measured a paired 2.53833× V8 wall (2.41061–2.64864×) and 2.52452× CPU. Against control, wall time changed by −1.251% (−2.167% to +1.574%, faster in 12 groups) and CPU by −1.341% (−2.193% to +1.676%, faster in 13). Median duplicate wall offsets were −0.019% and +0.004%, with individual group offsets up to 4.22%. Retain the reusable proof. The small timing signal has substantial spread and applies only to the local build. Of 15,472 updated CPU samples, HA’s nearest-frame attribution assigned 6,095 to scanning and 6,871 to grammar.

## HU–HW. Forwarding live local references

HU’s narrow post-O4 diagnostic found 981 repeated struct reads from the same local in straight-line code and one across a safe call. HV tracked 395,712 dynamic repeat reads of reference fields in raw HR. None had a saved local available for reuse.

HW forwards exact live locals and propagates simple stores. Compilation took 37,086 ms. All 38 focused tests, TS7 and the diff check passed. Raw and optimized modules measured 3,067,008 and 2,825,437 bytes, each 22 bytes smaller than HR. Only `realm_regexp_replace`, `ordinary_object_findOwn` and `bigint-from-string` changed. Warm dynamic counters matched HR at both stages, including 168,089,021 optimized operations. Native code sizes and branch counts held steady for the scanner trio, six grammar bodies, `finishNodeAt` and record construction. Both stages matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four `observePrototype` failures.

Eight rotated groups used 64 warmups, 40 blocks of two samples per lane and duplicate controls. Median wall / thread CPU times were 10.254 / 10.115 ms for HR, 10.142 / 9.936 for HW and 3.857 / 3.827 for Stock V8. HW measured a paired 2.61666× V8 wall (2.43831–2.65882×) and 2.60001× CPU. Against HR, wall time changed by −0.388% (−1.994% to +1.444%) and CPU by −0.541% (−1.771% to +1.264%), each faster in six groups. Duplicate wall offsets were +0.103% and +0.514%, with group deviations up to 3.94%. This local experiment established no speedup. Next, eliminate repeated guarded work across scanner and grammar regions before lowering.

## HX–IB. Field overlap beyond immediate call boundaries

Recompiling an HW snapshot with diagnostic logging reproduced the raw Wasm byte for byte. All 329 guarded caller, value and target triples matched the training profile, totaling 551,080 training hits. Immediate transfers shared a key on 65,337 hits across 44,803 writes of `type` into `updateContext` and two grammar read pairs for `start` and `startLoc` with 10,267 hits each. Retaining literal and SSA identity across blocks left the logged edges unchanged.

Searching later callee regions along CFG paths for the first matching key on the same receiver found 44,801 `next` → `nextToken` hits where the match was a `start` write, 11,813 later `start` reads behind `global.get` and `if.stmt`, and 3,103 calls with `start` and `startLoc` behind a closure call. These are profile-weighted candidates without a correctness proof. An independent scan of nested arms changed transfer analysis at 31 sites (34,213 hits), adding only one pair (1,338 hits). Raw Wasm remained identical. No new timing was collected.

HW’s nearest-frame attribution assigned 6,932 of 17,404 samples to scanning and 7,661 to grammar. Holding other costs fixed, reaching sub-2× from 2.61666× V8 requires reducing the combined cost of these regions by more than 28%. Prioritize sharing layout and access proofs and typed state across calls even when adjacent operations use different keys.

**IC–ID.** Grouping HZ target regions with at least two accesses to the exact entry receiver and weighting each region by incoming profile hits yielded 402,754 weighted regions and 1,305,998 accesses. Distinct keys summed per region accounted for 1,282,227 (98.18%). This static estimate includes untaken branches and cannot measure executed work. Of 125,976 hits with both earlier accesses and a nonempty prefix, 60,639 shared no key. The `pos` read, `start` write and `options` read sequence carried weight 44,801, the four copies in `next` followed by `nextToken` carried 44,668, and the `pos` read, `end` write and `options` read sequence carried 23,771. Prioritize grouped access checks across distinct fields. First verify incremental coverage against `bound-groups` handling of copy and replace operations and the existing `start`, `options` and `locations` checks in `advance-ascii-prefix-body` dispatch.

**IE–IG.** A byte-identical HW recompile logged 399 slots and five existing proof markers. Raw and O4 held-out runs each recorded 134,649 marker reads across dispatch (slot 381, 41,891), four copies (382, 41,890), grouped store (396, 41,891), shared scanner pair (397, 4,378) and lookahead (398, 4,599). Each marker saw 35 whole-view clears across objects and one other store. Only five stores outside clears give little reason to target repeated construction of these proofs. In IC’s nearest-frame analysis, leaf names shared by grammar and scanning accounted for 2,449 of 17,404 samples (2,215 of 15,472 in HR). Even removing their entire estimated cost would fall short of sub-2× from 2.61666× V8. Prioritize eliminating whole sequences in callers, including value movement and fallback code. No new timing was collected.

## IH–IS. Profile-guided Wasm branch hints

IH/II used experimental branch hinting on Node 24.24 for training only. Requiring at least 32 visits per cold and warm run of both esbuild and Axios and at least 95% directional agreement saved 14.52% and 14.75% paired wall time respectively. Reversing unanimous hints cost 8.13% and 9.50%. IJ recompiled both training cases with the HW snapshot. Only cases 0 and 1 ran during profiling.

After two O4 rounds without Flatten, the tool inserted the standard `metadata.code.branch_hint` section before the code section. IL matched function names and whole opcode sequences. IP also selected the longest matching local opcode window (64, 32, 16 or 8 instructions on each side), requiring the same name and unanimous direction among matches. Reproduce locally with `node --import tsx tests/dogfood/wasmgc-cold-if.ts --branch-hints TRAIN EVAL OUT`. The CLI and API reproduced IP byte for byte and left the existing cold profile unchanged. All 11 tool tests, TS7 and the diff check passed. Raw HW remained 3,067,008 bytes. The executable Wasm code bytes stayed identical, preserving the prior 168,089,021 dynamic operations without adding runtime guards. All three optimized modules matched 23 ASTs, 41,890 tokens including EOF and both API cases and passed 518 of 522 mutations with the same four `observePrototype` failures.

Held-out measurements used ARM64 Node 26.15.1 with V8 14.6.202.34-node.59, default branch hinting and no flags. IN measured IL at −12.340% wall and −12.392% thread CPU against HW, faster in all eight groups. IQ’s unbalanced 40-block run was discarded. IR used eight groups, 64 warmups and 48 rotating and reversing blocks of two samples per lane, with duplicate HW and IP lanes.

| IR variant | Hints / functions | Optimized bytes | Median wall / thread CPU (ms) | Paired wall vs V8 |
| --- | ---: | ---: | ---: | ---: |
| HW | — | 2,825,437 | 8.752 / 8.694 | 2.36997× |
| IL | 2,133 / 192 | 2,833,979 | 7.599 / 7.582 | 2.07214× |
| IP | 2,948 / 226 | 2,837,268 | 7.463 / 7.426 | 2.03272× |
| Stock V8 | — | — | 3.694 / 3.693 | 1.00000× |

IP measured 1.89251–2.11657× V8 across groups and a paired 2.02542× on CPU. IP improved wall / CPU by 14.663% / 14.723% against HW and 2.179% / 2.231% against IL, winning all eight groups in both comparisons. Wall changes against HW ranged from −15.935% to −13.642%. Duplicate offsets were −0.358% and −0.654%. The paired result remains above 2× and applies only to the local build.

IS matched 271 TurboFan bodies from HW to IP. Native code grew from 2,166,732 to 2,175,568 bytes and static stack references from 117,691 to 119,201. Branch sites fell from 141,633 to 141,123. Nearest-frame attribution assigned 4,945 of 11,648 IP samples to grammar and 4,895 to scanning.

## IT–IU. Branch hint thresholds on training inputs

On Node 26, `trainIJ` produced 3,306 hints at 95% agreement, 3,441 at 85% and 3,565 at 70%. All three variants matched both training ASTs. Ten rotated groups used 24 warmups and 28 timed second parses split between projects. Ten repeat groups rotated startup, reversed direction and used 32 warmups and 40 measured parses.

Against 95%, the 85% threshold saved a paired median 3.63% / 3.46% wall time on esbuild / Axios initially and 2.08% / 0.71% on repeat. Duplicate 95% control wall offsets were +2.65% / +3.95% initially and −0.62% / +1.12% on repeat. The 70% threshold increased Axios thread CPU by 1.50% and 1.89% respectively. Keep 95% given the control variation and smaller repeat effects. The self-parse was neither timed nor used to tune thresholds.

## IV–JB. Integrating branch profiles and isolating the effect of outlining

Both asynchronous compiler options paths and the standalone `compilePreparedBenchmark` wrapper pass the optional `wasmBranchProfile` to `optimizeBinaryAsync`, which applies hints after the last validated optimizer pass. The required Prepared pipeline retains `optimize: false`. Generate the profile offline with `node --import tsx tests/dogfood/wasmgc-cold-if.ts --branch-profile TRAIN.wasm PROFILE.json`. Training used only cases 0 and 1, excluding the self-parse. The 1,833,117-byte trainingIJ JSON stays outside the runtime. IZ’s fresh integrated compile took 45.145 s. Raw and all profiled and unprofiled comparisons reproduced their reference bytes. Both level-4 rounds omitted unsupported Flatten with a warning.

IX ran on Node 26 without flags. Eight groups used 64 warmups and 42 blocks of two samples per lane across seven lanes, duplicating the outlined control and combined build.

| Outlining | Branch hints | Median wall / thread CPU (ms) | Paired wall vs V8 |
| --- | --- | ---: | ---: |
| Off | Off | 9.458 / 9.308 | 2.44602× |
| On | Off | 9.447 / 9.365 | 2.44487× |
| Off | On | 8.000 / 7.894 | 2.07441× (1.91267–2.20725×) |
| On | On | 8.116 / 8.037 | 2.09327× (1.94538–2.22736×) |
| Stock V8 | — | 3.922 / 3.906 | 1.00000× |

Hints saved 15.286% wall / 15.440% CPU without outlining and 14.750% / 15.030% with outlining, improving all eight groups in both comparisons. Adding outlining to hints changed wall / CPU by +0.603% / +0.243%. Duplicate wall offsets were +0.822% and −0.627%. Keep outlining optional. It reduced native instruction bytes across 272 matched TurboFan bodies from 2,220,768 to 2,140,940 and across six grammar bodies from 108,932 to 104,336 while adding 6,131 warm optimized Wasm operations.

Without outlining, the raw module measured 3,070,861 bytes, optimized 2,835,961 and optimized with 3,131 hints 2,848,535. Both optimized variants matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures. JA counted 22,937,471 held-out `if` and `br_if` executions after training. With outlining, 17,593,509 were hinted and 17,562,416 agreed. Without outlining, 17,834,346 were hinted and 17,802,955 agreed. JB identified 125 training hints potentially lost through generated helper renumbering.

## JC–JE. Additional helper matches and pooled branch hint results

JC matched renamed helpers by normalizing the first generated number and requiring a unique family match with identical opcodes. This added 121 hints (3,069 total, 2,837,802 bytes), covering 845,769 additional branch executions with only six opposite outcomes. The variant matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures. Across eight JD groups of 48 blocks, wall time changed by +0.328% (−1.235% to +1.473%, faster in two groups) and CPU by +0.280%. The fallback was not integrated.

JE pooled 24 balanced groups from IR, IX and JD by binary and Acorn hashes on stock Node 26.15.1 without flags. Duplicate lanes were averaged within each block before taking group medians and then the median across groups. Median wall / thread CPU times were 9.115 / 9.028 ms for the outlined control, 7.758 / 7.684 for the same build with the integrated profile and 3.705 / 3.683 for Stock V8. The profiled build measured a paired 2.09867× V8 wall (1.89251–2.22736×, nine groups below 2×) and 2.09101× CPU. It beat control in all 24 groups, with −14.784% wall (−16.832% to −13.451%) and −15.030% CPU. The pooled result remains above 2×. Avoid tuning solely for higher hint counts.

**JF/JG.** Separate Node 26 diagnostics with `--prof --print-wasm-code` used 90 warmups and 450 parses each. TurboFan mapping covered 14,746 of 15,751 samples for the plain build and 12,554 of 13,543 for the profiled build. Of 6,102 non-stack load samples and 2,441 stack access samples in the profiled build, 2,565 and 305 respectively landed immediately after a conditional branch in static instruction order. The checked word scanner’s `str` at +0x448, directly after a `tbnz` loop backedge, received 129 samples. Sampled PCs cannot identify the cause of a stall. Next, test data dependencies and branch structure together on representative training loops.

## JH–JJ. Scanner loop training comparison

Isolated scanner variants used Node 26, the same 95% branch profile and O4 without unsupported Flatten. All variants matched the exact esbuild and Axios training ASTs. Each of ten rotated groups used 32 warmups and 40 measured second parses alternating projects, with duplicate `currentIT` controls. JH and JI tested two or four UTF-16 code units together using bounded reads, a masked index and an ASCII guard. On failure, the original scalar scan resumed at the same position. JJ removed the paired prefix and retained the scalar loop with its classification table.

| Median paired wall / thread CPU change | esbuild | Axios |
| --- | ---: | ---: |
| JH, two units | −3.27% / −2.80% | +0.70% / +1.48% |
| JI, four units | −1.11% / −0.97% | −4.48% / −3.54% |
| JJ, scalar | −4.57% / −3.38% | −3.72% / −3.19% |
| Duplicate control offset | +0.74% / +0.67% | +0.46% / +0.34% |

JJ improved wall time in nine of ten groups on esbuild and eight on Axios. Select JJ for independent evaluation only. These training results establish no held-out speedup.

## JK/JL. Independent scalar scan evaluation and pooled results

JK evaluated JJ’s scalar loop without the paired prefix on the held-out self-parse under Node 26. Compilation took 36.04 s and produced 3,066,786 bytes raw and 2,837,050 after O4 with unsupported Flatten skipped. All 23 ASTs, 41,890 tokens including EOF and both API cases matched. The rejected candidate had no separate mutation run.

Eight balanced groups used 64 warmups and 48 blocks of two parses per lane. Median wall / thread CPU times were 7.611 / 7.578 ms for the hinted baseline, 7.689 / 7.642 for scalar and 3.596 / 3.590 for Stock V8. Scalar changed paired wall time by +0.601% (−1.091% to +1.296%, faster in three groups) and CPU by +0.489%. Duplicate wall offsets were −0.548% and +0.227%. The training advantage did not reproduce. Do not integrate JJ.

JL pooled IR, IX, JD and JK by hash using JE’s method. Across 32 groups, median wall / thread CPU times were 8.957 / 8.893 ms for the original outlined control, 7.646 / 7.597 for integrated branch hints and 3.673 / 3.663 for Stock V8. Hints measured a paired 2.12189× V8 wall (1.89251–2.22736×, ten groups below 2×) and 2.11708× CPU. They improved wall time by 14.784% and CPU by 14.900% against control, winning all 32 groups. Next, instrument repeated layout validation from token dispatch through scanning and token completion, including callback boundaries. Measure the cost of sharing proofs and the dynamic work that remains before specializing this region.

**JM.** JF’s profiled native PC samples attributed 1,795 hits to `314__bits__views__predicate_subject`, 1,072 to `356__views__checked_word` and 399 to `326__views`. Together they accounted for 3,266 of 12,554 mapped samples (13,543 total), comprising 1,720 loads, 443 stack accesses, 657 ALU operations, 399 branches and 47 stores. At JL’s paired 2.12189× V8, sub-2× requires cutting total wall time by more than 5.74%. If mapped sample shares approximate wall time and all other costs stay fixed, this requires cutting the checked word body’s cost alone by over 67% or the three bodies’ combined cost by over 22% (over 23.8% when unmapped samples remain in the denominator). These estimates cannot diagnose stalls. Given IE–IG, prioritize how callers and callees consume proofs, access fields and cross fallback boundaries. Defer further work on marker construction.

## JN–JR. Repeated scanner reads within a token

JN reused optimized HW block counters for code identical to `plainIZ`. JO/JP separately traced actual `$6` descriptor identity and all value and flag stores in a WAT copy. The 41,890 entries to fused 314 defined measurement epochs. Reads were counted only in 314, checked word 356 and 326. Warm `parseSelf` returned 422.

The three bodies read 1,052,896, 191,206 and 195,891 payloads respectively (1,439,993 total). Within epochs, 42,280 reads repeated in the same body, 104,651 repeated across bodies and 42,273 followed stores. Of 614,944 flag reads, 42,893 repeated across bodies. The 126,052 `options` reads included 42,271 same-body and 41,890 cross-body repeats. Repeated `locations` flag and value checks totaled 41,889 (16,183 in 356 and 25,706 in 326). Of 42,272 `pos` reads after writes, 11,380 occurred in 326 after writes outside the trio. These observations cannot prove safe reuse.

JQ removed two 71-line WAT guards for the second `options` and `locations` check, unconditionally assuming stability despite possible mutations. JR used Node 26, eight groups, 64 warmups and 56 rotating paired blocks. Both variants underwent a WAT round trip from O4. The full warm self-parse checked only the return sentinel. Hint coverage differed (2,871 control versus 2,853 simplified). Median wall / thread CPU times were 8.414 / 8.250 ms for hinted control and 8.457 / 8.281 for hinted JQ, paired +0.060% / −0.096%, with four wall wins and duplicate wall offsets of +0.025% and +0.330%. Without hints the paired change was −0.527% / −0.528% (wall range −3.632% to +4.800%). No convincing benefit emerged. Exclude this unsafe diagnostic from production and pooled ratios. Next, evaluate whole-program branch simplification with matched hints.

## JS–JU. Branch simplification with matched hints

These unsafe Node 26 diagnostics ran only on esbuild and Axios, never on the held-out self-parse. Starting from the same O4 `trainIJ` module, JS inserted a drop and a constant for conditions with a single observed direction across cold and warm runs of both projects, at least 32 visits in each run and consistent outcomes during AST replay. All 3,306 hints were reassigned by exact branch ordinal. Every lane matched both training ASTs. Each of ten groups used 32 warmups and 40 measured second parses alternating projects.

| Forced branch subset | Sites | esbuild paired median wall / CPU savings | Axios paired median wall / CPU savings |
| --- | ---: | ---: | ---: |
| JS, closure labels | 2,187 | 13.46% / 12.57% | 14.19% / 14.34% |
| JS, remaining sites | 783 | 9.32% / 8.15% | 11.45% / 8.65% |
| JS, all | 2,970 | 22.67% / 21.56% | 17.89% / 17.94% |
| JT/JU, `ref.test`, `ref.is_null` or `ref.eq` | 1,679 | 4.12% / 4.47% | 9.17% / 8.79% |
| JT/JU, `i32.and`, `struct.get` or nearby global 5 and constant 2 | 519 | 6.60% / 6.14% | 9.78% / 10.84% |
| JT/JU, union | 2,195 | 11.96% / 12.16% | 14.98% / 16.30% |

JS with all sites and the JT/JU union each improved wall time in nine groups for esbuild and ten for Axios. Duplicate wall offsets were −1.14% / +0.67% for JS and −2.05% / +0.91% for JT/JU. Union wall changes ranged from −22.75% to +0.53% on esbuild and −21.39% to −8.86% on Axios. JT/JU used a coarse classification skipping trailing `eqz`, `tee` and `end`. Categories overlap and effects include downstream native simplification. These results establish no compiler speedup. Next, test retaining mutable field proofs across direct calls with proven disjoint effects in the general optimizer.

## JV/JW. Mutable field proofs across direct calls

The general `local-reference-facts` pass computes which struct field ordinals a function may write, propagating summaries backward along direct call edges to a fixed point, including tail calls and recursion. It assumes no disjointness by type or receiver. Unknown effects from indirect calls or summaries exceeding 32 distinct ordinals invalidate all mutable facts. Modules with imports skip the pass. Loop and exception handling retain their conservative rules. All 32 focused tests, TS7 and the diff check passed. The full raw Acorn build took 40.60 s for JV and 39.90 s for the JW diagnostic recompile. Both reproduced `integratedIZ` byte for byte.

| JW static emission traversal | Direct call visits | Mutable facts in scope | Facts retained | Subsequent cross-call field matches |
| --- | ---: | ---: | ---: | ---: |
| No struct writes | 28,488 | 200 | 200 | 21 |
| Bounded writes | 3,637 | 328 | 154 | 4 |
| Unknown writes | 20,017 | 5,283 | 0 | 0 |

These counts describe compiler traversal, not runtime frequency. Of 315 matched field loads overall, only six could reuse an existing local. None of the six crossed a call. Next, test allocating a fresh local to cache an earlier `struct.get` only when a repeat is found.

## JX–KD. Deferred local storage for repeated field loads

JX first reuses an existing local. When a repeated field load has a dominating producer still available for rewriting, the pass can allocate a typed nullable scratch local, capped at 16 new locals per function. It preserves effects and receiver traps. All 34 focused tests, TS7 and the diff check passed. Raw JX compiled in 37.12 s to 3,066,535 bytes. The final KB compile took 40.40 s and reproduced those bytes. O4 without Flatten produced 2,824,867 bytes unhinted and 2,836,580 with hints. Raw and hinted O4 matched 23 ASTs, 41,890 tokens including EOF and both API cases and passed 518 of 522 mutations with the same four `observePrototype` failures.

Raw execution used 206,097,577 operations and saved 128,098 struct reads. Optimized execution used 168,257,201 operations (+168,180), 17,378,456 struct reads (−62,323), 2,303,940 direct calls (−1), 5,783 indirect calls and 121,380 allocations. Type tests and casts were unchanged. KD counted 230,366 additional `local.tee` executions and 14 fewer `local.set` executions. `__test_literal_field` saved 61,172 reads at the cost of 135,828 additional tees. `__get_with_property_read_base` and `try-element-field-read` added 55,675 and 30,661 tees respectively without saving any dynamic reads. Across 266 common warm TurboFan bodies, KC measured instruction bytes rising from 2,172,116 to 2,173,716, static stack references from 119,018 to 119,099 and branches from 140,924 to 141,018. All three metrics held steady in the scanner trio.

KA used eight balanced groups with 64 warmups and 48 two-parse blocks per lane. Median wall / thread CPU times were 7.169 / 7.143 ms for the previous hinted build, 7.212 / 7.165 for JX, 8.423 / 8.382 for the previous plain build and 3.383 / 3.386 for Stock V8. JX measured a paired 2.11846× V8 wall (2.08418–2.13698×) and 2.10952× CPU. Against the hinted control, wall time changed by +0.137% (−0.910% to +0.708%, one win) and CPU by +0.267%. Duplicate wall offsets were +0.142% and +0.998%. No gain was demonstrated. Next, use training frequencies to weigh the cost of saving frequently produced values against infrequent reuse. Prioritize eliminating entire guards across multiple fields.

**KE.** Recompiling the training corpus with final KB code matched both esbuild and Axios ASTs after O4 without Flatten. Against `trainIJ`, warm second parses saved 32,658 / 48,552 struct reads and added 150,766 / 185,505 `local.tee` executions on esbuild / Axios respectively. `__test_literal_field` saved 31,016 / 46,064 reads with 61,554 / 89,679 additional tees. `__get_with_property_read_base` added 42,463 / 57,403 tees and `try-element-field-read` added 41,247 / 27,710 without saving any struct reads on either project. The training traces expose the mismatch between production and reuse frequency. Next, link producer and consumer sites in raw code and require consistent warm reuse across both projects before allocating speculative scratch locals. Preserve existing-local reuse and proof logic. Keep the self-parse out of tuning.

**KF–KH.** The unoptimized `trainIJ` and `trainKE` modules shared 2,346 matched functions. KH supersedes KG by excluding tuple locals named `$scratch` synthesized by `wasm-dis` from ordinal mapping. All 105 new locals across 53 functions had one static write and at least one static read.

| Warm training subset | Locals | esbuild writes / reads | Axios writes / reads |
| --- | ---: | ---: | ---: |
| All new locals | 105 | 192,398 / 58,804 | 250,111 / 90,715 |
| No reads on either project, written on at least one | 23 | 88,229 / 0 | 95,021 / 0 |
| Reads on both projects | 34 | 103,875 / 58,510 | 154,925 / 90,220 |
| Positive reads at least equal to writes on both projects | 20 | 41,072 / 41,909 | 64,425 / 66,831 |

Of 68 locals with no dynamic reads on either project, 23 received writes. The final row is a subset of the preceding row. Validate candidate reuse policies on training trials and keep the self-parse out of tuning.

## KI–KM. Selecting scratch locals on training builds

Training-only snapshots selected proven scratch opportunities using function and local ordinals recorded on the exact same build. Never transfer these ordinals to another module. KI selected 34 locals read on both projects. KJ selected 20 with positive reads at least equal to writes on both. Unrestricted selection used all 105. All variants matched exact esbuild and Axios ASTs. Hinted O4 sizes were 3,524,220 bytes for KI, 3,524,361 for KJ, 3,523,853 unrestricted and 3,524,455 without scratch. In KL’s warm O4 counts, KI saved 32,365 / 48,552 struct reads on esbuild / Axios for 62,255 / 90,499 additional tees. KJ saved 955 / 2,457 reads for 248 / 629 additional tees.

KK and KM each used ten Node 26 groups under the JU protocol with duplicate no-scratch controls. KM reversed candidate positions and shifted execution order. Each cell reports KK then KM.

| Paired change | esbuild | Axios |
| --- | ---: | ---: |
| KI wall | −3.78%, −1.57% | −1.99%, −1.79% |
| KI thread CPU | −3.53%, −1.61% | −3.28%, −1.76% |
| KJ wall | +0.70%, +0.04% | −7.50%, −3.38% |
| Unrestricted wall | −1.33%, −0.13% | −1.89%, +0.63% |
| Duplicate control wall offset | −0.30%, +0.42% | +0.63%, −0.24% |

KI improved wall time in 17 of 20 esbuild groups and 16 of 20 Axios groups. Next, transfer KI’s selection policy through stable unique identities, rejecting ambiguous matches before evaluating the held-out self-parse. These diagnostics left the measured production path unchanged.

**KN.** Between `trainKE` and held-out `effectsJX`, matching functions by a unique `inspectWasmCode` name in both modules and identical opcode sequences covered 88 of 105 raw scratch locals. KI would retain 30 with 89,411 summed warm training reads and omit 58 accounting for 183,706 of the omitted group’s 183,709 warm training writes. The other 17 lacked a unique name match. No held-out frequencies informed selection. Verify correspondence of the actual producer and consumer sites before transferring the policy. Never transfer local indices between builds. Keep unrestricted behavior at unresolved sites.

## KO–KS. Independent evaluation of selective scratch reuse

KP verified identical positions of each `local.tee` and all its reads within uniquely matched opcode sequences. Temporary selection for these matched builds omitted 58 of 105 caches and retained 47, including 17 unresolved sites left unchanged. Production uses no transferred ordinals. KR confirmed both O4 rounds without Flatten. The raw module measured 3,066,728 bytes and the hinted output 2,836,947 bytes. All 23 ASTs, 41,890 tokens and both API cases matched. No separate mutation suite ran on this rejected policy.

Eight balanced Node 26 groups used 64 warmups and 48 two-parse blocks per lane. Median wall / thread CPU times were 6.802 / 6.792 ms for the earlier hinted control, 6.815 / 6.805 for unrestricted JX, 6.848 / 6.811 for selective reuse and 3.230 / 3.234 for Stock V8. Selective reuse measured a paired 2.11566× V8 wall (1.92353–2.16063×) and 2.10784× CPU. Paired wall / CPU changes were +0.319% / +0.486% against the earlier hinted control and −0.045% / +0.037% against JX. Duplicate wall offsets were −0.302% and −0.131%.

KS counted 168,163,080 operations. Against the earlier hinted control, selective reuse saved 62,295 `struct.get` executions and added 136,197 local writes. Compared with JX it avoided 94,155 writes while giving up only 28 load eliminations. No timing benefit emerged. Keep this policy out of the compiler. Use the training-only JS–JU evidence to prioritize proving and removing the tests themselves across larger regions.

## KT–KW. Failed reference tests and disjoint references

KT tracked failed reference tests and disjoint reference types. All 39 focused tests and TS7 passed. Compilation took 33.42 s. Module sizes were 3,066,635 bytes raw, 2,825,811 optimized without hints and 2,837,560 with hints. Before and after optimization, KT matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four `observePrototype` failures. O4 executed 168,257,195 operations, including 2,303,940 direct calls, 5,783 indirect calls and 121,380 allocations. Only two fewer `ref.test` operations ran than in JX. Across 268 matched warm TurboFan bodies, native code grew from 2,174,564 to 2,177,808 bytes. The scanner trio and six grammar bodies held steady at 47,488 and 104,336 bytes respectively.

KW used the KO–KS eight-group protocol. Median wall / thread CPU times were 3.272 / 3.277 ms for Stock V8, 6.915 / 6.895 for IZ, 6.940 / 6.927 for JX and 6.960 / 6.934 for KT. KT measured a paired 2.12512× V8 wall (1.93008–2.18311×) and 2.10953× CPU (1.92904–2.17857×). Paired wall / CPU changes were +0.198% / +0.031% against JX and +0.614% / +0.699% against IZ. Duplicate wall offsets were −0.049% and +0.428%. No gain emerged. Defer further local type exclusions.

## KX. Reference branch families in training

KX reused the unsafe JT/JU training-only protocol with matched hints. Each variant forced observed branch outcomes for one family and matched both training ASTs. Paired values below give median wall / thread CPU savings. Duplicate wall offsets were −0.23% on esbuild and −0.22% on Axios.

| Forced family | Sites | Warm executions, esbuild / Axios | esbuild savings | Axios savings | Wall wins out of ten, esbuild / Axios |
| --- | ---: | ---: | ---: | ---: | ---: |
| `ref.test` | 924 | 1,846,134 / 2,609,513 | 3.55% / 3.88% | 5.15% / 5.07% | 10 / 10 |
| `ref.is_null` | 489 | 1,742,388 / 2,281,259 | 1.79% / 1.80% | 4.01% / 3.75% | 8 / 10 |
| `ref.eq` | 266 | 894,857 / 1,341,617 | 3.53% / 3.55% | 3.80% / 3.67% | 7 / 10 |

## KY–LC. Sources of reference branch operands

KY classified branch operands heuristically on the exact `trainIJ` binary. It inspected the preceding `ref.test`, `ref.is_null` or `ref.eq` (right operand only for equality), skipping trailing `eqz` and `tee`. It followed casts, tees and local assignments through straight-line code for up to 100 instructions per hop and ten hops. These labels supply no semantic proof.

KZ reused KX’s unsafe training-only protocol with all 3,306 hints. Every variant matched both training ASTs. Savings below are paired median wall / thread CPU changes from forcing observed outcomes.

| Operand source | Sites | Warm visits, esbuild / Axios | esbuild savings | Axios savings |
| --- | ---: | ---: | ---: | ---: |
| Field or array | 312 | 1,630,891 / 2,409,824 | 2.12% / 2.40% | 2.50% / 2.56% |
| Unresolved local | 700 | 1,790,971 / 2,362,803 | 3.05% / 3.06% | 2.96% / 3.00% |
| Combined | 1,012 | 3,421,862 / 4,772,627 | 3.86% / 3.85% | 5.00% / 4.88% |

Duplicate wall offsets were +0.28% on esbuild and −0.23% on Axios. Individual esbuild offsets ranged from −5.65% to +31.36%. A post hoc sensitivity check excluding two groups with absolute control drift above 5% left the combined esbuild median unchanged and reduced estimated field-only wall savings to 1.19%.

LC verified numeric local indices, signatures and writes directly on the same binary, discarding the ordering from unrelated WAT. The 700 unresolved sites comprised 240 unwritten parameters (805,556 / 905,179 visits), 212 parameters written somewhere in the function (442,997 / 650,901) and 248 scratch locals (542,418 / 806,723). Across both projects, unwritten parameter checks in `__object_is` and `__js_strict_eq` accounted for 245,100 and 217,285 visits respectively. Prioritize regional proofs covering both field producers and incoming operands. Keep forced outcomes out of the compiler.

## LD–LL. Preserving argument facts through nested calls

LD revisited JF’s ARM64 profile. Of 12,554 mapped samples, 2,441 landed on stack accesses. These included 532 stack reads within eight instructions before `ret` and 266 within eight instructions after calls once entry, exit and pre-call regions were excluded. Sample locations cannot establish causation.

LE replaced the backward scan for simple arguments with forward tracking of the last 32 operand slots. Nested direct calls preserve facts about previously evaluated arguments. Mutable field facts reflect the effects of evaluating later arguments. All 42 focused tests, TS7 and the diff check passed. Compilation took 33.323 s. Raw, plain O4 and hinted O4 modules measured 3,066,532, 2,825,635 and 2,837,303 bytes with Flatten omitted. Both phases matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures.

Raw LE executed 205,975,711 operations, saving 103,363 reference type tests, 18,501 null checks and 47,694 reference equality checks against KT. O4 executed 168,018,725 operations, saving 47,694 each of `ref.eq`, `br_if` and other operations plus 95,388 local reads. Type and null checks were unchanged after O4. LJ identified 22 changed static equality sites in optimized Wasm, including own-slot setter helpers. LG measured 270 matched native bodies growing from 2,174,104 to 2,174,692 bytes and from 119,218 to 119,266 static stack references. The scanner trio and six grammar bodies retained their sizes of 47,488 and 104,336 bytes respectively.

LH and LK each used eight groups under the KW protocol. LE / Stock V8 median wall times were 10.036 / 4.963 ms (paired 2.00480×) and 7.140 / 3.342 ms (2.13412×). LL pooled all 16 groups. Median wall / thread CPU times were 7.464 / 7.380 ms for LE, 7.477 / 7.447 for KT, 7.528 / 7.467 for IZ and 3.746 / 3.747 for Stock V8. LE measured a paired 2.11595× V8 wall (1.90139–2.18254×) and 2.11144× CPU (1.89213–2.15406×). LE and both controls each fell below 2× on wall time in five groups. LE changed wall / CPU by −0.130% / −0.201% against KT and +0.503% / +0.477% against IZ. Duplicate wall offsets were +0.093% and −0.236%. No gain was demonstrated.

LI examined type and null tests on unmodified parameters in `trainIJ`, requiring at least 32 hits per project. Outcomes varied overall but were stable by incoming direct call site. Strict equality showed five patterns across 27 sites (179,916 checks), string literal equality two across 63 sites (149,774) and truthiness 13 across 46 sites (136,467). Treat these as profile hypotheses only. Prioritize shared variants covering several consumers.

## LM–LS. Shared variants for incoming argument patterns

LM established the LE training baseline. LN–LQ separately explored an unsafe diagnostic on `trainIJ` only. It grouped type and null tests on never-reassigned parameters whose outcomes varied globally by the pattern observed at each direct call site. Selection required at least 32 visits in each cold and warm run of both projects, bodies of at most 1,600 bytes and at least 2,000 combined warm visits per pattern. At most two patterns per target qualified.

Forcing outcomes in the first 30 clones caused illegal casts on both exact AST replays. Regrouping included initialization and AST bridge counts in both global variation and per-site consistency. LP produced 33 clones covering 358 sites and 1,032,723 warm tests. Cloned bodies retained the original calls. Forced and unsimplified clones used the same 3,476 hints and matched both training ASTs. Across ten rotated KX groups, forcing outcomes versus identical unsimplified clones saved a paired median 2.67% wall / 2.40% CPU on esbuild and 3.03% / 3.07% on Axios, with nine and ten wall wins respectively. Duplicate control offsets were +0.60% and +0.19%. Training agreement cannot establish safety.

LR enabled the optional second argument of `carryLocalReferenceFacts` in an isolated snapshot. This static proof trial capped candidates at 96, variants at 16 and instructions and locals at 512. It retained the original fallback and original call targets inside clones. All 44 focused tests, TS7 and both training AST comparisons passed. From LM to LR, raw bytes rose from 3,745,679 to 3,747,384 and hinted O4 bytes fell from 3,523,548 to 3,513,690.

LS used raw source names to avoid confusion from O4 renumbering. Nine of 16 raw variants received no warm calls on either project, including strict string equality across 39 sites. Four variants survived O4. Only two truthiness variants ran, with 3,173 warm calls on esbuild and 3,970 on Axios. O4 execution saved 2,003 / 3,176 `ref.test` operations and 12,253 / 15,130 null checks respectively. Direct call counts were unchanged.

## LT–MB. Variant interaction with cold region outlining

LT integrated the optional 16-variant trial. Compilation took 36.0 s under concurrent load. The raw module measured 3,072,183 bytes. O4 without unsupported Flatten produced 2,825,874 bytes plain and 2,837,665 hinted. Both stages matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four `observePrototype` failures. Optimized execution used 167,936,433 operations (−82,292 against LE), removing 5,740 `ref.test` operations, 21,786 null checks and 27,526 `if` executions.

With variants enabled, fewer bodies matched the optional cold profile and outlined regions fell from 47 to eight. Across 268 matched native bodies, instruction bytes grew from 2,166,860 to 2,208,916 and the six grammar bodies grew from 104,336 to 108,772. LX/MB disabled outlining on both sides. Enabling variants then reduced hinted O4 size from 2,847,628 to 2,837,775 bytes and removed the same number of checks. Across 273 matched native bodies, instruction bytes fell from 2,254,556 to 2,242,720 and grammar bytes from 108,932 to 108,764. Both stages matched exact ASTs, tokens and API results. This ablation had no separate mutation run.

LY used eight groups, seven lanes, 64 warmups and 56 rotating two-parse blocks. Median wall / thread CPU times were 6.758 / 6.725 ms for LE, 6.815 / 6.762 for LT, 6.759 / 6.740 for LX without variants, 6.764 / 6.737 for LX with variants and 3.177 / 3.181 for Stock V8. LT measured a paired 2.11764× V8 wall (1.92878–2.15245×) and 2.11085× CPU. Variants changed wall / CPU by +0.208% / +0.252% with outlining and −0.042% / −0.048% without. Duplicate wall offsets were −0.509% and −0.100%. Neither comparison demonstrated a gain.

LZ expanded training diagnostics to 512 instructions per body, 64 contexts per target, 4,096 trials, 1,024 variants and a total budget of 65,536. MA found 548 clones, of which 222 ran. Grouping byte-identical bodies within each target yielded 101 distinct bodies, 59 active. Opcode streams alone would collapse them into 91. The hottest 16 covered 277,923 of 318,599 redirected warm training calls. Require full structural equality before ranking variants.

## MC–MI. Ranking structurally identical variants

The snapshot enabled the optional second argument of `carryLocalReferenceFacts`, which defaults to false. Before ranking, the pass groups identical bodies and locals within the same target. Limits were 512 per body, 64 proof groups per target, 4,096 attempts, 32 variants and 4,096 total instructions and locals. All 45 focused tests passed, including equal opcodes with different operands. TS7 and the diff check passed. MC matched both training ASTs. Training called 26 of 32 raw variants 209,175 times and 18 of 20 optimized variants 185,386 times.

MD compiled in 39.88 s under concurrent load. The raw module measured 3,079,651 bytes. O4 without Flatten produced 2,821,440 bytes plain and 2,833,184 hinted. Both stages matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures. MH/MI measured direct calls to variants rising from LT to MD from 22,384 to 128,283 raw and from 6,843 to 111,249 optimized.

MF counted 167,036,862 optimized operations, 981,863 fewer than LE. Reductions included 100,627 reference type tests, 120,081 null checks, 37,065 reference equality checks, 25,340 casts and 11,568 direct calls. Cold outline matches fell from 47 in LE to eight in LT and three in MD. Across 261 matched warm native bodies, LE to MD instruction bytes rose from 2,157,848 to 2,215,228 and static stack references from 118,396 to 121,794. The scanner trio shrank from 47,488 to 47,328 bytes while six grammar functions grew from 104,336 to 108,888.

MG used eight groups under the KW protocol. Median wall / thread CPU times were 6.996 / 6.990 ms for MD, 7.036 / 7.012 for LE, 6.999 / 6.959 for LT and 3.291 / 3.296 for Stock V8. MD measured a paired 2.11749× V8 wall (1.96398–2.16545×) and 2.11098× CPU (1.94969–2.16078×). Wall / CPU changes were −0.311% / −0.313% against LE and −0.458% / −0.449% against LT. MD won seven of eight wall comparisons against each, but duplicate offsets of +0.712% and +0.518% leave the gain inconclusive. Keep variants optional. Reprofile cold branches with variants enabled on training inputs and examine native growth in hot regions.

## MJ–MQ. Retraining profiles with context specialization enabled

Only esbuild and Axios trained the new profiles. The branch profile used optimized MC. Cold regions from raw MC were mapped to the unoutlined MJ evaluation build, initially matching 69 functions and 214 cold sites. Normalizing both compiler-generated variant indices with the verified original family and excluding ambiguous clones and their callers yielded 215 functions and 1,569 sites. The final MQ profile reproduced ML byte for byte. All 15 focused tests, TS7 and the diff check passed. The self-parse remained outside training.

ML outlined 51 regions against three in MD. Compilation took 34.89 s under concurrent load. Raw size was 3,075,647 bytes. O4 without Flatten produced 2,810,945 bytes plain and 2,822,633 hinted. Both stages matched 23 ASTs, 41,890 tokens and both API cases. A freshly remapped mutation profile gave 518 of 522 passes with the same four failures. MM counted 167,040,204 warm operations, with 11,567 fewer direct calls, 100,627 fewer type tests and 120,081 fewer null checks than LE. Across 263 matched native bodies, instruction bytes fell from 2,160,536 to 2,134,592 and static stack references from 118,573 to 117,335. The scanner trio shrank from 47,488 to 47,328 bytes and the six grammar bodies from 104,336 to 104,160.

MN used eight groups under the KW protocol. Median wall / thread CPU times were 6.946 / 6.932 ms for LE, 6.947 / 6.943 for MD, 6.960 / 6.942 for ML and 3.289 / 3.293 for Stock V8. ML measured a paired 2.14018× V8 wall (1.92833–2.15324×) and 2.12633× CPU (1.92312–2.14161×). Wall / CPU changes were −0.036% / −0.062% against LE and +0.431% / +0.544% against MD. Duplicate wall offsets were −0.226% and +0.198%. Both profiles changed, so the comparison cannot isolate either effect. Keep context specialization optional and focus on eliminating entire hot data access chains.

## MR–MU. Object and descriptor flag reads

MR verified 17,378,456 warm struct reads in the held-out ML O4 self-parse. Descriptors accounted for 5,998,642 reads, including 3,784,688 payloads, 1,515,807 flags and 678,308 keys. Receiver reads totaled 3,583,349. Objects accounted for 1,941,191 reads, including 984,398 flags and 581,947 property tables.

MS used only esbuild and Axios on an isolated raw `trainMC` build. It tracked exact i32 flag bits and their complements at each read, requiring invariant observations including AST replay and at least 32 visits in each cold and warm run. The diagnostic replaced the entire read with a drop and a constant before O4. This can suppress null traps and is unsafe to ship. The 198 selected object sites received 818,910 / 1,141,882 warm visits on esbuild / Axios and the 129 descriptor sites received 682,344 / 944,437.

MT matched both training ASTs before and after two O4 rounds without Flatten, with hints trained separately for each variant. Combined warm block estimates fell from 103,089,253 to 95,937,205 operations on esbuild and from 129,054,968 to 118,989,494 on Axios. Combined `if` and `br_if` executions fell by 1,481,686 and 2,053,503 respectively.

| MU, ten KX groups | esbuild median paired wall / CPU savings | Axios median paired wall / CPU savings |
| --- | ---: | ---: |
| Object flags | 1.27% / 1.30% | 2.07% / 2.00% |
| Descriptor flags | 1.77% / 1.81% | 3.05% / 2.97% |
| Both | 2.62% / 2.67% | 3.78% / 3.86% |

The combination won all ten wall comparisons on each project. Wall changes ranged from −24.11% to −0.55% on esbuild and −14.82% to −1.11% on Axios, with duplicate wall offsets of +0.66% and −0.18%. These diagnostic estimates indicate potential only.

## MV–MX. Combining reference and flag simplification

MV used the unsafe MU protocol only on `trainMC`, never on the held-out self-parse. The diagnostic required at least 32 visits per project with consistent outcomes through initialization and AST replay. Before O4, it evaluated operands and then substituted observed results at 391 `ref.is_null`, 258 `ref.eq` and 653 non-null `ref.test` sites (`refsMV.mjs`, `familyMX.json`). Both the reference-only and combined MS flag variants matched exact esbuild and Axios ASTs before and after O4.

| Variant | Hinted bytes | Hints | Estimated warm operations, esbuild / Axios | `if` and `br_if` | Direct calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| `hintMT-base` | 3,509,873 | 3,330 | 103,089,253 / 129,054,968 | 12,710,250 / 16,134,103 | 1,492,166 / 1,626,971 |
| `hintMW-refs` | 3,343,837 | 1,990 | 82,194,574 / 100,721,110 | 8,193,920 / 10,016,267 | 1,466,606 / 1,600,175 |
| `hintMW-both` | 3,333,717 | 1,672 | 73,823,794 / 89,064,536 | 6,720,493 / 7,983,499 | 1,446,642 / 1,569,744 |

Basic block estimates include structural ends. Counts in each paired column follow esbuild / Axios order.

| Ten groups in `mwTime.cjs` | esbuild paired wall / CPU change | Axios paired wall / CPU change |
| --- | ---: | ---: |
| Flags alone, rerun vs base | −4.52% / −4.49% | −1.96% / −1.90% |
| References alone vs base | −8.74% / −8.69% | −9.85% / −10.25% |
| Both vs base | −14.68% / −14.58% | −15.01% / −15.00% |
| Both vs references alone | −4.65% / −4.48% | −4.66% / −4.76% |

The combination won all ten groups against both baseline and references alone on both projects. Duplicate wall offsets were +0.66% and +0.19%. The combination beat the multiplicative expectation in only five esbuild and four Axios groups. The extra benefit from flag simplification does not establish superadditivity or a compiler speedup.

## MY–MZ. Runtime and generated code contributions

`splitMY.mjs` partitioned the MV reference and MS flag substitutions by raw function name. Prefixes `__` and `native-realm:` approximated runtime code (589 reference and 139 flag sites). The remaining names approximated generated code, including some builtins (713 reference and 188 flag sites). Their union reproduced `MV-both` byte for byte. Both partitions matched exact esbuild and Axios ASTs before and after O4 under the same unsafe training-only protocol.

| Partition | Bytes | Hints | Estimated warm operations, esbuild / Axios |
| --- | ---: | ---: | ---: |
| `hintMZ-rt` | 3,375,151 | 2,600 | 87,844,762 / 110,231,459 |
| `hintMZ-app` | 3,465,798 | 2,412 | 89,043,682 / 107,828,782 |

| Ten groups in `mzTime.cjs` | esbuild wall / CPU change | Axios wall / CPU change | Wall wins, esbuild / Axios |
| --- | ---: | ---: | ---: |
| Runtime | −5.23% / −5.52% | −5.48% / −5.41% | 10 / 9 |
| Generated code | −8.38% / −8.70% | −8.59% / −8.70% | 10 / 10 |
| Both, rerun | −13.29% / −13.71% | −14.80% / −14.97% | 10 / 10 |

Duplicate wall offsets were +0.33% for esbuild and −0.16% for Axios. Prioritize preserving shared proofs across generated bodies over isolated runtime work. These diagnostics establish no self-parse or production speedup.

## NA–ND. Receiver-aware invalidation of reference facts

`local-reference-facts` now preserves reference facts across direct and transitive stores at the same field offset when receiver shapes are proven disjoint. Scalar writes also leave reference facts intact. All 47 focused tests and TS7 passed. NA compiled in 35.61 s with frozen ML profiles and the same optional context variants enabled. Only `builtins:lookup` changed, shrinking from 637 to 636 raw body bytes and from 516 to 504 after O4. The module measured 3,075,646 bytes raw and 2,822,617 optimized. Both stages matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four `observePrototype` failures.

Warm execution counts matched ML at 205,857,503 raw and 167,040,204 optimized operations, including 2,292,373 direct calls, 5,783 indirect calls and 121,380 allocations after O4. Native sizes remained 47,328 bytes for the scanner trio and 104,160 for the six grammar bodies. Innermost-frame attribution assigned 5,582 of 13,198 samples to scanning and 5,507 to grammar.

Eight ND groups on Node 26.15.1 (V8 14.6.202.34-node.59) gave median wall / thread CPU times of 7.001 / 6.992 ms for LE, 7.022 / 6.992 for ML, 7.019 / 6.969 for NA and 3.269 / 3.274 for Stock V8. NA measured a paired 2.12282× V8 wall (1.95583–2.15339×) and 2.11549× CPU (1.95037–2.14051×). Against ML, wall / CPU changed by +0.049% / +0.094%, with four wins in eight groups and duplicate wall offsets of −0.448% and +0.230%. No hot-path speedup emerged. Before changing invalidation further, investigate how field proofs originate at region entries and propagate through loops.

## NE–NL. Receiver stability and changing payloads

NE inspected MV’s training-invariant reference checks in MY’s generated-code proxy on `trainMC`. Only 69 of 713 sites lay inside lexical loops, accounting for 109,543 of 2,166,371 warm visits on esbuild and 122,360 of 3,270,192 on Axios. In scanner closures 314, 326 and 356, only one of 109 sites lay inside a lexical loop. Functions with `__views` in their names contained 662 of 713 sites and accounted for 2,047,222 / 3,112,795 visits on esbuild / Axios.

NF/NG split the unsafe training-only MY application diagnostic heuristically. The payload proxy covered 273 sites where the nearest `struct.get`, `array.get` or call within ten preceding instructions read the descriptor value, or the site tested i31, type 3 or type 18. The shape proxy covered the remaining 440 reference sites, including identity checks, and all 188 flag sites. Their union reproduced MY’s application variant byte for byte. Both training ASTs matched before and after optimization.

| Ten groups in `ngTime.cjs` | esbuild wall / CPU change | Axios wall / CPU change |
| --- | ---: | ---: |
| Shape proxy | −4.95% / −4.92% | −5.20% / −5.18% |
| Payload proxy | −2.18% / −2.62% | −2.60% / −2.53% |
| Both | −7.59% / −7.48% | −8.41% / −8.50% |

Duplicate wall offsets were +0.34% and −0.50%. The proxies establish neither causal attribution nor a safe gain.

NI, NK and NL cross-checked separate instrumented raw training binaries with exact ASTs on both projects. Each static `struct.get` site compared its receiver with the preceding observation at that site, including the prior cold run. This comparison cannot exclude intervening writes.

| Scanner observations | esbuild | Axios |
| --- | ---: | ---: |
| Same receiver view | 545,672 / 545,730 | 856,853 / 856,911 |
| Same payload descriptor | 451,816 / 510,879 | 708,109 / 800,739 |
| Payload differed by `ref.eq` on the same descriptor | 59,805 / 451,816 | 93,112 / 708,109 |
| Both changed values were i31 | 39,737 / 59,805 | 61,827 / 93,112 |

Across the entire module, payloads differed on 280,400 of 1,606,762 same-descriptor observations on esbuild and 395,650 of 2,334,411 on Axios. Both values were i31 in 173,655 and 232,648 changes respectively. Prioritize entry proofs for receiver views and descriptors. Retain typed state across proven stores, invalidate stale values and avoid runtime caches based solely on identity.

## NM–OD. Tracking actual operands of struct stores

The general store proof now uses the actual operands on the stack at `struct.set`, including computed `ref.i31` values and right-hand sides with nested calls or reassignments. NM added 976 dynamic struct reads and 4,298 tests. The known stored value lacked a producer for scratch reuse, and call-only analysis changed previously specialized `__ordinary_object_findOwn` targets. NS/NX isolated 4,298 affected calls in `try-regexp-line-terminator-range`. NT assigns a distinct token after the actual load so scratch reuse respects dominance even when a branch skips the load. NY uses the same local proof during analysis and emission outside store buffers.

Fifty focused Wasm tests, TS7 and the diff check passed. With frozen NA profiles, NY compiled in 39.06 s to 3,075,636 raw bytes. Only `__rx_emitRep` changed, shrinking from 184 to 174 bytes. All 205,857,503 warm operations remained unchanged. Raw NY matched 23 ASTs, 41,890 tokens and both API cases. Raw and O4 builds each passed 518 of 522 mutations with the same four `observePrototype` failures and no new failures. The hinted O4 module was byte-identical to NA at 2,822,617 bytes. Reuse NA’s timing without claiming a new speedup.

OC/OD found 15 raw `trainMC` stores to `descriptor.value` immediately after `ref.i31` in `__views` bodies. Ten had no later lexical read of `descriptor.value` in the function. For each of the other five, a branch or block end preceded the next lexical read, which projected from a view or registry. Lexical order cannot establish a dynamic dependency. Next, summarize successful exits so a view slot remains linked to the actual descriptor across control-flow boundaries.

## OE–OK. Store consumers and caller-specific branch directions

OE instrumented raw `trainMC` with call and return markers. Each of 15 static i31 store sites tracked its latest descriptor until the first subsequent payload read, write or replacement. Both training ASTs matched exactly.

| Next observed payload access | esbuild | Axios |
| --- | ---: | ---: |
| Store | 4,675 | 7,102 |
| Read after call, no intervening return | 7,969 | 11,997 |
| Read after call and return | 26,887 | 44,059 |
| Read after return only | 3 | 15 |
| Total warm stores | 39,534 | 63,173 |

All 7,466 / 11,288 observations at closure 314 offset 5332 led to closure 326 offset 352. In closure 356, 6,682 / 10,864 observations connected offset 2907 to 6416 across calls. OG/OH found that binder calls between the store and token completion can invoke getters. The first consumer only rechecks for null. Unconditional value propagation would be unsafe.

OI/OJ used stock Node 26 and optimized `trainMC-plain` with a baseline byte-identical to `hintMT-base`. Its 3,330 hints covered 23,399,124 of 28,844,353 pooled warm branch visits, with 15,739 opposing outcomes. Both training ASTs matched. Ten groups gave the following paired changes.

| Hint policy | Hints | esbuild wall / CPU change | Axios wall / CPU change |
| --- | ---: | ---: | ---: |
| Require unanimity | 2,999 | +3.92% / +3.98% | +4.74% / +4.91% |
| Add unanimous sites with at least two visits per lane | 4,831 | −1.17% / −1.21% | −1.81% / −1.72% |
| Allow 85% agreement with at least 512 warm visits on each project | 3,405 | −1.21% / −1.25% | +0.67% / +0.16% |

The expanded unanimous set won seven esbuild and nine Axios wall comparisons. Duplicate wall offsets were +0.16% and +0.20%. OK recorded incoming call sites before each branch and reproduced counts exactly on all four lanes with balanced stacks and no target mismatches. Of 5,445,229 warm branch visits lacking 95% agreement at the 32-visit threshold overall, 1,998,013 met it by direct caller across 476 sites. Opposing outcomes fell from 337,450 against the pooled majority to 4,044 against the caller-specific majority. These observations cannot prove branch semantics.

## OL–OS. Caller-specific branch hints and sparse coverage

OL’s standalone post-O4 training diagnostic (`cloneOL.mjs`) grouped compatible caller-specific directions for previously unhinted branches. Each of four lanes required at least 32 visits and 95% agreement. Bodies were capped at 2,048 bytes and groups required at least 1,500 pooled warm visits. Ranking by visits per byte selected 40 variants across 283 sites. The diagnostic copied original bodies and redirected direct calls, retaining all guards.

| Ten training groups | esbuild paired wall / CPU change | Axios paired wall / CPU change |
| --- | ---: | ---: |
| Copies alone | −1.31% / −1.22% | +1.23% / +1.24% |
| Copies with caller hints | −2.39% / −2.30% | −1.28% / −1.20% |
| Also add sparse hints | −3.55% / −2.71% | −0.86% / −0.72% |
| Sparse hints alone, rerun | −1.31% / −1.36% | −0.76% / −0.66% |

OM reserved the primary version and recalculated residual hints with a larger cap. Its 51 clones showed no gain. ON mapped the frozen OL selection using unique caller and callee names, matching opcode sequences and the direct call ordinal. This retained 33 clones at 150 sites. The extra hints required unanimous outcomes with at least two observations per lane and a unique edge row matching name and count.

Optimized sizes were 2,822,617 bytes for control, 2,828,129 for extra hints, 2,834,057 for caller context and 2,839,601 combined. All variants matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures. Combined execution held at 167,040,204 warm operations. Six grammar bodies shrank from 104,160 to 103,152 native bytes, the scanner trio grew from 47,328 to 47,352 and 27 compiled copies occupied 38,256 bytes.

OR used eight groups of 56 blocks with duplicate control and combined lanes. Median wall times were 6.780 ms for control and 3.190 for Stock V8. Combined measured 6.800 ms (+0.052% paired against control), caller context 6.843 (+0.860%) and extra hints 6.750 (−0.501%, seven wins).

OS repeated the extra-hint comparison with both builds duplicated across eight balanced groups of 60 blocks. Median wall / thread CPU times were 6.787 / 6.754 ms for control, 6.749 / 6.715 for extra hints and 3.172 / 3.176 for V8. Extra hints measured a paired 2.11832× V8 wall (1.95683–2.14808×) and 2.10680× CPU. Against control, wall time changed by −0.571% (five wins) and CPU by −0.469% (six wins). Duplicate wall offsets were +0.470% and +0.331%. No substantial gain was established. Keep these experiments out of defaults.

## OT–PB. Single-use cloning before Binaryen inlining

OT found that 1,593,112 of 5,445,229 branch visits lacking global consensus were predictable by direct call site with at least 32 hits in each cold and warm esbuild and Axios lane. The isolated `inlineOX.mjs` trial ranked sites by summed warm branch visits per callee byte, requiring at least 95% agreement per lane, 512 aggregate visits and bodies of at most 2,048 bytes. Each selected site received an exact single-use clone retaining all checks. After O4, Binaryen 132 ran `--inlining-optimizing` with always and flexible thresholds of zero and a one-caller threshold of 1,024. Hints were refreshed separately for each variant.

| OY budget | Bytes | esbuild paired wall change | Axios paired wall change |
| --- | ---: | ---: | ---: |
| 0 | 3,583,298 | — | — |
| 32 | 3,584,676 | −0.44% | −0.28% |
| 128 | 3,585,879 | −0.86% | −1.69% |
| 384 (364 available) | 3,782,809 | +0.46% | −0.72% |

Ten OY training groups matched both exact ASTs. Duplicate wall offsets were −0.08% for esbuild and +0.61% for Axios. Only budget 128 advanced. Unique caller and target names, opcode vectors and call ordinals matched 79 sites in the held-out evaluation and 58 in the mutation module. Both variants matched 23 ASTs, 41,890 tokens and two API cases and passed 518 of 522 mutations with the same four failures.

From `viaOZ0` to `viaOZ128`, module size rose from 2,882,503 to 2,889,554 bytes and warm operations fell from 168,058,253 to 167,753,361 (original NA 167,040,204). Direct calls fell from 2,292,351 to 1,959,385 and reference type tests from 5,421,955 to 5,400,494. Null checks rose from 4,724,543 to 4,750,978 and struct reads held at 17,378,456. Across 271 matched ARM64 bodies, native code shrank from 2,237,516 to 2,171,412 bytes and static stack references from 122,071 to 116,959. These counts establish no held-out timing result.

## PE–PG. Stack IR after inlining

PE explicitly ran `generate-stack-ir` and `optimize-stack-ir` after post-O4 inlining. A second `-ol4` was omitted because Flatten fails on `BrOn`. The zero-budget and selected modules measured 2,882,502 and 2,889,553 bytes. Dynamic counts matched OZ, including unchanged struct reads. Both variants matched 23 ASTs, 41,890 tokens and both API cases and passed 518 of 522 mutations with the same four failures.

PF used Node 26.15.1 on ARM64 with eight groups, 64 warmups and 64 blocks of two samples per lane.

| Build | Median wall / thread CPU / process CPU (ms) | Paired wall vs V8 |
| --- | ---: | ---: |
| NA | 6.892 / 6.870 / 7.329 | 2.12836× |
| PE selected | 6.776 / 6.762 / 7.191 | 2.09749× (1.93191–2.12326×) |
| Stock V8 | 3.210 / 3.215 / 3.239 | 1.00000× |

Selected PE measured a paired 2.09146× V8 on thread CPU. It improved wall / thread CPU by 1.168% / 1.202% against NA and 0.849% / 0.819% against zero-budget PE, winning all eight groups in both comparisons. Duplicate wall offsets were −0.935% and +0.396%. OZ128 improved on OZ0 by 0.483% wall and 0.272% CPU, with six and five wins respectively.

PG compared static ARM64 code from NA to selected PE. In the scanner trio, native bytes fell from 47,328 to 47,096, non-stack load sites from 1,849 to 1,842 and conditional branches from 1,734 to 1,728. In six grammar bodies, the same measures rose from 104,160 to 106,104 bytes, 3,880 to 3,986 load sites and 2,985 to 3,123 branches. Keep PE experimental. Next, eliminate dependent reads and guards across caller and callee boundaries.

## PH–PR. Field traffic and repeated object tests

PH’s `fieldsPH.mjs` verified every function’s opcode hash and size against `effectsNA-blockNS` and reproduced all 17,378,456 optimized warm struct reads. Descriptors accounted for 5,998,642 reads, including 3,784,688 values, 1,515,807 flags and 678,308 keys. Payload reads immediately followed 1,989,378 receiver view loads and 439,435 module loads. PI counted 1,197,820 receiver loads followed by `br_on_non_null` when ignoring `local.tee`.

PK’s `tracePK.py` WAT hooks preserved exact esbuild and Axios ASTs. PL tracked GC reference identity in a fresh map per warm training run, excluding function references. Of 2,747,966 / 3,320,595 object tests on esbuild / Axios, 2,634,055 / 3,159,518 repeated a target type and object identity pair. The preceding test of that pair occurred in another function in 1,099,828 / 1,423,400 cases. This observation proves neither reachability nor dominance.

PO found 419 sites observing one object per warm run at least 32 times per project, excluding null and i31. PP/PQ binary ordinal mappings were rejected. PR instrumented WAT outcomes directly, required identical results across cold and warm runs with at least 32 observations per project per run and cross-checked both warm counts against the identity trace. At 65 sites, the dominant receiver was tested against the object type or a subtype 140,526 / 204,878 times. Another 345 sites accounted for 657,837 / 999,839 tests. Training excluded the self-parse. Timing is evaluated separately.

## PS–PU. Downstream simplification after receiver tests

These unsafe training diagnostics preserved operand evaluation but forced observed GC test results at PR sites. Each variant used the same WAT round trip, retrained its hints and matched both training ASTs. No variant ran on the held-out self-parse or entered the compiler. Ten rotated groups each used 32 warmup blocks, 40 measured second parses alternating projects and duplicate controls.

PS ran `dce` and `vacuum`. Forcing all selected outcomes changed paired wall time by +0.37% on esbuild and −0.04% on Axios. PT ran `precompute`, `optimize-instructions`, `simplify-locals`, `precompute`, `dce` and `vacuum`.

| PT sites | esbuild paired wall / thread CPU change | Axios paired wall / thread CPU change |
| --- | ---: | ---: |
| Dominant receiver | −1.87% / −1.78% | −2.66% / −2.97% |
| Other sites | +1.40% / +1.42% | −2.61% / −2.00% |
| All sites | −2.46% / −2.33% | −2.17% / −2.84% |

For all PT sites, wall changes ranged from −13.43% to +1.15% on esbuild (seven wins) and −11.88% to +2.20% on Axios (nine wins). Duplicate wall offsets were −0.04% and −0.05%. The module shrank from 3,744,691 to 3,734,537 bytes. Warm `if` and `br_if` executions fell by 727,674 / 1,098,894 on esbuild / Axios, versus 392,707 / 593,994 in PS. PT eliminated 799,368 / 1,205,797 tests with unchanged call counts.

PU compared static ARM64 instruction bytes for PT control and all sites. The scanner trio shrank from 47,760 to 38,488 bytes, six grammar bodies from 105,276 to 99,904 and 274 matched bodies from 2,798,276 to 2,772,492. Prioritize a verified receiver proof across view entries followed by downstream folding over per-site identity caches.

**PV/PW.** At 38 of the 65 receiver sites, the operand was a `local.get` and the signature had a unique receiver view parameter. The probe checked `ref.test $15` on the actual receiver, then compared the parameter with its immutable field 6 using `ref.eq`. These checks used only `checkCase` kind 6. Both cold and warm runs recorded 89,804 matches on esbuild and 131,514 on Axios, with zero mismatches. The unresolved fallback view is also non-null, so non-nullness alone cannot prove this relationship. Prove the exact operand relationship on every incoming call or select a specialized entry through a checked edge.

## PX–QI. Separating branch hints from other profile effects

This local snapshot compared QA without PGO, PX with frozen combined profiles, PX-plain with only the branch metadata removed from optimized PX and QD with optional context variants enabled. QC shared repeated tests on immutable arguments but reproduced PX byte for byte. QF showed that the scanner accessed reassigned scratch locals, so this first approach was rejected. QD reproduced NY.

| Build | Raw / optimized bytes | Optimized warm operations |
| --- | ---: | ---: |
| QA | 3,049,473 / 2,820,463 | 170,141,315 |
| PX | 3,070,656 / 2,847,409 | 168,015,391 |
| QD | 3,075,636 / 2,822,617 | 167,040,204 |

Against QA, optimized PX saved 327,729 direct calls, 18,358 indirect calls, 61,115 struct reads and 308,927 reference type tests. QA, PX, QC and QD matched all 23 ASTs, 41,890 tokens and both APIs before and after O4 and passed 518 of 522 mutations with the same four failures. Optimized PX-plain (2,835,524 bytes) also matched the exact AST, token and API checks.

QI used Node 26.15.1 on ARM64, eight groups, 64 warmups and 64 blocks of two samples per lane with duplicate QA, PX and QD lanes. Times use medians within blocks and then groups. Paired ratios were computed separately.

| Build | Wall / thread CPU / process CPU (ms) | Paired wall vs V8 (range) |
| --- | ---: | ---: |
| QA | 8.126 / 8.111 / 8.494 | 2.54933× (2.30522–2.61460×) |
| PX-plain | 7.839 / 7.828 / 8.220 | 2.48351× (2.22482–2.56437×) |
| PX | 6.775 / 6.765 / 7.080 | 2.13009× (1.98646–2.13994×) |
| QD | 6.783 / 6.763 / 7.043 | 2.13094× (1.91782–2.15570×) |
| Stock V8 | 3.178 / 3.182 / 3.215 | 1.00000× |

PX saved 16.723% wall and 16.863% thread CPU against QA. PX-plain saved 2.703% wall against QA and PX saved 13.903% against PX-plain, each winning all eight groups. QD changed wall time by +0.146% against PX with four wins. Duplicate wall offsets for QA, PX and QD were −0.350%, −0.007% and +0.176% respectively. Defaults remain unchanged.

## QJ–QQ Receiver view selection

QJ reused complete immutable receiver view selection across stable scratch references in PX. QL did the same for QD with optional context variants. TS7 and 103 focused tests passed. Both builds matched 23 ASTs, 41,890 tokens and both APIs before and after O4, with the same four failures in 518/522 mutation passes. Raw/O4 sizes were 3,070,528/2,847,290 B for QJ and 3,075,508/2,822,490 B for QL. Each added 31,204 raw operations and removed 17,010 after O4 (398 each of `if` and null tests, 16,199 local writes and 15 local reads). Dynamic `ref.test` counts stayed flat. Native scanner code across three bodies fell from 47,512 to 47,400 B for PX and 47,328 to 47,240 B for QD.

QP (8 groups × 56 blocks) measured paired wall/thread CPU changes of +0.793/+0.770% for QJ against PX and +1.087/+1.037% for QL against QD. Each won 2/8 groups. Duplicate QJ lanes diverged by 19.36% in group 5. QQ swapped assignments (8 × 60 blocks). Median wall/thread CPU times were 6.900/6.890 ms for QJ, 6.883/6.874 for PX and 3.228/3.233 for V8. PX took 2.11069× V8 wall time (1.95188–2.14285). QJ changed paired time by +0.235/+0.276% with 3/8 wins and duplicate wall offsets of +0.297/−1.137%. No benefit emerged. Archived `selectorQP.patch` locally and left defaults unchanged. Prioritize cross-call type proofs and hot branches over cold selector fallback.

## QR–QZ Receiver identity and fused casts

Training only, in esbuild/Axios order. QS–QT observed 172,198/216,859 warm tests for `Object` and `MethodReceiver` on a single `MethodReceiver` per project both raw and after O4. The sole view argument matched receiver field 6 in 37,595/53,966 raw and 98,945/135,739 optimized cases. This association provides no static proof.

QV–QW separately tried `br_on_cast` for test/branch/cast sequences (589 sites), `br_on_cast_fail` for conditionals (6,740) and both (7,329) after O4. All matched both training ASTs. QX rotated ten groups of 32 warmups and 40 measured second parses alternating projects. Combined paired wall/thread CPU rose 1.65/1.06% on esbuild and 3.24/3.17% on Axios, with 4/10 and 0/10 wall wins. QY counted 1,422,472/1,811,180 fused branches replacing as many tests. QZ matched 270 warm ARM64 TurboFan bodies. Instruction bytes fell from 2,742,152 to 2,737,748, static stack references from 155,733 to 155,518 and branches from 171,743 to 171,515. The scanner trio shrank from 47,744 to 47,720 B. Module size grew from 3,509,873 to 3,531,404 B and hints fell from 3,330 to 2,919. No compiler change or held-out run.

## RA–RB Controlling for branch hints

RA removed only the 411 hints on fused sites from the baseline. All 2,919 surviving directions matched the joint variant exactly by mapped offset. Selective fusion covered 6,918 sites while retaining all 3,330 hints. Both controls matched the training ASTs. RB repeated the QX rotation. Removing hints alone increased paired wall/thread CPU by 1.43/1.24% on esbuild and 1.22/1.22% on Axios. At equal coverage of 2,919 hints, joint fusion changed times by −0.05/+0.05% and +0.03/−0.03%, with 5/10 wall wins each. Selective fusion against the full baseline changed times by −0.86/−0.87% and −0.69/−0.57%, with 7/10 and 5/10 wall wins. Wall ranges were −16.81 to +1.17% and −10.42 to +2.52%, with median duplicate offsets of +0.03/−0.46%. No robust win. Preserve hints and prioritize caller-to-callee proofs over alternative cast encodings.

### Cross-call receiver proof

In raw QR, `closure_314__bits__views__predicate_subject` calls `__copy_bound_four_0` on parameter 2, then rechecks the receiver subtype and compares immutable field 6 with the view. Neither parameter is reassigned. Each link has one write in the chains `2 → scratch_253 → 132 → scratch_256 → 136 → scratch_259 → 143` and `3 → 134 → 139 → 141`. Copy success cannot establish receiver identity because `bound-four-copies.ts` forwards the generic result on a miss. Verify the `receiver-arguments.ts` `layoutLoad` contract (actual field or private miss sentinel) on every incoming edge, including wrappers. Require a non-null view distinct from the sentinel and retain live flag and descriptor checks.

## RC–RE Training coverage of receiver origins

A backward WAT scan from the raw QR scanner pair left 72 incoming edges unclassified using direct copies alone and 24 after following simple block results. Recognizing a private temporary assigned first and returned last in an unnamed result block across internal named branches resolved the remaining 24. Across 223 functions, 535 of 634 direct call sites forwarded parameter pairs and 99 appeared to project layouts. Forty-five functions lacked direct callers. A textual scan excluding declaration elements found no further uses. This measures coverage only and proves neither dominance nor reachability. Record authenticated origins during emission before scratch moves, propagate through recursive edges to a fixed point and reject unknown entries.

## RF–RI Receiver proof sensitivity

An independent `codeImmediates` scan with relocation indices confirmed all 634 incoming function references in raw trainMC, including 535 mapped forwarding endpoints and 99 apparent projections to 97 targets. Replaying `proveForwardedReceiverPairs` conservatively returned no proofs with all 45 wrappers lacking direct callers included. Provisionally excluding them left 490 forwarding sites and 99 projections grounding 178 functions. Substituting an unknown for each site individually invalidated the scanner proof in 589/589 trials. Restoration recovered all 178 functions. Before consuming the proof, rule out entry through exports, address references, indirect calls, globals, tables and initialization, then verify dominance and exclude the miss sentinel. The diagnostic changed no runtime behavior and establishes no speedup.

**RJ.** On the same raw training module only, a conservative traversal from binary exports and all declared function addresses followed every function immediate. The module had no imports, tables or start function, and WAT inspection found no `ref.func` in global initializers. None of the 223 candidates was directly exported or declared. Exactly the 45 wrappers without direct callers were unreachable among those candidates. Production use still requires general reachability and dominance proofs in the emitter plus miss-sentinel guards. All 54 focused tests, TS7 and formatting checks passed.

## RK–SD Receiver proofs through compiler transformations

With frozen PX profiles, RK reproduced all 634 sites and 589 negative tests and matched both esbuild and Axios ASTs before and after O4. RQ proved 479/513 pairs just after projection, including the scanner, then 25/513 after `passReceiverWrittenValues` and 23/516 after typed context specialization. Explicit transfers restored 339/526 in RT, including the scanner, but left Wasm byte-identical. The array tail guard originated in another function before inlining. Tracking the predicate subject clone and remapping six grouped hits resolved the final dependencies for the consumer.

SD proved 485/528 pairs late in compilation, with 232 in the consumer dependency graph. Its raw training Wasm matched the separate early RR diagnostic byte for byte. RR never ran on held-out input. SD matched both training ASTs raw and after O4. Module size fell from 3,745,668 to 3,745,646 B raw and from 3,523,097 to 3,523,054 B optimized. Warm O4 type tests and struct reads each fell by 17,554 on esbuild and 27,249 on Axios. Branch counts stayed flat because removing the subtype check also removed evidence of realm readiness, restoring the realm guard. All 124 focused tests and TS7 passed. No timing claim.

## SE–SK Receiver pairs and realm readiness

On the regular local build with frozen profiles, SE guarded the receiver pair. SH also propagated realm readiness from authenticated non-null and sentinel checks on the same local at the same failure depth, only where the matching subtype was accepted. SE/SH sizes were 3,070,634/3,070,618 B raw and 2,847,366/2,847,352 B after O4 without unsupported Flatten. Both stages matched 23 ASTs, 41,890 tokens including EOF and both APIs, with 518/522 mutations passing and the same four `observePrototype` failures. TS7, 124 focused tests and 12 realm tests passed.

Warm O4 operations fell from 168,015,391 (PX) to 167,889,717 (SE) and 167,722,153 (SH). Against PX, SH removed 41,891 each of `ref.test`, struct reads and `br_if`, adding 41,891 global reads. Direct calls (2,303,941), indirect calls (5,783) and allocations (121,380) stayed fixed. ARM64 scanner instruction bytes fell from 47,512 to 47,440 across three bodies, static stack references from 2,752 to 2,722 and branches rose from 2,980 to 2,986. Across 274 matched bodies, instruction bytes fell from 2,235,164 to 2,234,260.

SJ used Node 26.15.1 and V8 14.6.202.34 with eight rotated paired groups, 64 warmups, 56 two-parse blocks and duplicate controls. Median wall/thread CPU in ms was 6.750/6.740 for PX, 6.756/6.740 for SE, 6.737/6.728 for SH and 3.185/3.189 for stock V8. Paired wall ratios were 2.11544×, 2.11592× and 2.12407× (SH range 1.94599–2.14772×). Against PX, SE changed wall/CPU by +0.448/+0.472% and SH by −0.021/−0.062% (wall −1.398 to +1.840%, 5/8 wins). SH versus SE was +0.069/+0.099%. Duplicate wall offsets were −0.627%, −0.648% and −0.029% for PX, SE and SH. No credible speedup. Retain the shared proofs locally as a foundation for further work.

**SL–SM.** In warm TurboFan code for scanner `closure_314`, PX to SH reduced instruction bytes from 17,616 to 17,544, stack loads from 903 to 884 and stack stores from 218 to 207. Non-stack loads rose from 700 to 702 and conditional branches from 599 to 602. Relocations still showed all 123 internal Wasm call sites. Direct `bl` sites rose from 215 to 218. Comparing targets relative to the first internal call attributed the three extra sites to one Wasm stub. Static counts establish neither execution frequency nor stub semantics. Closures 326 and 356 were unchanged. Prioritize eliminating dependent heap loads and executed helper calls across regions.

## SN–SW Prototype probe reuse

SN replayed warm SH. Its 2,303,941 direct calls included 53,317 function prototype probes and 35,549 string prototype probes. SO–SW used unsafe training-only WAT diagnostics. On warm esbuild/Axios, consecutive identical arguments yielded different general property read results 462/1,285 times. On both second parses, 19 prototype sites had at least 100 observations, at least 60% adjacent argument and result matches and no adjacent result changes for identical arguments. Each site cached one entry without invalidation.

Training ASTs matched, but esbuild site 1691 returned null on its first cold probe and a non-null result on the second invocation with identical arguments. Axios returned a non-null result from the start. Reusing null added 8,989 generic reads and 1,734,877 operations inside `js.object.get` on the second esbuild parse. Total operations on esbuild/Axios were 104,883,846/130,596,498 for control, 105,425,736/128,834,335 with prototype caching and 103,637,093/128,749,731 caching only non-null results. ST wall changes were noisy at −1.01/−1.63% for prototype caching and −1.02/+0.35% with 71 additional value sites. Require initialization and invalidation proofs. Next evaluate eliminating method lookup, dispatch and argument preparation together across calls. No compiler change or held-out speedup claim.

**SX.** Ten rotated groups alternated projects over 32 warmup and 40 measured blocks per group. Against the mean of duplicate controls, caching only non-null results changed median wall/thread CPU by −0.95/−1.40% on esbuild (wall −18.70 to +21.80%, 7/10 wins, duplicate offset −1.04%) and −2.84/−2.87% on Axios (−10.06 to +2.45%, 9/10 wins, duplicate offset −0.29%). Prototype mutation safety remains unproven, so the cache stays experimental. SN counted 19,993 calls from closure 225 to `guarded_method_96_4__views`. Across all callers, that wrapper invoked `finishNodeAt__views` 32,468 times.

## SY–TA Method dispatch and prototype probes

These unsafe post-O4 WAT diagnostics used training inputs only. `chainSZ.py` recognized 48 wrappers and substituted direct typed calls at 350 sites, forwarding operands and constants but skipping method evaluation and checks on assumed hits. `chainSY-proto` evaluated operands and substituted the realm’s `call` value for 11 function prototype probes. Both training ASTs matched despite unproven effects, target identity and mutation safety. From `memoSS-ctrl` to `chainSZ-both`, size fell from 3,730,553 to 3,723,577 B. Operations fell from 104,883,846 to 102,075,808 on esbuild and 130,596,498 to 125,941,069 on Axios. Direct calls fell from 1,512,456 to 1,424,458 and 1,637,848 to 1,497,398 respectively.

`taTime` alternated projects over ten rotated groups of 32 warmup and 40 measured blocks, timing the second parse on fresh instances with duplicate controls. Median wall changes on esbuild/Axios were −1.20/−1.27% for direct calls, −1.73/−3.04% for prototype substitution and −3.58/−4.83% combined. Combined wall ranges were −15.37 to +12.05% and −5.80 to −0.28%, with 8/10 and 10/10 wins. Combined thread CPU changed by −3.56/−4.76% and duplicate wall offsets were −0.36/+0.06%. Prioritize proving `Function.prototype.call` identity with correct fallbacks. Keep the self-parse held out.

## TB–TI Guarded inlining and prototype checks

After TB/TC validation failures, TD rejected cases where a new block would break dominance of outer non-null assignments. This training-only post-O4 inliner retained original checks and captured arguments once. Local, view-binding and full variants covered 131, 400 and 559 sites respectively and matched both training ASTs. In ten groups following TA, TE measured median wall changes of +0.38/−0.56/−1.36% on esbuild and −1.74/−2.20/−0.06% on Axios. Full inlining removed 95,357/138,968 calls but added 46,237 B and 406,973/599,599 operations. Avoid blanket inlining.

TF combined consecutive source flag masks sharing a miss target in the local compiler and projected parent bag equality while preserving the live descriptor. Two focused fixtures and TS7 passed. Raw/O4 sizes were 3,070,598/2,847,313 B with unsupported Flatten omitted. Both stages matched 23 ASTs, 41,890 tokens including EOF and both APIs, with 518/522 mutations passing and the same four `observePrototype` failures. Warm O4 executed 167,242,300 operations, down 479,853 from SH including 106,634 fewer `br_if` and 53,317 fewer `ref.is_null`. The ARM64 prototype probe retained 1,364 B and 37 static stack references while branch sites fell from 107 to 105.

TI followed SJ. Median wall/thread CPU in ms was 6.929/6.910 for PX, 6.917/6.904 for SH, 6.960/6.934 for TF and 3.355/3.357 for stock V8. Paired wall ratios were 2.02665×, 2.04971× and 2.05952× respectively (TF range 1.94156–2.17804×). Against SH, TF changed wall time by +0.637% (−0.707 to +1.621%, 3/8 wins) and CPU by +0.514%. Duplicate TF offsets were +0.888/+0.846% wall/CPU. No proven speedup. Prioritize eliminating work across entire scanner and grammar regions.

## TJ–TQ Scanner region experiments

TrainTJ used TF with frozen profiles (3,745,610 B raw, 3,523,001 B after O4 without Flatten). All post-O4 WAT diagnostics matched both training ASTs. The regionTK round-trip control occupied 3,730,514 B. TK inlined the checked word reader, guarded token finish or both into scanner 314, preserving operand evaluation and guards at verified single-execution sites outside loops. Combining them added 10,973 B and 124 locals. Direct calls fell by 21,597/33,192 on esbuild/Axios, but operations rose by 99,718/154,000. ARM64 caller bytes/static stack references grew from 17,984/1,112 to 44,000/2,524 for word, 22,216/1,366 for finish and 49,256/2,788 for both. Unvisited segments accounted for 8,568 of 15,555 combined body Wasm bytes. TL followed TA and measured median wall changes on esbuild/Axios of −1.44/−0.73% for word, −1.96/−1.49% for finish and −1.51/+0.59% combined.

TO specialized the checked word reader for proof bits 3, a non-null flat input and a live bound method, retaining the original fallback. Hits reached 6,663/6,665 and 10,615/10,616 while native body size fell from 25,752 to 21,472 B. TP wall changes were −0.64/+0.36% for the split, −0.31/−0.49% with finish inlined and −0.47/+0.45% with a shared continuation. TQ repeated finish alone in eight rotated processes with duplicate controls and candidates, 48 warmup blocks and 48 measured blocks alternating second parses. Wall/thread CPU changed by −1.653/−1.724% on esbuild (7/8 wall wins, −5.716 to +4.494%) and −0.431/−0.598% on Axios (4/8, −3.769 to +4.463%). No broad adoption or held-out claim.

## TR–UA Scanner writes and private field order

These post-O4 WAT diagnostics used training inputs only, in esbuild/Axios order. Per scanner 314 entry, TR counted 1,250/1,279 operations across 314, 356 and 326, including 4.98/5.44 UTF-16 loads and as many i8 classification loads, 55.89/56.16 descriptor field reads, 9.92/9.99 payload stores and 163/167 conditionals. TS observed identical old and new payloads in 46,986/174,203 and 72,880/272,180 stores in the trio. TT added `ref.eq` before seven store sites, saving 51,851/79,885 writes module-wide. TU followed TA and measured weak paired median changes of −0.76/−0.53% wall and −0.16/−0.49% thread CPU.

TV ranked 399 receiver and 102 registry view fields by combined training reads and writes, permuting field types, pure initializers and matching accesses together. Accesses to the first 31 fields rose from 1,503,014 to 3,066,918. The far control swapped the highest and lowest 31. Short offsets reduced ARM64 scanner trio size from 47,840 to 47,592 B and adjacent `movz` plus register `ldr` sites from 232 to 191 (far 250). TW followed TA. Median wall changes were −1.95/−1.22% for short, −3.10/−1.05% for far and −0.80/−2.28% for short plus TT. TY clustered or spread fields within the original 0–30, 31–127 and 128+ ranges, preserving short access counts and module size (3,730,514 B). All TT, TV and TY variants matched both training ASTs.

TZ rotated 12 groups with duplicate controls, 48 warmup and 48 timed blocks alternating projects, measuring second parses on fresh instances. Short versus far changed paired median wall time by −0.985/−0.877% (10/12 and 7/12 wins) and thread CPU by −0.983/−0.853%. Cluster versus spread changed wall time by −0.279/−1.314%. Short versus mean original controls changed wall time by −1.954/−1.643% (9/12 wins each, ranges −17.795 to +1.493% and −11.921 to +2.128%, duplicate offsets −0.133/+0.737%). No production or held-out claim. Next validate private field permutation with stable profile mapping and layout checks that reject ambiguous canonical types or dynamic aliases.

## UB–UG Profile-guided private field order

The optional `fieldOrderProfile` pass reorders physical fields by descending training weight in closed standalone modules. It rejects imports, reference exports, nonfinal or ambiguous canonical types and unsafe constructor seeds. Original logical slot counts agreed before and after optimization for every field on esbuild and Axios alone, totaling 4,038,730 warm reads and writes across 399 `$ReceiverFields` slots and 484,915 across 102 `$ModuleFieldStorage` slots. Independent exact raw WAT comparison found only the intended permutations of field declarations, three initializers and 4,560 access sites in training and evaluation (4,571 in mutations).

Seven focused tests and TS7 passed. Raw and O4 builds without unsupported Flatten matched both training ASTs, all 23 evaluation ASTs, 41,890 tokens including EOF and both APIs. The same four `observePrototype` cases failed (518/522 passed). UD occupied 3,070,611/2,847,322 B raw/O4. Its 2,943 branch hints preserved TF directions per function. Every dynamic counter matched TF (205,202,626 raw and 167,242,300 optimized operations). ARM64 TurboFan instruction bytes from TF to UD fell from 47,440 to 47,192 for the scanner trio, rose from 108,940 to 109,136 for six grammar closures and rose from 2,243,392 to 2,245,784 across 275 matched functions. Of 9,392 profile samples, the scanner trio accounted for 25.55% exclusive and GC for 2.26%. Timing remains separate.

**UH.** Node 26.15.1 with V8 14.6.202.34 ran eight rotated processes, each with 64 warmups and 56 paired blocks of two parses per lane including duplicate controls. Median wall/thread CPU/process CPU times in ms were PX 6.767/6.745/7.107, TF 6.783/6.758/7.123, UD 6.747/6.736/7.140 and stock V8 3.167/3.170/3.206. Paired wall ratios were 2.13866×, 2.14550× and 2.13785× respectively (UD range 2.11283–2.15463×). UD versus TF changed wall time by −0.305% (−1.922 to +0.480%, 5/8 wins) and thread CPU by −0.296%. Byte-identical UD controls differed by +0.576% wall. Adjacent scanner `movz` plus register `ldr` sites fell from 230 to 189. No demonstrated gain. Keep field ordering optional. Reaching under 2× requires over 6.45% overall savings or about 25.3% of the scanner trio’s exclusive cost if the rest stays fixed. Prioritize removing descriptor indirection across calls over further slot tuning.

## UJ–UN Descriptor identity across calls

Three separate post-O4 inputTJ training copies matched both esbuild and Axios ASTs on replay. UJ/UK grouped observations by descriptor identity and observed view slot. UL recorded completed stores after right-hand-side evaluation and checked subsequent payload reads with `Object.is` until overwrite. Slots 0 and 314 shared one descriptor with 31,773/39,791 numeric stores on esbuild/Axios. Closure 314 contributed 14,025/21,492, closure 356 contributed 6,682/10,864 and the fixed setter contributed 9,177/3,571. Slot 1 saw 139,884/207,912 reads following stores, including 133,752/199,386 outside the last writer’s function. On esbuild, 81,389 and 58,469 reads followed values written by scanners 326 and 356 respectively.

UM tracked the slot 1 descriptor from its first specialized writer, observing 63/55 distinct values across 17,559/27,265 writes. The current value appeared by identity in 150,132/226,533 `ref.eq` executions, with at least four comparisons in 13,063/20,026 intervals. These associations establish neither provenance nor removable work. Next test carrying guarded identity from scanner stores into grammar comparisons across calls, invalidating mutable catalog and receiver facts separately. No speed claim.

**UO.** Within a store interval, the same value pair recurred in only 20,016/150,132 esbuild comparisons (13.33%) and 28,894/226,533 Axios comparisons (12.75%), always after another payload read. Of these repeats, 18,004 on esbuild and 27,115 on Axios crossed static comparison sites. Favor reusable value and layout facts over caching individual comparison results.

## UP–US Direct payloads and temporary records

These post-O4 inputTJ WAT experiments ran only on esbuild/Axios. UP appended an `eqref` field to view `$11`, populated it at binding and updated it on selected scanner, own-property and paired writes. The guarded variant checked descriptor identity. Across cold and second parses, 244,662/361,332 read checks found no mismatches. Other probes skipped the guard or original payload stores. All matched both ASTs. UQ used ten rotated groups of 32 warmup and 40 timed blocks with duplicate controls. Paired wall savings were 3.11/0.97% guarded, 0.95/1.26% direct and 0.94/0.18% dropping two scanner descriptor stores, with high scatter.

UR marked records initialized with five `-1` values by constructor `138_0` and tracked `$14` reads and `$10`/`$14` stores. On esbuild, 2,150 of 3,195 records had no observed writes, as did 3,582 of 4,921 on Axios. These accounted for 35,456/62,769 compact reads, including 23,860/40,524 in the truth test in 47. Within this scope only 158 and 47 read 1,751/2,599 records. US recycled one temporary on normal returns from 158 with prototype, shape, flags and count checks and reset all five fields. A separate variant folded a pair of `-1` values in 47 after guards. Both variants, their combination and the combination with guarded UP matched both training ASTs. Pooling preserves an allocation and remains unsafe without a nonescape proof. No compiler integration or self-parse run.

**UT–UU.** UT alternated training inputs over 14 groups of 42 warmup and 42 timed blocks, measuring second parses on fresh instances with duplicate controls. Wall changes on esbuild/Axios were −0.97/+0.62% for pooling, −0.35/−0.43% for folding, −2.48/+0.12% for both, −0.31/−0.24% for guarded UP and −2.44/−0.28% jointly. Joint wall ranges were −21.37 to +3.76% and −17.11 to +3.57%, with 9/14 and 7/14 wins. Joint thread CPU changed by −2.61/−0.01% and duplicate wall offsets were −0.52/+0.21%.

UU compared the joint post-O4 WAT round trip (3,731,002 B) with control (3,730,514 B). It removed 1,539/2,338 `struct.new` operations and 98,567/143,977 struct reads, added 25,291/38,991 writes and saved 104,343/118,384 operations overall. ARM64 TurboFan body 158 grew from 15,676 to 16,040 B and 994 to 1,034 static stack references, plus a 1,220 B private helper. Body 164 grew from 18,360 to 18,408 B and 326 and 356 each added 72 B. No production claim. Drop pooling and pursue scalar replacement across direct calls to eliminate both allocation and state traffic, materializing objects on cold paths when required.

## UV–VB Deferred temporary construction

UV tracked local identities on inputTJ. On esbuild/Axios, 2,173/3,544 temporary records first crossed 158 → 159 and 2,075/3,367 continued through 160 → 164 → 165 → 172. UX used a private virtual marker for five `-1` constants in a site-specific post-O4 training WAT prototype. Mutable globals held the prototype, shape and materialized reference, with restoration on normal return. UX delayed construction and bypassed 47 until materialization. Exception, reentry and escape safety remain unproven. Exclude this implementation from production and general compiler results.

UZ tracked overwritten parameters through structured control flow, removing 28,175/41,557 resolver calls versus UX. Against control, UZ eliminated 1,598/2,382 `struct.new` operations across 2,173/3,544 site entries and 39,786/61,704 struct reads but added 14,044/21,896 direct calls. VA combined UZ with guarded UP. Post-O4 reassembly grew from 3,730,514 to 3,731,358 B. ARM64 body 158 grew from 15,676 to 17,100 B and from 994 to 1,163 static stack references. All variants matched both training ASTs.

VB repeated UT’s 14-group protocol. Wall changes on esbuild/Axios were UX +0.89/+0.17%, UZ −0.94/+0.36%, VA −0.90/−0.18%, guarded UP −1.46/−0.70% and US joint −1.31/−0.83%. VA won 10/14 and 8/14 groups (ranges −16.77 to +0.82% and −18.08 to +2.34%). Duplicate wall offsets were +0.06/+0.11%. Thread CPU changes were UZ −1.33/+0.46%, VA −0.87/−0.19% and UP −1.46/−0.92%. No additive gain emerged. Pass typed values directly across call edges and target larger allocation classes. Avoid global markers.

## VC–VN AST construction

VC counted warm training allocations on esbuild/Axios. AST constructor 315 accounted for 12,270/19,755, `ordinary_object_insert` descriptors for 12,192/13,352, scanner 356 strings for 6,682/10,864 and temporary five-field records for 3,195/4,921. Held-out variants used UD as baseline. VD cached shapes using an immutable key witness. VM inlined the terminal guard for a proven false field in the allocating constructor and shared the slow suffix. VN combined both. Rebuilt conditionals and an explicit empty else prevented earlier VE/VF and VI/VJ trials from activating.

| Variant | Raw bytes | O4 bytes | Raw operations | O4 operations |
| --- | ---: | ---: | ---: | ---: |
| UD | 3,070,611 | 2,847,322 | 205,202,626 | 167,242,300 |
| VD | 3,070,499 | 2,847,235 | 204,400,642 | 166,502,462 |
| VM | 3,070,855 | 2,847,448 | 204,942,882 | 167,015,024 |
| VN | 3,070,743 | 2,847,361 | 204,140,898 | 166,275,186 |

O4 omitted unsupported Flatten. Against UD, optimized VN eliminated all 32,468 `initialized_record` calls, 173,384 `struct.get` and 93,944 `ref.eq` operations while adding 32,468 `ref.cast` operations. ARM64 TurboFan constructor 313 grew from 1,228 to 1,808 B, 68 to 88 static stack references and 59 to 100 branches. The 4,788 B `initialized_record` helper no longer compiled during warm execution.

All variants matched ASTs, tokens and APIs raw and after O4. Mutations passed 518/522 with the same four `observePrototype` failures. Raw mutation modules were byte-identical for VM/UD and VN/VD, leaving the inline path uncovered by that suite. Dedicated runtime test #8084 exercised the fast path and shared miss, including a throwing getter.

**VK and VO.** Both runs timed the full uninstrumented held-out Acorn 8.16.0 self-parse on ARM64 Node 26.15.1 with V8 14.6.202.34 and the same frozen training profiles. Each process used 64 warmups and 54 blocks of two parses per lane, duplicating Wasm lanes and rotating order with alternating direction.

VK covered eight groups. Median wall times for UD/VD/VM/VN/V8 were 6.851/6.823/6.774/6.746/3.222 ms and thread CPU times were 6.822/6.818/6.756/6.728/3.227 ms. VN took 2.09930× V8 wall time (1.93434–2.13145×), saving 1.258% wall and 1.312% thread CPU against UD with 8/8 wins. VD and VM saved 0.368% and 0.929% wall against UD. VN took 0.082% longer than VM, leaving the incremental shape cache benefit unclear.

VO reordered duplicates across ten groups. Median UD/VN/V8 times in ms were 6.744/6.687/3.157 wall, 6.739/6.679/3.160 thread CPU and 7.109/7.036/3.184 process CPU. VN took 2.12467× V8 wall time (1.91011–2.14973×), still above the 2× target. Against UD, VN changed wall time by −1.207% (−2.993 to +0.678%, 9/10 wins) and thread CPU by −1.182%. Duplicate offsets were −0.714/−0.665%. A separate warm VN profile recorded 10,796 samples, with 14.60/8.12/2.66% in scanners 314/356/326 and 2.70% in constructor 313. Next carry typed scanner state directly across calls without copying cold bodies.

## VP–VT Scanner branch diagnostics

VP failed on nested metadata. VQ/VR instrumented 764 `if` and `br_if` predicates in post-O4 inputTJ with hints removed for counting and custom descriptors disabled. Warm esbuild/Axios totals of 2,862,529/4,550,558 matched censusTR exactly. VS retained expression evaluation but forced observed outcomes for 260 predicates invariant across cold and second parses on both projects with at least 100 observations overall (85 in scanner 314 and 175 in word 356 and finish 326). VT trapped on divergence instead. Both are unsafe training diagnostics. Every variant matched both training ASTs after the same Binaryen sequence as control (`precompute`, `vacuum`, `dce`, `remove-unused-brs`, `vacuum`). No production change or Acorn self-parse.

Ten groups rotated five lanes including duplicate controls, with 32 warmup and 40 measured blocks alternating projects and timing second parses on fresh instances. VS wall changes on esbuild/Axios were −3.20/−3.84% for scanner alone, −2.14/−1.61% for word and finish, and −4.99/−6.31% jointly (10/10 wins each, thread CPU −5.35/−6.24%, duplicate wall offsets +0.28/+0.25%). Joint VT changed wall time by −1.57/−0.42% (8/10 and 6/10 wins) and thread CPU by −0.43/−0.40%.

| Variant | ARM64 scanner trio bytes | Static stack references | Branch sites | Warm conditions, esbuild | Warm conditions, Axios |
| --- | ---: | ---: | ---: | ---: | ---: |
| Control | 47,840 | 2,741 | 3,004 | 12,802,165 | 16,189,097 |
| VS | 18,904 | 1,044 | 1,233 | 10,983,607 | 13,304,802 |
| VT | 26,440 | 1,196 | 1,771 | 13,348,622 | 17,064,148 |

VT added dynamic checks, so it cannot isolate the effect of smaller native bodies.

**VU.** Backward local liveness analysis over structured WAT and branch targets identified nine large, unvisited `if` arms with no live-out local writes or external jumps. Arm 406 needed the incoming value of `$7` before overwrite. A private post-O4 training copy outlined these arms while retaining all traps, branches and fallbacks. Both ASTs matched and dynamic counts equaled the VS control. Neither project exercised the outlined arms, leaving cold-path correctness unverified. ARM64 scanner code totaled 33,144 B, 2,062 static stack references and 1,963 branch sites (314, 356 and 326 respectively at 13,064/881/713, 15,976/957/980 and 4,104/224/270).

The ten-group VS protocol rotated duplicate controls, VU, joint VT and joint VS. Against control, VU changed esbuild/Axios wall time by −3.78/−0.35% (9/10 and 6/10 wins, ranges −23.76 to +0.38% and −2.22 to +2.84%) and thread CPU by −3.52/−0.61%. Duplicate wall offsets were −0.63/+0.39%. VT and VS wall changes were −1.31/−0.31% and −5.10/−5.50% respectively. Smaller bodies alone gave inconsistent gains. Leave production unchanged and investigate shared validation across dynamic checks.

## VX–WA Local website benchmark replay

VX used the Acorn 8.16.0 dynamic website driver with ES2022, seed 3780, the runtime suffix and original chunk assembly. Node 26.15.1 on ARM64 ran six rotated groups with duplicate main lanes, four warmup and ten measured blocks of 15 parses per lane. All checksums were 6,330. VN used existing frozen profiles where indicated, with the self-parse held out. These local results have not been published.

| VX lane | Median wall ms | Median thread CPU ms | Paired wall vs V8 | Wasm bytes |
| --- | ---: | ---: | ---: | ---: |
| Stock V8 | 3.6568 | 3.6089 | 1× | — |
| Main `16b7a835aa` | 17.3663 | 17.3225 | 5.1366× | 2,666,932 |
| VN unprofiled | 8.8811 | 8.8032 | 2.5899× | 2,497,090 |
| VN IR profiles | 8.8150 | 8.7041 | 2.5307× | 2,510,540 |
| VN full profiles | 7.4035 | 7.3346 | 2.1910× | 2,761,571 |

The website policy accepted main at O4 but downgraded both single-pass VN lanes to O2 because it did not recognize the warning about skipping Flatten for `br_on_non_null`. Full VN retained names and used branch hints and two O4 rounds without Flatten (paired range 1.8989–2.2413×). The main duplicate wall offset was −0.18%.

WA compared the same suffix across eight rotated processes, each with four warmup and ten measured batches of 15 parses. Node and native Porffor read the source once. Website Wasm built the base string once per batch. Porffor used `728a70c372c220cd3ec22f6e274879825e5198c5` with default `cc` because project pin `257e843` rejected the ESM import. Wall medians were 3.2932 ms for V8, 17.3359 for main, 7.2123 for full VN and 32.0111 for native Porffor. Paired ratios to V8 were 5.2268×, 2.1954× and 9.6406× respectively. Porffor took 4.4655× full VN time (4.1254–4.4735×). Timed runs checked checksums only. A separate unsuffixed comparison matched serialized AST and JSON for 41,890 tokens (label, start, end and value) byte for byte between Porffor and Node.

**WB.** The Porffor source build tested in WA matched both alpha-28 (released 2026-12-16) and upstream HEAD at verification. WB repeated VX with identical optimized VN code, stripping only `metadata.code.branch_hint` (2,761,571 to 2,751,064 B). Each block averaged two hinted copies and three unhinted copies separately before computing ratios. Across six groups, hints reduced wall time by 13.518% (11.62–16.09%) and thread CPU by 13.609%. The hinted copies measured 7.279 and 7.322 ms, while V8 took 4.011 ms versus 3.293 ms in WA. This slower reference leaves the sub-2× milestone unconfirmed.

## WD–WE Optimizer rounds and branch hint coverage

WD repeated VX in six rotated groups using the same early VN Wasm and IR profiles, with duplicate O2 controls and checksum validation only. Median wall/thread CPU times in ms were 8.5244/8.4297 at O2, 8.5589/8.4731 after one O4 round, 8.4074/8.3243 after two rounds retaining names, 7.2787/7.1908 with hints added to the same two-round output and 3.3192/3.3113 for V8. O4 omitted unsupported Flatten. Paired wall changes were +0.73% for one O4 round versus O2, −0.96% for two versus one and −12.74% for hints versus two unhinted rounds (−15.70 to −11.31%, thread CPU −12.90%). Hinted VN took 2.2061× V8 wall time (2.1378–2.2317×). Duplicate wall offset was +0.24%.

A separate warm ARM64 TurboFan comparison matched 287 functions. Adding hints raised instruction bytes from 2,390,260 to 2,395,068 and static stack references from 129,336 to 130,575 while branch sites fell from 155,336 to 154,272. The scanner trio grew from 46,584 to 47,416 B and from 2,502 to 2,720 stack references. Faster execution accompanied larger native bodies. These counts establish no specific microarchitectural cause.

WE tested only `regionTK-ctrl`. It learned opcode windows from `trainingMJ` without names, using 12, 6, 3 or 1 preceding opcodes and half as many following, rounded up. The first window with at least four non-null training directions required at least 90% agreement. Original, generic and merged profiles supplied 3,129, 24,157 and 24,923 hints. Generic directions conflicted at 32 of 2,363 overlaps. Explicit non-null directions took precedence. Across ten groups following VS, paired esbuild/Axios wall changes against original hints were +17.86/+20.03% without hints, +6.37/+8.39% with generic hints and +0.25/+1.03% merged. Merged thread CPU changed by +0.27/+1.01% and duplicate wall offsets were −0.25/−0.01%. Retain focused hints. No production change.

**WF.** This isolated local diagnostic applied frozen generic WE rules to stripped `webMain/out.wasm` without profile names or self-parse training. Adding 23,162 hints grew the module from 2,666,932 to 2,760,642 B. Removing the metadata reproduced the input byte for byte. Six groups repeated VX with duplicate main lanes and checksum validation only on the website suffix workload. Median wall/thread CPU times in ms were 3.3115/3.3082 for V8, 17.1254/17.0819 for main, 14.7690/14.7238 for main with generic predictions, 8.5566/8.4913 for VN at O2 with IR profiles and 7.3672/7.2836 for full VN. Generic hints reduced paired main wall time by 14.08% (12.21–14.80%) and thread CPU by 14.17%. The duplicate wall offset was −0.27%. Paired wall ratios to V8 were 5.1422× for main, 4.4502× for hinted main and 2.1970× for full VN. These figures describe a local experiment only.

## WG–WL External-only Acorn input

WG–WH integrated opt-in `wasmBranchContexts` after optimization for stripped modules without function names. The API reproduced WF byte for byte. Both test groups (16 and 8) and TS7 passed. The earlier embedded WG trial used 24,764 hints and 2,880,406 B, matched 23 ASTs, 41,890 tokens and both APIs, and passed 518/522 mutations with the same four prototype failures. No embedded timings carry forward.

WI–WL loaded the complete unchanged source before timing via `resetSource`, `appendSourceUnit` and `finishSource`. The driver contains no self-source fixture or suffix. The static Acorn lane is disabled. The local website driver measured 2,079,305 B and returned checksum 422. Two named Unicode tables accounted for three 128-character prefix matches. In the separate Prepared corpus driver, `parseModule` returns an AST handle valid until the next `parseModule` or `releaseAstHandles`. The module shrank from 2,385,596 B raw to 2,164,415 B with two O4 rounds omitting unsupported Flatten and frozen named trainingMJ branch hints. No other optional IR profiles were enabled. Both stages matched 23 ASTs, 41,890 tokens through EOF, two APIs and three input replacement cases.

Six rotated groups used 48 warmups and 36 blocks of two parses per lane with duplicate Wasm and stock V8. Warm Wasm/V8 wall medians were 7.4234/3.1226 ms, paired 2.39465× (2.19989–2.40774×, duplicate offset +0.083%). Thread CPU medians were 7.4143/3.1259 ms, paired 2.38654×. The separate one-time UTF-16 transfer took a median 19.49 ms. Different drivers and flags preclude inferring a regression against embedded VN. Next reduce upload cost and retest full IR profiles on the external driver.

## WN–WU External input transfer and string representation

WU measured unchanged external Acorn without a suffix in eight rotated groups, each with 48 warmups and 36 blocks of two samples per lane, duplicating every Wasm variant. All used two O4 rounds without unsupported Flatten and the frozen named branch profile. WO added frozen field order, cold region, call target and truthiness profiles to WK. WR added uploads in batches of 32 UTF-16 code units with a scalar tail. WT also materialized a flat view once with `slice(0)` in `finishSource`.

| Build | Warm wall / thread CPU ms | Paired wall vs V8 | First upload per fresh process ms | Raw / optimized bytes | Raw / optimized dynamic operations |
| --- | ---: | ---: | ---: | ---: | ---: |
| WK | 7.58284 / 7.56462 | 2.36460× | 19.736 | 2,385,596 / 2,164,415 | 206,248,189 / 172,209,706 |
| WO | 7.20371 / 7.17269 | 2.23729× | 19.614 | 2,406,487 / 2,181,122 | 208,717,860 / 170,122,878 |
| WR | 7.13021 / 7.12531 | 2.22961× | 6.504 | 2,408,726 / 2,182,265 | 208,717,860 / 170,122,878 |
| WT | 6.77662 / 6.76563 | 2.10906× | 6.961 | 2,410,551 / 2,183,902 | 204,140,927 / 166,275,199 |
| Stock V8 | 3.21982 / 3.22425 | 1× | — | — | — |

WT saved 4.353% paired wall time against WR in eight of eight groups and 4.349% thread CPU. Against WK the savings were 10.559% and 10.367%. WT’s duplicate wall offset was +0.408%. Its paired wall ratio ranged from 1.91787× to 2.17271×, leaving both sub-2× performance and parity unconfirmed. WX separately measured uploads on fresh instances of already warm modules (four warmups, 20 measurements). WO/WR/WT took 13.566/1.519/1.864 ms. Every build matched 23 ASTs, 41,890 tokens, both APIs and three input replacement checks before and after optimization.

From WR to WT, non-flat helper calls fell from 84,316 to 21, direct calls from 2,482,938 to 2,271,472 and `ref.test` from 5,862,780 to 5,480,694. Indirect calls stayed at 5,783 and allocations at 121,380. Across 273 matched warm TurboFan functions, instruction bytes fell from 2,321,116 to 2,278,236 and static stack references from 126,396 to 124,689. In a separate diagnostic CPU profile of 11,266 samples, scanners 314/356/326 accounted for 13.49/8.37/2.80% and GC for 2.29%.

## XA–XE Discarded closure casts

Warm esbuild and Axios runs of named post-O4 regionTK-ctrl executed 933,426 casts to closure base `$7`, immediately discarding 765,533 results. Of 404 WAT `drop(cast(local))` sites, 307 immediately followed a successful `ref.test` inside its then-arm on the same local or tee, with subtyping established through declared ancestors (596,820 casts). The other 97 sites lacked this local proof (168,713 casts). All variants were reassembled with `wasm-as` and custom descriptors disabled. Both training ASTs matched. Removing unproved casts was unsafe. No held-out run or production change.

Ten groups alternated projects with duplicate controls, 32 warmups and 40 measured second parses on fresh instances. Paired wall/thread CPU changes on esbuild and Axios were +0.05/+0.07% and −1.05/−1.04% for locally proved removals, +0.23/+0.21% and −0.82/−0.53% for the unproved remainder alone, and −1.91/−1.87% and −0.65/−0.65% for all sites. Duplicate wall offsets were −0.10/+0.36% with substantial scatter. Locally proved removals reduced ARM64 code across 278 matched functions from 2,849,160 to 2,834,272 B and the scanner trio from 47,840 to 47,784 B. Next combine method lookup, target validation and dispatch.

## XF–XJ Private method subtype matching

XG extended private method subtype matching to `local.tee` followed by a reload of the same local at the same miss depth. All seven focused tests passed. Compared with WT, XG removed 13 additional tag comparisons both raw and after O4, including three in closure 314 and five in 204 after O4. Raw/O4 sizes were 2,410,372/2,183,682 B. Warm operations fell from 204,140,927 to 203,214,959 raw and from 166,275,199 to 165,362,491 after O4, including 154,328 fewer of each `br_if` and `struct.get` and 112,431 fewer casts after O4. Across 270 common TurboFan bodies, instruction bytes fell from 2,256,956 to 2,254,456 and static stack references from 123,557 to 123,422. Both stages matched 23 ASTs, 41,890 tokens, two APIs and three runtime input replacements. Mutations passed 518/522 with the same four failures (`observePrototype0` through `observePrototype3`).

XH followed WU for eight groups with duplicate WT and XG lanes plus stock V8. Median WT/XG/V8 times in ms were 6.73750/6.67763/3.16843 wall and 6.71381/6.65600/3.17188 thread CPU. Paired XG/V8 ratios were 2.09623× wall (1.84025–2.11809×) and 2.09270× thread CPU. Against WT, XG changed paired wall time by −0.659% (−1.796 to +0.181%) and thread CPU by −0.726%. Duplicate wall offsets were +0.306/+0.428% with individual deviations up to ±2.8%. The speed effect remains inconclusive.

XJ counted 1,439,993 descriptor value reads, 614,944 flag reads and 417,069 value stores in scanner closures 314/356/326 on optimized externalXG. Grammar closures 158/170/164/166/172/165 accounted for 720,535 value reads. This held-out diagnostic measures operation counts only and cannot attribute CPU time.

## XK–XP Repeated reads and descriptor flags

Warm flowUL training traces on esbuild/Axios counted 1,768,749/2,545,915 descriptor value reads. Of these, 1,627,325/2,342,613 repeated a read of the same descriptor since its last payload store, including 773,537/1,161,373 across different reader functions. The trace ignored metadata writes and cannot prove reuse safe. Removing all 164 matched local mask-136 guards broke both ASTs, so this variant was never timed. Restricting removal to 24 guards immediately followed by a non-null or type check with the same exit (111,729/155,486 warm visits), removing 307 XC-proved discarded casts and combining both changes each matched both training ASTs. Guard removal still requires proving the `local.tee` destination dead on a miss and the null accessor invariant.

XP rotated ten groups with duplicate controls, 32 warmup and 40 measured blocks alternating projects, timing second parses on fresh instances. Paired wall changes on esbuild/Axios were −0.22/−0.13% for local guards, −0.10/−0.67% for casts and −1.25/−0.46% combined (ranges −11.04 to +1.28% and −2.08 to +1.44%). Combined thread CPU changed by −1.38/−0.49% and duplicate wall offsets were +0.33/−0.17%. High scatter limits interpretation. Stop isolated flag tuning. No production change or held-out run.

## XQ–XW Descriptor sources and configuration branches

XR/XT instrumented entry and normal exit for 1,285 training functions. Metadata or value writes reset descriptor history, with the current store counted as a source. Warm stacks balanced. Of 1,768,749/2,545,915 esbuild/Axios payload reads, the nearest active source was local for 152,846/167,897, in the parent for 67,736/100,445, two to four frames away for 231,005/354,216 and deeper for 302,775/532,999. All sources had returned for 1,004,530/1,379,341 reads and 9,857/11,017 were initial reads. These observations cannot establish safe reuse.

XU probed 111 nested reads. XV substituted observed constants in training WAT at 57 i31 sites and two i32 predicate sites reached in all four cold/warm runs (50,425/78,246 combined warm executions). This unsafe diagnostic matched both training ASTs in every lane. Under XP’s protocol, paired esbuild/Axios wall changes were −2.40/−0.50% for numeric sites, +0.29/−0.21% for predicates and −1.37/−2.25% combined (ranges −3.72 to −0.27% and −18.11 to −0.99%, 10/10 wins each). Combined thread CPU changed by −1.47/−2.40% and duplicate wall offsets were −0.16/−0.04%.

Wasm shrank from 3,730,514 to 3,724,529 B. Across 278 matched ARM64 TurboFan bodies, instruction bytes fell from 2,851,016 to 2,727,612, static stack references from 161,548 to 155,056 and branch sites from 178,847 to 170,176. Closures 54 and 155 shrank most, by 54,676 and 27,384 B respectively. No production change or held-out test. Explore specialized versions of large regions guarded by stable configuration, preserving the general fallback.

## XX–YD and YF External profile refresh

Only two of 215 mainML bodies matched XX before field ordering with outlining disabled. XG outlined zero regions. The new `tests/dogfood/wasmgc-cold-if.ts` modes `--external-cold-profile pre-field-order.wasm cold.json` and `--external-branch-profile named-optimized-plain.wasm hints.json` reproduced all three experimental profiles byte for byte. All 18 focused tests passed. Training uploaded SHA-verified esbuild and Axios through the same module’s `parseSelf` entry (counts 123/1), excluding the self-parse. The cold profile covered 1,676 sites in 210 functions. Of 57 raw helpers, 32 remained after two O4 rounds without Flatten.

| Build | Refreshed profiles | Hints | Optimized bytes | YB median wall ms |
| --- | --- | ---: | ---: | ---: |
| XG | Neither | 2,923 | 2,183,682 | 6.60838 |
| XY | Branch only | 3,356 | 2,185,541 | 6.51674 |
| YA | Cold only | 2,804 | 2,170,158 | 6.61317 |
| XZ | Both | 3,356 | 2,172,481 | 6.45472 |
| Stock V8 | — | — | — | 3.29515 |

All four optimized builds and raw XZ (2,405,936 B) matched 23 ASTs, 41,890 tokens, two APIs and three input replacements. YB followed WU for eight groups. Paired wall changes against XG were XY −1.943%, YA +0.042% and XZ −1.968% (thread CPU −1.857%). XZ versus XY changed wall time by −0.640% (−1.754 to +0.866%). XZ/V8 was 1.96294× wall (1.84296–2.07189×) and 1.96088× thread CPU.

YF ran 12 groups with 80 warmups, 48 paired blocks, duplicate XG and XZ lanes and stock V8. XG/XZ/V8 medians in ms were 6.52751/6.41858/3.14855 wall and 6.50375/6.40975/3.152 thread CPU. Paired XZ/V8 was 2.04565× wall (1.88965–2.06961×) and 2.04174× thread CPU. XZ saved 1.585% wall and 1.527% thread CPU against XG, with duplicate wall offsets −0.056/+0.171%. Descriptively across the two protocols, XZ beat XG in all 20 groups (median −1.828% wall) but fell below twice V8 time in only six. Median XZ/V8 was 2.04154× wall and 2.03792× thread CPU.

YD matched 268 TurboFan bodies. XG to XZ reduced instruction bytes from 2,249,436 to 2,155,456, static stack references from 123,544 to 119,032 and branch sites from 146,171 to 138,994. The scanner trio shrank from 47,104 to 36,840 B and six grammar bodies from 109,304 to 105,196 B. XZ executed 203,214,964 raw operations (+5) and 165,368,623 optimized (+6,132), including 2,271,473 direct calls (+1), 5,783 indirect calls and 121,380 allocations. Refreshed branch hints accounted for most of the measured speed gain. Cold outlining primarily reduced code size.

YE trained the separate mutation module only on its own esbuild/Axios case 0/1 exports, excluding self-parse input (207 cold-profile functions, 58 outlined raw helpers and 3,373 optimized hints), and passed 518/522 cases both raw and after O4 with only the pre-existing `observePrototype` 0–3 failures.

## YH–YU ExternalXZ training diagnostics

YH found that 3,356 baseline hints covered 25,064,647 of 31,103,033 pooled warm esbuild/Axios branch visits, with 23,271 opposite outcomes. YQ isolated each lane in a fork across six groups with 48 warmups, 32 two-parse blocks per project and duplicate baseline lanes. Median esbuild/Axios wall changes were +0.56/+1.37% for mid (447 extra hints), −0.58/+0.91% for sparse (1,395) and −0.43/+0.86% for pooled (1,078).

YJ–YP tried Binaryen 132 passes before two O4 rounds with refreshed hints. The heap passes (`heap-store-optimization`, `heap2local`, `vacuum`) saved 214/164 raw dynamic allocations, but all optimized variants executed 69,574/80,200 allocations. Adding closed-world `abstract-type-refining`, `type-refining`, `global-refining`, `signature-refining`, `local-subtyping`, `cfp`, `gsi` and `optimize-casts` grew hinted O4 output from 2,172,481 to 2,217,458 B and added 589,128/820,060 operations. All four variants matched both exact ASTs (12,438/19,754 nodes). YQ wall changes were +0.24/+1.29% for round-trip alone, +0.22/+0.50% for heap and +0.61/+0.99% combined, with duplicate offsets +0.46/−0.24%.

YR traced 21,076/25,508 ordinary insertion descriptor allocations to `push`. YS added an empty-slot fast path in post-O4 WAT. YT repeated the fork protocol for eight groups against duplicate reassembled controls. Wall changes were −0.10/+0.24% with the original hash call and −0.06/+0.29% with a cached hash (duplicate offsets +0.60/+0.08%). The cached path matched both ASTs and hit 4,868/6,646 times, saving 111,106/137,336 operations and 14,604/19,938 calls without changing allocation counts. No production change or held-out run.

## YV–YZ Tail-call diagnostics

A training-only post-O4 binary rewrite converted direct calls immediately followed by `return` or only `end` opcodes to `return_call`, preserving module length and hints. It excluded functions containing `try` or `try_table` and one incompatible site in function 179 that failed validation (684 visits). Validation alone cannot establish semantic equivalence. Hot sites (≥500 pooled warm visits), large targets (>250 body bytes and >100 visits) and all valid candidates accounted for 404,039, 309,002 and 413,680 pooled dynamic conversions respectively. All variants matched both training ASTs.

YX repeated YT’s isolated eight-group protocol. Median wall/thread CPU changes on esbuild and Axios were +0.10/+0.10% and −0.21/−0.36% for hot sites, −0.14/−0.10% and −0.52/−0.56% for large targets (4/8 and 8/8 wall wins), and −0.16/−0.15% and −0.06/−0.06% for all sites. Duplicate offsets were +0.52/+0.52% and +0.35/+0.46%. On warm Axios, the large-target variant reduced ARM64 instruction bytes across 258 common TurboFan bodies from 2,117,488 to 2,117,132 while static stack references rose from 117,114 to 117,137. The scanner trio shrank from 45,224 to 45,160 B and six grammar bodies stayed at 107,184 B. No general win or held-out run. Defaults remain unchanged.
