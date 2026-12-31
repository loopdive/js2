// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython dataclasses and runtime protocols on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("separates inherited member descriptors from instance dictionaries", async () => {
    await check(
      `import types
class Foo:
    __slots__ = ("x",)
class Bar(Foo): pass
o=Bar()
d=Bar.x
print(type(d) is types.MemberDescriptorType, d.__name__, d.__objclass__ is Foo,d is Foo.__dict__["x"])
print(hasattr(o,"x"),d.__get__(None,Foo) is d)
o.__dict__["x"]=8
o.x=4
print(d.__get__(o),o.x,o.__dict__["x"])
d.__set__(o,7)
print(o.x,d)
d.__delete__(o)
print(hasattr(o,"x"))
try:d.__set__(object(),3)
except TypeError:print("TypeError")`,
      "True x True True\nFalse True\n4 4 8\n7 <member 'x' of 'Foo' objects>\nFalse\nTypeError\n",
    );
  });
  it("generates frozen keyword-only constructors with independent defaults", async () => {
    await check(
      `import inspect
from dataclasses import dataclass, field, fields
@dataclass(frozen=True,kw_only=True)
class T:
    name:str = "hi"
    items:list = field(default_factory=list)
print(T().name, T().items is T().items,[f.name for f in fields(T)])
print(inspect.signature(T), T.__doc__)
print(T(), T()==T())
try:
    T().name="new"
except Exception as e:
    print(type(e).__name__, str(e))`,
      "hi False ['name', 'items']\n(*, name: str = 'hi', items: list = <factory>) -> None T(*, name: str = 'hi', items: list = <factory>)\nT(name='hi', items=[]) True\nFrozenInstanceError cannot assign to field 'name'\n",
    );
  });
  it("derives order, match arguments and an annotated signature", async () => {
    await check(
      `from dataclasses import dataclass,field,fields
import inspect
@dataclass(order=True)
class A:
    a:int
    b:float=1.5
    label:str=field(compare=False,default="test")
print(inspect.signature(A),A.__doc__,A.__match_args__)
print(A(2) < A(4),A(2)==A(2,label="a"),repr(A(2)))`,
      "(a: int, b: float = 1.5, label: str = 'test') -> None A(a: int, b: float = 1.5, label: str = 'test') ('a', 'b', 'label')\nTrue True A(a=2, b=1.5, label='test')\n",
    );
  });
  it("rejects mutable defaults while processing the class", async () => {
    await check(
      `from dataclasses import dataclass
try:
    @dataclass
    class S:
        bad:list=[]
except ValueError as e:
    print(str(e))`,
      "mutable default <class 'list'> for field bad is not allowed: use default_factory\n",
    );
  });
  it("builds methods and documentation from the original dataclass decorator", async () => {
    await check(
      `from dataclasses import dataclass, fields, is_dataclass
import inspect
@dataclass
class Point:
    x:int
    y:int=0
print(inspect.signature(Point),Point.__doc__,is_dataclass(Point),Point.__match_args__)
print(Point(1), Point(1)==Point(x=1,y=0), Point(1)!=Point(2))
print([f.name for f in fields(Point)])`,
      "(x: int, y: int = 0) -> None Point(x: int, y: int = 0) True ('x', 'y')\nPoint(x=1, y=0) True True\n['x', 'y']\n",
    );
  });
  it("binds descriptors once and truncates tracebacks without introducing cycles", async () => {
    await check(
      `class Field:
    def __set_name__(self, owner, name):
        print(owner.__name__, name)
class A:
    field = Field()
class B(A): pass
def fail():
    raise ValueError("boom")
try: fail()
except ValueError as exc:
    tb = exc.__traceback__
    print(tb.tb_next.tb_frame.f_code.co_name)
    try: tb.tb_next = tb
    except ValueError: print("loop")
    tb.tb_next = None
    print(tb.tb_next)`,
      "A field\nfail\nloop\nNone\n",
    );
  });
  it("keeps live module bindings and preserves captured cells after frame.clear", async () => {
    await check(
      `def f():
    x = 7
    try: raise ValueError()
    except ValueError as e: return e.__traceback__.tb_frame, lambda: x
fr, read = f()
print(fr.f_locals['x'])
fr.clear()
print(read(), 'x' in fr.f_locals)
try: raise KeyError()
except KeyError as e:
    frame=e.__traceback__.tb_frame
    print(frame.f_locals is frame.f_globals)
print("e" in frame.f_locals)`,
      "7\n7 False\nTrue\nFalse\n",
    );
  });
  it("uses the original namedtuple factory and preserves deque order on bounded extension", async () => {
    await check(
      `from collections import namedtuple, deque
Point = namedtuple("Point", "x y", defaults=[3])
p = Point(2)
print(p, p._fields, p.y)
q = deque([1, 2], maxlen=3)
q.extendleft([3, 4])
q.rotate(-1)
print(q.popleft(), list(q))
it = iter(q)
q.append(5)
try: next(it)
except RuntimeError: print("mutated")`,
      "Point(x=2, y=3) ('x', 'y') 3\n3 [1, 4]\nmutated\n",
    );
  });
  it("honors coding cookies, BOM and interactive statements", async () => {
    await check(
      String.raw`ns = {}
exec(compile(b"#!/bin/python\n# coding: Latin-1\nx = '\xc7'\n", "unit", "exec"), ns)
print(ns["x"])
exec(b"\xef\xbb\xbfprint(4)")
exec(compile("3 + 4", "", "single"))
for src in (b"\xff", b"\xef\xbb\xbf# coding: latin-1\n", "def f(x, *, x): pass", "with x as None: pass", "a = 1\nb = 2"):
    try: compile(src, "unit", "single")
    except SyntaxError: print("rejected")`,
      "Ç\n4\n7\n" + "rejected\n".repeat(5),
    );
  });
  it("catches imported syntax errors and drops the failed module", async () => {
    const binary = compileEvaluatedPython(
      {
        name: "main.py",
        text: `import sys
try: import bad
except SyntaxError as e:
    print(e, e.lineno, e.offset, 'bad' in sys.modules)`,
      },
      (name) => (name === "bad" ? { name: "a/bad.py", text: "# coding: utf-8\n€ = 1\n" } : undefined),
      { backend },
    );
    expect(await runPython(binary)).toMatchObject({
      output: "invalid character '€' (U+20AC) (bad.py, line 2) 2 1 False\n",
      error: undefined,
    });
  });
});
