// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs obtained from the CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython groupby on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("invalidates the previous group before requesting the next key", async () => {
    await check(
      `from itertools import groupby
seen = []
def key(x):
    seen.append(x)
    return x[0]
rows = [(1, 'a'), (1, 'b'), (2, 'c'), (1, 'd')]
it = groupby(key=key, iterable=rows)
print(seen, iter(it) is it, type(it) is groupby)
k, a = next(it)
print(k, seen, next(a), iter(a) is a)
k, b = next(it)
print(k, seen, list(a))
k, c = next(it)
print(k, list(a), list(b), list(c), seen, list(it))
print([(k, list(v)) for k,v in groupby([None,None,1,None])])
print([(k, list(v)) for k,v in groupby([[1],[1],[2],[1]])])
`,
      `[] True True
1 [(1, 'a')] (1, 'a') True
2 [(1, 'a'), (1, 'b'), (2, 'c')] []
1 [] [] [(1, 'd')] [(1, 'a'), (1, 'b'), (2, 'c'), (1, 'd')] []
[(None, [None, None]), (1, [1]), (None, [None])]
[([1], [[1], [1]]), ([2], [[2]]), ([1], [[1]])]
`,
    );
  });
  it("keeps nested sources separate and compares identical keys by identity", async () => {
    await check(
      `from itertools import groupby
rows = ['ax','ax','ay','bx','ax']
for outer, group in groupby(rows,lambda x:x[0]):
    print(outer, [(k,list(v)) for k,v in groupby(group,lambda x:x[1])])
class Key:
    def __eq__(self, other):
        raise ValueError('identity only')
x = Key()
print([len(list(g)) for k,g in groupby([x,x])])
`,
      `a [('x', ['ax', 'ax']), ('y', ['ay'])]
b [('x', ['bx'])]
a [('x', ['ax'])]
[2]
`,
    );
  });
  it("checks constructor arguments eagerly and key callability lazily", async () => {
    await check(
      `from itertools import groupby
for args, kw in [((),{}), ((1,2,3), {}), (([],),{'iterable':[]}), (([],),{'bad':1}), ((),{'key':len}), ((),{'bad':1}), ((None,),{})]:
    try:
        groupby(*args, **kw)
    except TypeError as e:
        print(str(e))
print(list(groupby([], [])))
try:
    list(groupby([1],[]))
except TypeError as e:
    print(str(e))
`,
      `groupby() missing required argument 'iterable' (pos 1)
groupby() takes at most 2 arguments (3 given)
argument for groupby() given by name ('iterable') and position (1)
groupby() got an unexpected keyword argument 'bad'
groupby() missing required argument 'iterable' (pos 1)
groupby() missing required argument 'iterable' (pos 1)
'NoneType' object is not iterable
[]
'list' object is not callable
`,
    );
  });
  it("resumes after a failing key without replaying consumed items", async () => {
    await check(
      `from itertools import groupby
def key(i):
    if i == 2:
        raise ValueError('two')
    return i % 2
it = groupby([1,2,3,4],key)
k, child = next(it)
print(k,next(child))
try:
    next(child)
except ValueError as exc:
    print(str(exc))
print(list(child))
print([(k,list(g)) for k,g in it])
it = groupby([1,2,3,4],key)
k, child = next(it)
try:
    next(it)
except ValueError as exc:
    print(str(exc))
print(list(child),[(k,list(g)) for k,g in it])
`,
      `1 1
two
[3]
[(0, [4])]
two
[] [(0, [4])]
`,
    );
  });
  it("keeps comparison operands alive during recursive advancement", async () => {
    await check(
      `from itertools import groupby
class Key:
    def __eq__(self, other):
        global consume
        if consume:
            consume = False
            print('inner', next(child))
        return True
consume = True
parent = groupby([1,2,3,4],lambda x:Key())
_, child = next(parent)
print(list(child))
print(list(child))
`,
      `inner 2
[1]
[3, 4]
`,
    );
  });
  it("shares the active iterator with an explicitly constructed _grouper", async () => {
    await check(
      `import itertools
from itertools import groupby
it = groupby([1,2])
k,g=next(it)
print(type(g).__name__, type(g).__module__, isinstance(g,itertools._grouper))
print(next(g),list(g),list(itertools._grouper(it,2)))
`,
      `_grouper itertools True
1 [] [2]
`,
    );
  });
  it("skips long unconsumed runs without losing the next key", async () => {
    await check(
      `from itertools import groupby
seen = []
def key(x):
    seen.append(x)
    return x // 101
it = groupby(range(306),key)
print([k for k,g in it], len(seen))
it = groupby([1]*213 + [2]*101 + [1]*150)
print([k for k,g in it])
it = groupby([1,1,2,2,3],lambda v:v)
k,first = next(it)
print(next(first), [(k,list(g)) for k,g in it], list(first))
`,
      `[0, 1, 2, 3] 306
[1, 2, 1]
1 [(2, [2, 2]), (3, [3])] []
`,
    );
  });
  it("lets a manual group take over a buffered boundary", async () => {
    await check(
      `from itertools import groupby, _grouper
it = groupby('aabb')
k,group = next(it)
other = _grouper(it, 'a')
print(list(group),list(other))
manual = _grouper(it, 'b')
print(list(manual),list(it))
try:
    _grouper([],None)
except TypeError as e:
    print(str(e))
`,
      `[] ['a', 'a']
['b', 'b'] []
_grouper() argument 1 must be itertools.groupby, not list
`,
    );
  });
  it("acquires the source iterator once and supports subclasses", async () => {
    await check(
      `from itertools import groupby
class Source:
    def __iter__(self):
        print('iter')
        return iter((1,1,2,2))
parent = groupby(Source())
print('ready')
print([(k,list(g)) for k,g in parent])
class Group(groupby):
    pass
print([k for k,g in Group('ABBA')])
`,
      `iter
ready
[(1, [1, 1]), (2, [2, 2])]
['A', 'B', 'A']
`,
    );
  });
  it("retries a failed comparison with the buffered value", async () => {
    await check(
      `from itertools import groupby
class K:
    def __init__(self,x):
        self.x=x
    def __eq__(self,other):
        global count
        count+=1
        if count==1:
            raise ValueError('bad comparison')
        return self.x==other.x
count=0
it=groupby([1,1,2,2],K)
k, g = next(it)
try:
    list(g)
except ValueError as exc:
    print(str(exc))
print(list(g))
print([(k.x,list(g)) for k,g in it])
`,
      `bad comparison
[1]
[(2, [2, 2])]
`,
    );
  });
  it("consumes only the requested prefix of a large Cartesian product", async () => {
    await check(
      `from itertools import product, islice
print(list(islice(product(range(1000), repeat=5), 3)))
print(list(product()),list(product([],repeat=0)),list(product('ab',[])))
print(list(product('ab',repeat=2)))
try:
    product([],repeat=-1)
except ValueError as exc:
    print(str(exc))
`,
      `[(0, 0, 0, 0, 0), (0, 0, 0, 0, 1), (0, 0, 0, 0, 2)]
[()] [()] []
[('a', 'a'), ('a', 'b'), ('b', 'a'), ('b', 'b')]
repeat argument cannot be negative
`,
    );
  });
});
