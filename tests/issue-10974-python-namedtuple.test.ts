// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compared with CPython 3.14.6 on WASI. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("typed named tuples and class construction on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("builds typed tuple classes and exposes the field defaults to the constructor", async () => {
    await check(
      `from typing import NamedTuple
Emp = NamedTuple('Emp', [('name', str), ('id', int)])
e = Emp("Joe", id=42)
print(e, e.id, Emp._fields, Emp.__annotations__, Emp.__module__)

from typing import NamedTuple
class Span(NamedTuple):
    start: int
    end: int = 0
    def width(self):
        return self.end - self.start
print(Span._fields, Span._field_defaults, Span.__annotations__)
s = Span(1)
print(s, s.start, s.width(), Span.__new__.__annotations__)

from typing import NamedTuple
class Outer:
    class Pair(NamedTuple):
        a: int
        b: int = 0
print(Outer.Pair.__qualname__, Outer.Pair.__orig_bases__ == (NamedTuple,))
print(Outer.Pair.__module__, Outer.Pair.__bases__ == (tuple,))
print(Outer.Pair._make([7,3]), Outer.Pair(2)._replace(a=5))
`,
      `Emp(name='Joe', id=42) 42 ('name', 'id') {'name': <class 'str'>, 'id': <class 'int'>} __main__
('start', 'end') {'end': 0} {'start': <class 'int'>, 'end': <class 'int'>}
Span(start=1, end=0) 1 -1 {'start': <class 'int'>, 'end': <class 'int'>}
Outer.Pair True
__main__ True
Pair(a=7, b=3) Pair(a=5, b=0)
`,
    );
  });
  it("validates annotations and preserves deferred lookups", async () => {
    await check(
      `from typing import NamedTuple, Final
import annotationlib
for f in [Final, (1, 2)]:
    try:
        class X(NamedTuple):
            a: f
    except TypeError as e: print(str(e))
class Z(NamedTuple):
    a: None
    b: "str"
print(Z.__annotations__, Z.__annotate__(annotationlib.Format.VALUE))
print(Z.__annotate__(annotationlib.Format.FORWARDREF))
print(Z.__annotate__(annotationlib.Format.STRING))

from typing import NamedTuple
def f():
    class Later(NamedTuple):
        x: t
    print(Later._fields)
    try: print(Later.__annotations__)
    except NameError: print("pending")
    t = int
    print(Later.__annotations__, Later.__new__.__annotations__)
f()
`,
      `Plain typing.Final is not valid as type argument
field annotation must be a type Got (1, 2).
{'a': <class 'NoneType'>, 'b': ForwardRef('str')} {'a': <class 'NoneType'>, 'b': ForwardRef('str')}
{'a': <class 'NoneType'>, 'b': ForwardRef('str')}
{'a': 'None', 'b': 'str'}
('x',)
pending
{'x': <class 'int'>} {'x': <class 'int'>}
`,
    );
  });
  it("resolves each MRO entry against the same original tuple", async () => {
    await check(
      `class Base: pass
class Root:
    def __mro_entries__(self, bases):
        print(len(bases), bases[0] is self)
        return (Base,)
root=Root()
class Child(root): pass
print(Child.__orig_bases__ == (root,), Child.__bases__ == (Base,), issubclass(Child,Base))

class Invalid:
    def __mro_entries__(self, bases): return []
try:
    class A(Invalid()): pass
except TypeError as e:
    print(str(e))
class A: pass
class B: pass
class C:
    def __mro_entries__(self, bases):
        self.parents = bases
        return (A,B)
class D:
    def __mro_entries__(self, bases):
        self.parents = bases
        return ()
c, d = C(), D()
class Z(c, d): pass
print(Z.__orig_bases__ is c.parents, d.parents is c.parents, Z.__bases__ == (A,B))
`,
      `1 True
True True True
__mro_entries__ must return a tuple
True True True
`,
    );
  });
  it("supports both spellings of a generic tuple and validates argument counts", async () => {
    await check(
      `from typing import NamedTuple, Generic, TypeVar
T = TypeVar('T')
class Pair(NamedTuple, Generic[T]):
    value: T
print(Pair.__bases__ == (tuple,Generic), Pair.__orig_bases__ == (NamedTuple,Generic[T]))
print(Pair.__parameters__ == (T,), Pair[int](42).value)
try: Pair[int,str]
except TypeError as e: print(type(e).__name__)

from typing import NamedTuple, Generic
class Pair[T](NamedTuple):
    value: T
T, = Pair.__type_params__
print(Pair.__bases__ == (tuple,Generic), Pair.__orig_bases__ == (NamedTuple,Generic[T]))
print(Pair.__parameters__ == (T,), Pair[int](42).value)

from typing import NamedTuple, Generic, TypeVar
T = TypeVar('T', default=str)
class Pair(Generic[T], NamedTuple):
    value: T
print(Pair.__mro__ == (Pair, Generic, tuple, object))
print(Pair[int](7), Pair[()].__args__)
try:
    class Invalid(NamedTuple):
        a: int = 0
        b: int
except TypeError as e: print(str(e))
try: NamedTuple()
except TypeError as e: print(str(e))
`,
      `True True
True 42
TypeError
True True
True 42
True
Pair(value=7) (<class 'str'>,)
Non-default namedtuple field b cannot follow default field a
NamedTuple() missing 1 required positional argument: 'typename'
`,
    );
  });
  it("recomputes the MRO after adding a mixin without instance storage", async () => {
    await check(
      `from typing import Generic, TypeVar
T = TypeVar('T')
class Box(Generic[T]): pass
print(Box.__parameters__ == (T,), Box.__bases__ == (Generic,))
print(Box[int].__args__)

from typing import Generic
class Base:
    __slots__=()
    def __init_subclass__(cls, **opts):
        print(cls.__name__)
        super().__init_subclass__(**opts)
class C(tuple): pass
C.__bases__ = (tuple,Base)
print(C.__bases__ == (tuple,Base), C.__mro__ == (C,tuple,Base,object))
C.__init_subclass__()
`,
      `True True
(<class 'int'>,)
True True
C
`,
    );
  });
  it("shares the method closure with the metaclass and rejects super in named tuples", async () => {
    await check(
      `from typing import NamedTuple
try:
    class Invalid(NamedTuple):
        a: int
        def doubled(self):
            return super().count(self.a)
except TypeError as e:
    print(str(e))
class Meta(type):
    def __new__(cls,name,bases,ns):
        import annotationlib
        provider=annotationlib.get_annotate_from_class_namespace(ns)
        print(provider(1), "__classcell__" in ns)
        result=type.__new__(cls,name,bases,ns)
        print(ns["__classcell__"].cell_contents is result)
        return result
    def __getattribute__(cls, name):
        if name == "answer": return 42
        return type.__getattribute__(cls, name)
class Holder(metaclass=Meta):
    item: str
    def owner(self): return __class__
print(Holder().owner() is Holder, Holder.answer, Holder.__name__)
`,
      `uses of super() and __class__ are unsupported in methods of NamedTuple subclasses
{'item': <class 'str'>} True
True
True 42 Holder
`,
    );
  });
  it("preserves future annotations when namedtuple evaluates its constructor inside exec", async () => {
    await check(
      `ns = {}
exec("""from __future__ import annotations
from typing import NamedTuple
class Part(NamedTuple):
    name: str
    n: int = 1
""", ns)
print(ns["Part"]("a"), ns["Part"].__annotations__["n"].__forward_arg__)
print(eval("eval('3 + 2')"))
try: eval("eval('1 / 0')")
except ZeroDivisionError: print(eval("7"))
`,
      `Part(name='a', n=1) int
5
7
`,
    );
  });
  it("keeps the original class across every pickle protocol and both kinds of copy", async () => {
    await check(
      `from typing import NamedTuple
import pickle
from copy import copy, deepcopy
class Record(NamedTuple):
    key: str
    n: int = 0
record = Record("a", 9)
for proto in range(pickle.HIGHEST_PROTOCOL + 1):
    r = pickle.loads(pickle.dumps(record, proto))
    print(proto, r == record, type(r) is Record)
print(copy(record) == record, deepcopy(record) == record)
`,
      `0 True True
1 True True
2 True True
3 True True
4 True True
5 True True
True True
`,
    );
  });
  it("decodes split universal newlines and tracks the encountered line endings", async () => {
    await check(
      `from io import IncrementalNewlineDecoder
for translate in (True,False):
    dec = IncrementalNewlineDecoder(None, translate)
    for part in ('ab\\r','\\nc\\rd','e\\n','f\\r'):
        print(repr(dec.decode(part, False)),repr(dec.newlines))
    print(repr(dec.decode('', True)),repr(dec.newlines))
    dec.reset()
    print(dec.newlines)
`,
      `'ab' None
'\\nc\\nd' ('\\r', '\\r\\n')
'e\\n' ('\\r', '\\n', '\\r\\n')
'f' ('\\r', '\\n', '\\r\\n')
'\\n' ('\\r', '\\n', '\\r\\n')
None
'ab' None
'\\r\\nc\\rd' ('\\r', '\\r\\n')
'e\\n' ('\\r', '\\n', '\\r\\n')
'f' ('\\r', '\\n', '\\r\\n')
'\\r' ('\\r', '\\n', '\\r\\n')
None
`,
    );
  });
  it("checks the function allocator before constructing a new function", async () => {
    await check(
      `def f(): pass
for args in ((),(42,),(int,),(type(f),)):
    try: print(f.__new__(*args))
    except TypeError as e: print(str(e))
`,
      `function.__new__(): not enough arguments
function.__new__(X): X is not a type object (int)
function.__new__(int): int is not a subtype of function
function() missing required argument 'code' (pos 1)
`,
    );
  });
});
