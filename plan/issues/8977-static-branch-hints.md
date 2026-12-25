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
  applied as before. Without either, the static hints are applied, if the caller
  asks for them. `requestedOptimization` asks for them on linear memory.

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

1. An arm that ends in `unreachable`, `throw`, `rethrow` or `throw_ref` is
   unlikely. The `unreachable` that wasm-opt writes behind the end of a block that
   never goes on counts only where that block itself ends so. Otherwise a loop
   that is left by `return` would be rare.
2. The body of a loop, `loop … if (more) { … br $loop } end`, is likely where it
   holds the only call. Rule 4 alone would call the body of every loop with a call in
   it rare, which is wrong in 96 % of the cases. That made `bench_string` on WasmGC
   19 % slower. On linear memory none of the programs here shows a difference; the
   rule stays, because the wrong guess is known to be able to hurt.
3. The comparison with a constant in front of it answers what it usually does. A
   kind (an i32) is the expected one: `i32.eq` is likely. A whole value (an i64 on
   linear memory) is not the exception, null: `i64.eq` is unlikely. `i64.lt_u`
   asks for the common small numbers, a small integer among the values or a double
   with a small exponent: likely.
4. Where exactly one arm holds a call, that arm is unlikely.

A `br_if` that carries a value, `x; test; br_if; drop`, is likely: it leaves a
block early with the result of its quick test. No other `br_if` gets a hint.

**Where the rules come from.** A trained profile, with all it can do, makes Acorn on
linear memory 34 % faster at O4. (The 28 % above are its hints alone, on an older
module.) Its branch hints alone give 27 %, the hot calls the rest; the cold arms and
typed branches give nothing here. A first version with rules 1, 2 and 4 gave 9 %,
the rules above give 15 %.
The trained directions, put into the static hints class by class, showed what was
missing: the comparisons and the `br_if` that carries a value.

**What each comparison is worth.** Seven comparisons were candidates. Each was left
out of the full set in turn; the table shows how much slower the program gets
without it, in percentage points (median of 6 process groups, Acorn 3 or 4).
An empty cell was not measured.

| Without | Acorn, linear | richards, linear | raytrace, linear | crypto, linear | Acorn, WasmGC | raytrace, WasmGC | crypto, WasmGC |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `i32.eq` | 2.4 | 3.1 | −1.4 | −0.0 |  |  |  |
| `i64.lt_u` | 1.1 | 2.0 | −0.1 | 1.1 | 0.6 | −0.2 | 1.0 |
| `i64.eq` | 0.8 | 1.7 | 0.7 | −0.2 |  |  |  |
| `i32.ne` | 0.4 |  |  |  |  |  |  |
| `i32.gt_u` | 0.8 |  |  |  | 0.4 |  |  |
| `i64.ne` | 0.9 |  |  |  |  |  |  |
| `ref.is_null` |  |  |  |  | 0.1 | −1.1 | 0.9 |

The first three are worth 1.7 to 3.1 points somewhere, so they stay. The other four
stay below 1 point each, and are left out. In one run with both sets that costs
richards on linear memory 1.3 points, the other programs nothing clear.

**Only linear memory gets them.** Change of CPU time against the same O4 module
without hints, in percent. Negative is faster. Median of 4 to 8 process groups, their
middle half in square brackets. x64, Node 25.9.0, 24 December 2026, 23:30 to 24:00
in Berlin, shared 4-core box with the other jobs held back. The Octane programs are
built from main with the Acorn stack (PR 8393) and the private values (PR 8631).

| Program | Linear memory | WasmGC |
| --- | ---: | ---: |
| Acorn | **−15.4** [−16.0 … −15.1] | −0.4 [−1.4 … 0.0] |
| richards | **−17.4** [−19.0 … −11.8] | 0.6 [−0.5 … 2.3] |
| deltablue | **−13.1** [−15.2 … −10.1] | not measured again |
| raytrace | **−4.4** [−7.2 … −3.2] | 0.4 [−0.6 … 0.5] |
| crypto | −2.3 [−3.3 … 2.6] | 1.8 [−1.7 … 3.4] |
| navier-stokes | 2.4 [−1.8 … 3.7] | **3.6** [1.7 … 5.0] |
| `bench_string` | −0.4 [−0.8 … 0.1] | **−16.7** [−24.4 … −11.9] |

On the main of the afternoon, WasmGC still gained 1 to 3 % on the Octane programs.
On the main of the evening that is gone, and navier-stokes gets slower: 2.6, 3.6 and
5.3 % in three runs. There 99 % of the executed hints are right, and hints from a
count of the real run make it slower, too, by 2.1 % [0.4 … 4.7]. So it is what V8
makes of the function with the solver's inner loop, and no rule can repair it. Without
the rule for an arm with the only call, where that arm is the else, navier-stokes loses
0.9 %, but `bench_string` gains nothing and richards loses 3 %. One small benchmark does not
pay for 10 % more download, so WasmGC modules stay as they were.

The same change on linear memory was −5.0 % for richards and −3.2 % for deltablue in
the afternoon. The likely reason is PR 8631: with the private values a type test
compares with a constant, which is what the rules read.

A build with `prefer: "compact"` gets no hints: they only cost it size.

**How often a rule is right**, over the executed branches (`if` and `br_if`) of the
seven programs on both backends:

| Rule | Covers, mean | Right |
| --- | ---: | ---: |
| 1, an arm abandons the function | 9.8 % | 100 % |
| 2, the body of a loop | 1.4 % | 96 % |
| 3, `i32.eq` with a constant | 7.6 % | 80 % |
| 3, `i64.eq` with a constant | 3.5 % | 99 % |
| 3, `i64.lt_u` with a constant | 2.5 % | 98 % |
| 4, the only call | 22.1 % | 77 % |
| a `br_if` that carries a value | 0.2 % | 98 % |

**Left out**

- Every other `br_if`: not taken in 91 % of the cases, 24 % of the executed
  branches, and worth no time. On Acorn 16.7 against 16.1 % on linear memory; on
  WasmGC richards and deltablue lose what the other rules gain. The arm of an
  `if` can move out of the way of the hot code, the target of a `br_if` is a merge
  point that other paths share.
- `ref.is_null; i32.eqz`, which wasm-opt leaves of `if (x !== null)`: 34 to 97 %
  right, depending on the program.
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
| Acorn, linear | 27,576 | 1,316 | 1,923,713 bytes | 113,265 bytes (5.9 %) | 16.7 % | 60 ms |

The offsets compress badly. The load-time programs of `benchmarks/results/loadtime`
are WasmGC modules and do not change.

**Tools that read optimized modules.** The branch trainer
(`tests/dogfood/wasmgc-cold-if.ts`) refused a module with hints. It now drops them
first, so an O4 module can still be trained on.

**Limits**

- A wrong guess costs time. A program whose hot path is the arm with the call
  can get slower. A trained profile is still far better.
- A trained profile that covers only part of a module gets no static hints for
  the rest. One that does not fit at all is reported, and the static hints apply.
- An instruction that the decoder does not know costs the whole module its
  hints. The only sign is that `branchHints` is absent from the result, as it also
  is where an earlier run left its hints.
- `--package-linking merge` runs wasm-opt on its own: the merged bundle keeps the
  hints of its parts and gets no new ones.
- Not timed on ARM64.
