// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
describe.each(["linear", "wasmgc"] as const)("Python slotted dataclasses on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("clears type descriptors without deleting physical storage", async () => {
    await check(
      `import sys
class A:
    def __init__(self): self.x = 7
a = A()
print("__dict__" in vars(A), "__weakref__" in vars(A), hasattr(a, "__dict__"), hasattr(a,"__weakref__"))
print(sys._clear_type_descriptors(A))
print("__dict__" in vars(A), "__weakref__" in vars(A), hasattr(a, "__dict__"), hasattr(a,"__weakref__"))
a.y = 5
print(a.x,a.y)
for bad in (int, object, 12):
    try: sys._clear_type_descriptors(bad)
    except TypeError as e: print(e)
`,
      `True True True True
None
False False False False
7 5
argument is immutable
argument is immutable
_clear_type_descriptors() argument must be type, not int
`,
    );
  });
  it("lays out fields with defaults", async () => {
    await check(
      `from dataclasses import dataclass, fields
@dataclass(slots=True)
class Point:
    x: int
    y: int = 7
p=Point(2)
print(p,p.x,p.y,Point.__slots__,hasattr(p, "__dict__"))
p.y=4
print(p, [f.name for f in fields(p)])
`,
      `Point(x=2, y=7) 2 7 ('x', 'y') False
Point(x=2, y=4) ['x', 'y']
`,
    );
  });
  it("preserves weak references to frozen instances", async () => {
    await check(
      `from dataclasses import dataclass
import weakref
@dataclass(slots=True, frozen=True, weakref_slot=True)
class Key:
    number: int
k=Key(7)
print(k,Key.__slots__,weakref.ref(k)() is k)
try: k.number=9
except AttributeError as ex: print(type(ex).__name__, ex)
`,
      `Key(number=7) ('number', '__weakref__') True
FrozenInstanceError cannot assign to field 'number'
`,
    );
  });
  it("reuses base slots and rebinds zero-argument super", async () => {
    await check(
      `from dataclasses import dataclass
@dataclass(slots=True)
class Base:
    x: int
    def total(self): return self.x
@dataclass(slots=True)
class Child(Base):
    x: int
    y: int
    def total(self): return super().total()+self.y
c = Child(1,2)
print(Child.__slots__,c,c.total(),hasattr(c, '__dict__'))
`,
      `('y',) Child(x=1, y=2) 3 False
`,
    );
  });
  it("dispatches through user and builtin base classes", async () => {
    await check(
      `from functools import singledispatch
@singledispatch
def render(x): return "object"
class Parent: pass
class Child(Parent): pass
@render.register(Parent)
def _(x): return "parent"
print(render(Parent()),render(Child()),render.dispatch(Child) is _)
@render.register(int)
def _(x): return "int"
print(render(5),render(True),render("text"))
`,
      `parent parent True
int int object
`,
    );
  });
  it("resumes match subjects and guards in generators", async () => {
    await check(
      `def suspended():
    match (yield "ready"):
        case [a, b] if (yield a):
            yield a + b
        case [a, b]:
            yield a - b
        case _:
            yield None
for flag in (False, True):
    g = suspended()
    print(next(g), g.send([7, 3]), g.send(flag))
`,
      `ready 7 4
ready 7 10
`,
    );
  });
  it("combines inherited hints and exposes alias origins", async () => {
    await check(
      `from typing import get_type_hints, Annotated, get_origin, DefaultDict, Match, Pattern
import collections, re
class A:
    a: int
class B(A):
    y: Annotated[str, 'y']
def fn(x: B) -> None: pass
print(get_type_hints(B) == {'a':int,'y':str})
print(get_type_hints(fn) == {'x':B, 'return':type(None)})
print(get_origin(DefaultDict[str, int]) is collections.defaultdict,get_origin(Match[str]) is re.Match,get_origin(Pattern) is re.Pattern)
`,
      `True
True
True True True
`,
    );
  });
  it("honors reported classes and attribute hooks", async () => {
    await check(
      `class A:
    @property
    def __class__(self): return int
    def __getattribute__(self, name):
        if name == 'virtual': return 12
        return object.__getattribute__(self, name)
    def __getattr__(self, name):
        return "missing " + name
a=A()
print(a.__class__ is int, isinstance(a,int),type(a) is A, isinstance(a,A))
a.stored=17
print(a.stored,a.virtual,a.unknown)
try: object.__getattribute__(a,"unknown")
except AttributeError as ex: print(ex)
`,
      `True True True True
17 12 missing unknown
'A' object has no attribute 'unknown'
`,
    );
  });
  it("keeps inherited getset descriptors usable after removal", async () => {
    await check(
      `import sys, types
class Base: pass
class Sub(Base): pass
ref=vars(Base)['__weakref__']
store=vars(Base)['__dict__']
x=Sub()
x.v=3
print(type(ref) is types.GetSetDescriptorType, store.__get__(x) is x.__dict__,ref.__get__(x) is None)
sys._clear_type_descriptors(Sub)
print(x.__dict__,hasattr(x,'__weakref__'))
sys._clear_type_descriptors(Base)
print(store.__get__(x),hasattr(x,'__dict__'),hasattr(x,'__weakref__'))
`,
      `True True True
{'v': 3} True
{'v': 3} False False
`,
    );
  });
  it("distinguishes init-only, class and keyword-only fields", async () => {
    await check(
      `from dataclasses import dataclass, fields, InitVar, KW_ONLY
from typing import ClassVar
@dataclass(slots=True)
class Event:
    name: str
    serial: ClassVar[int] = 100
    seed: InitVar[int]
    _: KW_ONLY
    count: int=2
    def __post_init__(self, seed):
        self.count += seed
item=Event("A", 4, count=3)
print(item, Event.__slots__, item.serial, [f.name for f in fields(Event)])
`,
      `Event(name='A', count=7) ('name', 'count') 100 ['name', 'count']
`,
    );
  });
  it("stops unwrapping at a predicate", async () => {
    await check(
      `from inspect import unwrap
def f(): pass
def g(): pass
def h(): pass
h.__wrapped__=g
g.__wrapped__=f
print(unwrap(h) is f, unwrap(h,stop=lambda t: t is g) is g)
`,
      `True True
`,
    );
  });
  it("tracks additions and deletions in the builtins directory", async () => {
    await check(
      `import builtins
print(len(dir(builtins)), "int" in dir(builtins))
builtins.added_name=2
print("added_name" in dir(builtins))
del builtins.added_name
print("added_name" in dir(builtins))
`,
      `159 True
True
False
`,
    );
  });
  it("resumes awaited subjects and guards", async () => {
    await check(
      `import types
@types.coroutine
def step(x):
    return (yield x)
async def parse():
    match await step("subject"):
        case [n] if await step(n < 10):
            return n * 2
        case _:
            return 0
c=parse()
print(c.send(None),c.send([4]))
try: c.send(True)
except StopIteration as e: print(e.value)
`,
      `subject True
8
`,
    );
  });
  it("releases replaced classes from the subclass registry", async () => {
    await check(
      `import gc
from dataclasses import dataclass
def make():
    @dataclass(slots=True)
    class SlotsTest:
        pass
    return SlotsTest
C = make()
print(C.__firstlineno__,make.__code__.co_firstlineno)
gc.collect()
print([(cls.__firstlineno__,cls is C) for cls in object.__subclasses__() if cls.__name__=="SlotsTest"])
`,
      `4 3
[(4, True)]
`,
    );
  });
});
