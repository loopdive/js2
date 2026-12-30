// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython closures on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("shares live bindings across sibling and intervening functions", async () => {
    await check(
      `def make(x):
    def middle():
        def get():
            return x
        return get
    def write(value):
        nonlocal x
        x = value
    def clear():
        nonlocal x
        del x
    return middle, write, clear
mid, write, clear = make(12)
read = mid()
cell, = read.__closure__
print(cell is mid.__closure__[0], cell is write.__closure__[0], read.__closure__ is read.__closure__)
print(make(12)[0].__closure__[0] is cell)
write(15)
print(cell.cell_contents)
cell.cell_contents = 32
print(read())
clear()
try:
    read()
except NameError:
    print("free")
try:
    cell.cell_contents
except ValueError:
    print("empty")
cell.cell_contents = 4
print(read())
`,
      "True True True\nFalse\n15\n32\nfree\nempty\n4\n",
    );
  });

  it("distinguishes deleted arguments from unbound free variables", async () => {
    await check(
      `def inspect(x):
    def f():
        return x
    del f.__closure__[0].cell_contents
    try:
        return x
    except UnboundLocalError:
        print("local")
    f.__closure__[0].cell_contents = 42
    return x
print(inspect(1))
`,
      "local\n42\n",
    );
  });

  it("orders lexical captures and ignores parameters, defaults and comprehension targets", async () => {
    await check(
      `x = 9
def make(a, z, v, i):
    def f(p=v):
        global x
        return [i+a+p+z+x for i in range(2)]
    def no_capture(v=v):
        return v
    print(no_capture.__closure__ is None)
    print([c.cell_contents for c in f.__closure__])
    return f
print(make(3, 5, 6, 8)())
`,
      "True\n[3, 5]\n[23, 24]\n",
    );
  });

  it("keeps the class binding separate from class attributes and nested function locals", async () => {
    await check(
      `def create(number):
    class Base:
        def get(self):
            return 7
    class Child(Base):
        number = 1
        def get(self):
            return super().get() + number
        def who(self):
            return lambda: __class__
    return Child
Child = create(11)
print(Child().get(), Child.number, Child().who()() is Child)
print(Child.get.__closure__[0] is Child.who.__closure__[0])
`,
      "18 1 True\nTrue\n",
    );
  });

  it("keeps a fresh locals snapshot and the module dictionary live", async () => {
    await check(
      `x = 10
def outer(y):
    def test(z):
        d = locals()
        d["z"] = 91
        return z, d["y"], y, d is locals()
    return test
f = outer(2)
print(f.__globals__ is globals(), globals() is locals())
print(f(5))
class C:
    locals()["x"] = 3
    y = x
print(C.y, x)
`,
      "True True\n(5, 2, 2, False)\n3 10\n",
    );
  });

  it("separates function descriptors from the writable dictionary and bound methods", async () => {
    await check(
      `import types
def f(self, a=2, *, k=5):
    "doc"
    return self + a + k
attrs = {"tag": 8, "__name__": "wrong"}
f.__dict__ = attrs
m = types.MethodType(f, 1)
print(m.__func__ is f, m.__dict__ is attrs, m.__name__, m.__doc__)
print(m.tag, "tag" in dir(m), m())
f.__defaults__ = (4,)
print(m())
del f.__defaults__
try:
    m()
except TypeError:
    print("required")
try:
    m.tag = 7
except AttributeError:
    print(m.tag)
`,
      "True True f doc\n8 True 8\n10\nrequired\n8\n",
    );
  });

  it("compares empty cells and rejects invalid cell and method construction", async () => {
    await check(
      `import types
a = types.CellType()
b = types.CellType(3)
print(type(a) is types.CellType, a < b, a == types.CellType())
a.cell_contents = 3.0
print(a == b, a is b)
del a.cell_contents
del a.cell_contents
for bad in (lambda: types.CellType(2, 3), lambda: types.MethodType(42, a), lambda: types.MethodType(id, None)):
    try:
        bad()
    except TypeError:
        print("invalid")
`,
      "True True True\nTrue False\ninvalid\ninvalid\ninvalid\n",
    );
  });

  it("does not retain the deprecated decorator in a wrapper cell", async () => {
    await check(
      `from warnings import deprecated
@deprecated("old")
def f():
    pass
print(any(isinstance(c.cell_contents, deprecated) for c in f.__closure__))
`,
      "False\n",
    );
  });
  it("remaps free names by position without rebinding the recipient's cells", async () => {
    await check(
      `import types
def outer():
    x, y = 7, 8
    def a():
        nonlocal x
        x += 2
        return lambda: x
    def b():
        return y
    def c():
        return x, y
    old = b.__closure__
    b.__code__ = a.__code__
    nested = b()
    print(x, y, nested(), nested.__closure__[0] is old[0])
    print(type(a.__code__) is types.CodeType, b.__code__.co_freevars)
    try:
        c.__code__ = b.__code__
    except ValueError:
        print(c())
outer()
`,
      "7 10 10 True\nTrue ('x',)\n(7, 10)\n",
    );
  });

  it("handles keyword defaults as a live dictionary independent of positional defaults", async () => {
    await check(
      `def f(a=2, *, k=5):
    return a + k
print(f(), f.__code__.co_kwonlyargcount)
f.__kwdefaults__["k"] = 9
print(f())
f.__kwdefaults__ = {"k": 3}
print(f())
del f.__kwdefaults__
try:
    f()
except TypeError:
    print(f(k=6))
`,
      "7 1\n11\n5\n8\n",
    );
  });

  it("runs a code object with explicit closure cells and rejects an unbound code object", async () => {
    await check(
      `import types
def outer():
    x = 1
    def change():
        nonlocal x
        x += 1
    cell = types.CellType(12)
    exec(change.__code__, {}, closure=(cell,))
    print(x, cell.cell_contents)
    try:
        eval(change.__code__)
    except TypeError:
        print("unbound")
outer()
`,
      "1 13\nunbound\n",
    );
  });

  it("separates exec locals from function globals and honours explicit builtins", async () => {
    await check(
      `g = {"x": 4}
d = {}
exec("x = 9\\ndef f(): return x\\n", g, d)
print(d["x"], d["f"](), d["f"].__globals__ is g)
print(eval("x + 1", g, d))
try:
    exec("len([])", {"__builtins__": {}})
except NameError:
    print("limited")
`,
      "9 4 True\n10\nlimited\n",
    );
  });
});
