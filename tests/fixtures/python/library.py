"""Modules of Python's own library, and what of the language their code needs."""
import bisect
import heapq
import math
from bisect import bisect_left, insort
from heapq import heapify, heappop, heappush as push
from itertools import product, zip_longest
from typing import Iterator


class Task:
    def __init__(self, cost: int, name: str = "task", *, late: bool = False) -> None:
        self.cost = cost
        self.name = name
        self.late = late

    def __lt__(self, other: "Task | None") -> bool:
        return other is not None and self.cost < other.cost

    def __repr__(self) -> str:
        return f"{self.name}:{self.cost}{'!' if self.late else ''}"


def cost_of(task: Task) -> int:
    return task.cost


def negative(value: int) -> int:
    print("key of", value)
    return -value


def show(values: list[str]) -> None:
    for value in values:
        print(value, end=" ")
    print()


def drained(heap: list[Task]) -> list[Task]:
    found: list[Task] = []
    while heap:
        found.append(heappop(heap))
    return found


def shuffled(count: int) -> list[int]:
    values: list[int] = []
    x = 7
    for _ in range(count):
        x = (x * 1103 + 12345) % 1009
        values.append(x)
    return values


numbers = shuffled(12)
heapify(numbers)
print(numbers)
print(heapq.heappushpop(numbers, 50), heapq.heapreplace(numbers, 3), numbers)
floats = [2.5, -0.0, 0.0, 1e300]
push(floats, -1.5)
print(floats, heappop(floats), heappop(floats))

words = ["pear", "Fig", "apple", "", "fig", "é"]
heapify(words)
show(words)
print(heappop(words) == "", heappop(words), heappop(words))
print("a" < "b", "abc" >= "abd", "Z" > "a", "" <= "", "ab" > "a")

heap: list[Task] = []
for number in shuffled(6):
    push(heap, Task(number, late=number > 500))
print(heap)
tasks = drained(heap)
print(tasks, heap)
insort(tasks, Task(name="new", cost=400))
insort(tasks, Task(1, "first"), key=cost_of)
print(tasks, bisect.bisect(tasks, 400, key=cost_of))
print(Task(1) < Task(2), Task(1) > Task(2))

falling = [9, 5, 5, 1]
print(bisect_left(falling, -5, key=negative), bisect.bisect(falling, -5, lo=1, hi=3, key=negative))
insort(falling, 7, key=negative)
print(falling, bisect.bisect_right([1, 2, 2, 3], 2), bisect.bisect([0.5, 1.5], 1))
insort(words, "ccc", key=len)
show(words)

left, right = 1, 2
left, right = right, left
row = [1, 2, 3, 4]
for i in reversed(range(1, 4)):
    row[0], row[i] = row[i], row[0]
print(left, right, row, 9 >> 1, -9 >> 2, 5 + 1 << 2)
row.insert(1, 10)
row.insert(-1, 20)
row.insert(99, 30)
print(row, 1 if row and "" else 2)

try:
    bisect.bisect(row, 3, -1)
except ValueError as error:
    print(error)
missing: Task | None = None
print(tasks[0] < missing)
try:
    print(missing < tasks[0])
except TypeError as error:
    print(error)


# heapq.merge asks for each value, compares and calls the key in CPython's order.
def told(name: str, numbers: list[int]) -> Iterator[int]:
    for number in numbers:
        print(name, end=" ")
        yield number
    print(name, "ends", end=" ")


def rest(number: int) -> int:
    print("key", number, end=" ")
    return number % 3


print(list(heapq.merge([1, 4, 4], [2, 3], range(3), (4,))), list(heapq.merge("ace", "bd")))
print(list(heapq.merge(["dog", "horse"], ["cat", "fish"], key=len)), list(heapq.merge([5, 1], [4, 1], reverse=True)))
print(list(heapq.merge([1.0, math.nan, 2.0], [0.5, 1.5], [math.nan, 0.1])))
for number in heapq.merge(told("a", [1, 4, 9]), told("b", [2, 3]), told("c", []), [2, 7]):
    print("->", number)
for number in heapq.merge(told("a", [2, 4, 9]), told("b", [2, 3]), key=rest, reverse=True):
    print("->", number)
merged = heapq.merge(told("a", [3]), [1])
print("nothing asked for yet", next(merged), next(merged), next(merged, -1))
runs = [[1, 5], [2, 3], [0], [2]]
print(list(heapq.merge(*runs)), list(heapq.merge(*runs[:1])), list(heapq.merge(*runs[4:])))
print(list(heapq.merge(*[sorted(run, reverse=True) for run in runs], reverse=True)))
print(list(product(*runs[:2])), list(product(*runs[1:3], repeat=2)), list(zip_longest(*runs[:3], fillvalue=0)))


def checked(number: int) -> int:
    if number == 3:
        raise ValueError("no key for 3")
    return number


# An exception ends the merge, and the sources are asked for their iterators with the first value.
merged = heapq.merge([1, 3, 4], [2, 5], key=checked)
try:
    for number in merged:
        print(number)
except ValueError as error:
    print(error, list(merged))
sizes = {1: "a", 5: "b"}
merged = heapq.merge(sizes, [2])
sizes[7] = "c"
print(list(merged))
