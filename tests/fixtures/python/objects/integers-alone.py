def f(a, b):
    print(a + b, a - b, a * b, a // 7, a % 1000003, a / b, a & b, a | b, a ^ b, a << 5, a >> 70, float(a), a < b, a == b, a >= b)
    print(-a, abs(b), a // b, a % b, b // a, b % a, a * 10**400 // 3)
    for g in (1, 2, 3, 4, 5):
        try:
            if g == 1: print(a // (b - b))
            if g == 2: print(float(a ** 100))
            if g == 3: print(a << (b % 3 - 5))
            if g == 4: print(a ** 400)
            if g == 5: print(a % (b - b))
        except (ZeroDivisionError, OverflowError, ValueError, ArithmeticError) as e: print(e)
f(2**100 + 12345, -(3**70))
f(10**30, 10**29)
f(-(10**30), 7)
def product(n):
    s = 1
    for i in range(1, n): s = s * i
    return s
s = product(1000)
print(s)
def text(n):
    try: print(len(str(2 ** 1000 ** 1 * n)))
    except ValueError as e: print(e)
    big = 3 ** 1000
    big = big * big; big = big * big; big = big * big; big = big * big
    try: print(big)
    except ValueError as e: print(e)
    print(big % 1000000007, big // (big - 1), big > big - 1, -big < 0)
text(5)
def shifts(a, n):
    for k in (1, 2, 3, 4):
        try:
            if k == 1: print(a >> n)
            if k == 2: print(-a >> n)
            if k == 3: print(0 << n)
            if k == 4: print(a << n)
        except (OverflowError, MemoryError) as e: print(type(e).__name__, e)
shifts(2**70, 2**80)
shifts(5, 2**80)
