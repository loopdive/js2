# Integers get as long as they need to, whether they start as numbers or not.


def square(n):
    return n * n


def factorial(n):
    return 1 if n < 2 else n * factorial(n - 1)


def fibonacci(n):
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a


def divisor(a, b):
    while b:
        a, b = b, a % b
    return a


def around(limit):
    for n in (limit - 1, limit, limit + 1, -limit - 1):
        print(n, n + 1, n - 1, n * 2, n // 2, n % 10, -n, ~n, abs(n), n / 4, float(n))
        print(n << 3, n >> 3, n & 255, n | 1, n ^ limit, n == limit, n < limit, n != -limit, n**2, bool(n))


def uses(a, b):
    print(a < square(b) < 2**90, square(a) ** 3, square(a) ** 1, square(b) or 4, square(a) and square(b))
    print(max(square(a), square(b)), min(square(a), b, 7), abs(-square(b)), int(square(a)), float(square(a)))
    print(f"{square(a)} {square(b)!r}", str(square(a)), square(a) / square(b), square(a) == square(a), not square(b))
    x = y = square(b)
    x, y = y, x + 1
    print(x, y, x in [1, 2, square(b)], [x] * 2, (square(a), y), {x: square(a)})
    counts = {}
    for k in range(3):
        counts[x + k] = square(a)
    total = 0
    for k in counts:
        total += k
        total -= counts[k]
    print(total, len(counts), sum([x, y]), sorted([y, x, 3]))


def returned(n, items):
    n += 1
    try:
        return items[n]
    except IndexError as error:
        return str(error)
    finally:
        n = n * n * n
        print(n)


def failures(n):
    try:
        print(square(n) % (n - n))
    except ZeroDivisionError as error:
        print(error)
    try:
        print("a" * square(n))
    except OverflowError as error:
        print(error)


print(factorial(25), fibonacci(120), divisor(2**70 * 3, 6**50))
around(2**53)
around(2**53 - 1)
around(2**64)
uses(3, 4)
uses(2**31, 2**33)
uses(-(3**30), 7**20)
print(returned(1, [1, 2, 3]), returned(3000000000, ["a"]))
failures(2**40)
