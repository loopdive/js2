"""`deque`, and the names that `typing` has for types (#10726)."""

import collections
import typing
from collections import deque
from dataclasses import dataclass, field
from typing import Deque, Dict, List, Optional, Set, Tuple, Union


def shown(q: deque[int]) -> None:
    print(q, len(q), bool(q), q.maxlen, list(q), sum(q))


def both_ends() -> None:
    q: deque[int] = deque()
    shown(q)
    q.append(3)
    q.appendleft(1)
    q.extend([5, 6])
    q.extendleft(range(3))
    shown(q)
    print(q[0], q[-1], q[2], 5 in q, 99 in q, q.count(1), q.index(1, 2))
    print(q.pop(), q.popleft())
    for count in [2, -3, 1, 0, 100]:
        q.rotate(count)
        print(q)
    q[1] = 70
    q[-1] = 71
    del q[0]
    del q[-2]
    q.insert(1, 8)
    q.insert(-1, 9)
    q.insert(100, 10)
    q.insert(-100, 11)
    print(q)
    q.remove(8)
    q.reverse()
    print(q, [x for x in reversed(q)], [(i, x) for i, x in enumerate(q)])


def grows() -> None:
    # The ring is full with its first element at each place in turn.
    q: deque[int] = deque()
    for i in range(40):
        q.append(i)
        if i % 3 == 0:
            print(q.popleft(), end=" ")
        if i % 5 == 0:
            q.appendleft(-i)
    print(q)


def operators() -> None:
    q = deque([1, 2])
    r = q.copy()
    r.append(3)
    print(q == r, q != r, q < r, q >= r, q is q, q == q.copy(), q is q.copy())
    q += [7, 8]
    q *= 2
    print(q, q + r, r * 2, 0 * r)
    q += q
    q.extendleft(q)
    print(q)
    q *= 0
    print(q)


def limited() -> None:
    q: deque[int] = deque(maxlen=3)
    for i in range(6):
        q.append(i)
        q.appendleft(-i)
        print(q)
    print(deque("abcd", 2), deque([1], None), deque([1, 2], maxlen=0), q + q, q * 2, q.copy().maxlen)


def averages(values: list[int], width: int) -> list[float]:
    window: deque[int] = deque(maxlen=width)
    result: list[float] = []
    for value in values:
        window.append(value)
        result.append(sum(window) / len(window))
    return result


def errors() -> None:
    q: deque[int] = deque([1])
    try:
        q.remove(5)
    except ValueError as e:
        print(e)
    try:
        print(q[1])
    except IndexError as e:
        print(e)
    try:
        q[-2] = 1
    except IndexError as e:
        print(e)
    try:
        for x in q:
            q.append(x)
    except RuntimeError as e:
        print(e, q)
    try:
        a, b, c = q
    except ValueError as e:
        print(e)
    try:
        deque([1], 1).insert(0, 2)
    except IndexError as e:
        print(e)
    try:
        q = deque([1], maxlen=-1)
    except ValueError as e:
        print(e)
    q.clear()
    try:
        q.popleft()
    except IndexError as e:
        print(e)


class Tree:
    def __init__(self, value: int, left: Optional["Tree"] = None, right: "Optional[Tree]" = None) -> None:
        self.value = value
        self.left = left
        self.right = right


def by_level(tree: Optional[Tree]) -> List[int]:
    result: List[int] = []
    if tree is None:
        return result
    waiting: Deque[Tree] = deque([tree])
    while waiting:
        node = waiting.popleft()
        result.append(node.value)
        for child in (node.left, node.right):
            if child is not None:
                waiting.append(child)
    return result


def distances(graph: Dict[str, List[str]], start: str) -> Dict[str, int]:
    distance = {start: 0}
    waiting = deque([start])
    while waiting:
        node = waiting.popleft()
        for other in graph[node]:
            if other not in distance:
                distance[other] = distance[node] + 1
                waiting.append(other)
    return distance


def mixed(x: Union[int, str, None], y: Tuple[int, ...], z: typing.Optional[Set[int]]) -> typing.List[Union[int, None]]:
    return [x if isinstance(x, int) else None, len(y), None if z is None else len(z)]


@dataclass
class Job:
    name: Optional[str] = None
    steps: deque[int] = field(default_factory=deque)


both_ends()
grows()
operators()
limited()
print(averages([1, 2, 3, 4, 5, 6], 3))
errors()
print(by_level(Tree(1, Tree(2, Tree(4)), Tree(3))), by_level(None))
print(distances({"a": ["b", "c"], "b": ["d"], "c": ["d"], "d": []}, "a"))
print(mixed(1, (1, 2), None), mixed("a", (), {1}), mixed(None, (), {1}))
job = Job()
job.steps.append(4)
print(job, job == Job())
latest: collections.deque[float] = collections.deque([1.5, 2.5], maxlen=3)
latest.extend(x / 2 for x in range(3))
print(latest)
first, (second, third) = deque([(1, 2), (3, 4)])
print(first, second, third, deque(["a", "b"]), deque({1: 2}), {"a": deque([(1, "x")])})


def traced(x: int) -> int:
    print("asked", x)
    if x > 3:
        raise ValueError("too many")
    return x


class Point:
    pass


class Meddler:
    def __eq__(self, other: "Meddler") -> bool:
        meddled.append(self)
        return True


def from_generators() -> None:
    q = deque([1])
    q.extend(len(q) for _ in range(3))
    q += (len(q) * 10 for _ in range(2))
    q.extendleft(len(q) + x for x in range(2))
    print(q)
    try:
        q.extend(x for x in q)
    except RuntimeError as error:
        print(error, len(q))
    q = deque([0])
    try:
        q.extend(traced(x) for x in range(3, 6))
    except ValueError as error:
        print(error, q)
    limit = 2
    print(deque((traced(x) for x in range(3)), limit), deque(maxlen=1, iterable=(traced(x) for x in [1, 2])))
    limit = -1
    try:
        print(deque((traced(x) for x in range(3)), limit))
    except ValueError as error:
        print(error)
    q.extend(deque())
    q.extend(set())
    print(q)


def without_text() -> None:
    point = Point()
    points = deque([Point(), point])
    print(points.index(point))
    points.remove(point)
    print(len(points), point in points)
    try:
        points.remove(point)
    except ValueError:
        print("gone")


def changed_meanwhile() -> None:
    q = deque([1, 2, 3])
    last = reversed(q)
    print(next(last))
    q.append(4)
    try:
        next(last)
    except RuntimeError as error:
        print(error, list(last))
    q = deque([1, 2], maxlen=2)
    for x in q:
        q *= 3
        print(x, q)
    q.clear()
    nothing = iter(q)
    q.clear()
    q *= 0
    print(list(nothing))
    try:
        meddled.remove(Meddler())
    except IndexError as error:
        print(error)
    try:
        print(meddled.count(Meddler()))
    except RuntimeError as error:
        print(error)


def kind(x: Union[int, Optional[Point]], y: Optional[Point] | int = None) -> str:
    return ("none" if x is None else "int" if isinstance(x, int) else "point") + ("" if y is None else "+")


meddled = deque([Meddler(), Meddler()])
from_generators()
without_text()
changed_meanwhile()
print(kind(None), kind(1, 2), kind(Point(), Point()))
