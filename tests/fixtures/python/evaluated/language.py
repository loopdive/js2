"""What nanoGPT needs of Python, and what is close to it: none of these programs has types."""
import math
from dataclasses import dataclass


@dataclass
class Config:
    width: int = 4
    depth: int = 2
    name: str = "small"


class Shape:
    count = 0

    def __init__(self, *sizes, **options):
        Shape.count += 1
        self.sizes = sizes
        self.options = options

    @property
    def area(self):
        total = 1
        for size in self.sizes:
            total *= size
        return total

    @classmethod
    def square(cls, size):
        return cls(size, size, kind=cls.__name__)

    @staticmethod
    def unit():
        return "cm"

    def __repr__(self):
        return f"{type(self).__name__}{self.sizes}"

    def __call__(self, factor):
        return self.area * factor

    def __len__(self):
        return len(self.sizes)

    def __getitem__(self, index):
        return self.sizes[index]

    def __eq__(self, other):
        return self.sizes == other.sizes


class Box(Shape):
    def __init__(self, width, height, depth=1):
        super().__init__(width, height, depth)
        self.depth = depth

    def __repr__(self):
        return "Box:" + super().__repr__()


def counter():
    calls = [0]

    def more(by=1):
        calls[0] += by
        return calls[0]

    return more


def twice(function):
    def call(*args, **keywords):
        return function(function(*args, **keywords))

    return call


@twice
def increased(value, by=3):
    return value + by


config = Config(depth=3)
print(config.width, config.depth, config.name)
square, box = Shape.square(3), Box(2, 5)
print(square, square.area, square.options, square(2), len(square), square[-1], Shape.unit())
print(box, box.area, box.depth, Shape.count, isinstance(box, Shape), isinstance(square, Box), box == Shape(2, 5, 1))
print(hasattr(box, "depth"), hasattr(square, "depth"), getattr(square, "depth", None))
more = counter()
more()
print(more(4), increased(1), (lambda x, y=2: x**y)(5))

words = "the quick brown fox jumps over the lazy dog the end".split()
counts = {}
for word in words:
    counts[word] = counts.get(word, 0) + 1
print(counts, max(counts.values()), sorted(counts, key=lambda word: (-counts[word], word))[:3])
print({key: value for key, value in counts.items() if value > 1}, "fox" in counts, "cat" not in counts)
letters = sorted(set("".join(words)))
index = {letter: place for place, letter in enumerate(letters)}
print("".join(letters), [index[letter] for letter in "fox"], sum(index.values()))

first, *middle, last = range(6)
print(first, middle, last, middle[::-1], middle[1:], (first, last) + (7,))
(a, b), c = (1, 2), 3
a, b = b, a
print(a, b, c, [*middle, *(8, 9)], {**{"x": 1}, "y": 2})
print(7 // 2, -7 // 2, 7 % -3, 2**-1, 7 / 2, 1e-05, 1e22, 0.1 + 0.2, float("inf"), round(2.5), abs(-3))
print(math.sqrt(2), math.floor(-math.pi), int("12") + int(3.9), bool([]), str(None), not 0, 1 < 2 < 3)
print("%d items, %.2f%%, %s" % (3, 12.345, "ok"), f"{3.14159:.2f} {42:5d}| {'x'!r}", "a,b".split(","), "-" * 3)
print(all(size > 1 for size in square.sizes), any(size > 4 for size in box.sizes), list(zip("ab", [1, 2])))
print("model.weight".endswith("weight"), "model.weight".startswith("bias"), "a-b".replace("-", "+"), " x ".strip())
while True:
    c -= 1
    if c == 1:
        continue
    if c < 0:
        break
for step in range(3):
    pass
print("the end", step, c, None is None, [] is [])
assert config.width > 2, "too small"
