from itertools import accumulate, groupby, takewhile

pairs = [(1, "b"), (3, "a"), (2, "c")]
print(sorted(pairs, key=lambda p: p[1]), max(pairs, key=lambda p: p[0]))
pairs.sort(key=lambda p: -p[0])
print(pairs, list(map(lambda x, y: x * y, [1, 2], [3, 4])), list(filter(lambda x: x > 1, [1, 2, 3])))
add = lambda x, y: x + y
print(add(1, 2), add("a", "b"), add(1.5, 2), type(add).__name__, add is None)

factor = 3
scaled = lambda x: x * factor
print(scaled(2))
factor = 4
print(scaled(2), (lambda x: scaled(x) + 1)(2), [scaled][0](1))


def order(values: list[int], ranks: dict[int, int], sign: int) -> list[int]:
    for i in range(2):
        print(sorted(values, key=lambda v: abs(v - i)), sum(map(lambda v: v * i, values)))
    return sorted(values, key=lambda v: (ranks[v], sign * v))


print(order([1, 2, 3], {1: 5, 2: 1, 3: 5}, -1))


def adder(n: int) -> int:
    outer = lambda x: lambda y: x + y + n
    inner = outer(1)
    return inner(2) + outer(10)(20)


print(adder(100))


class Scale:
    def __init__(self, by: int) -> None:
        self.by = by

    def later(self) -> int:
        times = lambda x: x * self.by
        self.by = 10
        return times(2)


print(Scale(3).later())
print([(k, list(g)) for k, g in groupby([1, 3, 2, 4], key=lambda v: v % 2)])
print(list(takewhile(lambda v: v < 5, accumulate([1, 2, 3], lambda a, b: a * b))))
print([sorted([1, 2, 3], key=lambda v: -v * s) for s in (1, -1)])


def fresh() -> None:
    i = 0
    while i < 3:
        print((lambda: (lambda: i + 1)())())
        i += 1
    squares = [k * k for k in range(3)]
    k = 7
    later = lambda: k
    print(squares, later(), any(map(lambda x: x == i, squares)), all(map(lambda x: x < i, squares)))


fresh()
print(bool(lambda: 0), 1 if (lambda: 0) else 2)
