# What the compiler knows about a value has to end where the value changes.
from typing import Iterator


def cleaned() -> int:
    x: int | None = None
    try:
        x = 5
    finally:
        x = None
    return 0 if x is None else x


def either(is_true: bool) -> bool | int:
    if is_true:
        return True
    return 7


def cleaned_by_call(is_true: bool) -> str:
    x: bool | int = 3
    try:
        x = 5
    finally:
        x = either(is_true)
    return "bool" if isinstance(x, bool) else "int"


def left(count: int) -> str:
    text = ""
    x: int | None = None
    for k in range(count):
        try:
            x = k
            if k == 3:
                break
        finally:
            if k % 2:
                x = None
        text += "n" if x is None else str(x)
    return text + ("N" if x is None else str(x))


print(cleaned(), cleaned_by_call(True), cleaned_by_call(False), left(2), left(3), left(6))


def pair() -> tuple[int, str]:
    return 1, "a"


class Node:
    n: int | None

    def __init__(self) -> None:
        self.n = None

    def me(self) -> "Node":
        return self


def same(d: dict[str, int | None]) -> dict[str, int | None]:
    return d


# A value of one type becomes one of several wherever it is stored.
def stored(u: int | str) -> None:
    if isinstance(u, int):
        u += 1
    else:
        u += "!"
    x: int | None = None
    for x in [1, 2]:
        print(x)
    s: int | str = 4
    x, s = pair()
    node = Node()
    node.me().n = 4
    d: dict[str, int | None] = {"a": None}
    same(d)["a"] = 1
    items: list[int | None] = [1, None]
    items.insert(0, None)
    items.insert(1, 5)
    items.append(None)
    items[2] = 7
    wide: int | str | None = x
    wider: int | str | float = s
    print(u, x, s, node.n, d, items, wide, wider)
    print([y + 1 for y in items if y is not None], any(y > 5 for y in items if y is not None))


stored(1)
stored("a")


def given() -> Iterator[int | str]:
    yield from [1, 2]
    yield from ["a", "b"]


def at_least_one(x: int | None) -> int:
    x = x if x is not None else 0
    return x + 1


def waits(x: int | None) -> int:
    n = 0
    while x is None:
        n += 1
        if n > 3:
            x = n
    return x + n


def never(u: int | str) -> str:
    if isinstance(u, int) and isinstance(u, str):
        return u + "never"
    return "here"


def kind(x: int | str | None) -> int:
    if isinstance(x, (int, str)):
        if isinstance(x, int):
            return x
        return len(x)
    return -1


print(list(given()), at_least_one(None), at_least_one(3), waits(None), waits(5), never(1))
print(kind(None), kind(3), kind("four"))
