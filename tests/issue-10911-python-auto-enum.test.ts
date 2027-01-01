// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python enum namespaces and async protocols on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("starts at one and advances in definition order", async () => {
    await check(
      `from enum import Enum, auto
class Mode(Enum):
    A = auto()
    B = auto()
    C = auto()
print(Mode.A.value, Mode.B.value, Mode.C.value)
`,
      `1 2 3
`,
    );
  });
  it("exposes generated values in the class body and preserves alias identity", async () => {
    await check(
      `from enum import Enum, IntEnum, auto, unique
class Code(IntEnum):
    A = 10
    B = 2
    C = auto()
    D = C
    E = C+4
    F = auto()
print(Code.C.value,Code.D is Code.C,Code.E.value,Code.F.value)
print(len(Code), [x.name for x in Code], Code["D"].name)
try: unique(Code)
except ValueError as e: print(e)
`,
      `11 True 15 16
5 ['A', 'B', 'C', 'E', 'F'] C
duplicate values found in <enum 'Code'>: D -> C
`,
    );
  });
  it("advances to the next bit and omits composite flags from iteration", async () => {
    await check(
      `from enum import IntFlag,auto
class Mask(IntFlag):
    READ = auto()
    WRITE = auto()
    BOTH = READ | WRITE
    SIXTEEN = 16
    NEXT = auto()
print(Mask.READ.value, Mask.WRITE.value, Mask.BOTH.value, Mask.NEXT.value)
print(len(Mask), [m.name for m in Mask], repr(Mask))
`,
      `1 2 3 32
4 ['READ', 'WRITE', 'SIXTEEN', 'NEXT'] <flag 'Mask'>
`,
    );
  });
  it("gives an inherited generator a fresh copy of the value history", async () => {
    await check(
      `from enum import Enum,auto
class Named(Enum):
    def _generate_next_value_(name, start, count, last):
        print(name,start,count,last)
        last.append(99)
        return name.lower()
class Color(Named):
    RED = auto()
    GREEN = auto()
    BLUE = auto()
print(Color.RED.value,Color.GREEN.value,Color.BLUE.value)
`,
      `RED 1 0 []
GREEN 1 1 ['red']
BLUE 1 2 ['red', 'green']
red green blue
`,
    );
  });
  it("expands tuple members and reports an incompatible previous value", async () => {
    await check(
      `from enum import auto, Enum
class C(Enum):
    X = auto(), auto()
    Y = auto()
    Z = 7, auto()
print(C.X.value,C.Y.value,C.Z.value)
try:
    class Bad(Enum):
        A = "error"
        B = auto()
except TypeError as e:
    print(e)
`,
      `(1, 2) 3 (7, 4)
unable to increment 'error'
`,
    );
  });
  it("shares a reused auto and rejects late generator definitions", async () => {
    await check(
      `from enum import Enum, auto
one = auto()
class A(Enum):
    X = one
    Y = one
    Z = auto()
print(A.X is A.Y, A.Z.value, repr(one))
try:
    class Bad(Enum):
        X = auto()
        def _generate_next_value_(name, start, count, last):
            return 5
except TypeError as e:
    print(e)
`,
      `True 2 auto(1)
_generate_next_value_ must be defined before members
`,
    );
  });
  it("uses the original async ABCs and built-in type metadata", async () => {
    await check(
      `from collections.abc import Awaitable, Coroutine, AsyncIterable, AsyncIterator, AsyncGenerator
from types import FrameType, CoroutineType, AsyncGeneratorType
print(FrameType.__module__, CoroutineType.__module__)
print(issubclass(CoroutineType, Coroutine), issubclass(Coroutine, Awaitable))
print(issubclass(AsyncGeneratorType, AsyncGenerator), issubclass(AsyncGenerator, AsyncIterator))
class Source:
    def __aiter__(self): return self
print(issubclass(Source, AsyncIterable), issubclass(Source, AsyncIterator))
`,
      `builtins builtins
True True
True True
True False
`,
    );
  });
  it("keeps unhashable aliases and binds functions through explicit descriptor access", async () => {
    await check(
      `from enum import Enum, member, nonmember, auto
class Token(Enum):
    _ignore_ = 'temporary'
    temporary = 1
    omitted = nonmember(3)
    FIRST = [1]
    ALIAS = [1]
    OTHER = member([2])
    @property
    def code(self): return self.value[0]
print(Token.omitted, "temporary" in Token.__dict__, Token.FIRST is Token.ALIAS)
print(Token([2]).code, [m.name for m in Token])
class Pair:
    def f(self): return 3
    @classmethod
    def label(cls): return cls.__name__
print(Pair.f.__get__(None, Pair) is Pair.f, Pair.f.__get__(Pair())())
print(Pair.__dict__["label"].__get__(None, Pair)())
`,
      `3 False True
2 ['FIRST', 'OTHER']
True 3
Pair
`,
    );
  });
});
