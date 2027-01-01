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
- The text of an instance whose `__repr__` comes back to the same list, or of a
  `@dataclass` that holds itself, ends in a host error; Python writes `[...]` or `...` there.
- `==` between two tuples whose elements are of the type `A | int` asks an `__eq__` of the program also for one
  and the same instance; Python does not.
- An `AttributeError` comes without Python's hint "Did you mean".
- On linear memory nothing is freed yet, so a program that makes instances
  without end runs out of memory.
- Two tuples or lists with the same `nan` object are equal in Python, which looks at the object first. Here a `nan` equals
  nothing, also in a tuple.
- A `key` of `heapq.merge` that raises `StopIteration` ends the result; in Python it ends the source of that value.
- `heapq` uses its Python implementation. For an empty heap, the CPython C accelerator
  says "index out of range" instead of "pop from empty list".
- A division by zero always says "division by zero", as CPython 3.14 does; 3.13 has three texts.
- The code has to be valid Python; not every syntax error is reported.

Supported: `int`, `float`, `bool`, `str`, lists, dictionaries and sets; tuples with the types of their elements (`tuple[int, str]`), and of any length (`tuple[int, ...]`); functions with constant defaults, arguments by name, module variables;
classes with `__init__`, `__str__`, `__repr__`, `__eq__`, `__hash__`, `__lt__` and its siblings, and methods; `@dataclass`; `a, (b, c) = value`, also behind `for`; `is`; `if`, `while`, `for` over `range`, `reversed(range(…))`, lists and strings;
`raise` of a built-in exception with one text, and `try` with `except`, `else` and `finally`; f-strings; `print`, `len`,
`abs`, `min`, `max`, `int`, `float`, `str`, `repr`, `bool`, `ord`, `chr`;
generators, `lambda`, list comprehensions, slices (assigned and deleted ones without a step), all methods of lists, `del` for elements and slices, `+=` for lists, and the functions of `iterables.ts`.
Not supported: inheritance, other special methods, class variables, other decorators,
an empty tuple without a type, functions inside functions, two lambdas in one variable, and everything else.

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

