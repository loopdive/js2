# What iterators and sort() do where the code of the program raises or changes things meanwhile.
import heapq

numbers = {"a": 3, "b": 1, "c": 2}
print(heapq.nlargest(2, numbers.values()), heapq.nsmallest(2, numbers), heapq.nlargest(1, range(5)))

mixed: dict[int | bool | float, str] = {1: "a", True: "b", 1.5: "c", -3: "x", -3.0: "y", 2**40: "k", float(2**40): "l"}
print(mixed, mixed[1.0], len(mixed))

it = iter(numbers)
numbers["z"] = 2
for _ in range(2):
    try:
        print(next(it))
    except RuntimeError as error:
        print(error)


def tenfold(x: int) -> int:
    if x in (1, 2):
        raise ValueError(str(x))
    return x * 10


results = map(tenfold, [1, 2, 3, 2, 4])
for _ in range(7):
    try:
        print(next(results))
    except ValueError as error:
        print("no", error)
    except StopIteration:
        print("end")

more = iter([1, 2, 3, 4, 5, 6])
pairs = zip(more, [1, 2])
print(list(pairs), next(pairs, None), list(more))


def grow() -> list[int]:
    numbers["y"] = 5
    return [1, 2, 3, 4, 5]


print(list(zip(numbers, grow())))


def negated(x: int) -> int:
    print("key", x)
    if x == 9:
        raise ValueError("nine")
    return -x


print(sorted([4, 5, 6], key=negated, reverse=True))
items = [1, 9, 3]
try:
    items.sort(key=negated, reverse=True)
except ValueError as error:
    print(error, items)


def meddling(x: int) -> int:
    print(len(items))
    items.append(x)
    return x


try:
    items.sort(key=meddling)
except ValueError as error:
    print(error, items)


class Weight:
    def __init__(self, n: int) -> None:
        self.n = n

    def __lt__(self, other: "Weight") -> bool:
        if other.n == 7:
            raise ValueError("seven")
        return self.n < other.n


weights = [Weight(k) for k in [5, 3, 8, 7, 1, 2, 9, 4, 6, 12, 11, 10, 0]]
try:
    weights.sort()
except ValueError as error:
    print(error, sorted([w.n for w in weights]))

print(list(reversed(range(3))), list(reversed(range(1, 10, 4))), list(reversed(range(10, 1, -4))), list(reversed(range(3, 1))))
for x in reversed(range(0, 11, 5)):
    print(x)
del numbers["b"]
print(list(reversed(numbers)), list(reversed(numbers.items())), list(reversed(numbers.values())))
