# `@loopdive/js2-frontend-rust`: Rust on the shared IR

Rust programs with their standard library on the IR of the Prepared path
([#9561](../../plan/issues/9561-rust-on-the-shared-ir.md)). rustc is the
front half: it reads the program and checks its types and borrows. This folder
turns what rustc makes of it, the MIR, into the IR that JavaScript, Python and
C share. LLVM has no part in it.

Run a file: `pnpm run rust <file.rs>`. `--out <file.wasm>` writes the WASI
command, `--native <program>` a native program. `--library` compiles a file
without `main`, whose `#[unsafe(no_mangle)]` functions the host can call after
`_start`. It needs a Rust toolchain with `rustc-dev`, `rust-src` and the target
`wasm32-wasip1`; the first run builds `scripts/rust-toolchain/` with it.

## How Rust fits the IR

| Rust                                              | In the IR                                                          |
| ------------------------------------------------- | ------------------------------------------------------------------ |
| a number, reference, small struct, `Option<u32>`  | one slot for each number in it (its _pieces_)                      |
| a value whose address is taken, or a larger one   | memory that the program addresses itself, as in C                  |
| `u8` … `u64`, `f32`, `f64`                        | the operators of `src/ir/core/machine-operators.ts`                |
| `u128`, `i128`                                    | two `i64`; division and the like are the library's functions       |
| `fn` pointers, `dyn Trait`                        | a number; a function for each signature calls the one it stands for |
| generics, closures, iterators                     | nothing: rustc has made plain functions of them                    |
| the jumps of the MIR                              | loops, blocks and `switch` (`src/frontend/flow.ts`)                |

The sizes are those of wasm32: `usize` has 4 bytes. The stack lies below the
data, so one that is too deep traps. A panic writes its message and stops the
program (`panic=abort`).

## The rule

A program prints and calculates what rustc's own Wasm does, or the compiler
refuses it with the function it stopped at. Refused today: files, threads,
sockets, inline assembly, SIMD, every other C function that
`scripts/rust-toolchain/support/` lacks, and the compiler's functions that
neither `intrinsics.ts` nor the standard library has. One known difference:
`cbrt` can differ from rustc's in the last digit.

## Modules

- `mir.ts`: what the driver writes, as types. The driver is a rustc that stops
  before LLVM: `scripts/rust-toolchain/driver/`.
- `program.ts`, `module.ts`: the whole program; `function-table.ts`: calls
  through a number; `memory-image.ts`: the memory the program starts with
- `inline.ts`, `references.ts`, `rewrite.ts`: small functions copied into their
  callers, and the pointers this leaves behind. rustc copies before it knows
  the types of a generic function, so much is left to do.
- `lower-function.ts` with `assign.ts`, `operators.ts`, `calls.ts`
  and `intrinsics.ts`; what they share: `function-body.ts`
- `frame.ts`, `uses.ts`: which variables lie in memory; `places.ts`: reading
  and writing; `signature.ts`: how values are passed
- `numbers.ts`, `integers.ts`, `wide.ts`, `bits.ts`, `bytes.ts`: arithmetic

Shared with C: the stack, the host's functions and the order of translation
(`src/frontend/addressed-module.ts`) and the arithmetic
(`src/frontend/machine-code.ts`). `src/compiler/rust-program.ts` compiles the
program.