The parameter of `__lt__` and its siblings is another instance of the class or None. That of `__eq__` can be `object` too
([#10810](../../../plan/issues/10810-python-own-equality.md)): the method is translated once for instances of the class and
once for everything else, where `isinstance(other, C)` is false (`own-equality.ts`). If that second one still uses `other`,
or `__eq__` only takes the class, a comparison with a value of another type is refused. In an `__eq__` that is
declared `-> bool`, `return NotImplemented` and `return NotImplemented if … else …` are supported, and Python then asks the
other one; in any other place the name is refused.

`match` takes every kind of pattern: literals, names, `_`, `|`, `as`, sequences with a `*rest`, dictionaries with a `**rest` and
classes, whose arguments come from a dataclass or `__match_args__`. The tests follow the rules of `==`, `isinstance`
and `in` here; a pattern for a field that the class does not have is refused, and so is one for a `deque`, and one with brackets or
braces for a value whose type only the run knows. An AttributeError that a property raises is an error here, while Python goes
on with the next case. Where the cases, or an `if` chain, name every type or every member of an enum, nothing has to follow them
(`True` and `False` together do need a `case _` or a `return` behind them). If a variable of a class is None there, the program
stops, while Python returns None.

`@property` with `@x.setter`, `@staticmethod` and `@classmethod` work as in Python. `cls` is the class itself, as no class
has another one below it, so nothing else can have its name or that of the class in such a method. A property gives a value,
its setter takes one of the same type, and without a setter an assignment is refused. For `self.x = value` in `__init__`, also
in an `if`, the code of the setter becomes a part of `__init__` and can give fields their first value. It stays a call, for which
all fields need a value, if the setter has a `return`, a `try`, a `with`, a `match`, a `del` or a `global`, or uses a name that
`__init__` has too. `A.parse` can be an argument; `a.parse`, the property itself (`A.x`) and `cls.__name__` cannot. In TypeScript
a property is one of the class, and a static or class method a static one; in a file that TypeScript imports, these methods
need their annotations.

With `__hash__(self) -> int` the instances can be keys of a dictionary and elements of a set. `hash(…)` is only supported in
a `__hash__`, which the program cannot call itself. For whole numbers, booleans and a variable that is None it is CPython's. For
a text, a tuple or a number with a fraction it is another number, so a set of such instances has an order of its own, and
`__hash__` and `__eq__` can run more or less often than in CPython. A class with `__eq__` and without `__hash__` has no
hash, as in Python; one with neither is refused as a key, where Python takes its identity. `d[key]` needs a `__repr__`
too, for the text of the `KeyError`.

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
What it does is written in Python (`dictionary-code.ts`), as functions without types. Keys are numbers, strings, `bool`, `frozenset`, tuples, unions of these and each of them or None.
Literals, comprehensions, `in`, `del`, `==`, `print`, `get`, `pop`, `popitem`, `setdefault` with a value, `update` with a dictionary, pairs or a generator, `copy`,
`clear`, `keys`, `values` and `items` are supported. Known differences: a loop over a dictionary that the program changes without changing its size can give
other keys than in Python; a `__repr__` that adds to the dictionary while it is printed raises `RuntimeError`; an empty literal needs a type.

`dict()`, `dict(a=1)`, `dict(pairs)` and `dict(other)` make one too (`collection-classes.ts`). `defaultdict` and `Counter`
([#10731](../../../plan/issues/10731-python-defaultdict-and-counter.md)) are dictionaries of a class of their own, whose name is a part of the type: they do not fit where `dict[str, int]`
is declared, and `dict(counts)` makes a copy that does. What a `defaultdict` makes for a missing key has to be known: a class such as `list`, `int` or `Counter`, or a lambda without
parameters for an empty value or a constant. `lambda: [0] * 26`, own classes and a constant that could raise an exception (`1 // 0`) are refused. `Counter` has `elements`, `most_common`, `total`, `update`, `subtract`,
what a dictionary has, `==`, `+`, `-`, `|`, `&` and their in-place forms between counters of one type; `fromkeys`, keyword arguments, `+c`, `-c`, `<` and `c += {…}` are refused.
Its counts are integers. The entries of an `Any` cannot be taken, for only the run knows whether it is a dictionary. Known difference: the text of a `defaultdict` with a lambda has no address, `defaultdict(<function <lambda>>, {})`.

## Sets

`set[int]` and `frozenset[int]` ([#9708](../../../plan/issues/9708-python-sets.md)) are a struct of lists too: the elements, their hashes and an open table. What they do is
written in Python (`set-code.ts`), step by step as in CPython 3.13, since a program can see the order of the table: elements that are numbers without a fraction come in the
same order as there, also after `pop` and a set literal that CPython builds before the program runs. The elements are what the keys of a dictionary can be, and `frozenset`
is one of these. Literals, comprehensions, `set(…)`, `frozenset(…)`, all methods, the operators, `|=` and its siblings, `in`, comparisons and loops are supported. An empty set needs a type:
`seen: set[int] = set()`. Two sets in `|`, `&` and `^` have to have elements of one type. Known differences: strings have another order in each run of CPython, and one that does not
change here; tuples, `frozenset` as an element and numbers with a fraction or beyond 2**53 - 1 have an order of our own; a `nan` is in no set, where Python finds the same object.

## Deques

`deque[int]` ([#10726](../../../plan/issues/10726-python-deque-and-typing-names.md)) of `collections` is a list that is used as a ring, so a value costs the same at both ends (`deque-code.ts`).
`deque(values, maxlen)`, all methods, `maxlen`, indexes, `del`, `in`, `+`, `*`, `+=`, `*=`, comparisons, `reversed` and loops are supported. An empty one needs a type:
`todo: deque[int] = deque()`. The ring only shrinks with `clear`: what is taken out can stay in memory until its place is used again. `isinstance(value, deque)` is refused.
Known differences: the message of `index` and `remove` names an element without a text of its own by its type, where Python writes an address; an iterator that has ended says no more
that the deque has changed since; `maxlen` ends at 2**53 - 1.

## Names for types

`Optional`, `Union`, `List`, `Dict`, `Set`, `FrozenSet`, `Tuple` and `Deque` of `typing` mean the types that Python writes `X | None`, `X | Y`, `list` and so on, also as `typing.Optional`. They have to be
imported by their own names, and have no meaning outside of annotations.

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
| Kernels in C: `torch/kernels.ts`, compiled by `packages/frontend-c/` | the same Wasm module |
| Matrix products, softmax, GELU and layer norm: PyTorch's own C++ and XNNPACK, compiled by clang, in `torch/generated/`, written by `scripts/build-pytorch-kernels.mts` | the same Wasm module |
| `numpy`: NumPy's own functions in Python and loops in C (`numpy/generated/sources.ts`, from `third_party/numpy`) on arrays of our own (`numpy/{arrays,shapes,indexing,reductions,creation,types,umath}.ts`) | compile time, down to addresses |
| The rest of its C: `numpy/kernels.ts`, and the texts of arrays, `numpy/printing.ts` | the same Wasm module |
| `numpy.random`: `numpy/random/` on NumPy's own distributions in C, with seeds and PCG64 in `numpy/random/kernels.ts` | compile time, and the same Wasm module |
| The same kernels for the graphics processor: `torch/webgpu/`, in WGSL behind functions in C | the same Wasm module, shaders on the host's WebGPU |
| The memory of the arrays, in C, for every library: `memory-kernels.ts` | the same Wasm module |

`libraries.ts` lists the libraries: their modules in Python, and the kernels in C that `_kernels` gives them. Only the
C of libraries that the program imports is read. `standard/` has the modules of Python's own library.

**Complex numbers** use the arithmetic in CPython 3.14.6's
`Objects/complexobject.c`. With known operands the compiler evaluates
these functions directly. With runtime operands it keeps a pair of
floats through branches and loops and links the needed C operations
into the standalone module. See the [build instructions](../../../third_party/cpython/README.md).
The mixed real/complex operations preserve signed zero. Clang's
`-ffp-contract=off` matches the Wasm interpreter. A native CPython build
using fused multiply-add can round differently. Runtime components support
arithmetic, comparisons for equality, truth tests, conjugation, `abs`,
`repr` and numeric formatting. Packing a complex number with `struct`
still requires known components.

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
- The default `sys.stderr` is None. A supplied stream receives warnings.
- Weak references and instance finalizers share a reachability check at statement boundaries.
  It follows frames, modules, operands, containers, closure cells and generator locals when their
  lifetime is known. A finalizer runs once, before weak reference callbacks. Resurrection keeps the
  referent alive. Errors go to `sys.unraisablehook`. Remaining global instances run after exit handlers.
  The evaluator refuses uncertain ownership, including disconnected cycles through the referent and
  suspensions with hidden operands. Release within a single expression and weak proxies remain unsupported.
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

Known `bytearray` and `array.array` values share storage with `memoryview`.
Native casts support scalar and multidimensional shapes. Views retain the
exporter, offset and strides when sliced or made read-only. The first
axis determines length and all axes determine the byte count for `struct`.
Tuple indexing accesses a single element. As in CPython, extracting a
multidimensional subview with an integer index raises NotImplementedError.
An array slice makes a copy. Writes, in-place repetition and concatenation
preserve the array's identity. Resizing raises BufferError while a view is
held by a name, container, bound method, default argument or sequence
iterator. Iterators release their source when they report exhaustion.
An unused temporary view no longer blocks a later resize. Explicit release
is useful when a reference might be hidden in a suspended generator,
closure or reference cycle. The evaluator refuses an uncertain resize.
Numeric conversion accepts contiguous views without an explicit base.
Errors requiring an object address in the representation remain unsupported.

The residual program has no bytes type. Run
`node --import tsx tests/dogfood/python-quopri.mjs /path/to/Python-3.13.18/Lib`
to compare four unmodified functions from CPython's `quopri.py` with the host's
Python 3.14 on every byte. It imports the entire file on WasmGC and linear
memory and exercises the four helpers. Other functions may need more imports.

The staged frontend also supplies `io.BytesIO` and `quopri` from the
repository's CPython 3.14.6 source archive. The generator selects the
memory, buffered and raw file stream classes from `_pyio.py`, excluding the IOBase finalizer. Use
`close()` or a context manager for deterministic cleanup. The original quopri module uses CPython's quoted-printable routines in
`binascii`. The same standalone Wasm object supplies hex, Base64, uuencode
and checksums for known input buffers up to 32 MiB minus one byte.
Rebuild with `node scripts/cpython-objects/build-binascii.mjs "$CPYTHON" "$WASI_SDK"`
using CPython 3.14.6 and WASI SDK 29. Append `--check` to verify the generated bytes.
It can encode and decode messages with these streams, including header
mode and soft line breaks.

The original Python implementations of `StringIO`, `TextIOWrapper`
and `IncrementalNewlineDecoder` are available from `_pyio`. The staged
`io` facade also exports `StringIO` and `TextIOBase`. The text
classes use the same binary streams, the incremental codec registry
and WASI's UTF-8 defaults. The Python implementation of StringIO
uses byte positions and decoder state for seek and tell. The C
implementation in io has different character positioning. These
in-memory objects work during translation. Use `print(..., file=stream)`
to write to them or to another object with a write method.

Known integers in staged expressions can grow beyond 53 bits. This
includes literals, conversion from strings, integer arithmetic, shifts,
comparison, bit_count and bit_length. True division rounds an integer
ratio once. A value that fits again can enter a residual scalar. The
staged compiler limits the size of shifts and powers. Large integers
are not a new representation for runtime parameters declared as int.

For known strings and bytes the staged compiler runs the bundled CPython
`codecs.py`, `encodings/__init__.py`, aliases and codec files. Each evaluation gets
its own registry. The original UTF-16 and UTF-32 modules from CPython 3.14.6
manage stream state, byte order and incremental buffers. The staged
`_codecs` primitives read and write code units, report consumed byte counts
and expose decoding errors with their original offsets. The standard
library includes ASCII, Latin-1, UTF-8 with and without a signature,
UTF-16 and UTF-32 in both byte orders, Windows-1252 and KOI8 variants.
Pass the original CPython Lib directory to use other supported character maps.
Unsupported codecs stop compilation before a custom search function can
silently override them. The UTF codecs accept individual surrogate code
points with surrogatepass. The lexer still refuses adjacent high and low
surrogate escapes that would coalesce into one character in the syntax tree.

The staged methods on `bytes` and `bytearray` use ASCII character classes.
They include case conversion, justification, tab expansion, hex conversion
and translation tables. Width and repetition checks use the 32-bit target's
index limits. Text searches
and literal output can include supplementary characters. Typed runtime
strings used for indexing still require one UTF-16 unit per character.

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

The evaluator imports the C extension `_bisect` for searches and insertions it
can perform during compilation. Blocking that import keeps the functions in
CPython's `Lib/bisect.py`. For runtime scalar sequences the compiler specializes
the same library source after converting the extension's bounds, including
its `hi=-1` sentinel. Runtime keys must be representable by the typed frontend.

`import heapq`, `from bisect import insort`: a module of `third_party/cpython/Lib/`, CPython's own file without a change
([#9621](../../../plan/issues/9621-python-library-from-its-source.md)). Its functions have no types, so `generic.ts` makes one function of the
program for each combination of argument types that is called, as a C++ template does. What it returns comes from a first translation of its
code that is thrown away (`inference.ts`). An argument that is None or the name of a function belongs to the combination:
`key is None` is decided by the compiler, and `key(x)` is a direct call. An `object()` that stands for a missing value is None under
another name. `*values` in a call stands for the elements of a variable with a tuple, or, for a list `values` that is
the only positional argument, for all arguments of a function that takes any number, such as `merge`. A variable can get a value of another type outside of loops and `try`, and a `try` around `len(x)` goes one way at compile time.

An import can load several modules in order, as in `import colorsys, math`. Evaluation also accepts an alias
on each clause. The typed frontend reads functions, aliases such as `bisect = bisect_right`, and floating-point
constants written as literals or ratios of two float literals with a nonzero denominator. It skips other module code. A
refusal inside of a function stands at the call. These names win over a file of the program with the same name.

| Module   | Supported                                                                             | Refused                                          |
| -------- | ------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `bisect` | all                                                                                   |                                                  |
| `colorsys` | all six RGB, HLS, HSV and YIQ conversions on floats, also during evaluation | |
| `collections` | `deque`, `defaultdict`, `Counter` | `OrderedDict`, `namedtuple`, `ChainMap` |
| `dataclasses` | `dataclass`, `field`, `replace`, `asdict`, `FrozenInstanceError` | `astuple`, `dict_factory=`, `fields`, `InitVar`, `ClassVar`, `KW_ONLY`, `hash=`, `metadata=`, a base class, a frozen class with its own `__init__`, a default that is no constant, `raise FrozenInstanceError` |
| `enum` | `Enum`, `IntEnum`, `StrEnum`, `auto`, `unique`; `int` or `str` in front of `Enum` | `Flag`, `IntFlag`, `__init__`, `_missing_`, methods like `__lt__` or `__add__` beside `int` or `str`, a value that is no constant, `1 in Color`, the class as a value such as `print(Color)`, `__members__`, an enum in a file that TypeScript imports |
| `functools` | `cache`, `lru_cache`, `reduce`, `partial`, `cmp_to_key` as the key of `sorted` and `sort` | `wraps`, `cached_property`, `total_ordering`, `singledispatch`, a cached method, `typed=True`, a `maxsize=` that is no plain number |
| `heapq`  | all, also `merge(*runs)`; `merge` is not from CPython's file but from `heap-code.ts` | `merge` of nothing, or of values of several types |
| `math`   | all functions but `fma`                                                               | an int beyond 2**53 - 1                          |
| `itertools` | all; `import itertools as it`, `chain.from_iterable` | `chain(*lists)` for a list; `product` of nothing, or of iterables of several types with a `repeat` that only the run knows |
| `operator` | the functions for the operators with the in-place ones, `itemgetter`, `attrgetter`, `methodcaller`, `countOf`, `indexOf` | `concat`, `index`, `length_hint`, `matmul`, `call`, the names with underscores such as `__add__`; a function as a value in a dictionary or a list; an exponent of whole numbers that is no constant |

A `@dataclass` ([#10716](../../../plan/issues/10716-python-dataclasses.md)) becomes the class with the methods that Python writes for it,
before any type is known (`dataclasses.ts`). Its text, `==` and order are a part of the program only if something uses them, so a field can have a
type without these. A `default_factory` is a lambda without parameters, or the name of a function, of a class or of a type such as `list`: a variable could change. With
`frozen=True` or `unsafe_hash=True` the instances can be keys of a dictionary and elements of a set, if the fields have a hash; such a set has an order
of its own, as one of tuples has. A field with `init=False` and without a default gets its value from `__post_init__`, which then is a part of
`__init__` and cannot use the name of another field for a variable.

`asdict` ([#10796](../../../plan/issues/10796-python-asdict.md)) gives a `dict[str, Any]` that shares nothing with the instance. An `Any` holds only what JSON
has, so a field is refused there that holds a tuple, a set, a `deque`, a `defaultdict`, a `Counter`, a dictionary with other keys than texts, an instance of a class that is no
dataclass, or the member of an enum, except that of an `IntEnum` or a `StrEnum`, which becomes its value. `asdict` of a variable of the type `Any` is refused too.

An `Enum` ([#10775](../../../plan/issues/10775-python-enum.md)) becomes a class with one instance for each member before any type is known (`enums.ts`). The compiler calculates the
values itself, so it knows which names stand for one member. A member of an `IntEnum`, a `StrEnum` or an `Enum` beside `int` or `str` becomes its number or its text where an
operation or a type needs one (`mixed-members.ts`). The name of an enum has no other meaning anywhere in the program: it is no variable, parameter, function or import. The order of
a set of members is one of the many that CPython can have. Known differences: in a place for an `int` or a `str`, such as a `list[int]`, the member of an `IntEnum` or a `StrEnum` is
only its value, so `repr` shows `1` and not `<Level.LOW: 1>`. The member of an enum beside `int` or `str` prints another text than its value, so such a place takes only its
`.value`, but `d[Kind.A]` and `d.get(Kind.A)` find `"a"`. None in the place of a member raises a `TypeError` of our own where a number or a text is needed, also as a key of a `dict[int, …]` and as a bound of a slice.

`@cache` and `@lru_cache` ([#10746](../../../plan/issues/10746-python-functools.md)) become a function that looks into a dictionary first, before any type is known
(`cached-functions.ts`), so the parameters and the result need types, and the arguments have to be possible keys. `f.cache_info()` and `f.cache_clear()` work too; the
information is an object with four fields, no tuple. Known difference: `f(1)`, `f(x=1)` and a call that leaves out a default share one result here, which CPython keeps
apart. `cmp_to_key` calls the comparison for other pairs than CPython does, which only shows if it has an effect. The function that `partial` makes holds its arguments like a `lambda` holds variables (`partials.ts`).

CPython's `math` is in C, so `math-code.ts` has it in Python of our own. What CPython calculates itself (`fsum`, `hypot`, `gamma` without its
powers, …) is the same to the last digit. For the rest it asks the C library of the machine, whose last digit is not the same everywhere.
`precise-code.ts` gives the float that is next to the true value, as glibc does: in a comparison of 2,000 random values for
each function up to 4 in 1,000 had another last digit. A known difference is `cbrt`, where glibc is off by a digit for every second number.
`sin`, `cos`, `tan`, `acos`, `atan`, `atan2`, `exp`, `log`, `log2`, `pow` and `**` are JavaScript's instead, since the precise way takes three to nine
times as long: 3 to 18 percent of their values have another last digit. `sinh`, `tanh`, `expm1` and `log1p` are JavaScript's too, which are as exact.

A `tuple[int, ...]` is a list that nothing changes (`long-tuples.ts`): code that reads one asks for the list with its elements. A tuple with a
fixed length becomes such a tuple where that type is wanted, but not inside of a union, and for an index or a slice that only the run knows, `*`, `index` and
`count` (`tuple-operations.ts`).

`itertools-code.ts` can say `r: Constant` for an argument whose value counts where the compiler knows it, and `*iterables` for a tuple of all others.
`_tuple(pool[places[index]] for index in range(r))` is a tuple with an element for each `index` then (`constant-tuples.ts`), and else a
`tuple[X, ...]`.

To measure syntax support, run `node --import tsx tests/dogfood/python-stdlib-parse.mjs /path/to/Python-3.13.18/Lib`.
The JSON lists each accepted file and the first diagnostic for each refusal. It excludes the test trees and bundled
packages. A file can parse while its dependencies, initialization or function calls still need support.

## Modules

`tokens.ts` → `expressions.ts`, `parser.ts` (tree: `syntax.ts`) →
`lower-statement.ts`, `lower-expression.ts` (with `arguments.ts`, `constants.ts`, `numbers.ts`, `bits.ts`,
`containers.ts`, `tuples.ts`, `long-tuples.ts`, `tuple-operations.ts`, `instances.ts`, `comparisons.ts`, `texts.ts` with `printable.ts`, `targets.ts`,
`annotations.ts`, `builtins.ts`, `runtime-calls.ts`; exceptions: `raising.ts`, `handlers.ts`, `exception-values.ts`,
`exceptions.ts`; loops: `loops.ts`, `comprehensions.ts`, `iterators.ts`, `iteration.ts`, `iterables.ts`, `generators.ts`; state: `body.ts`, `variables.ts`, `known.ts` with `narrowing.ts`, `initialization.ts`, `names.ts`,
`module.ts`; missing annotations: `annotating/`; library: `library.ts`, `generic.ts`, `inference.ts`, our own modules in `…-code.ts`; types: `types.ts`, `structs.ts`,
`classes.ts`) → `code.ts`, the code of one
module → `program.ts`, a program in Python alone, or `imported/`, a module that TypeScript imports: `facade.ts` (its
TypeScript side), `entries.ts` (what that side calls), `exits.ts` (what Python calls), `join.ts` (both in one program).
`src/compiler/python-program.ts` compiles and runs it.

### Unpacking and exceptions in evaluated programs

A fixed-length assignment consumes one extra value at most when it checks an iterator.
A rest target consumes the remainder and stores its share in a list. Class headers
and calls share argument parsing and expansion. A starred subscript always passes
a tuple, even if it expands to a single value.

The parser checks assignment expressions against enclosing comprehension targets
before execution. A comprehension cannot itself be an assignment or deletion
target. The parser reports the kind of comprehension and its source range.
When advancing an iterator inside a comprehension, exceptions point to the
iterable of the current clause. Known syntax errors are visible to Python's
`compile` and to the prompt. A compiler limitation still stops compilation. Future imports bind their
features from CPython's `__future__.py`. The Barry comparison grammar remains unsupported.

An `except*` suite receives only its matched subgroup. The remaining handlers see
the unhandled portion of the original tree. The staged evaluator merges bare
reraises in their original order and keeps new exceptions separate. Suspending
inside the same try statement and handling exception groups in typed code remain
unsupported. Custom group subclasses need further work.

Frame and traceback objects share the code object's operation table.
`tb_lasti` indexes that table in two-byte units. The table follows staged
operations, so the numeric offsets can differ from CPython bytecode.
`traceback.extract_tb` uses `co_positions()` to report source lines and
UTF-8 byte columns. A missing token end leaves the columns unspecified.
Calls made while entering or advancing a for loop point to its iterable.
Bare reraises retain the current exception through `finally` and `__exit__`.

### Template strings in evaluated programs

Python 3.14 template literals share the replacement field parser with f-strings.
The evaluator keeps the original expression and the conversion alongside each
value. It evaluates a nested format specification immediately and leaves the
conversion and formatting of the value to the consumer. CPython's unmodified
`string/templatelib.py` obtains both runtime classes from a literal. The staged
library implements those classes, including ordered iteration and concatenation.
Pickling these objects still needs additional support.

### Generic aliases and type parameters in evaluated programs

A subscription such as `dict[K, list[V]]` keeps its origin and arguments.
`staged/generics.ts` collects parameters by identity in first-use order,
substitutes nested arguments and delegates calls and methods to the origin.
Class construction retains the original bases separately from the classes
used for method lookup.

`staged/type-parameters.ts` provides the scope for a generic function, class
or `type` statement. Alias values, bounds and defaults are evaluated on demand.
A failed lookup leaves the expression available for a later attempt. A nested
function skips the class dictionary while retaining the type parameters.
This covers part of PEP 585, 695 and 696. Variadic substitution, annotation
introspection, serialization and the complete typing module remain open.

### Coroutines and generators in evaluated programs

A call of an async function creates a coroutine or an asynchronous generator.
The body starts on the first step. `staged/suspension.ts` tracks active, suspended
and closed frames and restores the exception being handled when a frame resumes.
`staged/delegation.ts` passes sends, exceptions and close requests through
`await` and `yield from`. `staged/resumable.ts` keeps evaluated operands across
suspension. This preserves side effects and short circuiting. The statement
driver in `staged/generators.ts` also handles `async for`, `async with` and cleanup
on return, break or exception.

The caller drives these objects explicitly. An event loop, traceback inspection,
garbage collection of abandoned coroutines and suspension across unresolved
runtime branches remain outside this support. The typed translation still
rejects async functions. The staged library uses CPython's `copy.py`, selected
context managers and the state and locals helpers in `inspect.py`.

### Sockets in evaluated programs

The compiler uses CPython 3.14.6's original `socket.py`. Each evaluation owns a
private IPv4 namespace and a shared descriptor table for sockets, pipes and
files. TCP streams use the same bounded buffers as pipes. UDP preserves
packet boundaries. The guest's C resolver handles numeric IPv4 addresses,
`localhost` and its local services without consulting the host.
`select` and `poll` inspect the queues, including EOF and half-closed
connections. A positive socket timeout on an empty queue raises
`TimeoutError` without waiting for wall time. There is no concurrent
blocking I/O, host networking, IPv6 or TLS on this path.

### F-string fields

The lexer and expression parser share the same scanner for replacement
fields, including nested quotes, comments, and format specifications.
Line breaks inside a field follow the rules for parenthesized code.
Non-ASCII identifiers use CPython's identifier checks and NFKC tables.
A bare field on an instance calls its format method with an empty
specification. The original source of a debug expression stays literal.

### Structural patterns in evaluated programs

`match` and `case` remain ordinary names outside a match header and its
arms. The parser checks captures and alternatives before executing any
arm. The evaluator computes the subject once, binds a successful pattern
before its guard, and keeps those bindings when the guard fails.
Sequence patterns require a known length. Mapping patterns use `get`
without calling the default factory. Class patterns read `__match_args__`
and treat a missing attribute as a failed match. Known source passed to
`compile` in exec or eval mode uses the same parser as the caller.

Python name lookup uses the frame's live builtin dictionary. Rebinding or
deleting a name through `builtins.__dict__` affects subsequent lookups.
`__main__.__builtins__` exposes the module, and a function's
`__builtins__` exposes its dictionary. An explicit `__builtins__` dictionary
in `eval` or `exec` globals belongs to that execution. Reducing a sequence iterator
resolves the reconstruction callable before reading its cursor because
dictionary lookup can run Python code and exhaust the iterator. Range,
dictionary and set iterators take a snapshot before that lookup.

The staged evaluator supports `iter(callable, sentinel)`. It compares the
sentinel before returning a value, propagates other exceptions and remembers
exhaustion across recursive calls. Sequence iterators use the same cursor for
`next`, `operator.length_hint` and pickle state. The original `pickle.py`
and `copyreg._reconstructor` can restore ordinary user-defined sequences and
their iterators together across protocols 0–5. Dictionary and set iterators
serialize their remaining entries as a list without consuming the original.
See `tests/issue-10821-python-iterators.test.ts` and CPython's `test_iterlen`.

The library includes selected CPython 3.14.6 collection, enum and inspect
definitions. The staged enum classes cover simple values and aliases.
The array implementation supports fixed-size numeric codes `bBhHiIlLqQfd`
through the existing struct implementation. These are partial modules.

### Functions and cells in evaluated programs

A closure shares its enclosing bindings, including empty cells, with
sibling functions. Reading or replacing `cell_contents` uses the same
storage as a `nonlocal` statement. Methods share an implicit `__class__`
cell. Function dictionaries are separate from descriptors such as
`__defaults__` and `__kwdefaults__`. Assigning a compatible `__code__`
keeps the receiving function's globals, defaults and closure cells in
order. Code objects expose argument counts, names and free variables.

`locals()` snapshots function bindings. Module and class namespaces stay
live. Known Python strings passed to `exec` and `eval` use the staged
parser and evaluator, including separate globals and locals dictionaries.
The evaluator accepts function code objects and a matching tuple of
closure cells for `exec`. Nested source evaluation, arbitrary mappings,
bytecode construction and changes between generator and regular code
are outside this subset.

### Enumeration and reversal in evaluated programs

`enumerate` and its subclasses preserve the original iterator and the next
integer index through pickling. A unary `map` calling the built-in `id`,
`len`, `type` or `bool` may borrow a reusable pair. Other consumers get
independent tuples. `reversed` honors `__reversed__` and otherwise reads
the original sequence at descending indices. A sequence can change between
calls. Reversal of dictionaries and their views checks for size changes.

`sys.getrefcount` counts references in the evaluator's visible Python roots
and the argument, excluding compiler bookkeeping. `gc.is_tracked` and
`gc.collect()` cover explicit tracking of reachable tuples and cycles of
mutable containers and instances observed after the module loads. The
evaluator retains candidates until collection. Generation control,
automatic collection timing, exact temporary reference counts and
finalizer behavior remain outside this model.

### Monitoring in evaluated programs

`from sys import monitoring` exposes the CPython 3.14 event constants
and six tool IDs. Use `register_callback` and `set_local_events` on an
ordinary function's `__code__` to receive `LINE` events at statement
boundaries and loop back edges during evaluation. Callbacks run in
descending tool ID order. Returning `DISABLE` suppresses that site for
the tool until `restart_events()`.

The evaluator can inspect global event masks. It rejects active global
callbacks, other local events and monitoring of suspended functions.
Line positions follow source statements. There is no bytecode line table
or instrumentation in the emitted Wasm.

### Warnings in evaluated programs

`warnings` uses CPython 3.14.6's Python filters, registries, warning
records, display hooks, `catch_warnings` and `deprecated`. Each evaluation
has a single global context. The source position comes from the call
stack. CPython's `linecache.py` reads supplied sources, lazy loaders
and the guest filesystem. A deterministic modification counter lets
`checkcache` detect rewrites in the private temporary directory.
The guest cannot read arbitrary host paths or trace allocations.
The warning filters use the same `re` module as application code. Warning
contexts are global in this evaluator.

### Regular expressions

For known inputs, the staged evaluator runs CPython 3.14.6's original
`Lib/re` package. Its parser and compiler produce opcodes for the same
release's C validator and matcher, compiled to a self-contained Wasm
module. Byte strings use one word per byte and text uses one word per
code point. The guest sees 32-bit sizes and a C locale. The shared
matcher has a bounded work budget. It runs at compile time. Programs
that need a new pattern or subject at run time require further lowering.

`Pattern`, `Match` and scanner operations bridge the Python objects and
the matcher. Some details of hashing, memoryview lifetimes, isolated
surrogates and the private `_sre` API are still open. Keep the module
import survey, extracted methods and the full `test_re` suite separate.
See `tests/issue-10623-python-regular-expressions.test.ts`.

Each evaluation starts in `/` with read-only UTF-8 copies of supplied sources
and a private writable `/tmp`. Modules expose absolute virtual paths through
`__file__` so a change of directory preserves access to their sources.
The direct unittest driver changes to `/tmp`,
as the embedded CPython driver does. Both `open` and `io.open` use CPython's
Python stream classes over the staged descriptor table. Separate opens
share contents, duplicates share an offset and unlink preserves open handles.
Files live only during evaluation and never reach the host filesystem.
See `tests/issue-10819-python-tempfiles.test.ts`.

The complex constructor and both byte and Unicode escape decoders
report deprecations through the same filter list. A failing decode
never emits a partial warning. The byte and text interpolation operators
share a parser, with separate bounds for `%c` and byte input for `%b`.

### Unicode data and source escapes

The lexer, the Unicode escape codecs and staged `unicodedata` share
CPython 3.14.6's name lookup. The generated WebAssembly module includes
the 16.0 database and CPython's 3.2 compatibility data. It has no host
imports. The evaluator uses it for known strings, including normalization,
case conversion and character predicates. Programs retain their results
without carrying a copy of the tables. The compiler refuses a database
query that depends on a runtime string.

The two codec modules come from CPython's encodings package. The decoder
keeps incomplete escapes for the next chunk. Malformed escapes in dynamically compiled
source raise SyntaxError. Unsupported representations remain compile errors.

### IP addresses, networks and Python keys

The staged frontend compiles CPython 3.14.6's original `ipaddress.py` and
`functools.cached_property`. IPv6 network iteration keeps arbitrary-precision
range bounds and yields one address at a time. Only `len` needs the range
length to fit the guest's signed 32-bit size type.

For known strings, bytes and tuples, `hash` calls the guest's C algorithms
in an import-free Wasm module. Its zero seed matches this WASI build.
The staged compiler resolves custom keys within each dictionary or set,
comparing colliding keys with Python equality. Rebuild the module with
`node scripts/cpython-objects/build-hash.mjs "$CPYTHON" "$WASI_SDK"`
using CPython 3.14.6 and WASI SDK 29. Append `--check` to verify it.
Use `node scripts/build-python-library.mjs --check` for the Python sources.
### Opcode metadata in evaluated programs

The evaluator loads CPython 3.14.6's original `opcode`, `_opcode_metadata`
and `dis` modules. A standalone Wasm object supplies the C predicates
and stack effects used by `_opcode`. Instruction names, inline caches,
jump targets and extended arguments can be inspected on supplied
CPython byte strings. Module code returned by `compile` starts on line
one in all three modes.

The evaluator does not emit CPython bytecode for its functions.
Disassembling a staged function and replacing its bytecode or location
table still need a CPython code representation. As in the WASI guest,
specialization statistics and tier 2 executors are unavailable.

### Syntax trees and forward references

The staged frontend compiles CPython 3.14.6's complete `ast.py` and
`annotationlib.py`. The library builder reads the pinned abstract grammar
in `third_party/cpython/Python.asdl` to generate the `_ast` class hierarchy,
field order, defaults, match arguments and field types. Rebuild and verify
with `node scripts/build-python-library.mjs --check` after generation.

`compile(..., ast.PyCF_ONLY_AST)` uses the ordinary parser. Only this mode
records expression ends and raw annotation expressions. The conversion
produces nodes for literals, operators, calls, containers, simple assignments,
imports and function definitions. The original `ast.literal_eval` operates on
strings and nodes, and never executes source calls. The interface remains
partial. Control flow statements, comprehensions, complete source ranges,
some constructor warnings, nondefault parse flags and AST-to-code compilation
remain open. The staged deque implements bounded double-ended operations and
mutation checks with integer-indexed storage.

`ForwardRef` supports construction, comparison, representation and string
format for simple references. Class annotation lookup evaluates deferred
expressions in the defining scope. Slot descriptors store values separately
from the instance dictionary and bind to the declaring class.

### Dataclasses and unittest

The compiler uses CPython's original dataclasses.py, including the methods
created through exec. Generated library files also supply namedtuple, Counter,
ChainMap, UserString, signature helpers, path operations, signal and reprlib.
The adapters for inspect, typing, deque and WASI signals cover a subset of the
corresponding modules. The signal adapter does not install host handlers.

Imports can carry original bytes in SourceFile.sourceBytes. Imports, compile,
exec and eval share BOM and encoding-cookie handling for byte sources.
A syntax error in an imported file is catchable. A missing compiler feature
still stops compilation. Tracebacks retain Python frames during unwinding and
materialize their locals on demand. Full instruction ranges and traceback
formatting remain open.

See the [direct unittest runner](../../../tests/dogfood/cpython/README.md#direct-python-compilation)
for reproduction and result accounting.
