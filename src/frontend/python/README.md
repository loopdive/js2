# `src/frontend/python/`: Python on the shared IR

A second source language on the IR of the Prepared path, as a proof of concept
([#9491](../../../plan/issues/9491-python-frontend-poc.md)). It produces a
`TypedIrProgramInput` (`src/ir/program/input-contracts.ts`), the point where the
compiler stops knowing the source language, and does not load TypeScript.

Run a file: `pnpm run python <file.py>` (`-- --backend linear` for linear memory,
`-- --evaluate` for a program without types, see [below](#programs-without-types)). Without a file, `pnpm run python`
runs what you type, see [below](#at-a-prompt).

## What is shared, and what is not

| Part                                                                         | Python                                      | JavaScript                         |
| ---------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------- |
| Tokens, syntax tree, types, scopes                                           | this folder                                 | TypeScript, `src/ir/from-ast.ts`   |
| Instructions of the core (`src/ir/core/nodes.ts`)                            | the same                                    | the same                           |
| Instructions of `src/ir/core/dialect/js.ts`                                  | none                                        | yes                                |
| Verifier, optimizer, WasmGC and linear backends, emitter                     | the same                                    | the same                           |
| Structs of instances (`IrClassShape`, `class.new`, `class.get`, `class.set`) | the same                                    | the same, for sealed classes       |
| Strings, number vectors, shortest number text, output, `fmod`                | the same                                    | the same                           |
| Meaning of `//`, `%`, `/`, `str(float)`, indexes, truth                      | `numbers.ts`, `containers.ts`, `prelude.ts` | the JavaScript dialect and runtime |

Python's own rules are built from core instructions, and those that need a
function of their own are written in Python (`prelude.ts`). No instruction kind
was added for Python.

## The rule

A program does what CPython 3.13 does, or the compiler refuses it with the
line and the reason. Known differences:

- An `int` is exact up to ±(2^53 − 1). Beyond that it raises `OverflowError`,
  where Python goes on with a longer integer. This one ends the program at once: neither `except`
  nor `finally` sees it, since the program would do something else than in Python.
- Recursion that is too deep is a host error, not `RecursionError`.
- A list or tuple literal has at most 10,000 elements. A chain of many hundred `elif`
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
- Two tuples or lists with the same `nan` object are equal in Python, which looks at the object first. Here a `nan` equals
  nothing, also in a tuple.
- `bisect` and `heapq` do what their Python code does. CPython runs a version in C,
  which for an empty heap says "index out of range" instead of "pop from empty list".
- The code has to be valid Python; not every syntax error is reported.

Supported: `int`, `float`, `bool`, `str`, lists, dictionaries and sets; tuples with the types of their elements (`tuple[int, str]`), whose index is a constant; functions with constant defaults, arguments by name, module variables;
classes with `__init__`, `__str__`, `__repr__`, `__lt__` and methods; `a, (b, c) = value`, also behind `for`; `is`; `if`, `while`, `for` over `range`, `reversed(range(…))`, lists and strings;
`raise` of a built-in exception with one text, and `try` with `except`, `else` and `finally`; f-strings; `print`, `len`,
`abs`, `min`, `max`, `int`, `float`, `str`, `repr`, `bool`, `ord`, `chr`;
generators, `lambda`, list comprehensions, slices (assigned and deleted ones without a step), all methods of lists, `del` for elements and slices, `+=` for lists, and the functions of `iterables.ts`.
Not supported: inheritance, other special methods, class variables, properties,
decorators, empty tuples, functions inside functions, two lambdas in one variable, and everything else.

An `else` after `for` or `while` runs when the loop finishes normally, even
after zero iterations. A `break` skips that loop's `else`.

Types come from the annotations of parameters and results and from the first
assignment of a variable or field, and do not change after that. A file that TypeScript imports can
[leave the annotations out](#an-imported-file-without-annotations).

## Classes

An instance is a struct with typed fields, the one that JavaScript's sealed
classes use too. The fields are those that `__init__` assigns to its first
parameter and those the class declares (`x: int`); each has to have its value
before other code can see the instance. A field that `__init__` of one class
needs before `__init__` of another gave it a type has to be declared.

A value of the type `C` can always be None, whether the annotation says
`C | None` or `C`, because Python does not check annotations either: the access
to an attribute checks it and raises Python's `AttributeError`.

Bit operators (`&`, `|`, `^`, `~`, `<<`, `>>`) take integers and booleans, including
values known only at run time. Two booleans give a boolean for `&`, `|` and `^`.
Negative shift counts raise `ValueError`. The usual integer limit applies to results.

## Values that can be None

`int | None` ([#9642](../../../plan/issues/9642-python-optionals.md)) is a reference to a box with the value, or null (`optionals.ts`). Where the code
has asked (`is None`, `is not None`, `if x`, with `and`, `or`, `not`), the value is used like an `int`; anywhere else an operation on it is refused, as a
type checker does. What is stored where such a value belongs, in a variable, a field, a list or a dictionary, becomes one there (`adapted` in `unions.ts`). That holds for a variable that no other code can change, so not for a field or a variable that a function changes through
`global`: put it into a variable first.

## Values of several types

`int | str` ([#9651](../../../plan/issues/9651-python-unions.md)) is a struct with the number of the type and the value (`unions.ts`). `print`, `str`,
`==`, `bool` and `isinstance` take it as it is; for the rest, `isinstance` has to have told the type, as above for None (`narrowing.ts`). A test
whose answer is known from the types decides at compile time, and the code that cannot run is not looked at. Known difference: an instance that is None
where the annotation says `C | int` without `None` ends the program at once.

The values that a list or a dictionary is written with can be of several types: `[1, "a", None]` is a `list[int | str | None]`, and lists in a list have one
type for all of them (`literals.ts`). None or an empty literal without another value beside it counts as `Any`. This and the empty literals of the next sections are
as they are here without the option `objects`; with it, the program tells the type ("Values without a known type").

## Texts

The methods of `str` ([#9678](../../../plan/issues/9678-python-texts.md)) are Python code (`text-code.ts`): all but `casefold`, `encode`, `format_map`, `isidentifier`,
`maketrans` and `translate`. `str.lower` and the others can be a `key` or the function of `map`. `title` and `capitalize` end the program for `ŉ`, `ǆ` and the Greek letters
from U+1F80 on, whose title case is no capital letter. An argument whose type only the run knows gets Python's `TypeError` if the type is wrong
(`text-arguments.ts`). An argument of a known wrong type is refused. `int` and `float` accept Unicode decimal digits
within the supported character range up to U+FFFF, including mixed scripts, as in `float("٣.1٤")`.
The typed frontend and staged evaluator use the same Python parser (`number-text.ts`).
`int(text, base)` accepts bases 2 through 36, or 0 for prefix detection. The base can be passed
by keyword or supplied by an object's `__index__`. One-argument conversion uses `__int__` or
`__float__` before `__index__`.

`textwrap` is our own code (`textwrap-code.ts`), since CPython's needs regular expressions: `wrap`, `fill`, `shorten`, `dedent` and `indent` with all their
options, but not the class `TextWrapper`. An `Any` of a wrong type raises `TypeError` or `AttributeError` with another text than in Python.

## Formats

`f"{x:>8.2f}"`, `format`, `"{} {name}".format(…)`, `"%5.1f" % x` and `round` ([#9688](../../../plan/issues/9688-python-formats.md)) write a number from the digits of its exact value (`format-code.ts`), so
they round as CPython does. The text in front of `.format` and `%` has to be a literal. Fields such as `{0.x}` and `{0[1]}`, `!a`, `%(name)s`, `%*d` and `%.3d` are not supported. `round` of a
number beyond 2**53 - 1 without a second argument ends the program. `{}` beside `{0}`, a format inside of the format of a format, and `%` with a value that can be a tuple
or another one are refused.

## Any and json

`Any` ([#9669](../../../plan/issues/9669-python-json.md)) from `typing` is None or a `bool`, `int`, `float`, `str`, `list[Any]` or `dict[str, Any]`: a union that
contains itself. What a program does with such a value without having asked for its type is Python code (`any-code.ts`), which asks while the program runs and raises
what CPython raises. A method that lists and dictionaries both have, such as `pop`, needs `isinstance` in front. Known differences, all of which end the program with a report
that no `except` takes: a value of another type where the program declares one (`name: str = data["name"]`), which Python lets pass; a slice of a
dictionary, a key that is no `str`, a place or key in a list or dictionary with declared types, a slice from or to an `Any` that is no `int`, `sum` of an `Any` with other
values than `int`, `*=` for a list, and `%` behind a text. The text of a list that contains itself has no end here.

`json` is our own Python code (`json-code.ts`), since CPython's uses closures and regular expressions: `dumps` with `ensure_ascii`, `allow_nan`, `indent`, `separators` and `sort_keys`,
`loads`, and `JSONDecodeError` with the messages of CPython 3.13. An `int` beyond 2**53 - 1, a character beyond U+FFFF and more than 1000 levels
end the program. `load`, `dump`, `cls`, `default`, `skipkeys` and the hooks are not supported.

## Dictionaries

`dict[str, int]` ([#9657](../../../plan/issues/9657-python-dictionaries.md)) is a struct of lists: keys and values in their order, and a table of hashes.
What it does is written in Python (`dictionary-code.ts`), as functions without types. Keys are numbers, strings, `bool`, `frozenset`, tuples and unions of these.
Literals, comprehensions, `in`, `del`, `==`, `print`, `get`, `pop`, `popitem`, `setdefault` with a value, `update` with a dictionary of the same type, `copy`,
`clear`, `keys`, `values` and `items` are supported. Known differences: a loop over a dictionary that the program changes without changing its size can give
other keys than in Python; a `__repr__` that adds to the dictionary while it is printed raises `RuntimeError`; an empty literal needs a type.

## Sets

`set[int]` and `frozenset[int]` ([#9708](../../../plan/issues/9708-python-sets.md)) are a struct of lists too: the elements, their hashes and an open table. What they do is
written in Python (`set-code.ts`), step by step as in CPython 3.13, since a program can see the order of the table: elements that are numbers without a fraction come in the
same order as there, also after `pop` and a set literal that CPython builds before the program runs. The elements are what the keys of a dictionary can be, and `frozenset`
is one of these. Literals, comprehensions, `set(…)`, `frozenset(…)`, all methods, the operators, `|=` and its siblings, `in`, comparisons and loops are supported. An empty set needs a type:
`seen: set[int] = set()`. Two sets in `|`, `&` and `^` have to have elements of one type. Known differences: strings have another order in each run of CPython, and one that does not
change here; tuples, `frozenset` as an element and numbers with a fraction or beyond 2**53 - 1 have an order of our own; a `nan` is in no set, where Python finds the same object.

## Generators and iterators

A generator ([#9634](../../../plan/issues/9634-python-generators.md)) declares what it gives: `def f() -> Iterator[int]`, with the name from
`typing` or `collections.abc`. An iterator is a struct with the variables of the generator and the place where its code
goes on. Each generator has a struct and a type of its own, so a call of the next step is a direct one. `generators.ts`
leaves the statements as they are: a call that goes on runs through those around the last `yield` and skips what has run.

`iterables.ts` has the functions of Python for iterators, written in Python as generators without types: `enumerate`,
`zip` (up to three), `map` (up to two), `filter`, `reversed`, `any`, `all`, `sum`, `min`, `max`, `list`, `sorted`.
`iter` and `next` are in `iteration.ts`. A generator expression is supported where a call takes it as its argument:
`sum(…)`, `list(…)`, `sorted(…)`, `min(…)`, `max(…)`, `any(…)`, `all(…)`.

Refused: `yield` as a value or under `finally`, `except` or `else`; `Iterator[…]` as the type of a parameter, a variable
or the result of another function; the text of an iterator. Known differences:

- `StopIteration` out of a generator expression stays one, where Python raises `RuntimeError`.
- `sum` of no `float` is `0.0`, where Python gives the `int` 0.
- The order that `sorted` gives to values without a consistent order, such as `nan`, is another one.
- `sorted` and `sort` ask `__lt__` for other pairs than CPython, and after an exception in `__lt__` the list is as before,
  where CPython leaves it partly sorted. A `key` that changes the list and takes that back is not noticed.
- `close`, `send` and `throw` do not exist, so nothing ends a generator that the program does not run to its end.

## Exceptions

An exception is an instance of a class of the prelude with a name and a text ([#9607](../../../plan/issues/9607-python-exceptions.md)).
In a program with `try` it is thrown as such, and the start of the program and the functions that the host calls write
the report of one that nothing handles. A program without `try` writes the report where it raises, which needs no
handler. `except` asks for the names of the built-in exceptions below the one it names. A value of an exception has its
text (`str(error)`, `print(error)`) and `is`; its attributes, such as `args`, and its `repr` are refused. After
`except … as error`, `error` has no value, as in Python. `raise … from …` checks the cause and does not keep it.

A class of the program can extend one ([#9705](../../../plan/issues/9705-python-own-exceptions.md)): `class ParseError(ValueError): pass`. It is one more name, not another struct, so it has no
code and no fields of its own, no second base, and is no type for an annotation. `StopIteration`, `SystemExit` and those that Python makes with more than a text cannot be extended.
`type(error).__name__` is its name.

A file that TypeScript imports can handle exceptions too ([#9892](../../../plan/issues/9892-python-standard-modules-in-the-playground.md)); one that
nothing in Python handles becomes an `Error`. Only a file that imports from another one cannot use `try` yet: what the
other language throws is no object of ours. In a file with `try`, a limit of this frontend, such as an `int` beyond
2**53 - 1, ends the program, and TypeScript cannot catch it; without `try` it is an `Error` like others. What takes, returns or holds a tuple, an iterator or a value
like `int | None` or `int | str`, a dictionary, a set or a list of `bool` stays in Python there: it is no export. A class whose `__init__` takes a tuple is one, but only Python makes its instances.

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
TypeScript checks the calls. js2 then compiles it like any other module.

| Python         | TypeScript          | At the border                                         |
| -------------- | ------------------- | ----------------------------------------------------- |
| `int`, `float` | `number`            | an `int` has to be a whole number up to ±(2^53 − 1)   |
| `bool`, `str`  | `boolean`, `string` | a string with characters beyond U+FFFF is refused     |
| `list[T]`      | `T[]`               | copied: a change on one side does not reach the other |
| a class        | a class             | the same object on both sides; fields are accessors   |
| `None`         | `null`              | `undefined` means None too                            |
| an exception   | an `Error`          | with Python's name and message                        |

A list of numbers is only copied where somebody could tell: not one that Python just reads, and not a new one that Python
returns and keeps no reference to ([#9872](../../../plan/issues/9872-shared-python-lists.md)).

A value of another type throws a `TypeError`. A variable is exported with the value it has after the module has started.
Not exported are names with `_` in front, variables that a function changes (`global`), and those that may have no value
then, such as one that only a loop assigns; a function that needs such a variable is refused. Because fields are
accessors of the class, `JSON.stringify`, `Object.keys` and spread see none of them. The `name` of an imported function
or class has `$_` in front. Python does not see that a TypeScript class derived from a Python class overrides a method.
Only relative paths name a Python file, and `define` leaves its text alone. Not supported yet: keyword arguments and
callbacks.

### An imported file without annotations

`annotating/` ([#10063](../../../plan/issues/10063-python-without-annotations.md)) gives the parameters, results and
empty lists of an imported file the annotations that it leaves out, before the translation. The code tells them: a
default, an operand, an index, an argument of another function of the file, a field or method that only one class has.

- A number that no code asks to be whole is a `float`, as every number of TypeScript is one. An index, an `int` as default
  or beside a `return 1` makes it an `int`, which refuses 2.5 with a `TypeError`.
- What the code leaves open is refused with the line and needs an annotation: `a + b` can add numbers or texts, and what
  only a loop over texts uses can be a list of texts or one text.
- One function has one type. Calls with an `int` here and a `float` there are refused.

A wrong guess cannot give a wrong answer: the translation checks every annotation against the code, and the border checks
every value of TypeScript.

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
only the run knows, such as a random number or an element of a tensor, becomes a _residual program_: a small typed
Python program without classes, which goes through the frontend above. Example: Karpathy's nanoGPT with its
unchanged `model.py` ends as one loop over the letters that calls kernels.

| Part | Where |
| --- | --- |
| Evaluation: `evaluator.ts`, `expressions.ts`, `statements.ts`, `classes.ts`, `builtins.ts`, `methods.ts` | compile time |
| Loops and branches on values of the run: `loops.ts`, `branches.ts`, with `heap.ts` to try a pass and undo it; `completions.ts`: `break`, `continue` and `return` there | stay in the residual program |
| Lists that change at a place, or a number of times, that only the run knows: `lists.ts`, `comprehensions.ts` | lists of the residual program, of numbers, truth values or texts |
| `torch.nn`: PyTorch's own files, unchanged, in `torch/generated/`, written by `scripts/build-pytorch-files.mts` | compile time |
| Tensors and the operations that those files call, in Python: `torch/{tensors,operations}.ts`; the names around them: `torch/modules.ts` | compile time, down to addresses |
| Kernels in C: `torch/kernels.ts`, compiled by `src/frontend/c/` | the same Wasm module |
| Matrix products, softmax, GELU and layer norm: PyTorch's own C++ and XNNPACK, compiled by clang, in `torch/generated/`, written by `scripts/build-pytorch-kernels.mts` | the same Wasm module |
| `numpy`: NumPy's own functions in Python and loops in C (`numpy/generated/sources.ts`, from `third_party/numpy`) on arrays of our own (`numpy/{arrays,shapes,indexing,reductions,creation,types,umath}.ts`) | compile time, down to addresses |
| The rest of its C: `numpy/kernels.ts`, and the texts of arrays, `numpy/printing.ts` | the same Wasm module |
| `numpy.random`: `numpy/random/` on NumPy's own distributions in C, with seeds and PCG64 in `numpy/random/kernels.ts` | compile time, and the same Wasm module |
| The same kernels for the graphics processor: `torch/webgpu/`, in WGSL behind functions in C | the same Wasm module, shaders on the host's WebGPU |
| The memory of the arrays, in C, for every library: `memory-kernels.ts` | the same Wasm module |

`libraries.ts` lists the libraries: their modules in Python, and the kernels in C that `_kernels` gives them. Only the
C of libraries that the program imports is read. `standard/` has the modules of Python's own library.

**`random`** ([#10018](../../../plan/issues/10018-python-random-in-the-playground.md)) is CPython's own `random.py`. Below it
is the Mersenne Twister of `random-code.ts`, in typed Python, so a program with a seed prints on both backends what it
prints with CPython, up to the last digit of `log` and `exp`. Without a seed the state comes from the import
`env.__random_bits`. Refused: a text, a float or `bytes` as the seed, `getstate`, `SystemRandom`, more than 53 bits at once
(when the program runs), and a random one of several objects. A dict or a set cannot get a new key that only the run knows (`NotImplementedError`
if only the run finds out), which `sample` needs for a few values of a long range.

**Packages** ([#10094](../../../plan/issues/10094-python-packages.md)). `pnpm run python <file.py> --evaluate --packages <folder>` also
finds modules in the folder that `pip` or `uv` installs into, such as `.venv/lib/python3.13/site-packages`. `imports.ts` has the rules. A module
that is in none of the folders raises `ModuleNotFoundError`; one of Python's own that is missing here is refused where the program
uses it. A part of a package in C counts as not installed.

**What js2 cannot compile** ([#10103](../../../plan/issues/10103-python-interpreter-fallback.md)) runs in CPython's interpreter
(`src/compiler/python-interpreter/`, [ADR-0026](../../../docs/adr/0026-interpreter-for-python-that-does-not-compile.md)). `pnpm run
python` says so each time, with the place and the reason; `--no-interpreter` refuses the program instead. `--store <folder>` keeps
the loaded packages, so the next program with the same ones needs not load them.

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

- `sum` of an empty list of floats that only the run knows is `0.0`, as in typed programs.
- Integers in tensors have 32 bits, and results beyond that wrap around; PyTorch has 64.
- Results of `exp`, `erf` and the like can differ from PyTorch's in the last bit, since it uses vector code of its own.
- Without `torch.manual_seed`, every run draws the same random numbers (those of PyTorch's constant
  `default_rng_seed_val`), where PyTorch asks the system for a seed.
- An exception of `torch` has PyTorch's type, not always all of its text. A limit of our `torch` that only shows while
  the program runs, such as a size that turns out to be 1, ends it with `NotImplementedError`.
- The order of a set of texts is that of insertion; Python's changes from run to run. The order of sets of small
  integers is Python's, that of others is refused.
- `raise` and `try` work on exceptions that the compiler meets. A `try` is refused if the code left in it could raise
  when it runs.
- Arrays of `numpy` hold `bool`, `int64` or `float64`, in rows (order `C`); others are refused, and so is what NumPy
  would give as another type. NumPy's warnings are not printed.
- `exp`, `sin`, `**` and the like can differ from NumPy's in the last bit, since it uses vector code of its own.
  So can numbers drawn from distributions that use them; the bits underneath are the same for a seed.
  Equal elements may come in another order from `argsort`, unless it is told to be stable.
- `warnings.warn` prints nothing, and a `weakref.ref` keeps its object.
- Autograd does not exist: a loss is computed, a backward pass is refused.
- On linear memory, the objects of a program that uses arrays have 256 MB, since its arrays are what makes the memory grow.
- `compile` takes a program that calls kernels for the WasmGC backend only; `compileEvaluatedPython` takes both.

A program that starts with a Python file and has no other files than Python takes this way by itself if the typed
frontend refuses it ([#9886](../../../plan/issues/9886-python-without-types-in-the-playground.md)), as in the
playground. Without kernels, `imported/` takes the residual program like any typed one, for both backends; with them,
`compileWithKernels` does. If both ways refuse a program, the message is that of the evaluation, which knows more of the
language. A Python file that TypeScript imports is not evaluated: its callers are not known to it.

`--evaluate` is no way for programs that work on their input: it refuses new keys and a depth of recursion that only the
run knows.

## At a prompt

`interactive/` ([#10090](../../../plan/issues/10090-python-prompt.md)) runs each command when it is typed, in the evaluation of
`staged/`. Every value is known then, so no program is left; what a command makes is there for the next one. `Live` in
`staged/evaluator.ts` has all that differs from an evaluation at compile time: where `print` goes, texts of objects with
an address, clocks, no limit for passes and Python's own for nested calls, and an end by Ctrl-C.

| File | Task |
| --- | --- |
| `session.ts` | `PythonSession`: runs a command, keeps the state, reports an error as Python's last line does |
| `live-heap.ts` | objects that change in place, since nothing is undone |
| `input.ts` | whether a command is whole or goes on with the next line |
| `descriptions.ts` | texts such as `<function area at 0x7f0000000010>` |

`scripts/python-prompt.mts` is the prompt in the terminal, `website/playground/python-prompt.ts` the one in the playground
([#10146](../../../plan/issues/10146-python-prompt-in-the-playground.md)). The session itself needs neither files nor threads.
What js2 does not support is reported as `js2: ...` and the session goes on. A command that is refused halfway
keeps what it has done, as one that raises does in Python. An error shows no lines of the code that raised it. Known differences from
Python besides those above: the value that a generator returns is not in its `StopIteration`; `raise ... from` and `except` accept
what is no exception; of two wrong arguments, the message can name the other one.

### Hot code of a session

`interactive/compiled/` ([#10110](../../../plan/issues/10110-python-hot-code.md)) compiles loops and functions that have taken as long as
the compiler would. A piece of hot code becomes a typed Python program for the values that are there: a class has the fields that its
objects have now, with their types. `annotating/` finds the types in between, and the frontend checks them all.

| File | Task |
| --- | --- |
| `tier.ts`, `site.ts` | what is worth compiling, and when compiled code is given up |
| `passes.ts` | how many passes of a loop run at once |
| `unit.ts` | one piece of compiled code: whether it still fits, a run of it |
| `unit-code.ts`, `entries.ts` | the typed program, and its entry: some passes of a loop, or a call |
| `dependencies.ts`, `effects.ts` | the functions, classes and variables that the code gets to, whether they are still the same, and what it changes |
| `shapes.ts`, `layouts.ts`, `typed-classes.ts` | the types of values, and one class or table for each |
| `started-sums.ts` | the sum of an empty list of floats, which is an integer |
| `crossing-code.ts`, `crossing.ts` | values into the program and changes back, by functions of numbers |
| `program.ts` | the program for the optimizer; `src/compiler/python-session.ts` has the rest of the compiler |

A browser's stack is too short for Python's 1000 nested interpreted calls. With `SessionHost.safeDepth`, functions that call themselves are compiled from that
depth on, however rarely they run, because compiled calls take less of it.

Compiled code works on copies. Only when it has succeeded, its changes go to the objects of the session. After an exception, an `int`
beyond 2^53 - 1, a full stack or Ctrl-C the copies are dropped and the interpreter does the same part again, so every error
that a session shows is the interpreter's. The compiler refuses other things than the interpreter; what it refuses stays interpreted. That
includes `__init__` called directly, functions made in functions, and loops that show values. The `else` of a loop is not part
of its compiled passes. `SessionHost.note` tells the reason.

What compiled code can still change: a number, text or tuple that it has moved is an equal one, so js2 can refuse an `is` that it
answered before. An object that it has made has its fields in the order of those that were there. Code that the interpreter refuses,
such as `del items[0]` in a function, can work once it is compiled. A NaN that compiled code makes itself is not found in a list.

## Values without a known type

With the option `objects` (`pnpm run python` sets it, `--typed` leaves it out), the compiler finds types that the program
does not write. A function with a parameter or a result without a type gets one version for each combination of types that the program
calls it with, at most 8 ([#10087](../../../plan/issues/10087-python-types-from-calls.md)). `versions.ts` makes them, in the way
of `generic.ts` for Python's library, and an attempt that is thrown away finds the type of the result. A function without types that nobody calls is not translated, so its errors are not reported.

Integers have any length in such a version, and everywhere in a program that declares no type at all
([#10207](../../../plan/issues/10207-python-top-level-integers.md)). Their type is `INTEGER`: a number up to ±(2^53 − 1), else a NaN with the
address of CPython's integer in it (`objects/integers.ts`). If the program declares one type somewhere, the code outside of its functions keeps the bound of `int`.
`json` and `textwrap`, which are our own code, keep that bound too, as does an `Any`: a larger integer that goes there raises `OverflowError`.
An object that goes there becomes an `Any`.

A list, a dictionary or a set that starts empty has the type of what the program first puts into it
([#10150](../../../plan/issues/10150-python-types-of-empty-containers.md)). `open-types.ts` gives it an `OpenType` until two types meet and
one of them says what is open in the other (`match`). In the same way a list, a dictionary, a set or a tuple holds integers of any length as
soon as the program puts one into any container of the same type, also where that type is declared. Not in a generator, where an
empty literal needs a declaration, nor in a union or with None: a `list[int | None]` refuses an integer without a bound. Known limit: Wasm's
garbage collector tells nobody when a container dies, so the integers beyond 2^53 − 1 in it are never freed. One whose
place in a list another value takes is.

All instances of a class have one layout, so a parameter of `__init__` and a field without a declared type have one type for the whole
program ([#10177](../../../plan/issues/10177-python-classes-without-types.md)): the one that all values have in common that come to this
place (`places.ts`), such as `int | None`. If nothing but an object can be all of them, or if an operation needs one, the
field holds an object. The same goes for a place that would contain itself, as after `self.x = [self.x]`. What a field holds is released when another value takes its place, but not when the instance dies.

A variable that starts with `None`, and a parameter that gets `None`, have the type of what else comes there, or None
([#10190](../../../plan/issues/10190-python-none-without-a-check.md)). An operation on such a value needs no `is not None` in front: the program asks while it
runs and raises Python's error (`operands.ts`). Without the option `objects` it has to ask, as type checkers want it.

Byte literals (`b`, `br`, `rb`) are separate from text from the first token onwards.
The lexer stores one code unit per byte. A program that needs bytes at run time
requires WasmGC with CPython's object library. At startup the library makes each
distinct literal once with `_PyUnicode_AsLatin1String`, preserving all 256 values
and embedded zeros. Rebinding the name `bytes` does not affect a literal.

The evaluator can work with known bytes, including iteration, indexing, slicing,
comparison, membership, concatenation, repetition, `hex()` and dictionary keys.
For `int` and `float` it feeds ASCII bytes to the same parser as strings.
Invalid input keeps the original bytes in the error. A non-ASCII byte is
invalid even when the corresponding Unicode character is whitespace.
Staged calls can also pass a string or integer base computed at run time
to the typed frontend. A bytes value still needs a known base.

Known `bytearray` values share their storage with one-dimensional unsigned
`memoryview` objects (format `B`). Slices of a view preserve the original
exporter, offset and stride, including for reversed and read-only views.
An array slice makes a copy. Writes, in-place repetition and concatenation
preserve the array's identity. Release every view explicitly before resizing
an array. Evaluation refuses a resize if it cannot prove the views have
been released. It cannot observe when Python drops a temporary reference.
Numeric conversion accepts contiguous views without an explicit base.
Errors requiring an object address in the representation remain unsupported.

The residual program has no bytes type. Run
`node --import tsx tests/dogfood/python-quopri.mjs /path/to/Python-3.13.18/Lib`
to compare four unmodified functions from CPython's `quopri.py` with the host's
Python 3.14 on every byte. It imports the entire file on WasmGC and linear
memory and exercises the four helpers. Other functions may need more imports.

For known strings and bytes the staged compiler runs CPython 3.13.18's
`codecs.py`, `encodings/__init__.py`, aliases and codec files. It supplies
the low-level `_codecs` operations for UTF-8, ASCII, Latin-1 and character
maps. The bundle includes UTF-8 with and without a signature, ASCII, Latin-1
and Windows-1252. Pass the original CPython Lib directory to use other
supported character maps. Each evaluation gets a separate registry.
The compiler handles strict, ignore and replace for these codecs. It refuses
unsupported conversions, including missing standard codecs, before a custom
search function could silently override them. The residual program still
cannot print text containing characters beyond U+FFFF.

For abstract base classes the staged compiler runs CPython 3.13.18's
`abc.py` and `_py_abc.py`. A supplied module takes precedence over the
bundled file. The original Python metaclass finds abstract methods,
registers virtual subclasses and invalidates caches. The evaluator runs
`type.__new__` and the inherited `__init_subclass__` hook with class
keywords. It enforces abstractness at allocation, including direct calls
to `object.__new__`.

The class registries use a subset of `_weakrefset`. Classes stay alive
throughout evaluation. Subclasses of `int` and `str` support inheritance
queries only. The compiler refuses their construction, nonempty slots,
and metaclasses with a custom `__call__`. A context manager can handle
an exception known at compile time. It can pass the traceback along but
cannot inspect its frames.

The staged compiler also loads CPython's original `heapq.py` when the caller
supplies no module. Its Python implementation handles a missing C accelerator,
including at the interactive prompt. To measure other original sources, run
`node --import tsx tests/dogfood/python-stdlib-parse.mjs /path/to/Lib wasmgc`
or use `linear` for the other backend. Omitting the backend measures syntax alone.
The optional execution report distinguishes compiler refusals, shadowed files,
errors at initialization, missing lookups and results of selected API calls.
An identical bundled copy counts as original. The `missing` list includes
optional imports that Python can handle. The API reference is the local
`python3 -I` and uses its own standard library.

What is still not proven is an object of CPython 3.14 ([#9882](../../../plan/issues/9882-cpython-objects-for-untyped-python.md),
[ADR-0025](../../../docs/adr/0025-cpython-objects-for-untyped-python.md)): a variable that gets values of two types,
a parameter that gets such a value or whose function has too many versions, a dictionary of mixed values, and what any operation on those gives. CPython's C code does the
operation. The types come first: `typedOr` in `fallback.ts` asks the translation above for each expression and each
target, and only what that refuses works on objects. A program that it takes as a whole has the same bytes with and
without the option. `Any` is the type above with its few known arms, until the program puts something else into one. The
functions of Python's library keep one version for each combination of types and take no object. `objects/` has:

| File | |
| --- | --- |
| `fallback.ts` | types first, else objects |
| `knowledge.ts` | which variables and expressions have to be objects. Something new starts the translation of the function again, and then that of the program |
| `integers.ts`, `integer-values.ts` | integers of any length, and which values are these |
| `runtime.ts` | calls of the library, and the constants of the program |
| `ownership.ts` | who releases which reference |
| `conversions.ts` | from a value of a known type to an object and back |
| `expressions.ts`, `displays.ts`, `operations.ts` | the expressions, the literals and comprehensions, and the operations |
| `dynamic.ts` | the operations that `any.ts` asks for |
| `names.ts` | the built-in functions and types |
| `prelude.ts` | texts and errors on their way across, in Python |
| `library.ts` | what a program takes from `third_party/cpython/objects.wasm`, or from `integers.wasm` if it has integers and no other objects ([#10166](../../../plan/issues/10166-python-small-integer-library.md)) |

Not supported yet: objects in generators, in lists with a declared type and as arguments of the library's
functions, instances, iterators and functions as objects, `*` in calls and lists, attributes with
two underscores in front, `hash`, the linear backend.

Functions with all their types keep the bound of `int`, and so does the code outside of functions if the program declares a type anywhere
([#10207](../../../plan/issues/10207-python-top-level-integers.md)). Elsewhere, so in a version of a function and in a class or a program without any annotation, what
operators, `sum()`, `int()` and `round()` give can have any length, and so can the variables that nobody declared and what
containers and fields without a declared type hold. Bounded are what `range()` counts, `math.floor()` and the arguments of the library's other functions:
beyond the bound they raise `OverflowError`.

Where it differs from CPython:

- An object given to a declared type has to be of exactly that type. An `int` where a `float` is declared raises
  `TypeError`, for otherwise `2` would print as `2.0`. A text given to a `str` cannot have characters beyond U+FFFF or
  halves of a surrogate pair.
- A number or a text of a known type is a new object each time it becomes one. `is` between them is refused, but behind a
  call it answers `False` for what was one variable, and a NaN is not found in the list it was put into.
- Complex numbers, `list[int]` as a value, codecs other than UTF-8, ASCII and Latin-1, and divisions of integers with
  thousands of digits raise `NotImplementedError`.
- Endless recursion and lists nested thousands deep end with the engine's own stack error.
- An index beyond ±(2^53 − 1) raises `IndexError` with the text that CPython has for one beyond 2^63.
- `print` writes nothing if the text of one of its arguments raises an exception, where CPython has written those before it.
- Some messages are worded differently, and none ends with "Did you mean".
- An exception that is caught leaves objects in the memory: those of the statement that it came from, and the variables of
  every function that it ends.
- In `x.name(…)` the arguments are evaluated before the method is looked up, which shows where `x` has no such method.

## Python's library

`import heapq`, `from bisect import insort`: a module of `third_party/cpython/Lib/`, CPython's own file without a change
([#9621](../../../plan/issues/9621-python-library-from-its-source.md)). Its functions have no types, so `generic.ts` makes one function of the
program for each combination of argument types that is called, as a C++ template does. What it returns comes from a first translation of its
code that is thrown away (`inference.ts`). An argument that is None or the name of a function belongs to the combination:
`key is None` is decided by the compiler, and `key(x)` is a direct call. An `object()` that stands for a missing value is None under
another name. A variable can get a value of another type outside of loops and `try`, and a `try` around `len(x)` goes one way at compile time.

An import can load several modules in order, as in `import colorsys, math`. Evaluation also accepts an alias
on each clause. The typed frontend reads functions, aliases such as `bisect = bisect_right`, and floating-point
constants written as literals or ratios of two float literals with a nonzero denominator. It skips other module code. A
refusal inside of a function stands at the call. These names win over a file of the program with the same name.

| Module   | Supported                                                                             | Refused                                          |
| -------- | ------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `bisect` | all                                                                                   |                                                  |
| `colorsys` | all six RGB, HLS, HSV and YIQ conversions on floats, also during evaluation | |
| `heapq`  | `heappush`, `heappop`, `heapify`, `heapreplace`, `heappushpop`, `nlargest`, `nsmallest` | `merge`: its empty list needs a type             |
| `math`   | all functions but `fma`                                                               | an int beyond 2**53 - 1                          |
| `itertools` | all but `batched`; `import itertools as it`, `chain.from_iterable` | a length of the tuples that is no constant: `permutations(x)` without `r`; `tee` with a number |

CPython's `math` is in C, so `math-code.ts` has it in Python of our own. What CPython calculates itself (`fsum`, `hypot`, `gamma` without its
powers, …) is the same to the last digit. For the rest it asks the C library of the machine, whose last digit is not the same everywhere.
`precise-code.ts` gives the float that is next to the true value, as glibc does: in a comparison of 2,000 random values for
each function up to 4 in 1,000 had another last digit. A known difference is `cbrt`, where glibc is off by a digit for every second number.
`sin`, `cos`, `tan`, `acos`, `atan`, `atan2`, `exp`, `log`, `log2`, `pow` and `**` are JavaScript's instead, since the precise way takes three to nine
times as long: 3 to 18 percent of their values have another last digit. `sinh`, `tanh`, `expm1` and `log1p` are JavaScript's too, which are as exact.

`itertools-code.ts` can say `r: Constant` for an argument that the compiler has to know, and `*iterables` for a tuple of all others.
`_tuple(pool[places[index]] for index in range(r))` is a tuple with an element for each `index` (`constant-tuples.ts`).

To measure syntax support, run `node --import tsx tests/dogfood/python-stdlib-parse.mjs /path/to/Python-3.13.18/Lib`.
The JSON lists each accepted file and the first diagnostic for each refusal. It excludes the test trees and bundled
packages. A file can parse while its dependencies, initialization or function calls still need support.

## Modules

`tokens.ts` → `expressions.ts`, `parser.ts` (tree: `syntax.ts`) →
`lower-statement.ts`, `lower-expression.ts` (with `arguments.ts`, `constants.ts`, `numbers.ts`, `bits.ts`,
`containers.ts`, `tuples.ts`, `instances.ts`, `comparisons.ts`, `texts.ts` with `printable.ts`, `targets.ts`,
`annotations.ts`, `builtins.ts`, `runtime-calls.ts`; exceptions: `raising.ts`, `handlers.ts`, `exception-values.ts`,
`exceptions.ts`; loops: `loops.ts`, `comprehensions.ts`, `iterators.ts`, `iteration.ts`, `iterables.ts`, `generators.ts`; state: `body.ts`, `variables.ts`, `known.ts` with `narrowing.ts`, `initialization.ts`, `names.ts`,
`module.ts`; missing annotations: `annotating/`; library: `library.ts`, `generic.ts`, `inference.ts`, our own modules in `…-code.ts`; types: `types.ts`, `structs.ts`,
`classes.ts`) → `code.ts`, the code of one
module → `program.ts`, a program in Python alone, or `imported/`, a module that TypeScript imports: `facade.ts` (its
TypeScript side), `entries.ts` (what that side calls), `exits.ts` (what Python calls), `join.ts` (both in one program).
`src/compiler/python-program.ts` compiles and runs it.
