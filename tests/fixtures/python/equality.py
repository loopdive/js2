"""`__eq__` for any value, `NotImplemented` and `__hash__`."""
from dataclasses import dataclass


class Point:
    def __init__(self, x: int, y: int) -> None:
        self.x = x
        self.y = y

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, Point):
            return NotImplemented
        return self.x == other.x and self.y == other.y

    def __hash__(self) -> int:
        return hash((self.x, self.y))

    def __repr__(self) -> str:
        return f"Point({self.x}, {self.y})"


class Loud:
    def __init__(self, x: int) -> None:
        self.x = x

    def __eq__(self, other: object) -> bool:
        print("asked", self.x)
        return self.x == other.x if isinstance(other, Loud) else self.x == 7

    def __hash__(self) -> int:
        return hash(self.x)

    def __repr__(self) -> str:
        return f"Loud({self.x})"


class Unsure:
    """Leaves the answer to the other one."""

    def __init__(self, x: int) -> None:
        self.x = x

    def __eq__(self, other: "Unsure") -> bool:
        if self.x < 0:
            return NotImplemented
        print("unsure", self.x)
        return self.x == other.x


@dataclass
class Named:
    key: int
    name: str

    def __eq__(self, other: object) -> bool:
        return isinstance(other, Named) and self.key == other.key

    def __hash__(self) -> int:
        return self.key


def points() -> None:
    p = Point(1, 2)
    print(p == Point(1, 2), p != Point(1, 3), p == 3, p != "x", p == None, 3 == p, p == (1, 2))
    found = {p: "one", Point(3, 4): "two"}
    print(found[Point(1, 2)], Point(3, 4) in found, Point(5, 5) in found)
    print(len({p, Point(1, 2), Point(2, 1)}), (p, 1) == (Point(1, 2), 1), [p] == [Point(1, 2)], p in [Point(0, 0), p])


def both(left: Point | Loud | int | None, right: Loud | int | None) -> None:
    print(left == right, right == left, left != right, left == None, right != None)


def loud() -> None:
    for left in (Point(1, 2), Loud(2), Loud(7), 3, None):
        for right in (Loud(2), 3, None):
            both(left, right)
    print((Loud(7), 2) == (None, 2))
    print([each.x for each in {Loud(40), Loud(8), Loud(-1), Loud(16), Loud(3)}])
    places: dict[Loud | None, int] = {None: 1, Loud(0): 2}
    print(places[None], places[Loud(0)], places.get(Loud(5)))


def unsure() -> None:
    one = Unsure(-1)
    print(one == Unsure(-1), one == one, one == Unsure(3), Unsure(3) == one, one != one, one in [one])


def named() -> None:
    print(Named(1, "a") == Named(1, "b"), Named(1, "a") == 1)
    print({Named(3, "x"), Named(3, "y"), Named(1, "z"), Named(-1, "q"), Named(9, "r")})


points()
loud()
unsure()
named()
