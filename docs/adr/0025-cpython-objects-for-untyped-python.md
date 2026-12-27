# ADR-0025: Python values without a proven type are CPython's own objects

Status: Accepted for WasmGC programs written in Python (2026-12-26, #9882). "Not decided" lists what is open.

Relates to [ADR-0020](./0020-linear-dynamic-tier-quickjs-jsvalue.md) (the same idea for JavaScript values in linear
memory) and [ADR-0009](./0009-typescript-annotations.md).

## Context

The Python frontend translates programs whose types are known, and refused all others. A dynamic value needs a
representation, and code for every operation on it: arithmetic of all types, the methods of `str`, `list` and `dict`,
formats, the texts of errors. Written again, that is a second CPython with its own differences. CPython's C source has
all of it, and C compiles to Wasm.

## Decision

**A value keeps its static type where the program proves it. Any other value is the address of an object of CPython
3.14, and CPython's C code works on it.** A program whose types are all known does not change by a byte.

| Question | Answer |
| --- | --- |
| Version and layout | CPython 3.14.6 for 32-bit Wasm (wasi-sdk 29), pinned in `scripts/cpython-objects/build.sh`. The layout is what clang makes of CPython's headers, so C extensions built against the same headers can share the objects. Our compiler knows a handful of offsets in two structs, in `objects/library.ts` |
| What is compiled | The objects, numbers, texts, containers, formats, errors, the cycle collector and the built-in functions, all unchanged. Not in the file: the bytecode interpreter, the parser, imports, threads |
| How it gets into a program | One file, `third_party/cpython/objects.wasm` (1.9 MB), with its relocations. The compiler follows them from what the program calls and takes only that (`src/link/library.ts`). A type refers to all of its methods, so a method stays only if the program or CPython itself mentions its name. A program that calls nothing but the functions for integers takes them from `integers.wasm` (2026-12-27, #10166): about 45 KB in place of 660 |
| Who counts references | The compiled program, at compile time. A call gives its caller a reference, which a variable takes over or the end of the statement releases. Reading a local variable or passing it on counts nothing. CPython's collector frees cycles |
| Backend | WasmGC. The objects lie in a linear memory beside the garbage-collected heap, and a value of type `object` is an `i32` |
| Integers | Exact without a bound where nobody declared a type: a number up to ±(2^53 − 1), and beyond it a NaN with the address of CPython's integer in its low half (2026-12-27, #10087). A check behind each operation decides, so short integers never reach CPython's code |

### Crossing the boundary

A number, a truth value or a text of a known type is copied into an object where an object is needed, and back where
the program declares a type (`n: int = value`). These values never change, so only their identity tells a copy:
`is` between them is refused where the types are known. An object of another type raises `TypeError` there, where Python
itself would go on, also an `int` where a `float` is declared: converted, it would print as another text. Constants are
made once.

A list can change, so a copy would be wrong. If a list has to be an object somewhere, the variable and the literal behind
it are objects from the start: the program is translated again with that knowledge. A list whose type is declared
is refused there.

### Which way comes first

Types that nobody wrote are found first (2026-12-27, #10087). A function with a parameter without a type is translated
once for each combination of types that the program calls it with, so each version has proven types and needs no check
and no guess. Objects are what is left: more than 8 versions, or a value that no version can hold.

The typed translation also knows values of several types: `X | None`, unions and `Any`, whose arms are `bool`, `int`,
`float`, `str` and lists and dictionaries of those. Each expression and each target goes that way first
(`objects/fallback.ts`). Only what it refuses is translated with objects, so a new typed feature takes work from the
objects without a change to them. `Any` stays that type until the program puts a value of another one into an `Any`;
then all of them are objects. The operations that `any.ts` asks for by name are the same for both.

An error of CPython is raised as the exception of its name with its text, so `except` catches it as one of ours.

### Two heaps

An instance of a class, or a typed list, cannot hold an object yet, and an object cannot hold an instance. That is on
purpose. The engine's collector does not tell a program when an instance dies, so the reference that it holds would never
be released, and a cycle through both heaps would be seen by neither collector. In linear memory both could be
CPython's objects, which is why user classes should become CPython types and not structs that hold addresses.

## Measurements

2026-12-26, 4 cores at 2.1 GHz, Node 22, CPython 3.14 from python-build-standalone (its interpreter specializes, no JIT).

| Program | Wasm | gzip | Brotli |
| --- | --- | --- | --- |
| `add(a: int, b: int)` with types | 21 KB | 15 KB | 13 KB |
| `add(a, b)` without | 684 KB | 226 KB | 182 KB |
| `tests/fixtures/python/objects/values.py`: 30 operations and methods | 764 KB | 250 KB | 201 KB |
| CPython with its interpreter, for comparison | 3,067 KB | 835 KB | |

| | js2, without types | CPython | js2, with types |
| --- | --- | --- | --- |
| sum of `range(5_000_000)` in a loop | 280 ms | 115 ms | 5 ms |
| `fib(30)` | 85 ms | 67 ms | 7 ms |
| bubble sort of 1,500 numbers | 170 ms | 61 ms | 3 ms |
| counting 2,000,000 words in a dictionary | 420 ms | 209 ms | |

An `int` or `float` that becomes an object and comes back takes 18 ns, a text of 16 characters 310 ns. A program starts
in 5 ms, most of it CPython making its types ready. Compiling the library with `-O2` instead of `-Oz` made it 13 % larger
and these programs no faster.

So types are what makes a program fast. Objects make it run at all, with CPython's behavior, at 1.3 to 3 times
its time and 12 to 55 times that of a program with types.

## Alternatives

- **Values of our own** (a struct with a tag, as for JavaScript's `any`): far smaller, and garbage-collected. But every
  method, format and error text would be ours to write and keep equal, and NumPy and other C extensions could not
  use the values.
- **The whole interpreter** (as Pyodide does): runs everything, at more than four times the size, and the
  compiler could not mix proven types into it.

## Consequences

- An untyped program grows by about 660 KB once, not per function. The library is only offered where a caller passes it.
- The license of CPython (`third_party/cpython/objects.LICENSE`) covers a part of such programs.
- Types that the compiler finds by itself pay off most. Since #10087 `fib(30)` without types takes 15 ms and a loop over
  floats is as fast as with types, without any object in the program.

## Not decided

- **TypeScript and Python.** Both sides agree on types today. For a value of unknown type the plan is to hand over an
  object that is opaque to the other side, with the operations as calls (`handle.get("x")`), and to copy numbers, truth
  values and texts, as above. It needs an owner on the garbage-collected side, thus the question of the two heaps.
- **Linear memory.** Objects are natural there and both heaps become one. It needs our allocator to share the memory with
  the library's.
- **NumPy.** Its C source needs 313 functions of CPython's API. They can be exported from the same file.
