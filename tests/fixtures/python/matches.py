"""`match` with every kind of pattern. Prints the same under CPython."""

from collections.abc import Iterator
from dataclasses import dataclass
from enum import Enum, IntEnum


@dataclass
class Num0:
    value: int
@dataclass
class Add0:
    left: "Num0 | Add0 | Neg0"
    right: "Num0 | Add0 | Neg0"
@dataclass
class Neg0:
    of: "Num0 | Add0 | Neg0"
def ev0(e: Num0 | Add0 | Neg0) -> int:
    match e:
        case Num0(v):
            return v
        case Add0(left=Num0(0), right=r) | Add0(r, Num0(0)):
            print("zero")
            return ev0(r)
        case Add0(a, b):
            return ev0(a) + ev0(b)
        case Neg0(Neg0(x)):
            print("neg neg")
            return ev0(x)
        case Neg0(x):
            return -ev0(x)
print(ev0(Add0(Num0(1), Neg0(Num0(3)))), ev0(Neg0(Neg0(Num0(4)))), ev0(Add0(Num0(0), Num0(5))), ev0(Add0(Num0(6), Num0(0))))


def f1(x: int) -> str:
    match x:
        case 0: return "zero"
        case 1 | 2 | -3: return "few"
        case n if n > 100: return f"big {n}"
        case _: return "other"
print([f1(i) for i in [0, 1, 2, -3, 5, 101]])


def f2(x: int | str | None | list[int]) -> str:
    match x:
        case None: return "none"
        case int(v) if v > 3: return f"int {v + 1}"
        case int(): return f"small {x - 1}"
        case "a" | "b": return "ab"
        case str(s): return s.upper()
        case []: return "empty"
        case [one]: return f"one {one}"
        case [first, *rest]: return f"{first} then {rest}"
    return "?"
for v in [None, 4, 2, "a", "xy"]: print(f2(v))
print(f2([]), f2([1]), f2([1, 2, 3]))


def g3(p: tuple[int, int]) -> str:
    match p:
        case (0, 0): return "origin"
        case (0, y): return f"y {y}"
        case (x, 0): return f"x {x}"
        case (x, y) if x == y: return "diag"
        case (x, y): return f"{x},{y}"
print(g3((0, 0)), g3((0, 1)), g3((2, 0)), g3((2, 2)), g3((2, 3)))


def c4(line: str) -> str:
    match line.split():
        case ["go", ("north" | "south") as d]: return "go " + d
        case ["get", obj] | ["take", obj]: return "get " + obj
        case ["drop", *objs]: return f"drop {objs}"
        case [*start, "end"]: return f"start {start}"
        case ["a", *mid, "z", last]: return f"{mid} {last}"
        case other: return f"? {other}"
for l in ["go north", "go east", "get x", "take y", "drop a b", "1 2 end", "a 1 2 z 3", ""]: print(c4(l))


def d5(m: dict[str, int]) -> str:
    match m:
        case {"x": 0}: return "x0"
        case {"x": x, "y": y}: return f"{x} {y}"
        case {"x": x, **rest}: return f"{x} {rest}"
        case {}: return "any"
for m in [{"x": 0}, {"x": 1, "y": 2}, {"x": 1, "z": 3}, {"q": 1}]: print(d5(m))


class C6(Enum):
    R = 1
    G = 2
def f6(c: C6) -> int:
    match c:
        case C6.R: return 10
        case C6.G: return 20
print(f6(C6.R), f6(C6.G))


class P7:
    __match_args__ = ("x", "y")
    def __init__(self, x: int, y: int) -> None:
        self.x = x
        self.y = y
for p in [P7(0, 1), P7(1, 0), P7(2, 2)]:
    match p:
        case P7(0, y): print("a", y)
        case P7(x, y=0):
            print("b", x)
            continue
        case P7():
            print("c", p.x)
            break
    print("after")


def gen8(xs: list[int]) -> Iterator[int]:
    for x in xs:
        match x:
            case 1:
                yield 10
            case 2:
                yield 20
                yield 21
            case _:
                pass
print(list(gen8([1, 2, 3])))


a, b = 1, "x"
match a, b:
    case 1, "y": print("no")
    case 1, s: print("yes", s)
match a:
    case int() as n: print(n)


def f10(x: int | str) -> int:
    match x:
        case int(v): return v
        case str(v): return len(v)
def g10(x: int | str) -> str:
    match x:
        case int(): r = x + 1
        case _: return x.upper()
    return str(r)
print(f10(3), f10("abc"), g10(1), g10("a"))


def f11(x: int) -> None:
    for i in range(3):
        match i:
            case 0: continue
            case 1:
                match x:
                    case 1: break
                    case y if y > 5:
                        print("big", y)
                    case _:
                        print("in", y)
            case n: print("n", n)
f11(1); f11(2); f11(7)


def t12(x: bool | None) -> str:
    match x:
        case True: return "t12"
        case False: return "f"
        case None: return "n"
    return "?"
print(t12(True), t12(False), t12(None))


def t13(x: float) -> str:
    match x:
        case 1: return "one"
        case 2.5 | -3.5: return "x"
        case float(y): return f"{y}"
print(t13(1.0), t13(2.5), t13(-3.5), t13(7.0))


calls14 = 0
def s14() -> int:
    global calls14
    calls14 += 1
    return 3
def h14() -> str:
    match s14():
        case 1: return "1"
        case 2: return "2"
        case 3 as q if q != 3: return "no"
        case q: return f"q{q}"
print(h14(), calls14)


def h15(x: int) -> int:
    match x:
        case x if x > 10: pass
        case 5: x = 50
    return x
print(h15(11), h15(5), h15(6))


