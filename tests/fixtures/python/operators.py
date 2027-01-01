"""`operator`: its functions and what makes functions. Prints the same under CPython."""

import operator
from operator import add, attrgetter, attrgetter as ag, eq, is_, is_not, itemgetter, lt, methodcaller, methodcaller as mc, mul
from functools import reduce
from dataclasses import dataclass
import operator as op
from itertools import accumulate, groupby, starmap
from collections import Counter, defaultdict
import heapq
import operator as o

print(operator.add(1, 2), operator.add("a", "b"), operator.mul(2, 2.5), operator.sub(3, 5), operator.truediv(7, 2), operator.floordiv(-7, 2), operator.mod(-7, 3), operator.pow(2, 10))
print(reduce(operator.mul, [1, 2, 3, 4]), reduce(operator.add, ["a", "b"]), reduce(operator.or_, [1, 2, 4]), reduce(operator.xor, [7, 2], 1))
print(operator.neg(3), operator.pos(True), operator.inv(5), operator.not_([]), operator.truth("a"), operator.abs(-3), operator.abs(-0.0), operator.abs(-2.5), operator.abs(True))

xs1 = [("b", 2, 1.5), ("a", 3, 0.5), ("c", 1, 2.5)]
print(sorted(xs1, key=itemgetter(1)), sorted(xs1, key=itemgetter(0)), max(xs1, key=itemgetter(2)), min(xs1, key=itemgetter(-1)))
print(sorted(xs1, key=itemgetter(1, 0), reverse=True))
ds1 = [{"n": "x", "v": 3}, {"n": "y", "v": 1}]
es1 = [{"n": 3, "v": 3}, {"n": 2, "v": 1}]
print(sorted(es1, key=itemgetter("v")))
print(list(map(itemgetter(0), xs1)))
g1 = itemgetter(1)
print(g1(xs1[0]), g1([5, 6]), g1("xyz"))
xs1.sort(key=itemgetter(0)); print(xs1)

@dataclass
class In2:
    z: int
@dataclass
class P2:
    x: int
    name: str
    i: In2
    def up(self, k: int, s: str = "-") -> str: return self.name.upper() * k + s
ps2 = [P2(3, "c", In2(1)), P2(1, "a", In2(3)), P2(2, "b", In2(2))]
print([p.x for p in sorted(ps2, key=attrgetter("x"))], [p.x for p in sorted(ps2, key=attrgetter("i.z"))], max(ps2, key=attrgetter("name")).x)
print(list(map(attrgetter("x", "name"), ps2)))
print(list(map(methodcaller("up", 2), ps2)), list(map(methodcaller("up", 1, s="!"), ps2)))
print(list(map(methodcaller("upper"), ["a", "b"])), methodcaller("split", ",")("a,b"))

a3 = [1, 2]
b3 = op.iadd(a3, [3])
print(a3, b3, a3 is b3, op.iadd(1, 2), op.iand(6, 3), op.ior(6, 3), op.isub(1, 2))
op.setitem(a3, 0, 9); op.delitem(a3, 1); print(a3, op.getitem(a3, 0), op.contains(a3, 9), op.contains("abc", "b3"))
d3 = {"a3": 1}
op.setitem(d3, "b3", 2); op.delitem(d3, "a3"); print(d3, op.getitem(d3, "b3"), op.countOf([1, 2, 1], 1), op.indexOf("abc", "c"))
print(op.lt(1, 2), op.le(2, 2), op.eq("a3", "a3"), op.ne(1, 1.0), op.ge(1, 2), op.gt((1, 2), (1, 1)))
try:
    op.indexOf([1], 2)
except ValueError as e: print(e)

print(list(accumulate([1, 2, 3], mul)), list(starmap(add, [(1, 2), (3, 4)])), list(map(add, [1, 2], [3, 4])))
for k, g in groupby([(1, "a"), (1, "b"), (2, "c")], key=itemgetter(0)): print(k, list(g))
print(sum(map(mul, [1, 2], [3, 4])))

def f5(xs: list[list[int]], i: int) -> list[list[int]]:
    return sorted(xs, key=itemgetter(i))
print(f5([[1, 2], [0, 3]], 0), f5([[1, 2], [0, 1]], 1))
for c in range(2): print(sorted([[1, 2], [0, 3]], key=itemgetter(c)))

class A6: pass
a6 = A6()
print(is_(a6, a6), is_not(a6, A6()), eq(a6, a6), eq(a6, A6()))
x6: int | None = None
print(is_(x6, None))

print(operator.pow(2.0, 0.5), operator.pow(3, 2), operator.ipow(2, 3))
def f7(a: float, b: float) -> float: return operator.pow(a, b)
print(f7(2.0, 3.0))

print(itemgetter(1)([1, 2, 3]))
print(itemgetter(0, 2)("abc"), itemgetter(-1)((1, "x")))
try:
    print(itemgetter(5)([1]))
except IndexError as e: print(e)
try:
    print(itemgetter("q")({"a": 1}))
except KeyError as e: print(e)

k9 = 1
g9 = itemgetter(k9)
k9 = 0
print(g9([5, 6]))

def n10() -> int: print("n10"); return 1
g10 = itemgetter(n10())
print(g10([5, 6]))

class A11:
    def __init__(self, v: int) -> None: self._v = v
    @property
    def v(self) -> int: print("get"); return self._v
print([a._v for a in sorted([A11(2), A11(1)], key=attrgetter("v"))])

xs12: list[float] = [1.0, 2.0]
operator.iadd(xs12, [3.0]); print(xs12)
s12 = {1, 2}
operator.ior(s12, {3}); operator.isub(s12, {1}); print(sorted(s12), operator.and_({1, 2}, {2}))
t12 = (1, 2)
print(operator.add(t12, (3,)), operator.iadd(t12, (4,)), t12, operator.countOf("banana", "a"))

try: operator.floordiv(1, 0)
except ZeroDivisionError: print("by zero")
try: operator.getitem([1], 3)
except IndexError as e: print(e)
try: operator.delitem({"a": 1}, "b")
except KeyError as e: print(e)
print(operator.itemgetter(1, 1, 0)([4, 5]), operator.not_(0.0), operator.truth([0]))

c14 = Counter("banana")
print(sorted(c14.items(), key=itemgetter(1), reverse=True), max(c14.items(), key=itemgetter(1))[0])
d14: dict[str, int] = {"b": 2, "a": 3}
print(dict(sorted(d14.items(), key=itemgetter(0))), [k for k, v in sorted(d14.items(), key=itemgetter(1, 0))])
print(heapq.nlargest(1, d14.items(), key=itemgetter(1)))

print(add(2, 5), lt(2, 5))

class B16:
    def __init__(self, s: str) -> None: self.s = s
    def has(self, x: str) -> bool: return x in self.s
bs16 = [B16("xy"), B16("z")]
print([b.s for b in filter(mc("has", "z"), bs16)], [o.attrgetter("s")(b) for b in bs16], ag("s")(bs16[0]))
