// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python metaclasses on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("uses the inherited metaclass when the class also defines __call__", async () => {
    await check(
      `class Factory(type):
    def __call__(cls, n, *, offset=2):
        if n < 0: return cls.__name__
        return super().__call__(n + offset)
class More(Factory): pass
class C(metaclass=More):
    def __init__(self, value): self.value = value
    def __call__(self): return self.value * 2
class D(C): pass
print(C(4)(), D(5, offset=4)(), D(-1))
print(type.__call__(C, 3)(), type.__call__(int, '5'))
class Empty(metaclass=Factory):
    def __init__(self, n): self.n = n
print(Empty.__call__(7).n)
class Simple: pass
print(type(Simple.__call__()) is Simple)
`,
      `12 18 D
6 5
9
True
`,
    );
  });

  it("delegates assignment and deletion while allowing explicit type operations", async () => {
    await check(
      `class Registry(type):
    def __setattr__(cls, key, value):
        print('set', cls.__name__, key)
        if key == 'locked': raise ValueError(key)
        super().__setattr__(key, value + 1)
    def __delattr__(cls, key):
        print('del', cls.__name__, key)
        super().__delattr__(key)
    def __getattr__(cls, key):
        if key == 'magic': return 99
        raise AttributeError(key)
class C(metaclass=Registry): pass
C.test = 3
print(C.test, C.magic)
try: C.locked = 7
except ValueError: print('locked')
del C.test
print(hasattr(C, "test"))
type.__setattr__(C, "test", 10)
print(C.test)
type.__delattr__(C, "test")
print(hasattr(C, "test"))
`,
      `set C test
4 99
set C locked
locked
del C test
False
10
False
`,
    );
  });

  it("binds static, class and user descriptors on the metaclass", async () => {
    await check(
      `class M(type):
    @staticmethod
    def __call__(x): return x + 3
class A(metaclass=M): pass
class N(type):
    @classmethod
    def __call__(m): return m.__name__
class B(metaclass=N): pass
print(A(3), B())
class Method:
    def __get__(self, obj, owner):
        return lambda: (obj.__name__, owner.__name__)
class Meta(type):
    __call__ = Method()
class C(metaclass=Meta): pass
print(C())
`,
      `6 N
('C', 'Meta')
`,
    );
  });

  it("executes the body against the exact prepared dictionary subclass", async () => {
    await check(
      `class Namespace(dict):
    def __setitem__(self, k, v):
        print('put', k)
        super().__setitem__(k, v * 2 if k == 'answer' else v)
    def __missing__(self, key):
        if key == 'seed': return 21
        raise KeyError(key)
class Meta(type):
    @classmethod
    def __prepare__(mcls, name, bases, *, flag):
        print('prepare', mcls.__name__, name, len(bases), flag)
        return Namespace()
    def __new__(mcls, name, bases, ns, *, flag):
        print('new', list(ns.keys()), ns['__firstlineno__'])
        return super().__new__(mcls, name, bases, ns)
class Test(metaclass=Meta, flag=True):
    answer = seed
    print(type(locals()) is Namespace, answer)
print(Test.answer)
`,
      `prepare Meta Test 0 True
put __module__
put __qualname__
put __firstlineno__
put answer
True 42
put __static_attributes__
new ['__module__', '__qualname__', '__firstlineno__', 'answer', '__static_attributes__'] 16
42
`,
    );
  });

  it("keeps values supplied by an inherited type constructor", async () => {
    await check(
      `class M(type):
    @classmethod
    def __prepare__(cls, name, bases):
        result = super().__prepare__(name, bases)
        result['seed'] = 5
        return result
class C(metaclass=M):
    x = seed + 2
print(C.seed, C.x)
`,
      `5 7
`,
    );
  });

  it("respects data descriptors and lets DynamicClassAttribute decline class access", async () => {
    await check(
      `from types import DynamicClassAttribute
class M(type):
    @property
    def data(cls): return cls._data
    @data.setter
    def data(cls, value): cls._data = value
    @data.deleter
    def data(cls): del cls._data
    def __getattr__(cls, name):
        if name == "virtual": return "fallback " + cls.__name__
        raise AttributeError(name)
    def __dir__(cls): return ['virtual', 'data']
class C(metaclass=M):
    data = 5
    @DynamicClassAttribute
    def virtual(self): return self.unknown
C.data = 7
print(C.data, C().data, C.virtual, hasattr(C(), "virtual"), dir(C))
del C.data
print(hasattr(C, "data"), C().data)
`,
      `7 5 fallback C False ['data', 'virtual']
False 5
`,
    );
  });

  it("exposes bound and unbound mro and tests hook results for truth", async () => {
    await check(
      `class M(type):
    def __instancecheck__(cls, obj): return 1
    def __subclasscheck__(cls, obj): return 1
class A(metaclass=M): pass
class B(A): pass
print(B.mro() == list(B.__mro__), type.mro(B) == B.mro())
print(bool.mro() == [bool, int, object], int.mro() == [int, object])
print(isinstance("text", A), issubclass(str, B))
`,
      `True True
True True
True True
`,
    );
  });

  it("rejects an invalid mapping before running the class body", async () => {
    await check(
      `class Bad(type):
    @classmethod
    def __prepare__(mcls, name, bases): return 42
try:
    class C(metaclass=Bad):
        print('bad')
except TypeError as e: print(e)
`,
      `Bad.__prepare__() must return a mapping, not int
`,
    );
  });

  it("uses the metaclass for iteration, subscription, membership, length, truth and display", async () => {
    await check(
      `class Meta(type):
    def __iter__(cls): return iter((1, 2, 3))
    def __len__(cls): return 3
    def __bool__(cls): return False
    def __repr__(cls): return '<custom>'
    @staticmethod
    def __getitem__(key): return key + 1
class C(metaclass=Meta):
    def __len__(self): return 8
print(C, len(C), len(C()), bool(C), list(C), C[10], 2 in C, 0 in C)
class Index(type):
    def __getitem__(cls, key):
        if key == 3: raise IndexError
        return key * 2
class D(metaclass=Index): pass
print(tuple(D))
`,
      `<custom> 3 8 False [1, 2, 3] 11 True False
(0, 2, 4)
`,
    );
  });

  it("distinguishes weak-reference support on dict-derived types", async () => {
    await check(
      `from collections import OrderedDict, defaultdict
from weakref import ref
for cls in (OrderedDict, defaultdict):
    obj = cls()
    print(type(obj) is cls, isinstance(obj, dict), issubclass(cls, dict), cls.mro() == [cls, dict, object])
    try:
        r = ref(obj)
        print(r() is obj)
    except TypeError as e: print(type(e).__name__)
`,
      `True True True True
True
True True True True
TypeError
`,
    );
  });

  it("preserves allocator identity and reports invalid type receivers", async () => {
    await check(
      `print(None.__new__ is type(None).__new__, None.__new__(type(None)) is None)
for a in [(), (str,), (type(None), 2), (None,)]:
    try: print(None.__new__(*a))
    except TypeError as e: print(e)
for a in [(), (1,), ("foo",)]:
    try: print(type.__call__(*a))
    except TypeError as e: print(e)
`,
      `True True
NoneType.__new__(): not enough arguments
NoneType.__new__(str): str is not a subtype of NoneType
NoneType takes no arguments
NoneType.__new__(X): X is not a type object (NoneType)
descriptor '__call__' of 'type' object needs an argument
descriptor '__call__' requires a 'type' object but received a 'int'
descriptor '__call__' requires a 'type' object but received a 'str'
`,
    );
  });
});
