// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs obtained from the CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython callable objects on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("binds the shared object initializer when unittest.mock inspects a code type", async () => {
    await check(
      `import inspect,types,functools
print(types.CodeType.__init__ is object.__init__)
print(inspect.signature(object.__init__))
print(inspect.signature(types.CodeType.__init__))
print(inspect.signature(functools.partial(types.CodeType.__init__,None)))
`,
      `True
(self, /, *args, **kwargs)
(self, /, *args, **kwargs)
(*args, **kwargs)
`,
    );
  });
  it("uses class descriptors for implicit calls and signatures", async () => {
    await check(
      `import operator, inspect
for f in (operator.attrgetter('x','y'), operator.itemgetter(1,2), operator.methodcaller('foo',2,k=1)):
    print(str(inspect.signature(type(f))),str(inspect.signature(f)))
    print(hasattr(f,'__name__'),hasattr(f,'__qualname__'))
class C:
    def __call__(self, x, /, y=2, *, z=4):
        return x+y+z
c=C()
c.__call__=lambda: -1
print(c(1),c.__call__(),inspect.signature(c))
class D:
    @staticmethod
    def __call__(x=3):
        return 2*x
print(D()(),inspect.signature(D()))
class E:
    @classmethod
    def __call__(cls,x=3):
        return cls.__name__, x
print(E()(),inspect.signature(E()))
class Hook:
    def __get__(self,obj,cls):
        return lambda arg=5: arg+1
class F:
    __call__=Hook()
    def __getattribute__(self,name):
        if name=='__call__':
            raise RuntimeError
        return object.__getattribute__(self,name)
print(F()(),inspect.signature(F()))
`,
      `(attr, /, *attrs) (obj, /)
False False
(item, /, *items) (obj, /)
False False
(name, /, *args, **kwargs) (obj, /)
False False
7 -1 (x, /, y=2, *, z=4)
6 (x=3)
('E', 3) (x=3)
6 (arg=5)
`,
    );
  });
  it("distinguishes fresh strings from aliases, folded literals and interned names", async () => {
    await check(
      `import operator,sys
def same(a,b):
    print(a == b, a is b, operator.is_(a,b), operator.is_not(a,b), id(a)==id(b))
a=b='xyzpdq'
c=a[:3]+b[3:]
same(a,b)
same(a,c)
same(c,c)
same(c,a[:3]+b[3:])
same(a,'xyz'+'pdq')
same(a,a+'')
same(c,c[:])
same(c,c*1)
same(c,sys.intern(c))
same(a,sys.intern(c))
same('xy' * 3, 'xyxyxy')
same('é', 'é! '[0])
same('🐍' * 3000, '🐍' * 3000)
same(c, c[-20:20:1])
same(c, c[::-1][::-1])
`,
      `True True True False True
True False False True False
True True True False True
True False False True False
True True True False True
True True True False True
True True True False True
True True True False True
True False False True False
True True True False True
True True True False True
True True True False True
True True True False True
True True True False True
True False False True False
`,
    );
  });
  it("binds partial and partialmethod arguments including placeholders", async () => {
    await check(
      `from functools import partial,partialmethod,Placeholder as PH
import inspect
def f(a,b,c=3,*,d=4):
    return a,b,c,d
p=partial(f, PH, 2, d=6)
print(p(1),p(4,d=8),p.args,p.keywords)
print(inspect.signature(p))
print(inspect.signature(partial(f,b=2)))
print(partial(p, 9)())
class A:
    def g(self, x, y):
        return x+y
    add=partialmethod(g,7)
print(A().add(3),inspect.signature(A().add))
for action in (lambda:partial(f, PH),lambda:partial(f,a=PH),lambda:partial(4)):
    try: action()
    except TypeError as e: print(type(e).__name__)
`,
      `(1, 2, 3, 6) (4, 2, 3, 8) (Placeholder, 2) {'d': 6}
(a, /, c=3, *, d=6)
(a, *, b=2, c=3, d=4)
(9, 2, 3, 6)
10 (y)
TypeError
TypeError
TypeError
`,
    );
  });
  it("replaces and deletes live instance namespaces without changing slots", async () => {
    await check(
      `class C:
    __slots__=("slot","__dict__")
c=C()
c.slot=5
c.old=7
before=vars(c)
d={"name":"first"}
c.__dict__=d
print(vars(c) is d,c.name,c.slot,hasattr(c,"old"),before)
d["b"]=2
c.name="new"
print(c.b,d)
del c.__dict__
print(vars(c),c.slot,d)
try: c.__dict__=42
except TypeError as e: print(e)
`,
      `True first 5 False {'old': 7}
2 {'name': 'new', 'b': 2}
{} 5 {'name': 'new', 'b': 2}
__dict__ must be set to a dictionary, not a 'int'
`,
    );
  });
  it("round-trips keyword methodcaller across all six pickle protocols", async () => {
    await check(
      `import operator, pickle
class C:
    def foo(self, *, k):
        return k
f=operator.methodcaller('foo', k=42)
for protocol in (0,1,2,3,4,5):
    g=pickle.loads(pickle.dumps(f,protocol))
    print(repr(g),g(C()))
`,
      `operator.methodcaller('foo', k=42) 42
operator.methodcaller('foo', k=42) 42
operator.methodcaller('foo', k=42) 42
operator.methodcaller('foo', k=42) 42
operator.methodcaller('foo', k=42) 42
operator.methodcaller('foo', k=42) 42
`,
    );
  });
});
