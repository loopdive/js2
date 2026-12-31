"""The iterators of itertools, also what they take from their arguments and when."""
import itertools
import math
from itertools import accumulate, chain, combinations, combinations_with_replacement, compress, count, cycle, dropwhile
from itertools import filterfalse, groupby, islice, pairwise, permutations, product, repeat, starmap, takewhile, tee, zip_longest
from typing import Iterator


def odd(x: int) -> bool:
    return x % 2 == 1


def mul(a: int, b: int) -> int:
    return a * b


print(list(islice(count(3, 2), 5)), list(islice(cycle("abc"), 7)), list(repeat(4, 3)), list(accumulate([1, 2, 3, 4])), list(accumulate([1, 2, 3, 4], mul)), list(accumulate([1, 2], initial=10)))
print(list(islice(cycle((1, 2)), 5)))
print(list(chain([1, 2], (3, 4), range(5, 7))), list(chain("ab", ["c"])), list(chain.from_iterable([[1], [2, 3]])), list(compress("abcd", [1, 0, 1, 1])))
print(list(dropwhile(odd, [1, 3, 4, 5])), list(takewhile(odd, [1, 3, 4, 5])), list(filterfalse(odd, range(6))), list(filterfalse(None, [0, 1, 2, 0])), list(starmap(mul, [(1, 2), (3, 4)])), list(pairwise("abcd")))
print(list(islice(range(20), 2, 10, 3)), list(islice([1, 2, 3], None)), list(islice([1, 2, 3], 1, None)))
a, b = tee([1, 2, 3])
print(next(a), next(a), list(b), list(a))
for k, g in itertools.groupby([1, 1, 2, 2, 2, 1]):
    print(k, list(g))


def first(s: str) -> str:
    return s[0]


for w, h in itertools.groupby(["ab", "ac", "b", "bb", "a"], key=first):
    print(w, list(h))
groups = itertools.groupby("aabbc")
letter, same = next(groups)
letter2, same2 = next(groups)
print(letter, letter2, list(same), list(same2))
print([(q, len(list(g))) for q, g in itertools.groupby("mississippi")])
print(list(combinations([1, 2, 3, 4], 2)), list(combinations("abc", 3)), list(combinations("ab", 3)), list(combinations_with_replacement("abc", 2)), list(permutations([1, 2, 3], 2)), list(permutations(range(3), 3)))
print(list(product([1, 2], "ab")), list(product([0, 1], repeat=3)), list(product([1.5], [True, False], "x")))
print(list(zip_longest([1, 2, 3], "ab")), list(zip_longest([1], [2, 3], fillvalue=0)), list(zip_longest([1, 2], ["a"], fillvalue="-")))
for x, y in combinations(range(4), 2):
    print(x + y, end=" ")
print()


def numbers(n: int) -> Iterator[int]:
    for i in range(n):
        print("number", i)
        yield i


for x in chain(numbers(2), [9], numbers(1)):
    print(x)
for row in zip_longest(numbers(2), numbers(1)):
    print(row)
print(list(islice(numbers(10), 2, 5)), list(islice(numbers(10), 4, 2)))
pairs = product(numbers(2), numbers(2))
print("made", next(pairs))
print([(half, list(group)) for half, group in itertools.groupby(numbers(5), odd)])
print(sum(islice(count(1), 100)), max(accumulate([3, -1, 4])), sorted(chain([3], [1, 2])), any(accumulate([0, 0])))


def shared_sources() -> None:
    for low in groupby(numbers(4), key=lambda n: n // 2):
        print("group", low[0], next(low[1]))
    nan = math.nan
    print([len(list(group)) for _, group in groupby([nan, 1.0, 1.0, nan])])
    shared = groupby([1, 1, 2, 2])
    one, ones = next(shared)
    two, twos = next(shared)
    print(one, list(ones), two, list(twos))
    same = iter(range(7))
    print(list(zip_longest(same, same, fillvalue=-1)))
    same = iter(range(6))
    print(list(compress(same, same)))
    same = iter(range(7))
    print(list(zip(same, same)), list(same))
    same = iter(range(6))
    print(list(zip(same, same, same)))
    same = iter(range(6))
    print(list(map(lambda a, b: a * 10 + b, same, same)))
    print(list(map(math.sqrt, [1.0, 4.0])), list(starmap(math.pow, [(2.0, 3.0)])), max([1.0, 2.0], key=math.cos))


shared_sources()
