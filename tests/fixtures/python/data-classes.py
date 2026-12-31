# What `@dataclass` makes of a class. The expected text is that of CPython 3.13.
from __future__ import annotations

from dataclasses import FrozenInstanceError, dataclass, field, replace


@dataclass(order=True)
class Version:
    major: int
    minor: float = 1.5
    name: str = "x"


versions = [Version(3), Version(1, 2.5), Version(1, 2.5, "a"), Version(1)]
print(sorted(versions), max(versions), min(versions))
print([a < b for a in versions for b in versions], [a >= versions[1] for a in versions])
print(Version(1) in versions, versions.index(Version(1)), versions == list(versions), (Version(1), 2) < (Version(1), 3))
versions[0].major += 2
print(versions[0], replace(versions[0], major=7, name="q"))


@dataclass(frozen=True)
class Point:
    x: int
    y: int | None = None


@dataclass(frozen=True)
class Path:
    start: Point
    rest: Path | None = None


path = Path(Point(1), Path(Point(2, 3)))
names = {path: "a", Path(Point(1)): "b"}
names[Path(Point(1), Path(Point(2, 3)))] = "c"
print(names, len({Point(1), Point(1, None), Point(1, 0)}), Path(Point(4)) in names)
try:
    path.start = Point(5)
except FrozenInstanceError as error:
    print(error)


def made() -> int:
    print("made")
    return 3


@dataclass
class Box:
    width: float
    items: list[int] = field(default_factory=list)
    marks: dict[str, int] = field(default_factory=lambda: {"a": 1})
    count: int = field(default_factory=made, repr=False, compare=False)
    label: str = field(kw_only=True, default="box")
    area: float = field(init=False)

    def __post_init__(self) -> None:
        if self.width < 0:
            raise ValueError("no width")
        self.area = self.width * 2


box = Box(1.0, count=5)
box.items.append(1)
print(box, Box(1.0) == Box(1.0, label="box"), box == Box(1.0, [1]))
try:
    Box(-1.0)
except ValueError as error:
    print(error)


def tree(depth: int) -> Version | None:
    return Version(depth) if depth else None


for left in [0, 1]:
    for right in [0, 1]:
        print(tree(left) == tree(right), tree(left) != tree(right))
        try:
            print(tree(left) <= tree(right))
        except TypeError as error:
            print(error)


class Loud:
    def __init__(self, value: int) -> None:
        self.value = value

    def __eq__(self, other: Loud | None) -> bool:
        print("eq", self.value)
        return other is not None and self.value % 3 == other.value % 3

    def __gt__(self, other: Loud) -> bool:
        print("gt", self.value)
        return self.value > other.value


def no_one() -> Loud | None:
    return None


one, four = Loud(1), Loud(4)
print(one == four, one != four, one == no_one(), no_one() == one, no_one() == no_one())
print(one > four, one < four, [one] == [four], four in [Loud(2), one])


class Never:
    def __init__(self, value: int) -> None:
        self.value = value

    def __eq__(self, other: Never) -> bool:
        print("asked", self.value, other.value)
        return self.value < 5


low, high = Never(1), Never(9)
print(high in [high], [high] == [high], (high, 1) == (high, 1), [high].index(high), {1: high} == {1: high})
print(low in (high, high), high in (low, high), low in [high], high == high)


class Plain:
    def __init__(self) -> None:
        self.value = 1


@dataclass(order=True)
class Holder:
    plain: Plain
    size: int | None = None


print(Holder(Plain()).size)


@dataclass(frozen=True)
class Set:
    name: str
    inside: frozenset[Set] = field(default_factory=frozenset)


inner = Set("a")
print(len({inner, Set("b", frozenset([inner])), Set("b", frozenset([Set("a")]))}))
