from itertools import batched, combinations, combinations_with_replacement, permutations, product, tee
from typing import Iterator


def total(numbers: tuple[int, ...] = ()) -> int:
    result = 0
    for number in numbers:
        result += number
    return result


def pick(is_long: bool) -> tuple[int, ...]:
    if is_long:
        return 1, 2, 3
    return ()


print(total(), total((5,)), total((1, 2, 3)), pick(True), pick(False))

numbers = [3, 1, 2]
t = tuple(numbers)
numbers.append(9)
print(t, len(t), t[0], t[-1], t[1:], t[::-1], t[5:], t[:1])
print(t == (3, 1, 2), (3, 1, 2) != t, t < (3, 2), (3,) < t, t == numbers)
print(t + (4, 5), (0,) + t, t * 2, 0 * t, (1, 2) + (3, "a"), (1, 2) * 2)
print(sorted(t), sum(t), max(t), min(t), list(t), 1 in t, 7 in t, t.count(1), t.index(2), (4, 5).index(5))
print(tuple(n * n for n in range(4)), tuple("abc"), tuple(range(1)), str(t), f"{t}", tuple(map(str, t)))
print(list(reversed(t)), list(enumerate(t)), list(zip(t, "ab")), isinstance(t, tuple), isinstance(t, list))
a, b, c = t
print(a, b, c, "-".join(tuple("xyz")))
t += (7,)
print(t, "yes" if t else "no", "yes" if t[9:] else "no")

fixed = (10, 20, 30, 40)
for i in range(-1, 3):
    print(fixed[i], end=" ")
print(fixed[1:3], fixed[:-1], (1, "a", 2.5)[1:])

for wrong in range(5):
    try:
        if wrong == 0:
            print(t[len(t)])
        elif wrong == 1:
            a, b = t
        elif wrong == 2:
            print(t.index(100))
        elif wrong == 3:
            print(list(combinations(t, wrong - 4)))
        else:
            print(list(batched(t, 3, strict=True)))
    except (IndexError, ValueError) as error:
        print(error)

names: dict[tuple[int, ...], str] = {(1, 2): "pair"}
names[tuple([1, 2, 3])] = "three"
names[()] = "none"
print(names, names[(1, 2, 3)], tuple([1]) in names, names[tuple([1, 2])])
words: dict[tuple[str, ...], list[str]] = {}
for word in ["eat", "tea", "tan"]:
    words.setdefault(tuple(sorted(word)), []).append(word)
print(words, ("a", "e", "t") in words)
nested: tuple[tuple[int, ...], ...] = ((1, 2), (), (3,))
print(nested, sorted(nested), [len(each) for each in nested], nested[0][1])
maybe: tuple[int, ...] | None = None
print(maybe)
maybe = (1, 2)
print(maybe)


class Path:
    def __init__(self, parts: tuple[str, ...] = ()) -> None:
        self.parts = parts

    def plus(self, part: str) -> "Path":
        return Path(self.parts + (part,))


path = Path().plus("usr").plus("lib")
print(path.parts, "usr" in path.parts, not Path().parts)

n = len(names)
print(list(permutations([1, 2, 3])), max(permutations("abc")))
for r in range(4):
    print(list(combinations("abc", r)), len(list(permutations(range(4), r))))
print(list(combinations([1], 0)), list(permutations([1, 2], 0)), list(permutations([1, 2], n)))
print(list(combinations_with_replacement("ab", n)), list(product([0, 1], repeat=n))[5], list(product([1], repeat=0)))
print(list(batched("abcdefg", n)), list(batched([1, 2, 3, 4], 2)))
first, second, third = tee([1, 2], 3)
print(list(first), list(second), list(third), [list(each) for each in tee("ab", n)])


def generated() -> Iterator[int]:
    print("asked")
    yield 1


def parts(step: int) -> None:
    print((1, 2, 3)[::step], (1, "a", 3)[0:2:step], (1, "a", 3)[step], (True, 2, 2.5)[step:])


for step in (2, -1, 0):
    try:
        parts(step)
    except ValueError as error:
        print(error)

# Equal tuples are the same key, whatever their types are.
ones = {tuple([1])}
pairs = {(1, 2), (3, 4)}
print((1,) in ones, (2,) in ones, ones & {(1,)}, ones == {(1,)}, ones.isdisjoint({(1,)}), tuple([3, 4]) in pairs)
print((1, 2, 3) in set(permutations([1, 2, 3])), ((1,), 2) in {(tuple([1]), 2)})
print(list(product(generated(), repeat=0)), list(combinations_with_replacement(numbers[9:], 0)))
print("abc".startswith(tuple(["ab", "x"])), (1, "a", 1).count(1), (1, "a") * 2)
