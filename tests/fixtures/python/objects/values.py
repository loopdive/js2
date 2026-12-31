def describe(value):
    if value is None:
        return "nothing"
    if isinstance(value, bool):
        return f"the truth value {value}"
    if isinstance(value, (int, float)):
        return f"the number {value}"
    if isinstance(value, str):
        return f"the text {value!r} of {len(value)}"
    return f"{len(value)} things: {value}"


for each in [None, True, 7, 2.5, "héllo 🐍", [1, "two", 3.0], {"a": 1}, (1, 2), {5}]:
    print(describe(each))


def total(values, start=0):
    result = start
    for value in values:
        result = result + value
    return result


print(total([1, 2, 3]), total([0.5, 1]), total(["b", "c"], "a"), total(range(5)))


def count(text):
    counts = {}
    for word in text.split():
        counts[word.lower()] = counts.get(word.lower(), 0) + 1
    for word, times in sorted(counts.items(), key=None, reverse=True):
        print(f"{word:>5}|{times:03d}")
    return counts


seen = count("the cat and The dog and THE bird")
print("the" in seen, "fish" not in seen, len(seen), seen["the"])


def bubble(items):
    items = list(items)
    size = len(items)
    for i in range(size):
        for j in range(size - 1 - i):
            if items[j] > items[j + 1]:
                items[j], items[j + 1] = items[j + 1], items[j]
    return items


print(bubble([5, 3, 9, 1]), bubble(["pear", "apple", "fig"]), bubble([2.5, 1, True]))


def factorial(n):
    return 1 if n < 2 else n * factorial(n - 1)


print(factorial(30), factorial(5) / 2, 2 ** 100, -factorial(3))


def fib(n):
    a, b = 0, 1
    while n > 0:
        a, b = b, a + b
        n -= 1
    return a


print(fib(50), fib(100))
stack = []
stack.append(1)
stack.append("two")
stack += [3.0]
print(stack, stack[-1], stack[0:2], stack.pop(), len(stack))
del stack[0]
print(stack, stack == ["two"], not stack, stack and "full", [] or "empty")
names = ["b", "a"]
names.sort()
print(names, ", ".join(names), names * 2)
x = 1
x = x / 2
x = "now a text"
print(x.upper(), x[0], x[4:], 3 < x.count("t") + 4 < 9)
pairs = [(1, "a"), (2, "b")]
for number, (letter) in pairs:
    print(number, letter, end=";")
print()
d = {"x": [1, 2], 3: (4, 5)}
d["x"].append(3)
d["y"] = d
del d["y"]
print(d, list(d.keys()), max(3, 8, 5), sum([1, 2.5]), abs(-3), min("b", "a"), round(2.567, 2))
