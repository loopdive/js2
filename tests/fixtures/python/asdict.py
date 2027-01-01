# asdict (#10796): what CPython 3.13 prints for this file is in asdict.txt.
from __future__ import annotations

import dataclasses
import json
from dataclasses import asdict, dataclass, field
from enum import IntEnum
from typing import Any


class Level(IntEnum):
    LOW = 1


@dataclass
class Point:
    x: int
    y: float = 1.5


@dataclass
class Shape:
    name: str
    start: Point
    end: Point | None
    tags: list[str] = field(default_factory=list)
    corners: list[Point] = field(default_factory=list)
    named: dict[str, Point] = field(default_factory=dict)
    closed: bool = True
    size: int | str | None = None
    grid: list[list[int]] = field(default_factory=list)
    level: Level = Level.LOW
    more: Any = None


shape = Shape("n", Point(1), None, ["t"], [Point(2), Point(3, 2.5)], {"k": Point(4)}, False, "s", [[1], [2, 3]])
shape.more = [1, {"k": [2]}]
made = asdict(shape)
print(json.dumps(made))
for key, value in asdict(Point(7)).items():
    print(key, value)

# The dictionary shares nothing with the instance.
shape.tags.append("later")
shape.grid[0].append(9)
made["start"]["x"] = 5
made["more"][1]["k"].append(3)
print(made["tags"], made["grid"], shape.start.x, made["start"]["x"] + 1, shape.more, made["more"])
print(asdict(Point(1)), asdict(Point(1)) == {"x": 1, "y": 1.5}, asdict(Point(1)) == asdict(Point(1, 2.0)))


@dataclass
class Node:
    value: int
    next: Node | None = None
    kids: list[Node] = field(default_factory=list)


@dataclass(frozen=True)
class Empty:
    pass


print(dataclasses.asdict(Node(1, Node(2), [Node(3, None, [Node(4)])])), asdict(Empty()))


def show(node: Node | None) -> None:
    try:
        print(asdict(node))
    except TypeError as error:
        print(error)


show(Node(1))
show(None)
