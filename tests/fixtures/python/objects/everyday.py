def collatz(n):
    steps = 0
    while n != 1:
        if n % 2 == 0:
            n = n // 2
        else:
            n = 3 * n + 1
        steps += 1
    return steps
def gcd(a, b):
    while b:
        a, b = b, a % b
    return a
def flatten(x):
    out = []
    for item in x:
        if isinstance(item, list):
            for inner in flatten(item):
                out.append(inner)
        else:
            out.append(item)
    return out
def binary(items, target):
    low = 0
    high = len(items) - 1
    while low <= high:
        mid = (low + high) // 2
        if items[mid] == target:
            return mid
        elif items[mid] < target:
            low = mid + 1
        else:
            high = mid - 1
    return -1
def matmul(a, b):
    rows = []
    for row in a:
        line = []
        for j in range(len(b[0])):
            s = 0
            for k in range(len(b)):
                s += row[k] * b[k][j]
            line.append(s)
        rows.append(line)
    return rows
def caesar(text, shift):
    result = ""
    for ch in text:
        if ch.isalpha():
            base = ord("A") if ch.isupper() else ord("a")
            result += chr((ord(ch) - base + shift) % 26 + base)
        else:
            result += ch
    return result
def primes(limit):
    sieve = [True] * (limit + 1)
    found = []
    for n in range(2, limit + 1):
        if sieve[n]:
            found.append(n)
            for m in range(n * n, limit + 1, n):
                sieve[m] = False
    return found
def group(rows):
    by = {}
    for name, amount in rows:
        if name not in by:
            by[name] = []
        by[name].append(amount)
    for name in sorted(by):
        print(name, sum(by[name]) / len(by[name]), min(by[name]), sep="\t")
print(collatz(27), gcd(1071, 462), flatten([1, [2, [3, 4]], []]), binary([1, 3, 5, 7], 5))
print(matmul([[1, 2], [3, 4]], [[1, 0.5], [0, 1]]), caesar("Hello, World!", 3), primes(30))
group([("b", 1), ("a", 2.5), ("b", 4)])
