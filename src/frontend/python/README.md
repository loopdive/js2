# `src/frontend/python/`: Python on the shared IR

A second source language on the IR of the Prepared path, as a proof of concept
([#9491](../../../plan/issues/9491-python-frontend-poc.md)). It produces a
`TypedIrProgramInput` (`src/ir/program/input-contracts.ts`), the point where the
compiler stops knowing the source language, and does not load TypeScript.

Run a file: `pnpm run python <file.py>` (`-- --backend linear` for linear memory,
`-- --evaluate` for a program without types, see [below](#programs-without-types)).

## What is shared, and what is not

| Part | Python | JavaScript |
| --- | --- | --- |
| Tokens, syntax tree, types, scopes | this folder | TypeScript, `src/ir/from-ast.ts` |
| Instructions of the core (`src/ir/core/nodes.ts`) | the same | the same |
| Instructions of `src/ir/core/dialect/js.ts` | none | yes |
| Verifier, optimizer, WasmGC and linear backends, emitter | the same | the same |
| Structs of instances (`IrClassShape`, `class.new`, `class.get`, `class.set`) | the same | the same, for sealed classes |
| Strings, number vectors, shortest number text, output, `fmod` | the same | the same |
| Meaning of `//`, `%`, `/`, `str(float)`, indexes, truth | `numbers.ts`, `containers.ts`, `prelude.ts` | the JavaScript dialect and runtime |

Python's own rules are built from core instructions, and those that need a
function of their own are written in Python (`prelude.ts`). No instruction kind
was added for Python.

## The rule

A program does what CPython 3.13 does, or the compiler refuses it with the
line and the reason. Known differences:

- An `int` is exact up to ±(2^53 − 1). Beyond that it raises `OverflowError`,
  where Python goes on with a longer integer.
- Recursion that is too deep is a host error, not `RecursionError`.
- A list literal has at most 10,000 elements. A chain of many hundred `elif`
  can end the compiler with a stack overflow.
- The host has to start the module before it calls a function. A function it
  calls reads a module variable that was never assigned as zero or a trap, not
  as `NameError`.
- Without `from __future__ import annotations`, a class whose annotation Python
  would evaluate too early is refused; Python raises `NameError` there.
- The text of an instance whose `__repr__` comes back to the same list ends in a
  host error; Python writes `[...]` there.
- An `AttributeError` comes without Python's hint "Did you mean".
- On linear memory nothing is freed yet, so a program that makes instances
  without end runs out of memory.
- The code has to be valid Python; not every syntax error is reported.

Types come from the annotations of parameters and results and from the first
assignment of a variable or field, and do not change after that.

## Classes

An instance is a struct with typed fields, the one that JavaScript's sealed
classes use too. The fields are those that `__init__` assigns to its first
parameter and those the class declares (`x: int`); each has to have its value
before other code can see the instance. A field that `__init__` of one class
needs before `__init__` of another gave it a type has to be declared.

A value of the type `C` can always be None, whether the annotation says
`C | None` or `C`, because Python does not check annotations either: the access
to an attribute checks it and raises Python's `AttributeError`.

Supported: `int`, `float`, `bool`, `str`, lists of numbers,
strings, lists and instances; functions with constant defaults, module variables;
classes with `__init__`, `__str__`, `__repr__` and methods; `is`; `if`, `while`, `for` over `range`, lists and strings;
`raise` of a built-in exception; f-strings without a format; `print`, `len`,
`abs`, `min`, `max`, `int`, `float`, `str`, `repr`, `bool`; from `math`
`sqrt`, `floor`, `sin`, `cos`, `tan`, `atan`, `atan2`, `pi`, `tau`, `e`, `inf`, `nan`.
The angle functions are those of js2's own math library, so their last digit can
differ from CPython's, which takes them from the operating system.
Not supported: inheritance, other special methods, class variables, properties,
decorators, `try`, dictionaries, tuples, lists of `bool`, closures,
generators, slices, and everything else.

## A Python file as a program

`compileMulti({ "main.py": text }, "main.py")` compiles a file that starts the program, as the
[playground](https://js2.loopdive.com/playground/?example=python/primes.py) does
([#9877](../../../plan/issues/9877-python-in-the-playground.md)). It may be one [without types](#programs-without-types),
and import other Python files beside it then. `__name__` is `__main__` there and the name of the file
in one that is imported. The host can call its functions; no `main` is called by itself. An exception that nobody catches
is an `Error`.

## Importing a Python file into TypeScript

```ts
import { mean, Point } from "./stats.py";
```

Both languages end up in one Wasm module ([#9504](../../../plan/issues/9504-python-import.md)). `imported/` turns the
file into a TypeScript module with its public functions, classes and variables, typed by Python's annotations, so
TypeScript checks the calls. The IR path compiles it (`--ir`, the default); the legacy compiler refuses `.py` files.

| Python | TypeScript | At the border |
| --- | --- | --- |
| `int`, `float` | `number` | an `int` has to be a whole number up to ±(2^53 − 1) |
| `bool`, `str` | `boolean`, `string` | a string with characters beyond U+FFFF is refused |
| `list[T]` | `T[]` | copied: a change on one side does not reach the other |
| a class | a class | the same object on both sides; fields are accessors |
| `None` | `null` | `undefined` means None too |
| an exception | an `Error` | with Python's name and message |

A value of another type throws a `TypeError`. A variable is exported with the value it has after the module has started.
Not exported are names with `_` in front, variables that a function changes (`global`), and those that may have no value
then, such as one that only a loop assigns; a function that needs such a variable is refused. Because fields are
accessors of the class, `JSON.stringify`, `Object.keys` and spread see none of them. The `name` of an imported function
or class has `$_` in front. Python does not see that a TypeScript class derived from a Python class overrides a method.
Only relative paths name a Python file, and `define` leaves its text alone. Not supported yet: keyword arguments and
callbacks.

## Using TypeScript from an imported Python file

```python
from helpers import shout, Counter
```

This takes the exported functions and classes of `helpers.ts` beside the Python file
([#9520](../../../plan/issues/9520-python-uses-typescript.md)); `.a.b` and `a.b` mean `a/b.ts`, `..a` means `../a.ts`,
and `as` gives another name. `src/compiler/python-typescript.ts` reads their types from the text, without
TypeScript's checker, so parameters and results need a written type. The table above holds in this direction too, except:

- `number` is `float`. An `int` or a list of `int` can stand where TypeScript wants a `number`.
- `void` is None. A result of another type than the declared one raises a `TypeError`.
- A class that a signature names has to be an export of the same file and imported in the same statement, and takes no
  instance of a subclass that Python knows as another class. Python can call its public methods, read and set its public
  fields and accessors, and make instances; `toString()` is its `str`. What the class inherits or what has a type
  without a counterpart is not there for Python. `is` and `==` compare the objects of TypeScript.
- A parameter whose default is a number, a string or a truth value has that default; Python cannot name the
  other optional ones, nor rest parameters.
- An error that TypeScript throws goes through the Python code unchanged.
- The imported file starts before any of the Python file's own code runs, as with every `import` in JavaScript.

Not supported: constants, type aliases, `T | null` for anything but a class, lists of `boolean`, default exports, re-exports, generic functions and overloads, `import helpers`, and importing
one Python file from another.

## Programs without types

`staged/` ([#9550](../../../plan/issues/9550-nanogpt-evaluated-python.md)) runs a Python program at compile
time: classes, dictionaries, strings, closures and every number that is known then. What depends on a value that
only the run knows, such as a random number or an element of a tensor, becomes a *residual program*: a small typed
Python program without classes, which goes through the frontend above. Example: Karpathy's nanoGPT with its
unchanged `model.py` ends as one loop over the letters that calls kernels.

| Part | Where |
| --- | --- |
| Evaluation: `evaluator.ts`, `expressions.ts`, `statements.ts`, `classes.ts`, `builtins.ts`, `methods.ts` | compile time |
| Loops and branches on values of the run: `loops.ts`, `branches.ts`, with `heap.ts` to try a pass and undo it | stay in the residual program |
| `torch.nn`: PyTorch's own files, unchanged, in `torch/generated/`, written by `scripts/build-pytorch-files.mts` | compile time |
| Tensors and the operations that those files call, in Python: `torch/{tensors,operations}.ts`; the names around them: `torch/modules.ts` | compile time, down to addresses |
| Kernels in C: `torch/kernels.ts`, compiled by `src/frontend/c/` | the same Wasm module |
| Matrix products, softmax, GELU and layer norm: PyTorch's own C++ and XNNPACK, compiled by clang, in `torch/generated/`, written by `scripts/build-pytorch-kernels.mts` | the same Wasm module |
| The same kernels for the graphics processor: `torch/webgpu/`, in WGSL behind functions in C | the same Wasm module, shaders on the host's WebGPU |
| The memory of the arrays, in C, for every library: `memory-kernels.ts` | the same Wasm module |

`libraries.ts` lists the libraries: their modules in Python, and the kernels in C that `_kernels` gives them. Only the
C of libraries that the program imports is read. `standard/` has the modules of Python's own library.

**PyTorch's own files** ([#9887](../../../plan/issues/9887-pytorch-own-python-files.md)) give `torch.nn` its modules,
initialization, hooks, state and messages. They mention many operations that do not exist here. `_staged.absent` stands for
such a name: PyTorch's files may hold it, calling it is refused, and so is a program that names it. To add a module of
`torch.nn`, write the operations below it in `torch/operations.ts` and, if needed, its file's name in the script.

**PyTorch's own kernels** ([#9905](../../../plan/issues/9905-pytorch-cpu-kernels.md)) are compiled once, not with every
program: `scripts/pytorch-kernels/` has one file per kernel, which includes PyTorch's or XNNPACK's file unchanged and gives it a
plain function. The generated file holds the code of those functions and of all they call. `torch/kernels.ts` declares them as
`__pytorch_*`, and `src/link/compiled-functions.ts` puts those that a program reaches into its module, with the same
memory and stack. They are compiled with Wasm's SIMD.

**Kernels outside** ([#9920](../../../plan/issues/9920-python-host-kernels.md)). With `hostKernels: true` the host calculates matrix
products, softmax, GELU and layer norm on the program's memory, as `examples/python-wasmtime-host/` does with PyTorch.

**Programs for this machine** ([#9928](../../../plan/issues/9928-native-python.md)). `pnpm run python <file.py> --evaluate
--native <program>` goes through the linear backend and clang (`src/native/`). With `--native-torch <python>` the kernels are those of
the PyTorch that this interpreter has (`scripts/native-torch/`); the program then needs that installation when it runs. What it
prints appears when it ends.

**Devices** ([#9883](../../../plan/issues/9883-torch-webgpu.md)). With the option `accelerator: "webgpu"`,
`torch.accelerator` finds one, and tensors that the program moves there are calculated there. Reading a result
(`.item()`, `.tolist()`, `.cpu()`) waits for it; nothing else does. Such a program needs a host with WebGPU:
`runPython(module, device)`, with the device from `src/runtime/webgpu-kernels.ts`. `topk`, `multinomial` and
`cross_entropy` go through the CPU, random numbers are always the CPU's, and an index outside of the vocabulary is
raised when the next result is read. The numbers are as close to PyTorch's as `torch.testing.assert_close` asks for.
A result that has to be infinite or NaN can be another number, since WGSL promises neither.

`compile` has the same as `webgpu: true` for a Python program
([#9890](../../../plan/issues/9890-pytorch-with-webgpu-in-the-playground.md)). A program that uses the device then asks for
the capability `webgpu-kernels`; the playground provides it and shows what was printed whenever the program waits.
`time` asks the host for its clocks. It measures what is left to do at run time, not what the compiler has done.

The rule holds here too: what CPython or PyTorch 2 on a CPU does, or a refusal with the line. Known differences:

- `x in [x]` and `[x] == [x]` are false for a NaN, where Python asks for the same object first.
- Integers in tensors have 32 bits, and results beyond that wrap around; PyTorch has 64.
- Results of `exp`, `erf` and the like can differ from PyTorch's in the last bit, since it uses vector code of its own.
- Without `torch.manual_seed`, every run draws the same random numbers (those of PyTorch's constant
  `default_rng_seed_val`), where PyTorch asks the system for a seed.
- An exception of `torch` has PyTorch's type, not always all of its text. A limit of our `torch` that only shows while
  the program runs, such as a size that turns out to be 1, ends it with `NotImplementedError`.
- The order of a set of texts is that of insertion; Python's changes from run to run. The order of other sets is refused.
- `raise` and `try` work on exceptions that the compiler meets. A `try` is refused if the code left in it could raise
  when it runs.
- `warnings.warn` prints nothing, and a `weakref.ref` keeps its object.
- Autograd does not exist: a loss is computed, a backward pass is refused.
- On linear memory, the objects of a program that uses arrays have 256 MB, since its arrays are what makes the memory grow.
- `compile` takes a program that calls kernels for the WasmGC backend only; `compileEvaluatedPython` takes both.

A program that starts with a Python file and has no other files than Python takes this way by itself if the typed
frontend refuses it ([#9886](../../../plan/issues/9886-python-without-types-in-the-playground.md)), as in the
playground. Without kernels, `imported/` takes the residual program like any typed one, for both backends; with them,
`compileWithKernels` does. If both ways refuse a program, the message is that of the evaluation, which knows more of the
language. A Python file that TypeScript imports needs types: its callers are not known to it.

`--evaluate` is no way for programs that work on their input: it refuses lists, keys and conditions with `return`
that only the run knows.

## Modules

`tokens.ts` → `expressions.ts`, `parser.ts` (tree: `syntax.ts`) →
`lower-statement.ts`, `lower-expression.ts` (with `numbers.ts`,
`containers.ts`, `instances.ts`, `texts.ts`, `targets.ts`, `annotations.ts`,
`builtins.ts`, `runtime-calls.ts`; state: `body.ts`, `initialization.ts`,
`module.ts`; types: `types.ts`,
`classes.ts`) → `code.ts`, the code of one
module → `program.ts`, a program in Python alone, or `imported/`, a module that TypeScript imports: `facade.ts` (its
TypeScript side), `entries.ts` (what that side calls), `exits.ts` (what Python calls), `join.ts` (both in one program).
`src/compiler/python-program.ts` compiles and runs it.
