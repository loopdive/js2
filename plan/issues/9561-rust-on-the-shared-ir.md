---
id: 9561
title: "Rust on the shared IR: rustc's MIR as a front end"
status: done
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: l
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: rust
goal: ir-full-coverage
sprint: current
related: [9491, 9535]
---

# Rust on the shared IR

## Problem

The project lead asked for examples in C and Rust that prove the IR to be independent of the language. C is #9535. This
is Rust.

## Implementation Plan

**rustc is the front half.** Rust without its type and borrow checker is not Rust, and a parser of our own would stop at
the first trait. `scripts/rust-toolchain/driver` is rustc up to its optimized MIR. It writes the whole program, monomorphic and with
the parts of the standard library it uses, as JSON: types as sizes and numbers, fields as offsets.

**`src/frontend/rust/` turns MIR into IR**, one module for each concern (see its README), on the operators and memory
instructions that #9535 gave the core. Nothing in the core is for Rust: it gains the instructions that count, rotate and
round (`clz`, `ctz`, `popcnt`, `rotl`, `nearest`, `f32.floor`, …), each a row of the operator table.

**Pointers to functions** are numbers; a function for each signature calls the one with a number. So `dyn`, `fn` and
closures need no new instruction either.

**Acceptance.**

1. The Rust programs of the comparison with V8 run unchanged, with the checksums that rustc's own Wasm gives.
2. A program with traits, `dyn`, closures, collections and `println!` prints what rustc's prints.
3. What is not supported is refused with its place.
4. JavaScript output stays byte-identical.
5. Code quality: one concern per module, tables instead of repeated branches, no function near the size budget.

The stack, the host's functions and the translation on demand are the same for C and Rust. They move from
`src/frontend/c/module.ts` to `src/frontend/addressed-module.ts`, and the arithmetic of numbers with a width from
`src/frontend/c/code.ts` to `src/frontend/machine-code.ts`. Both use them. `src/frontend/flow.ts` turns blocks and jumps
into nested code and knows nothing of MIR.

## Result

Measured on 2026-12-25 with rustc 1.100.1 and Node 22 on a shared 4-core machine; the reference is rustc's own Wasm
(`-O`, link-time optimization, `panic=abort`).

- The six programs of the comparison with V8 run unchanged and give the same checksums.
- `tests/fixtures/rust/language.rs` (traits, `dyn`, closures, `Rc`, `HashMap`, `BTreeMap`, sorting, `Drop`) and
  `numbers.rs` (every width up to 128 bits, floating point as text and back) print the same.
- `corners.rs` (functions only a back end has, alignment, `async`) prints the same.
- A panic, the exit code, standard input, the clock and the environment behave the same. Files and threads are refused.

Best of 30 runs in milliseconds, both modules in one pass:

| Program     | rustc's Wasm | ours | factor |
| ----------- | ------------ | ---- | ------ |
| matrices    | 3.07         | 4.90 | 1.6    |
| sieve       | 2.73         | 3.83 | 1.4    |
| integers    | 0.40         | 0.40 | 1.0    |
| raytracer   | 0.12         | 0.28 | 2.3    |
| parser      | 0.65         | 0.84 | 1.3    |
| interpreter | 3.76         | 9.86 | 2.6    |

The module of these programs has 358 KB, rustc's 142 KB. Compiling them takes 4 to 7 s.

What is left of the distance: the hash functions of `HashMap` are not copied into their callers, results of several
numbers go through memory, and `pow` is that of the library.

A review by an agent with fresh context found two wrong results (alignment above 16 bytes, `size_of_val` of a struct
that ends in a `dyn` value), two crashes (`async`, functions with more than 1,500 blocks in a row), missing functions of
the compiler and arithmetic copied from C. All are fixed; `corners.rs` and `shapes.rs` cover them.

**Merge of main, 2026-12-26.** Python's kernels (#9550) use the C module as a part of a program of their own, so
`AddressedModule` takes the program it is in (`ModuleHome`), and a C or Rust program passes `wholeProgramHome`. The Wasm
of the C and evaluated Python fixtures and of the 805 prepared programs is byte-identical to that of main. A second
review compared about 20 more programs with rustc's and random jumps with an interpreter. It found two crashes, both
fixed: the variant of an `enum` whose numbers have 128 bits (and of an `Option` of one), and a library that needs no
memory. A library function named `memory` or `_start` is now refused.

Open: a function with thousands of branches compiles slowly (89 s for 9,000), nearly all of it in
`src/ir/analysis/slot-ssa.ts`, which all languages share.
