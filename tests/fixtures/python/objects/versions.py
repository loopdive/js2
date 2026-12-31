# Functions without annotations, called with values of several types.
import math


def twice(x):
    return x + x


def total(items):
    result = 0
    for item in items:
        result += item
    return result


def even(n):
    return True if n == 0 else odd(n - 1)


def odd(n):
    return False if n == 0 else even(n - 1)


def depth(n):
    if n == 0:
        return "end"
    return depth(n - 1)


def grows(n):
    if n > 3:
        return n
    return grows(n + 0.5)


def either(flag, a, b):
    if flag:
        return a
    return b


def greeting(name, mark="!", times=1):
    return ("hello " + name + mark) * times


def nothing(x):
    x = [x]


def distance(a, b):
    return math.sqrt((a - b) ** 2)


def mapped(items, scale):
    return [item * scale for item in items]


def changed(x):
    x = str(x)
    return x + "?"


class Counter:
    def __init__(self, start: int) -> None:
        self.count = start

    def add(self, amount):
        self.count += amount
        return self

    def plus(self, other):
        return self.count + other


def used(counter, amount):
    return counter.add(amount).count


print(twice(2), twice(1.5), twice("ab"), twice([1]), twice((1, "a")), twice(True))
print(total([1, 2, 3]), total([0.5, 0.25]), total([]), total((1, 2.5)), total({1, 2}))
print(even(10), odd(7), depth(3), grows(1), grows(4))
print(either(True, 1, "a"), either(False, 1, "a"), either(True, 1, 2.5), either(1, [1], None), either([], 2, 3))
print(greeting("you"), greeting("you", "?"), greeting("you", times=2), greeting(mark=".", name="all"))
print(nothing(1), nothing("a"), distance(1, 4), distance(1.5, 4))
print(mapped([1, 2], 3), mapped([1.5], 2), mapped(["a", "b"], 2), mapped([1, "a"], 2))
print(changed(1), changed(2.5), changed([1, None]))
print(used(Counter(1), 2), Counter(5).plus(1), Counter(5).plus(0.5))
