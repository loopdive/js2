"""Properties, static methods and class methods. Prints the same under CPython."""

from collections.abc import Iterator
from dataclasses import asdict, dataclass, field
from enum import Enum


class Temperature:
    """Its setter checks the value, also for `__init__`."""

    def __init__(self, celsius: float, name: str = "room") -> None:
        self.celsius = celsius
        self.name = name

    @property
    def celsius(self) -> float:
        return self._celsius

    @celsius.setter
    def celsius(self, value: float) -> None:
        if value < -273.15:
            raise ValueError(f"{value} is too cold")
        print("set", value)
        self._celsius = value

    @property
    def fahrenheit(self) -> float:
        """Nothing sets it."""
        return self.celsius * 1.8 + 32.0

    @classmethod
    def from_fahrenheit(cls, value: float, name: str = "US") -> "Temperature":
        made = cls((value - 32.0) / 1.8, name=name)
        return made

    @staticmethod
    def warmest(all: list["Temperature"]) -> "Temperature":
        return max(all, key=lambda each: each.celsius)


room = Temperature(20.0)
room.celsius += 1.5
print(room.celsius, room.fahrenheit, room.name)
oven = Temperature.from_fahrenheit(392.0)
print(oven.celsius, oven.name, Temperature.warmest([room, oven]).name, room.warmest([room]).name)
try:
    room.celsius = -300.0
except ValueError as error:
    print(error, room.celsius)
try:
    Temperature(-280.0)
except ValueError as error:
    print(error)


class Stack:
    def __init__(self) -> None:
        self._items: list[int] = []
        self._limit: int | None = None

    @property
    def items(self) -> list[int]:
        return self._items

    @items.setter
    def items(self, items: list[int]) -> None:
        self._items = items if self._limit is None else items[: len(items) // 2]

    @property
    def limit(self) -> int | None:
        return self._limit

    @limit.setter
    def limit(self, limit: int | None) -> None:
        self._limit = limit
        self.items = self.items

    @property
    def top(self) -> int | None:
        return self.items[-1] if self.items else None

    @property
    def below(self) -> Iterator[int]:
        for each in reversed(self.items[:-1]):
            yield each

    @property
    def me(self) -> "Stack":
        print("me")
        return self


stack = Stack()
print(stack.top, stack.limit)
stack.items = [1, 2, 3, 4]
stack.items.append(5)
stack.items[0] += 10
stack.me.items += [6]
print(stack.top, list(stack.below), stack.items)
stack.me.limit = 2
print(stack.items, f"{stack.top!r}", stack.limit)
stack.limit, stack.items = None, [7]
print(stack.limit, stack.me.me.top)


def top_of(stack: Stack | None) -> int | None:
    return stack.top


try:
    top_of(None)
except AttributeError as error:
    print(error)


@dataclass(order=True)
class Order:
    number: int
    prices: list[float] = field(default_factory=list)

    @property
    def total(self) -> float:
        return sum(self.prices, 0.0)

    @classmethod
    def parse(cls, text: str) -> "Order":
        number, prices = text.split(":")
        return cls(int(number), [float(each) for each in prices.split(",")])

    @classmethod
    def parse_all(cls, texts: list[str]) -> list["Order"]:
        return [cls.parse(each) for each in texts]


orders = Order.parse_all(["2:1.5,2.5", "1:9"])
print(orders, [each.total for each in orders], asdict(orders[1]))
print(sorted(orders)[0].total, sorted(orders, key=lambda each: each.total)[0].number)


class Color(Enum):
    RED = 1
    GREEN = 2

    @property
    def label(self) -> str:
        return self.name.lower()

    @classmethod
    def find(cls, label: str) -> "Color | None":
        for each in cls:
            if each.label == label:
                return each
        return None

    @staticmethod
    def first() -> "Color":
        return Color.RED


print(Color.GREEN.label, Color.find("red"), Color.find("blue"), Color.first(), [each.label for each in Color])


this = 7


class Clamped:
    """Its setters use names that `__init__` has too."""

    def __init__(this, n: int, low: int = 2) -> None:
        this._seen = 0
        this._low = 0
        this.limit = n
        this.n = n
        this.low = low

    @staticmethod
    def clamp(n: int) -> int:
        return max(0, n)

    @property
    def low(self) -> int:
        return self._low

    @low.setter
    def low(self, value: int) -> None:
        self._low = value + this

    @property
    def limit(self) -> int | None:
        return self._limit

    @limit.setter
    def limit(self, limit: int | None) -> None:
        self._limit = limit

    @property
    def n(self) -> int:
        return self._n

    @n.setter
    def n(self, n: int) -> None:
        n = self.clamp(n)
        for each in range(2):
            n += each
        self._n = n
        self._seen += sum([one for one in range(n)])


clamped = Clamped(-3)
print(clamped.low, clamped.limit, clamped.n)
clamped.limit = None
clamped.n = 4
print(clamped.limit, clamped.n, clamped._seen)
