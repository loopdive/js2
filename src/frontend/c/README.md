# `src/frontend/c/`: C on the shared IR

A C frontend for the IR of the Prepared path
([#9535](../../../plan/issues/9535-c-frontend.md)). Like the Python one it
produces a `TypedIrProgramInput` and does not load TypeScript. Its measure is
Karpathy's [llm.c](https://github.com/karpathy/llm.c): `train_gpt2.c` runs
unchanged and trains as clang's program does.

Run a file: `pnpm run c <file.c> [-D NAME=value]`. `--out <file.wasm>` writes
the WASI command, `--native <program>` a native program.

## How C fits the IR

| C                                          | In the IR                                                        |
| ------------------------------------------ | ---------------------------------------------------------------- |
| a scalar whose address nobody takes        | a slot, as a local variable of any language                       |
| one that keeps its first value              | that value, without a slot                                        |
| arrays, structs, `&x`, `malloc`, strings   | `memory.load/store` in memory that the program addresses itself   |
| `float`, `long long`, `unsigned`           | the operators of `src/ir/core/machine-operators.ts`               |
| the C library                              | C (`library/`), over the system calls of WASI                     |
| `sin`, `exp`, `pow`, …                     | the intrinsics that `Math` has; those of `float` round once       |

A small array becomes slots too if every index is known once the loops that
count through it are written out (`spread-arrays.ts`). A load or store says
whether it follows C's rule that a number is only read with the type it was
written with (`alias`), so that a loop reads a pointer once although it writes
numbers. Characters and members of a union are left out of that.

The sizes are those of wasm32: `int`, `long`, `size_t` and pointers have 4
bytes. The stack has 8 MiB and lies below the variables, so one that is too deep traps.
`#pragma` lines are skipped.

## Calls and control flow

Functions with labels use a loop and a switch over the next block. Declarations
reserve their storage on entry, while initializers still run at the declaration.
Direct calls and callbacks share the same parameters. A struct result goes into
storage in the caller's frame, passed as the first argument. A function pointer
is a nonzero index within this program. Its dispatcher checks the machine
signature and calls the matching address-taken function. Null and unknown
indices trap. The indices are private to the module.

`compileC(source, { units, exports })` compiles additional translation units
with independent file scopes. Omitting `exports` builds a command with
`main`. Supplying a list builds a reactor. Call `_start()` once to initialize
the stack, then call the requested functions. See the [llhttp build](../../../examples/workerd-node/llhttp/build.mjs).

## The rule

A program does what clang's does with `-fwrapv -ffp-contract=off`, or the
compiler refuses it with the place and the reason. `libm` is not specified to
the last bit, so results of `exp` and its siblings can differ there. Two more
differences are known: a constant that becomes a `float` is rounded to `double`
first, which changes the last bit of about one in a billion, and `printf`
writes at most 340 digits behind the point.

Unsupported constructs include bit fields, computed goto, variable-length
arrays, `_Generic`, inner arrays without braces of their own and a `switch`
over a `long long`. `long double` is a `double`. A function that the
headers declare and the library lacks is refused where it is called.

## Modules

- `tokens.ts` → `macros.ts`, `preprocessor.ts` → `parser.ts` with
  `declaration-parser.ts` and `expression-parser.ts` (tree: `syntax.ts`,
  types: `types.ts`, names: `scope.ts`)
- `jumps.ts` resolves function-scope labels and goto before lowering
- `lower-function.ts` with `lower-statement.ts`, `lower-expression.ts` and
  `lower-call.ts`; arithmetic and conversions: `code.ts`; which variables lie in
  memory: `frame.ts`; what an expression names: `places.ts`
- `spread-arrays.ts` with `counted-loops.ts`: the tree of a function with small
  arrays as variables; `syntax-walk.ts` visits and rewrites trees
- `static-data.ts`, `static-addresses.ts`, `initializers.ts`: the memory the
  program starts with
- `module.ts`, `program.ts`: the whole program. `src/compiler/c-program.ts`
  compiles it.
