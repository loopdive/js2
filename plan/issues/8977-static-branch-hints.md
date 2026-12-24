---
id: 8977
title: "Branch hints from the code itself when there is no trained profile"
status: done
completed: 2026-12-24
sprint: current
created: 2026-12-24
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [7682, 8461, 8603]
assignee: "ttraenkler/claude"
---

# Branch hints from the code itself when there is no trained profile

## Evidence

A trained profile makes Acorn 28 % faster, but it needs a training run, so only
the benchmark builds have one. An experiment on 24 December 2026 (x64, CPU time
per parse, Acorn on linear memory) gave directions from simple rules about the
code and reached 11 %, 3 points of which came from inlining small functions
first.

## Implementation Plan

**Target structure**

- `src/emit/static-branch-hints.ts` (new, next to `hot-calls.ts`,
  `typed-branches.ts` and `cold-arms.ts`): one function from a decoded function
  to one direction per `if` and `br_if`. It folds over the opcode list that
  `branch-hints.ts` already decodes. No parser, no writer, no module state.
- `src/emit/branch-hints.ts`: `applyStaticBranchHints(binary)` joins the decoder,
  the rules and the existing `writeBranchHints`. `inspectCode` mixes three
  concerns (what a trained profile requires of a module, the name section, the
  code section). Split it, so that the rules use the code section alone: they
  need no names and accept imports, whose functions come first in the numbering
  of the hint section.
- `src/optimize.ts`: after the last wasm-opt round, a profile or contexts are
  applied as before. Without either, the static hints are applied.

**Rules.** The candidates are those of the experiment. A rule stays only if it
pays on its own or in combination, on more than Acorn.

**Behaviour**

- A trained profile keeps priority, also over static hints that an earlier
  optimizer run left in the module (Binaryen carries them along).
- Like the profiles, the rules fail closed: on an unknown opcode the decoder
  throws and the optimized module ships as it is. There is no warning, because
  nobody asked for these hints, and the npm report counts a warning as a failed
  optimizer level.

**Acceptance criteria**

- One test row per rule and arm, the priority of a profile, imports, and equal
  results with and without hints.
- Time per rule and together for Acorn on both backends and at least four other
  programs; size of the section and compile time for Acorn.
- Code quality: no second decoder or section writer, `inspectCode` split by
  concern, no option that only an experiment uses.

## Result

**The rules.** For an `if`, the first that applies decides:

1. An arm that ends in `unreachable`, `throw` or `throw_ref` is unlikely.
2. The body of a loop, `loop … if (more) { … br $loop } end`, is likely where it
   holds the only call. Without this rule, rule 4 calls the body of every loop
   with a call in it rare, and `bench_string` on WasmGC gets 19 % slower.
3. The comparison in front of it answers what it usually does. A program
   compares a kind (an i32) with the one it expects: `i32.eq` with a constant is
   likely, `i32.ne` and `i32.gt_u` are not. It compares a whole value (an i64 on
   linear memory) with an exception, undefined, null or a hole: `i64.eq` is
   unlikely, `i64.ne` likely. Numbers are the lowest i64, so `i64.lt_u` is
   likely. `ref.is_null` is unlikely.
4. Where exactly one arm holds a call, that arm is unlikely.

A `br_if` that carries a value, `x; test; br_if; drop`, is likely: it leaves a
block with an answer that was found at once. No other `br_if` gets a hint.

**Where the rules come from.** A trained profile makes Acorn on linear memory 34 %
faster at O4. Its branch hints alone give 27 %, the hot calls the rest; the cold
arms and typed branches give nothing here. A first version with rules 1, 2 and 4
gave 9 %. The trained directions, put into the static hints class by class, showed
what was missing: the comparisons and the `br_if` that carries a value. With
them the static hints give 16 %.

**Time.** Change of CPU time against the same O4 module without hints, in percent.
Negative is faster. Median of all process groups, their middle half in square
brackets, their number in round ones. All programs compile on the Prepared path. x64, Node 25.9.0,
24 December 2026, shared 4-core box with the other jobs held back. The base of all
but Acorn is the mean of two lanes with the same bytes.

