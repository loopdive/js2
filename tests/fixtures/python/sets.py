"""Sets: the order of the numbers is the one of CPython's table."""
import json


def duplicates(values: list[int]) -> set[int]:
    seen: set[int] = set()
    found: set[int] = set()
    for value in values:
        if value in seen:
            found.add(value)
        seen.add(value)
    return found


def grow_and_shrink() -> None:
    s = {5, -1, 2**40, 17}
    for value in range(40):
        s.add(value * 37 % 101 - 50)
        if value % 3 == 0:
            s.discard(value - 20)
    print(s)
    while len(s) > 30:
        print(s.pop(), end=" ")
    s.add(1000)
    s.add(8)
    print(s)
    s.clear()
    print(s, not s)


def algebra(a: set[int], b: frozenset[int]) -> None:
    print(a | b, b | a, a & b, a - b, b - a, a ^ b)
    print(a == b, a != b, a <= b, a < b, a >= b, a > b, {3} < a, a.isdisjoint({100}))
    print(a.union([50, 51], range(3)), a.intersection([1, 2, 77]), a.difference({1: 0}, (2,)))
    print(a.issubset(range(20)), a.issuperset([1]), a.symmetric_difference([1, 300]))
    same = a
    a |= {64, 72, 80}
    a -= {1}
    a ^= {2, 9}
    a &= {64, 72, 9, 3}
    print(a, same)
    a.update([4], {5: "x"}, (value * 8 for value in range(3)))
    a.difference_update([0], {4})
    a.intersection_update(range(70))
    a.symmetric_difference_update([5, 6, 6])
    print(same)


print(duplicates([3, 1, 3, 2, 1, 9]))
grow_and_shrink()
algebra({1, 2, 3, 16, 9}, frozenset([3, 9, 27, 81]))
print({1, 33, 65}, [each for each in {1, 33, 65}], {4, 12}, [each for each in {12, 4}])
print({1, True, 1.0}, {2.0, -1.0}, 2.0 in {2}, "2" in {2}, len({1, "a", 2.5}))
print(sorted(set("mississippi")), {len(word) for word in ["a", "bb", "cc"]}, frozenset({1} - {1}), set([0, 8, 1]))

groups: dict[str, set[str]] = {}
for name in ["anna", "adam", "bert"]:
    groups.setdefault(name[0], set()).add(name)
print({key: sorted(names) for key, names in groups.items()})
rows: list[set[int]] = [set() for _ in range(3)]
rows[1].add(4)
print(rows, sum(rows[1]), list(enumerate({7, 6})))
known = {frozenset({1, 2}): "both", frozenset([3]): "three"}
print(known[frozenset((2, 1))], frozenset({3}) in known, isinstance(rows[0], set), type(frozenset("a")).__name__)

for value in json.loads('["a", 1, 2.0, null, [1]]'):
    try:
        print(value in {"a", "b"}, value in {1, 2})
    except TypeError as error:
        print(error)
try:
    {1, 2}.remove(3)
except KeyError as error:
    print("KeyError", error)
try:
    set([1]).difference([1]).pop()
except KeyError as error:
    print(error)
changing = {1, 2, 3}
try:
    for value in changing:
        changing.add(value + 10)
except RuntimeError as error:
    print(error, changing)
