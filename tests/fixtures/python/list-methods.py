"""The methods of lists, del and +=."""
import json

xs = [3, 1, 2, 1]
xs.extend([5, 6])
xs.extend(range(2))
xs.extend(xs)
xs.extend(x * 2 for x in [1, 2])
xs += [9]
xs += (7, 8)
xs.extend([])
print(xs, xs.index(1), xs.index(1, 2), xs.index(1, -99), xs.count(1), xs.pop(0), xs.pop(-1), xs.pop())
xs.remove(5)
xs.insert(-1, 100)
xs.insert(50, 101)
xs.insert(-50, 102)
del xs[0]
del xs[-1]
del xs[2:4]
del xs[-3:]
del xs[5:2]
ys = xs.copy()
ys.reverse()
print(xs, ys, xs == ys)
ys.clear()
print(ys, len(ys))
del xs[:]
print(xs)


class C:
    def __init__(self) -> None:
        self.items: list[str] = []


c = C()
c.items += ["a"]
c.items.extend("bc")
c.items.extend({"k": 1})
print(c.items, c.items.index("c"))


def f(a: list[int]) -> None:
    a += [1]


zs = [0]
f(zs)
print(zs)
m: list[int | str | None] = [1, "a"]
m.extend([None, 2])
m.remove("a")
print(m, m.index(None), m.count(2))
m.insert(1, None)
print(m)
for t in ["i", "r", "p", "d", "e"]:
    try:
        if t == "i":
            print(xs.index(4))
        elif t == "r":
            xs.remove(4)
        elif t == "p":
            zs.pop(9)
        elif t == "d":
            del zs[-9]
        else:
            xs.pop(0)
    except (ValueError, IndexError) as e:
        print(e)

d = json.loads('{"a": [1, "b", [2]], "o": {"x": 1}}')
d["a"].extend([3, None])
d["a"].remove("b")
del d["a"][0]
print(d)
d["a"] += [4]
print(d["a"])
a = d["a"]
a += "xy"
print(d["a"])
a += d["a"]
n = d["o"]["x"]
n += 1
n *= 2
print(n, d)
try:
    a.remove(77)
except ValueError as e:
    print(e)
