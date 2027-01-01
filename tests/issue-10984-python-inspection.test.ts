// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs obtained from the CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython inspect on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("distinguishes classes, routines, descriptors and their defining modules", async () => {
    await check(
      `import inspect, math, sys, os, functools, types
class A:
    def f(self): pass
    @property
    def p(self): return 3
for obj in (math, sys, A, object, int, A.f, A().f, A.p, len, [].append, 12, 'x', None):
    print(type(obj).__name__, inspect.ismodule(obj),inspect.isclass(obj),inspect.isfunction(obj),inspect.ismethod(obj),inspect.isbuiltin(obj),inspect.isroutine(obj),inspect.isdatadescriptor(obj))
print(inspect.getmodule(A).__name__,inspect.getmodule(A.f).__name__,inspect.getmodule(len).__name__)
print(inspect.getmodulename("foo.py"), inspect.getmodulename("bar.pyc"))
`,
      `module True False False False False False False
module True False False False False False False
type False True False False False False False
type False True False False False False False
type False True False False False False False
function False False True False False True False
method False False False True False True False
property False False False False False False True
builtin_function_or_method False False False False True True False
builtin_function_or_method False False False False True True False
int False False False False False False False
str False False False False False False False
NoneType False False False False False False False
__main__ __main__ builtins
foo bar
`,
    );
  });
  it("resolves module types and import suffixes", async () => {
    await check(
      `import inspect, sys, os, types
print(inspect.ismodule(os),inspect.ispackage(os),inspect.isclass(int),inspect.isclass(len),inspect.isbuiltin(len))
print(inspect.getmodule(os) is os,inspect.getmodule(1))
print(inspect.getmodulename('demo.py'),inspect.getmodulename('demo.pyc'))
`,
      `True False True False True
True None
demo demo
`,
    );
  });
  it("invokes property descriptors through the same protocol as assignment", async () => {
    await check(
      `import inspect,types
class A:
    def __init__(self): self._n = 1
    @property
    def n(self): return self._n
    @n.setter
    def n(self, value): self._n = value
    @n.deleter
    def n(self): del self._n
class D:
    def __get__(self, obj, owner=None): return 3
class E(D):
    def __delete__(self, obj): pass
for obj in (A.n, D(), E(), staticmethod(lambda: 0), classmethod(lambda cls: 0)):
    print(inspect.ismethoddescriptor(obj), inspect.isdatadescriptor(obj),inspect.isroutine(obj))
a=A()
print(a.n, property.__get__(A.n,a))
A.n.__set__(a,2)
print(a.n)
property.__delete__(A.n,a)
print(hasattr(a, '_n'))
a.n=3
print(a.n)
del a.n
print(hasattr(a, '_n'))
`,
      `False True False
True False True
False True False
True False True
True False True
1 1
2
False
3
False
`,
    );
  });
  it("distinguishes bound wrappers from Python and single dispatch methods", async () => {
    await check(
      `import inspect, functools
class C:
    def meth(self): pass
    @functools.singledispatchmethod
    def apply(self,n): return "other"
    @apply.register(int)
    def _(self,n): return n*2
c=C()
for f in (c.meth, c.__str__, c.__init__, len, c.apply, C.apply):
    print(inspect.isroutine(f),inspect.ismethod(f),inspect.ismethodwrapper(f),inspect.isbuiltin(f))
print(c.apply(9),c.apply("a"))
`,
      `True True False False
True False True False
True False True False
True False False True
True False False False
True False False False
18 other
`,
    );
  });
  it("finds inherited documentation, code objects and wrapping chains", async () => {
    await check(
      `import inspect,sys,types
class C:
    """ A class. """
    def f(self): "text"
class Child(C): pass
def wrapper(): pass
wrapper.__wrapped__=C.f
print(inspect.getmodule(C) is sys.modules[__name__],inspect.getmodule(C().f) is sys.modules[__name__])
print(inspect.getfile(C.f)==inspect.getfile(C().f),inspect.iscode(C.f.__code__))
print(inspect.unwrap(wrapper) is C.f,inspect.getdoc(Child),inspect.getdoc(C.f))
print(inspect.getmro(Child)==(Child,C,object))
print(inspect.ismodule(sys),inspect.ispackage(sys),inspect.ispackage(inspect))
`,
      `True True
True True
True A class.  text
True
True False False
`,
    );
  });
  it("retains missing-key semantics for MutableMapping.pop", async () => {
    await check(
      `from collections.abc import MutableMapping
class M(MutableMapping):
    def __init__(self): self.d={'x': None, 'y':9}
    def __getitem__(self,k): return self.d[k]
    def __setitem__(self,k,v): self.d[k]=v
    def __delitem__(self,k): del self.d[k]
    def __len__(self): return len(self.d)
    def __iter__(self): return iter(self.d)
m=M()
print(m.pop('x',5),m.pop('x',5),m.pop('y'),len(m))
try: m.pop('x')
except KeyError as e: print(e.args)
`,
      `None 5 9 0
('x',)
`,
    );
  });
  it("exposes WASI stream metadata and reports the missing readline module", async () => {
    await check(
      `import sys
print(sys.stdin is sys.__stdin__,sys.stdin.name,sys.stdin.mode,sys.stdin.encoding,sys.stdin.fileno(),sys.stdin.readable(),sys.stdin.writable(),sys.stdin.isatty())
try: import readline
except ImportError as e: print(type(e).__name__,e.name)
else: print(readline)
`,
      `True <stdin> r utf-8 0 True False False
ModuleNotFoundError readline
`,
    );
  });
  it("constructs and reinitializes module namespaces without replacing their dictionaries", async () => {
    await check(
      `import types, inspect
make=types.ModuleType
print(repr(make.__doc__))
m=make.__new__(make)
print(dir(m),m.__doc__==make.__doc__,repr(m))
for args in ((),(123,),("a",1),("a",1,None)):
    try: print(make(*args).__doc__)
    except Exception as e: print(type(e).__name__,e)
for kwargs in ({"name":"foo","doc":"bar"},{"unexpected":"foo"},{"name":None}):
    try: print(make(**kwargs).__name__)
    except Exception as e: print(type(e).__name__,e)
m.__init__("new", "first")
m.flag=1
d=vars(m)
m.__init__(name="renamed",doc="second")
print(m.__name__,m.__doc__,m.flag, d is m.__dict__, sorted(d))
print(inspect.ismodule(m), inspect.ispackage(m), inspect.getmodule(m) is m)
m.__path__=[]
print(inspect.ispackage(m))
try: print(m.foo)
except AttributeError as exc: print(exc)
`,
      `'Create a module object.\\n\\nThe name must be a string; the optional doc argument can have any type.'
[] True <module '?'>
TypeError module() missing required argument 'name' (pos 1)
TypeError module() argument 'name' must be str, not int
1
TypeError module() takes at most 2 arguments (3 given)
foo
TypeError module() missing required argument 'name' (pos 1)
TypeError module() argument 'name' must be str, not None
renamed second 1 True ['__doc__', '__loader__', '__name__', '__package__', '__spec__', 'flag']
True False True
True
module 'renamed' has no attribute 'foo'
`,
    );
  });
  it("evaluates executed annotations lazily and invalidates their cache", async () => {
    await check(
      `import sys
import types
me=sys.modules[__name__]
seen=[]
def mark(x):
    seen.append(x)
    return int
a: mark("first")
if False:
    skipped: mark("skipped")
b: mark("second") = 2
print(seen)
print(me.__annotate__.__name__, me.__annotate__.__module__, me.__annotate__.__doc__)
print(me.__annotations__ == {'a': int, 'b': int}, seen)
print(me.__annotations__ is me.__annotations__)
other=types.ModuleType("other")
print("__annotations__" in vars(other))
other.__annotations__={'old':int}
other.__annotate__=lambda fmt: {'new':fmt}
print(other.__annotations__)
del other.__annotations__
print(other.__annotations__)
try: other.__annotate__=123
except TypeError as e: print(e)
try: del other.__annotate__
except TypeError as e: print(e)
`,
      `[]
__annotate__ __main__ None
True ['first', 'second']
True
False
{'new': 1}
{}
__annotate__ must be callable or None
cannot delete __annotate__ attribute
`,
    );
  });
});
