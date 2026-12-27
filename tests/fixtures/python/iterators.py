# Generators, the functions for iterators, comprehensions, slices and sorting.
from typing import Iterator


class Tree:
    def __init__(self, value: int, left: "Tree | None" = None, right: "Tree | None" = None) -> None:
        self.value = value
        self.left = left
        self.right = right

    def walk(self) -> Iterator[int]:
        if self.left:
            yield from self.left.walk()
        yield self.value
        if self.right:
            yield from self.right.walk()


def primes() -> Iterator[int]:
    found: list[int] = []
    candidate = 2
    while True:
        if all(candidate % prime for prime in found):
            found.append(candidate)
            yield candidate
        candidate += 1


def pieces(words: list[str], size: int) -> Iterator[str]:
    """Lines of at most `size` characters."""
    line = ""
    for word in words:
        if line and len(line) + 1 + len(word) > size:
            yield line
            line = ""
        line = line + " " + word if line else word
    if line:
        yield line
    print("no more words")


def careful(values: list[int]) -> Iterator[int]:
    for value in values:
        try:
            yield value
            if value == 2:
                raise ValueError("two")
            yield -value
        except ValueError as error:
            print("caught", error)
    return
    yield 0


def failing() -> Iterator[int]:
    yield 1
    raise ValueError("over")


def passing() -> Iterator[int]:
    yield next(failing())
    yield next(iter([1][1:]))


def last_digit(value: int) -> int:
    return value % 10


tree = Tree(4, Tree(2, Tree(1), Tree(3)), Tree(6, Tree(5)))
print(list(tree.walk()), sum(tree.walk()), max(tree.walk()))
for place, prime in zip(range(8), primes()):
    print(place, prime, end="; ")
print()
for line in pieces(["a", "bird", "in", "the", "hand", "is", "worth", "two"], 9):
    print(line)
print(list(careful([1, 2, 3])))

numbers = failing()
print(next(numbers))
try:
    next(numbers)
except ValueError as error:
    print(error, next(numbers, -1))
try:
    next(numbers)
except StopIteration as end:
    print("stop", str(end) == "")
try:
    print(list(passing()))
except RuntimeError as error:
    print(error)

pairs = zip([1, 2, 3], "abc")
for number, letter in pairs:
    print(number, letter)
    break
print(list(pairs), next(pairs, (0, "")))
print(list(enumerate(reversed("xyz"), start=5)), list(map(last_digit, [15, 27])), list(filter(None, [0, 2, 0, 3])))
print(list(zip(range(5), [1.5, 2.5], reversed([7, 8, 9]))))
print(sum([0.1] * 10), sum([1e16, 1.0, -1e16]), sum([1, 2], 0.5), min("hello"), max([15, 27, 9], key=last_digit))
print(any([0, 1]), all([0, 1]), min([1][1:], default=5))

x = "outside"
print([x * 2 for x in range(6) if x % 2 if x > 1], x)
print([(x, letter) for x in range(3) for letter in "ab" if x], [[x for x in range(x)] for x in range(3)])

values = [25, 13, 47, 31, 5, 72, 14, 22, 93, 41]
print(sorted(values), sorted(values, reverse=True), sorted(values, key=last_digit, reverse=True))
values.sort(key=last_digit)
print(values, values[2:4], values[-3:], values[:-7], values[5:2], values[100:], "hello"[1:-1])
values.reverse()
print(values)
