import math
total = 0
def add(n):
    global total
    total = total + n
    return total
add(2**52); add(2**52); add(2**52)
print(total, total + 1)
a, b = 0, 1
i = 0
while i < 100:
    a, b = b, a + b
    i += 1
print(a)
words = {}
for w in "a b a c".split():
    words[w] = words.get(w, 0) + 1
print(words)
print([x * x for x in range(5)], sum([2**60, 1]), max(2**61, 3), abs(-2**70), int("1" * 30), math.sqrt(a))
c = 0
def bump():
    global c
    c += 1
    return c
print([bump() for _ in range(3)], c)
xs = list(range(10)); k = len(xs) // 2
print(xs[k], xs[:k], xs[-1], "ab" * k, 1 << 80, 7 & k, k << 70)
print(f"{k} {a:,} {k:03d} {a}", "%d %s" % (a, k), str(a)[:4], round(2.5), divmod(k, 3))
if k in xs: print("in", k == 5, k is not None)
for q in range(k): pass
print(k)
product = 1
for step in range(1, 31):
    product *= step
print(product)
factors = [2**40, 3]
square = factors[0] * factors[0]
print(square, square % 1000, square > 5, square // 7)
found = None
for factor in factors:
    found = factor if found is None else found * factor
print(found)
power = 7
power **= 40
print(power, -power, power == 7**40)
table = {"a": 2**60}
table["a"] += 1
print(table)
class Counter:
    def __init__(self, steps):
        self.steps = steps
    def next(self):
        self.steps += 1
        return self.steps
counter = Counter(0)
powers = 1
while counter.next() < 40: powers *= 9
else: powers += 1
print(powers)