| Program | Rules 1, 2, 4 | All rules |
| --- | ---: | ---: |
| Acorn, WasmGC | −0.8 [−1.3 … −0.7] (5) | **−1.6** [−2.0 … −1.5] (5) |
| Acorn, linear | −8.6 [−8.9 … −8.4] (4) | **−15.8** [−16.4 … −15.3] (4) |
| richards, WasmGC | −3.5 [−4.7 … −2.6] (24) | **−3.9** [−4.7 … −3.1] (18) |
| richards, linear | −1.1 [−1.4 … 0.3] (12) | **−7.7** [−8.5 … −7.3] (6) |
| deltablue, WasmGC | −2.4 [−3.7 … −0.8] (24) | **−1.1** [−2.3 … −0.1] (18) |
| deltablue, linear | −2.8 [−3.5 … −2.1] (12) | **−3.8** [−4.6 … −2.8] (6) |
| raytrace, WasmGC | −2.9 [−3.7 … −2.5] (12) | **−4.9** [−5.7 … −4.6] (6) |
| raytrace, linear | −7.1 [−7.9 … −6.7] (12) | **−7.9** [−8.9 … −7.8] (6) |
| crypto, WasmGC | −1.1 [−2.2 … −0.3] (12) | **−1.6** [−1.9 … −1.1] (6) |
| crypto, linear | 0.0 [−1.1 … 0.7] (12) | **−1.6** [−2.5 … −1.4] (6) |
| `bench_string`, WasmGC | −23.6 [−25.6 … −21.9] (12) | **−30.4** [−32.3 … −27.3] (6) |
| `bench_string`, linear | −0.7 [−1.3 … −0.1] (12) | **−2.2** [−2.2 … −1.7] (6) |
| `bench_fib`, WasmGC | −1.2 [−1.9 … −0.8] (12) | **−1.1** [−1.8 … −0.4] (6) |
| `bench_fib`, linear | 1.3 [0.3 … 2.9] (12) | **−0.2** [−0.3 … 0.1] (6) |

Two lanes with the same bytes differ by up to 1 % on average and up to 3 % in one
run, so a difference below about 2 % says little. richards and deltablue on
WasmGC gain nothing from the new rules. Not in the table: splay (same bytes
differ by up to 30 % on WasmGC, and it traps on linear memory with and without
hints) and regexp (wasm-opt O4 runs into its 10-minute limit).

**How often a rule is right**, over the executed branches (`if` and `br_if`) of the
seven programs on both backends:

| Rule | Covers, mean | Right |
| --- | ---: | ---: |
| 1, an arm abandons the function | 10.0 % | 99 % |
| 2, the body of a loop | 1.5 % | 96 % |
| 3, `i32.eq` with a constant | 7.6 % | 80 % |
| 3, `i32.ne` with a constant | 1.5 % | 97 % |
| 3, `i32.gt_u` with a constant | 1.0 % | 94 % |
| 3, `i64.eq` with a constant | 3.5 % | 99 % |
| 3, `i64.ne` with a constant | under 0.1 % | 82 % |
| 3, `i64.lt_u` with a constant | 2.5 % | 98 % |
| 3, `ref.is_null` | 4.5 % | 88 % |
| 4, the only call | 18.0 % | 73 % |
| a `br_if` that carries a value | 0.2 %, Acorn 3 % | 98 % |

**Left out**

- Every other `br_if`: not taken in 91 % of the cases, 24 % of the executed
  branches, and worth no time. On Acorn 16.7 against 16.1 % on linear memory; on
  WasmGC richards and deltablue lose what the other rules gain. The arm of an
  `if` can move out of the way of the hot code, the target of a `br_if` is a merge
  point that other paths share.
- `i32.or`, one of several exceptions: right in 92 % of the cases, no measurable
  time.
- The body of a loop without a call: right in 44 %.
- Calls that never return: only Acorn has any (620 sites), and the gain is within
  the noise. The rule needs the call targets and a pass over the whole module.
- Arms that end in a return: mostly a coin toss, and the times are mixed.
- Direction of a backward `br_if`: 7 to 17 sites per module, no effect.
- Inlining small functions, 3 points of the experiment's 11 %: a different
  optimization that changes the code, so not part of these hints.

**Size and compile time, O4**

| | Hints | Functions | Module before | Section | With gzip | Time to add |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Acorn, WasmGC | 22,128 | 949 | 1,666,272 bytes | 90,126 bytes (5.4 %) | 15.2 % | 47 ms |
| Acorn, linear | 27,764 | 1,317 | 1,923,713 bytes | 113,995 bytes (5.9 %) | 16.8 % | 54 ms |

The offsets compress badly. The seven programs of `benchmarks/results/loadtime`
grow by 9.6 to 10.8 % with gzip. The benchmark gate allows 12 %.

**Tools that read optimized modules**

- The branch trainer (`tests/dogfood/wasmgc-cold-if.ts`) refused a module with
  hints. It now drops them first, so an O4 module can still be trained on.
- The entry census (`scripts/wasm-census/instrument.mjs`) refused every
  `metadata.code.*` section. It now drops the branch hints and refuses the rest.

**Limits**

- A wrong guess costs time. A program whose hot path is the arm with the call
  can get slower. A trained profile is still far better.
- A trained profile that covers only part of a module gets no static hints for
  the rest. One that does not fit at all is reported, and the static hints apply.
- An instruction that the decoder does not know costs the whole module its
  hints. The only sign is that `branchHints` is absent from the result.
- `--package-linking merge` runs wasm-opt on its own: the merged bundle keeps the
  hints of its parts and gets no new ones.
- Not timed on ARM64.
