# Values cross between code with types and code without.
class Account:
    def __init__(self, owner: str, balance: float) -> None:
        self.owner = owner
        self.balance = balance

    def add(self, amount: float) -> float:
        self.balance += amount
        return self.balance


def area(width: float, height: float) -> float:
    return width * height


def scaled(values, factor=2):
    result = []
    for value in values:
        result.append(value * factor)
    return result


def label(name: str, value) -> str:
    text: str = str(value)
    return name + "=" + text


def first(values, wanted: int) -> int:
    for position, value in enumerate(values):
        if value == wanted:
            return position
    return -1


limit = 3
last = None


def remember(value):
    global last
    before = last
    last = value
    return before


account = Account("Ada", 10.0)
print(account.add(2.5), account.owner)
sizes = scaled([1.5, 2, "ab"])
print(sizes, label("sizes", sizes[2]), first([5, 6, 7], 7), first("abc", 1))
w = scaled([2.0])[0]
print(area(float(w), 3.0) + limit)
numbers = [3, 1, 2]
numbers.append(4)
print(sorted(numbers), sum(numbers), max(numbers), len(numbers), 3 in numbers)
print(remember([1]), remember("two"), remember(None), last)
words = ["b", "a"]
print(words, repr("it's"), str(None), "x" * 3, [None] * 2)
total = 0
for n in [1, 2.5, True]:
    total += n
print(total)
print("a,b,c".split(","), "%s has %d of %.2f" % ("Ada", 3, 2.5), "{:>4}|".format(7))
print(f"{account.owner!r:>8} {10 ** 20:,} {'🐍'} {len('🐍')} {3.0}")
t = (1, (2, "x"))
one, (two, x) = t
print(one, two, x, t[1][0], t[::-1], isinstance(t, tuple), isinstance(one, (str, int)))
a = b = [1]
a += [2]
print(b, a is b, a is not None)
print(2 ** 63, -7 // 2, 7 % -3, 2 ** -1, 10 ** 15 * 10 ** 15, 0.1 + 0.2, 1e300 * 10, not "")
print({1, 2} == {2, 1}, {"a": 1, "b": {"c": [1, 2]}}["b"]["c"][-1], dict(x=1, y="z"))
print(1 < 2.5 < 3, "a" <= "b" != "c", [1, 2] < [1, 3], None is None, 5 or "never", 0 or "zero")
