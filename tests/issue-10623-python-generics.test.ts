// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython generic aliases on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("retains argument order and substitutes nested aliases by TypeVar identity", async () => {
    await check(
      `from typing import TypeVar, Callable, List
from types import GenericAlias
T = TypeVar('T')
U = TypeVar('U')
a = dict[T, tuple[list[U], T]]
print(type(a) is GenericAlias, a.__origin__ is dict, a.__parameters__)
print(a[str, int], a[str, int] == dict[str, tuple[list[int], str]])
print(list[Callable[[T, U], T]][str, int] == list[Callable[[str, int], str]])
print(list[List[T]][int] == list[List[int]])
print({a: 42}[dict[T, tuple[list[U], T]]])
for arg in (int, (int, int, int)):
    try: a[arg]
    except TypeError as e: print(e)
`,
      "True True (~T, ~U)\ndict[str, tuple[list[int], str]] True\nTrue\nTrue\n42\nToo few arguments for dict[~T, tuple[list[~U], ~T]]; actual 1, expected at least 2\nToo many arguments for dict[~T, tuple[list[~U], ~T]]; actual 3, expected 2\n",
    );
  });
  it("preserves the class and its methods when accessed through an alias", async () => {
    await check(
      `from types import GenericAlias
class Derived(list[int]): pass
class WithHook:
    def __class_getitem__(cls, key):
        return GenericAlias(cls, key)
print(Derived.__bases__, Derived.__orig_bases__, WithHook[str].__origin__ is WithHook)
v = list[str]()
list[str].append(v, 'abc')
print(list[str].__getitem__(v, 0), dict[str,int].fromkeys(v,42))
for f, arg in ((isinstance,v), (issubclass,Derived)):
    try: f(arg,list[int])
    except TypeError as exc: print(exc)
`,
      "(<class 'list'>,) (list[int],) True\nabc {'abc': 42}\nisinstance() argument 2 cannot be a parameterized generic\nissubclass() argument 2 cannot be a parameterized generic\n",
    );
  });
  it("iterates a generic alias once and preserves the unpacked tuple arguments", async () => {
    await check(
      `from types import GenericAlias
a = tuple[int, str]
b = iter(a)
v = next(b)
print(a, v, v.__unpacked__, v.__typing_unpacked_tuple_args__)
print(next(b, None), v != a, tuple[*a])
print(GenericAlias(tuple, ()) == tuple[()], type(v) is GenericAlias)
`,
      "tuple[int, str] *tuple[int, str] True (<class 'int'>, <class 'str'>)\nNone True tuple[*tuple[int, str]]\nTrue True\n",
    );
  });
  it("evaluates alias bodies lazily and retries a failed lookup", async () => {
    await check(
      `from typing import TypeAliasType
type Chain[T] = tuple[T, Chain[T]]
type Alias = Later
try: Alias.__value__
except NameError: print('deferred')
Later = str
print(Alias.__value__ is str)
Later = float
print(Alias.__value__ is str, isinstance(Alias,TypeAliasType))
print(Chain.__value__, Chain.__value__ is Chain.__value__)
type = 3
print(type + 1)
`,
      "deferred\nTrue\nTrue True\ntuple[T, Chain[T]] True\n4\n",
    );
  });
  it("isolates class, method and alias bindings while preserving outer captures", async () => {
    await check(
      `T = 'outside'
class Pair[T]:
    type Entry[U] = dict[T, U]
    def get[U](self, value):
        return T, U, value
t, = Pair.__type_params__
u, = Pair.Entry.__type_params__
print(Pair.Entry.__value__ == dict[t, u], Pair.Entry[int].__args__)
a, b, v = Pair().get(42)
print(a is t, b is Pair.get.__type_params__[0], u is not b, v, T)
`,
      "True (<class 'int'>,)\nTrue True True 42 outside\n",
    );
  });
  it("distinguishes bounds, constraints, defaults and parameter packs", async () => {
    await check(
      `from typing import TypeVarTuple, TypeVar, ParamSpec
def f[T:int, U:(int, str), *Ts, **P](): return T, U, Ts, P
t,u,ts,p = f.__type_params__
print(t.__bound__,u.__constraints__,isinstance(ts, TypeVarTuple),isinstance(t,TypeVar), isinstance(p,ParamSpec))
print(f() == f.__type_params__)
type Adapter[**P] = tuple[P]
A = TypeVar('A')
print(Adapter[[A, str]][float].__args__)
type Default[X = int] = list[X]
print(Default.__type_params__[0].__default__)
`,
      "<class 'int'> (<class 'int'>, <class 'str'>) True True True\nTrue\n([<class 'float'>, <class 'str'>],)\n<class 'int'>\n",
    );
  });
  it("reports invalid parameters as catchable syntax errors", async () => {
    await check(
      `for statement in ("type A[T, T] = T","def f[**P: int](): pass","class C[T = int, U]: pass","type B = (x := 2)"):
    try: compile(statement, "params.py", "exec")
    except SyntaxError: print("invalid")
`,
      "invalid\ninvalid\ninvalid\ninvalid\n",
    );
  });
  it("keeps bounds and aliases in the class scope while nested lambdas skip it", async () => {
    await check(
      `from collections.abc import Iterable
class C[T]:
    item = str
    T = 42
    def f[U: item](self): pass
    type Alias = (item, (lambda: T))
C.item = float
print(C.f.__type_params__[0].__bound__)
x, nested = C.Alias.__value__
print(x, nested() is C.__type_params__[0])
print(Iterable[str].__origin__ is Iterable)
`,
      "<class 'float'>\n<class 'float'> True\nTrue\n",
    );
  });
});
