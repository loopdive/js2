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

The two rules that pay ship, plus one exception that the measurements asked for:

1. An arm that ends in `unreachable`, `throw` or `throw_ref` is unlikely.
2. Otherwise, where exactly one arm of an `if` holds a call, that arm is
   unlikely.
3. Except the body of a loop, `loop … if (more) { … br $loop } end`: it is the
   likely arm. Without this exception, rule 2 calls the body of every loop with
   a call in it rare, and `bench_string` on WasmGC gets 19 % slower.

**Time per rule.** Change of CPU time against the same O4 module without hints,
in percent. Negative is faster. Mean of all process groups ± 2 standard errors.
All programs compile on the Prepared path. x64, Node 25.9.0, 24 December 2026,
shared 4-core box with the other jobs held back. The base is the mean of two
lanes with the same bytes.

| Program | trap | call | `br_if` not taken | trap + call | + `br_if` | shipped |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Acorn, WasmGC | 0.1 ± 1.1 | −2.0 ± 1.0 | −0.8 ± 1.5 | −2.4 ± 0.8 | −3.3 ± 0.9 | **−2.8 ± 1.1** |
| Acorn, linear | −6.7 ± 0.3 | −4.7 ± 0.5 | −0.7 ± 0.4 | −8.6 ± 0.4 | −8.4 ± 0.4 | **−8.6 ± 0.3** |
| richards, WasmGC | −0.3 ± 0.7 | −3.6 ± 0.9 | −1.1 ± 0.7 | −3.8 ± 0.5 | −2.6 ± 0.8 | **−4.0 ± 0.7** |
| richards, linear | −0.1 ± 0.7 | 2.6 ± 0.5 | 0.1 ± 1.6 | −0.4 ± 0.4 | −1.4 ± 0.6 | **−0.3 ± 0.7** |
| deltablue, WasmGC | −0.2 ± 1.0 | −1.0 ± 1.2 | 1.6 ± 0.8 | −1.7 ± 0.6 | 0.8 ± 0.7 | **−1.9 ± 0.8** |
| deltablue, linear | −2.0 ± 0.8 | 0.1 ± 1.0 | −0.1 ± 0.4 | −2.7 ± 0.4 | −2.0 ± 0.6 | **−2.2 ± 0.3** |
| raytrace, WasmGC | −0.4 ± 0.8 | 2.1 ± 0.9 | 2.0 ± 0.7 | −0.8 ± 0.8 | −0.4 ± 1.1 | **−3.0 ± 0.9** |
| raytrace, linear | −4.4 ± 0.6 | −1.6 ± 0.8 | −0.8 ± 1.2 | −7.1 ± 0.4 | −7.1 ± 0.7 | **−6.8 ± 0.6** |
| crypto, WasmGC | −0.2 ± 0.6 | −0.6 ± 0.7 | 0.2 ± 1.8 | −1.3 ± 0.5 | 0.2 ± 1.1 | **−0.2 ± 2.3** |
| crypto, linear | −1.1 ± 0.3 | −0.5 ± 0.4 | −0.2 ± 0.8 | 0.2 ± 0.5 | −0.1 ± 0.7 | **−0.7 ± 0.9** |
| Mean of the ten | −1.5 | −0.9 | 0.0 | −2.9 | −2.4 | **−3.1** |
| bench_string, WasmGC | 0.7 ± 3.5 | 14.4 ± 4.4 | | 19.2 ± 4.7 | 19.3 ± 7.8 | **−22.5 ± 3.2** |
| bench_string, linear | 0.0 ± 1.4 | −0.1 ± 1.2 | | −0.4 ± 1.0 | −0.6 ± 0.9 | **−0.9 ± 0.8** |
| bench_fib, WasmGC | −5.0 ± 0.7 | −2.5 ± 1.0 | | −1.8 ± 0.6 | −1.8 ± 0.9 | **−1.4 ± 0.3** |
| bench_fib, linear | −0.5 ± 1.1 | 0.8 ± 1.1 | | 0.4 ± 1.3 | 0.7 ± 1.3 | **1.7 ± 0.8** |

`bench_fib` on linear memory gets slower. richards on linear memory and crypto
gain nothing measurable. Differences below about 2 % between two columns say
little: two lanes with the same bytes differ by that much between runs. A small
program can also move with the code layout alone: `bench_fib` on WasmGC gets 5 %
faster from trap hints although it never runs a branch that has one. The
columns come from different numbers of groups (3 to 53). Not in the table:
splay on WasmGC (same bytes differ by up to 30 %), splay on linear memory (traps
in the run with and without hints) and regexp (wasm-opt O4 runs into its
10-minute limit).

**How often a rule is right**, over the executed branches (`if` and `br_if`) of
the same programs:

| Rule | Covers, WasmGC | Covers, linear | Right |
| --- | ---: | ---: | ---: |
| trap | 0–7 % | 0–25 % | 95–100 % |
| call | 17–67 % | 11–33 % | 56–77 % (100 % for bench_string, linear) |
| `br_if` not taken | 0–49 % | 0–33 % | 76–98 % |
| arm ends in return (not shipped) | 12–33 % | 7–20 % | 0–62 % (100 % for bench_string) |

The loop-body exception raises the share of right hints in `bench_string` on
WasmGC from 74.9 % to 99.7 %.

**Left out**

- `br_if` that leaves a block or a loop: right most of the time and worth no
  time. The arm of an `if` can move out of the way of the hot code, the target
  of a `br_if` is a merge point that other paths share. These hints would also
  add half again to the size of the section on WasmGC and a third on linear
  memory.
- Calls that never return: only Acorn has any (620 sites). −8.9 against −8.6 %
  on linear memory and −3.0 against −2.4 % on WasmGC, both within the noise.
  The rule needs the call targets and a pass over the whole module.
- Arms that end in a return: mostly a coin toss, and the times are mixed.
- Direction of a backward `br_if`: 7 to 17 sites per module, no effect.
- Inlining small functions, 3 points of the experiment's 11 %: a different
  optimization that changes the code, so not part of these hints.

**Size and compile time for Acorn, O4**

| | Hints | Functions | Module before | Section | With gzip | Time to add |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 11,366 | 1,080 | 1,828,730 bytes | 47,458 bytes (2.6 %) | 6.2 % | 74 ms |
| Linear | 24,004 | 1,373 | 2,696,337 bytes | 100,650 bytes (3.7 %) | 11.0 % | 71 ms |

The offsets compress badly. The seven programs of `benchmarks/results/loadtime`
grow by 7.3 to 7.7 % with gzip. The benchmark gate allows 12 %.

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
