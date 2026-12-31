// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python unpacking and exceptions on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("splits nested groups by type and carries notes forward", async () => {
    await check(
      `v = ValueError(5)
e = ExceptionGroup("outer", [v, ExceptionGroup("inner", [KeyError("x"), TypeError()])])
e.add_note("why")
print(e.message, str(e), repr(e))
a, b = e.split((TypeError, ValueError))
print(repr(a), repr(b), a.__notes__)
print(a.exceptions[0] is v, a.__notes__ is e.__notes__)
print(repr(e.subgroup(lambda x: isinstance(x, LookupError))))
`,
      "outer outer (2 sub-exceptions) ExceptionGroup('outer', [ValueError(5), ExceptionGroup('inner', [KeyError('x'), TypeError()])])\nExceptionGroup('outer', [ValueError(5), ExceptionGroup('inner', [TypeError()])]) ExceptionGroup('outer', [ExceptionGroup('inner', [KeyError('x')])]) ['why']\nTrue False\nExceptionGroup('outer', [ExceptionGroup('inner', [KeyError('x')])])\n",
    );
  });
  it("preserves unmatched branches and reraises in original order", async () => {
    await check(
      `e = ExceptionGroup("all", [ValueError(2), TypeError(), KeyError("k")])
try:
    try:
        raise e
    except* KeyError as keys:
        print(str(keys))
        raise
    except* ValueError as values:
        print(str(values))
    finally:
        print("done")
except ExceptionGroup as rest:
    print(repr(rest))
`,
      "all (1 sub-exception)\nall (1 sub-exception)\ndone\nExceptionGroup('all', [TypeError(), KeyError('k')])\n",
    );
  });
  it("keeps new exceptions out of subsequent handlers", async () => {
    await check(
      `try:
    try:
        raise ExceptionGroup("both", [ValueError(), OSError(3)])
    except* ValueError:
        raise TypeError("new")
    except* TypeError:
        print("wrong")
except ExceptionGroup as joined:
    print(str(joined))
    print(repr(joined.exceptions))
    print(repr(joined.exceptions[0].__context__))
`,
      " (2 sub-exceptions)\n(TypeError('new'), ExceptionGroup('both', [OSError(3)]))\nExceptionGroup('both', [ValueError()])\n",
    );
  });
  it("distinguishes base groups from ordinary exceptions", async () => {
    await check(
      `print(type(BaseExceptionGroup("", [ValueError()])).__name__)
print(type(BaseExceptionGroup("", [KeyboardInterrupt()])).__name__)
try:
    ExceptionGroup("bad", [GeneratorExit()])
except TypeError as e:
    print(str(e))
try:
    raise ValueError(7)
except* ValueError as e:
    print(str(e),repr(e.exceptions))
try:
    raise OSError()
except ValueError, OSError:
    print("ok")
`,
      "ExceptionGroup\nBaseExceptionGroup\nCannot nest BaseExceptions in an ExceptionGroup\n (1 sub-exception) (ValueError(7),)\nok\n",
    );
  });
  it("keeps rest targets, iterator boundaries and set expansion distinct", async () => {
    await check(
      `print([rest for first, *rest in [(1,), (2,3), (4,5,6)]])
for *a, b in ((1,2), (3,4,5)):
    print(a,b)
print(sorted({0,*range(3),4}))
it = iter(range(8))
try:
    x,y = it
except ValueError as error:
    print(str(error),next(it))
class Infinite:
    def __getitem__(self, i):
        return i
try:
    a,b = Infinite()
except ValueError as e:
    print(str(e))
`,
      "[[], [3], [5, 6]]\n[1] 2\n[3, 4] 5\n[0, 1, 2, 4]\ntoo many values to unpack (expected 2) 3\ntoo many values to unpack (expected 2)\n",
    );
  });
  it("supports class arguments, mapping unpacking and starred indices", async () => {
    await check(
      `class Base:
    def __getitem__(self, item):
        return item
bases = (Base,)
class Child(*bases, **{}): pass
x = Child()
print(x[*range(2)], x[1,*range(2)], x[a:=3],a)
class Items:
    def keys(self):
        return ["a","b"]
    def __getitem__(self, key):
        return key + "!"
def f(**opts): return opts
print(f(**Items()), {**Items(), "a": 2})
try:
    f(a=2, **{"a": 3})
except TypeError as e:
    print(str(e))
`,
      "(0, 1) (1, 0, 1) 3 3\n{'a': 'a!', 'b': 'b!'} {'a': 2, 'b': 'b!'}\n__main__.f() got multiple values for keyword argument 'a'\n",
    );
  });
  it("binds original future features under their local names", async () => {
    await check(
      `from __future__ import print_function, nested_scopes as sc
from __future__ import generator_stop
print(print_function.getMandatoryRelease())
print(sc.getOptionalRelease(), generator_stop.compiler_flag)
`,
      "(3, 0, 0, 'alpha', 0)\n(2, 1, 0, 'beta', 1) 8388608\n",
    );
  });
  it("validates assignment expressions before entering unreachable code", async () => {
    await check(
      `for src in ("[i := 1 for i in []]", "[i for i in (j := [])]", "class C:\\n    a = [(x:=i) for i in []]", "[i for i in [] if (j:=1) for j in []]"):
    try:
        compile(src, "test", "exec")
    except SyntaxError:
        print("invalid")
print([(x := i) for i in range(3)], x)
`,
      "invalid\ninvalid\ninvalid\ninvalid\n[0, 1, 2] 2\n",
    );
  });
  it("preserves explicit causes when splitting exception groups", async () => {
    await check(
      `src = OSError("source")
try:
    raise ExceptionGroup("eg", [ValueError(), TypeError()]) from src
except* ValueError as part:
    print(part.__cause__ is src, part.__suppress_context__)
except* TypeError as rest:
    print(rest.__cause__ is src, rest.__suppress_context__)
try:
    try:
        raise ValueError(5)
    except ValueError:
        raise RuntimeError("error") from None
except RuntimeError as err:
    print(err.__cause__, str(err.__context__), err.__suppress_context__)
`,
      "True True\nTrue True\nNone 5 True\n",
    );
  });
  it.each([
    ["try: pass\nexcept Exception: pass\nexcept* OSError: pass\n", "cannot have both"],
    ["try: pass\nexcept*: pass\n", "expected one or more exception types"],
    ["def f():\n    try: pass\n    except* Exception: return\n", "cannot appear in an except* block"],
    ["*a,*b=()\n", "multiple starred expressions"],
    ["*x = [1]\n", "starred assignment target"],
    ["[*x for x in []]\n", "iterable unpacking cannot be used"],
    ["from __future__ import unknown\n", "future feature unknown is not defined"],
  ])("reports invalid source before execution for %s", (source, message) => {
    expect(() => compile(source)).toThrow(message);
  });
});
