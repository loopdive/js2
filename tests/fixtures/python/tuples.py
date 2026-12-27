"""Tuples: made, taken apart, compared, printed, and held by lists, fields and heaps."""
import bisect
import heapq


class Item:
    def __init__(self, name: str, at: tuple[int, int]) -> None:
        self.name = name
        self.at = at

    def __repr__(self) -> str:
        return self.name


def turned(pair: tuple[int, str]) -> tuple[str, int]:
    number, text = pair
    return text, number


def shortest(edges: list[list[tuple[int, float]]], start: int) -> list[float]:
    found = [1e9] * len(edges)
    found[start] = 0.0
    queue = [(0.0, start)]
    while queue:
        so_far, place = heapq.heappop(queue)
        if so_far > found[place]:
            continue
        for other, length in edges[place]:
            if so_far + length < found[other]:
                found[other] = so_far + length
                heapq.heappush(queue, (found[other], other))
    return found


mixed = (1, "a", 2.5, True)
print(mixed, mixed[0], mixed[-1], len(mixed), ("one",))
print(turned((3, "x")), turned(pair=(4, "it's")))
(a, b), c = (1, 2), "cd"
d, e = c
[f, g] = [7, 8]
print(a, b, c, d, e, f, g)

pairs = [(1, "b"), (1, "a"), (0, "z")]
pairs.append((5, "k"))
for number, text in pairs:
    print(number, text, end="; ")
print(pairs)
print(pairs[1] < pairs[0], pairs[1] == (1, "a"), pairs[1] != pairs[0], pairs[2] <= (0, "z"))
print((1, 2) < (1, 2, 3), (1, 2, 3) >= (1, 2), (1,) == (1, 2), (True, 1.0) == (1, 1), (1, "a") < (2, 3))

item = Item("n", (1, 2))
item.at = (item.at[1], item.at[0])
print(item.at, (item, 1), (item, 1) == (item, 1), (item, 1) == (Item("n", (1, 2)), 1))
try:
    print((1, item) < (1, Item("m", (0, 0))))
except TypeError as error:
    print(error)

print(shortest([[(1, 4.0), (2, 1.0)], [(3, 1.0)], [(1, 2.0), (3, 5.0)], []], 0))
bisect.insort(pairs, (3, "c"))
print(pairs, bisect.bisect_left([(1, 2), (2, 3)], (2, 0)))

for values in [[1, 2, 3], [1]]:
    try:
        left, right = values
    except ValueError as error:
        print(error)
print(["a", "it's", 'say "hi"', "both ' and \"", "tab\t nl\n cr\r back\\", "\x00\x1f\x7f\xad\xffé", "\u200b\u0378漢字"])
