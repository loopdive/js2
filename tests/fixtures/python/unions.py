"""Values of one of several types, `isinstance`, and lists that are equal (#9651)."""

def f(x: int | str) -> str:
    if isinstance(x, int):
        return str(x + 1)
    return x + "!"
print(f(1), f("a"))
def g(x: int | str | None, y: float | bool | list[int] | tuple[int, str]) -> None:
    print(x, y, x == 1, x == "a", x is None, bool(x), f"{x} {y}", y == 1)
    if isinstance(x, (int, str)):
        print("not none", x)
        if not isinstance(x, str):
            print(x + 1)
    elif x is None:
        print("none")
    if isinstance(y, list) and len(y) > 1:
        y = y[0] + 0.5
        print(y + 1)
    elif isinstance(y, tuple):
        print(y[1])
    print(y, isinstance(y, float), isinstance(y, int), isinstance(y, (list, tuple)))
g(1, 1.5)
g("a", True)
g(None, [1, 2])
g("", (1, "x"))
l: list[int | str] = [1, "a", 2]
l.append("b")
l[0] = "z"
print(l, len(l))
n = 0
for e in l:
    if isinstance(e, int):
        n += e
    else:
        n += len(e)
print(n)
class A:
    def __init__(self) -> None:
        self.v: int | str = 1
    def __repr__(self) -> str:
        return "A"
class B:
    def __init__(self, a: A) -> None:
        self.a = a
def h(x: A | B | int) -> str:
    if isinstance(x, A):
        x.v = "s"
        return f"{x} {x.v}"
    if isinstance(x, B):
        return h(x.a) + "B"
    return str(x)
print(h(A()), h(B(A())), h(4))
a = A()
print(isinstance(a, A), isinstance(a, B), isinstance(3, int), isinstance(True, int), isinstance(3, float))
z: int | str = 4 if n > 2 else "k"
print(z)
w = a.v
print(w, (w, 1), [w])
x: int | str = 1
def change() -> None:
    global x
    x = "a"
if isinstance(x, int):
    change()
    print(x)
    if isinstance(x, str):
        print("str")
def halved(v: float | int) -> float:
    if isinstance(v, int):
        return v / 2
    return v * 2
print(halved(3), halved(1.5), [1, 2] == [1, 2], [1] != [1, 2], [[1.5]] == [[1.5]], (1, [1]) == (1, [2]), 1 == "a")
def same(v: list[int | str], w: str | list[int | str]) -> bool:
    return v == w
print(same([1, "a"], [1, "a"]), same([1, "a"], "a"), same([1], ["1"]))
from collections.abc import Iterator
def parts(n: int) -> Iterator[int | str]:
    for i in range(n):
        if i % 2:
            yield i
        else:
            yield "x"
for p in parts(4):
    print(p, p + 1 if isinstance(p, int) else len(p))
def t(x: "int | str") -> tuple[int | str, int]:
    return x, 1
print(t(1), t("a")[0])