def h16(x: list[tuple[str, int]]) -> str:
    match x:
        case [("a", n), *_]: return f"a{n}"
        case [(k, 1 | 2 as n), (l, _)]: return f"{k}{n}{l}"
        case [*_, (z, _)]: return z
        case _: return "-"
print(h16([("a", 3)]), h16([("b", 2), ("c", 9)]), h16([("b", 3), ("c", 9)]), h16([]))


class V17:
    def __init__(self, n: "V17 | None", k: int) -> None:
        self.n = n
        self.k = k
def d17(v: V17 | None) -> int:
    match v:
        case V17(n=None, k=k): return k
        case V17(n=V17(k=k)): return 100 + k
        case None: return -1
    return -2
print(d17(V17(None, 2)), d17(V17(V17(None, 3), 4)), d17(None))


def t18(x: bool | None) -> str:
    match x:
        case True: return "t18"
        case False: return "f"
        case None: return "n"
    return "?"
print(t18(True), t18(False), t18(None))


def t19(x: int | bool | str) -> str:
    match x:
        case True | "y": return "t19"
        case False: return "f"
        case 1: return "1"
        case _: return "?"
print(t19(True), t19(False), t19(1), t19(0), t19("y"), t19("z"))


def t20(x: int) -> str:
    match x:
        case True: return "t20"
        case 1: return "1"
        case _: return "?"
print(t20(1), t20(2))


def t21(a: bool, b: bool) -> int:
    match (a, b):
        case (True, True): return 3
        case (True, _): return 2
        case (_, True): return 1
        case _: return 0
print(t21(True, True), t21(True, False), t21(False, True), t21(False, False))


class C30(Enum):
    R = 1
    G = 2
def f30(xs: list[C30 | None]) -> None:
    for c in xs:
        if c == C30.R: print("r"); continue
        if c == C30.G: print("g30"); continue
        print("none")
def g30(c: C30 | None) -> str:
    if c == C30.R: return "r"
    if c == C30.G: return "g30"
    return "n"
def h30(c: C30 | None) -> str:
    match c:
        case C30.R: return "r"
        case C30.G: return "g30"
        case None: return "n"
def k30(c: C30) -> str:
    match c:
        case C30.R: return "r"
        case C30.G: return "g30"
def m30(c: C30 | int) -> int:
    match c:
        case C30.R: return -1
        case C30.G: return -2
        case int(x): return x
f30([C30.R, None, C30.G, None])
for c in [C30.R, C30.G, None]: print(g30(c), h30(c))
print(k30(C30.G), m30(C30.R), m30(4))


def f31(a: int, b: int) -> None:
    match a:
        case x:
            match b:
                case x: pass
            print(x)
f31(1, 2)
def g31(t: list[str]) -> list[str]:
    match t:
        case [head, *rest]:
            match rest:
                case [head, *rest]: return ["next " + head, head] + rest
            return [head]
        case _: return []
print(g31(["a", "b", "c"]), g31(["z"]))


@dataclass
class N33:
    v: int
    left: "N33 | None"
def f33(n: N33 | None) -> None:
    match n:
        case N33(left=n) as m: print(m.v if m else -1, n.v if n else -1)
f33(N33(1, N33(2, None)))


x34 = 1
def change34() -> bool:
    global x34
    x34 = 2
    return False
match x34:
    case 1 if change34(): print("no")
    case 2: print("two")
    case 1: print("one")


class A36:
    def __init__(self) -> None: self.z = 1
    @property
    def x(self) -> int: print("x"); return 1
    @property
    def y(self) -> int: print("y"); return 2
def f36(a: A36) -> str:
    match a:
        case A36(x=5, y=2): return "a"
        case A36(z=1): return "b"
    return "c"
print(f36(A36()))


@dataclass
class P37:
    x: int
def f37(p: P37) -> int:
    match p:
        case P37(x=0): return 7
        case P37(x=x): return x
def g37(p: P37 | None) -> int:
    match p:
        case P37(x): return x
        case None: return -1
def g237(p: P37 | None) -> int:
    match p:
        case None: return -1
        case P37(x): return x
def h37(t: tuple[int, int] | None) -> int:
    match t:
        case (a, b): return a + b
        case None: return -1
def l37(t: list[int] | None) -> int:
    match t:
        case None: return -1
        case [*a]: return sum(a)
def o37(p: P37 | None) -> str:
    if isinstance(p, P37): return "P37"
    return "none"
print(f37(P37(0)), f37(P37(3)), g37(P37(4)), g37(None), g237(P37(4)), g237(None), h37((1, 2)), h37(None), l37([1, 2]), l37(None), o37(None), o37(P37(1)))


def f39(t: tuple[int, int]) -> int:
    match t:
        case (0, y): return y
        case (x, y): return x * y
print(f39((0, 3)), f39((2, 3)))


class C40(IntEnum):
    R = 1
    G = 2
def f40(c40: C40 | None, n: int) -> str:
    while n:
        n -= 1
        if c40 == C40.R: continue
        elif c40 == C40.G: return "g40"
        else: return "none"
    return "end"
def g40(c40: C40 | None) -> str:
    if c40 is None: return "N"
    if c40 == C40.R: return "r"
    elif c40 == C40.G: return "g40"
def h40(c40: C40 | None) -> str:
    if c40 != C40.G: 
        if c40 != C40.R: return "other"
        return "r"
    return "g40"
print(f40(C40.R, 2), f40(C40.G, 2), f40(None, 1), g40(None), g40(C40.R), g40(C40.G), h40(None), h40(C40.R), h40(C40.G))
c40 = C40.R
if c40 == C40.R: c40 = C40.G
if c40 == C40.G: print("changed")
