"""Dictionaries, `in`, and lists of `bool` (#9657)."""

from collections.abc import Iterator

d = {"a": 1, "b": 2}
d["c"] = 3
d["a"] += 5
print(d, len(d), d["a"], "a" in d, "z" in d, "z" not in d)
for k in d:
    print(k, d[k])
for k, v in d.items():
    print(k, v)
print(d.get("a"), d.get("q"), d.get("q", 7), d.pop("a"), d.pop("q", 9), d)
del d["b"]
print(d, bool(d), d == {"c": 3}, d != {"c": 3})
try:
    print(d["x"])
except KeyError as err:
    print("missing", err)
e: dict[int, list[str]] = {}
for i in range(30):
    e.setdefault(i % 7, []).append(str(i))
print(e)
print(sorted(d), list(e), [len(v) for v in e.values()], sum(e.keys()), max(e))
n = {k: v * 2 for k, v in {"x": 1, "y": 2}.items() if v > 1}
print(n)
print({i: i * i for i in range(20)})
s = 0
big: dict[int, int] = {}
for i in range(1000):
    big[i * 7919 % 1009] = i
for i in range(0, 1000, 3):
    if i in big:
        del big[i]
for kk, v in big.items():
    s += kk * v
print(len(big), s)
print([1, 2] == [1, 2], 3 in [1, 2, 3], "el" in "hello", "" in "", "x" in ("a", "x"), 4 not in [4])
print(big.popitem(), len(big))
f: dict[tuple[int, str], float] = {(1, "a"): 1.5}
f[(2, "b")] = 2.0
print(f, (1, "a") in f, f.copy() == f)
mixed: dict[str, int | str | None] = {"a": 1, "b": "x", "c": None}
for name, thing in mixed.items():
    if isinstance(thing, int):
        print(name, thing + 1)
    else:
        print(name, thing)
print(mixed, mixed.get("zz"), mixed["a"] == 1)
mixed["a"] = "q"
print(mixed)
def repeated(d: dict[str, int]) -> Iterator[str]:
    for k, v in d.items():
        for _ in range(v):
            yield k
print(list(repeated({"a": 2, "b": 1})))
deep: dict[str, dict[str, list[int]]] = {}
deep.setdefault("x", {}).setdefault("y", []).append(1)
deep["x"]["y"].append(2)
deep["x"]["z"] = [3]
print(deep, [1.5, 2.5] == [1.5, 2.5], (1, [True]) == (1, [True]))
class P:
    def __init__(self, n: int) -> None:
        self.n = n
        self.seen: dict[str, bool] = {}
    def __repr__(self) -> str:
        return f"P{self.n}"
cache: dict[int, int] = {}
def fib(n: int) -> int:
    if n in cache:
        return cache[n]
    cache[n] = n if n < 2 else fib(n - 1) + fib(n - 2)
    return cache[n]
print(fib(50), len(cache))
people = {"a": P(1), "b": P(2)}
people["a"].seen["x"] = True
people["a"].seen["y"] = False
print(people, people["a"].seen, people.get("c"), people.get("a"))
p = people.get("b")
if p is not None:
    print(p.n)
bits = [True, False]
bits.append(1 > 0)
bits[1] = not bits[1]
print(bits, [x > 1 for x in [1, 2]], any(bits), all(bits), sum([1 for b in bits if b]), True in bits, sorted([True, False]))
words = ["the", "cat", "the"]
count: dict[str, int] = {}
for w in words:
    count[w] = count.get(w, 0) + 1
print(count, max(count.values()), sorted(count.items()), list(zip(count, count.values())))
