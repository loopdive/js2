# (#9882) Typed containers whose elements, copies or changes turn out to need objects.
from typing import Any
def show(row): print(row)
grid = [[1, 2], [3]]
for row in grid: show(row)
for row in grid:
    row.append(9); show(row)
print(grid)
d = {"a": [1], "b": [2]}
for k, v in d.items():
    show(k); show(v)
a, b = [[1], [2]]
show(a); b.append(3); show(b)
print([show(r) for r in [[1], [2]]])
def t():
    rows = [[1.5], [2.0]]
    for i, r in enumerate(rows): show(r); show(i)
    for r, s in zip(rows, rows): show(r)
t()
def same(x): return x
a = [1]; a += "xy"; print(a)
first = [1]; c = first; first += same([2]); print(first, c)
first *= 2; print(first, c)
s = {"q"}; s |= same({"x"}); print(sorted(s))
s |= {"x"}; print(len(s))
names = {"a": 1}; other = names; names |= {"first": "x"}; print(names, other)
def passed(x: Any) -> Any: return x
def through(x): return passed(x)
any_number: Any = through(5)
print(any_number, through([1, "b"]), passed(3))
