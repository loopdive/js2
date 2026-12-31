# Enums (#10775): what CPython 3.13 prints for this file is in enums.txt.
import json
from collections import Counter
from dataclasses import dataclass
from enum import Enum, IntEnum, StrEnum, auto, unique
from functools import cache


class Color(Enum):
    """The class has a text."""

    RED = 1
    GREEN = auto()
    BLUE = 1 << 2
    CRIMSON = RED

    def describe(self) -> str:
        return f"{self.name}={self.value}"

    def is_warm(self) -> bool:
        return self is Color.RED


@unique
class State(Enum):
    NAME = "NAME"
    NOTHING = None
    PAIR = (1, "x", -2.0)
    HALF = 0.5


class Level(IntEnum):
    OFF = 0
    LOW = auto()
    HIGH = 10

    def next(self) -> int:
        return self + 1


class Mode(StrEnum):
    Read = auto()
    WRITE = "w"


class Kind(str, Enum):
    A = "a"
    B = "bb"


class Shown(str, Enum):
    A = "a"

    def __str__(self) -> str:
        return self.value


class Number(int, Enum):
    ONE = 1
    TWO = 2


@dataclass
class Job:
    state: State = State.NAME


def show(color: Color, other: Color = Color.BLUE) -> str:
    return f"{color} {other!r} {color in (Color.GREEN, Color.BLUE)} {color:>12}|"


def truth(level: Level | None) -> str:
    return "none" if level is None else "yes" if level else "no"


def equals(level: Level | None) -> bool:
    return level == 1


def double(number: int) -> int:
    return number * 2


def shout(text: str) -> str:
    return text + "!"


@cache
def steps(color: Color, n: int) -> int:
    print("run", color)
    return n if color is Color.RED else steps(Color.RED, n) + 1


for color in Color:
    print(color, color.describe(), color.is_warm(), show(color), show(color, Color.GREEN))
print(len(Color), list(Color), Color(4), Color["GREEN"], Color["CRIMSON"], Color.CRIMSON, Color.RED in Color)
print({color: color.value for color in Color}, sorted(Color, key=lambda each: -each.value), tuple(reversed(Color)))
print(Color.RED != Color.BLUE, Color.RED == 1, [Color.RED] == [1], isinstance(Color.RED, Color), dict(zip("ab", Color)))
for name in ["BLUE", "PINK"]:
    try:
        print(Color[name])
    except KeyError as error:
        print("KeyError", error)
for value in [2, 9]:
    try:
        print(Color(value))
    except ValueError as error:
        print("ValueError", error)
print(steps(Color.BLUE, 2), steps(Color.RED, 2), Counter([Color.RED, Color.BLUE, Color.RED]))
job = Job()
print(job, [state.value for state in State], State(None), State(0.5), State.PAIR)
job.state = State.HALF
print(job)

print(Level.LOW, repr(Level.LOW), Level.LOW + 1, -Level.HIGH, ~Level.LOW, double(Level.LOW), Level.LOW.next(), 2 * Level.HIGH)
print(Level.LOW == 1, 1 == Level.LOW, Level.LOW < Level.HIGH <= 10, Level.LOW == Number.ONE, max(Level), sum(Level))
print("abc"[Level.LOW], "abc"[Level.LOW : Level.HIGH], [i for i in range(Level.LOW)], f"{Level.HIGH:04d}", "%03d %s" % (Level.LOW, Level.LOW))
print({1: "x"}[Level.LOW], Level.LOW in [1, 2], [Level.LOW, 1] == [1, Level.LOW], {Level.LOW, Level.HIGH}, isinstance(Level.LOW, int))
print(truth(None), truth(Level.OFF), truth(Level.LOW), equals(None), equals(Level.LOW), sorted([Level.HIGH, Level.LOW]))
print(Number.ONE, f"{Number.TWO:>12}", Number.ONE + 1, sorted([(Number.TWO, "a"), (Number.ONE, "b")]))

print(Mode.Read, repr(Mode.Read), Mode.Read + "x", shout(Mode.WRITE), Mode.Read.upper(), f"{Mode.Read:>5}", len(Mode.Read))
print(Kind.A, repr(Kind.A), Kind.A + "x", Kind.B == "bb", f"{Kind.A:>8}", Kind.A < Kind.B, "b" in Kind.B, Kind.B[0])
print(Shown.A, repr(Shown.A), f"{Shown.A:>3}", {"a": 1}[Shown.A])
print(json.dumps({"level": Level.HIGH, "mode": Mode.WRITE}))


# None in the place of a member, and members where a number or a text is needed.
class Amount(int, Enum):
    ONE = 1
    TWO = 2


class Word(str, Enum):
    A = "a"
    B = "bb"


class Way(StrEnum):
    UP = "up"
    DOWN = "down"


def compare(a: Amount | None, b: int | None, way: Way | None, mood: str | None) -> None:
    print(a == b, b != a, way == mood, bool(a), a in [1, 2], a in {1: 2}, a in (1, 5))
    names: dict[int | None, str] = {None: "none", 1: "one"}
    print(names[b], (a, 1) == (b, 1), way in ["up"])
    wide: Way | int | None = way
    print(wide is None)
    try:
        print([5, 6, 7][a])
    except TypeError:
        print("no index")


compare(None, None, None, None)
compare(Amount.ONE, 1, Way.UP, "up")
print(json.dumps({"x": Amount.TWO, "w": Word.A}), json.dumps({Amount.ONE: [Way.UP]}))
print("abba".startswith(Word.A), "abba".split(Word.B), "-".join(Way), "-".join(Word))
print(max(Amount.ONE, Amount.TWO), min(Way), any(Amount), [4, 5, 6].pop(Amount.ONE))
