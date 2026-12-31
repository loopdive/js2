"""`functools`: `cache`, `lru_cache`, `reduce`, `partial` and `cmp_to_key`."""

import functools
import math
from functools import cache, cmp_to_key, lru_cache, partial, reduce


@cache
def fibonacci(n: int) -> int:
    return n if n < 2 else fibonacci(n - 1) + fibonacci(n - 2)


@lru_cache(maxsize=2)
def shown(a: int, key: str | None = None) -> str:
    print("run", a, key)
    return f"{key}{a}"


@functools.lru_cache
def once() -> list[int]:
    print("once")
    return [1]


@lru_cache(maxsize=0)
def never(x: float) -> float:
    return x + 1


@functools.cache
def picky(x: int) -> int | None:
    if x < 3:
        raise ValueError(f"{x} is too small")
    return x if x > 5 else None


def caches() -> None:
    print(fibonacci(70), fibonacci.cache_info())
    fibonacci.cache_clear()
    print(fibonacci.cache_info(), fibonacci(3), fibonacci.cache_info().hits)
    for a, b in [(1, "a"), (2, "b"), (1, "a"), (3, "c"), (1, "a"), (2, "b"), (3, "c")]:
        print(shown(a, b), shown.cache_info())
    print(shown(4, None))
    once().append(2)
    print(once(), once.cache_info())
    print(never(1.5), never(1.5), never.cache_info() == never.cache_info(), never.cache_info())
    for i in [1, 1, 5, 5, 6, 6]:
        try:
            print(picky(i))
        except ValueError as error:
            print(error)
    print(picky.cache_info())


@cache
def COUNT(COUNT: int, RUN: int, A1: int = 2) -> int:
    return COUNT * 100 + RUN * 10 + A1


def scale(x: int, scale: int = 5, y: int = 7) -> int:
    return x * scale + y


def digits(a: int, b: int, c: int = 5) -> int:
    return a * 100 + b * 10 + c


class Point:
    def __init__(self, x: int, y: int) -> None:
        self.x = x
        self.y = y


def partials() -> None:
    one = partial(digits, 1)
    print(one(2), one(2, 3), one(b=4), one(2, c=9), partial(digits, c=7)(1, 2), partial(digits, c=7)(1, 2, c=8))
    print(partial(one, 7)(), partial(partial(digits, 1), 2)(3))
    print(sorted([3, 1, 2], key=partial(math.pow, 0.5)), list(map(partial(digits, 1, 2), [3, 4])))
    x = 3
    held = partial(digits, x)
    x = 4
    print(held(1), x, partial(Point, 1)(2).y, partial(lambda q, r: q - r, 9)(1), partial(max, 5)(3))
    print(COUNT(1, 2), COUNT(1, 2, 3), partial(scale, 2)(scale=3))
    several = lambda given: partial(scale, *given)(9)
    print(several((1,)), several((1, 2)))
    show = partial(print, "a", sep="-")
    show("b")
    show("b", end="!\n")


def joined(a: str, b: str) -> int:
    return (a + b > b + a) - (a + b < b + a)


def fail(a: int, b: int) -> int:
    raise ValueError("stop")


def orders() -> None:
    print(sorted(["3", "30", "34", "5", "9"], key=cmp_to_key(joined), reverse=True))
    numbers = [5, 3, 8, 1, 9, 2, 7, 0, 4, 6, 11, 10]
    numbers.sort(key=functools.cmp_to_key(lambda a, b: b % 4 - a % 4))
    print(numbers)
    try:
        numbers.sort(key=cmp_to_key(fail))
    except ValueError as error:
        print(error, numbers)
    print(reduce(lambda a, b: a + b, numbers), reduce(lambda a, b: a * b, range(1, 6), 10), reduce(max, [3, 9, 2]))
    print(reduce(lambda found, x: found + [x], [1, 2], [0]), functools.reduce(lambda a, b: b + a, "abc"))
    try:
        reduce(max, numbers[:0])
    except TypeError as error:
        print(error)


def nothing(x: int) -> None:
    return print("nothing", x)


def none_as_key() -> None:
    d: dict[int | None, int] = {None: 1, 2: 3}
    d[None] += 1
    s: set[int | None] = {3, None, 1, 40}
    missing: int | None = None
    print(d, d[None], missing in d, None in d, 3 in d, s, missing in s, None not in s, None in [1, None], d.get(missing))
    say = lambda x: nothing(x)
    say(3)


caches()
partials()
orders()
none_as_key()
