"""Values that can be None, and the functions of heapq that need them (#9642)."""

from collections.abc import Iterator
from heapq import nlargest, nsmallest


def half(x: int) -> int | None:
    if x % 2:
        return None
    return x // 2


def describe(name: str | None = None, size: float | None = None) -> str:
    text = name or "nothing"
    if size is not None and size > 1:
        text += f" of {size * 2}"
    return text


for number in range(5):
    print(half(number), half(number) == half(2), half(number) is None, half(number) or -1, f"<{half(number)}>")
print(describe(), describe("a"), describe("b", 0.5), describe("c", 1.5), describe(size=4.0))


def largest(values: list[int | None]) -> int | None:
    best: int | None = None
    for value in values:
        if value is None:
            continue
        if best is None or value > best:
            best = value
    return best


print(largest([3, None, 9, 2]), largest([None]), [None, 1], (half(1), half(4)) == (None, 2))


class Counter:
    def __init__(self, start: int | None = None) -> None:
        self.count = start
        self.note: str | None = None

    def step(self) -> None:
        count = self.count
        self.count = 0 if count is None else count + 1
        self.note = "even" if self.count == 0 else None


counter = Counter()
for _ in range(3):
    print(counter.count, counter.note)
    counter.step()


def countdown(start: int | None) -> None:
    while start is not None:
        print(start)
        start = start - 1 if start else None
    try:
        start = 7
        if half(start) is None:
            raise ValueError("odd")
        start = None
    except ValueError as error:
        print(start, error)


countdown(2)

total = 0
rest: int | None = 3
while rest is not None:
    total += rest
    rest = rest - 1 if rest > 1 else None
print(total, rest)


def numbers(count: int) -> Iterator[int]:
    for number in range(count):
        yield number * 7 % 5


def turned(x: int) -> int:
    return -x


print(next(numbers(0), None), next(numbers(2), None), max(numbers(0), default=None), min(numbers(5), default=None))
data = [5, 1, 4, 2, 3, 9, 1]
print(nsmallest(3, data), nlargest(3, data), nsmallest(0, data), nsmallest(100, data), nsmallest(-1, data))
print(nsmallest(1, data), nlargest(1, data), nsmallest(1, numbers(0)), nlargest(1, numbers(4)))
print(nsmallest(3, data, key=turned), nlargest(3, data, key=turned), nlargest(1, data, key=turned))
print(nsmallest(3, numbers(5)), nlargest(2, numbers(5)), nlargest(2, numbers(5), key=turned), nsmallest(2, numbers(0)))
print(nsmallest(2, ["b", "a", "c"]), nlargest(2, ["bb", "a", "ccc"], key=len), nsmallest(2, [(2, "a"), (1, "b")]))
