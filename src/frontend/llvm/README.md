# `src/frontend/llvm/`: LLVM's text on the shared IR

Reads what clang writes with `-S -emit-llvm` and turns its functions into the IR
that JavaScript, Python, C and Rust share
([#9581](../../../plan/issues/9581-cuda-on-webgpu.md)). The reason to have it is
C++: our own C frontend does not read templates and classes, and clang does. Its
first user is [`../cuda/`](../cuda/README.md).

| LLVM                                        | In the IR                                                       |
| ------------------------------------------- | --------------------------------------------------------------- |
| a value                                     | the list of the numbers it consists of                          |
| `phi`, and a value that other blocks read   | a slot for each of its numbers                                  |
| `i1`, `i8`, `i16`                           | an i32, zero-extended; each operator says how it reads the sign |
| `alloca`, `getelementptr`, globals          | memory that the program addresses itself, as in C               |
| blocks and jumps                            | loops, blocks and `switch` (`../flow.ts`)                       |
| `llvm.*`                                    | `intrinsics.ts`                                                 |

Addresses have 32 bits: the text has to be made for a 32-bit machine. The C
library is ours (`../c/library/`), with the few parts of the C++ library that
are not in the headers in `library.ts`.

What this folder does not know is refused with the function and the line:
exceptions, calls through a pointer, atomics, `shufflevector`, functions that
return several numbers, integers of other widths.

## Modules

- `tokens.ts`, `reader.ts`, `instructions.ts`, `parse-module.ts`: from the text
  to `syntax.ts`
- `layout.ts`: sizes and places of the numbers in a type; `static-data.ts`: the
  memory a program starts with
- `values.ts`, `calculate.ts`, `lower-function.ts`: one function. What it needs
  of its surroundings is a `FunctionHome`, which a program for the main processor
  (`module.ts`) and a kernel (`../cuda/kernels.ts`) give in their own way.
- `reachable.ts`: drops ways that a program cannot take
