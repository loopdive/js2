// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the embedded CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
describe.each(["linear", "wasmgc"] as const)("Python set operations and metadata on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("commits updates through the first failing key", async () => {
    await check(
      `seen=[]
def items():
    for item in (1, 2, [], 3):
        seen.append(item)
        yield item
s={0}
it=items()
try: s.update(s, {4:'x'}, it, [5])
except TypeError as e: print(e)
print(sorted(s), seen, next(it))
print(s.update(), s.update(s), sorted(s))
for op in (s.difference_update, s.intersection_update, s.symmetric_difference_update):
    try: op(items())
    except TypeError as e: print(e)
    print(sorted(s))
`,
      `cannot use 'list' as a set element (unhashable type: 'list')
[0, 1, 2, 4] [1, 2, [], 3] 3
None None [0, 1, 2, 4]
cannot use 'list' as a set element (unhashable type: 'list')
[0, 4]
unhashable type: 'list'
[0, 4]
cannot use 'list' as a set element (unhashable type: 'list')
[0, 4]
`,
    );
  });
  it("keeps result types and updates aliases in place", async () => {
    await check(
      `for T in (set,frozenset):
    a=T([0,1,2,3])
    print(a.difference() == a, type(a.difference()) is T, a.difference() is a)
    print(sorted(a.difference('x',{1:7},iter([0,0]))))
    print(sorted(a.intersection([0,1,1,3],(0,3))))
    print(sorted(a.symmetric_difference([2,4,4])))
    print(sorted(a),type(a.intersection([1])) is T, type(a.symmetric_difference([])) is T)
s={1,2,3}
t=s
print(s.difference_update([1],[8]),s.intersection_update([2,3]),s.symmetric_difference_update([2,4,4]))
print(t is s,sorted(t))
s.symmetric_difference_update(s)
print(s)
`,
      `True True False
[2, 3]
[0, 3]
[0, 1, 3, 4]
[0, 1, 2, 3] True True
True True False
[2, 3]
[0, 3]
[0, 1, 3, 4]
[0, 1, 2, 3] True True
None None None
True [3, 4]
set()
`,
    );
  });
  it("short-circuits intersection and commits its result atomically", async () => {
    await check(
      `def source():
    yield 1
    yield 2
    raise RuntimeError("end")
it=source()
print(sorted({1}.intersection(it)), next(it))
s={1,2,3}
try: s.intersection_update([1,3],source())
except RuntimeError as err: print(err)
print(sorted(s))
try: s.difference_update(source())
except RuntimeError as err: print(err)
print(sorted(s))
`,
      `[1] 2
end
[1, 2, 3]
end
[3]
`,
    );
  });
  it("reuses stored hashes across tables without reusing collision slots", async () => {
    await check(
      `counts=[]
class Key:
    def __init__(self,x): self.x=x
    def __hash__(self):
        counts.append(self.x)
        return 17
    def __eq__(self,other): return self.x==other.x
a=Key(1)
b=Key(2)
s={a,b}
t={Key(1)}
counts.clear()
print(len(s.difference(t)),len(s.intersection(t)),len(s.symmetric_difference(t)),len(s.union(t)))
print(s & t == t, next(iter(s & t)) is a, counts)
u=set()
u.update(s)
u.difference_update(t)
print(len(u),counts)
`,
      `1 1 1 2
True False []
1 []
`,
    );
  });
  it("preserves mutable and immutable set subclass semantics", async () => {
    await check(
      `class S(set): pass
class F(frozenset): pass
for T in (S,F):
    a=T([1,2])
    a.tag=7
    print(a, a.tag, sorted(a), a=={1,2}, a <= {1,2,3}, set(a)==a)
    print(type(a | {3}).__name__,type(a.difference([2])).__name__,type(a.copy()).__name__)
    b=a
    a |= {3}
    print(a is b,sorted(a),sorted(b))
    try: T(sequence=())
    except TypeError: print("no kwargs")
s=S([1,2])
s.__init__([3])
print(s)
s.__init__(s)
print(s)
`,
      `S({1, 2}) 7 [1, 2] True True True
set set set
True [1, 2, 3] [1, 2, 3]
no kwargs
F({1, 2}) 7 [1, 2] True True True
frozenset frozenset frozenset
False [1, 2, 3] [1, 2]
no kwargs
S({3})
S()
`,
    );
  });
  it("uses the WASI32 frozenset hash independently of insertion order", async () => {
    await check(
      `class F(frozenset): pass
for T in (frozenset,F):
    a=T([1,2,3])
    print(hash(a),hash(T([3,1,2])),hash(T()),hash(T([-1,11,45])))
    print(a in {frozenset([1,2,3])}, set([1,2,3]) in {a})
    a.__init__([4])
    print(sorted(a))
`,
      `-2021384008 -2021384008 -1572407560 -1309369670
True True
[1, 2, 3]
-2021384008 -2021384008 -1572407560 -1309369670
True True
[1, 2, 3]
`,
    );
  });
  it("represents statements and rejects them inside expressions", async () => {
    await check(
      String.raw`import ast
for text in ("raise", "raise TypeError('é') from None", "assert x, 'oops'", "assert x"):
    stmt=ast.parse(text).body[0]
    print(type(stmt).__name__,stmt.lineno,stmt.col_offset,stmt.end_lineno,stmt.end_col_offset)
for word in ("raise", "return", "assert"):
    try: ast.parse("(\n"+word+" x\n)")
    except SyntaxError as e: print(e.msg,e.lineno,e.offset,e.end_offset)
`,
      `Raise 1 0 1 5
Raise 1 0 1 31
Assert 1 0 1 16
Assert 1 0 1 8
invalid syntax 2 1 6
invalid syntax 2 1 7
invalid syntax 2 1 7
`,
    );
  });
  it("preserves module globals and formats dataclass exceptions", async () => {
    await check(
      `from dataclasses import dataclass, fields, field, asdict
C=type("C",(),{"__annotations__":{"x":int,"y":int},"y":field(default=5)})
print(C.__module__, asdict(dataclass(C)(2)))
D=type("D",(),{"__module__":"custom"})
print(D.__module__)
import io, traceback
buf=io.StringIO()
try: fields(object)
except TypeError as exc:
    traceback.print_exception(exc,file=buf)
print("TypeError" in buf.getvalue(), "AttributeError" in buf.getvalue(), "__dataclass_fields__" in buf.getvalue())
`,
      `__main__ {'x': 2, 'y': 5}
custom
True False False
`,
    );
  });
  it("checks receivers and non-iterable operands", async () => {
    await check(
      `class S(set):
    def __init__(self, value, *, extra):
        super().__init__(value)
        self.extra=extra
x=S([1,2],extra=7)
set.update(x,[3])
print(x.extra, sorted(set.intersection(x,[2,3])))
print(frozenset.difference(frozenset([1,2]),[2]))
try: set.update(frozenset([1]),[2])
except TypeError: print("wrong receiver")
for v in (set(), frozenset()):
    for f in (v.union, v.difference, v.intersection):
        try: f(123)
        except TypeError: print("not iterable")
`,
      `7 [2, 3]
frozenset({1})
wrong receiver
not iterable
not iterable
not iterable
not iterable
not iterable
not iterable
`,
    );
  });
  it("reports missing suites as indentation errors", async () => {
    await check(
      String.raw`import ast
for source in ("def f():", "if ok:\npass\n"):
    try: ast.parse(source)
    except IndentationError: print("indent")
`,
      `indent
indent
`,
    );
  });
  it("iterates constructed sets and displays callable members", async () => {
    await check(
      `def f(): pass
s=set([0, 'zero', f])
t=set()
t.update([0, 'zero', f])
print(len(list(s)),list(s)==list(t))
print(repr(f)=="<function f at "+hex(id(f))+">")
f.__qualname__="renamed"
print(repr(f).startswith("<function renamed at 0x"))
print(list(set([9,17,1,25,11,2,4,50])))
print(sorted(set(['x',1.2]), key=repr))
`,
      `3 True
True
True
[1, 2, 4, 9, 11, 17, 50, 25]
['x', 1.2]
`,
    );
  });
  it("preserves representatives and distinguishes frozen keys with equal hashes", async () => {
    await check(
      `class Key:
    def __init__(self,x): self.x=x
    def __hash__(self): return 1
    def __eq__(self,other): return self.x==other.x
a=Key(1)
b=Key(1)
left={a}
left.intersection_update([b])
print(next(iter(left)) is b)
left.update([a])
print(next(iter(left)) is b)
left.difference_update(left)
print(len(left))
print(len({frozenset([Key(1)]), frozenset([Key(2)])}))
`,
      `True
True
0
2
`,
    );
  });
  it("exposes live read-only metadata and checks mapping inputs", async () => {
    await check(
      `from dataclasses import dataclass, field, fields
from types import MappingProxyType
class Names:
    def __init__(self): self.x=1
    def __getitem__(self,key): return getattr(self,key)
    def __len__(self): return self.__dict__.__len__()
n=Names()
@dataclass
class C:
    x:int=field(metadata=n)
view=fields(C)[0].metadata
n.x=3
print(len(view),view['x'])
try: view['x']=5
except TypeError as e: print(e)
for bad in (0,[],()):
    try: MappingProxyType(bad)
    except TypeError as e: print(e)
print(repr(n)=="<__main__.Names object at "+hex(id(n))+">")
`,
      `1 3
'mappingproxy' object does not support item assignment
mappingproxy() argument must be a mapping, not int
mappingproxy() argument must be a mapping, not list
mappingproxy() argument must be a mapping, not tuple
True
`,
    );
  });
  it("restricts operators to sets and preserves augmented assignment aliases", async () => {
    await check(
      `s={2,3}
for f in (lambda: s | 'a',lambda: (2,3) & s,lambda: s ^ 2,lambda: s - [3]):
    try: f()
    except TypeError as e: print(e)
alias=s
s |= {5}
s &= {3,5,7}
s ^= {5,9}
s -= frozenset([9])
print(sorted(s),s is alias)
`,
      `unsupported operand type(s) for |: 'set' and 'str'
unsupported operand type(s) for &: 'tuple' and 'set'
unsupported operand type(s) for ^: 'set' and 'int'
unsupported operand type(s) for -: 'set' and 'list'
[3] True
`,
    );
  });
  it("formats union annotations for generated signatures", async () => {
    await check(
      `import types, typing, inspect
print((int | str).__module__, (int | str).__name__)
print(inspect.formatannotation(int|str))
print(inspect.formatannotation(typing.Union[int, str]))
print(typing.Union[int,str] == int|str)
`,
      `typing Union
int | str
int | str
True
`,
    );
  });
  it("reconstructs independent deep copies of both set types", async () => {
    await check(
      `import copy
for a in (set([1,2]),frozenset([1,2])):
    b=copy.deepcopy(a)
    print(type(b) is type(a),a==b,a is b,a.__reduce__()[0] is type(a))
`,
      `True True False True
True True False True
`,
    );
  });
  it("guards recursive representations and reuses stored hashes for dict keys", async () => {
    await check(
      `class Wrapper:
    def __repr__(self): return repr(self.value)
class S(set): pass
class F(frozenset): pass
for T in (set, frozenset, S, F):
    w=Wrapper()
    w.value=T([w])
    print(repr(w.value))
class Key:
    calls=0
    def __hash__(self):
        self.calls+=1
        return 37
key=Key()
d=dict.fromkeys(set([key]),"a")
print(key.calls,list(d.values()))
print(list(set([9,0,2]).copy()))
`,
      `{set(...)}
frozenset({frozenset(...)})
S({S(...)})
F({F(...)})
1 ['a']
[0, 9, 2]
`,
    );
  });
  it("preserves the original layout across mutation and repeated copies", async () => {
    await check(
      `s = set([9, 0, 2, 15, 17])
t = s.copy()
u = s - {2, 17}
s.clear()
s.add(8)
print(list(t),list(u),list(s))
for _ in range(120):
    t = t.copy()
print(list(t))
`,
      `[0, 17, 2, 9, 15] [0, 9, 15] [8]
[0, 17, 2, 9, 15]
`,
    );
  });
});
